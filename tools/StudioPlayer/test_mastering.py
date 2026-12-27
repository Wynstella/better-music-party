import json
import math
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import wave

import mastering
import sound
import studio as studio_mod


class _DummyEngine:
    def __init__(self, home, device="wasapi/default"):
        self.home = Path(home)
        self.root = Path.cwd()
        self.flags = 0
        self.device = device
        self.login_id = 1
        self.songs = {}
        self.mp = None
        self.notes = []
        self.jobs = []
        self.emitted = []
        self._current = ""
        self._params = {"samplerate": 44100}

    def read(self, path, default):
        try:
            return json.loads(Path(path).read_text(encoding="utf8"))
        except Exception:
            return default

    def save(self, path, obj):
        Path(path).write_text(json.dumps(obj, ensure_ascii=False), encoding="utf8")

    def note(self, msg):
        self.notes.append(msg)

    def current(self):
        return self._current

    def get(self, prop):
        if prop == "audio-params":
            return self._params
        return None

    def emit(self, **kwargs):
        self.emitted.append(kwargs)

    def job(self, key, fn, *args, **kwargs):
        self.jobs.append((key, fn, args, kwargs))


def _write_synth_wav(path, freq=1000.0, amp=0.5, rate=44100, seconds=0.6, square=False):
    n = int(rate * seconds)
    frames = bytearray()
    for i in range(n):
        phase = 2.0 * math.pi * freq * (i / rate)
        val = (1.0 if math.sin(phase) >= 0.0 else -1.0) if square else math.sin(phase)
        sample = max(-32768, min(32767, int(round(amp * val * 32767))))
        frames.extend(struct.pack("<hh", sample, sample))
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(bytes(frames))


class MasteringFiltersTests(unittest.TestCase):
    def _base(self, **overrides):
        cfg = {
            "enabled": True,
            "bands": [0.0] * 10,
            "balance": 0.0,
            "crossfeed": False,
            "limiter": False,
            "resample": 0,
        }
        cfg.update(overrides)
        return cfg

    def test_dropin_parity_with_sound_filters(self):
        cases = [
            self._base(enabled=False, bands=[2.0] + [0.0] * 9, crossfeed=True),
            self._base(),
            self._base(
                bands=[-3.5, 0.0, 2.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, -4.0],
                balance=-0.25,
                crossfeed=True,
                limiter=True,
                resample=48000,
            ),
            self._base(bands=[0.0] * 9 + [3.0], resample=48000),
        ]
        for cfg in cases:
            for rate in (16000, 44100):
                self.assertEqual(mastering.filters(cfg, rate), sound.filters(cfg, rate))

    def test_disabled_always_returns_empty(self):
        cfg = self._base(
            enabled=False,
            headroom=3.0,
            ab_mode="B",
            level_match=True,
            stem="mid",
            limiter=True,
            bands=[-4.0] * 10,
        )
        self.assertEqual(mastering.filters(cfg, 44100), [])

    def test_headroom_and_positive_eq_protection(self):
        cfg = self._base(bands=[2.5] + [0.0] * 9, headroom=1.5)
        af = mastering.filters(cfg, 44100)
        self.assertEqual(af[0], "lavfi=[volume=-4.00dB]")
        self.assertTrue(any("equalizer=" in x for x in af))

    def test_ab_level_matching(self):
        cfg = self._base(bands=[-4.0] * 10, headroom=1.0, ab_mode="B", level_match=False)
        self.assertEqual(mastering.filters(cfg, 44100), [])

        cfg["level_match"] = True
        b_af = mastering.filters(cfg, 44100)
        self.assertEqual(len(b_af), 1)
        self.assertEqual(b_af[0], "lavfi=[volume=-5.00dB]")

        # Level matching never boosts bypass above 0 dBFS.
        cfg_boost = self._base(bands=[3.0] * 10, headroom=0.0, ab_mode="B", level_match=True)
        self.assertEqual(mastering.filters(cfg_boost, 44100), [])

    def test_reorder_stages(self):
        cfg = self._base(
            bands=[-2.0] + [0.0] * 9,
            balance=0.2,
            crossfeed=True,
            limiter=True,
            stem="mid",
            stages=["limiter", "crossfeed", "stem", "eq", "balance"],
        )
        af = mastering.filters(cfg, 44100)
        self.assertTrue(af[0].startswith("lavfi=[alimiter="))
        self.assertTrue(af[1].startswith("lavfi=[crossfeed="))
        self.assertTrue(af[2].startswith("lavfi=[pan=stereo"))
        self.assertTrue(af[3].startswith("lavfi=[equalizer="))
        self.assertTrue(af[4].startswith("lavfi=[stereotools="))

    def test_mid_side_stem_modes(self):
        for mode, token in (
            ("mid", "0.5*c0+0.5*c1"),
            ("side", "0.5*c0-0.5*c1"),
            ("vocal", "highpass=f=200,lowpass=f=4000"),
            ("bass", "lowpass=f=180"),
        ):
            af = mastering.filters(self._base(stem=mode), 44100)
            self.assertEqual(len(af), 1)
            self.assertIn(token, af[0])
        self.assertEqual(mastering.filters(self._base(stem="stereo"), 44100), [])

    def test_validation_errors(self):
        invalid = [
            (self._base(headroom=-0.5), 44100),
            (self._base(headroom=30.0), 44100),
            (self._base(headroom=True), 44100),
            (self._base(ab_mode="C"), 44100),
            (self._base(level_match="yes"), 44100),
            (self._base(stem="ai_vocals"), 44100),
            (self._base(stages="eq"), 44100),
            (self._base(stages=["eq", "eq"]), 44100),
            (self._base(stages=["unknown"]), 44100),
            (self._base(), 0),
        ]
        for cfg, rate in invalid:
            with self.assertRaises(ValueError):
                mastering.filters(cfg, rate)


