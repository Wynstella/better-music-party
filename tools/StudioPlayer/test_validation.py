import copy
import json
import math
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import studio as studio_mod
import validation


class _FakeDiary:
    def __init__(self, days=None):
        self.days = days or {}
        self.dirty = False


class _FakeMP:
    def __init__(self, alive=True):
        self._alive = alive

    def poll(self):
        return None if self._alive else 0


class _FakeEngine:
    def __init__(self, home: Path, root: Path):
        self.home = home
        self.root = root
        self.library = ["l11111111", "l22222222"]
        self.songs = {
            "l11111111": {
                "id": "l11111111",
                "name": "Private Track One",
                "artist": "Private Artist A",
                "album": "Secret Album",
                "dur": 200.0,
                "fmt": "FLAC",
                "rate": 48000,
                "path": r"C:\Users\Alice\Music\track1.flac",
            },
            "l22222222": {
                "id": "l22222222",
                "name": "Private Track Two",
                "artist": "Private Artist B",
                "album": "Secret Album",
                "dur": 120.0,
                "fmt": "MP3",
                "rate": 44100,
                "path": r"D:\Hidden\track2.mp3",
            },
            "w98765": {
                "id": "w98765",
                "name": "Cloud Track",
                "artist": "Cloud Artist",
                "dur": 180.0,
                "fmt": "AAC",
                "rate": 44100,
            },
        }
        self.playq = ["l11111111", "l22222222"]
        self.cursor = 0
        self.pos = 12.5
        self.mode = 0
        self.favorites = ["l11111111"]
        self.history = ["l11111111"]
        self.play_counts = {"l11111111": 5, "l22222222": 2}
        self.diary = _FakeDiary(
            {
                "2026-12-20": {
                    "l11111111": ["Private Track One", "Private Artist A", 180.0, {"hours": {"20": 180.0}, "count": 1}]
                },
                "2026-12-21": {
                    "l22222222": ["Private Track Two", "Private Artist B", 90.0, {"hours": {"21": 90.0}, "count": 1}]
                },
            }
        )
        self.prefs = {
            "dark": False,
            "blur": 100,
            "speed": 100,
            "tint": 0,
            "intensity": 100,
            "size": 100,
            "reduced": False,
        }
        self.device = "auto"
        self.exclusive = False
        self.loaded = True
        self.paused = False
        self.mp = _FakeMP(True)
        self.uid = 987654321
        self.account = "AliceSecretAccount"
        self.session = "SECRET_SESSION_COOKIE_ABCDEF"
        self.login_id = 1
        self.listener = SimpleNamespace(
            saved=None,
            g=SimpleNamespace(rtt_samples=[0.012, 0.020, 0.035], drift_samples=[-0.005, 0.010, -0.025]),
        )
        self.notes_log = []

    def current(self):
        return self.playq[self.cursor] if 0 <= self.cursor < len(self.playq) else ""

    def note(self, msg):
        self.notes_log.append(msg)

    def save(self, file: Path, obj):
        tmp = file.with_suffix(".new")
        tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf8")
        tmp.replace(file)

    def read(self, file: Path, default):
        try:
            return json.loads(file.read_text(encoding="utf8"))
        except Exception:
            return default


def _make_studio(temp_dir: Path):
    home = temp_dir / "profile"
    home.mkdir(parents=True, exist_ok=True)
    e = _FakeEngine(home=home, root=Path(__file__).resolve().parent)
    s = studio_mod.Studio(e)
    s.db.update(
        {
            "offsets": {"l11111111": 0.05, "l22222222": -0.15},
            "ratings": {"l11111111": 5, "l22222222": 4},
            "tags": {"l11111111": {"name": "Track One", "artist": "Artist A", "genre": "Rock"}},
            "bindings": {"l11111111": "w98765"},
            "roots": [r"E:\SecretLibraryRoot"],
            "gapless": True,
            "watch": False,
        }
    )
    return s


