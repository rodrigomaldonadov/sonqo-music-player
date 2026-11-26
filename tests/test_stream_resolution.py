import subprocess
import unittest
from unittest.mock import patch

from ytm_bridge import _resolve_stream, stream


class StreamResolutionTests(unittest.TestCase):
    @patch("ytm_bridge.subprocess.run")
    def test_reports_unavailable_video_without_signed_urls(self, run):
        run.return_value = subprocess.CompletedProcess(
            [],
            1,
            "",
            "ERROR: [youtube] VIDEO: Video unavailable. https://example.invalid/audio?sig=SECRET\n",
        )

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "")
        self.assertIn("no está disponible", reason)
        self.assertNotIn("SECRET", reason)
        self.assertNotIn("example.invalid", reason)

    @patch("ytm_bridge.subprocess.run")
    def test_reports_timeout(self, run):
        run.side_effect = subprocess.TimeoutExpired("yt-dlp", 45)

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "")
        self.assertIn("tiempo de espera", reason)

    @patch("ytm_bridge.subprocess.run")
    def test_returns_direct_stream_url(self, run):
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            "https://example.invalid/videoplayback?token=VALUE\n",
            "",
        )

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "https://example.invalid/videoplayback?token=VALUE")
        self.assertEqual(reason, "")

    @patch("ytm_bridge.update_ytdlp")
    @patch("ytm_bridge.subprocess.run")
    def test_unavailable_stream_skips_repeated_formats_and_update(self, run, update):
        run.return_value = subprocess.CompletedProcess(
            [],
            1,
            "",
            "ERROR: [youtube] VIDEO: Video unavailable. https://example.invalid/audio?sig=SECRET\n",
        )

        with self.assertRaises(RuntimeError) as caught:
            stream("VIDEO", None)

        message = str(caught.exception)
        self.assertIn("no está disponible", message)
        self.assertNotIn("SECRET", message)
        self.assertNotIn("example.invalid", message)
        self.assertNotIn("cookies=", message)
        self.assertNotIn("formato=", message)
        self.assertEqual(run.call_count, 1)
        update.assert_not_called()

    @patch("ytm_bridge.update_ytdlp")
    @patch("ytm_bridge.subprocess.run")
    def test_unavailable_stream_still_checks_cookies_once(self, run, update):
        run.return_value = subprocess.CompletedProcess(
            [],
            1,
            "",
            "ERROR: [youtube] VIDEO: El vídeo no está disponible. Este vídeo no está disponible\n",
        )

        with self.assertRaises(RuntimeError) as caught:
            stream("VIDEO", "cookies.txt")

        self.assertIn("El vídeo no está disponible en YouTube.", str(caught.exception))
        self.assertEqual(run.call_count, 2)
        update.assert_not_called()

    @patch("ytm_bridge.update_ytdlp")
    @patch("ytm_bridge.subprocess.run")
    def test_temporary_stream_failure_still_updates_and_retries(self, run, update):
        run.return_value = subprocess.CompletedProcess(
            [],
            1,
            "",
            "ERROR: [youtube] VIDEO: Temporary failure.\n",
        )

        with self.assertRaises(RuntimeError) as caught:
            stream("VIDEO", None)

        self.assertIn("Temporary failure", str(caught.exception))
        self.assertEqual(run.call_count, 8)
        update.assert_called_once_with(force=True)


if __name__ == "__main__":
    unittest.main()
