# backend/main.py
import json
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from backend.checkin_queries import (
    build_my_checkins_query,
    format_checkin_row,
    slice_my_checkins_page,
)
from backend.config import CORS_ALLOW_ORIGINS
from backend.daily_state import (
    format_date_key,
    get_beijing_today,
    normalize_groups_for_date,
    normalize_plans_for_date,
)
from backend.db import get_conn, init_db
from backend.profile_sync import normalize_timestamp_ms, resolve_profile_update
from backend.text_utils import (
    extract_avatar_symbol,
    resolve_avatar_text,
    sanitize_json_value,
    sanitize_text,
)
from backend.validators import (
    SlidingWindowRateLimiter,
    is_security_scanner_ua,
    validate_activity_id,
    validate_category_id,
    validate_date_key,
    validate_group_id,
    validate_openid,
    validate_safe_text,
    validate_time_str,
)
from backend.wechat import (
    check_text_safety,
    code2session,
    create_activity_id,
    has_wechat_credentials,
    set_updatable_msg,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="律动打卡后端服务",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOW_ORIGINS or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_checkin_rate_limiter = SlidingWindowRateLimiter()
_profile_rate_limiter = SlidingWindowRateLimiter()
_prepare_card_rate_limiter = SlidingWindowRateLimiter()
_like_rate_limiter = SlidingWindowRateLimiter()


def _raise_bad_request_on_value_error(exc: ValueError) -> None:
    raise HTTPException(status_code=400, detail=str(exc)) from exc


class WechatLoginRequest(BaseModel):
    code: str
    nickname: Optional[str] = None
    avatarText: Optional[str] = None


class UserProfileSyncRequest(BaseModel):
    openid: str
    nickname: Optional[str] = None
    avatarText: Optional[str] = None
    plans: Optional[List[Dict[str, Any]]] = None
    groups: Optional[List[Dict[str, Any]]] = None
    selectedGroupId: Optional[str] = None
    autoSyncGroupCard: Optional[bool] = None
    publishToPublic: Optional[bool] = None
    profileUpdatedAt: Optional[int] = None
    plansUpdatedAt: Optional[int] = None
    allowClearPlans: Optional[bool] = None


class PrepareCardRequest(BaseModel):
    openid: str = ""
    groupId: str
    groupName: str = "运动打卡群"
    dateKey: str
    roomLimit: int = Field(default=50, ge=2, le=500)
    memberCount: int = Field(default=0, ge=0)


class CheckinRecordPayload(BaseModel):
    userName: str = "运动搭子"
    avatarText: str = "运"
    categoryId: str = "run"
    planName: str = "运动打卡"
    actualText: str = ""
    isCustom: bool = False
    mood: str = "状态爆棚"
    time: str = ""


class CreateCheckinRequest(BaseModel):
    openid: str
    dateKey: str
    isPublic: bool = True
    groupId: str = ""
    groupName: str = ""
    activityId: str = ""
    roomLimit: int = Field(default=50, ge=2, le=500)
    autoSyncGroupCard: bool = True
    record: CheckinRecordPayload


class ToggleLikeRequest(BaseModel):
    checkinId: int
    openid: str


def _avatar_char(name: str, fallback: str = "运") -> str:
    return extract_avatar_symbol(name, fallback)


def _format_feed_row(row: Dict[str, Any]) -> Dict[str, Any]:
    return format_checkin_row(row)


@app.get("/api/health")
def health_check() -> Dict[str, Any]:
    return {
        "ok": True,
        "service": "sport-checkin-backend",
        "version": "2.0.0",
        "wechatReady": has_wechat_credentials(),
    }


@app.post("/api/wechat/login")
def wechat_login(req: WechatLoginRequest) -> Dict[str, Any]:
    try:
        openid = code2session(req.code)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    default_name = sanitize_text(req.nickname).strip() or f"运动搭子{openid[-4:]}"
    default_avatar = resolve_avatar_text(req.avatarText, default_name)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO users (openid, nickname, avatar_text)
                VALUES (%s, %s, %s)
                ON CONFLICT (openid) DO UPDATE
                SET updated_at = NOW()
                RETURNING openid, nickname, avatar_text, plans_json, groups_json,
                          plans_date_key, selected_group_id, auto_sync_group_card,
                          publish_to_public, profile_updated_at, plans_updated_at
                """,
                (openid, default_name, default_avatar),
            )
            user_row = cur.fetchone()

            today_date = get_beijing_today()
            today_key = format_date_key(today_date)
            raw_plans = user_row["plans_json"] if isinstance(user_row["plans_json"], list) else []
            raw_groups = (
                user_row["groups_json"] if isinstance(user_row["groups_json"], list) else []
            )

            cur.execute(
                """
                SELECT plan_name, category_id, actual_text, is_custom, mood, time_str
                FROM checkins
                WHERE openid = %s AND date_key = %s
                ORDER BY created_at DESC
                """,
                (openid, today_key),
            )
            today_checkins = cur.fetchall()

            group_ids = [
                str(group.get("id") or "").strip()
                for group in raw_groups
                if isinstance(group, dict) and str(group.get("id") or "").strip()
            ]
            today_cards_by_group: Dict[str, Dict[str, Any]] = {}
            if group_ids:
                cur.execute(
                    """
                    SELECT group_id, activity_id, member_count, room_limit
                    FROM group_daily_cards
                    WHERE date_key = %s AND group_id = ANY(%s)
                    """,
                    (today_key, group_ids),
                )
                today_cards_by_group = {row["group_id"]: row for row in cur.fetchall()}

            plans, plans_changed = normalize_plans_for_date(
                raw_plans,
                user_row.get("plans_date_key") or "",
                today_date,
                today_checkins,
            )
            groups, groups_changed = normalize_groups_for_date(
                raw_groups,
                today_date,
                today_cards_by_group,
            )

            if (
                plans_changed
                or groups_changed
                or (user_row.get("plans_date_key") or "") != today_key
            ):
                cur.execute(
                    """
                    UPDATE users
                    SET plans_json = %s::jsonb,
                        groups_json = %s::jsonb,
                        plans_date_key = %s,
                        updated_at = NOW()
                    WHERE openid = %s
                    """,
                    (
                        json.dumps(plans, ensure_ascii=False),
                        json.dumps(groups, ensure_ascii=False),
                        today_key,
                        openid,
                    ),
                )

            cur.execute(
                """
                SELECT date_key FROM user_checkin_dates
                WHERE openid = %s
                ORDER BY date_key ASC
                """,
                (openid,),
            )
            dates = [row["date_key"] for row in cur.fetchall()]

    return {
        "ok": True,
        "openid": user_row["openid"],
        "user": {
            "name": user_row["nickname"],
            "avatarText": user_row["avatar_text"],
        },
        "plans": plans,
        "groups": groups,
        "selectedGroupId": user_row["selected_group_id"] or "",
        "autoSyncGroupCard": bool(user_row["auto_sync_group_card"]),
        "publishToPublic": bool(user_row["publish_to_public"]),
        "profileUpdatedAt": normalize_timestamp_ms(user_row.get("profile_updated_at")),
        "plansUpdatedAt": normalize_timestamp_ms(user_row.get("plans_updated_at")),
        "plansDateKey": today_key,
        "checkinDates": dates,
    }


@app.post("/api/user/profile")
def sync_user_profile(req: UserProfileSyncRequest) -> Dict[str, Any]:
    """同步用户昵称、运动计划、群绑定偏好到 PostgreSQL（含微信内容安全检测）"""
    try:
        openid = validate_openid(req.openid)
        nick = (
            validate_safe_text(
                sanitize_text(req.nickname),
                field_label="昵称",
                max_len=20,
                required=True,
            )
            if req.nickname is not None
            else None
        )
        selected_group_id = (
            validate_group_id(req.selectedGroupId, required=False)
            if req.selectedGroupId is not None
            else None
        )
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    if not _profile_rate_limiter.allow(openid, limit=30, window_seconds=60.0):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

    if nick is not None:
        safe, msg = check_text_safety(nick, openid=openid, scene=1)
        if not safe:
            raise HTTPException(status_code=400, detail=msg)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE openid = %s", (openid,))
            row = cur.fetchone()
            if row is None:
                raise HTTPException(status_code=401, detail="用户未登录或身份无效")

            resolved, is_stale = resolve_profile_update(
                row,
                nickname=nick,
                avatar_text=req.avatarText,
                plans=req.plans,
                groups=req.groups,
                selected_group_id=selected_group_id,
                auto_sync_group_card=req.autoSyncGroupCard,
                publish_to_public=req.publishToPublic,
                profile_updated_at=req.profileUpdatedAt,
                plans_updated_at=req.plansUpdatedAt,
                allow_clear_plans=bool(req.allowClearPlans),
                today_key=format_date_key(get_beijing_today()),
            )

            cur.execute(
                """
                UPDATE users
                SET nickname = %s,
                    avatar_text = %s,
                    plans_json = %s::jsonb,
                    plans_date_key = %s,
                    groups_json = %s::jsonb,
                    selected_group_id = %s,
                    auto_sync_group_card = %s,
                    publish_to_public = %s,
                    profile_updated_at = %s,
                    plans_updated_at = %s,
                    updated_at = NOW()
                WHERE openid = %s
                """,
                (
                    resolved["nickname"],
                    resolved["avatar_text"],
                    json.dumps(resolved["plans_json"], ensure_ascii=False),
                    resolved["plans_date_key"],
                    json.dumps(resolved["groups_json"], ensure_ascii=False),
                    resolved["selected_group_id"],
                    resolved["auto_sync_group_card"],
                    resolved["publish_to_public"],
                    resolved["profile_updated_at"],
                    resolved["plans_updated_at"],
                    openid,
                ),
            )

    return {
        "ok": True,
        "stale": is_stale,
        "plansProtected": bool(resolved.get("plans_protected")),
        "profileUpdatedAt": resolved["profile_updated_at"],
        "plansUpdatedAt": resolved["plans_updated_at"],
        "user": {"name": resolved["nickname"], "avatarText": resolved["avatar_text"]},
    }


@app.post("/api/group-card/prepare")
def prepare_group_card(req: PrepareCardRequest) -> Dict[str, Any]:
    """方案 1：获取或创建某个微信群今日的动态消息 activity_id"""
    try:
        openid = validate_openid(req.openid, allow_empty=True)
        group_id = validate_group_id(req.groupId, required=True)
        date_key = validate_date_key(req.dateKey, check_range=True)
        group_name = validate_safe_text(
            sanitize_text(req.groupName),
            field_label="群名称",
            max_len=30,
            required=True,
        )
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    if not _prepare_card_rate_limiter.allow(
        openid or group_id, limit=20, window_seconds=60.0
    ):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

    safe, msg = check_text_safety(group_name, openid=openid, scene=1)
    if not safe:
        raise HTTPException(status_code=400, detail=msg)

    doc_id = f"{group_id}_{date_key}"

    with get_conn() as conn:
        with conn.cursor() as cur:
            if openid:
                cur.execute("SELECT 1 FROM users WHERE openid = %s", (openid,))
                if cur.fetchone() is None:
                    raise HTTPException(status_code=401, detail="用户未登录或身份无效")
            cur.execute("SELECT * FROM group_daily_cards WHERE doc_id = %s", (doc_id,))
            existing = cur.fetchone()
            if existing and existing["activity_id"] and not existing["activity_id"].startswith("local_"):
                return {
                    "ok": True,
                    "reused": True,
                    "wechatReady": has_wechat_credentials(),
                    "activityId": existing["activity_id"],
                    "memberCount": existing["member_count"],
                    "roomLimit": existing["room_limit"],
                }

    wechat_ready = has_wechat_credentials()
    if wechat_ready:
        try:
            activity_id, expiration_time = create_activity_id()
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    else:
        activity_id = f"local_{date_key}_{group_id}"
        expiration_time = 0

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO group_daily_cards (
                    doc_id, group_id, group_name, date_key, activity_id,
                    expiration_time, room_limit, member_count, checked_users
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, '[]'::jsonb)
                ON CONFLICT (doc_id) DO UPDATE
                SET group_name = EXCLUDED.group_name,
                    activity_id = EXCLUDED.activity_id,
                    expiration_time = EXCLUDED.expiration_time,
                    room_limit = EXCLUDED.room_limit,
                    updated_at = NOW()
                """,
                (
                    doc_id,
                    group_id,
                    group_name,
                    date_key,
                    activity_id,
                    expiration_time,
                    req.roomLimit,
                    req.memberCount,
                ),
            )

    return {
        "ok": True,
        "reused": False,
        "wechatReady": wechat_ready,
        "activityId": activity_id,
        "memberCount": req.memberCount,
        "roomLimit": req.roomLimit,
    }


