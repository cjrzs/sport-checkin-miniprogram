from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Tuple


BEIJING_TZ = timezone(timedelta(hours=8))


def get_beijing_today() -> date:
    return datetime.now(BEIJING_TZ).date()


def format_date_key(target_date: date) -> str:
    return target_date.strftime("%Y-%m-%d")


def _parse_int_set(value: Any) -> set[int]:
    if not isinstance(value, list):
        return set()

    parsed: set[int] = set()
    for item in value:
        if isinstance(item, bool) or not isinstance(item, (int, str)):
            continue
        try:
            parsed.add(int(item))
        except (TypeError, ValueError):
            continue
    return parsed


def is_plan_scheduled_for_date(plan: Dict[str, Any], target_date: date) -> bool:
    if plan.get("active") is False:
        return False

    cycle_type = str(plan.get("cycleType") or "daily").strip().lower()
    if cycle_type == "daily":
        return True
    if cycle_type == "weekly":
        js_weekday = (target_date.weekday() + 1) % 7
        return js_weekday in _parse_int_set(plan.get("days"))
    if cycle_type == "monthly":
        return target_date.day in _parse_int_set(plan.get("dates"))
    return bool(plan.get("forToday", False))


def _build_checkin_data(matched: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "mood": matched.get("mood") or "状态爆棚",
        "time": matched.get("time_str") or "",
        "duration": "按计划完成" if not matched.get("is_custom") else "临时加练",
        "isCustom": bool(matched.get("is_custom")),
        "actualText": matched.get("actual_text") or "",
    }


def normalize_plans_for_date(
    plans: List[Any],
    stored_date_key: str,
    target_date: date,
    today_checkins: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], bool]:
    today_key = format_date_key(target_date)
    is_same_day = (stored_date_key or "").strip() == today_key

    checkins_by_plan: Dict[Tuple[str, str], Dict[str, Any]] = {}
    checkins_by_name: Dict[str, Dict[str, Any]] = {}
    for row in today_checkins:
        if bool(row.get("is_custom")):
            continue
        plan_name = str(row.get("plan_name") or "").strip()
        category_id = str(row.get("category_id") or "").strip()
        checkins_by_plan.setdefault((plan_name, category_id), row)
        checkins_by_name.setdefault(plan_name, row)

    normalized_plans: List[Dict[str, Any]] = []
    for stored_plan in plans:
        if not isinstance(stored_plan, dict):
            continue

        plan = dict(stored_plan)
        name = str(plan.get("name") or "").strip()
        category_id = str(plan.get("categoryId") or "").strip()
        matched = checkins_by_plan.get((name, category_id)) or checkins_by_name.get(name)

        if not is_same_day:
            if matched:
                plan["completedToday"] = True
                plan["forToday"] = True
                plan["checkinData"] = _build_checkin_data(matched)
            else:
                plan["completedToday"] = False
                plan["forToday"] = is_plan_scheduled_for_date(plan, target_date)
                plan["checkinData"] = None
        elif matched and not bool(plan.get("completedToday")):
            plan["completedToday"] = True
            plan["forToday"] = True
            if not plan.get("checkinData"):
                plan["checkinData"] = _build_checkin_data(matched)

        normalized_plans.append(plan)

    changed = (not is_same_day) or normalized_plans != plans
    return normalized_plans, changed


def _safe_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def normalize_groups_for_date(
    groups: List[Any],
    target_date: date,
    today_cards_by_group: Dict[str, Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], bool]:
    today_key = format_date_key(target_date)
    normalized_groups: List[Dict[str, Any]] = []

    for stored_group in groups:
        if not isinstance(stored_group, dict):
            continue

        group = dict(stored_group)
        gid = str(group.get("id") or "").strip()
        card_row = today_cards_by_group.get(gid)
        stored_daily_card = group.get("dailyCard")

        if isinstance(stored_daily_card, dict):
            daily_card = dict(stored_daily_card)
            if daily_card.get("dateKey") != today_key:
                daily_card = {
                    "dateKey": today_key,
                    "sentToday": False,
                    "activityId": (card_row.get("activity_id") or "") if card_row else "",
                    "memberCount": _safe_int(card_row.get("member_count")) if card_row else 0,
                    "lastSyncTime": "",
                }
            elif card_row:
                daily_card["memberCount"] = max(
                    _safe_int(daily_card.get("memberCount")),
                    _safe_int(card_row.get("member_count")),
                )
                if not daily_card.get("activityId") and card_row.get("activity_id"):
                    daily_card["activityId"] = card_row["activity_id"]
            group["dailyCard"] = daily_card

        normalized_groups.append(group)

    return normalized_groups, normalized_groups != groups
