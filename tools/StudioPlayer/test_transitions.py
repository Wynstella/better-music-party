"""Synthetic offline unit tests for transitions.py."""

from array import array
import math
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

import studio
import transitions


def _make_pulse_f32le(bpm, rate=8000, seconds=6.0, freq=220.0):
    n = int(rate * seconds)
    period = 60.0 / bpm
    buf = [0.0] * n
    t = 0.0
    while t < seconds:
        start = int(t * rate)
        burst = min(int(0.045 * rate), n - start)
        for i in range(burst):
            env = math.exp(-i / (0.012 * rate))
            buf[start + i] += 0.75 * env * math.sin(2.0 * math.pi * freq * (i / rate))
        t += period
    return array("f", buf).tobytes()


class _FakeListener:
    def __init__(self):
        self.saved = None
        self.g = None
        self.key = ""


class _FakeEngine:
    def __init__(self, home_dir):
        self.home = Path(home_dir)
        self.root = self.home / "bin"
        self.root.mkdir(parents=True, exist_ok=True)
        (self.home / "art").mkdir(parents=True, exist_ok=True)
        self.flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        self.device = "wasapi/test-dac"
        self.exclusive = True
        self.login_id = 7
        self.songs = {}
        self.library = []
        self.playq = []
        self.cursor = 0
        self.listener = _FakeListener()
        self.notes = []
        self.emitted = []
        self.routed = []
        self.jobs = []
        self.imported_calls = []

    def current(self):
        if 0 <= self.cursor < len(self.playq):
            return self.playq[self.cursor]
        return ""

    def read(self, file, default):
        return default

    def save(self, file, obj):
        self.saved_files = getattr(self, "saved_files", {})
        self.saved_files[str(file)] = obj

    def note(self, text):
        self.notes.append(text)

    def emit(self, **kwargs):
        self.emitted.append(kwargs)

    def route(self, kind, data):
        self.routed.append((kind, data))
        if kind == "cmd" and data and data[0] == "list":
            self.playq[:] = list(data[1])
            self.cursor = int(data[2])

    def job(self, kind, fn, *args, **kwargs):
        self.jobs.append((kind, fn, args, kwargs))

    def imported(self, paths):
        self.imported_calls.append(list(paths))
        out = []
        for p in paths:
            path = Path(p)
            if path.is_file():
                out.append({
                    "id": "lmix0001",
                    "name": path.stem,
                    "artist": "Mix",
                    "album": "",
                    "dur": 25.0,
                    "rate": 48000,
                    "fmt": "FLAC",
                    "path": str(path),
                    "mtime": path.stat().st_mtime_ns,
                })
        return out


class TransitionsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.home = self.root / "home"
        self.music = self.root / "music"
        self.home.mkdir()
        self.music.mkdir()

        self.file_a = self.music / "track_a.flac"
        self.file_b = self.music / "track_b.flac"
        self.file_c = self.music / "track_c.wav"
        self.file_a.write_bytes(b"ORIGINAL_FLAC_A")
        self.file_b.write_bytes(b"ORIGINAL_FLAC_B")
        self.file_c.write_bytes(b"ORIGINAL_WAV_C")

        self.e = _FakeEngine(self.home)
        self.e.songs = {
            "la1": {
                "id": "la1", "name": "Track A", "artist": "Art A", "dur": 120.0,
                "rate": 44100, "fmt": "FLAC", "path": str(self.file_a), "mtime": 1001,
            },
            "lb2": {
                "id": "lb2", "name": "Track B", "artist": "Art B", "dur": 150.0,
                "rate": 48000, "fmt": "FLAC", "path": str(self.file_b), "mtime": 2002,
            },
            "lc3": {
                "id": "lc3", "name": "Track C", "artist": "Art C", "dur": 90.0,
                "rate": 44100, "fmt": "WAV", "path": str(self.file_c), "mtime": 3003,
            },
            "w999": {
                "id": "w999", "name": "Cloud Song", "artist": "Net", "dur": 180.0,
            },
            "r1": {
                "id": "r1", "name": "Radio", "artist": "Web", "dur": 180.0,
                "radio": "https://example.org/stream.mp3",
            },
        }
        self.e.library = ["la1", "lb2", "lc3"]
        self.e.playq = ["la1", "lb2"]
        self.studio = studio.Studio(self.e)

    def tearDown(self):
        self._tmp.cleanup()

    def test_extension_screen_contract(self):
        for key in ("transitions", "transitions_opts", "transitions_cache", "transitions_unknown"):
            title, subtitle, rows = transitions.screen(self.studio, key)
            self.assertIsInstance(title, str)
            self.assertIsInstance(subtitle, str)
            self.assertIsInstance(rows, list)
            self.assertLessEqual(len(rows), 5, f"{key} exceeded 5 rows")
            for r in rows:
                self.assertEqual(len(r), 3)
                buttons = r[2]
                self.assertLessEqual(len(buttons), 3, f"{key} row {r[0]} exceeded 3 buttons")
                for label, payload in buttons:
                    chinese_chars = sum(1 for ch in label if "\u4e00" <= ch <= "\u9fff")
                    self.assertLessEqual(chinese_chars, 5, f"button too long: {label}")
                    self.assertLessEqual(len(label), 6, f"button text too long: {label}")
                    self.assertIsInstance(payload, list)
                    if payload[0] == "desk" and len(payload) > 2:
                        self.assertTrue(str(payload[2]).startswith("transitions_"))

    def test_rejects_non_local_and_invalid_tracks(self):
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "w999")
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "r1")
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "la1")
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "l_missing")

        bad_ext = self.music / "bad.txt"
        bad_ext.write_text("nope", encoding="utf-8")
        self.e.songs["lbad"] = {
            "id": "lbad", "name": "Bad", "dur": 20.0, "path": str(bad_ext), "mtime": 1,
        }
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "lbad")

        short = self.music / "short.flac"
        short.write_bytes(b"SHORT")
        self.e.songs["lshort"] = {
            "id": "lshort", "name": "Short", "dur": 1.2, "path": str(short), "mtime": 2,
        }
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "lshort")

        # Cache files under e.home/transitions must never be accepted as source tracks.
        cached = self.home / "transitions" / "mix_old.flac"
        cached.parent.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(b"CACHED")
        self.e.songs["lcache"] = {
            "id": "lcache", "name": "Cached", "dur": 60.0, "path": str(cached), "mtime": 3,
        }
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "lcache")

    def test_room_rejected_across_validation_handle_and_complete(self):
        self.e.listener.saved = (12.0, False)
        with self.assertRaises(ValueError):
            transitions.validate_tracks(self.e, "la1", "lb2")

        transitions.handle(self.studio, "transitions_render")
        self.assertEqual(len(self.e.jobs), 0)
        self.assertTrue(any("同听" in n for n in self.e.notes))

        transitions.handle(self.studio, "transitions_play")
        self.assertEqual(len(self.e.imported_calls), 0)
        self.assertEqual(len(self.e.routed), 0)

        mix_path = self.home / "transitions" / "mix_abc.flac"
        mix_path.parent.mkdir(parents=True, exist_ok=True)
        mix_path.write_bytes(b"FLAC")
        transitions.complete(
            self.studio,
            "transitions_render",
            {"ok": True, "path": str(mix_path), "a": "la1", "b": "lb2"},
        )
        self.assertIsNone(self.studio.db.get("transitions", {}).get("last_mix"))

    def test_analyze_segment_bpm_uses_sound_and_hidden_ffmpeg_with_timeout(self):
        pcm_120 = _make_pulse_f32le(120, rate=8000, seconds=6.0)
        seen_calls = []

        def fake_run(cmd, **kwargs):
            seen_calls.append((cmd, kwargs))
            return subprocess.CompletedProcess(cmd, 0, stdout=pcm_120, stderr=b"")

        with patch("transitions.subprocess.run", side_effect=fake_run):
            res = transitions.analyze_segment_bpm(self.e, self.e.songs["la1"], tail=True, timeout=15)

        self.assertLessEqual(abs(res["bpm"] - 120), 1)
        cmd, kwargs = seen_calls[0]
        self.assertEqual(cmd[0], str(self.e.root / "ffmpeg.exe"))
        self.assertEqual(kwargs["timeout"], 15)
        self.assertTrue(kwargs["creationflags"] & self.e.flags)
        self.assertEqual(kwargs["stdin"], subprocess.DEVNULL)
        self.assertIn("-ss", cmd)
        ss_val = float(cmd[cmd.index("-ss") + 1])
        self.assertAlmostEqual(ss_val, 75.0, places=2)

    def test_filter_plan_and_quality_guards(self):
        eq_plan = transitions.build_filter_plan(120.0, 150.0, mode="equal_power", fade=5.0, guard=True, rate=48000)
        self.assertFalse(eq_plan["tempo_applied"])
        self.assertIn("acrossfade=d=5.000:c1=qsin:c2=qsin", eq_plan["filter_complex"])
        self.assertIn("alimiter=limit=0.98", eq_plan["filter_complex"])
        self.assertEqual(eq_plan["out_label"], "out")

        tempo_plan = transitions.build_filter_plan(
            120.0, 150.0, mode="tempo", fade=5.0, bpm_a=120, bpm_b=126, guard=True, rate=48000
        )
        self.assertTrue(tempo_plan["tempo_applied"])
        self.assertIn("atempo=", tempo_plan["filter_complex"])
        self.assertIn("acrossfade=d=5.000:c1=qsin:c2=qsin", tempo_plan["filter_complex"])
        self.assertAlmostEqual(tempo_plan["ratio_a"], 123.0 / 120.0, places=4)
        self.assertAlmostEqual(tempo_plan["ratio_b"], 123.0 / 126.0, places=4)

        # Large BPM mismatch (>8%) must be downgraded by quality guard.
        guarded_plan = transitions.build_filter_plan(
            120.0, 150.0, mode="tempo", fade=5.0, bpm_a=90, bpm_b=130, guard=True, rate=44100
        )
        self.assertFalse(guarded_plan["tempo_applied"])
        self.assertNotIn("atempo=", guarded_plan["filter_complex"])
        self.assertIn("音质护航", guarded_plan["guard_note"])

        # Short track fade clamping guard.
        short_plan = transitions.build_filter_plan(6.0, 10.0, mode="equal_power", fade=8.0, guard=True, rate=44100)
        self.assertEqual(short_plan["effective_fade"], 2.4)

    def test_render_transition_creates_managed_cache_hits_and_cleans_timeout(self):
        pcm_120 = _make_pulse_f32le(120, rate=8000, seconds=6.0)
        pcm_124 = _make_pulse_f32le(124, rate=8000, seconds=6.0)
        render_calls = []

        def fake_run(cmd, **kwargs):
            if "-f" in cmd and "f32le" in cmd:
                src = cmd[cmd.index("-i") + 1]
                out = pcm_120 if src.endswith("track_a.flac") else pcm_124
                return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr=b"")
            render_calls.append((cmd, kwargs))
            tmp_out = Path(cmd[-1])
            self.assertIn(".tmp.", tmp_out.name)
            self.assertEqual(tmp_out.parent.resolve(), (self.home / "transitions").resolve())
            tmp_out.write_bytes(b"fLaC" + b"\x00" * 2048)
            return subprocess.CompletedProcess(cmd, 0, stdout=b"", stderr=b"")

        with patch("transitions.subprocess.run", side_effect=fake_run):
            res1 = transitions.render_transition(
                self.e, self.e.songs["la1"], self.e.songs["lb2"], mode="tempo", fade=5.0, guard=True
            )
            res2 = transitions.render_transition(
                self.e, self.e.songs["la1"], self.e.songs["lb2"],
                mode="tempo", fade=5.0, guard=True, bpm_cache={
                    transitions._bpm_key(self.e.songs["la1"]): res1["bpm_a"],
                    transitions._bpm_key(self.e.songs["lb2"]): res1["bpm_b"],
                },
            )

        self.assertTrue(res1["ok"])
        self.assertFalse(res1["cached"])
        self.assertTrue(res1["tempo_applied"])
        self.assertEqual(len(render_calls), 1)
        cmd, kwargs = render_calls[0]
        self.assertIn("-c:a", cmd)
        self.assertEqual(cmd[cmd.index("-c:a") + 1], "flac")
        self.assertEqual(kwargs["timeout"], transitions.DEFAULT_RENDER_TIMEOUT)
        self.assertTrue(kwargs["creationflags"] & self.e.flags)

        self.assertTrue(res2["ok"])
        self.assertTrue(res2["cached"])
        self.assertEqual(res1["path"], res2["path"])

        # Original user files and audio device remain untouched.
        self.assertEqual(self.file_a.read_bytes(), b"ORIGINAL_FLAC_A")
        self.assertEqual(self.file_b.read_bytes(), b"ORIGINAL_FLAC_B")
        self.assertEqual(self.e.device, "wasapi/test-dac")
        self.assertTrue(self.e.exclusive)

        # Timeout cleans up temporary output file.
        def timeout_run(cmd, **kwargs):
            tmp_out = Path(cmd[-1])
            tmp_out.write_bytes(b"partial")
            raise subprocess.TimeoutExpired(cmd, timeout=1)

        with patch("transitions.subprocess.run", side_effect=timeout_run):
            fail = transitions.render_transition(
                self.e, self.e.songs["la1"], self.e.songs["lc3"], mode="equal_power", fade=3.0
            )
        self.assertFalse(fail["ok"])
        self.assertIn("超时", fail["error"])
        leftover_tmps = list((self.home / "transitions").glob("*.tmp.*"))
        self.assertEqual(leftover_tmps, [])

    def test_cache_prune_and_clear(self):
        folder = transitions.cache_dir(self.e)
        folder.mkdir(parents=True, exist_ok=True)
        files = []
        base_ns = time.time_ns() - 10_000_000_000
        for i in range(4):
            p = folder / f"mix_{i}.flac"
            p.write_bytes(b"x" * 1024)
            os.utime(p, ns=(base_ns + i * 1_000_000, base_ns + i * 1_000_000))
            files.append(p)
        stale_tmp = folder / "mix_stale.123.tmp.flac"
        stale_tmp.write_bytes(b"tmp")

        removed = transitions.prune_cache(folder, max_bytes=2048, max_files=16, keep=files[0])
        self.assertGreaterEqual(removed, 2)
        self.assertFalse(stale_tmp.exists())
        count, total, _ = transitions.cache_stats(folder)
        self.assertLessEqual(total, 2048)
        self.assertEqual(count, 2)

        transitions.handle(self.studio, "transitions_clear")
        self.assertEqual(transitions.cache_stats(folder)[0], 0)

    def test_bypass_normal_playback_and_explicit_user_play_via_imported_route(self):
        # 1. User configures mode, fade, and triggers render job.
        transitions.handle(self.studio, "transitions_mode", "tempo")
        transitions.handle(self.studio, "transitions_fade", 3)
        transitions.handle(self.studio, "transitions_render")
        self.assertEqual(len(self.e.jobs), 1)
        job_key, _, _, _ = self.e.jobs[0]
        self.assertEqual(job_key, ("extension", "transitions", "transitions_render", self.e.login_id))

        # 2. Completing render MUST NOT auto-play or alter normal playback queue!
        mix_file = self.home / "transitions" / "mix_done.flac"
        mix_file.parent.mkdir(parents=True, exist_ok=True)
        mix_file.write_bytes(b"fLaC" + b"\x00" * 512)
        transitions.complete(
            self.studio,
            "transitions_render",
            {
                "ok": True,
                "path": str(mix_file),
                "key": "done",
                "a": "la1",
                "b": "lb2",
                "mode": "tempo",
                "effective_fade": 3.0,
                "tempo_applied": True,
                "bpm_a": 120,
                "bpm_b": 124,
                "rate": 48000,
                "dur": 267.0,
                "note": "完成",
            },
        )
        self.assertEqual(self.e.playq, ["la1", "lb2"])
        self.assertEqual(self.e.imported_calls, [])
        self.assertEqual(self.e.routed, [])

        # 3. Tampered path outside managed cache must be rejected.
        self.studio.db["transitions"]["last_mix"]["path"] = str(self.file_a)
        transitions.handle(self.studio, "transitions_play")
        self.assertEqual(self.e.imported_calls, [])
        self.assertEqual(self.e.routed, [])

        # 4. Valid explicit user play uses e.imported and e.route on main thread without device change.
        self.studio.db["transitions"]["last_mix"]["path"] = str(mix_file)
        transitions.handle(self.studio, "transitions_play")
        self.assertEqual(self.e.imported_calls, [[str(mix_file)]])
        self.assertEqual(self.e.routed, [("cmd", ["list", ["lmix0001"], 0])])
        self.assertEqual(self.e.playq, ["lmix0001"])
        self.assertEqual(self.e.device, "wasapi/test-dac")

        # 5. Generated transition mix cannot be picked as a source track.
        self.assertFalse(transitions._is_valid_local_song(self.e, "lmix0001"))


if __name__ == "__main__":
    unittest.main()