class OpraParserTests(unittest.TestCase):
    def test_parse_opra_parametric_json_and_preamp_safety(self):
        payload = json.dumps(
            {
                "name": "HD650 Reference",
                "type": "parametric_eq",
                "parameters": {
                    "preamp_db": 3.5,
                    "filters": [
                        {"enabled": True, "type": "low_shelf", "frequency": 105.0, "gain_db": 5.0, "q": 0.71},
                        {"enabled": True, "type": "peaking", "frequency": 1000.0, "gain_db": -2.0, "q": 1.41},
                        {"enabled": False, "type": "peaking", "frequency": 4000.0, "gain_db": 9.0, "q": 2.0},
                        {"enabled": True, "type": "high_shelf", "frequency": 10000.0, "gain_db": -1.5, "q": 0.7},
                    ],
                },
            }
        )
        res = mastering.parse_opra(payload)
        self.assertEqual(res["name"], "HD650 Reference")
        self.assertEqual(res["preamp"], 0.0)
        self.assertEqual(len(res["bands"]), 10)
        self.assertEqual(len(res["filters"]), 3)
        self.assertTrue(all(-24.0 <= g <= 0.0 for g in res["bands"]))
        self.assertEqual(max(res["bands"]), 0.0)
        # Low end boosted relative to 1 kHz.
        self.assertGreater(res["bands"][1], res["bands"][5])

    def test_parse_opra_graphic_json_and_bom(self):
        payload = "\ufeff" + json.dumps(
            {
                "product": "Planar Sample",
                "type": "graphic_eq",
                "preamp": -2.0,
                "bands": [
                    {"freq": 31.25, "gain": 0.0},
                    {"freq": 1000.0, "gain": -3.0},
                    {"freq": 16000.0, "gain": -1.0},
                ],
            }
        )
        res = mastering.parse_opra(payload)
        self.assertEqual(res["name"], "Planar Sample")
        self.assertEqual(res["bands"][0], -2.0)
        self.assertEqual(res["bands"][5], -5.0)
        self.assertEqual(res["bands"][9], -3.0)

    def test_parse_opra_list_format_and_rejects_invalid(self):
        raw_list = [{"type": "PK", "fc": 500, "gain": -3.0, "q": 1.2}]
        res = mastering.parse_opra(raw_list)
        self.assertEqual(len(res["bands"]), 10)
        self.assertLess(res["bands"][4], res["bands"][0])

        bad_inputs = [
            "",
            "{not json",
            "{}",
            json.dumps({"filters": []}),
            json.dumps({"filters": [{"type": "notch", "fc": 1000, "gain": 0, "q": 1}]}),
            json.dumps({"filters": [{"type": "PK", "fc": -10, "gain": 1, "q": 1}]}),
            json.dumps({"filters": [{"type": "PK", "fc": 1000, "gain": 1, "q": 0}]}),
            json.dumps({"filters": [{"enabled": False, "type": "PK", "fc": 1000, "gain": 1, "q": 1}]}),
        ]
        for bad in bad_inputs:
            with self.assertRaises(ValueError):
                mastering.parse_opra(bad)


