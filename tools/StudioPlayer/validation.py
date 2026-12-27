"""Validation, portable backup/rehearsal, anonymized diagnostics, self-check, and migration preview."""

from __future__ import annotations

import copy
import hashlib
import hmac
import importlib.util
import json
import math
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BACKUP_FORMAT = "mp-solo-portable-backup"
SCHEMA_VERSION = 1
SUPPORTED_SCHEMA_VERSIONS = (1,)
SUPPORTED_ARCHIVE_VERSIONS = (1,)
MIGRATION_SCOPE = ("queue", "statistics", "offsets", "tags")
ALLOWED_TAG_FIELDS = ("name", "artist", "album", "date", "genre")
TRACK_ID_RE = re.compile(r"^[wl][0-9a-f]{1,40}$")
CHECKSUM_RE = re.compile(r"^sha256:([0-9a-f]{64})$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

CORE_MODULES = (
    "engine",
    "studio",
    "features",
    "indexer",
    "catalog",
    "journal",
    "timing",
    "sound",
    "effects",
    "room",
    "listener",
    "feeds",
    "desktop",
    "validation",
)
RUNTIME_FILES = (
    "mpv.exe",
    "ffmpeg.exe",
    "node.exe",
    "cloud.cjs",
    "palette.cjs",
)
PROFILE_FILES = (
    "workspace.json",
    "state.json",
    "listens.json",
    "index.json",
    "backup.json",
    "validation/portable-backup.json",
)

_WINDOWS_PATH_RE = re.compile(r"(?i)(?:^|[\s\"'=(])[a-z]:[\\/]")
_UNC_PATH_RE = re.compile(r"\\\\[^\\\s]+")
_UNIX_PATH_RE = re.compile(r"(?i)(?:/Users/|/home/|/var/|/tmp/|/etc/|/mnt/|file://)")
_URL_RE = re.compile(r"(?i)https?://")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _canonical_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def compute_checksum(obj) -> str:
    """Return canonical SHA-256 checksum string (`sha256:<hex>`) for JSON-serializable data."""
    digest = hashlib.sha256(_canonical_json(obj).encode("utf-8")).hexdigest()
    return f"sha256:{digest}"


def file_checksum(path: Path) -> str:
    """Compute SHA-256 hex digest of a file using chunked reads."""
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _atomic_write_json(e, dest: Path, obj) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if hasattr(e, "save"):
        e.save(dest, obj)
        return
    tmp = dest.with_suffix(".new")
    tmp.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf8")
    tmp.replace(dest)


def _read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf8"))
    except Exception:
        return default


def _note(studio, msg: str) -> None:
    e = getattr(studio, "e", None)
    if e is not None and hasattr(e, "note"):
        e.note(msg)


def _state_bucket(studio) -> dict:
    db = getattr(studio, "db", None)
    if not isinstance(db, dict):
        return {}
    bucket = db.setdefault("validation", {})
    if not isinstance(bucket, dict):
        bucket = {}
        db["validation"] = bucket
    return bucket


def _resolve_in_dir(base: Path, target: Path | str) -> Path:
    """Resolve `target` relative to `base` and reject any path escaping `base`."""
    base_resolved = base.resolve()
    cand = Path(target)
    if str(target).startswith("\\\\"):
        raise ValueError("path escapes profile directory")
    resolved = cand.resolve() if cand.is_absolute() else (base_resolved / cand).resolve()
    if not resolved.is_relative_to(base_resolved):
        raise ValueError("path escapes profile directory")
    # Also verify no symlink component under base points outside base.
    cur = resolved
    while cur != base_resolved:
        if cur.is_symlink() and not cur.resolve().is_relative_to(base_resolved):
            raise ValueError("symlink escapes profile directory")
        cur = cur.parent
    return resolved


def _is_finite_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def percentiles(values, points=(50, 90, 95, 99)) -> dict:
    """Compute interpolated percentiles for finite numeric values."""
    clean = sorted(float(v) for v in values if _is_finite_number(v))
    if not clean:
        return {f"p{int(p)}": 0.0 for p in points}
    out = {}
    for p in points:
        if len(clean) == 1:
            val = clean[0]
        else:
            pos = (len(clean) - 1) * (float(p) / 100.0)
            lo = int(math.floor(pos))
            hi = min(len(clean) - 1, lo + 1)
            frac = pos - lo
            val = clean[lo] * (1.0 - frac) + clean[hi] * frac
        out[f"p{int(p)}"] = round(val, 2)
    return out


def summarize_distribution(values, decimals: int = 2) -> dict:
    """Return count, min, p50, p90, p95, p99, max, and mean for finite numeric values."""
    clean = sorted(float(v) for v in values if _is_finite_number(v))
    if not clean:
        return dict(count=0, min=0.0, p50=0.0, p90=0.0, p95=0.0, p99=0.0, max=0.0, mean=0.0)
    pct = percentiles(clean, (50, 90, 95, 99))
    return dict(
        count=len(clean),
        min=round(clean[0], decimals),
        p50=round(pct["p50"], decimals),
        p90=round(pct["p90"], decimals),
        p95=round(pct["p95"], decimals),
        p99=round(pct["p99"], decimals),
        max=round(clean[-1], decimals),
        mean=round(sum(clean) / len(clean), decimals),
    )


def _archive_summary(archive: dict) -> dict:
    return dict(
        queue=len(archive.get("queue") or []),
        favorites=len(archive.get("favorites") or []),
        days=len(archive.get("days") or {}),
        playCounts=len(archive.get("playCounts") or {}),
        offsets=len(archive.get("offsets") or {}),
        ratings=len(archive.get("ratings") or {}),
        tags=len(archive.get("tags") or {}),
        bindings=len(archive.get("bindings") or {}),
    )


def _build_portable_bundle(studio) -> dict:
    import studio as studio_mod

    archive = copy.deepcopy(studio.archive())
    if not studio_mod.valid(archive):
        raise ValueError("current studio archive failed validation")
    return dict(
        format=BACKUP_FORMAT,
        schema_version=SCHEMA_VERSION,
        archive_version=archive.get("version", 1),
        created_at=_utc_now_iso(),
        checksum=compute_checksum(archive),
        summary=_archive_summary(archive),
        archive=archive,
    )


def export_portable_backup(studio, path: Path | str | None = None):
    """Build and write a versioned, checksummed portable backup bundle inside `e.home`."""
    home = Path(studio.e.home)
    dest = _resolve_in_dir(home, path if path is not None else Path("validation") / "portable-backup.json")
    bundle = _build_portable_bundle(studio)
    _atomic_write_json(studio.e, dest, bundle)
    return bundle, dest


def _load_backup_source(studio, source):
    home = Path(studio.e.home)
    if source is None:
        p = _resolve_in_dir(home, Path("validation") / "portable-backup.json")
        if not p.is_file():
            raise FileNotFoundError("portable backup not found")
        raw = json.loads(p.read_text(encoding="utf8"))
        return raw, p.relative_to(home.resolve()).as_posix()
    if isinstance(source, Path):
        p = _resolve_in_dir(home, source)
        return json.loads(p.read_text(encoding="utf8")), p.relative_to(home.resolve()).as_posix()
    if isinstance(source, str):
        text = source.strip()
        if text.startswith("{"):
            return json.loads(text), "clipboard"
        p = _resolve_in_dir(home, text)
        return json.loads(p.read_text(encoding="utf8")), p.relative_to(home.resolve()).as_posix()
    if isinstance(source, dict):
        return copy.deepcopy(source), "memory"
    raise ValueError("unsupported backup source")


def _count_dict_diff(cur: dict, cand: dict) -> dict:
    added = sum(1 for k in cand if k not in cur)
    removed = sum(1 for k in cur if k not in cand)
    changed = sum(1 for k, v in cand.items() if k in cur and cur[k] != v)
    unchanged = sum(1 for k, v in cand.items() if k in cur and cur[k] == v)
    return dict(added=added, removed=removed, changed=changed, unchanged=unchanged)


def rehearse_restore(studio, source=None) -> dict:
    """Dry-run restore rehearsal for a versioned portable backup. Never mutates user state."""
    import studio as studio_mod

    errors = []
    warnings = []
    source_label = "unknown"
    try:
        bundle, source_label = _load_backup_source(studio, source)
    except FileNotFoundError:
        return dict(
            ok=False,
            rehearsal=True,
            applied=False,
            source="missing",
            compatible=False,
            checksum_ok=False,
            valid_archive=False,
            would_restore=False,
            errors=["backup_not_found"],
            warnings=[],
            missing_queue=[],
            missing_favorites=[],
            diff={},
        )
    except (OSError, ValueError, json.JSONDecodeError):
        return dict(
            ok=False,
            rehearsal=True,
            applied=False,
            source=source_label,
            compatible=False,
            checksum_ok=False,
            valid_archive=False,
            would_restore=False,
            errors=["invalid_backup_source"],
            warnings=[],
            missing_queue=[],
            missing_favorites=[],
            diff={},
        )

    if not isinstance(bundle, dict):
        return dict(
            ok=False,
            rehearsal=True,
            applied=False,
            source=source_label,
            compatible=False,
            checksum_ok=False,
            valid_archive=False,
            would_restore=False,
            errors=["invalid_bundle_type"],
            warnings=[],
            missing_queue=[],
            missing_favorites=[],
            diff={},
        )

    if bundle.get("format") != BACKUP_FORMAT:
        errors.append("invalid_format")
    schema_ver = bundle.get("schema_version")
    schema_ok = type(schema_ver) is int and schema_ver in SUPPORTED_SCHEMA_VERSIONS
    if not schema_ok:
        errors.append("unsupported_schema_version")

    archive = bundle.get("archive")
    if not isinstance(archive, dict):
        errors.append("missing_archive")
        return dict(
            ok=False,
            rehearsal=True,
            applied=False,
            source=source_label,
            schema_version=schema_ver,
            compatible=False,
            checksum_ok=False,
            valid_archive=False,
            would_restore=False,
            errors=errors,
            warnings=warnings,
            missing_queue=[],
            missing_favorites=[],
            diff={},
        )

    archive_ver = archive.get("version")
    archive_ver_ok = type(archive_ver) is int and archive_ver in SUPPORTED_ARCHIVE_VERSIONS
    if not archive_ver_ok:
        errors.append("unsupported_archive_version")

    declared_checksum = bundle.get("checksum")
    checksum_ok = False
    if not isinstance(declared_checksum, str) or not CHECKSUM_RE.fullmatch(declared_checksum):
        errors.append("checksum_missing_or_malformed")
    else:
        expected_checksum = compute_checksum(archive)
        checksum_ok = hmac.compare_digest(declared_checksum, expected_checksum)
        if not checksum_ok:
            errors.append("checksum_mismatch")

    valid_archive = bool(studio_mod.valid(archive))
    if not valid_archive:
        errors.append("invalid_archive_schema")

    songs = getattr(studio.e, "songs", {}) or {}
    queue = archive.get("queue") if isinstance(archive.get("queue"), list) else []
    favorites = archive.get("favorites") if isinstance(archive.get("favorites"), list) else []
    missing_queue = [k for k in queue if k not in songs]
    missing_favorites = [k for k in favorites if k not in songs]

    if not queue:
        warnings.append("empty_queue")
    if missing_queue:
        warnings.append("missing_queue_tracks")
    if missing_favorites:
        warnings.append("missing_favorite_tracks")
    cursor = archive.get("cursor", 0)
    if queue and (type(cursor) is not int or not (0 <= cursor < len(queue))):
        warnings.append("cursor_out_of_range")

    current = studio.archive()
    diff = dict(
        queue=dict(
            current=len(current.get("queue", [])),
            incoming=len(queue),
            available=len(queue) - len(missing_queue),
            missing=len(missing_queue),
        ),
        favorites=dict(
            current=len(current.get("favorites", [])),
            incoming=len(favorites),
            missing=len(missing_favorites),
        ),
        offsets=_count_dict_diff(current.get("offsets", {}), archive.get("offsets", {}) if isinstance(archive.get("offsets"), dict) else {}),
        ratings=_count_dict_diff(current.get("ratings", {}), archive.get("ratings", {}) if isinstance(archive.get("ratings"), dict) else {}),
        tags=_count_dict_diff(current.get("tags", {}), archive.get("tags", {}) if isinstance(archive.get("tags"), dict) else {}),
        bindings=_count_dict_diff(current.get("bindings", {}), archive.get("bindings", {}) if isinstance(archive.get("bindings"), dict) else {}),
        playCounts=_count_dict_diff(current.get("playCounts", {}), archive.get("playCounts", {}) if isinstance(archive.get("playCounts"), dict) else {}),
        days=_count_dict_diff(current.get("days", {}), archive.get("days", {}) if isinstance(archive.get("days"), dict) else {}),
    )

    compatible = schema_ok and archive_ver_ok
    would_restore = compatible and checksum_ok and valid_archive and bool(queue) and not missing_queue
    ok = compatible and checksum_ok and valid_archive and not errors

    return dict(
        ok=ok,
        rehearsal=True,
        applied=False,
        source=source_label,
        schema_version=schema_ver,
        archive_version=archive_ver,
        compatible=compatible,
        checksum_ok=checksum_ok,
        valid_archive=valid_archive,
        would_restore=would_restore,
        errors=errors,
        warnings=warnings,
        missing_queue=missing_queue,
        missing_favorites=missing_favorites,
        summary=_archive_summary(archive) if valid_archive else {},
        diff=diff,
    )


def _forbidden_tokens(studio) -> list[str]:
    tokens = []
    e = getattr(studio, "e", None)
    if e is not None:
        for attr in ("home", "root"):
            val = getattr(e, attr, None)
            if val:
                s = str(val)
                if len(s) >= 3:
                    tokens.append(s)
                    tokens.append(s.replace("\\", "/"))
        uid = getattr(e, "uid", 0)
        if uid and len(str(uid)) >= 5:
            tokens.append(str(uid))
        account = getattr(e, "account", "")
        if isinstance(account, str) and len(account) >= 3:
            tokens.append(account)
        session = getattr(e, "session", "")
        if isinstance(session, str) and len(session) >= 4:
            tokens.append(session)
        songs = getattr(e, "songs", {}) or {}
        for item in list(songs.values())[:200]:
            if isinstance(item, dict):
                p = item.get("path")
                if isinstance(p, str) and len(p) >= 4:
                    tokens.append(p)
                    tokens.append(p.replace("\\", "/"))
    db = getattr(studio, "db", {}) or {}
    for root_val in db.get("roots", []) or []:
        if isinstance(root_val, str) and len(root_val) >= 3:
            tokens.append(root_val)
            tokens.append(root_val.replace("\\", "/"))
    for env_key in ("USERPROFILE", "HOME", "USERNAME", "COMPUTERNAME"):
        val = os.environ.get(env_key, "")
        if len(val) >= 3 and env_key in ("USERPROFILE", "HOME"):
            tokens.append(val)
            tokens.append(val.replace("\\", "/"))
    return list(dict.fromkeys(tokens))


def contains_paths_or_pii(obj, extra_tokens=()) -> list[str]:
    """Scan a JSON-like structure for filesystem paths, URLs, emails, IPs, or forbidden tokens."""
    findings = []
    tokens = [t.casefold() for t in extra_tokens if isinstance(t, str) and len(t) >= 3]

    def walk(val, loc="root"):
        if isinstance(val, dict):
            for k, v in val.items():
                ks = str(k)
                if ks.lower() in ("path", "home", "root", "uid", "session", "cookie", "token", "url", "radio", "email", "roots"):
                    findings.append(f"forbidden_key:{loc}.{ks}")
                walk(v, f"{loc}.{ks}")
        elif isinstance(val, (list, tuple)):
            for idx, item in enumerate(val):
                walk(item, f"{loc}[{idx}]")
        elif isinstance(val, str):
            low = val.casefold()
            if _WINDOWS_PATH_RE.search(val) or _UNC_PATH_RE.search(val) or _UNIX_PATH_RE.search(val):
                findings.append(f"path_like:{loc}")
            if _URL_RE.search(val):
                findings.append(f"url_like:{loc}")
            if _EMAIL_RE.search(val):
                findings.append(f"email_like:{loc}")
            if _IPV4_RE.search(val):
                findings.append(f"ip_like:{loc}")
            for tok in tokens:
                if tok in low:
                    findings.append(f"token_match:{loc}")
                    break

    walk(obj)
    return findings


def _listener_samples(e):
    listener = getattr(e, "listener", None)
    if listener is None:
        return [], []
    g = getattr(listener, "g", None)
    if g is None:
        return [], []
    rtt = [float(x) * 1000.0 for x in getattr(g, "rtt_samples", ()) if _is_finite_number(x)]
    drift = [abs(float(x)) * 1000.0 for x in getattr(g, "drift_samples", ()) if _is_finite_number(x)]
    return rtt, drift


def build_diagnostics(studio, extra_samples: dict | None = None) -> dict:
    """Build anonymized diagnostics with percentiles and zero paths or PII."""
    e = studio.e
    db = getattr(studio, "db", {}) or {}
    songs = getattr(e, "songs", {}) or {}
    library = getattr(e, "library", []) or []
    diary = getattr(e, "diary", None)
    days = getattr(diary, "days", {}) if diary is not None else {}
    if not isinstance(days, dict):
        days = {}

    durations = []
    formats = {}
    sample_rates = {}
    source_ids = library if library else list(songs.keys())
    for sid in source_ids:
        item = songs.get(sid)
        if not isinstance(item, dict):
            continue
        dur = item.get("dur")
        if _is_finite_number(dur) and float(dur) >= 0:
            durations.append(float(dur))
        fmt = str(item.get("fmt") or "").strip().upper()
        if fmt and re.fullmatch(r"[A-Z0-9]{1,10}", fmt):
            formats[fmt] = formats.get(fmt, 0) + 1
        rate = item.get("rate")
        if type(rate) is int and rate > 0:
            rkey = str(rate)
            sample_rates[rkey] = sample_rates.get(rkey, 0) + 1

    daily_totals = []
    track_listens = []
    for entries in days.values():
        if not isinstance(entries, dict):
            continue
        day_sum = 0.0
        for row_val in entries.values():
            if isinstance(row_val, list) and len(row_val) >= 3 and _is_finite_number(row_val[2]) and float(row_val[2]) >= 0:
                sec = float(row_val[2])
                track_listens.append(sec)
                day_sum += sec
        daily_totals.append(day_sum)

    play_counts = [float(v) for v in (getattr(e, "play_counts", {}) or {}).values() if _is_finite_number(v) and float(v) >= 0]
    offsets_ms = [float(v) * 1000.0 for v in (db.get("offsets", {}) or {}).values() if _is_finite_number(v)]
    ratings = [float(v) for v in (db.get("ratings", {}) or {}).values() if _is_finite_number(v)]
    rtt_ms, drift_ms = _listener_samples(e)

    pct_map = {
        "track_duration_sec": summarize_distribution(durations),
        "daily_listen_sec": summarize_distribution(daily_totals),
        "track_listen_sec": summarize_distribution(track_listens),
        "play_counts": summarize_distribution(play_counts),
        "track_offset_ms": summarize_distribution(offsets_ms),
        "ratings": summarize_distribution(ratings),
        "room_rtt_ms": summarize_distribution(rtt_ms),
        "room_drift_ms": summarize_distribution(drift_ms),
    }

    if isinstance(extra_samples, dict):
        for name, series in extra_samples.items():
            if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_]{1,40}", name) and isinstance(series, (list, tuple)):
                pct_map[name] = summarize_distribution(series)

    fx_cfg = studio.fx() if hasattr(studio, "fx") else {}
    mp = getattr(e, "mp", None)
    report = dict(
        version=SCHEMA_VERSION,
        schema="mp-solo-diagnostics",
        generated_at=_utc_now_iso(),
        counts=dict(
            library=len(library),
            songs=len(songs),
            queued=len(getattr(e, "playq", []) or []),
            favorites=len(getattr(e, "favorites", []) or []),
            history=len(getattr(e, "history", []) or []),
            days=len(days),
            play_count_entries=len(getattr(e, "play_counts", {}) or {}),
            offsets=len(db.get("offsets", {}) or {}),
            ratings=len(db.get("ratings", {}) or {}),
            tags=len(db.get("tags", {}) or {}),
            bindings=len(db.get("bindings", {}) or {}),
        ),
        runtime=dict(
            loaded=bool(getattr(e, "loaded", False)),
            paused=bool(getattr(e, "paused", False)),
            exclusive=bool(getattr(e, "exclusive", False)),
            mode=int(getattr(e, "mode", 0) or 0),
            engine_alive=bool(mp is not None and mp.poll() is None),
            eq_enabled=bool(isinstance(fx_cfg, dict) and fx_cfg.get("enabled")),
            gapless=bool(db.get("gapless")),
            watch=bool(db.get("watch")),
        ),
        formats=formats,
        sample_rates=sample_rates,
        percentiles=pct_map,
        privacy=dict(paths_included=False, pii_included=False, verified=False),
    )

    findings = contains_paths_or_pii(report, _forbidden_tokens(studio))
    if findings:
        raise ValueError("diagnostics privacy check failed: " + ", ".join(findings))
    report["privacy"]["verified"] = True
    return report


