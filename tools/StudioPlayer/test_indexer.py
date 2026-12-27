"""Offline unit tests for indexer.py using synthetic temporary fixtures only."""

from __future__ import annotations

import hashlib
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import indexer


def make_engine_tags(
    path: Path,
    *,
    name: str = "",
    artist: str = "未知歌手",
    album: str = "",
    albumartist: str = "",
    date: str = "",
    genre: str = "",
    dur: float = 180.0,
    disc: int = 0,
    track: int = 0,
    lossless: bool | None = None,
) -> dict:
    st = path.stat()
    entry = dict(
        id="l" + hashlib.sha256(str(path).encode("utf-8")).hexdigest()[:20],
        date=date,
        albumartist=albumartist,
        disc=disc,
        track=track,
        name=name or path.stem,
        artist=artist,
        album=album,
        dur=dur,
        path=str(path),
        fmt=path.suffix[1:].upper(),
        mtime=st.st_mtime_ns,
    )
    if genre:
        entry["genre"] = genre
    if lossless is not None:
        entry["lossless"] = lossless
    return entry


class TestIndexerScan(unittest.TestCase):
    def test_scan_enrichment_incremental_and_preserve_originals(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "music"
            sub = root / "Jay"
            sub.mkdir(parents=True)

            f1 = sub / "qingtian.flac"
            f1.write_bytes(b"FLAC-CONTENT-1")
            (sub / "qingtian.lrc").write_text("[00:01.00]晴天", encoding="utf-8")

            f2 = sub / "yequ.mp3"
            f2.write_bytes(b"MP3-CONTENT-2")

            meta_map = {
                f1.resolve(): dict(
                    name="晴天",
                    artist="周杰伦",
                    album="叶惠美",
                    date="2003/07/31",
                    genre="Mandopop",
                    dur=269.0,
                    track=3,
                ),
                f2.resolve(): dict(
                    name="夜曲",
                    artist="周杰伦",
                    album="十一月的萧邦",
                    date="2005-11-01",
                    genre="Pop",
                    dur=226.0,
                    track=1,
                ),
            }
            calls: list[Path] = []

            def tags_cb(p: Path) -> dict:
                calls.append(p)
                return make_engine_tags(p, **meta_map[p.resolve()])

            # First scan from empty old list (also pass overlapping root to verify dedup).
            res1 = indexer.scan([str(root), str(sub)], [], tags_cb)
            self.assertEqual(len(res1), 2)
            self.assertEqual(len(calls), 2)

            by_name = {x["name"]: x for x in res1}
            qt = by_name["晴天"]
            yq = by_name["夜曲"]

            self.assertEqual(qt["year"], 2003)
            self.assertEqual(qt["genre"], "Mandopop")
            self.assertFalse(qt["offline"])
            self.assertFalse(qt["missingLyrics"])
            self.assertFalse(qt["duplicate"])
            self.assertFalse(qt["cue"])
            self.assertEqual(qt["start"], 0.0)
            self.assertTrue(qt["fingerprint"])
            self.assertIsInstance(qt["firstSeen"], float)
            self.assertIn("qt", qt["pinyin"])
            self.assertIn("zjl", qt["pinyin"])
            self.assertIn("yhm", qt["pinyin"])

            self.assertTrue(yq["missingLyrics"])
            self.assertEqual(yq["year"], 2005)
            self.assertIn("yq", yq["pinyin"])

            # Preserve originals when rescanning with mutated snapshot check.
            snapshot = [dict(x) for x in res1]
            qt_orig_first_seen = qt["firstSeen"]
            calls.clear()
            time.sleep(0.01)

            res2 = indexer.scan([str(root)], snapshot, tags_cb)
            self.assertEqual(len(calls), 0, "Incremental rescan should skip unchanged files")
            self.assertEqual(snapshot, res1, "scan() must not mutate old dicts")
            by_name2 = {x["name"]: x for x in res2}
            self.assertEqual(by_name2["晴天"]["firstSeen"], qt_orig_first_seen)

            # Adding a new file only calls tags_cb once.
            f3 = root / "daoxiang.flac"
            f3.write_bytes(b"FLAC-CONTENT-3")
            meta_map[f3.resolve()] = dict(
                name="稻香",
                artist="周杰伦",
                album="魔杰座",
                date="2008",
                genre="Pop",
                dur=223.0,
            )
            res3 = indexer.scan([str(root)], res2, tags_cb)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0].resolve(), f3.resolve())
            self.assertEqual(len(res3), 3)

    def test_scan_raw_engine_tags_old_and_move_preserves_id(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root1 = Path(tmp) / "drive1"
            root2 = Path(tmp) / "drive2"
            root1.mkdir()
            root2.mkdir()

            src = root1 / "song_a.flac"
            src.write_bytes(b"UNIQUE-AUDIO-PAYLOAD-XYZ")

            def tags_cb(p: Path) -> dict:
                return make_engine_tags(
                    p, name="七里香", artist="周杰伦", album="七里香", date="2004", genre="Pop", dur=299.0
                )

            # Raw engine.tags dict passed as old (no fingerprint / firstSeen yet).
            raw_old = [tags_cb(src)]
            raw_copy = [dict(raw_old[0])]

            scanned = indexer.scan([str(root1), str(root2)], raw_old, tags_cb)
            self.assertEqual(raw_old, raw_copy)
            self.assertEqual(len(scanned), 1)
            orig_id = scanned[0]["id"]
            orig_first_seen = scanned[0]["firstSeen"]

            # Move across roots and rename file.
            dst = root2 / "sub" / "moved_qlx.flac"
            dst.parent.mkdir(parents=True)
            dst.write_bytes(src.read_bytes())
            src.unlink()

            moved = indexer.scan([str(root1), str(root2)], scanned, tags_cb)
            self.assertEqual(len(moved), 1)
            self.assertEqual(moved[0]["id"], orig_id)
            self.assertEqual(moved[0]["firstSeen"], orig_first_seen)
            self.assertEqual(Path(moved[0]["path"]).resolve(), dst.resolve())
            self.assertFalse(moved[0]["offline"])

    def test_offline_roots_and_reconnect(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            online_root = Path(tmp) / "online"
            removable_root = Path(tmp) / "usb_drive"
            online_root.mkdir()
            removable_root.mkdir()

            f_on = online_root / "a.mp3"
            f_off = removable_root / "b.flac"
            f_on.write_bytes(b"ONLINE-BYTES")
            f_off.write_bytes(b"USB-BYTES")

            def tags_cb(p: Path) -> dict:
                return make_engine_tags(p, name=p.stem, artist="歌手A", date="2021", dur=200.0)

            first = indexer.scan([str(online_root), str(removable_root)], [], tags_cb)
            self.assertEqual(len(first), 2)
            self.assertTrue(all(not x["offline"] for x in first))

            # Simulate drive disconnection by removing removable_root.
            f_off.unlink()
            removable_root.rmdir()

            second = indexer.scan([str(online_root), str(removable_root)], first, tags_cb)
            self.assertEqual(len(second), 2)
            by_name = {x["name"]: x for x in second}
            self.assertFalse(by_name["a"]["offline"])
            self.assertTrue(by_name["b"]["offline"])

            # Reconnect drive.
            removable_root.mkdir()
            f_off.write_bytes(b"USB-BYTES")
            third = indexer.scan([str(online_root), str(removable_root)], second, tags_cb)
            by_name3 = {x["name"]: x for x in third}
            self.assertFalse(by_name3["b"]["offline"])

    def test_duplicate_detection_content_and_recording(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "lib"
            root.mkdir()

            # Exact byte copies.
            c1 = root / "copy1.mp3"
            c2 = root / "copy2.mp3"
            c1.write_bytes(b"SAME-BYTES-12345")
            c2.write_bytes(b"SAME-BYTES-12345")

            # Same recording in different formats (FLAC vs MP3).
            r1 = root / "track.flac"
            r2 = root / "track.mp3"
            r1.write_bytes(b"LOSSLESS-MASTER")
            r2.write_bytes(b"LOSSY-MASTER")

            # Distinct Live version should NOT be marked duplicate.
            live = root / "track_live.flac"
            live.write_bytes(b"LIVE-MASTER")

            meta = {
                c1.resolve(): dict(name="Alpha", artist="Artist1", dur=150.0),
                c2.resolve(): dict(name="Alpha Copy", artist="Artist1", dur=150.0),
                r1.resolve(): dict(name="晴天", artist="周杰伦", dur=269.0),
                r2.resolve(): dict(name="晴天", artist="周杰伦", dur=269.8),
                live.resolve(): dict(name="晴天 (Live)", artist="周杰伦", dur=310.0),
            }

            def tags_cb(p: Path) -> dict:
                return make_engine_tags(p, **meta[p.resolve()])

            items = indexer.scan([str(root)], [], tags_cb)
            by_path = {Path(x["path"]).resolve(): x for x in items}
            self.assertTrue(by_path[c1.resolve()]["duplicate"])
            self.assertTrue(by_path[c2.resolve()]["duplicate"])
            self.assertNotEqual(by_path[c1.resolve()]["id"], by_path[c2.resolve()]["id"])
            self.assertTrue(by_path[r1.resolve()]["duplicate"])
            self.assertTrue(by_path[r2.resolve()]["duplicate"])
            self.assertFalse(by_path[live.resolve()]["duplicate"])

    def test_cue_parsing_no_double_count_and_move(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "albums"
            alb = root / "CD1"
            alb.mkdir(parents=True)

            audio = alb / "album.ape"
            audio.write_bytes(b"APE-WHOLE-IMAGE-BYTES")
            (alb / "First Song.lrc").write_text("[00:00.00]Line", encoding="utf-8")

            cue = alb / "album.cue"
            cue.write_text(
                'REM GENRE Post-Rock\n'
                'REM DATE 2001\n'
                'PERFORMER "Album Band"\n'
                'TITLE "Live CD"\n'
                'FILE "album.wav" WAVE\n'
                '  TRACK 01 AUDIO\n'
                '    TITLE "First Song"\n'
                '    INDEX 01 00:00:00\n'
                '  TRACK 02 AUDIO\n'
                '    TITLE "Second Song"\n'
                '    PERFORMER "Guest Vocal"\n'
                '    INDEX 00 03:19:50\n'
                '    INDEX 01 03:20:00\n',
                encoding="utf-8",
            )

            # Broken CUE referencing nonexistent audio should not crash.
            broken_cue = alb / "broken.cue"
            broken_cue.write_text(
                'FILE "missing.wv" WAVE\n  TRACK 01 AUDIO\n    TITLE "Ghost"\n    INDEX 01 00:00:00\n',
                encoding="utf-8",
            )

            calls: list[Path] = []

            def tags_cb(p: Path) -> dict:
                calls.append(p)
                return make_engine_tags(p, name=p.stem, artist="Album Band", dur=450.0)

            items = indexer.scan([str(root)], [], tags_cb)
            # Only the 2 CUE tracks should be emitted, NOT the whole album.ape image.
            self.assertEqual(len(items), 2)
            self.assertTrue(all(x["cue"] for x in items))
            items_by_track = {x["track"]: x for x in items}
            t1, t2 = items_by_track[1], items_by_track[2]

            self.assertEqual(t1["name"], "First Song")
            self.assertEqual(t1["start"], 0.0)
            self.assertEqual(t1["dur"], 200.0)
            self.assertEqual(t1["artist"], "Album Band")
            self.assertEqual(t1["genre"], "Post-Rock")
            self.assertEqual(t1["year"], 2001)
            self.assertEqual(t1["fmt"], "APE")
            self.assertFalse(t1["missingLyrics"])
            self.assertFalse(t1["duplicate"])

            self.assertEqual(t2["name"], "Second Song")
            self.assertEqual(t2["start"], 200.0)
            self.assertEqual(t2["dur"], 250.0)
            self.assertEqual(t2["artist"], "Guest Vocal")
            self.assertTrue(t2["missingLyrics"])
            self.assertFalse(t2["duplicate"])

            # Incremental rescan should not re-call tags_cb.
            calls.clear()
            rescan = indexer.scan([str(root)], items, tags_cb)
            self.assertEqual(len(calls), 0)
            self.assertEqual(len(rescan), 2)

            # Moving folder preserves both CUE track IDs.
            moved_dir = root / "CD1_Moved"
            moved_dir.mkdir()
            (moved_dir / "album.ape").write_bytes(audio.read_bytes())
            (moved_dir / "album.cue").write_text(cue.read_text(encoding="utf-8"), encoding="utf-8")
            audio.unlink()
            cue.unlink()

            moved = indexer.scan([str(root)], rescan, tags_cb)
            moved_by_track = {x["track"]: x for x in moved}
            self.assertEqual(moved_by_track[1]["id"], t1["id"])
            self.assertEqual(moved_by_track[2]["id"], t2["id"])
            self.assertEqual(moved_by_track[1]["firstSeen"], t1["firstSeen"])
            self.assertEqual(moved_by_track[2]["firstSeen"], t2["firstSeen"])

    def test_pinyin_windows_and_fallback(self) -> None:
        sample = {"name": "七里香 (Live)", "artist": "周杰伦", "album": "七里香", "albumartist": ""}
        if sys.platform == "win32":
            py_win = indexer.pinyin_keywords(sample, use_win=True)
            self.assertIn("qlx", py_win)
            self.assertIn("zjl", py_win)
        py_fb = indexer.pinyin_keywords(sample, use_win=False)
        self.assertIn("qlx", py_fb)
        self.assertIn("zjl", py_fb)

        # Verify Traditional Chinese and non-level-1 fallback (e.g. 陈奕迅 -> cyx).
        eason = {"name": "富士山下", "artist": "陳奕迅", "album": ""}
        with patch.object(indexer._WIN_LCMAP, "available", False):
            py_eason = indexer.pinyin_keywords(eason)
        self.assertIn("fssx", py_eason)
        self.assertIn("cyx", py_eason)


class TestIndexerQuery(unittest.TestCase):
    def setUp(self) -> None:
        now = time.time()
        self.items = [
            {
                "id": "1",
                "name": "晴天",
                "artist": "周杰伦",
                "album": "叶惠美",
                "fmt": "FLAC",
                "path": r"D:\Music\Mandopop\qingtian.flac",
                "genre": "Mandopop",
                "date": "2003/07/31",
                "year": 2003,
                "firstSeen": now - 2 * 86400,
                "offline": False,
                "duplicate": False,
                "missingLyrics": False,
                "pinyin": "qt zjl yhm",
            },
            {
                "id": "2",
                "name": "Numb",
                "artist": "Linkin Park",
                "album": "Meteora",
                "fmt": "WV",
                "path": r"D:\Music\Rock Collection\numb.wv",
                "genre": "Alt-Rock",
                "date": "2003",
                "year": 2003,
                "firstSeen": now - 40 * 86400,
                "offline": False,
                "duplicate": True,
                "missingLyrics": True,
                "pinyin": "n numb lp linkin park m meteora",
            },
            {
                "id": "3",
                "name": "Storm",
                "artist": "Godspeed You!",
                "album": "Lift Your Skinny Fists",
                "fmt": "MP3",
                "path": r"E:\USB\PostRock\storm.mp3",
                "genre": "Post-Rock",
                "date": "2000",
                "year": 2000,
                "firstSeen": now - 12 * 86400,
                "offline": True,
                "duplicate": False,
                "missingLyrics": True,
                "pinyin": "s storm gy godspeed you",
            },
            {
                "id": "4",
                "name": "Blue in Green",
                "artist": "Miles Davis",
                "album": "Kind of Blue",
                "fmt": "ALAC",
                "path": r"D:\Music\Jazz\blue.m4a",
                "genre": "Jazz",
                "date": "1959",
                "year": 1959,
                "firstSeen": now - 100 * 86400,
                "offline": False,
                "duplicate": False,
                "missingLyrics": False,
                "pinyin": "big blue green md miles davis kob kind of",
            },
            {
                "id": "5",
                "name": "Stay With Me",
                "artist": "Jay-Chou",
                "album": "Singles",
                "fmt": "AAC",
                "path": r"D:\Music\Singles\stay.aac",
                "genre": "Pop",
                "date": "1998",
                "year": 1998,
                "firstSeen": now - 1 * 86400,
                "offline": False,
                "duplicate": True,
                "missingLyrics": False,
                "pinyin": "swm stay with me jc jay chou s singles",
            },
        ]
        self.snapshot = [dict(x) for x in self.items]

    def tearDown(self) -> None:
        self.assertEqual(self.items, self.snapshot, "query() must preserve original items")

    def ids(self, f: str) -> list[str]:
        return [x["id"] for x in indexer.query(self.items, f)]

    def test_empty_and_all(self) -> None:
        self.assertEqual(self.ids(""), ["1", "2", "3", "4", "5"])
        self.assertEqual(self.ids("全部"), ["1", "2", "3", "4", "5"])

    def test_boolean_filters(self) -> None:
        self.assertEqual(self.ids("无损"), ["1", "2", "4"])
        self.assertEqual(self.ids("缺歌词"), ["2", "3"])
        self.assertEqual(self.ids("重复"), ["2", "5"])
        self.assertEqual(self.ids("最近新增"), ["1", "5"])
        self.assertEqual(self.ids("最近新增:15"), ["1", "3", "5"])
        self.assertEqual(self.ids("离线"), ["3"])

    def test_folder_filter_windows_and_quoted(self) -> None:
        self.assertEqual(self.ids(r"文件夹:D:\Music\Mandopop"), ["1"])
        self.assertEqual(self.ids('文件夹:"D:\\Music\\Rock Collection"'), ["2"])
        self.assertEqual(self.ids("文件夹:PostRock"), ["3"])
        self.assertEqual(self.ids("文件夹:storm.mp3"), [])

    def test_year_and_decade_filters(self) -> None:
        self.assertEqual(self.ids("年代:2003"), ["1", "2"])
        self.assertEqual(self.ids("年代:2000s"), ["1", "2", "3"])
        self.assertEqual(self.ids("年代:90年代"), ["5"])
        self.assertEqual(self.ids("年代:1950-1960"), ["4"])
        self.assertEqual(self.ids("2000年代"), ["1", "2", "3"])

    def test_genre_aliases_and_hierarchy(self) -> None:
        # Parent "摇滚" matches Alt-Rock and Post-Rock.
        self.assertEqual(self.ids("流派:摇滚"), ["2", "3"])
        # Alias "后摇" matches Post-Rock, not Alt-Rock.
        self.assertEqual(self.ids("流派:后摇"), ["3"])
        # Parent "流行" matches Mandopop and Pop.
        self.assertEqual(self.ids("流派:流行"), ["1", "5"])
        # Alias "爵士" matches Jazz.
        self.assertEqual(self.ids("流派:爵士"), ["4"])
        # Original genre tags remain untouched.
        self.assertEqual(self.items[0]["genre"], "Mandopop")

    def test_keywords_pinyin_and_combined_filters(self) -> None:
        self.assertEqual(self.ids("zjl"), ["1"])
        self.assertEqual(self.ids("qt"), ["1"])
        # Symbol normalization: jaychou matches Jay-Chou.
        self.assertEqual(self.ids("jaychou"), ["5"])
        # Combined filters.
        self.assertEqual(self.ids("无损 缺歌词 流派:摇滚 年代:2000s"), ["2"])
        self.assertEqual(self.ids("无损 最近新增 zjl"), ["1"])


if __name__ == "__main__":
    unittest.main()