class LatencyAndLoudnessTests(unittest.TestCase):
    def test_latency_breakdown(self):
        disabled = {"enabled": False, "limiter": True, "resample": 48000}
        self.assertEqual(mastering.estimate_latency_ms(disabled, 44100), 0.0)

        b_mode = {"enabled": True, "ab_mode": "B", "limiter": True, "level_match": True}
        self.assertEqual(mastering.estimate_latency_ms(b_mode, 44100), 0.0)

        active = {
            "enabled": True,
            "bands": [-2.0] + [0.0] * 9,
            "crossfeed": True,
            "limiter": True,
            "resample": 48000,
            "stem": "vocal",
        }
        bd = mastering.latency_breakdown(active, 44100)
        self.assertAlmostEqual(bd["total_ms"], 7.2, places=2)
        self.assertEqual(bd["stages"]["limiter"], 5.0)
        self.assertEqual(bd["stages"]["resample"], 1.5)

    def test_parse_ebur128_and_clipping_warning(self):
        sample_log = """
[Parsed_ebur128_0 @ 0x1] Summary:
  Integrated loudness:
    I:         -13.4 LUFS
    Threshold: -23.5 LUFS
  Loudness range:
    LRA:         4.2 LU
  True peak:
    Peak:        +0.4 dBFS
"""
        parsed = mastering.parse_ebur128(sample_log)
        self.assertEqual(parsed, {"integrated_lufs": -13.4, "lra_lu": 4.2, "true_peak_db": 0.4})

        clip_warn = mastering.check_clipping(0.4)
        self.assertTrue(clip_warn["clipping"])
        self.assertAlmostEqual(clip_warn["recommended_headroom"], 1.4, places=2)
        self.assertIn("真峰值", clip_warn["warning"])

        safe_with_headroom = mastering.check_clipping(
            0.4,
            fx={"enabled": True, "headroom": 1.5, "ab_mode": "A", "limiter": False},
        )
        self.assertFalse(safe_with_headroom["clipping"])

    def test_offline_ffmpeg_ebur128_analysis(self):
        ffmpeg_exe = shutil.which("ffmpeg") or (
            str(Path.cwd() / "ffmpeg.exe") if (Path.cwd() / "ffmpeg.exe").is_file() else None
        )
        with tempfile.TemporaryDirectory() as tmp:
            quiet = Path(tmp) / "quiet.wav"
            hot = Path(tmp) / "hot.wav"
            _write_synth_wav(quiet, freq=1000.0, amp=0.125, seconds=0.5, square=False)
            _write_synth_wav(hot, freq=1000.0, amp=1.0, seconds=0.5, square=True)

            if ffmpeg_exe:
                q_res = mastering.analyze_loudness(quiet, ffmpeg_path=ffmpeg_exe)
                self.assertLess(q_res["true_peak_db"], -10.0)
                self.assertFalse(q_res["clipping"])

                h_res = mastering.analyze_loudness(hot, ffmpeg_path=ffmpeg_exe)
                self.assertGreaterEqual(h_res["true_peak_db"], -0.1)
                self.assertTrue(h_res["clipping"])
                self.assertGreater(h_res["recommended_headroom"], 0.5)
            else:
                fake_err = "Summary:\n  I: -14.0 LUFS\n  True peak:\n    Peak: +0.2 dBFS\n"
                with patch("mastering._find_ffmpeg", return_value="ffmpeg"), patch(
                    "mastering.subprocess.run",
                    return_value=subprocess.CompletedProcess(["ffmpeg"], 0, "", fake_err),
                ):
                    res = mastering.analyze_loudness(hot)
                    self.assertTrue(res["clipping"])
                    self.assertEqual(res["true_peak_db"], 0.2)


