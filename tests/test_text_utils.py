import unittest

from backend.text_utils import (
    extract_avatar_symbol,
    resolve_avatar_text,
    sanitize_json_value,
    sanitize_text,
)


class SanitizeTextTests(unittest.TestCase):
    def test_preserves_valid_emoji(self) -> None:
        for value in ("干杯🥂", "夜跑🏃‍♂️", "加油💪🔥"):
            with self.subTest(value=value):
                self.assertEqual(sanitize_text(value), value)

    def test_repairs_surrogate_pair(self) -> None:
        self.assertEqual(sanitize_text("\ud83e\udd42"), "🥂")

    def test_strips_orphaned_surrogates(self) -> None:
        self.assertEqual(sanitize_text("\udd42"), "")
        self.assertEqual(sanitize_text("abc\udd42def"), "abcdef")

    def test_result_is_always_utf8_encodable(self) -> None:
        values = [None, "\ud83e\udd42", "\udd42", "abc\ud83edef", "夜跑🏃‍♂️"]
        for value in values:
            with self.subTest(value=repr(value)):
                sanitize_text(value).encode("utf-8")


class ExtractAvatarSymbolTests(unittest.TestCase):
    def test_extracts_last_complete_cluster(self) -> None:
        cases = {
            "动动你的小小灰质细胞": "胞",
            "干杯🥂": "🥂",
            "爱心❤️": "❤️",
            "夜跑🏃‍♂️": "🏃‍♂️",
            "坚持🏃🏽": "🏃🏽",
            "中国🇨🇳": "🇨🇳",
            "🇨🇳🇺🇸": "🇺🇸",
            "冲1️⃣": "1️⃣",
            "": "运",
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(extract_avatar_symbol(name), expected)


class ResolveAvatarTextTests(unittest.TestCase):
    def test_recovers_broken_javascript_fragments(self) -> None:
        cases = (
            ("\udd42", "干杯🥂", "🥂"),
            ("\ufe0f", "夜跑🏃‍♂️", "🏃‍♂️"),
            ("🏽", "坚持🏃🏽", "🏃🏽"),
            ("🇳", "中国🇨🇳", "🇨🇳"),
        )
        for requested, name, expected in cases:
            with self.subTest(requested=repr(requested), name=name):
                self.assertEqual(resolve_avatar_text(requested, name), expected)

    def test_preserves_valid_custom_emoji(self) -> None:
        self.assertEqual(resolve_avatar_text("🔥", "干杯🥂"), "🔥")


class SanitizeJsonValueTests(unittest.TestCase):
    def test_recursively_cleans_nested_values_and_keys(self) -> None:
        value = {
            "plan\udd42": ["跑步🏃‍♂️", {"note": "加油\udd42🔥"}],
            "group": {"name": "夜跑群🥂", "avatar": "\ud83e\udd42"},
        }

        self.assertEqual(
            sanitize_json_value(value),
            {
                "plan": ["跑步🏃‍♂️", {"note": "加油🔥"}],
                "group": {"name": "夜跑群🥂", "avatar": "🥂"},
            },
        )


if __name__ == "__main__":
    unittest.main()
