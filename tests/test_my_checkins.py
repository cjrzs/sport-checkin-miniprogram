import unittest

from backend.checkin_queries import (
    build_my_checkins_query,
    format_checkin_row,
    slice_my_checkins_page,
)


def _sample_row(row_id: int, is_public: bool = True, date_key: str = "2026-12-07") -> dict:
    return {
        "id": row_id,
        "openid": "oUser123",
        "user_name": "运动搭子",
        "avatar_text": "子",
        "category_id": "run",
        "plan_name": "慢跑 5 公里",
        "actual_text": "完成 5 公里",
        "is_custom": False,
        "mood": "状态爆棚",
        "total_days": 4,
        "time_str": "20:15",
        "date_key": date_key,
        "group_id": "",
        "is_public": is_public,
        "likes": 2,
        "liked": False,
    }


class MyCheckinsQueryTests(unittest.TestCase):
    def test_build_query_without_optional_filters(self) -> None:
        sql, params = build_my_checkins_query(openid=" oUser123 ", limit=20, offset=0)

        self.assertIn("WHERE c.openid = %s", sql)
        self.assertNotIn("c.is_public", sql)
        self.assertNotIn("c.category_id = %s", sql)
        self.assertNotIn("c.date_key = %s", sql)
        self.assertEqual(params, ["oUser123", "oUser123", 21, 0])

    def test_build_query_with_category_and_date(self) -> None:
        sql, params = build_my_checkins_query(
            openid="oUser123",
            category_id="gym",
            date_key="2026-12-07",
            limit=10,
            offset=5,
        )

        self.assertIn("c.category_id = %s", sql)
        self.assertIn("c.date_key = %s", sql)
        self.assertEqual(params, ["oUser123", "oUser123", "gym", "2026-12-07", 11, 5])

    def test_format_preserves_private_flag(self) -> None:
        formatted = format_checkin_row(_sample_row(7, is_public=False))
        self.assertEqual(formatted["id"], "7")
        self.assertFalse(formatted["isPublic"])
        self.assertEqual(formatted["likes"], 2)

    def test_slice_page_sets_has_more(self) -> None:
        rows = [_sample_row(1), _sample_row(2), _sample_row(3)]
        records, has_more = slice_my_checkins_page(rows, limit=2)

        self.assertTrue(has_more)
        self.assertEqual([r["id"] for r in records], ["1", "2"])

        records_exact, has_more_exact = slice_my_checkins_page(rows[:2], limit=2)
        self.assertFalse(has_more_exact)
        self.assertEqual(len(records_exact), 2)


if __name__ == "__main__":
    unittest.main()
