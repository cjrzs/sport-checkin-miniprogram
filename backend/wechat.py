# backend/wechat.py
import threading
import time
from typing import Any, Dict, Tuple

import httpx

from backend.config import WECHAT_APP_ID, WECHAT_APP_SECRET, WECHAT_MOCK_OPENID

_token_lock = threading.Lock()
_cached_token: str = ""
_cached_token_expires_at: float = 0.0


def has_wechat_credentials() -> bool:
    return bool(WECHAT_APP_ID and WECHAT_APP_SECRET)


def get_access_token(force_refresh: bool = False) -> str:
    """获取并缓存微信小程序接口调用凭据 access_token"""
    global _cached_token, _cached_token_expires_at

    if not has_wechat_credentials():
        raise RuntimeError("未配置 WECHAT_APP_ID 或 WECHAT_APP_SECRET，无法调用微信服务端接口")

    now = time.time()
    with _token_lock:
        if not force_refresh and _cached_token and now < _cached_token_expires_at:
            return _cached_token

        url = "https://api.weixin.qq.com/cgi-bin/token"
        params = {
            "grant_type": "client_credential",
            "appid": WECHAT_APP_ID,
            "secret": WECHAT_APP_SECRET,
        }
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(url, params=params)
            resp.raise_for_status()
            data = resp.json()

        if "access_token" not in data:
            raise RuntimeError(f"获取 access_token 失败: {data}")

        _cached_token = data["access_token"]
        expires_in = int(data.get("expires_in", 7200))
        _cached_token_expires_at = now + max(60, expires_in - 300)
        return _cached_token


def code2session(code: str) -> str:
    """通过 wx.login() 获得的 code 换取用户 openid"""
    if WECHAT_MOCK_OPENID and not WECHAT_APP_SECRET:
        return WECHAT_MOCK_OPENID

    if not has_wechat_credentials():
        raise RuntimeError("未配置 WECHAT_APP_SECRET，也未设置 WECHAT_MOCK_OPENID")

    url = "https://api.weixin.qq.com/sns/jscode2session"
    params = {
        "appid": WECHAT_APP_ID,
        "secret": WECHAT_APP_SECRET,
        "js_code": code,
        "grant_type": "authorization_code",
    }
    with httpx.Client(timeout=10.0) as client:
        resp = client.get(url, params=params)
        resp.raise_for_status()
        data = resp.json()

    openid = data.get("openid")
    if not openid:
        raise RuntimeError(f"微信 code2Session 失败: {data}")
    return str(openid)


def check_text_safety(content: str, openid: str = "", scene: int = 2) -> Tuple[bool, str]:
    """
    微信官方文本内容安全检测（msg_sec_check v2），防止公开打卡圈/昵称含违规内容导致审核不通过。
    scene: 1=资料（昵称等），2=评论/动态，3=论坛，4=社交日志
    """
    text = (content or "").strip()
    if not text or not has_wechat_credentials():
        return True, "ok"

    # v2 接口要求传入真实 openid；若为本地模拟 openid 则跳过远端检测
    if not openid or openid.startswith("local_"):
        return True, "skip_local"

    try:
        token = get_access_token()
        url = "https://api.weixin.qq.com/wxa/msg_sec_check"
        payload = {
            "content": text[:2500],
            "version": 2,
            "scene": scene,
            "openid": openid,
        }
        with httpx.Client(timeout=8.0) as client:
            resp = client.post(url, params={"access_token": token}, json=payload)
            resp.raise_for_status()
            data = resp.json()

        if data.get("errcode") in (40001, 42001):
            token = get_access_token(force_refresh=True)
            with httpx.Client(timeout=8.0) as client:
                resp = client.post(url, params={"access_token": token}, json=payload)
                resp.raise_for_status()
                data = resp.json()

        if data.get("errcode", 0) == 0:
            result = data.get("result") or {}
            suggest = result.get("suggest", "pass")
            if suggest == "risky":
                return False, "内容包含敏感或违规信息，请修改后再提交"
            return True, suggest

        # 接口返回非 0 但非内容违规（如配额/参数）时记录日志不阻断正常运动打卡
        return True, f"wechat_code_{data.get('errcode')}"
    except Exception:
        return True, "fallback_pass"


def create_activity_id() -> Tuple[str, int]:
    """调用微信官方接口创建动态消息 activity_id（有效期 24 小时）"""
    token = get_access_token()
    url = "https://api.weixin.qq.com/cgi-bin/message/wxopen/activityid/create"

    with httpx.Client(timeout=10.0) as client:
        resp = client.get(url, params={"access_token": token})
        resp.raise_for_status()
        data = resp.json()

    if data.get("errcode") in (40001, 42001):
        token = get_access_token(force_refresh=True)
        with httpx.Client(timeout=10.0) as client:
            resp = client.get(url, params={"access_token": token})
            resp.raise_for_status()
            data = resp.json()

    if data.get("errcode", 0) != 0 or not data.get("activity_id"):
        raise RuntimeError(f"创建微信动态消息 activity_id 失败: {data}")

    return str(data["activity_id"]), int(data.get("expiration_time", 0))


def set_updatable_msg(
    activity_id: str,
    member_count: int,
    room_limit: int,
    target_state: int = 0,
) -> Dict[str, Any]:
    """调用微信官方接口静默刷新微信群里的动态消息卡片人数"""
    token = get_access_token()
    url = "https://api.weixin.qq.com/cgi-bin/message/wxopen/updatablemsg/send"
    payload = {
        "activity_id": activity_id,
        "target_state": target_state,
        "template_info": {
            "parameter_list": [
                {"name": "member_count", "value": str(member_count)},
                {"name": "room_limit", "value": str(room_limit)},
            ]
        },
    }

    with httpx.Client(timeout=10.0) as client:
        resp = client.post(url, params={"access_token": token}, json=payload)
        resp.raise_for_status()
        data = resp.json()

    if data.get("errcode") in (40001, 42001):
        token = get_access_token(force_refresh=True)
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(url, params={"access_token": token}, json=payload)
            resp.raise_for_status()
            data = resp.json()

    if data.get("errcode", 0) != 0:
        raise RuntimeError(f"更新微信动态消息卡片失败: {data}")

    return data
