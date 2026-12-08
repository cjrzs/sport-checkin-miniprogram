import unittest

from backend.profile_sync import (
    MAX_FUTURE_SKEW_MS,
    clamp_client_timestamp_ms,
    normalize_timestamp_ms,
    resolve_profile_update,
)


class ProfileSyncTests(unittest.TestCase):
    def _base_row(self, **overrides):
        row = {
            "nickname": "阿凯",
            "avatar_text": "凯",
            "plans_json": [{"id": "p1", "name": "慢跑 5 公里"}],
            "plans_date_key": "2026-12-07",
            "groups_json": [{"id": "g1", "name": "晨跑群"}],
            "selected_group_id": "g1",
            "auto_sync_group_card": True,
            "publish_to_public": True,
            "profile_updated_at": 1_700_000_000_000,
        }
        row.update(overrides)
        return row

    def test_newer_timestamp_updates_profile_fields(self):
        existing = self._base_row(profile_updated_at=1_700_000_000_000)
        new_plans = [{"id": "p2", "name": "俯卧撑 50 个"}]

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=new_plans,
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=False,
            publish_to_public=False,
            profile_updated_at=1_700_000_010_000,
            today_key="2026-12-07",
            server_now_ms=1_700_000_010_000,
        )

        self.assertFalse(is_stale)
        self.assertEqual(resolved["plans_json"], new_plans)
        self.assertEqual(resolved["groups_json"], existing["groups_json"])
        self.assertFalse(resolved["auto_sync_group_card"])
        self.assertFalse(resolved["publish_to_public"])
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_010_000)

    def test_older_timestamp_is_rejected_as_stale_without_overwriting_plans(self):
        existing = self._base_row(profile_updated_at=1_700_000_050_000)

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=[],
            groups=[],
            selected_group_id="",
            auto_sync_group_card=False,
            publish_to_public=False,
            profile_updated_at=1_700_000_010_000,
            today_key="2026-12-07",
            server_now_ms=1_700_000_060_000,
        )

        self.assertTrue(is_stale)
        self.assertEqual(resolved["plans_json"], existing["plans_json"])
        self.assertEqual(resolved["groups_json"], existing["groups_json"])
        self.assertEqual(resolved["selected_group_id"], "g1")
        self.assertTrue(resolved["auto_sync_group_card"])
        self.assertTrue(resolved["publish_to_public"])
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_050_000)

    def test_same_timestamp_retry_is_idempotent(self):
        existing = self._base_row(profile_updated_at=1_700_000_050_000)
        retried_plans = [{"id": "p1", "name": "慢跑 5 公里", "completedToday": True}]

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=retried_plans,
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=1_700_000_050_000,
            today_key="2026-12-07",
            server_now_ms=1_700_000_060_000,
        )

        self.assertFalse(is_stale)
        self.assertEqual(resolved["plans_json"], retried_plans)
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_050_000)

    def test_nickname_only_update_does_not_bump_profile_timestamp(self):
        existing = self._base_row(profile_updated_at=1_700_000_050_000)

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname="新昵称🔥",
            avatar_text=None,
            plans=None,
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=None,
            today_key="2026-12-07",
            server_now_ms=1_700_000_090_000,
        )

        self.assertFalse(is_stale)
        self.assertEqual(resolved["nickname"], "新昵称🔥")
        self.assertEqual(resolved["avatar_text"], "🔥")
        self.assertEqual(resolved["plans_json"], existing["plans_json"])
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_050_000)

    def test_legacy_client_without_timestamp_cannot_wipe_nonempty_plans(self):
        existing = self._base_row(
            profile_updated_at=1_700_000_050_000,
            plans_updated_at=1_700_000_050_000,
        )

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=[],
            groups=[{"id": "g2", "name": "新群"}],
            selected_group_id="g2",
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=None,
            today_key="2026-12-08",
            server_now_ms=1_700_000_060_000,
        )

        self.assertFalse(is_stale)
        self.assertTrue(resolved["plans_protected"])
        self.assertEqual(resolved["plans_json"], existing["plans_json"])
        self.assertEqual(resolved["plans_updated_at"], 1_700_000_050_000)
        self.assertEqual(resolved["groups_json"], [{"id": "g2", "name": "新群"}])
        self.assertEqual(resolved["selected_group_id"], "g2")
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_060_000)

    def test_nonempty_plans_require_explicit_allow_clear_plans_even_with_newer_ts(self):
        existing = self._base_row(
            profile_updated_at=1_700_000_050_000,
            plans_updated_at=1_700_000_050_000,
        )

        # 未显式声明 allow_clear_plans=True 时，即便时间戳更新也不允许把非空计划清空
        blocked, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=[],
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=1_700_000_060_000,
            plans_updated_at=1_700_000_060_000,
            allow_clear_plans=False,
            today_key="2026-12-08",
            server_now_ms=1_700_000_060_000,
        )
        self.assertFalse(is_stale)
        self.assertTrue(blocked["plans_protected"])
        self.assertEqual(blocked["plans_json"], existing["plans_json"])
        self.assertEqual(blocked["plans_updated_at"], 1_700_000_050_000)

        # 用户主动删除最后一个计划（allow_clear_plans=True）允许清空
        cleared, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=[],
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=1_700_000_060_000,
            plans_updated_at=1_700_000_060_000,
            allow_clear_plans=True,
            today_key="2026-12-08",
            server_now_ms=1_700_000_060_000,
        )
        self.assertFalse(is_stale)
        self.assertFalse(cleared["plans_protected"])
        self.assertEqual(cleared["plans_json"], [])
        self.assertEqual(cleared["plans_updated_at"], 1_700_000_060_000)

    def test_group_only_update_never_touches_plans_or_plans_timestamp(self):
        existing = self._base_row(
            profile_updated_at=1_700_000_050_000,
            plans_updated_at=1_700_000_010_000,
        )

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=None,
            groups=[{"id": "g1", "name": "晨跑群"}, {"id": "g2", "name": "夜跑群"}],
            selected_group_id="g2",
            auto_sync_group_card=True,
            publish_to_public=None,
            profile_updated_at=1_700_000_080_000,
            today_key="2026-12-08",
            server_now_ms=1_700_000_080_000,
        )

        self.assertFalse(is_stale)
        self.assertFalse(resolved["plans_protected"])
        self.assertEqual(resolved["plans_json"], existing["plans_json"])
        self.assertEqual(resolved["plans_updated_at"], 1_700_000_010_000)
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_080_000)
        self.assertEqual(resolved["selected_group_id"], "g2")

    def test_plan_update_succeeds_independently_of_newer_group_profile_ts(self):
        existing = self._base_row(
            profile_updated_at=1_700_000_090_000,
            plans_updated_at=1_700_000_010_000,
        )
        new_plans = [{"id": "p1", "name": "慢跑 5 公里"}, {"id": "p2", "name": "三分化训练"}]

        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=new_plans,
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=1_700_000_050_000,
            plans_updated_at=1_700_000_050_000,
            today_key="2026-12-08",
            server_now_ms=1_700_000_095_000,
        )

        self.assertFalse(is_stale)
        self.assertEqual(resolved["plans_json"], new_plans)
        self.assertEqual(resolved["plans_updated_at"], 1_700_000_050_000)
        self.assertEqual(resolved["profile_updated_at"], 1_700_000_090_000)

    def test_far_future_client_timestamp_is_clamped(self):
        server_now = 1_700_000_000_000
        far_future = server_now + 365 * 24 * 3600 * 1000
        clamped = clamp_client_timestamp_ms(far_future, server_now)
        self.assertEqual(clamped, server_now + MAX_FUTURE_SKEW_MS)

        existing = self._base_row(profile_updated_at=0)
        resolved, is_stale = resolve_profile_update(
            existing,
            nickname=None,
            avatar_text=None,
            plans=[{"id": "p3", "name": "游泳"}],
            groups=None,
            selected_group_id=None,
            auto_sync_group_card=None,
            publish_to_public=None,
            profile_updated_at=far_future,
            today_key="2026-12-07",
            server_now_ms=server_now,
        )
        self.assertFalse(is_stale)
        self.assertEqual(resolved["profile_updated_at"], server_now + MAX_FUTURE_SKEW_MS)

    def test_normalize_timestamp_ms_handles_invalid_inputs(self):
        self.assertEqual(normalize_timestamp_ms(None), 0)
        self.assertEqual(normalize_timestamp_ms(True), 0)
        self.assertEqual(normalize_timestamp_ms(-5), 0)
        self.assertEqual(normalize_timestamp_ms("12345"), 12345)


if __name__ == "__main__":
    unittest.main()
