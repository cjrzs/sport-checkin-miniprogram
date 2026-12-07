"""Query and formatting helpers for personal and feed check-in records."""

from typing import Any, Dict, List, Tuple


def format_checkin_row(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": str(row["id"]),
        "openid": row["openid"],
        "userName": row["user_name"],
        "avatarText": row["avatar_text"],
        "categoryId": row["category_id"],
        "planName": row["plan_name"],
        "actualText": row["actual_text"],
        "isCustom": bool(row["is_custom"]),
        "mood": row["mood"],
        "totalDays": int(row["total_days"]),
        "time": row["time_str"],
        "dateKey": row["date_key"],
        "groupId": row["group_id"],
        "isPublic": bool(row.get("is_public", True)),
        "likes": int(row["likes"]),
        "liked": bool(row.get("liked", False)),
    }


def build_my_checkins_query(
    openid: str,
    category_id: str = "all",
    date_key: str = "",
    limit: int = 30,
    offset: int = 0,
) -> Tuple[str, List[Any]]:
    uid = (openid or "").strip()
    cat = (category_id or "all").strip()
    target_date = (date_key or "").strip()

    params: List[Any] = [uid, uid]
    where_clauses = ["c.openid = %s"]
    if cat and cat != "all":
        where_clauses.append("c.category_id = %s")
        params.append(cat)
    if target_date:
        where_clauses.append("c.date_key = %s")
        params.append(target_date)

    params.extend([limit + 1, offset])
    sql = f"""
        SELECT c.*,
               EXISTS(
                   SELECT 1 FROM checkin_likes l
                   WHERE l.checkin_id = c.id AND l.openid = %s
               ) AS liked
        FROM checkins c
        WHERE {' AND '.join(where_clauses)}
        ORDER BY c.date_key DESC, c.created_at DESC
        LIMIT %s OFFSET %s
    """
    return sql, params


def slice_my_checkins_page(
    rows: List[Dict[str, Any]],
    limit: int,
) -> Tuple[List[Dict[str, Any]], bool]:
    has_more = len(rows) > limit
    page_rows = [format_checkin_row(row) for row in rows[:limit]]
    return page_rows, has_more
