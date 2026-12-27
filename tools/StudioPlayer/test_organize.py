"""Offline synthetic unit tests for organize.py (tasks 18-26, 33)."""

from __future__ import annotations

import copy
import inspect
import tempfile
import time
import unittest
from pathlib import Path

import organize
import studio


class _FakeDiary:
    def __init__(self, days=None):
        self.days = days or {}


class _FakeListener:
    saved = None
    g = None


class _FakeEngine:
    def __init__(self, home: Path):
        self.home = home
        self.songs = {}
        self.library = []
        self.favorites = []
        self.liked = set()
        self.play_counts = {}
        self.diary = _FakeDiary()
        self.orders = {}
        self.blocked = set()
        self.playq = []
        self.history = []
        self.cursor = 0
        self.volume = 80
        self.mode = 0
        self.pos = 0.0
        self.offset = 0.0
        self.device = "auto"
        self.exclusive = False
        self.loaded = False
        self.login_id = 1
        self.listener = _FakeListener()
        self.prefs = {
            "dark": False,
            "blur": 100,
            "speed": 100,
            "tint": 0,
            "intensity": 100,
            "size": 100,
            "reduced": False,
        }
        self.notes = []
        self.routed = []
        self.emitted = []

    def current(self):
        return self.playq[self.cursor] if 0 <= self.cursor < len(self.playq) else ""

    def note(self, msg):
        self.notes.append(msg)

    def route(self, kind, args):
        self.routed.append((kind, copy.deepcopy(args)))

    def emit(self, **kwargs):
        self.emitted.append(kwargs)

    def read(self, file, default):
        return default

    def save(self, file, obj):
        self._saved_workspace = copy.deepcopy(obj)

    def get(self, key):
        return None


