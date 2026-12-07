import unittest
from datetime import date

from backend.daily_state import (
    is_plan_scheduled_for_date,
    normalize_groups_for_date,
    normalize_plans_for_date,
)


class PlanSchedulingTests(unittest.TestCase):
    def test_daily_weekly_monthly_and_inactive_scheduling(self) -> None:
        monday = date(2026, 12, 7)
        sunday = date(2026, 12, 6)
        saturday = date(2026, 12, 12)

        self.assertTrue(is_plan_scheduled_for_date({"cycleType": "daily"}, monday))
        self.assertTrue(
            is_plan_scheduled_for_date(
                {"cycleType": "weekly", "days": ["0", 1, "6", "bad", 1.5]}, sunday
            )
        )
        self.assertTrue(
            is_plan_scheduled_for_date(
                {"cycleType": "weekly", "days": ["0", 1, "6", "bad"]}, monday
            )
        )
        self.assertTrue(
            is_plan_scheduled_for_date(
                {"cycleType": "weekly", "days": ["0", 1, "6", "bad"]}, saturday
            )
        )
        self.assertTrue(
            is_plan_scheduled_for_date(
                {"cycleType": "monthly", "dates": ["7", 15, None]}, monday
            )
        )
        self.assertFalse(
            is_plan_scheduled_for_date(
                {"cycleType": "daily", "active": False}, monday
            )
        )


class PlanNormalizationTests(unittest.TestCase):
    def test_legacy_cross_day_regression_on_monday(self) -> None:
        plans = [
            {
                "name": "力量训练工作日版",
                "cycleType": "weekly",
                "days": [1, 3, 5, 2, 4],
                "forToday": False,
                "completedToday": False,
                "checkinData": None,
            },
            {
                "name": "十公里阈值跑",
                "cycleType": "weekly",
                "days": [0],
                "forToday": True,
                "completedToday": True,
                "checkinData": {"time": "21:42"},
            },
            {
                "name": "徒步",
                "cycleType": "weekly",
                "days": [6],
                "forToday": True,
                "completedToday": True,
                "checkinData": {"time": "21:42"},
            },
            {
                "name": "跑步五公里",
                "cycleType": "weekly",
                "days": [3, 2, 4],
                "forToday": True,
                "completedToday": False,
                "checkinData": None,
            },
        ]

        normalized, changed = normalize_plans_for_date(
            plans, "", date(2026, 12, 7), []
        )

        self.assertTrue(changed)
        self.assertEqual(
            [plan["forToday"] for plan in normalized],
            [True, False, False, False],
        )
        self.assertEqual(
            [plan["completedToday"] for plan in normalized],
            [False, False, False, False],
        )
        self.assertTrue(all(plan["checkinData"] is None for plan in normalized))
        self.assertTrue(plans[1]["completedToday"])
        self.assertEqual(plans[1]["checkinData"], {"time": "21:42"})

    def test_cross_day_reconciles_real_checkin_and_ignores_custom_checkin(self) -> None:
        plans = [
            {
                "name": "力量训练",
                "categoryId": "strength",
                "cycleType": "weekly",
                "days": [1],
                "completedToday": False,
            },
            {
                "name": "跑步",
                "categoryId": "run",
                "cycleType": "weekly",
                "days": [2],
                "completedToday": True,
            },
        ]
        checkins = [
            {
                "plan_name": "跑步",
                "category_id": "run",
                "actual_text": "临时冲刺",
                "is_custom": True,
                "mood": "轻松",
                "time_str": "08:30",
            },
            {
                "plan_name": "力量训练",
                "category_id": "strength",
                "actual_text": "完成 5 组",
                "is_custom": False,
                "mood": "",
                "time_str": "07:10",
            },
        ]

        normalized, changed = normalize_plans_for_date(
            plans, "2026-12-06", date(2026, 12, 7), checkins
        )

        self.assertTrue(changed)
        self.assertTrue(normalized[0]["forToday"])
        self.assertTrue(normalized[0]["completedToday"])
        self.assertEqual(
            normalized[0]["checkinData"],
            {
                "mood": "状态爆棚",
                "time": "07:10",
                "duration": "按计划完成",
                "isCustom": False,
                "actualText": "完成 5 组",
            },
        )
        self.assertFalse(normalized[1]["forToday"])
        self.assertFalse(normalized[1]["completedToday"])
        self.assertIsNone(normalized[1]["checkinData"])

    def test_same_day_preserves_manual_state_and_reconciles_missing_completion(self) -> None:
        edited_checkin_data = {
            "mood": "自定义心情",
            "time": "06:00",
            "duration": "自定义记录",
            "isCustom": False,
            "actualText": "手动编辑",
        }
        plans = [
            {
                "name": "休息日散步",
                "categoryId": "walk",
                "cycleType": "weekly",
                "days": [2],
                "forToday": True,
                "completedToday": True,
                "checkinData": edited_checkin_data,
            },
            {
                "name": "力量训练",
                "categoryId": "strength",
                "cycleType": "weekly",
                "days": [1],
                "forToday": False,
                "completedToday": False,
                "checkinData": None,
            },
        ]
        checkins = [
            {
                "plan_name": "休息日散步",
                "category_id": "walk",
                "actual_text": "数据库版本",
                "is_custom": False,
                "mood": "普通",
                "time_str": "07:00",
            },
            {
                "plan_name": "力量训练",
                "category_id": "strength",
                "actual_text": "完成训练",
                "is_custom": False,
                "mood": "很好",
                "time_str": "08:00",
            },
        ]

        normalized, changed = normalize_plans_for_date(
            plans, "2026-12-07", date(2026, 12, 7), checkins
        )

        self.assertTrue(changed)
        self.assertTrue(normalized[0]["forToday"])
        self.assertIs(normalized[0]["checkinData"], edited_checkin_data)
        self.assertTrue(normalized[1]["forToday"])
        self.assertTrue(normalized[1]["completedToday"])
        self.assertEqual(normalized[1]["checkinData"]["actualText"], "完成训练")