@app.post("/api/checkins")
def create_checkin(req: CreateCheckinRequest, request: Request) -> Dict[str, Any]:
    """
    正式打卡入口：
    1. 微信文本内容安全检测（防止公开广场出现违规文本）
    2. 写入个人总打卡日期表 user_checkin_dates 并计算真实总打卡天数
    3. 写入 checkins 表（支持公开广场 + 可选绑定微信群）
    4. 若绑定了微信群且开启自动同步，调用微信 setUpdatableMsg 刷新群动态卡片
    """
    try:
        openid = validate_openid(req.openid)
        date_key = validate_date_key(req.dateKey, check_range=True)
        category_id = validate_category_id(req.record.categoryId)
        time_str = validate_time_str(req.record.time)
        user_name = validate_safe_text(
            sanitize_text(req.record.userName),
            field_label="昵称",
            max_len=20,
            required=True,
        )
        plan_name = validate_safe_text(
            sanitize_text(req.record.planName),
            field_label="计划名称",
            max_len=40,
            required=True,
        )
        actual_text = validate_safe_text(
            sanitize_text(req.record.actualText),
            field_label="实况内容",
            max_len=300,
        )
        mood = (
            validate_safe_text(
                sanitize_text(req.record.mood),
                field_label="状态",
                max_len=20,
            )
            or "状态爆棚"
        )
        group_id = (
            validate_group_id(req.groupId, required=False)
            if req.autoSyncGroupCard
            else ""
        )
        group_name = validate_safe_text(
            sanitize_text(req.groupName),
            field_label="群名称",
            max_len=30,
        )
        activity_id = validate_activity_id(req.activityId)
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    if not _checkin_rate_limiter.allow(openid, limit=6, window_seconds=60.0):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

    avatar_text = resolve_avatar_text(req.record.avatarText, user_name)
    combined_text = f"{user_name} {plan_name} {actual_text}"
    safe, msg = check_text_safety(combined_text, openid=openid, scene=2)
    if not safe:
        raise HTTPException(status_code=400, detail=msg)

    scanner_request = is_security_scanner_ua(request.headers.get("user-agent"))
    effective_is_public = req.isPublic and not scanner_request
    doc_id = f"{group_id}_{date_key}" if group_id else ""

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM users WHERE openid = %s", (openid,))
            if cur.fetchone() is None:
                raise HTTPException(status_code=401, detail="用户未登录或身份无效")

            cur.execute(
                "SELECT COUNT(*) AS cnt FROM checkins WHERE openid = %s AND date_key = %s",
                (openid, date_key),
            )
            count_row = cur.fetchone()
            if int((count_row or {}).get("cnt") or 0) >= 30:
                raise HTTPException(status_code=429, detail="今日打卡次数已达上限")

            cur.execute(
                """
                SELECT id FROM checkins
                WHERE openid = %s
                  AND date_key = %s
                  AND plan_name = %s
                  AND actual_text = %s
                  AND created_at >= NOW() - INTERVAL '10 seconds'
                LIMIT 1
                """,
                (openid, date_key, plan_name, actual_text),
            )
            if cur.fetchone() is not None:
                raise HTTPException(status_code=429, detail="请勿重复提交打卡")

            # 1. 记录总打卡日期（同一天多次运动合并为 1 个打卡日，累计总打卡天数）
            cur.execute(
                """
                INSERT INTO user_checkin_dates (openid, date_key)
                VALUES (%s, %s)
                ON CONFLICT (openid, date_key) DO NOTHING
                """,
                (openid, date_key),
            )
            cur.execute(
                "SELECT date_key FROM user_checkin_dates WHERE openid = %s ORDER BY date_key ASC",
                (openid,),
            )
            all_dates = [r["date_key"] for r in cur.fetchall()]
            total_days = len(all_dates)

            # 2. 写入打卡动态记录（公开广场 & 群圈共享同一条真实记录）
            cur.execute(
                """
                INSERT INTO checkins (
                    openid, user_name, avatar_text, category_id, plan_name,
                    actual_text, is_custom, mood, total_days, time_str,
                    date_key, is_public, group_id, likes
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 0)
                RETURNING id
                """,
                (
                    openid,
                    user_name,
                    avatar_text,
                    category_id,
                    plan_name,
                    actual_text,
                    req.record.isCustom,
                    mood,
                    total_days,
                    time_str,
                    date_key,
                    effective_is_public,
                    group_id,
                ),
            )
            inserted = cur.fetchone()

            # 3. 若绑定了群且开启同步，更新该群今日打卡人数
            final_member_count = 0
            final_room_limit = req.roomLimit
            if group_id:
                cur.execute("SELECT * FROM group_daily_cards WHERE doc_id = %s", (doc_id,))
                card_row = cur.fetchone()
                checked_users: List[str] = []
                if card_row and isinstance(card_row.get("checked_users"), list):
                    checked_users = list(card_row["checked_users"])
                if openid not in checked_users:
                    checked_users.append(openid)

                final_member_count = len(checked_users)
                final_room_limit = max(
                    int((card_row or {}).get("room_limit") or req.roomLimit),
                    final_member_count,
                )
                activity_id = (card_row or {}).get("activity_id") or activity_id

                if card_row:
                    cur.execute(
                        """
                        UPDATE group_daily_cards
                        SET group_name = COALESCE(NULLIF(%s, ''), group_name),
                            checked_users = %s::jsonb,
                            member_count = %s,
                            room_limit = %s,
                            updated_at = NOW()
                        WHERE doc_id = %s
                        """,
                        (
                            group_name,
                            json.dumps(checked_users, ensure_ascii=False),
                            final_member_count,
                            final_room_limit,
                            doc_id,
                        ),
                    )
                elif activity_id:
                    cur.execute(
                        """
                        INSERT INTO group_daily_cards (
                            doc_id, group_id, group_name, date_key, activity_id,
                            room_limit, member_count, checked_users
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        """,
                        (
                            doc_id,
                            group_id,
                            group_name or "运动打卡群",
                            date_key,
                            activity_id,
                            final_room_limit,
                            final_member_count,
                            json.dumps(checked_users, ensure_ascii=False),
                        ),
                    )

    # 4. 静默刷新微信群动态消息卡片
    card_updated = False
    wechat_error: Optional[str] = None
    if (
        not scanner_request
        and group_id
        and activity_id
        and not activity_id.startswith("local_")
        and has_wechat_credentials()
    ):
        try:
            set_updatable_msg(
                activity_id=activity_id,
                member_count=final_member_count,
                room_limit=final_room_limit,
                target_state=0,
            )
            card_updated = True
        except Exception as exc:
            wechat_error = str(exc)

    return {
        "ok": True,
        "checkinId": str(inserted["id"]) if inserted else "",
        "totalDays": total_days,
        "checkinDates": all_dates,
        "cardUpdated": card_updated,
        "wechatError": wechat_error,
        "activityId": activity_id,
        "memberCount": final_member_count,
        "roomLimit": final_room_limit,
    }


