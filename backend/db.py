# backend/db.py
from contextlib import contextmanager
from typing import Any, Iterator

import psycopg
from psycopg.rows import dict_row

from backend.config import DATABASE_URL


@contextmanager
def get_conn() -> Iterator[psycopg.Connection[Any]]:
    conn = psycopg.connect(DATABASE_URL, row_factory=dict_row)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """初始化与平滑升级 PostgreSQL 表结构（幂等）"""
    ddl = """
    CREATE TABLE IF NOT EXISTS users (
        openid TEXT PRIMARY KEY,
        nickname TEXT NOT NULL DEFAULT '运动搭子',
        avatar_text TEXT NOT NULL DEFAULT '运',
        plans_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        plans_date_key TEXT NOT NULL DEFAULT '',
        groups_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        selected_group_id TEXT NOT NULL DEFAULT '',
        auto_sync_group_card BOOLEAN NOT NULL DEFAULT TRUE,
        publish_to_public BOOLEAN NOT NULL DEFAULT TRUE,
        profile_updated_at BIGINT NOT NULL DEFAULT 0,
        plans_updated_at BIGINT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE users ADD COLUMN IF NOT EXISTS plans_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS plans_date_key TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS groups_json JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS selected_group_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_sync_group_card BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS publish_to_public BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_updated_at BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS plans_updated_at BIGINT NOT NULL DEFAULT 0;

    UPDATE users
    SET profile_updated_at = GREATEST(1, (EXTRACT(EPOCH FROM updated_at) * 1000)::BIGINT)
    WHERE profile_updated_at = 0
      AND jsonb_typeof(plans_json) = 'array'
      AND jsonb_array_length(plans_json) > 0;

    UPDATE users
    SET plans_updated_at = GREATEST(
        1,
        COALESCE(NULLIF(profile_updated_at, 0), (EXTRACT(EPOCH FROM updated_at) * 1000)::BIGINT)
    )
    WHERE plans_updated_at = 0
      AND jsonb_typeof(plans_json) = 'array'
      AND jsonb_array_length(plans_json) > 0;

    CREATE TABLE IF NOT EXISTS user_checkin_dates (
        openid TEXT NOT NULL,
        date_key TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (openid, date_key)
    );

    CREATE TABLE IF NOT EXISTS group_daily_cards (
        doc_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        group_name TEXT NOT NULL DEFAULT '运动打卡群',
        date_key TEXT NOT NULL,
        activity_id TEXT NOT NULL,
        expiration_time BIGINT NOT NULL DEFAULT 0,
        room_limit INT NOT NULL DEFAULT 50,
        member_count INT NOT NULL DEFAULT 0,
        checked_users JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_group_daily_cards_group_date
        ON group_daily_cards (group_id, date_key);

    CREATE TABLE IF NOT EXISTS checkins (
        id BIGSERIAL PRIMARY KEY,
        openid TEXT NOT NULL,
        user_name TEXT NOT NULL DEFAULT '运动搭子',
        avatar_text TEXT NOT NULL DEFAULT '运',
        category_id TEXT NOT NULL DEFAULT 'run',
        plan_name TEXT NOT NULL DEFAULT '运动打卡',
        actual_text TEXT NOT NULL DEFAULT '',
        is_custom BOOLEAN NOT NULL DEFAULT FALSE,
        mood TEXT NOT NULL DEFAULT '状态爆棚',
        total_days INT NOT NULL DEFAULT 1,
        time_str TEXT NOT NULL DEFAULT '',
        date_key TEXT NOT NULL,
        is_public BOOLEAN NOT NULL DEFAULT TRUE,
        group_id TEXT NOT NULL DEFAULT '',
        likes INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_checkins_public_recent
        ON checkins (is_public, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_checkins_group_date
        ON checkins (group_id, date_key, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_checkins_user_date
        ON checkins (openid, date_key, created_at DESC);

    CREATE TABLE IF NOT EXISTS checkin_likes (
        checkin_id BIGINT NOT NULL REFERENCES checkins(id) ON DELETE CASCADE,
        openid TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (checkin_id, openid)
    );
    """
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(ddl)
