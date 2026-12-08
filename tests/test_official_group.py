# tests/test_official_group.py
import base64
import unittest

from backend.official_group import (
    MAX_QR_BYTES,
    decode_and_validate_qr_base64,
    format_official_group_response,
)


class OfficialGroupTests(unittest.TestCase):
    def test_decode_valid_png_with_data_uri(self) -> None:
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
        b64 = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
        decoded, mime = decode_and_validate_qr_base64(b64)
        self.assertEqual(decoded, png_bytes)
        self.assertEqual(mime, "image/png")

    def test_decode_valid_jpeg(self) -> None:
        jpg_bytes = b"\xff\xd8\xff\xe0" + b"\x11" * 32
        b64 = base64.b64encode(jpg_bytes).decode("ascii")
        decoded, mime = decode_and_validate_qr_base64(b64)
        self.assertEqual(decoded, jpg_bytes)
        self.assertEqual(mime, "image/jpeg")

    def test_reject_non_image_or_oversized(self) -> None:
        html_b64 = base64.b64encode(b"<script>alert(1)</script>123456").decode("ascii")
        with self.assertRaises(ValueError):
            decode_and_validate_qr_base64(html_b64)

        huge_png = b"\x89PNG\r\n\x1a\n" + b"\x00" * (MAX_QR_BYTES + 10)
        with self.assertRaises(ValueError):
            decode_and_validate_qr_base64(base64.b64encode(huge_png).decode("ascii"))

    def test_format_response_defaults_and_populated(self) -> None:
        empty_resp = format_official_group_response(None, is_admin=True)
        self.assertFalse(empty_resp["enabled"])
        self.assertFalse(empty_resp["hasQr"])
        self.assertTrue(empty_resp["isAdmin"])
        self.assertEqual(empty_resp["qrUrl"], "")

        populated = format_official_group_response(
            {
                "enabled": True,
                "title": "律动官方跑团",
                "subtitle": "一起打卡",
                "notice": "长按入群",
                "expire_date": "有效期至 12月15日",
                "has_qr": True,
                "qr_mime": "image/png",
                "qr_version": 1796735000000,
            },
            is_admin=False,
        )
        self.assertTrue(populated["enabled"])
        self.assertTrue(populated["hasQr"])
        self.assertFalse(populated["isAdmin"])
        self.assertEqual(populated["qrUrl"], "/api/official-group/qr?v=1796735000000")


if __name__ == "__main__":
    unittest.main()