@app.get("/api/feed/public")
def get_public_feed(
    dateKey: str = Query(default=""),
    categoryId: str = Query(default="all"),
    openid: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=100),
) -> Dict[str, Any]:
    """公开打卡广场：所有用户均可查看所有公开运动打卡记录"""
    try:
        date_key = validate_date_key(dateKey, allow_empty=True)
        category_id = validate_category_id(categoryId, allow_all=True)
        viewer_openid = validate_openid(openid, allow_empty=True)
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    with get_conn() as conn:
        with conn.cursor() as cur:
            # 统计今日公开打卡人数与条数
            today_users = 0
            today_count = 0
            if date_key:
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt, COUNT(DISTINCT openid) AS users
                    FROM checkins
                    WHERE is_public = TRUE AND date_key = %s
                    """,
                    (date_key,),
                )
                stat = cur.fetchone()
                today_count = int(stat["cnt"] or 0)
                today_users = int(stat["users"] or 0)

            params: List[Any] = [viewer_openid]
            where_clauses = ["c.is_public = TRUE"]
            if category_id != "all":
                where_clauses.append("c.category_id = %s")
                params.append(category_id)
            params.append(limit)

            sql = f"""
                SELECT c.*,
                       EXISTS(
                           SELECT 1 FROM checkin_likes l
                           WHERE l.checkin_id = c.id AND l.openid = %s
                       ) AS liked
                FROM checkins c
                WHERE {' AND '.join(where_clauses)}
                ORDER BY c.created_at DESC
                LIMIT %s
            """
            cur.execute(sql, params)
            rows = cur.fetchall()

    return {
        "ok": True,
        "todayUsersCount": today_users,
        "todayCheckinsCount": today_count,
        "feed": [_format_feed_row(row) for row in rows],
    }


@app.get("/api/feed/group")
def get_group_feed(
    groupId: str = Query(...),
    dateKey: str = Query(...),
    openid: str = Query(default=""),
) -> Dict[str, Any]:
    """群打卡圈：查看指定群今日动态与群动态卡片状态"""
    try:
        group_id = validate_group_id(groupId, required=True)
        date_key = validate_date_key(dateKey)
        viewer_openid = validate_openid(openid, allow_empty=True)
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    doc_id = f"{group_id}_{date_key}"

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM group_daily_cards WHERE doc_id = %s", (doc_id,))
            card = cur.fetchone()

            cur.execute(
                """
                SELECT c.*,
                       EXISTS(
                           SELECT 1 FROM checkin_likes l
                           WHERE l.checkin_id = c.id AND l.openid = %s
                       ) AS liked
                FROM checkins c
                WHERE c.group_id = %s AND c.date_key = %s
                ORDER BY c.created_at DESC
                LIMIT 50
                """,
                (viewer_openid, group_id, date_key),
            )
            rows = cur.fetchall()

    return {
        "ok": True,
        "card": {
            "activityId": card["activity_id"],
            "memberCount": int(card["member_count"]),
            "roomLimit": int(card["room_limit"]),
        }
        if card
        else None,
        "feed": [_format_feed_row(row) for row in rows],
    }


@app.post("/api/checkins/like")
def toggle_checkin_like(req: ToggleLikeRequest) -> Dict[str, Any]:
    """真实点赞/取消点赞（每个用户每条动态防重复点赞）"""
    try:
        openid = validate_openid(req.openid)
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    if not _like_rate_limiter.allow(openid, limit=60, window_seconds=60.0):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM users WHERE openid = %s", (openid,))
            if cur.fetchone() is None:
                raise HTTPException(status_code=401, detail="用户未登录或身份无效")
            cur.execute(
                "SELECT 1 FROM checkin_likes WHERE checkin_id = %s AND openid = %s",
                (req.checkinId, openid),
            )
            exists = cur.fetchone() is not None

            if exists:
                cur.execute(
                    "DELETE FROM checkin_likes WHERE checkin_id = %s AND openid = %s",
                    (req.checkinId, openid),
                )
                cur.execute(
                    "UPDATE checkins SET likes = GREATEST(0, likes - 1) WHERE id = %s RETURNING likes",
                    (req.checkinId,),
                )
                liked = False
            else:
                cur.execute(
                    "INSERT INTO checkin_likes (checkin_id, openid) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                    (req.checkinId, openid),
                )
                cur.execute(
                    "UPDATE checkins SET likes = likes + 1 WHERE id = %s RETURNING likes",
                    (req.checkinId,),
                )
                liked = True

            updated = cur.fetchone()

    if not updated:
        raise HTTPException(status_code=404, detail="打卡记录不存在")

    return {"ok": True, "liked": liked, "likes": int(updated["likes"])}


@app.get("/api/checkins/mine")
def get_my_checkins(
    openid: str = Query(...),
    categoryId: str = Query(default="all"),
    dateKey: str = Query(default=""),
    limit: int = Query(default=30, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> Dict[str, Any]:
    """个人打卡记录：返回当前用户全部打卡（含公开与仅自己可见），支持分类/日期筛选与分页"""
    try:
        uid = validate_openid(openid)
        cat = validate_category_id(categoryId, allow_all=True)
        date_key = validate_date_key(dateKey, allow_empty=True)
    except ValueError as exc:
        _raise_bad_request_on_value_error(exc)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM user_checkin_dates WHERE openid = %s",
                (uid,),
            )
            days_row = cur.fetchone()
            total_days = int((days_row or {}).get("cnt") or 0)

            cur.execute(
                """
                SELECT COUNT(*) AS cnt, COALESCE(SUM(likes), 0) AS likes
                FROM checkins
                WHERE openid = %s
                """,
                (uid,),
            )
            stat_row = cur.fetchone()
            total_checkins = int((stat_row or {}).get("cnt") or 0)
            total_likes = int((stat_row or {}).get("likes") or 0)

            sql, params = build_my_checkins_query(
                openid=uid,
                category_id=cat,
                date_key=date_key,
                limit=limit,
                offset=offset,
            )
            cur.execute(sql, params)
            rows = cur.fetchall()

    records, has_more = slice_my_checkins_page(rows, limit)

    return {
        "ok": True,
        "summary": {
            "totalDays": total_days,
            "totalCheckins": total_checkins,
            "totalLikes": total_likes,
        },
        "hasMore": has_more,
        "records": records,
    }