def export_diagnostics(studio, path: Path | str | None = None, extra_samples: dict | None = None):
    """Generate and save anonymized diagnostics inside `e.home`."""
    home = Path(studio.e.home)
    dest = _resolve_in_dir(home, path if path is not None else Path("validation") / "diagnostic.json")
    report = build_diagnostics(studio, extra_samples=extra_samples)
    _atomic_write_json(studio.e, dest, report)
    return report, dest


def _inspect_file(base: Path, rel: str, category: str) -> dict:
    p = _resolve_in_dir(base, rel)
    info = dict(name=rel, category=category, present=p.is_file(), readable=False, size=0, sha256="")
    if not p.is_file():
        return info
    try:
        info["size"] = p.stat().st_size
        info["sha256"] = file_checksum(p)
        info["readable"] = True
    except OSError:
        info["readable"] = False
    return info


def self_check(studio, expected_checksums: dict | None = None) -> dict:
    """Verify file dependencies, version compatibility, and checksums without modifying data."""
    import studio as studio_mod

    e = studio.e
    root = Path(getattr(e, "root", Path.cwd()))
    home = Path(e.home)
    errors = []
    warnings = []

    modules = {}
    for mod in CORE_MODULES:
        spec = importlib.util.find_spec(mod)
        modules[mod] = bool(spec is not None)
        if not modules[mod]:
            warnings.append(f"module_missing:{mod}")

    code_files = {}
    for mod in CORE_MODULES:
        rel = f"{mod}.py"
        item = _inspect_file(root, rel, "python")
        code_files[rel] = item
        if item["present"] and not item["readable"]:
            errors.append(f"unreadable:{rel}")

    runtime_files = {}
    for rel in RUNTIME_FILES:
        item = _inspect_file(root, rel, "runtime")
        runtime_files[rel] = item
        if not item["present"]:
            warnings.append(f"runtime_missing:{rel}")
        elif not item["readable"]:
            errors.append(f"unreadable:{rel}")

    profile_files = {}
    for rel in PROFILE_FILES:
        item = _inspect_file(home, rel, "profile")
        if item["present"]:
            parsed = _read_json(_resolve_in_dir(home, rel), _UNSET := object())
            item["json_valid"] = parsed is not _UNSET
            if not item["json_valid"]:
                errors.append(f"corrupt_json:{rel}")
        else:
            item["json_valid"] = None
        profile_files[rel] = item

    # Version compatibility checks
    py_ok = sys.version_info >= (3, 10)
    if not py_ok:
        errors.append("unsupported_python_version")
    studio_ver = getattr(studio, "version", None)
    studio_ver_ok = studio_ver in SUPPORTED_SCHEMA_VERSIONS
    if not studio_ver_ok:
        errors.append("unsupported_studio_version")
    archive = studio.archive()
    archive_valid = bool(studio_mod.valid(archive))
    if not archive_valid:
        errors.append("invalid_live_archive")

    portable_check = dict(present=False, checksum_ok=None, compatible=None, valid_archive=None)
    portable_path = _resolve_in_dir(home, Path("validation") / "portable-backup.json")
    if portable_path.is_file():
        portable_check["present"] = True
        reh = rehearse_restore(studio, portable_path)
        portable_check.update(
            checksum_ok=reh["checksum_ok"],
            compatible=reh["compatible"],
            valid_archive=reh["valid_archive"],
        )
        if not reh["checksum_ok"]:
            errors.append("portable_backup_checksum_mismatch")
        if not reh["compatible"] or not reh["valid_archive"]:
            errors.append("portable_backup_incompatible")

    legacy_backup = _resolve_in_dir(home, "backup.json")
    backup_compat = None
    if legacy_backup.is_file():
        bdata = _read_json(legacy_backup, None)
        backup_compat = bool(studio_mod.valid(bdata))
        if not backup_compat:
            warnings.append("backup_json_incompatible")

    # Explicit expected checksum verification
    checksum_results = {}
    if expected_checksums is not None:
        if not isinstance(expected_checksums, dict):
            raise ValueError("expected_checksums must be a dict")
        for rel, expected in expected_checksums.items():
            if not isinstance(rel, str) or not isinstance(expected, str):
                raise ValueError("invalid expected_checksums entry")
            norm_expected = expected.removeprefix("sha256:").lower()
            target = None
            for base in (root, home):
                cand = _resolve_in_dir(base, rel)
                if cand.is_file():
                    target = cand
                    break
            if target is None:
                checksum_results[rel] = dict(status="missing", match=False)
                errors.append(f"checksum_target_missing:{rel}")
            else:
                actual = file_checksum(target)
                match = hmac.compare_digest(actual, norm_expected)
                checksum_results[rel] = dict(status="ok" if match else "mismatch", match=match, sha256=actual)
                if not match:
                    errors.append(f"checksum_mismatch:{rel}")

    return dict(
        ok=not errors,
        status="fail" if errors else ("warn" if warnings else "pass"),
        errors=errors,
        warnings=warnings,
        dependencies=dict(
            modules=modules,
            code_files=code_files,
            runtime_files=runtime_files,
            profile_files=profile_files,
        ),
        compatibility=dict(
            python_version=f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            python_ok=py_ok,
            studio_version=studio_ver,
            studio_version_ok=studio_ver_ok,
            archive_version=archive.get("version"),
            archive_valid=archive_valid,
            portable_backup=portable_check,
            backup_json_valid=backup_compat,
        ),
        checksums=checksum_results,
    )