class ExtensionContractTests(unittest.TestCase):
    def test_screens_and_button_constraints(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            keys = [
                "validation",
                "validation_backup",
                "validation_diag",
                "validation_self",
                "validation_migrate",
                "validation_unknown",
            ]
            for key in keys:
                title, subtitle, rows = validation.screen(studio, key)
                self.assertIsInstance(title, str)
                self.assertIsInstance(subtitle, str)
                self.assertIsInstance(rows, list)
                self.assertLessEqual(len(rows), 5, f"{key} exceeded 5 rows")
                for row_item in rows:
                    self.assertEqual(len(row_item), 3)
                    buttons = row_item[2]
                    self.assertLessEqual(len(buttons), 3, f"{key} row exceeded 3 buttons")
                    for label, action in buttons:
                        self.assertLessEqual(len(label), 5, f"button label too long: {label}")
                        self.assertIsInstance(action, list)
                        if action[0] == "desk" and action[1] is None:
                            self.assertTrue(str(action[2]).startswith("validation_"))
                        elif action[0] == "desk_clip":
                            self.assertTrue(str(action[2]).startswith("validation_"))
                        elif action[0] == "desk":
                            self.assertTrue(action[1] == "backup" or str(action[1]).startswith("validation"))

    def test_handle_ignores_unrelated_commands(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            self.assertFalse(validation.handle(studio, "other_cmd", None))
            self.assertFalse(validation.handle(studio, "backup", None))


class PortableBackupAndRehearsalTests(unittest.TestCase):
    def test_export_and_rehearse_non_destructive(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            snap_before = copy.deepcopy(studio.archive())

            self.assertTrue(validation.handle(studio, "validation_export"))
            backup_path = studio.e.home / "validation" / "portable-backup.json"
            self.assertTrue(backup_path.is_file())
            bundle = json.loads(backup_path.read_text(encoding="utf8"))
            self.assertEqual(bundle["format"], validation.BACKUP_FORMAT)
            self.assertEqual(bundle["schema_version"], 1)
            self.assertTrue(bundle["checksum"].startswith("sha256:"))
            self.assertTrue(studio_mod.valid(bundle["archive"]))

            # Mutate live state slightly after export to confirm rehearsal detects diff without applying it.
            studio.e.playq = ["l11111111"]
            studio.db["offsets"]["l11111111"] = 0.25
            before_rehearsal = copy.deepcopy(studio.archive())

            self.assertTrue(validation.handle(studio, "validation_rehearse"))
            res = validation.rehearse_restore(studio)
            self.assertTrue(res["ok"])
            self.assertTrue(res["rehearsal"])
            self.assertFalse(res["applied"])
            self.assertTrue(res["checksum_ok"])
            self.assertTrue(res["compatible"])
            self.assertTrue(res["valid_archive"])
            self.assertTrue(res["would_restore"])
            self.assertEqual(res["diff"]["queue"]["incoming"], 2)
            self.assertEqual(res["diff"]["queue"]["current"], 1)
            self.assertEqual(res["diff"]["offsets"]["changed"], 1)

            # Live state must remain completely untouched after rehearsal.
            self.assertEqual(studio.archive(), before_rehearsal)
            self.assertNotEqual(snap_before["offsets"], studio.archive()["offsets"])

    def test_rehearsal_detects_tampering_version_and_missing_tracks(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            bundle, _ = validation.export_portable_backup(studio)

            # 1. Tampered archive fails checksum.
            tampered = copy.deepcopy(bundle)
            tampered["archive"]["pos"] = 55.0
            res_tamper = validation.rehearse_restore(studio, tampered)
            self.assertFalse(res_tamper["ok"])
            self.assertFalse(res_tamper["checksum_ok"])
            self.assertFalse(res_tamper["would_restore"])
            self.assertIn("checksum_mismatch", res_tamper["errors"])

            # 2. Unsupported schema version.
            bad_ver = copy.deepcopy(bundle)
            bad_ver["schema_version"] = 99
            res_ver = validation.rehearse_restore(studio, bad_ver)
            self.assertFalse(res_ver["ok"])
            self.assertFalse(res_ver["compatible"])
            self.assertIn("unsupported_schema_version", res_ver["errors"])

            # 3. Missing track in studio.e.songs blocks would_restore while keeping checksum valid.
            studio.e.songs.pop("l22222222")
            res_missing = validation.rehearse_restore(studio, json.dumps(bundle))
            self.assertTrue(res_missing["ok"])
            self.assertTrue(res_missing["checksum_ok"])
            self.assertFalse(res_missing["would_restore"])
            self.assertEqual(res_missing["missing_queue"], ["l22222222"])
            self.assertIn("missing_queue_tracks", res_missing["warnings"])

    def test_export_rejects_outside_profile_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            studio = _make_studio(root / "active")
            with self.assertRaises(ValueError):
                validation.export_portable_backup(studio, root / "outside.json")


class DiagnosticsTests(unittest.TestCase):
    def test_percentiles_math(self):
        self.assertEqual(validation.percentiles([]), {"p50": 0.0, "p90": 0.0, "p95": 0.0, "p99": 0.0})
        self.assertEqual(validation.percentiles([42]), {"p50": 42.0, "p90": 42.0, "p95": 42.0, "p99": 42.0})
        vals = [10, 20, 30, 40, 50, float("nan"), float("inf"), True, None]
        summary = validation.summarize_distribution(vals)
        self.assertEqual(summary["count"], 5)
        self.assertEqual(summary["min"], 10.0)
        self.assertEqual(summary["p50"], 30.0)
        self.assertEqual(summary["max"], 50.0)
        self.assertGreater(summary["p95"], 45.0)

    def test_anonymized_diagnostics_has_percentiles_and_no_paths_or_pii(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            report = validation.build_diagnostics(studio, extra_samples={"frame_ms": [8.0, 12.0, 16.0, 25.0]})
            self.assertTrue(report["privacy"]["verified"])
            self.assertFalse(report["privacy"]["paths_included"])
            self.assertFalse(report["privacy"]["pii_included"])
            self.assertEqual(report["percentiles"]["track_duration_sec"]["count"], 2)
            self.assertEqual(report["percentiles"]["daily_listen_sec"]["count"], 2)
            self.assertEqual(report["percentiles"]["room_rtt_ms"]["count"], 3)
            self.assertEqual(report["percentiles"]["frame_ms"]["p50"], 14.0)

            serialized = json.dumps(report, ensure_ascii=False)
            for forbidden in (
                str(studio.e.home),
                str(studio.e.root),
                "Alice",
                "Secret",
                "Private",
                "987654321",
                "SECRET_SESSION_COOKIE_ABCDEF",
                "E:\\SecretLibraryRoot",
                "track1.flac",
            ):
                self.assertNotIn(forbidden, serialized)

            # Verify save command writes inside e.home/validation/diagnostic.json
            self.assertTrue(validation.handle(studio, "validation_save_diag"))
            diag_file = studio.e.home / "validation" / "diagnostic.json"
            self.assertTrue(diag_file.is_file())
            self.assertEqual(validation.contains_paths_or_pii(json.loads(diag_file.read_text(encoding="utf8"))), [])

    def test_pii_detector_catches_leaks(self):
        leaky = {"note": r"C:\Users\Bob\Music\song.mp3", "url": "https://example.com/a", "email": "a@b.com", "ip": "10.0.0.5"}
        findings = validation.contains_paths_or_pii(leaky)
        self.assertTrue(any(f.startswith("path_like:") for f in findings))
        self.assertTrue(any(f.startswith("url_like:") for f in findings))
        self.assertTrue(any(f.startswith("email_like:") for f in findings))
        self.assertTrue(any(f.startswith("ip_like:") for f in findings))


class SelfCheckTests(unittest.TestCase):
    def test_self_check_dependencies_versions_and_checksums(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            _, backup_path = validation.export_portable_backup(studio)
            res = validation.self_check(studio)
            self.assertTrue(res["ok"])
            self.assertTrue(res["compatibility"]["python_ok"])
            self.assertTrue(res["compatibility"]["studio_version_ok"])
            self.assertTrue(res["compatibility"]["archive_valid"])
            self.assertTrue(res["compatibility"]["portable_backup"]["checksum_ok"])
            self.assertTrue(res["dependencies"]["modules"]["validation"])
            self.assertTrue(res["dependencies"]["code_files"]["validation.py"]["readable"])

            # Verify explicit checksum checking passes and catches mismatches.
            expected_hex = validation.file_checksum(backup_path)
            ok_chk = validation.self_check(studio, expected_checksums={"validation/portable-backup.json": f"sha256:{expected_hex}"})
            self.assertTrue(ok_chk["ok"])
            self.assertEqual(ok_chk["checksums"]["validation/portable-backup.json"]["status"], "ok")

            bad_chk = validation.self_check(studio, expected_checksums={"validation/portable-backup.json": "0" * 64})
            self.assertFalse(bad_chk["ok"])
            self.assertEqual(bad_chk["checksums"]["validation/portable-backup.json"]["status"], "mismatch")

    def test_self_check_detects_corrupt_profile_json_and_tampered_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            _, backup_path = validation.export_portable_backup(studio)
            (studio.e.home / "state.json").write_text("{corrupt", encoding="utf8")
            data = json.loads(backup_path.read_text(encoding="utf8"))
            data["archive"]["mode"] = 2
            backup_path.write_text(json.dumps(data), encoding="utf8")

            res = validation.self_check(studio)
            self.assertFalse(res["ok"])
            self.assertEqual(res["status"], "fail")
            self.assertIn("corrupt_json:state.json", res["errors"])
            self.assertIn("portable_backup_checksum_mismatch", res["errors"])


class MigrationPreviewTests(unittest.TestCase):
    def test_same_profile_migration_preview_scope_and_non_destructive(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = _make_studio(Path(tmp))
            # Populate legacy/previous-release files inside the SAME profile directory.
            (studio.e.home / "state.json").write_text(
                json.dumps(
                    {
                        "version": 0,
                        "queue": ["l11111111", "bad_id", "l99999999"],
                        "cursor": 5,
                        "mode": 1,
                        "pos": 42.0,
                        "play_counts": {"l11111111": 9, "bad_count": -1},
                        "consents": {"987654321": {"charts": True}},
                        "quickRoom": "http://127.0.0.1:5000",
                        "favorites": ["l11111111"],
                        "session": "DO_NOT_MIGRATE",
                    }
                ),
                encoding="utf8",
            )
            (studio.e.home / "listens.json").write_text(
                json.dumps(
                    {
                        "2026-12-19": {"l11111111": ["Old Name", "Old Artist", 75.5]},
                        "not-a-date": {"l11111111": ["X", "Y", 10]},
                    }
                ),
                encoding="utf8",
            )
            (studio.e.home / "workspace.json").write_text(
                json.dumps(
                    {
                        "offsets": {"l11111111": 8.5, "l22222222": -0.25},
                        "tags": {
                            "l11111111": {"name": "Clean Title", "cover": "https://bad/cover.jpg", "path": "C:\\bad"}
                        },
                        "roots": [r"E:\PrivateMusic"],
                        "extension": {"url": "https://example.org/rss"},
                    }
                ),
                encoding="utf8",
            )

            before_archive = copy.deepcopy(studio.archive())
            before_state_txt = (studio.e.home / "state.json").read_text(encoding="utf8")

            preview = validation.preview_migration(studio)
            self.assertTrue(preview["preview_only"])
            self.assertFalse(preview["applied"])
            self.assertTrue(preview["same_profile"])
            self.assertEqual(preview["scope"], ["queue", "statistics", "offsets", "tags"])
            self.assertEqual(set(preview["preview"].keys()), {"queue", "statistics", "offsets", "tags"})

            # Disallowed keys must never enter preview payload.
            for forbidden in ("consents", "quickRoom", "favorites", "session", "roots", "extension"):
                self.assertIn(forbidden, preview["excluded_keys"])
                self.assertNotIn(forbidden, preview["preview"])

            # Verify sanitized values.
            self.assertEqual(preview["preview"]["queue"]["items"], ["l11111111", "l99999999"])
            self.assertEqual(preview["preview"]["queue"]["missing"], ["l99999999"])
            self.assertEqual(preview["preview"]["queue"]["cursor"], 0)
            self.assertEqual(preview["preview"]["offsets"]["l11111111"], 5.0)
            self.assertEqual(preview["preview"]["tags"]["l11111111"], {"name": "Clean Title"})
            self.assertEqual(preview["preview"]["statistics"]["playCounts"], {"l11111111": 9})
            self.assertIn("2026-12-19", preview["preview"]["statistics"]["days"])
            self.assertNotIn("not-a-date", preview["preview"]["statistics"]["days"])

            # Verify non-destructive behavior.
            self.assertEqual(studio.archive(), before_archive)
            self.assertEqual((studio.e.home / "state.json").read_text(encoding="utf8"), before_state_txt)

            # Verify handle('validation_migrate') records summary cleanly.
            self.assertTrue(validation.handle(studio, "validation_migrate"))
            self.assertTrue(studio.db["validation"]["migration"]["preview_only"])
            self.assertFalse(studio.db["validation"]["migration"]["applied"])

    def test_migration_rejects_other_profile_paths_and_markers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            studio = _make_studio(root / "profile_a")
            other = root / "profile_b"
            other.mkdir()
            (other / "state.json").write_text(json.dumps({"queue": ["l11111111"]}), encoding="utf8")

            with self.assertRaises(ValueError):
                validation.preview_migration(studio, other / "state.json")
            with self.assertRaises(ValueError):
                validation.preview_migration(studio, "../profile_b/state.json")
            with self.assertRaises(ValueError):
                validation.preview_migration(studio, {"profile": "profile_b", "queue": []})


if __name__ == "__main__":
    unittest.main()
