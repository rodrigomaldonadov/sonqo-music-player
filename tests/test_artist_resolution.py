import unittest
from unittest.mock import Mock, patch

from ytm_bridge import _artist_key, resolve_artist


class ArtistResolutionTests(unittest.TestCase):
    def test_normalizes_punctuation_case_and_accents(self):
        self.assertEqual(_artist_key("N'Slow"), _artist_key("n-slow"))
        self.assertEqual(_artist_key("Álvaro"), _artist_key("alvaro"))

    @patch("ytm_bridge._client")
    def test_resolves_unique_exact_match(self, client):
        client.return_value.search.return_value = [
            {"artist": "N-Slow", "browseId": "UC_EXACT"},
            {"artist": "Sweet N Slow", "browseId": "UC_OTHER"},
        ]
        self.assertEqual(resolve_artist("N'Slow", None), {"id": "UC_EXACT", "name": "N-Slow"})

    @patch("ytm_bridge._client")
    def test_rejects_ambiguous_exact_matches(self, client):
        client.return_value.search.return_value = [
            {"artist": "Murder", "browseId": "UC_ONE"},
            {"artist": "MURDER", "browseId": "UC_TWO"},
        ]
        with self.assertRaisesRegex(RuntimeError, "varios artistas"):
            resolve_artist("Murder", None)

    @patch("ytm_bridge._client")
    def test_rejects_partial_name_match(self, client):
        client.return_value.search.return_value = [
            {"artist": "Sweet N Slow", "browseId": "UC_OTHER"},
        ]
        with self.assertRaisesRegex(RuntimeError, "coincidencia exacta"):
            resolve_artist("N'Slow", None)


if __name__ == "__main__":
    unittest.main()
