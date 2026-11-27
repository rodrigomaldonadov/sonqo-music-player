import os
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from ytm_bridge import _force_update_ytdlp, _resolve_stream, _stream_once, liked, stream, update_ytdlp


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

    @patch("ytm_bridge.shutil.which", return_value="C:\\Program Files\\nodejs\\node.exe")
    @patch("ytm_bridge.subprocess.run")
    def test_enables_node_and_official_ejs_component(self, run, which):
        run.return_value = subprocess.CompletedProcess(
            [], 0, "https://example.invalid/videoplayback\n", ""
        )

        _resolve_stream("VIDEO", None, "bestaudio")

        cmd = run.call_args.args[0]
        which.assert_called_once_with("node")
        self.assertIn("--js-runtimes", cmd)
        self.assertIn("node:C:\\Program Files\\nodejs\\node.exe", cmd)
        self.assertIn("--remote-components", cmd)
        self.assertIn("ejs:github", cmd)

    @patch("ytm_bridge.subprocess.run")
    @patch("ytm_bridge.shutil.which", return_value=None)
    @patch("yt_dlp.YoutubeDL")
    @patch("ytm_bridge.sys.frozen", True, create=True)
    def test_frozen_sidecar_uses_yt_dlp_api(self, downloader, which, run):
        instance = downloader.return_value.__enter__.return_value
        instance.extract_info.return_value = {"url": "https://example.invalid/videoplayback"}

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "https://example.invalid/videoplayback")
        self.assertEqual(reason, "")
        run.assert_not_called()
        instance.extract_info.assert_called_once()

    @patch("ytm_bridge.subprocess.run")
    @patch("ytm_bridge.shutil.which", return_value=None)
    @patch("yt_dlp.YoutubeDL")
    @patch("ytm_bridge.sys.frozen", True, create=True)
    def test_frozen_liked_playlist_uses_yt_dlp_api(self, downloader, which, run):
        instance = downloader.return_value.__enter__.return_value
        instance.extract_info.return_value = {
            "entries": [{"id": "VIDEO", "title": "Canción", "channel": "Artista", "duration": 185}]
        }

        result = liked("cookies.txt")

        self.assertEqual(result[0]["id"], "VIDEO")
        self.assertEqual(result[0]["duration"], "3:05")
        self.assertEqual(downloader.call_args.args[0]["extract_flat"], "in_playlist")
        run.assert_not_called()

    @patch("ytm_bridge.subprocess.run")
    def test_skips_manifest_and_returns_direct_url(self, run):
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            "https://example.invalid/manifest/hls_playlist/index.m3u8\n"
            "https://example.invalid/videoplayback?token=VALUE\n",
            "",
        )

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "https://example.invalid/videoplayback?token=VALUE")
        self.assertEqual(reason, "")

    @patch("ytm_bridge.subprocess.run")
    def test_rejects_manifest_without_direct_url(self, run):
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            "https://example.invalid/api/manifest/dash/audio\n",
            "",
        )

        url, reason = _resolve_stream("VIDEO", None, "bestaudio")

        self.assertEqual(url, "")
        self.assertIn("WebView2", reason)

    @patch("ytm_bridge._resolve_stream")
    def test_stream_once_tries_next_format_after_manifest(self, resolve):
        resolve.side_effect = [
            ("", "YouTube solo devolvió un manifiesto HLS/DASH no reproducible en WebView2"),
            ("https://example.invalid/videoplayback", ""),
        ]

        url, errors = _stream_once("VIDEO", None)

        self.assertEqual(url, "https://example.invalid/videoplayback")
        self.assertIn("WebView2", errors[0])
        self.assertEqual(resolve.call_count, 2)

    @patch("ytm_bridge._force_update_ytdlp")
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

    @patch("ytm_bridge._force_update_ytdlp")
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

    @patch("ytm_bridge._force_update_ytdlp")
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
        update.assert_called_once_with()


class ForcedUpdateTests(unittest.TestCase):
    @patch("ytm_bridge.subprocess.run")
    @patch("ytm_bridge.sys.frozen", True, create=True)
    def test_frozen_sidecar_does_not_run_pip(self, run):
        result = update_ytdlp(force=True)

        self.assertEqual(result["updated"], False)
        self.assertIn("Sonqo", result["error"])
        run.assert_not_called()

    @patch("ytm_bridge.update_ytdlp", return_value={"updated": True})
    def test_throttles_forced_updates_across_processes(self, update):
        with tempfile.TemporaryDirectory() as tmp, patch(
            "ytm_bridge.FORCED_UPDATE_MARKER", os.path.join(tmp, "forced")
        ):
            first = _force_update_ytdlp()
            second = _force_update_ytdlp()

        self.assertEqual(first["updated"], True)
        self.assertEqual(second["throttled"], True)
        update.assert_called_once_with(force=True)

    @patch("ytm_bridge.update_ytdlp", return_value={"updated": True})
    def test_forced_update_runs_again_after_cooldown(self, update):
        with tempfile.TemporaryDirectory() as tmp:
            marker = os.path.join(tmp, "forced")
            with open(marker, "w", encoding="utf-8") as handle:
                handle.write("old")
            expired = time.time() - 7200
            os.utime(marker, (expired, expired))
            with patch("ytm_bridge.FORCED_UPDATE_MARKER", marker):
                result = _force_update_ytdlp()

        self.assertEqual(result["updated"], True)
        update.assert_called_once_with(force=True)

    @patch("ytm_bridge._updated_once", False)
    @patch("ytm_bridge.subprocess.run")
    def test_manual_force_update_ignores_stream_cooldown(self, run):
        with tempfile.TemporaryDirectory() as tmp:
            update_marker = os.path.join(tmp, "update")
            forced_marker = os.path.join(tmp, "forced")
            with open(forced_marker, "w", encoding="utf-8") as handle:
                handle.write("recent")
            run.return_value = subprocess.CompletedProcess([], 0, "", "")
            with patch("ytm_bridge.UPDATE_MARKER", update_marker), patch(
                "ytm_bridge.FORCED_UPDATE_MARKER", forced_marker
            ):
                result = update_ytdlp(force=True)

        self.assertEqual(result["updated"], True)
        run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
