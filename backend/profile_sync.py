"""Timestamp-based conflict protection for user profile/plan sync."""

import time
from typing import Any, Dict, Optional, Tuple

from backend.text_utils import extract_avatar_symbol, resolve_avatar_text, sanitize_json_value, sanitize_text

MAX_FUTURE_SKEW_MS = 5 * 60 * 1000  # 5 minutes


def now_epoch_ms() -> int:
    return int(time.time() * 1000)


def normalize_timestamp_ms(value: Optional[int]) -> int:
    if value is None or isinstance(value, bool):
        return 0
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 0
    return parsed if parsed > 0 else 0


def clamp_client_timestamp_ms(client_ts: int, server_now_ms: int) -> int:
    if client_ts <= 0:
        return 0
    max_allowed = server_now_ms + MAX_FUTURE_SKEW_MS
    return min(client_ts, max_allowed)


def resolve_profile_update(
    existing_row: Dict[str, Any],
    *,
    nickname: Optional[str],
    avatar_text: Optional[str],
    plans: Optional[Any],
    groups: Optional[Any],
    selected_group_id: Optional[str],
    auto_sync_group_card: Optional[bool],
    publish_to_public: Optional[bool],
    profile_updated_at: Optional[int],
    today_key: str,
    plans_updated_at: Optional[int] = None,
    allow_clear_plans: bool = False,
    server_now_ms: Optional[int] = None,
) -> Tuple[Dict[str, Any], bool]:
    """
    Merge an incoming /api/user/profile payload against the stored user row.

    Returns (resolved_fields, is_stale).
    - `plans` uses its own independent `plans_updated_at` timestamp so group/preference
      writes never interfere with plans, and stale devices cannot overwrite newer plans.
    - Clearing non-empty `plans_json` to `[]` requires `allow_clear_plans=True` (explicit
      user deletion), preventing legacy v1/v2 clients or cold-start group bindings from
      accidentally wiping stored plans.
    """
    now_ms = server_now_ms if server_now_ms is not None else now_epoch_ms()
    existing_ts = normalize_timestamp_ms(existing_row.get("profile_updated_at"))
    raw_existing_plans = sanitize_json_value(existing_row.get("plans_json") or [])
    existing_plans = raw_existing_plans if isinstance(raw_existing_plans, list) else []
    existing_plans_ts = normalize_timestamp_ms(existing_row.get("plans_updated_at"))
    if existing_plans_ts == 0 and len(existing_plans) > 0:
        existing_plans_ts = existing_ts

    raw_existing_groups = sanitize_json_value(existing_row.get("groups_json") or [])
    existing_groups = raw_existing_groups if isinstance(raw_existing_groups, list) else []

    final_nickname = (
        sanitize_text(nickname).strip()
        if nickname is not None
        else sanitize_text(existing_row.get("nickname"))
    )
    if avatar_text is not None:
        final_avatar = resolve_avatar_text(avatar_text, final_nickname)
    elif nickname is not None:
        final_avatar = extract_avatar_symbol(final_nickname)
    else:
        final_avatar = resolve_avatar_text(existing_row.get("avatar_text"), final_nickname)

    has_plans_field = plans is not None
    has_other_profile_fields = any(
        field is not None
        for field in (groups, selected_group_id, auto_sync_group_card, publish_to_public)
    )
    has_profile_fields = has_plans_field or has_other_profile_fields

    incoming_ts = normalize_timestamp_ms(profile_updated_at)
    clamped_incoming_ts = clamp_client_timestamp_ms(incoming_ts, now_ms)

    incoming_plans_ts = normalize_timestamp_ms(
        plans_updated_at if plans_updated_at is not None else profile_updated_at
    )
    clamped_plans_ts = clamp_client_timestamp_ms(incoming_plans_ts, now_ms)

    if not has_profile_fields:
        resolved = {
            "nickname": final_nickname,
            "avatar_text": final_avatar,
            "plans_json": existing_plans,
            "plans_date_key": existing_row.get("plans_date_key") or "",
            "groups_json": existing_groups,
            "selected_group_id": existing_row.get("selected_group_id") or "",
            "auto_sync_group_card": bool(existing_row.get("auto_sync_group_card", True)),
            "publish_to_public": bool(existing_row.get("publish_to_public", True)),
            "profile_updated_at": existing_ts,
            "plans_updated_at": existing_plans_ts,
            "plans_protected": False,
        }
        return resolved, False

    plans_is_stale = bool(
        has_plans_field
        and incoming_plans_ts > 0
        and existing_plans_ts > 0
        and incoming_plans_ts < existing_plans_ts
    )
    other_is_stale = bool(
        has_other_profile_fields
        and incoming_ts > 0
        and existing_ts > 0
        and incoming_ts < existing_ts
    )

    final_plans = existing_plans
    final_plans_date_key = existing_row.get("plans_date_key") or ""
    final_plans_ts = existing_plans_ts
    plans_protected = False

    if has_plans_field and not plans_is_stale:
        sanitized_incoming_plans = sanitize_json_value(plans)
        incoming_plans_list = (
            sanitized_incoming_plans if isinstance(sanitized_incoming_plans, list) else []
        )
        is_clearing_nonempty_plans = len(existing_plans) > 0 and len(incoming_plans_list) == 0
        if is_clearing_nonempty_plans and not allow_clear_plans:
            # 拦截非显式删除导致的空计划覆盖（兼容旧版无时间戳或冷启动竞态）
            plans_protected = True
        else:
            final_plans = incoming_plans_list
            final_plans_date_key = today_key
            if clamped_plans_ts > 0:
                final_plans_ts = max(clamped_plans_ts, existing_plans_ts)
            else:
                final_plans_ts = max(now_ms, existing_plans_ts + 1)

    final_groups = existing_groups
    final_selected_group_id = existing_row.get("selected_group_id") or ""
    final_auto_sync = bool(existing_row.get("auto_sync_group_card", True))
    final_publish_public = bool(existing_row.get("publish_to_public", True))
    final_profile_ts = existing_ts

    if has_other_profile_fields and not other_is_stale:
        if groups is not None:
            sanitized_groups = sanitize_json_value(groups)
            final_groups = sanitized_groups if isinstance(sanitized_groups, list) else existing_groups
        if selected_group_id is not None:
            final_selected_group_id = selected_group_id
        if auto_sync_group_card is not None:
            final_auto_sync = bool(auto_sync_group_card)
        if publish_to_public is not None:
            final_publish_public = bool(publish_to_public)
        if clamped_incoming_ts > 0:
            final_profile_ts = max(clamped_incoming_ts, existing_ts)
        else:
            final_profile_ts = max(now_ms, existing_ts + 1)

    final_profile_ts = max(final_profile_ts, final_plans_ts)

    is_stale = bool(
        (has_plans_field and plans_is_stale and not (has_other_profile_fields and not other_is_stale))
        or (
            has_other_profile_fields
            and other_is_stale
            and not (has_plans_field and not plans_is_stale and not plans_protected)
        )
    )

    resolved = {
        "nickname": final_nickname,
        "avatar_text": final_avatar,
        "plans_json": final_plans,
        "plans_date_key": final_plans_date_key,
        "groups_json": final_groups,
        "selected_group_id": final_selected_group_id,
        "auto_sync_group_card": final_auto_sync,
        "publish_to_public": final_publish_public,
        "profile_updated_at": final_profile_ts,
        "plans_updated_at": final_plans_ts,
        "plans_protected": plans_protected,
    }
    return resolved, is_stale
