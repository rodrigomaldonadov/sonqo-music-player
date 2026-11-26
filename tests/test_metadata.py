import unittest

from ytm_bridge import _thumb, _track


class TrackMetadataTests(unittest.TestCase):
    def test_preserves_all_artists_and_primary_id(self):
        track = _track({
            "videoId": "video",
            "title": "Canción",
            "artists": [
                {"name": "Artista A", "id": "UC_A"},
                {"name": "Artista B", "id": "UC_B"},
            ],
        })
        self.assertEqual(track["artist"], "Artista A, Artista B")
        self.assertEqual(track["artistId"], "UC_A")
        self.assertEqual([artist["id"] for artist in track["artists"]], ["UC_A", "UC_B"])

    def test_uses_album_fallback_for_track_metadata(self):
        track = _track(
            {"videoId": "video", "title": "Canción", "artists": [{"name": "Artista"}]},
            fallback_thumb="https://example.com/cover.jpg",
            fallback_album="Álbum",
            fallback_album_id="MPRE_ALBUM",
            fallback_artist_id="UC_ARTIST",
        )
        self.assertEqual(track["thumbnail"], "https://example.com/cover.jpg")
        self.assertEqual(track["album"], "Álbum")
        self.assertEqual(track["albumId"], "MPRE_ALBUM")
        self.assertEqual(track["artistId"], "UC_ARTIST")

    def test_assigns_page_artist_id_only_to_matching_collaborator(self):
        track = _track(
            {
                "videoId": "video",
                "title": "Canción",
                "artists": [{"name": "Artista A"}, {"name": "Artista B"}],
            },
            fallback_artist_id="UC_B",
            fallback_artist_name="Artista B",
        )
        self.assertEqual(track["artists"][0]["id"], None)
        self.assertEqual(track["artists"][1]["id"], "UC_B")
        self.assertEqual(track["artistId"], "UC_B")

    def test_normalizes_protocol_relative_thumbnail(self):
        self.assertEqual(
            _thumb({"thumbnails": [{"url": "//lh3.googleusercontent.com/cover=w60-h60"}]}),
            "https://lh3.googleusercontent.com/cover=w60-h60",
        )


if __name__ == "__main__":
    unittest.main()