def _build_fixture(tmp: str):
    now = time.time()
    e = _FakeEngine(Path(tmp))
    # Build synthetic files on disk to verify read-only music guarantee
    audio1 = Path(tmp) / "jay_qingtian.flac"
    audio1.write_bytes(b"FAKE-FLAC-QINGTIAN")
    audio2 = Path(tmp) / "jay_qingtian.mp3"
    audio2.write_bytes(b"FAKE-MP3-QINGTIAN")

    e.songs = {
        "l1001": {
            "id": "l1001",
            "name": "晴天",
            "artist": "周杰伦",
            "album": "叶惠美",
            "albumartist": "周杰伦",
            "date": "2003/07/31",
            "year": 2003,
            "genre": "Mandopop",
            "dur": 269.0,
            "fmt": "FLAC",
            "rate": 44100,
            "disc": 1,
            "track": 3,
            "path": str(audio1),
            "fingerprint": "fp_qt_001",
            "firstSeen": now - 86400 * 2,
            "offline": False,
            "missingLyrics": False,
            "duplicate": True,
            "pinyin": "qt zjl yhm",
        },
        "l1002": {
            "id": "l1002",
            "name": "晴天",
            "artist": "周杰伦",
            "album": "叶惠美 (精装版)",
            "albumartist": "周杰伦",
            "date": "2003/08/01",
            "year": 2003,
            "genre": "Pop",
            "dur": 268.2,
            "fmt": "MP3",
            "rate": 44100,
            "disc": 1,
            "track": 3,
            "path": str(audio2),
            "fingerprint": "fp_qt_mp3",
            "firstSeen": now - 86400 * 30,
            "offline": False,
            "missingLyrics": True,
            "duplicate": True,
            "pinyin": "qt zjl yhm",
        },
        "l1003": {
            "id": "l1003",
            "name": "晴天 (Live)",
            "artist": "周杰伦",
            "album": "The One 演唱会",
            "albumartist": "周杰伦",
            "date": "2004",
            "year": 2004,
            "genre": "Mandopop",
            "dur": 310.0,
            "fmt": "FLAC",
            "rate": 48000,
            "disc": 2,
            "track": 1,
            "path": str(Path(tmp) / "CD2" / "qt_live.flac"),
            "fingerprint": "fp_qt_live",
            "firstSeen": now - 86400 * 1,
            "offline": False,
            "missingLyrics": True,
            "duplicate": False,
            "pinyin": "qt live zjl",
        },
        "l1004": {
            "id": "l1004",
            "name": "双截棍 (Live)",
            "artist": "周杰伦",
            "album": "The One 演唱会",
            "albumartist": "周杰伦",
            "date": "2004",
            "year": 2004,
            "genre": "Rock",
            "dur": 205.0,
            "fmt": "FLAC",
            "rate": 48000,
            "disc": 1,
            "track": 2,
            "path": str(Path(tmp) / "CD1" / "sjg.flac"),
            "fingerprint": "fp_sjg",
            "firstSeen": now - 86400 * 20,
            "offline": False,
            "missingLyrics": False,
            "duplicate": False,
            "pinyin": "sjg zjl",
        },
        "l1005": {
            "id": "l1005",
            "name": "夜曲",
            "artist": "周杰伦",
            "album": "十一月的萧邦",
            "albumartist": "周杰伦",
            "date": "2005",
            "year": 2005,
            "genre": "Mandopop",
            "dur": 226.0,
            "fmt": "MP3",
            "disc": 1,
            "track": 1,
            "path": str(Path(tmp) / "std" / "yequ.mp3"),
            "fingerprint": "fp_yq_mp3",
            "firstSeen": now - 86400 * 15,
            "offline": False,
            "missingLyrics": False,
            "duplicate": True,
            "pinyin": "yq zjl syydxb",
        },
        "l1006": {
            "id": "l1006",
            "name": "夜曲",
            "artist": "周杰伦",
            "album": "十一月的萧邦 (Deluxe Edition)",
            "albumartist": "周杰伦",
            "date": "2015",
            "year": 2015,
            "genre": "Mandopop",
            "dur": 226.0,
            "fmt": "FLAC",
            "rate": 96000,
            "disc": 1,
            "track": 1,
            "path": str(Path(tmp) / "deluxe" / "yequ.flac"),
            "fingerprint": "fp_yq_flac",
            "firstSeen": now - 3600,
            "offline": False,
            "missingLyrics": False,
            "duplicate": True,
            "pinyin": "yq zjl syydxb",
        },
        "l1007": {
            "id": "l1007",
            "name": "Starlight",
            "artist": "Luna",
            "album": "",
            "date": "",
            "year": 0,
            "genre": "Shoegaze",
            "dur": 240.0,
            "fmt": "FLAC",
            "path": str(Path(tmp) / "indie" / "starlight.flac"),
            "fingerprint": "fp_star",
            "firstSeen": now - 600,
            "offline": False,
            "missingLyrics": True,
            "duplicate": False,
            "pinyin": "starlight luna",
        },
        "w9001": {
            "id": "w9001",
            "name": "晴天",
            "artist": "周杰伦",
            "album": "叶惠美",
            "date": "2003/07/31",
            "year": 2003,
            "genre": "流行",
            "dur": 269.0,
            "fmt": "无损",
            "cover": "https://example.invalid/cover.jpg",
            "pinyin": "qt zjl yhm",
        },
    }
    e.library = [
        "l1001",
        "l1002",
        "l1003",
        "l1004",
        "l1005",
        "l1006",
        "l1007",
    ]
    e.favorites = ["l1006"]
    e.liked = {"w9001"}
    e.orders = {"l1004": 1}
    e.play_counts = {"l1001": 5, "l1004": 2}
    e.diary = _FakeDiary(
        {
            "2026-12-20": {
                "l1001": ["晴天", "周杰伦", 500.0, {"count": 5, "complete": 4, "skip": 0}],
                "l1002": ["晴天", "周杰伦", 12.0, {"count": 1, "complete": 0, "skip": 4}],
            }
        }
    )

    st = studio.Studio(e)
    st.db["ratings"] = {"l1001": 5, "l1002": 1}
    st.db["bindings"] = {"l1001": "w9001"}
    st.db["suggestions"] = {
        "l1007": {
            "name": "Starlight",
            "artist": "Luna",
            "album": "Moonlight EP",
            "date": "2021/05/01",
            "genre": "Dream Pop",
            "cover": "https://example.invalid/moon.jpg",
        }
    }
    return e, st, audio1, audio2


