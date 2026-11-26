import unittest
from unittest.mock import patch

from ytm_bridge import resolve_album


class AlbumResolutionTests(unittest.TestCase):
    @patch("ytm_bridge._client")
    def test_prefers_exact_video_id(self, client):
        client.return_value.search.return_value = [
            {"videoId": "OTHER", "title": "Flow", "artists": [{"name": "Murder"}], "album": {"name": "Flow", "id": "MPRE_WRONG"}},
            {"videoId": "VIDEO", "title": "Flow", "artists": [{"name": "Murder"}], "album": {"name": "Flow", "id": "MPRE_EXACT"}},
        ]
        self.assertEqual(resolve_album("VIDEO", "Flow", "Murder", None), {"id": "MPRE_EXACT", "name": "Flow"})

    @patch("ytm_bridge._client")
    def test_resolves_unique_title_and_artist_match(self, client):
        client.return_value.search.return_value = [
            {"videoId": "ONE", "title": "Murder", "artists": [{"name": "Artista A"}], "album": {"name": "Murder", "id": "MPRE_ONE"}},
            {"videoId": "TWO", "title": "Murder", "artists": [{"name": "Artista B"}], "album": {"name": "Murder", "id": "MPRE_TWO"}},
        ]
        self.assertEqual(resolve_album("MISSING", "Murder", "Artista B", None), {"id": "MPRE_TWO", "name": "Murder"})

    @patch("ytm_bridge._client")
    def test_rejects_ambiguous_album_editions(self, client):
        client.return_value.search.return_value = [
            {"videoId": "ONE", "title": "Contigo Perú", "artists": [{"name": "Arturo"}], "album": {"name": "Contigo Perú", "id": "MPRE_ONE"}},
            {"videoId": "TWO", "title": "Contigo Perú", "artists": [{"name": "Arturo"}], "album": {"name": "Contigo Perú", "id": "MPRE_TWO"}},
        ]
        with self.assertRaisesRegex(RuntimeError, "varias ediciones"):
            resolve_album("MISSING", "Contigo Perú", "Arturo", None)

    @patch("ytm_bridge._client")
    def test_rejects_partial_title_match(self, client):
        client.return_value.search.return_value = [
            {"videoId": "OTHER", "title": "Murder 2", "artists": [{"name": "MURDER"}], "album": {"name": "Murder 2", "id": "MPRE_OTHER"}},
        ]
        with self.assertRaisesRegex(RuntimeError, "No se encontró el álbum"):
            resolve_album("MISSING", "Murder", "MURDER", None)


if __name__ == "__main__":
    unittest.main()
