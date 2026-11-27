import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import call, patch

from ytm_bridge import _track, find_alternatives, main


def song(video_id, title="Canción", artists=("Artista",), duration="3:45", album=None):
    return {
        "videoId": video_id,
        "title": title,
        "artists": [{"name": name, "id": None} for name in artists],
        "duration": duration,
        "album": {"name": album} if album else None,
    }


class AlternativeTests(unittest.TestCase):
    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_matches_exact_normalized_metadata(self, client, stream_once):
        item = song("ALT", "¡Canción!", ("N-SLOW - Topic",))
        client.return_value.search.return_value = [item]
        url = "https://example.invalid/audio?sig=SECRET"
        stream_once.return_value = (url, [])

        result = find_alternatives("ORIGINAL", "Canción", "N'Slow", "3:45", "", "cookies.txt")

        client.assert_called_once_with("cookies.txt")
        client.return_value.search.assert_called_once_with(
            "Canción N'Slow", filter="songs", limit=20
        )
        stream_once.assert_called_once_with("ALT", "cookies.txt")
        expected_track = _track(item)
        expected_track["thumbnail"] = "https://i.ytimg.com/vi/ALT/hqdefault.jpg"
        self.assertEqual(result, [{"track": expected_track, "url": url}])

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_excludes_original_partial_title_and_different_artist(self, client, stream_once):
        client.return_value.search.return_value = [
            song("ORIGINAL"),
            song("PARTIAL", "Canción 2"),
            song("WRONG_ARTIST", artists=("Otro",)),
            song("PARTIAL_ARTIST", artists=("N'Slow Jr.",)),
        ]

        result = find_alternatives("ORIGINAL", "Canción", "N'Slow", "3:45", "", None)

        self.assertEqual(result, [])
        stream_once.assert_not_called()

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_requires_exact_duration_when_original_is_valid(self, client, stream_once):
        client.return_value.search.return_value = [
            song("LONGER", duration="3:46"),
            song("MATCH", duration="03:45"),
            song("UNKNOWN", duration="0:00"),
        ]
        url = "https://example.invalid/audio?sig=SECRET"
        stream_once.return_value = (url, [])

        result = find_alternatives("ORIGINAL", "Canción", "Artista", "3:45", "", None)

        self.assertEqual([option["track"]["id"] for option in result], ["MATCH"])
        stream_once.assert_called_once_with("MATCH", None)

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_ignores_duration_when_original_is_invalid(self, client, stream_once):
        item = song("ALT", duration="4:12")
        client.return_value.search.return_value = [item]
        stream_once.return_value = ("https://example.invalid/audio", [])

        result = find_alternatives("ORIGINAL", "Canción", "Artista", "0:00", "", None)

        self.assertEqual([option["track"]["id"] for option in result], ["ALT"])

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_returns_only_playable_candidates_without_logging_urls(self, client, stream_once):
        client.return_value.search.return_value = [
            song("UNAVAILABLE"),
            song("ERROR"),
            song("PLAYABLE"),
        ]
        url = "https://example.invalid/audio?sig=SECRET"
        def resolve(candidate_id, cookies):
            if candidate_id == "PLAYABLE":
                return url, []
            if candidate_id == "ERROR":
                raise RuntimeError("fallo del extractor " + url)
            return "", ["El vídeo no está disponible"]

        stream_once.side_effect = resolve
        stdout = io.StringIO()
        stderr = io.StringIO()

        with redirect_stdout(stdout), redirect_stderr(stderr):
            result = find_alternatives("ORIGINAL", "Canción", "Artista", "3:45", "", None)

        self.assertEqual([option["track"]["id"] for option in result], ["PLAYABLE"])
        self.assertEqual(result[0]["url"], url)
        self.assertEqual(stdout.getvalue(), "")
        self.assertEqual(stderr.getvalue(), "")
        stream_once.assert_has_calls(
            [call("UNAVAILABLE", None), call("ERROR", None), call("PLAYABLE", None)],
            any_order=True,
        )

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_prioritizes_same_album_before_validation(self, client, stream_once):
        other = song("OTHER", album="Otro álbum")
        same = song("SAME", album="Álbum original")
        client.return_value.search.return_value = [other, same]
        stream_once.side_effect = lambda candidate_id, cookies: (
            f"https://example.invalid/{candidate_id.lower()}", []
        )

        result = find_alternatives(
            "ORIGINAL", "Canción", "Artista", "3:45", "Álbum original", None
        )

        self.assertEqual([option["track"]["id"] for option in result], ["SAME", "OTHER"])
        stream_once.assert_has_calls([call("SAME", None), call("OTHER", None)], any_order=True)

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_requires_all_original_artists_and_returns_multiple_options(self, client, stream_once):
        client.return_value.search.return_value = [
            song("ONE", artists=("Álvaro - Topic", "N-Slow", "Invitada")),
            song("MISSING_ARTIST", artists=("Álvaro",)),
            song("TWO", artists=("ALVARO", "n-slow - topic")),
        ]
        stream_once.side_effect = lambda candidate_id, cookies: (
            f"https://example.invalid/{candidate_id.lower()}", []
        )

        result = find_alternatives(
            "ORIGINAL", "Canción", "Álvaro, N'Slow", "3:45", "", None
        )

        self.assertEqual([option["track"]["id"] for option in result], ["ONE", "TWO"])
        stream_once.assert_has_calls([call("ONE", None), call("TWO", None)], any_order=True)

    @patch("ytm_bridge._stream_once")
    @patch("ytm_bridge._client")
    def test_validates_at_most_six_candidates(self, client, stream_once):
        client.return_value.search.return_value = [song(f"ALT{index}") for index in range(7)]
        stream_once.side_effect = lambda candidate_id, cookies: (
            f"https://example.invalid/{candidate_id}", []
        )

        result = find_alternatives("ORIGINAL", "Canción", "Artista", "3:45", "", None)

        self.assertEqual([option["track"]["id"] for option in result], [f"ALT{index}" for index in range(6)])
        self.assertEqual(stream_once.call_count, 6)

    @patch("ytm_bridge.os.path.exists", return_value=True)
    @patch("ytm_bridge.find_alternatives", return_value=[])
    def test_cli_passes_metadata_and_optional_cookies(self, find, exists):
        stdout = io.StringIO()
        argv = [
            "ytm_bridge.py", "alternatives", "ORIGINAL", "Canción", "Artista",
            "3:45", "Álbum original", "cookies.txt",
        ]
        with patch("ytm_bridge.sys.argv", argv), patch("ytm_bridge.sys.stdout", stdout):
            main()

        find.assert_called_once_with(
            "ORIGINAL", "Canción", "Artista", "3:45", "Álbum original", "cookies.txt"
        )
        exists.assert_called_once_with("cookies.txt")
        self.assertEqual(json.loads(stdout.getvalue()), [])


if __name__ == "__main__":
    unittest.main()
