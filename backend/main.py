# backend/main.py
import json
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from backend.config import CORS_ALLOW_ORIGINS
from backend.db import get_conn, init_db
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
    s = (name or "").strip()
    return s[-1] if s else fallback


def _format_feed_row(row: Dict[str, Any]) -> Dict[str, Any]:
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
        "likes": int(row["likes"]),
        "liked": bool(row.get("liked", False)),
    }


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

    default_name = (req.nickname or "").strip() or f"运动搭子{openid[-4:]}"
    default_avatar = (req.avatarText or "").strip() or _avatar_char(default_name)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO users (openid, nickname, avatar_text)
                VALUES (%s, %s, %s)
                ON CONFLICT (openid) DO UPDATE
                SET updated_at = NOW()
                RETURNING openid, nickname, avatar_text, plans_json, groups_json,
                          selected_group_id, auto_sync_group_card, publish_to_public
                """,
                (openid, default_name, default_avatar),
            )
            user_row = cur.fetchone()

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
        "plans": user_row["plans_json"] if isinstance(user_row["plans_json"], list) else [],
        "groups": user_row["groups_json"] if isinstance(user_row["groups_json"], list) else [],
        "selectedGroupId": user_row["selected_group_id"] or "",
        "autoSyncGroupCard": bool(user_row["auto_sync_group_card"]),
        "publishToPublic": bool(user_row["publish_to_public"]),
        "checkinDates": dates,
    }


@app.post("/api/user/profile")
def sync_user_profile(req: UserProfileSyncRequest) -> Dict[str, Any]:
    """同步用户昵称、运动计划、群绑定偏好到 PostgreSQL（含微信内容安全检测）"""
    openid = req.openid.strip()
    if not openid:
        raise HTTPException(status_code=400, detail="缺少 openid")

    if req.nickname is not None:
        nick = req.nickname.strip()
        if not nick:
            raise HTTPException(status_code=400, detail="昵称不能为空")
        if len(nick) > 20:
            raise HTTPException(status_code=400, detail="昵称不能超过 20 个字")
        safe, msg = check_text_safety(nick, openid=openid, scene=1)
        if not safe:
            raise HTTPException(status_code=400, detail=msg)

    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO users (openid)
                VALUES (%s)
                ON CONFLICT (openid) DO NOTHING
                """,
                (openid,),
            )
            cur.execute("SELECT * FROM users WHERE openid = %s", (openid,))
            row = cur.fetchone()

            nickname = req.nickname.strip() if req.nickname is not None else row["nickname"]
            avatar_text = (
                req.avatarText.strip()
                if req.avatarText
                else (_avatar_char(nickname) if req.nickname is not None else row["avatar_text"])
            )
            plans_json = req.plans if req.plans is not None else row["plans_json"]
            groups_json = req.groups if req.groups is not None else row["groups_json"]
            selected_group_id = (
                req.selectedGroupId if req.selectedGroupId is not None else row["selected_group_id"]
            )
            auto_sync = (
                req.autoSyncGroupCard
                if req.autoSyncGroupCard is not None
                else row["auto_sync_group_card"]
            )
            pub_public = (
                req.publishToPublic if req.publishToPublic is not None else row["publish_to_public"]
            )

            cur.execute(
                """
                UPDATE users
                SET nickname = %s,
                    avatar_text = %s,
                    plans_json = %s::jsonb,
                    groups_json = %s::jsonb,
                    selected_group_id = %s,
                    auto_sync_group_card = %s,
                    publish_to_public = %s,
                    updated_at = NOW()
                WHERE openid = %s
                """,
                (
                    nickname,
                    avatar_text,
                    json.dumps(plans_json, ensure_ascii=False),
                    json.dumps(groups_json, ensure_ascii=False),
                    selected_group_id,
                    auto_sync,
                    pub_public,
                    openid,
                ),
            )

    return {
        "ok": True,
        "user": {"name": nickname, "avatarText": avatar_text},
    }