def _load_same_profile_migration_source(studio, source):
    home = Path(studio.e.home)
    home_resolved = home.resolve()

    if source is None:
        merged = {}
        sources_read = []
        state_file = _resolve_in_dir(home, "state.json")
        if state_file.is_file():
            state = _read_json(state_file, None)
            if not isinstance(state, dict):
                raise ValueError("corrupt state.json in profile")
            sources_read.append("state.json")
            for k in ("queue", "cursor", "mode", "pos", "play_counts", "playCounts", "version"):
                if k in state:
                    merged[k] = state[k]
            for extra in state:
                if extra not in merged:
                    merged.setdefault("_ignored_keys", []).append(extra)
        listens_file = _resolve_in_dir(home, "listens.json")
        if listens_file.is_file():
            days = _read_json(listens_file, None)
            if not isinstance(days, dict):
                raise ValueError("corrupt listens.json in profile")
            sources_read.append("listens.json")
            merged["days"] = days
        ws_file = _resolve_in_dir(home, "workspace.json")
        if ws_file.is_file():
            ws = _read_json(ws_file, None)
            if not isinstance(ws, dict):
                raise ValueError("corrupt workspace.json in profile")
            sources_read.append("workspace.json")
            for k in ("offsets", "tags", "version"):
                if k in ws:
                    merged[k] = ws[k]
            for extra in ws:
                if extra not in ("offsets", "tags", "version"):
                    merged.setdefault("_ignored_keys", []).append(extra)
        if not sources_read:
            merged["queue"] = list(getattr(studio.e, "playq", []) or [])
            merged["cursor"] = int(getattr(studio.e, "cursor", 0) or 0)
            merged["mode"] = int(getattr(studio.e, "mode", 0) or 0)
            merged["pos"] = float(getattr(studio.e, "pos", 0.0) or 0.0)
            merged["days"] = copy.deepcopy(getattr(studio.e.diary, "days", {}) or {})
            merged["playCounts"] = copy.deepcopy(getattr(studio.e, "play_counts", {}) or {})
            merged["offsets"] = copy.deepcopy(studio.db.get("offsets", {}) or {})
            merged["tags"] = copy.deepcopy(studio.db.get("tags", {}) or {})
            merged["version"] = getattr(studio, "version", 1)
            sources_read.append("live_profile")
        return merged, sources_read

    if isinstance(source, Path):
        p = _resolve_in_dir(home, source)
        data = json.loads(p.read_text(encoding="utf8"))
        if not isinstance(data, dict):
            raise ValueError("migration source must be a JSON object")
        return data, [p.relative_to(home_resolved).as_posix()]

    if isinstance(source, str):
        text = source.strip()
        if text.startswith("{"):
            data = json.loads(text)
            if not isinstance(data, dict):
                raise ValueError("migration source must be a JSON object")
            return data, ["clipboard"]
        p = _resolve_in_dir(home, text)
        data = json.loads(p.read_text(encoding="utf8"))
        if not isinstance(data, dict):
            raise ValueError("migration source must be a JSON object")
        return data, [p.relative_to(home_resolved).as_posix()]

    if isinstance(source, dict):
        return copy.deepcopy(source), ["memory"]

    raise ValueError("unsupported migration source")