class ExtensionContractTests(unittest.TestCase):
    def _make_studio(self, tmp, device="wasapi/dac-a"):
        e = _DummyEngine(tmp, device=device)
        s = studio_mod.Studio(e)
        return e, s

    def test_screens_adhere_to_contract_and_no_ai_claim(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, s = self._make_studio(tmp)
            for key in ("mastering", "mastering_stages", "mastering_monitor"):
                title, subtitle, rows = mastering.screen(s, key)
                self.assertIsInstance(title, str)
                self.assertIsInstance(subtitle, str)
                self.assertLessEqual(len(rows), 5)
                for r in rows:
                    self.assertEqual(len(r), 3)
                    buttons = r[2]
                    self.assertLessEqual(len(buttons), 3)
                    for label, _args in buttons:
                        self.assertLessEqual(len(label), 5, f"button too long: {label!r}")

            mon_title, mon_sub, mon_rows = mastering.screen(s, "mastering_monitor")
            combined = mon_title + " " + mon_sub + " " + " ".join(r[0] + " " + r[1] for r in mon_rows)
            self.assertIn("非 AI", combined)

    def test_per_device_isolation_and_commands(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, s = self._make_studio(tmp, device="wasapi/dev1")
            mastering.handle(s, "mastering_toggle")
            mastering.handle(s, "mastering_headroom", 2.0)
            mastering.handle(s, "mastering_stem", "mid")
            mastering.handle(s, "mastering_ab")
            mastering.handle(s, "mastering_match")

            opra_json = json.dumps(
                {
                    "name": "Aria2",
                    "filters": [{"type": "peaking", "frequency": 1000, "gain_db": -3.0, "q": 1.4}],
                }
            )
            mastering.handle(s, "mastering_opra", opra_json)
            dev1_fx = dict(s.db["devices"]["wasapi/dev1"])
            self.assertTrue(dev1_fx["enabled"])
            self.assertEqual(dev1_fx["headroom"], 2.0)
            self.assertEqual(dev1_fx["stem"], "mid")
            self.assertEqual(dev1_fx["ab_mode"], "B")
            self.assertTrue(dev1_fx["level_match"])
            self.assertEqual(dev1_fx["opra_name"], "Aria2")

            # Switching device preserves dev1 and starts clean for dev2.
            e.device = "wasapi/dev2"
            dev2_fx = mastering.device_settings(s)
            self.assertFalse(dev2_fx["enabled"])
            self.assertEqual(dev2_fx["headroom"], 0.0)
            self.assertEqual(dev2_fx["stem"], "stereo")

            # Stage reordering via commands.
            mastering.handle(s, "mastering_stage_next")
            mastering.handle(s, "mastering_stage_move", 1)
            self.assertEqual(s.db["devices"]["wasapi/dev2"]["stages"][2], "eq")
            mastering.handle(s, "mastering_stage_reset")
            self.assertEqual(s.db["devices"]["wasapi/dev2"]["stages"], list(mastering.DEFAULT_STAGES))

            # Background analysis & completion callback.
            wav_path = Path(tmp) / "track.wav"
            _write_synth_wav(wav_path, amp=0.95, seconds=0.4, square=True)
            e._current = "l1"
            e.songs["l1"] = {"id": "l1", "path": str(wav_path), "dur": 0.4, "rate": 44100}
            mastering.handle(s, "mastering_analyze")
            self.assertEqual(len(e.jobs), 1)
            job_key, job_fn, job_args, _ = e.jobs[0]
            self.assertEqual(job_key[:3], ("extension", "mastering", "mastering_analyze"))

            mastering.complete(
                s,
                "mastering_analyze",
                {
                    "integrated_lufs": -10.5,
                    "lra_lu": 2.0,
                    "true_peak_db": 0.3,
                    "clipping": True,
                    "recommended_headroom": 1.3,
                    "warning": "真峰值 +0.3 dBFS，建议留 1.3 dB 余量",
                },
            )
            self.assertIn("真峰值", e.notes[-1])
            mastering.handle(s, "mastering_autoheadroom")
            self.assertEqual(s.db["devices"]["wasapi/dev2"]["headroom"], 1.3)

            mastering.handle(s, "mastering_reset")
            self.assertFalse(s.db["devices"]["wasapi/dev2"]["enabled"])
            self.assertEqual(s.db["devices"]["wasapi/dev2"]["headroom"], 0.0)


if __name__ == "__main__":
    unittest.main()
