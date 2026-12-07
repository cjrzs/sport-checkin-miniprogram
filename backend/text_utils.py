"""Unicode text helpers for database-safe Emoji handling."""

import unicodedata
from typing import Any, Optional


_ZWJ = "\u200d"
_KEYCAP = "\u20e3"


def _is_high_surrogate(codepoint: int) -> bool:
    return 0xD800 <= codepoint <= 0xDBFF


def _is_low_surrogate(codepoint: int) -> bool:
    return 0xDC00 <= codepoint <= 0xDFFF


def _is_regional_indicator(char: str) -> bool:
    return 0x1F1E6 <= ord(char) <= 0x1F1FF


def _is_skin_tone_modifier(char: str) -> bool:
    return 0x1F3FB <= ord(char) <= 0x1F3FF


def _is_tag_character(char: str) -> bool:
    return 0xE0020 <= ord(char) <= 0xE007F


def _is_cluster_extension(char: str) -> bool:
    return (
        char in ("\ufe0e", "\ufe0f", _KEYCAP)
        or unicodedata.category(char) in ("Mn", "Mc")
        or _is_skin_tone_modifier(char)
        or _is_tag_character(char)
    )


def sanitize_text(value: Optional[str]) -> str:
    """Return UTF-8-safe text while preserving every valid Unicode scalar."""
    if value is None:
        return ""

    result = []
    index = 0
    while index < len(value):
        codepoint = ord(value[index])
        if _is_high_surrogate(codepoint):
            if index + 1 < len(value):
                low = ord(value[index + 1])
                if _is_low_surrogate(low):
                    scalar = 0x10000 + ((codepoint - 0xD800) << 10) + (low - 0xDC00)
                    result.append(chr(scalar))
                    index += 2
                    continue
            index += 1
            continue
        if _is_low_surrogate(codepoint):
            index += 1
            continue
        result.append(value[index])
        index += 1

    return "".join(result)


def sanitize_json_value(value: Any) -> Any:
    """Recursively remove invalid surrogates from JSON-compatible values."""
    if isinstance(value, str):
        return sanitize_text(value)
    if isinstance(value, dict):
        return {
            sanitize_text(key) if isinstance(key, str) else key: sanitize_json_value(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [sanitize_json_value(item) for item in value]
    return value


def _grapheme_clusters(value: str) -> list[str]:
    clusters = []
    index = 0
    while index < len(value):
        char = value[index]
        if _is_regional_indicator(char):
            end = index + 1
            if end < len(value) and _is_regional_indicator(value[end]):
                end += 1
            clusters.append(value[index:end])
            index = end
            continue

        end = index + 1
        while end < len(value) and _is_cluster_extension(value[end]):
            end += 1
        while end + 1 < len(value) and value[end] == _ZWJ:
            end += 2
            while end < len(value) and _is_cluster_extension(value[end]):
                end += 1
        clusters.append(value[index:end])
        index = end
    return clusters


def extract_avatar_symbol(name: Optional[str], fallback: str = "运") -> str:
    """Extract the last complete visible grapheme or Emoji cluster from a name."""
    text = sanitize_text(name).strip()
    if not text:
        return sanitize_text(fallback)
    return _grapheme_clusters(text)[-1]


def _is_broken_fragment(value: str) -> bool:
    return bool(value) and all(char == _ZWJ or _is_cluster_extension(char) for char in value)


def resolve_avatar_text(
    requested_avatar: Optional[str],
    fallback_name: Optional[str],
    default_char: str = "运",
) -> str:
    """Keep a valid requested avatar or recover it from the user's full name."""
    requested = sanitize_text(requested_avatar).strip()
    if not requested or _is_broken_fragment(requested):
        return extract_avatar_symbol(fallback_name, default_char)

    if len(requested) == 1 and _is_regional_indicator(requested):
        fallback_symbol = extract_avatar_symbol(fallback_name, default_char)
        if len(fallback_symbol) == 2 and all(
            _is_regional_indicator(char) for char in fallback_symbol
        ):
            return fallback_symbol

    return requested
