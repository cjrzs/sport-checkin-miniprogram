# backend/team_logic.py
import re
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Set

TEAM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")


def validate_team_id(team_id: str) -> str:
    value = (team_id or "").strip()
    if TEAM_ID_RE.fullmatch(value) is None:
        raise ValueError("小队 ID 格式无效")
    return value


def compute_end_date(start_date: str, duration_days: int) -> str:
    days = max(1, int(duration_days))
    start = date.fromisoformat(start_date)
    return (start + timedelta(days=days - 1)).isoformat()


def compute_team_timeline(
    start_date: str,
    end_date: str,
    duration_days: int,
    today_key: str,
) -> Dict[str, Any]:
    start = date.fromisoformat(start_date)
    end = date.fromisoformat(end_date)
    today = date.fromisoformat(today_key)
    total_days = max(1, int(duration_days or ((end - start).days + 1)))

    if today < start:
        return {
            "status": "upcoming",
            "currentDayIndex": 0,
            "daysRemaining": total_days,
        }
    if today > end:
        return {
            "status": "ended",
            "currentDayIndex": total_days,
            "daysRemaining": 0,
        }

    elapsed = (today - start).days + 1
    remaining = max(0, (end - today).days + 1)
    return {
        "status": "active",
        "currentDayIndex": min(total_days, max(1, elapsed)),
        "daysRemaining": remaining,
    }


def build_member_progress(
    members: Iterable[Dict[str, Any]],
    member_dates: Dict[str, Set[str]],
    today_key: str,
    target_days: int,
) -> List[Dict[str, Any]]:
    goal = max(1, int(target_days))
    rows: List[Dict[str, Any]] = []
    for idx, member in enumerate(members):
        openid = str(member.get("openid") or "")
        dates = member_dates.get(openid) or set()
        completed_days = len(dates)
        checked_today = today_key in dates
        percent = min(100, int(round((completed_days / goal) * 100)))
        rows.append(
            {
                "openid": openid,
                "userName": str(member.get("nickname") or member.get("user_name") or "运动搭子"),
                "avatarText": str(member.get("avatar_text") or "运"),
                "role": str(member.get("role") or "member"),
                "checkedToday": checked_today,
                "completedDays": completed_days,
                "targetDays": goal,
                "progressPercent": percent,
                "achieved": completed_days >= goal,
                "_order": idx,
            }
        )

    rows.sort(
        key=lambda item: (
            0 if item["checkedToday"] else 1,
            -item["completedDays"],
            0 if item["role"] == "leader" else 1,
            item["_order"],
        )
    )
    for item in rows:
        item.pop("_order", None)
    return rows


def compute_team_summary(
    team_row: Dict[str, Any],
    members_progress: List[Dict[str, Any]],
    viewer_openid: str,
    today_key: str,
) -> Dict[str, Any]:
    duration_days = max(1, int(team_row.get("duration_days") or 7))
    target_days = max(1, min(duration_days, int(team_row.get("target_days") or duration_days)))
    start_date = str(team_row.get("start_date") or today_key)
    end_date = str(team_row.get("end_date") or compute_end_date(start_date, duration_days))
    timeline = compute_team_timeline(start_date, end_date, duration_days, today_key)

    member_count = len(members_progress)
    today_checked_count = sum(1 for m in members_progress if m["checkedToday"])
    achieved_count = sum(1 for m in members_progress if m["achieved"])
    total_target_days = member_count * target_days
    total_completed_days = sum(min(m["completedDays"], target_days) for m in members_progress)
    overall_percent = (
        min(100, int(round((total_completed_days / total_target_days) * 100)))
        if total_target_days > 0
        else 0
    )

    viewer_member: Optional[Dict[str, Any]] = None
    if viewer_openid:
        for m in members_progress:
            if m["openid"] == viewer_openid:
                viewer_member = m
                break

    return {
        "id": str(team_row["id"]),
        "name": str(team_row["name"]),
        "description": str(team_row.get("description") or ""),
        "categoryId": str(team_row.get("category_id") or "all"),
        "durationDays": duration_days,
        "targetDays": target_days,
        "startDate": start_date,
        "endDate": end_date,
        "isPublic": bool(team_row.get("is_public", True)),
        "maxMembers": int(team_row.get("max_members") or 30),
        "creatorOpenid": str(team_row.get("creator_openid") or ""),
        "memberCount": member_count,
        "todayCheckedCount": today_checked_count,
        "achievedCount": achieved_count,
        "totalTargetDays": total_target_days,
        "totalCompletedDays": total_completed_days,
        "overallPercent": overall_percent,
        "status": timeline["status"],
        "currentDayIndex": timeline["currentDayIndex"],
        "daysRemaining": timeline["daysRemaining"],
        "joined": viewer_member is not None,
        "isLeader": bool(viewer_member and viewer_member["role"] == "leader"),
        "myCompletedDays": int(viewer_member["completedDays"]) if viewer_member else 0,
        "checkedToday": bool(viewer_member["checkedToday"]) if viewer_member else False,
    }