def preview_migration(studio, source=None, target_version: int = 1) -> dict:
    """
    Optional non-destructive release migration preview for queue, local statistics,
    offsets, and tags ONLY, strictly confined to the same profile (`studio.e.home`).
    """
    if target_version not in SUPPORTED_ARCHIVE_VERSIONS:
        raise ValueError("unsupported target_version")

    raw, sources_read = _load_same_profile_migration_source(studio, source)

    # Guard against cross-profile metadata markers inside dict sources.
    home_resolved = Path(studio.e.home).resolve()
    for profile_key in ("profile", "profile_path", "home"):
        if profile_key in raw and raw[profile_key]:
            val = str(raw[profile_key])
            if val not in (home_resolved.name, str(home_resolved), str(studio.e.home)):
                raise ValueError("migration preview is restricted to the same profile")

    warnings = []
    excluded_keys = list(raw.get("_ignored_keys") or [])
    allowed_input_keys = {"version", "queue", "cursor", "mode", "pos", "days", "playCounts", "play_counts", "offsets", "tags", "profile", "profile_path", "home", "_ignored_keys"}
    for k in raw:
        if k not in allowed_input_keys and k not in excluded_keys:
            excluded_keys.append(k)
    excluded_keys = sorted(set(excluded_keys))

    songs = getattr(studio.e, "songs", {}) or {}

    # 1. Queue preview
    raw_queue = raw.get("queue")
    if raw_queue is None:
        raw_queue = []
    if not isinstance(raw_queue, list):
        warnings.append("invalid_queue_type")
        raw_queue = []
    cand_queue = []
    skipped_queue = []
    for k in raw_queue:
        if isinstance(k, str) and TRACK_ID_RE.fullmatch(k):
            cand_queue.append(k)
        else:
            skipped_queue.append(str(k))
    if skipped_queue:
        warnings.append("skipped_invalid_queue_ids")
    missing_queue = [k for k in cand_queue if k not in songs]
    if missing_queue:
        warnings.append("missing_queue_tracks")

    raw_mode = raw.get("mode", getattr(studio.e, "mode", 0))
    cand_mode = raw_mode if raw_mode in (0, 1, 2) else 0
    raw_cursor = raw.get("cursor", getattr(studio.e, "cursor", 0))
    cand_cursor = raw_cursor if type(raw_cursor) is int and raw_cursor >= 0 else 0
    if cand_queue and cand_cursor >= len(cand_queue):
        cand_cursor = 0
        warnings.append("clamped_cursor")
    raw_pos = raw.get("pos", getattr(studio.e, "pos", 0.0))
    cand_pos = round(max(0.0, min(86400.0, float(raw_pos))), 3) if _is_finite_number(raw_pos) else 0.0

    # 2. Local statistics preview (days + playCounts)
    raw_days = raw.get("days")
    if raw_days is None:
        raw_days = {}
    if not isinstance(raw_days, dict):
        warnings.append("invalid_days_type")
        raw_days = {}
    cand_days = {}
    skipped_days = 0
    for day_key, entries in raw_days.items():
        if not isinstance(day_key, str) or not DATE_RE.fullmatch(day_key) or not isinstance(entries, dict):
            skipped_days += 1
            continue
        try:
            time.strptime(day_key, "%Y-%m-%d")
        except ValueError:
            skipped_days += 1
            continue
        clean_entries = {}
        for tid, item in entries.items():
            if not isinstance(tid, str) or not isinstance(item, list) or len(item) not in (3, 4):
                skipped_days += 1
                continue
            if not all(isinstance(x, str) for x in item[:2]) or not _is_finite_number(item[2]) or float(item[2]) < 0:
                skipped_days += 1
                continue
            entry_out = [item[0], item[1], float(item[2])]
            if len(item) == 4 and isinstance(item[3], dict):
                meta = item[3]
                hours = {str(h): float(s) for h, s in (meta.get("hours") or {}).items() if _is_finite_number(s) and float(s) >= 0} if isinstance(meta.get("hours"), dict) else {}
                meta_out = {"hours": hours}
                for num_k in ("count", "skip", "complete", "last", "bpm"):
                    if num_k in meta and _is_finite_number(meta[num_k]) and float(meta[num_k]) >= 0:
                        meta_out[num_k] = meta[num_k]
                for str_k in ("album", "genre", "lang"):
                    if str_k in meta and isinstance(meta[str_k], str):
                        meta_out[str_k] = meta[str_k]
                entry_out.append(meta_out)
            clean_entries[tid] = entry_out
        if clean_entries:
            cand_days[day_key] = clean_entries
    if skipped_days:
        warnings.append("skipped_malformed_stat_entries")

    raw_counts = raw.get("playCounts") if isinstance(raw.get("playCounts"), dict) else raw.get("play_counts")
    if raw_counts is None:
        raw_counts = {}
    if not isinstance(raw_counts, dict):
        warnings.append("invalid_play_counts_type")
        raw_counts = {}
    cand_counts = {}
    skipped_counts = 0
    for tid, val in raw_counts.items():
        if isinstance(tid, str) and _is_finite_number(val) and 0 <= float(val) < 1e12:
            cand_counts[tid] = int(val) if isinstance(val, int) else float(val)
        else:
            skipped_counts += 1
    if skipped_counts:
        warnings.append("skipped_invalid_play_counts")

    # 3. Offsets preview
    raw_offsets = raw.get("offsets")
    if raw_offsets is None:
        raw_offsets = {}
    if not isinstance(raw_offsets, dict):
        warnings.append("invalid_offsets_type")
        raw_offsets = {}
    cand_offsets = {}
    clamped_offsets = 0
    skipped_offsets = 0
    for tid, val in raw_offsets.items():
        if not isinstance(tid, str) or not TRACK_ID_RE.fullmatch(tid) or not _is_finite_number(val):
            skipped_offsets += 1
            continue
        num = float(val)
        if abs(num) > 5.0:
            clamped_offsets += 1
            num = max(-5.0, min(5.0, num))
        cand_offsets[tid] = round(num, 3)
    if clamped_offsets:
        warnings.append("clamped_offsets")
    if skipped_offsets:
        warnings.append("skipped_invalid_offsets")

    # 4. Tags preview
    raw_tags = raw.get("tags")
    if raw_tags is None:
        raw_tags = {}
    if not isinstance(raw_tags, dict):
        warnings.append("invalid_tags_type")
        raw_tags = {}
    cand_tags = {}
    stripped_tag_fields = 0
    skipped_tags = 0
    for tid, meta in raw_tags.items():
        if not isinstance(tid, str) or not TRACK_ID_RE.fullmatch(tid) or not isinstance(meta, dict):
            skipped_tags += 1
            continue
        clean_meta = {}
        for f, v in meta.items():
            if f in ALLOWED_TAG_FIELDS and isinstance(v, str):
                clean_meta[f] = v
            else:
                stripped_tag_fields += 1
        if clean_meta:
            cand_tags[tid] = clean_meta
    if stripped_tag_fields:
        warnings.append("stripped_non_standard_tag_fields")
    if skipped_tags:
        warnings.append("skipped_invalid_tags")

    cur_queue = [k for k in (getattr(studio.e, "playq", []) or []) if isinstance(k, str) and k.startswith(("w", "l"))]
    cur_days = getattr(getattr(studio.e, "diary", None), "days", {}) or {}
    cur_counts = getattr(studio.e, "play_counts", {}) or {}
    cur_offsets = (getattr(studio, "db", {}) or {}).get("offsets", {}) or {}
    cur_tags = (getattr(studio, "db", {}) or {}).get("tags", {}) or {}

    diff = dict(
        queue=dict(
            current=len(cur_queue),
            candidate=len(cand_queue),
            available=len(cand_queue) - len(missing_queue),
            missing=len(missing_queue),
            changed=cand_queue != cur_queue,
        ),
        statistics=dict(
            days=_count_dict_diff(cur_days, cand_days),
            playCounts=_count_dict_diff(cur_counts, cand_counts),
        ),
        offsets=_count_dict_diff(cur_offsets, cand_offsets),
        tags=_count_dict_diff(cur_tags, cand_tags),
    )

    source_version = raw.get("version", 0)
    return dict(
        preview_only=True,
        applied=False,
        same_profile=True,
        sources=sources_read,
        source_version=source_version,
        target_version=target_version,
        scope=list(MIGRATION_SCOPE),
        excluded_keys=excluded_keys,
        warnings=warnings,
        diff=diff,
        preview=dict(
            queue=dict(items=cand_queue, cursor=cand_cursor, mode=cand_mode, pos=cand_pos, missing=missing_queue),
            statistics=dict(days=cand_days, playCounts=cand_counts),
            offsets=cand_offsets,
            tags=cand_tags,
        ),
    )


