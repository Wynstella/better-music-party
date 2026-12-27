import math
import random
import unittest

import sound


def _make_pulse_track(bpm, rate=44100, seconds=6.0, freq=220.0):
    n = int(rate * seconds)
    period = 60.0 / bpm
    out = [0.0] * n
    t = 0.0
    while t < seconds:
        start = int(t * rate)
        burst_len = min(int(0.045 * rate), n - start)
        for i in range(burst_len):
            env = math.exp(-i / (0.012 * rate))
            out[start + i] += 0.8 * env * math.sin(2.0 * math.pi * freq * (i / rate))
        t += period
    return out


class SoundAnalysisTests(unittest.TestCase):
    def test_empty_and_silence(self):
        self.assertEqual(sound.analyze([], 44100), {"bpm": 0, "peak": 0.0, "rms": 0.0})
        res = sound.analyze([0.0] * 44100 * 3, 44100)
        self.assertEqual(res, {"bpm": 0, "peak": 0.0, "rms": 0.0})

    def test_peak_rms_and_steady_sine_no_false_bpm(self):
        rate = 44100
        amp = 0.5
        samples = [amp * math.sin(2.0 * math.pi * 440.0 * i / rate) for i in range(rate * 4)]
        res = sound.analyze(samples, rate)
        self.assertAlmostEqual(res["peak"], amp, places=3)
        self.assertAlmostEqual(res["rms"], amp / math.sqrt(2.0), places=3)
        self.assertEqual(res["bpm"], 0)

    def test_noise_no_false_bpm(self):
        rng = random.Random(42)
        samples = [rng.uniform(-0.3, 0.3) for _ in range(44100 * 4)]
        res = sound.analyze(samples, 44100)
        self.assertEqual(res["bpm"], 0)
        self.assertGreater(res["peak"], 0.25)
        self.assertGreater(res["rms"], 0.1)

    def test_detects_bpm_across_tempos(self):
        for target_bpm in (60, 90, 120, 128, 145, 180):
            samples = _make_pulse_track(target_bpm, rate=22050, seconds=6.0)
            res = sound.analyze(samples, 22050)
            self.assertLessEqual(abs(res["bpm"] - target_bpm), 1, f"expected ~{target_bpm}, got {res['bpm']}")
            self.assertGreater(res["peak"], 0.5)
            self.assertGreater(res["rms"], 0.01)

    def test_detects_am_modulated_bpm(self):
        rate = 8000
        seconds = 6.0
        n = int(rate * seconds)
        samples = [
            0.4 * (0.5 + 0.5 * math.sin(2.0 * math.pi * 2.0 * (i / rate))) * math.sin(2.0 * math.pi * 300.0 * (i / rate))
            for i in range(n)
        ]
        res = sound.analyze(samples, rate)
        self.assertLessEqual(abs(res["bpm"] - 120), 1)

    def test_analyze_validation(self):
        with self.assertRaises(ValueError):
            sound.analyze([0.1, 0.2], 0)
        with self.assertRaises(ValueError):
            sound.analyze([0.1, 0.2], -44100)
        with self.assertRaises(ValueError):
            sound.analyze([0.1, float("nan")], 44100)
        with self.assertRaises(ValueError):
            sound.analyze([0.1, float("inf")], 44100)
        with self.assertRaises(ValueError):
            sound.analyze("bad", 44100)


