"""Offline unit tests for features.Diary (effective listening, midnight split, trends, skips/repeats, artists/genres)."""
import json
import sys
import tempfile
import types
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

try:
    import mutagen  # noqa: F401
except ModuleNotFoundError:
    sys.modules.setdefault("mutagen", types.ModuleType("mutagen"))

import features
import journal


def make_clock(times):
    it = iter(times)

    class FakeDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            val = next(it)
            if tz is not None and val.tzinfo is None:
                return val.replace(tzinfo=tz)
            return val

    return FakeDateTime


class DiaryTests(unittest.TestCase):
    def test_seek_pause_and_save_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "listens.json"
            diary = features.Diary(path)
            song = dict(id="l0", name="Track", artist="Artist")
            with patch.object(features.time, "monotonic", side_effect=[0, 0.5, 1, 1.5, 2, 2.5, 3]):
                for pos, paused in [
                    (0, False),
                    (0.5, False),
                    (180, False),
                    (181, True),
                    (182, True),
                    (183, False),
                    (183.5, False),
                ]:
                    diary.tick(song, pos, paused)
            diary.save()
            for period in ("month", "year", "all"):
                rep = features.Diary(path).report(period)
                self.assertEqual(rep["total"], 1.0)
                self.assertEqual(rep["heat"][-1], 1.0)
                self.assertEqual(len(rep["heat"]), 112)
                self.assertEqual(rep["unique"], 1)
                self.assertEqual(rep["days"], 1)
                self.assertEqual(rep["plays"], 1)
                self.assertEqual(rep["repeats"], 0)
                self.assertEqual(rep["skips"], 0)

    def test_midnight_and_hour_split(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "listens.json"
            diary = features.Diary(path)
            song = dict(id="l_mid", name="Midnight", artist="Night Owl", album="Moon", genre="Ambient", dur=200)
            t1 = datetime(2026, 12, 22, 23, 59, 59, 200000, tzinfo=journal.UTC8)
            t2 = datetime(2026, 12, 23, 0, 0, 0, 800000, tzinfo=journal.UTC8)
            t_report = datetime(2026, 12, 23, 12, 0, 0, tzinfo=journal.UTC8)
            fake_dt = make_clock([t2, t_report])
            with patch.object(features, "datetime", fake_dt), patch.object(
                features.time, "monotonic", side_effect=[10.0, 11.6]
            ):
                diary.tick(song, 5.0, False)
                diary.tick(song, 6.6, False)
                self.assertAlmostEqual(diary.days["2026-12-22"]["l_mid"][2], 0.8, places=6)
                self.assertAlmostEqual(diary.days["2026-12-23"]["l_mid"][2], 0.8, places=6)
                self.assertAlmostEqual(diary.days["2026-12-22"]["l_mid"][3]["hours"]["23"], 0.8, places=6)
                self.assertAlmostEqual(diary.days["2026-12-23"]["l_mid"][3]["hours"]["0"], 0.8, places=6)
                rep = diary.report("month")
                self.assertAlmostEqual(rep["total"], 1.6, places=6)
                self.assertEqual(rep["days"], 2)
                self.assertEqual(rep["streak"], 2)
                self.assertEqual(rep["genres"], [("Ambient", 2)])

    def test_hour_boundary_split_same_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            diary = features.Diary(Path(tmp) / "listens.json")
            song = dict(id="l_hr", name="Hour", artist="A")
            t_end = datetime(2026, 12, 22, 23, 0, 0, 400000, tzinfo=journal.UTC8)
            fake_dt = make_clock([t_end])
            with patch.object(features, "datetime", fake_dt), patch.object(
                features.time, "monotonic", side_effect=[0.0, 1.0]
            ):
                diary.tick(song, 0.0, False)
                diary.tick(song, 1.0, False)
            hours = diary.days["2026-12-22"]["l_hr"][3]["hours"]
            self.assertAlmostEqual(hours["22"], 0.6, places=6)
            self.assertAlmostEqual(hours["23"], 0.4, places=6)

    def test_skips_repeats_completion_and_song_switch(self):
        with tempfile.TemporaryDirectory() as tmp:
            diary = features.Diary(Path(tmp) / "listens.json")
            s1 = dict(id="l1", name="One", artist="A / B", genre="Rock / Indie", dur=2.0)
            s2 = dict(id="l2", name="Two", artist="C", genre="Jazz", dur=10.0)
            fixed = datetime(2026, 12, 22, 20, 0, 0, tzinfo=journal.UTC8)
            fake_dt = make_clock([fixed] * 20)
            with patch.object(features, "datetime", fake_dt), patch.object(
                features.time,
                "monotonic",
                side_effect=[0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0],
            ):
                # Play s1 to completion (2.0s >= 0.9 * 2.0)
                diary.start()
                diary.tick(s1, 0.0, False)
                diary.tick(s1, 1.0, False)
                diary.tick(s1, 1.9, False)
                # Skipping after completion must NOT record a skip
                diary.skipped("l1")
                # Replay s1 via start()
                diary.start()
                diary.tick(s1, 0.0, False)
                diary.tick(s1, 1.0, False)
                # Switch to s2 without calling start() -> resets session/started, then partial listen + skip
                diary.tick(s2, 0.0, False)
                diary.tick(s2, 0.0, False)
                diary.tick(s2, 1.0, False)
                diary.skipped("l2")
                rep = diary.report("month")

            self.assertEqual(rep["plays"], 3)
            self.assertEqual(rep["unique"], 2)
            self.assertEqual(rep["repeats"], 1)
            self.assertEqual(rep["repeatTracks"], 1)
            self.assertAlmostEqual(rep["repeatRate"], 1 / 3, places=4)
            self.assertAlmostEqual(rep["scores"][2], 1 / 3, places=6)
            self.assertEqual(rep["finished"], 1)
            self.assertEqual(rep["skips"], 1)
            self.assertAlmostEqual(rep["skipRate"], 1 / 3, places=4)
            self.assertAlmostEqual(rep["completionRate"], 1 / 3, places=4)
            self.assertEqual(dict(rep["genres"])["Rock"], 2)
            self.assertEqual(dict(rep["genres"])["Indie"], 2)
            self.assertEqual(dict(rep["genres"])["Jazz"], 1)
            self.assertEqual(dict(rep["artists"])["A"], 2)
            self.assertEqual(dict(rep["artists"])["B"], 2)
            self.assertEqual(dict(rep["artists"])["C"], 1)
            self.assertAlmostEqual(dict(rep["artistSeconds"])["A"], 2.9, places=2)

    def test_trends_sources_and_empty_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "listens.json"
            # Empty state: no fabricated numbers
            empty_rep = features.Diary(path).report("month")
            self.assertEqual(empty_rep["total"], 0.0)
            self.assertEqual(empty_rep["repeats"], 0)
            self.assertEqual(empty_rep["genres"], [])
            self.assertEqual(empty_rep["genreCount"], 0)
            self.assertIsNone(empty_rep["trends"]["peakDay"])
            self.assertIsNone(empty_rep["trends"]["peakHour"])
            self.assertIsNone(empty_rep["trends"]["deltaPct"])

            # Seed multi-day local + cloud history including prior week
            data = {
                "2026-12-10": {
                    "l1": ["LocalA", "Solo", 100.0, {"count": 1, "hours": {"10": 100.0}, "complete": 1, "skip": 0, "genre": "Pop", "last": 1}],
                },
                "2026-12-20": {
                    "l1": ["LocalA", "Solo", 150.0, {"count": 2, "hours": {"21": 150.0}, "complete": 1, "skip": 0, "last": 2}],
                    "w9": ["CloudB", "Duo", 50.0, {"count": 1, "hours": {"21": 50.0}, "complete": 0, "skip": 1, "genre": "Electronic", "last": 3}],
                },
            }
            path.write_text(json.dumps(data), encoding="utf8")
            songs = {"l1": dict(id="l1", name="LocalA", artist="Solo", genre="Pop", path="x.flac")}
            fixed = datetime(2026, 12, 22, 12, 0, 0, tzinfo=journal.UTC8)
            with patch.object(features, "datetime", make_clock([fixed])):
                rep = features.Diary(path).report("month", songs=songs)

            self.assertEqual(rep["period"], "month")
            self.assertAlmostEqual(rep["total"], 300.0)
            self.assertEqual(rep["unique"], 2)
            self.assertEqual(rep["plays"], 4)
            self.assertEqual(rep["repeats"], 2)
            self.assertEqual(rep["skips"], 1)
            self.assertEqual(rep["sources"]["local"]["seconds"], 250.0)
            self.assertEqual(rep["sources"]["local"]["plays"], 3)
            self.assertEqual(rep["sources"]["local"]["tracks"], 1)
            self.assertEqual(rep["sources"]["cloud"]["seconds"], 50.0)
            self.assertEqual(rep["sources"]["cloud"]["plays"], 1)
            self.assertEqual(rep["sources"]["cloud"]["tracks"], 1)
            self.assertEqual(rep["trends"]["week"], 200.0)
            self.assertEqual(rep["trends"]["previous"], 100.0)
            self.assertEqual(rep["trends"]["deltaPct"], 100.0)
            self.assertEqual(rep["trends"]["peakDay"], ["2026-12-20", 200.0])
            self.assertEqual(rep["trends"]["peakHour"], 21)
            self.assertEqual(sum(rep["trends"]["repeats"]), rep["repeats"])
            self.assertEqual(sum(rep["trends"]["plays"]), rep["plays"])
            self.assertEqual(sum(rep["trends"]["skips"]), rep["skips"])
            self.assertEqual(dict(rep["genres"]), {"Pop": 3, "Electronic": 1})


if __name__ == "__main__":
    unittest.main()
