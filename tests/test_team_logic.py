# tests/test_team_logic.py
import unittest

from backend.team_logic import (
    build_member_progress,
    compute_end_date,
    compute_team_summary,
    compute_team_timeline,
    validate_team_id,
)


class TeamLogicTests(unittest.TestCase):
    def test_validate_team_id(self) -> None:
        self.assertEqual(validate_team_id("team_a1b2c3d4e5f6"), "team_a1b2c3d4e5f6")
        with self.assertRaises(ValueError):
            validate_team_id("ab")
        with self.assertRaises(ValueError):
            validate_team_id("team;drop")

    def test_compute_end_date(self) -> None:
        self.assertEqual(compute_end_date("2026-12-08", 7), "2026-12-14")
        self.assertEqual(compute_end_date("2026-12-08", 1), "2026-12-08")

    def test_compute_team_timeline_states(self) -> None:
        upcoming = compute_team_timeline("2026-12-10", "2026-12-16", 7, "2026-12-08")
        self.assertEqual(upcoming["status"], "upcoming")
        self.assertEqual(upcoming["currentDayIndex"], 0)
        self.assertEqual(upcoming["daysRemaining"], 7)

        active = compute_team_timeline("2026-12-08", "2026-12-14", 7, "2026-12-10")
        self.assertEqual(active["status"], "active")
        self.assertEqual(active["currentDayIndex"], 3)
        self.assertEqual(active["daysRemaining"], 5)

        ended = compute_team_timeline("2026-12-01", "2026-12-07", 7, "2026-12-08")
        self.assertEqual(ended["status"], "ended")
        self.assertEqual(ended["currentDayIndex"], 7)
        self.assertEqual(ended["daysRemaining"], 0)

    def test_member_progress_sorting_and_summary(self) -> None:
        members = [
            {"openid": "user_a_1234", "nickname": "小王", "avatar_text": "王", "role": "leader"},
            {"openid": "user_b_1234", "nickname": "小李", "avatar_text": "李", "role": "member"},
            {"openid": "user_c_1234", "nickname": "小张", "avatar_text": "张", "role": "member"},
        ]
        member_dates = {
            "user_a_1234": {"2026-12-08", "2026-12-09"},
            "user_b_1234": {"2026-12-08", "2026-12-09", "2026-12-10"},
            "user_c_1234": {"2026-12-10"},
        }
        progress = build_member_progress(members, member_dates, "2026-12-10", target_days=3)

        # 今日已打卡者排前面，再按完成天数降序
        self.assertEqual([m["openid"] for m in progress], ["user_b_1234", "user_c_1234", "user_a_1234"])
        self.assertTrue(progress[0]["achieved"])
        self.assertEqual(progress[0]["progressPercent"], 100)
        self.assertFalse(progress[2]["checkedToday"])

        team_row = {
            "id": "team_demo1234",
            "name": "7天晨跑小队",
            "description": "一起早起",
            "category_id": "run",
            "duration_days": 7,
            "target_days": 3,
            "start_date": "2026-12-08",
            "end_date": "2026-12-14",
            "is_public": True,
            "max_members": 20,
            "creator_openid": "user_a_1234",
        }
        summary = compute_team_summary(team_row, progress, "user_a_1234", "2026-12-10")
        self.assertEqual(summary["memberCount"], 3)
        self.assertEqual(summary["todayCheckedCount"], 2)
        self.assertEqual(summary["achievedCount"], 1)
        self.assertEqual(summary["totalTargetDays"], 9)
        self.assertEqual(summary["totalCompletedDays"], 6)
        self.assertEqual(summary["overallPercent"], 67)
        self.assertTrue(summary["joined"])
        self.assertTrue(summary["isLeader"])
        self.assertEqual(summary["myCompletedDays"], 2)
        self.assertFalse(summary["checkedToday"])


if __name__ == "__main__":
    unittest.main()
