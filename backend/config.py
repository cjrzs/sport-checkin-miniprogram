# backend/config.py
import os


DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://sport_checkin:sport_checkin@localhost:5432/sport_checkin",
)

WECHAT_APP_ID = os.getenv("WECHAT_APP_ID", "wx5824b11944edf972").strip()
WECHAT_APP_SECRET = os.getenv("WECHAT_APP_SECRET", "").strip()

# 本地开发未配置 WECHAT_APP_SECRET 时，可设置模拟 openid 方便联调
WECHAT_MOCK_OPENID = os.getenv("WECHAT_MOCK_OPENID", "").strip()

# 管理员 openid 白名单（逗号分隔），用于小程序内管理官方群二维码与开关
ADMIN_OPENIDS = frozenset(
    oid.strip()
    for oid in os.getenv("ADMIN_OPENIDS", "").split(",")
    if oid.strip()
)


def is_admin_openid(openid: str) -> bool:
    oid = (openid or "").strip()
    if not oid:
        return False
    if oid in ADMIN_OPENIDS:
        return True
    if WECHAT_MOCK_OPENID and oid == WECHAT_MOCK_OPENID:
        return True
    return False


CORS_ALLOW_ORIGINS = [
    origin.strip()
    for origin in os.getenv("CORS_ALLOW_ORIGINS", "*").split(",")
    if origin.strip()
]