class TestOrganizeExtension(unittest.TestCase):
    def _assert_screen_contract(self, st, key):
        res = organize.screen(st, key)
        self.assertIsInstance(res, tuple)
        self.assertEqual(len(res), 3)
        title, subtitle, rows = res
        self.assertIsInstance(title, str)
        self.assertIsInstance(subtitle, str)
        self.assertIsInstance(rows, list)
        self.assertGreaterEqual(len(rows), 1)
        self.assertLessEqual(len(rows), 5, f"screen {key} exceeded 5 rows: {len(rows)}")
        for r in rows:
            self.assertEqual(len(r), 3)
            self.assertIsInstance(r[0], str)
            self.assertIsInstance(r[1], str)
            self.assertIsInstance(r[2], list)
            self.assertLessEqual(len(r[2]), 3, f"row in {key} exceeded 3 buttons: {r}")
            for b in r[2]:
                self.assertLessEqual(len(b[0]), 5, f"button text > 5 chars in {key}: {b[0]!r}")
                if len(b[1]) >= 3 and b[1][0] == "desk" and b[1][1] is None:
                    self.assertTrue(str(b[1][2]).startswith("organize_"), f"bad op cmd: {b}")
        return res

    def test_top_level_contract_and_all_screens(self):
        public_funcs = [
            name
            for name, obj in inspect.getmembers(organize, inspect.isfunction)
            if not name.startswith("_") and obj.__module__ == organize.__name__
        ]
        self.assertEqual(sorted(public_funcs), ["handle", "screen"])

        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            for key in (
                "organize",
                "organize_versions",
                "organize_duplicates",
                "organize_genres",
                "organize_smart",
                "organize_recent",
                "organize_editions",
                "organize_album_editions",
                "organize_nonexistent",
            ):
                self._assert_screen_contract(st, key)

            # Empty library must also satisfy all UI constraints
            e_empty = _FakeEngine(Path(tmp))
            st_empty = studio.Studio(e_empty)
            for key in (
                "organize",
                "organize_versions",
                "organize_duplicates",
                "organize_genres",
                "organize_smart",
                "organize_recent",
                "organize_editions",
            ):
                self._assert_screen_contract(st_empty, key)

    def test_versions_relationships_migration_and_readonly_tag_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, audio1, _ = _build_fixture(tmp)
            orig_bytes = audio1.read_bytes()
            orig_songs = copy.deepcopy(e.songs)

            # Sync path history, then simulate moving audio1 to a new directory
            organize.handle(st, "organize_refresh")
            e.songs["l1001"]["path"] = str(Path(tmp) / "Lossless" / "jay_qingtian.flac")
            organize.handle(st, "organize_refresh")
            self.assertTrue(any("变化" in n for n in e.notes))

            st.key = "organize_versions"
            title, sub, rows = self._assert_screen_contract(st, "organize_versions")
            self.assertIn("晴天", sub)
            self.assertTrue(any("迁移" in r[1] or "目录" in r[1] for r in rows))

            # Rotate preferred version & play via e.route('cmd', ['list', ids, index])
            organize.handle(st, "organize_ver_prefer")
            organize.handle(st, "organize_play")
            self.assertEqual(e.routed[-1][0], "cmd")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertIn("l1001", e.routed[-1][1][1])

            # Navigate to group containing l1007 (which has suggestions) and apply/undo tag cache
            groups = organize._build_version_groups(st)
            indie_idx = next(i for i, g in enumerate(groups) if "l1007" in g["ids"])
            st.db["organize"]["ver_cursor"] = indie_idx
            organize.handle(st, "organize_tag_apply")
            self.assertEqual(st.db["tags"]["l1007"]["album"], "Moonlight EP")
            self.assertNotIn("cover", st.db["tags"]["l1007"])
            # Must stay valid under studio.valid(studio.archive())
            self.assertTrue(studio.valid(st.archive()))
            # Original audio file and e.songs untouched
            self.assertEqual(audio1.read_bytes(), orig_bytes)
            self.assertEqual(e.songs["l1007"]["album"], orig_songs["l1007"]["album"])

            # Undo tag cache apply
            organize.handle(st, "organize_tag_undo")
            self.assertNotIn("l1007", st.db.get("tags", {}))

            # Re-apply and test clear
            organize.handle(st, "organize_tag_apply")
            self.assertIn("l1007", st.db["tags"])
            organize.handle(st, "organize_tag_clear")
            self.assertNotIn("l1007", st.db["tags"])

    def test_duplicates_aggregation_diffs_and_preferred_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, audio1, audio2 = _build_fixture(tmp)
            st.key = "organize_duplicates"
            _, sub, rows = self._assert_screen_contract(st, "organize_duplicates")
            self.assertIn("晴天", sub)
            # Shows format, source, duration delta
            self.assertTrue(any("FLAC" in r[1] and "MP3" in r[1] and "时长差" in r[1] for r in rows))

            # Switch candidate and set preferred without touching files on disk
            organize.handle(st, "organize_dup_pick", 1)
            organize.handle(st, "organize_dup_prefer")
            organize.handle(st, "organize_dup_play_pref")
            self.assertEqual(e.routed[-1][0], "cmd")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertEqual(len(e.routed[-1][1][1]), 1)

            # Queue entire duplicate group via batch
            organize.handle(st, "organize_queue")
            self.assertEqual(e.routed[-1][0], "cmd")
            self.assertEqual(e.routed[-1][1][0], "batch")
            self.assertGreaterEqual(len(e.routed[-1][1][1]), 2)
            self.assertTrue(audio1.exists() and audio2.exists())

    def test_undoable_genre_aliases_hierarchy_and_era_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            st.key = "organize_genres"

            # Add custom alias: shoegaze -> dreampop, and parent-child: rock > dreampop
            organize.handle(st, "organize_genre_alias", "shoegaze=dreampop")
            organize.handle(st, "organize_genre_parent", "rock>dreampop")

            # Original song genre tag must stay untouched
            self.assertEqual(e.songs["l1007"]["genre"], "Shoegaze")

            # Rock should now include l1004 (Rock) AND l1007 (Shoegaze -> dreampop < rock)
            self.assertTrue(organize._match_genre_rule(st, e.songs["l1007"], "rock"))
            self.assertTrue(organize._match_genre_rule(st, e.songs["l1004"], "rock"))

            # Reject cyclic hierarchy
            before_notes = len(e.notes)
            organize.handle(st, "organize_genre_parent", "dreampop>rock")
            self.assertGreater(len(e.notes), before_notes)
            self.assertIn("循环", e.notes[-1])

            # Undo parent-child rule -> rock no longer matches Shoegaze
            organize.handle(st, "organize_genre_undo")
            self.assertFalse(organize._match_genre_rule(st, e.songs["l1007"], "rock"))
            # Undo alias -> shoegaze no longer maps to dreampop
            organize.handle(st, "organize_genre_undo")
            self.assertEqual(st.db["organize"]["genre_aliases"], {})

            # Era filter + play/queue on genres screen
            organize.handle(st, "organize_genre_era", "2000s")
            cat = organize._genre_catalog(st)
            mand_idx = next(i for i, c in enumerate(cat) if c["canonical"] == "mandopop")
            st.db["organize"]["genre_cursor"] = mand_idx
            self._assert_screen_contract(st, "organize_genres")
            organize.handle(st, "organize_play")
            self.assertEqual(e.routed[-1][1][0], "list")
            played_ids = e.routed[-1][1][1]
            self.assertIn("l1001", played_ids)
            self.assertNotIn("l1006", played_ids)  # 2015 is outside 2000s

    def test_smart_grouped_filtering_and_saved_queries(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            st.key = "organize_smart"

            # Save a custom query combining lossless + liked + grouping by year
            organize.handle(
                st,
                "organize_smart_save",
                {"name": "高质红心", "query": "无损 已红心", "group_by": "year"},
            )
            self._assert_screen_contract(st, "organize_smart")
            matched = organize._filter_items(st, "无损 已红心")
            matched_ids = {it["id"] for it in matched}
            self.assertIn("l1001", matched_ids)  # lossless + bound to liked w9001
            self.assertIn("l1006", matched_ids)  # lossless + in favorites
            self.assertNotIn("l1002", matched_ids)  # lossy

            # Toggle unplayed filter and cycle group_by
            organize.handle(st, "organize_smart_toggle", "未听")
            self.assertIn("未听", st.db["organize"]["active_query"])
            organize.handle(st, "organize_smart_group", "album")
            organize.handle(st, "organize_smart_grp_nav", 1)
            organize.handle(st, "organize_queue")
            self.assertEqual(e.routed[-1][1][0], "batch")

            # Delete saved query and undo
            count_before = len(st.db["organize"]["saved_queries"])
            organize.handle(st, "organize_smart_delete")
            self.assertEqual(len(st.db["organize"]["saved_queries"]), count_before - 1)
            organize.handle(st, "organize_smart_undo")
            self.assertEqual(len(st.db["organize"]["saved_queries"]), count_before)

    def test_recent_pending_incomplete_and_batch_cache_apply(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            st.key = "organize_recent"

            # Check all 3 tabs
            for tab in ("recent", "pending", "incomplete"):
                organize.handle(st, "organize_recent_tab", tab)
                self._assert_screen_contract(st, "organize_recent")

            buckets = organize._recent_buckets(st)
            self.assertEqual(buckets["recent"][0]["id"], "l1007")
            self.assertIn("l1007", [x["id"] for x in buckets["incomplete"]])
            self.assertEqual(buckets["pending_apply_count"], 1)

            # Batch apply suggestions to cache and undo
            organize.handle(st, "organize_recent_apply_all")
            self.assertEqual(st.db["tags"]["l1007"]["genre"], "Dream Pop")
            self.assertEqual(organize._recent_buckets(st)["pending_apply_count"], 0)
            # Play recent bucket
            organize.handle(st, "organize_play")
            self.assertEqual(e.routed[-1][1][0], "list")
            # Undo batch apply
            organize.handle(st, "organize_recent_undo")
            self.assertNotIn("l1007", st.db["tags"])

    def test_album_editions_multidisc_and_preferred_edition(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            st.key = "organize_editions"
            works = organize._build_album_editions(st)

            # Multi-disc album "The One 演唱会" merges CD1 & CD2 sorted by (disc, track)
            the_one = next(w for w in works if "The One" in w["title"])
            self.assertEqual(len(the_one["editions"]), 1)
            self.assertEqual(the_one["editions"][0]["disc_count"], 2)
            self.assertEqual(the_one["editions"][0]["ids"], ["l1004", "l1003"])

            # Album with Standard (MP3 2005) and Deluxe Edition (FLAC 2015)
            xb_idx = next(i for i, w in enumerate(works) if "十一月的萧邦" in w["title"])
            xb = works[xb_idx]
            self.assertEqual(len(xb["editions"]), 2)
            st.db["organize"]["ed_album_cursor"] = xb_idx
            self._assert_screen_contract(st, "organize_editions")

            # Switch to second edition and set as preferred
            organize.handle(st, "organize_ed_pick", 1)
            chosen_ed = xb["editions"][1]["key"]
            organize.handle(st, "organize_ed_prefer")
            self.assertEqual(st.db["organize"]["preferred_editions"][xb["key"]], chosen_ed)

            organize.handle(st, "organize_ed_play_pref")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertEqual(e.routed[-1][1][1], xb["editions"][1]["ids"])

            organize.handle(st, "organize_ed_play_all_pref")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertGreaterEqual(len(e.routed[-1][1][1]), 3)

    def test_recommendations_with_reasons_and_selection_routing(self):
        with tempfile.TemporaryDirectory() as tmp:
            e, st, _, _ = _build_fixture(tmp)
            e.blocked = {"l1002"}
            recs = organize._recommend_tracks(st, limit=10)
            rec_ids = [r["id"] for r in recs]
            self.assertNotIn("l1002", rec_ids)

            by_id = {r["id"]: r for r in recs}
            # l1001 has local 5★ rating, bound NetEase like, artist affinity, and diary plays
            self.assertIn("rating", by_id["l1001"]["sources"])
            self.assertIn("netease_like", by_id["l1001"]["sources"])
            self.assertIn("artist_affinity", by_id["l1001"]["sources"])
            self.assertIn("diary", by_id["l1001"]["sources"])
            self.assertTrue(any("本机评分" in s for s in by_id["l1001"]["reasons"]))
            self.assertTrue(any("网易云红心" in s for s in by_id["l1001"]["reasons"]))

            # l1004 has room order/like
            self.assertIn("room_like", by_id["l1004"]["sources"])
            # l1006 has local favorite
            self.assertIn("favorite", by_id["l1006"]["sources"])

            st.key = "organize"
            _, _, rows = self._assert_screen_contract(st, "organize")
            self.assertTrue(any("评分" in r[1] or "红心" in r[1] or "收藏" in r[1] for r in rows))

            organize.handle(st, "organize_pick_rec")
            organize.handle(st, "organize_play")
            self.assertEqual(e.routed[-1][0], "cmd")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertEqual(e.routed[-1][1][2], 0)

            organize.handle(st, "organize_queue")
            self.assertEqual(e.routed[-1][0], "cmd")
            self.assertEqual(e.routed[-1][1][0], "batch")

            # Next recommendation + play rec
            organize.handle(st, "organize_rec_next")
            organize.handle(st, "organize_play_rec")
            self.assertEqual(e.routed[-1][1][0], "list")
            self.assertEqual(e.routed[-1][1][2], 1)


if __name__ == "__main__":
    unittest.main()