def handle(studio, cmd: str, value=None) -> bool:
    """Handle `validation_*` commands without modifying user data or destructive state."""
    if not isinstance(cmd, str) or not cmd.startswith("validation_"):
        return False
    bucket = _state_bucket(studio)

    if cmd == "validation_export":
        try:
            bundle, dest = export_portable_backup(studio)
            bucket["backup"] = dict(
                checksum=bundle["checksum"],
                schema_version=bundle["schema_version"],
                created_at=bundle["created_at"],
                summary=bundle["summary"],
                file=dest.name,
            )
            studio.save()
            _note(studio, "已导出版本化便携备份")
        except (OSError, ValueError):
            _note(studio, "当前数据无法生成便携备份")
        return True

    if cmd == "validation_rehearse":
        res = rehearse_restore(studio, value)
        bucket["rehearsal"] = dict(
            ok=res["ok"],
            would_restore=res["would_restore"],
            checksum_ok=res["checksum_ok"],
            compatible=res["compatible"],
            errors=res["errors"],
            warnings=res["warnings"],
            missing_queue=len(res["missing_queue"]),
            missing_favorites=len(res["missing_favorites"]),
            diff=res["diff"],
        )
        studio.save()
        if res["would_restore"]:
            _note(studio, "恢复预演通过：队列与校验和兼容")
        elif res["ok"]:
            _note(studio, "校验通过，但存在缺失曲目未演练恢复")
        else:
            _note(studio, "恢复预演未通过，请检查版本或校验和")
        return True

    if cmd == "validation_clear_rehearsal":
        bucket.pop("rehearsal", None)
        studio.save()
        _note(studio, "已清除恢复预演")
        return True

    if cmd in ("validation_diag", "validation_save_diag"):
        try:
            if cmd == "validation_save_diag":
                report, dest = export_diagnostics(studio)
                saved_name = dest.name
            else:
                report = build_diagnostics(studio)
                saved_name = ""
            bucket["diagnostic"] = dict(
                generated_at=report["generated_at"],
                counts=report["counts"],
                percentiles=report["percentiles"],
                privacy=report["privacy"],
                saved=bool(saved_name),
            )
            studio.save()
            _note(studio, "已保存匿名诊断" if saved_name else "已生成匿名分位诊断")
        except (OSError, ValueError):
            _note(studio, "诊断生成失败")
        return True

    if cmd == "validation_selfcheck":
        res = self_check(studio)
        bucket["self_check"] = dict(
            ok=res["ok"],
            status=res["status"],
            errors=res["errors"],
            warnings=res["warnings"],
            python_version=res["compatibility"]["python_version"],
            studio_version=res["compatibility"]["studio_version"],
            portable_present=res["compatibility"]["portable_backup"]["present"],
            portable_checksum_ok=res["compatibility"]["portable_backup"]["checksum_ok"],
        )
        studio.save()
        _note(studio, "自检通过" if res["status"] == "pass" else ("自检存在告警" if res["status"] == "warn" else "自检发现异常"))
        return True

    if cmd == "validation_migrate":
        try:
            res = preview_migration(studio, source=value)
            bucket["migration"] = dict(
                preview_only=True,
                applied=False,
                same_profile=True,
                sources=res["sources"],
                source_version=res["source_version"],
                target_version=res["target_version"],
                warnings=res["warnings"],
                excluded_keys=res["excluded_keys"],
                diff=res["diff"],
            )
            studio.save()
            _note(studio, "已生成同配置迁移预览，未写入正式数据")
        except (OSError, ValueError, json.JSONDecodeError):
            _note(studio, "迁移预览失败：仅支持同 profile 数据")
        return True

    if cmd == "validation_clear_migrate":
        bucket.pop("migration", None)
        studio.save()
        _note(studio, "已清除迁移预览")
        return True

    return False


