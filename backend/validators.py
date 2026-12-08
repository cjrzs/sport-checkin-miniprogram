import re
import threading
import time
from collections import deque
from datetime import date, datetime, timedelta, timezone
from typing import Deque, Dict, Optional


VALID_CATEGORIES = frozenset(
    {"run", "gym", "hike", "ball", "cycle", "swim", "yoga", "hiit", "free", "study"}
)

OPENID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
DATE_KEY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_STR_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
GROUP_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ACTIVITY_ID_RE = re.compile(r"^[A-Za-z0-9_+/=~.:-]{1,256}$")

_UNION_SELECT_RE = re.compile(r"\bunion\s+(?:all\s+)?select\b", re.IGNORECASE)
_DELAY_FUNCTION_RE = re.compile(
    r"\b(?:sleep|pg_sleep|benchmark)\s*\(", re.IGNORECASE
)
_WAITFOR_DELAY_RE = re.compile(r"\bwaitfor\s+delay\b", re.IGNORECASE)
_SCRIPT_TAG_RE = re.compile(r"<\s*/?\s*script\b", re.IGNORECASE)


def get_beijing_today() -> date:
    return datetime.now(timezone(timedelta(hours=8))).date()


def contains_exploit_payload(text: str) -> bool:
    value = text or ""
    lowered = value.lower()
    has_remote_type = '"@type"' in lowered and any(
        scheme in lowered for scheme in ("jar:", "http:", "ldap:", "rmi:")
    )
    return any(
        (
            '{"@type"' in lowered,
            has_remote_type,
            "${jndi:" in lowered,
            "cmd_inject" in lowered,
            "'%bf%27" in lowered,
            _UNION_SELECT_RE.search(value) is not None,
            _DELAY_FUNCTION_RE.search(value) is not None,
            _WAITFOR_DELAY_RE.search(value) is not None,
            _SCRIPT_TAG_RE.search(value) is not None,
        )
    )


def validate_openid(openid: str, *, allow_empty: bool = False) -> str:
    value = (openid or "").strip()
    if not value and allow_empty:
        return ""
    if OPENID_RE.fullmatch(value) is None:
        raise ValueError("openid 格式无效")
    return value


def validate_date_key(
    date_key: str,
    *,
    allow_empty: bool = False,
    check_range: bool = False,
    today: Optional[date] = None,
    max_day_skew: int = 1,
) -> str:
    value = (date_key or "").strip()
    if not value and allow_empty:
        return ""
    if DATE_KEY_RE.fullmatch(value) is None:
        raise ValueError("日期格式无效，应为 YYYY-MM-DD")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("日期格式无效，应为 YYYY-MM-DD") from exc
    if check_range:
        reference = today or get_beijing_today()
        if abs((parsed - reference).days) > max_day_skew:
            raise ValueError("打卡日期超出允许范围")
    return value


def validate_time_str(time_str: str) -> str:
    value = (time_str or "").strip()
    if value and TIME_STR_RE.fullmatch(value) is None:
        raise ValueError("时间格式无效，应为 HH:MM")
    return value


def validate_category_id(category_id: str, *, allow_all: bool = False) -> str:
    value = (category_id or "").strip()
    if allow_all and value in ("", "all"):
        return "all"
    if value not in VALID_CATEGORIES:
        raise ValueError("不支持的运动分类")
    return value


def validate_group_id(group_id: str, *, required: bool = False) -> str:
    value = (group_id or "").strip()
    if not value and not required:
        return ""
    if GROUP_ID_RE.fullmatch(value) is None:
        raise ValueError("群组 ID 格式无效")
    return value


def validate_activity_id(activity_id: str) -> str:
    value = (activity_id or "").strip()
    if value and ACTIVITY_ID_RE.fullmatch(value) is None:
        raise ValueError("动态卡片 ID 格式无效")
    return value


def validate_safe_text(
    text: str,
    *,
    field_label: str,
    max_len: int,
    required: bool = False,
) -> str:
    value = (text or "").strip()
    if required and not value:
        raise ValueError(f"{field_label}不能为空")
    if len(value) > max_len:
        raise ValueError(f"{field_label}不能超过 {max_len} 个字")
    if contains_exploit_payload(value):
        raise ValueError(f"{field_label}包含非法字符")
    return value


def is_security_scanner_ua(user_agent: Optional[str]) -> bool:
    return "tencent security team" in (user_agent or "").lower()


class SlidingWindowRateLimiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._requests: Dict[str, Deque[float]] = {}
        self._calls_since_cleanup = 0

    def allow(
        self,
        key: str,
        *,
        limit: int,
        window_seconds: float,
        now: Optional[float] = None,
    ) -> bool:
        timestamp = time.monotonic() if now is None else now
        cutoff = timestamp - window_seconds
        with self._lock:
            requests = self._requests.setdefault(key, deque())
            while requests and requests[0] <= cutoff:
                requests.popleft()

            allowed = len(requests) < limit
            if allowed:
                requests.append(timestamp)

            self._calls_since_cleanup += 1
            if self._calls_since_cleanup >= 256:
                empty_keys = [stored_key for stored_key, values in self._requests.items() if not values]
                for stored_key in empty_keys:
                    del self._requests[stored_key]
                self._calls_since_cleanup = 0

            return allowed
