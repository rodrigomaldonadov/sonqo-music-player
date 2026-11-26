import unittest

from ytm_bridge import _intro_start


class IntroStartTests(unittest.TestCase):
    def test_music_at_zero_starts_at_zero(self):
        self.assertEqual(_intro_start([0.2] * 60, 15), 0.0)

    def test_leading_silence_skips_to_first_stable_block(self):
        rms = [0.0001] * 20 + [0.2] * 40
        self.assertEqual(_intro_start(rms, 15), 4.75)

    def test_short_noise_burst_is_not_treated_as_music(self):
        rms = [0.2] * 4 + [0.0001] * 20 + [0.2] * 40
        self.assertEqual(_intro_start(rms, 16), 5.75)

    def test_silence_without_music_keeps_zero(self):
        self.assertEqual(_intro_start([0.0001] * 100, 25), 0.0)


if __name__ == "__main__":
    unittest.main()