def screen(studio, key: str):
    """Render `(title, subtitle, rows)` for `validation` and `validation_*` screens."""
    from studio import row, btn, op, clip, goto

    bucket = (getattr(studio, "db", {}) or {}).get("validation") or {}
    if not isinstance(bucket, dict):
        bucket = {}

    if key == "validation_backup":
        b = bucket.get("backup") or {}
        r = bucket.get("rehearsal") or {}
        chk = b.get("checksum", "")
        chk_short = chk[:18] + "…" if len(chk) > 18 else (chk or "尚未导出")
        qdiff = (r.get("diff") or {}).get("queue") or {}
        reh_text = (
            f"可用 {qdiff.get('available', 0)}/{qdiff.get('incoming', 0)} 首 · 校验{'通过' if r.get('checksum_ok') else '失败'}"
            if r
            else "仅干跑校验，不覆盖当前队列与统计"
        )
        diff_parts = []
        if r:
            for name, label in (("offsets", "偏移"), ("tags", "标签"), ("playCounts", "次数")):
                d = (r.get("diff") or {}).get(name) or {}
                diff_parts.append(f"{label}+{d.get('added', 0)}/~{d.get('changed', 0)}")
        rows = [
            row("版本化便携包", f"v{SCHEMA_VERSION} · {chk_short}", op("导出备份", "validation_export")),
            row("恢复预演", reh_text, op("本地预演", "validation_rehearse"), clip("剪贴预演", "validation_rehearse")),
            row("字段差异", "  ".join(diff_parts) if diff_parts else "等待预演结果", op("清预演", "validation_clear_rehearsal")),
            row("数据保护", "不改写工作区、日记或收听统计"),
            row("返回总览", "保留当前队列与设置", goto("返回", "validation")),
        ]
        return "便携备份与预演", "版本化校验与非破坏性预演", rows

    if key == "validation_diag":
        d = bucket.get("diagnostic") or {}
        pct = d.get("percentiles") or {}
        dur = pct.get("track_duration_sec") or {}
        day = pct.get("daily_listen_sec") or {}
        off = pct.get("track_offset_ms") or {}
        priv = d.get("privacy") or {}
        rows = [
            row("匿名分位诊断", "不含路径、账号、歌名或令牌", op("生成诊断", "validation_diag"), op("保存诊断", "validation_save_diag")),
            row("曲目时长", f"P50 {dur.get('p50', 0):.1f}s · P95 {dur.get('p95', 0):.1f}s · {dur.get('count', 0)} 首" if dur else "点击生成查看分位数"),
            row("每日收听", f"P50 {day.get('p50', 0):.1f}s · P95 {day.get('p95', 0):.1f}s · {day.get('count', 0)} 天" if day else "按天聚合收听秒数"),
            row("偏移分布", f"P50 {off.get('p50', 0):+.1f} ms · P95 {off.get('p95', 0):+.1f} ms" if off else "单曲偏移毫秒分位"),
            row("脱敏校验", "已验证无路径与 PII" if priv.get("verified") else "导出前自动执行脱敏检查", goto("返回", "validation")),
        ]
        return "匿名诊断", "P50 / P90 / P95 / P99 · 零 PII", rows

    if key == "validation_self":
        s = bucket.get("self_check") or {}
        status_map = {"pass": "通过", "warn": "存在告警", "fail": "发现异常"}
        status_text = status_map.get(s.get("status"), "尚未运行")
        p_chk = "已校验" if s.get("portable_checksum_ok") else ("未发现" if not s.get("portable_present") else "不匹配")
        rows = [
            row("运行自检", f"当前状态：{status_text}", op("运行自检", "validation_selfcheck")),
            row("版本兼容", f"Python {s.get('python_version', '—')} · Schema v{s.get('studio_version', SCHEMA_VERSION)}" if s else "核对运行时与存档版本"),
            row("文件校验和", f"便携备份 SHA-256：{p_chk}" if s else "核对依赖文件与备份摘要"),
            row("问题计数", f"错误 {len(s.get('errors', []))} · 告警 {len(s.get('warnings', []))}" if s else "仅只读检查本目录"),
            row("返回总览", "不启动外部组件", goto("返回", "validation")),
        ]
        return "环境与文件自检", "文件依赖、版本兼容与校验和", rows

    if key == "validation_migrate":
        m = bucket.get("migration") or {}
        d = m.get("diff") or {}
        q = d.get("queue") or {}
        st = d.get("statistics") or {}
        days_d = st.get("days") or {}
        off_d = d.get("offsets") or {}
        tag_d = d.get("tags") or {}
        rows = [
            row("同目录迁移预览", "仅限当前 profile，不覆盖原数据", op("生成预览", "validation_migrate"), op("清预览", "validation_clear_migrate")),
            row("队列范围", f"候选 {q.get('candidate', 0)} 首 · 可用 {q.get('available', 0)} 首" if m else "仅校验队列 ID 与加载状态"),
            row("本地统计", f"天 +{days_d.get('added', 0)}/~{days_d.get('changed', 0)}" if m else "仅统计天数与播放次数"),
            row("偏移与标签", f"偏移+{off_d.get('added', 0)}/~{off_d.get('changed', 0)} · 标签+{tag_d.get('added', 0)}/~{tag_d.get('changed', 0)}" if m else "自动剔除路径与凭据字段"),
            row("返回总览", "仅预览，不执行写入", goto("返回", "validation")),
        ]
        return "版本迁移预览", "队列 / 本地统计 / 偏移 / 标签", rows

    # Main 'validation' screen (and safe fallback for any unknown 'validation_*' key)
    b = bucket.get("backup") or {}
    d = bucket.get("diagnostic") or {}
    s = bucket.get("self_check") or {}
    m = bucket.get("migration") or {}
    b_sub = f"v{b.get('schema_version', SCHEMA_VERSION)} · {b.get('checksum', '')[:16]}…" if b else "版本化便携备份与恢复干跑"
    d_sub = f"已统计 {((d.get('counts') or {}).get('library', 0))} 首 · 无路径/PII" if d else "分位数统计，剔除路径与 PII"
    s_sub = {"pass": "自检通过", "warn": "自检有告警", "fail": "自检有异常"}.get(s.get("status"), "检查依赖、版本与校验和")
    m_sub = f"已预览 {len(m.get('sources') or [])} 个同目录文件" if m else "仅预览队列/统计/偏移/标签"
    rows = [
        row("便携备份与预演", b_sub, op("导出备份", "validation_export"), op("恢复预演", "validation_rehearse"), goto("详情", "validation_backup")),
        row("匿名分位诊断", d_sub, op("生成诊断", "validation_diag"), op("保存诊断", "validation_save_diag"), goto("详情", "validation_diag")),
        row("依赖与校验自检", s_sub, op("运行自检", "validation_selfcheck"), goto("详情", "validation_self")),
        row("同配置迁移预览", m_sub, op("迁移预览", "validation_migrate"), goto("详情", "validation_migrate")),
        row("回到备份页", "所有检查均不修改用户曲目与统计", goto("备份页", "backup")),
    ]
    return "校验与迁移", f"Schema v{SCHEMA_VERSION} · 只读安全模式", rows
