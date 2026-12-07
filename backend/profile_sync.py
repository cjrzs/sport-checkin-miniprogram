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
    server_now_ms: Optional[int] = None,
) -> Tuple[Dict[str, Any], bool]:
    """
    Merge an incoming /api/user/profile payload against the stored user row.

    Returns (resolved_fields, is_stale).
    When an incoming profile payload carries a client timestamp strictly older than
    the stored `profile_updated_at`, profile fields (plans/groups/preferences) are
    kept as-is to prevent stale devices or out-of-order requests from overwriting
    newer data.
    """
    now_ms = server_now_ms if server_now_ms is not None else now_epoch_ms()
    existing_ts = normalize_timestamp_ms(existing_row.get("profile_updated_at"))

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

    has_profile_fields = any(
        field is not None
        for field in (plans, groups, selected_group_id, auto_sync_group_card, publish_to_public)
    )

    incoming_ts = normalize_timestamp_ms(profile_updated_at)
    clamped_incoming_ts = clamp_client_timestamp_ms(incoming_ts, now_ms)

    is_stale = bool(
        has_profile_fields
        and incoming_ts > 0
        and existing_ts > 0
        and incoming_ts < existing_ts
    )

    if is_stale or not has_profile_fields:
        resolved = {
            "nickname": final_nickname,
            "avatar_text": final_avatar,
            "plans_json": sanitize_json_value(existing_row.get("plans_json") or []),
            "plans_date_key": existing_row.get("plans_date_key") or "",
            "groups_json": sanitize_json_value(existing_row.get("groups_json") or []),
            "selected_group_id": existing_row.get("selected_group_id") or "",
            "auto_sync_group_card": bool(existing_row.get("auto_sync_group_card", True)),
            "publish_to_public": bool(existing_row.get("publish_to_public", True)),
            "profile_updated_at": existing_ts,
        }
        return resolved, is_stale

    if clamped_incoming_ts > 0:
        next_ts = max(clamped_incoming_ts, existing_ts)
    else:
        next_ts = max(now_ms, existing_ts + 1)

    resolved = {
        "nickname": final_nickname,
        "avatar_text": final_avatar,
        "plans_json": sanitize_json_value(
            plans if plans is not None else (existing_row.get("plans_json") or [])
        ),
        "plans_date_key": (
            today_key if plans is not None else (existing_row.get("plans_date_key") or "")
        ),
        "groups_json": sanitize_json_value(
            groups if groups is not None else (existing_row.get("groups_json") or [])
        ),
        "selected_group_id": (
            selected_group_id
            if selected_group_id is not None
            else (existing_row.get("selected_group_id") or "")
        ),
        "auto_sync_group_card": (
            bool(auto_sync_group_card)
            if auto_sync_group_card is not None
            else bool(existing_row.get("auto_sync_group_card", True))
        ),
        "publish_to_public": (
            bool(publish_to_public)
            if publish_to_public is not None
            else bool(existing_row.get("publish_to_public", True))
        ),
        "profile_updated_at": next_ts,
    }
    return resolved, False