@app.post("/api/group-card/prepare")
def prepare_group_card(req: PrepareCardRequest) -> Dict[str, Any]:
    """方案 1：获取或创建某个微信群今日的动态消息 activity_id"""
    safe, msg = check_text_safety(req.groupName, openid=req.openid, scene=1)
    if not safe:
        raise HTTPException(status_code=400, detail=msg)

    doc_id = f"{req.groupId}_{req.dateKey}"

    with get_conn() as conn:
        with conn.cursor() as cur:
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
        activity_id = f"local_{req.dateKey}_{req.groupId}"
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
                    req.groupId,
                    req.groupName,
                    req.dateKey,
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
def create_checkin(req: CreateCheckinRequest) -> Dict[str, Any]:
    """
    正式打卡入口：
    1. 微信文本内容安全检测（防止公开广场出现违规文本）
    2. 写入个人总打卡日期表 user_checkin_dates 并计算真实总打卡天数
    3. 写入 checkins 表（支持公开广场 + 可选绑定微信群）
    4. 若绑定了微信群且开启自动同步，调用微信 setUpdatableMsg 刷新群动态卡片
    """
    openid = (req.openid or "").strip()
    if not openid:
        raise HTTPException(status_code=400, detail="缺少用户 openid")

    combined_text = f"{req.record.userName} {req.record.planName} {req.record.actualText}"
    safe, msg = check_text_safety(combined_text, openid=openid, scene=2)
    if not safe:
        raise HTTPException(status_code=400, detail=msg)

    group_id = (req.groupId or "").strip() if req.autoSyncGroupCard else ""
    doc_id = f"{group_id}_{req.dateKey}" if group_id else ""

    with get_conn() as conn:
        with conn.cursor() as cur:
            # 1. 记录总打卡日期（同一天多次运动合并为 1 个打卡日，累计总打卡天数）
            cur.execute(
                """
                INSERT INTO user_checkin_dates (openid, date_key)
                VALUES (%s, %s)
                ON CONFLICT (openid, date_key) DO NOTHING
                """,
                (openid, req.dateKey),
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
                    req.record.userName,
                    req.record.avatarText or _avatar_char(req.record.userName),
                    req.record.categoryId,
                    req.record.planName,
                    req.record.actualText,
                    req.record.isCustom,
                    req.record.mood,
                    total_days,
                    req.record.time,
                    req.dateKey,
                    req.isPublic,
                    group_id,
                ),
            )
            inserted = cur.fetchone()

            # 3. 若绑定了群且开启同步，更新该群今日打卡人数
            final_member_count = 0
            final_room_limit = req.roomLimit
            activity_id = req.activityId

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
                activity_id = (card_row or {}).get("activity_id") or req.activityId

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
                            req.groupName,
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
                            req.groupName or "运动打卡群",
                            req.dateKey,
                            activity_id,
                            final_room_limit,
                            final_member_count,
                            json.dumps(checked_users, ensure_ascii=False),
                        ),
                    )

    # 4. 静默刷新微信群动态消息卡片
    card_updated = False
    wechat_error: Optional[str] = None
    if group_id and activity_id and not activity_id.startswith("local_") and has_wechat_credentials():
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
    with get_conn() as conn:
        with conn.cursor() as cur:
            # 统计今日公开打卡人数与条数
            today_users = 0
            today_count = 0
            if dateKey:
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt, COUNT(DISTINCT openid) AS users
                    FROM checkins
                    WHERE is_public = TRUE AND date_key = %s
                    """,
                    (dateKey,),
                )
                stat = cur.fetchone()
                today_count = int(stat["cnt"] or 0)
                today_users = int(stat["users"] or 0)

            params: List[Any] = [openid]
            where_clauses = ["c.is_public = TRUE"]
            if categoryId and categoryId != "all":
                where_clauses.append("c.category_id = %s")
                params.append(categoryId)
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
    doc_id = f"{groupId}_{dateKey}"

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
                (openid, groupId, dateKey),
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
    openid = (req.openid or "").strip()
    if not openid:
        raise HTTPException(status_code=400, detail="缺少 openid")

    with get_conn() as conn:
        with conn.cursor() as cur:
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
