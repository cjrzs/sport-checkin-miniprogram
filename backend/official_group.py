# backend/official_group.py
import base64
import binascii
from typing import Any, Dict, Optional, Tuple

MAX_QR_BYTES = 2 * 1024 * 1024  # 2 MB

DEFAULT_TITLE = "官方运动打卡群"
DEFAULT_SUBTITLE = "加入官方微信群，找运动搭子互相监督"
DEFAULT_NOTICE = "长按下方二维码识别入群，如二维码过期请联系群主更新"


def detect_image_mime(data: bytes) -> str:
    if len(data) >= 8 and data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(data) >= 3 and data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return ""


def decode_and_validate_qr_base64(raw_b64: str) -> Tuple[bytes, str]:
    text = (raw_b64 or "").strip()
    if not text:
        raise ValueError("二维码图片数据不能为空")

    if text.startswith("data:") and "," in text:
        text = text.split(",", 1)[1].strip()

    try:
        raw_bytes = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("图片编码格式无效") from exc

    if len(raw_bytes) < 16:
        raise ValueError("图片文件过小或已损坏")
    if len(raw_bytes) > MAX_QR_BYTES:
        raise ValueError("图片不能超过 2MB，请压缩后再上传")

    mime = detect_image_mime(raw_bytes)
    if not mime:
        raise ValueError("仅支持 PNG / JPG / WebP 格式的二维码图片")

    return raw_bytes, mime


def format_official_group_response(
    row: Optional[Dict[str, Any]],
    *,
    is_admin: bool,
) -> Dict[str, Any]:
    if not row:
        return {
            "ok": True,
            "enabled": False,
            "isAdmin": is_admin,
            "title": DEFAULT_TITLE,
            "subtitle": DEFAULT_SUBTITLE,
            "notice": DEFAULT_NOTICE,
            "expireDate": "",
            "hasQr": False,
            "qrVersion": 0,
            "qrUrl": "",
        }

    qr_version = int(row.get("qr_version") or 0)
    has_qr = bool(row.get("has_qr") if "has_qr" in row else (qr_version > 0 and bool(row.get("qr_mime"))))
    qr_url = f"/api/official-group/qr?v={qr_version}" if has_qr and qr_version > 0 else ""

    return {
        "ok": True,
        "enabled": bool(row.get("enabled", False)),
        "isAdmin": is_admin,
        "title": str(row.get("title") or DEFAULT_TITLE),
        "subtitle": str(row.get("subtitle") or DEFAULT_SUBTITLE),
        "notice": str(row.get("notice") or DEFAULT_NOTICE),
        "expireDate": str(row.get("expire_date") or ""),
        "hasQr": has_qr,
        "qrVersion": qr_version,
        "qrUrl": qr_url,
    }