class SoundFilterTests(unittest.TestCase):
    def _base(self, **overrides):
        cfg = {
            "bands": [0.0] * 10,
            "balance": 0.0,
            "crossfeed": False,
            "limiter": False,
            "resample": 0,
            "enabled": True,
        }
        cfg.update(overrides)
        return cfg

    def test_bypass_returns_empty(self):
        cfg = self._base(
            enabled=False,
            bands=[3.0, -2.0] + [0.0] * 8,
            balance=-0.5,
            crossfeed=True,
            limiter=True,
            resample=48000,
        )
        self.assertEqual(sound.filters(cfg, 44100), [])
        self.assertEqual(sound.filters(self._base(), 44100), [])

    def test_active_filters_and_same_rate_skip(self):
        cfg = self._base(
            bands=[-3.0, 0.0, 2.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0],
            balance=-0.35,
            crossfeed=True,
            limiter=True,
            resample=44100,
        )
        af = sound.filters(cfg, 44100)
        self.assertTrue(all(s.startswith("lavfi=[") and s.endswith("]") for s in af))
        self.assertTrue(any("equalizer=" in s for s in af))
        self.assertTrue(any("stereotools=balance_out=-0.3500" in s for s in af))
        self.assertTrue(any("crossfeed=" in s for s in af))
        self.assertTrue(any("alimiter=" in s and "level=0" in s for s in af))
        # Resample must not be inserted when target matches input rate.
        self.assertFalse(any("aresample" in s for s in af))

    def test_resample_when_rate_differs_and_nyquist_guard(self):
        cfg = self._base(bands=[0.0] * 9 + [4.0], resample=48000)
        af = sound.filters(cfg, 16000)
        # 16000 Hz band exceeds Nyquist of 16000 Hz sample rate and must be omitted.
        self.assertFalse(any("equalizer=" in s for s in af))
        self.assertEqual(af, ["lavfi=[aresample=48000]"])

    def test_filters_validation(self):
        invalid_cases = [
            (None, 44100),
            (self._base(), 0),
            (self._base(), -48000),
            (self._base(enabled="yes"), 44100),
            (self._base(bands=[0.0] * 9), 44100),
            (self._base(bands=[30.0] + [0.0] * 9), 44100),
            (self._base(bands=[float("nan")] + [0.0] * 9), 44100),
            (self._base(balance=1.5), 44100),
            (self._base(balance=-1.1), 44100),
            (self._base(crossfeed=1), 44100),
            (self._base(limiter="true"), 44100),
            (self._base(resample=-1), 44100),
            (self._base(resample=100), 44100),
            (self._base(resample=True), 44100),
        ]
        for cfg, rate in invalid_cases:
            with self.assertRaises(ValueError):
                sound.filters(cfg, rate)


class PresetParserTests(unittest.TestCase):
    def test_autoeq_graphiceq_with_negative_gains(self):
        text = (
            "GraphicEQ: 25 -4.0; 31.25 -3.5; 62.5 -2.0; 125 -1.0; 250 0.0; "
            "500 -0.5; 1000 -1.5; 2000 -2.5; 4000 -3.0; 8000 -4.5; 16000 -6.0; 20000 -7.0"
        )
        bands = sound.parse_preset(text)
        self.assertEqual(len(bands), 10)
        self.assertEqual(bands, [-3.5, -2.0, -1.0, 0.0, -0.5, -1.5, -2.5, -3.0, -4.5, -6.0])
        af = sound.filters({"enabled": True, "bands": bands}, 44100)
        self.assertEqual(len(af), 1)

    def test_preamp_safety_prevents_positive_boost_and_clipping(self):
        text = (
            "Preamp: +6.0 dB\n"
            "GraphicEQ: 31.25 4.0; 62.5 2.0; 125 0.0; 250 -2.0; 500 0.0; "
            "1000 0.0; 2000 0.0; 4000 0.0; 8000 0.0; 16000 0.0"
        )
        bands = sound.parse_preset(text)
        self.assertEqual(len(bands), 10)
        self.assertTrue(all(g <= 0.0 for g in bands))
        self.assertEqual(max(bands), 0.0)
        self.assertAlmostEqual(bands[0] - bands[1], 2.0, places=2)
        self.assertAlmostEqual(bands[1] - bands[3], 4.0, places=2)

    def test_explicit_negative_preamp_applied(self):
        text = (
            "Preamp: -5.0 dB\n"
            "GraphicEQ: 31.25 4.0; 62.5 2.0; 125 0.0; 250 0.0; 500 0.0; "
            "1000 0.0; 2000 0.0; 4000 0.0; 8000 0.0; 16000 0.0"
        )
        bands = sound.parse_preset(text)
        self.assertEqual(bands[0], -1.0)
        self.assertEqual(bands[1], -3.0)
        self.assertEqual(bands[2], -5.0)

    def test_parametric_eq_supported_with_preamp_safety(self):
        text = (
            "Preamp: -4.0 dB\n"
            "Filter 1: ON PK Fc 1000 Hz Gain 4.0 dB Q 1.41\n"
            "Filter 2: OFF PK Fc 250 Hz Gain 6.0 dB Q 1.0\n"
        )
        bands = sound.parse_preset(text)
        self.assertEqual(len(bands), 10)
        self.assertTrue(all(g <= 0.0 for g in bands))
        self.assertGreater(bands[5], bands[3])

    def test_invalid_presets_rejected(self):
        for bad in ("", "   ", None, "GraphicEQ:", "GraphicEQ: 0 1.0", "GraphicEQ: 100 bad", "random text"):
            with self.assertRaises(ValueError):
                sound.parse_preset(bad)


if __name__ == "__main__":
    unittest.main()