class GroupNormalizationTests(unittest.TestCase):
    def test_cross_day_resets_cards_with_and_without_database_rows(self) -> None:
        groups = [
            {
                "id": "group-with-card",
                "dailyCard": {
                    "dateKey": "2026-12-06",
                    "sentToday": True,
                    "activityId": "old-activity",
                    "memberCount": 12,
                    "lastSyncTime": "21:42",
                },
            },
            {
                "id": "group-without-card",
                "dailyCard": {
                    "dateKey": "2026-12-06",
                    "sentToday": True,
                    "activityId": "old-activity-2",
                    "memberCount": 8,
                    "lastSyncTime": "20:00",
                },
            },
        ]
        rows = {
            "group-with-card": {
                "activity_id": "today-activity",
                "member_count": 3,
                "room_limit": 50,
            }
        }

        normalized, changed = normalize_groups_for_date(
            groups, date(2026, 12, 7), rows
        )

        self.assertTrue(changed)
        self.assertEqual(
            normalized[0]["dailyCard"],
            {
                "dateKey": "2026-12-07",
                "sentToday": False,
                "activityId": "today-activity",
                "memberCount": 3,
                "lastSyncTime": "",
            },
        )
        self.assertEqual(
            normalized[1]["dailyCard"],
            {
                "dateKey": "2026-12-07",
                "sentToday": False,
                "activityId": "",
                "memberCount": 0,
                "lastSyncTime": "",
            },
        )
        self.assertEqual(groups[0]["dailyCard"]["dateKey"], "2026-12-06")

    def test_same_day_syncs_member_count_and_missing_activity_id(self) -> None:
        groups = [
            {
                "id": "group-1",
                "dailyCard": {
                    "dateKey": "2026-12-07",
                    "sentToday": True,
                    "activityId": "",
                    "memberCount": 2,
                    "lastSyncTime": "08:00",
                },
            }
        ]

        normalized, changed = normalize_groups_for_date(
            groups,
            date(2026, 12, 7),
            {"group-1": {"activity_id": "activity-1", "member_count": 5}},
        )

        self.assertTrue(changed)
        self.assertEqual(normalized[0]["dailyCard"]["memberCount"], 5)
        self.assertEqual(normalized[0]["dailyCard"]["activityId"], "activity-1")
        self.assertTrue(normalized[0]["dailyCard"]["sentToday"])
        self.assertEqual(normalized[0]["dailyCard"]["lastSyncTime"], "08:00")


if __name__ == "__main__":
    unittest.main()
