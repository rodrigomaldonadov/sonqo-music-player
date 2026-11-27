import io
import json
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import audio_proxy
from audio_proxy import AudioProxy, build_filter, ffmpeg_command, parse_gains, serve

SIGNED_URL = "https://signed.invalid/videoplayback?sig=SECRET"
VIDEO_ID = "dQw4w9WgXcQ"
GAINS_CSV = "3,2,1,0,-1,-2,0,1,2,3"


class FakeProc:
    def __init__(self, data=b""):
        self.stdout = io.BytesIO(data)
        self.killed = False

    def poll(self):
        return 0 if self.killed else None

    def kill(self):
        self.killed = True

    def wait(self, timeout=None):
        return 0


class ParseGainsTests(unittest.TestCase):
    def test_returns_ten_gains(self):
        self.assertEqual(parse_gains(GAINS_CSV), [3, 2, 1, 0, -1, -2, 0, 1, 2, 3])

    def test_clamps_out_of_range_gains(self):
        gains = parse_gains("99,-99,0,0,0,0,0,0,0,0")
        self.assertEqual(gains[:2], [12.0, -12.0])

    def test_rejects_wrong_count(self):
        with self.assertRaises(ValueError):
            parse_gains("1,2,3")

    def test_rejects_non_numeric_and_non_finite(self):
        for bad in ("a,0,0,0,0,0,0,0,0,0", "nan,0,0,0,0,0,0,0,0,0", "inf,0,0,0,0,0,0,0,0,0"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_gains(bad)


class FilterTests(unittest.TestCase):
    def test_builds_one_equalizer_per_band(self):
        filters = build_filter(parse_gains(GAINS_CSV)).split(",")
        self.assertEqual(len(filters), 10)
        self.assertTrue(filters[0].startswith("equalizer=f=31:"))
        self.assertTrue(filters[-1].startswith("equalizer=f=16000:"))
        self.assertIn("g=3.00", filters[0])
        self.assertIn("g=-2.00", filters[5])

    def test_reconnect_options_only_for_http_sources(self):
        remote = ffmpeg_command("ffmpeg-bin", SIGNED_URL, parse_gains(GAINS_CSV))
        local = ffmpeg_command("ffmpeg-bin", "C:/tmp/tone.wav", parse_gains(GAINS_CSV))
        self.assertIn("-reconnect", remote)
        self.assertNotIn("-reconnect", local)

    def test_ffmpeg_command_writes_mp3_to_stdout_only(self):
        cmd = ffmpeg_command("ffmpeg-bin", SIGNED_URL, parse_gains(GAINS_CSV))
        self.assertEqual(cmd[0], "ffmpeg-bin")
        self.assertEqual(cmd[cmd.index("-i") + 1], SIGNED_URL)
        self.assertIn("-nostdin", cmd)
        self.assertIn("-vn", cmd)
        self.assertIn("libmp3lame", cmd)
        self.assertEqual(cmd[-1], "pipe:1")
        self.assertEqual(cmd[cmd.index("-f") + 1], "mp3")


class ProxyHttpTests(unittest.TestCase):
    def setUp(self):
        self.procs = []
        self.commands = []

        def spawn(cmd):
            self.commands.append(cmd)
            proc = FakeProc(b"ID3-fake-audio")
            self.procs.append(proc)
            return proc

        patcher = patch.object(audio_proxy, "_spawn_ffmpeg", side_effect=spawn)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.proxy = AudioProxy("ffmpeg-bin", SIGNED_URL, parse_gains(GAINS_CSV))
        self.proxy.start()
        self.addCleanup(self.proxy.close)

    def test_streams_ffmpeg_output_with_token(self):
        with urllib.request.urlopen(self.proxy.url, timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), "audio/mpeg")
            self.assertEqual(response.read(), b"ID3-fake-audio")
        self.assertIn(SIGNED_URL, self.commands[0])
        self.assertTrue(self.procs[0].killed)

    def test_rejects_wrong_token(self):
        bad_url = self.proxy.url.rsplit("/", 1)[0] + "/wrong.mp3"
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(bad_url, timeout=5)
        self.assertEqual(ctx.exception.code, 404)
        ctx.exception.close()
        self.assertEqual(self.commands, [])

    def test_listens_on_loopback_with_random_port(self):
        self.assertTrue(self.proxy.url.startswith("http://127.0.0.1:"))
        self.assertNotIn(":0/", self.proxy.url)

    def test_close_kills_running_ffmpeg(self):
        proc = self.proxy.open_stream()
        self.proxy.close()
        self.assertTrue(proc.killed)
        with self.assertRaises(RuntimeError):
            self.proxy.open_stream()


class ServeTests(unittest.TestCase):
    @patch.object(audio_proxy, "_ffmpeg_path", return_value="ffmpeg-bin")
    @patch.object(audio_proxy, "stream", return_value={"url": SIGNED_URL})
    def test_prints_single_json_line_and_exits_on_stdin_eof(self, _stream, _ffmpeg):
        out = io.StringIO()
        code = serve(VIDEO_ID, GAINS_CSV, None, out=out, stdin=io.StringIO(""))
        lines = out.getvalue().splitlines()
        self.assertEqual(code, 0)
        self.assertEqual(len(lines), 1)
        url = json.loads(lines[0])["url"]
        self.assertTrue(url.startswith("http://127.0.0.1:"))
        self.assertNotIn("SECRET", out.getvalue())
        self.assertNotIn("signed.invalid", out.getvalue())

    @patch.object(audio_proxy, "_ffmpeg_path", return_value="ffmpeg-bin")
    @patch.object(audio_proxy, "stream", side_effect=RuntimeError("falló " + SIGNED_URL))
    def test_reports_errors_without_signed_url(self, _stream, _ffmpeg):
        out = io.StringIO()
        code = serve(VIDEO_ID, GAINS_CSV, None, out=out, stdin=io.StringIO(""))
        self.assertEqual(code, 1)
        self.assertIn("error", json.loads(out.getvalue()))
        self.assertNotIn("SECRET", out.getvalue())

    @patch.object(audio_proxy, "_ffmpeg_path", return_value="ffmpeg-bin")
    @patch.object(audio_proxy, "stream")
    def test_rejects_invalid_video_id_before_resolving(self, stream, _ffmpeg):
        out = io.StringIO()
        code = serve("../etc", GAINS_CSV, None, out=out, stdin=io.StringIO(""))
        self.assertEqual(code, 1)
        stream.assert_not_called()


if __name__ == "__main__":
    unittest.main()
