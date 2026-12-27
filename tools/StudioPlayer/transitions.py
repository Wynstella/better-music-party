"""Optional offline local audio transition extension for Studio."""

from array import array
import hashlib
import math
from pathlib import Path
import subprocess
import time

import sound

STEM = "transitions"
SUPPORTED_EXTS = {
    ".mp3", ".flac", ".m4a", ".wav", ".ogg", ".opus",
    ".aac", ".aiff", ".aif", ".ape", ".wv", ".dsf", ".dff",
}

MIN_TRACK_SECONDS = 3.0
MIN_FADE_SECONDS = 1.0
MAX_FADE_SECONDS = 12.0
DEFAULT_FADE_SECONDS = 5.0
FADE_CHOICES = (3, 5, 8)
CACHE_LIMIT_CHOICES = (128, 256, 512)
MAX_TEMPO_DELTA = 0.08
DEFAULT_CACHE_MB = 256
MAX_CACHE_FILES = 16
DEFAULT_ANALYZE_TIMEOUT = 20
DEFAULT_RENDER_TIMEOUT = 60
MIN_SAMPLE_RATE = 44100
MAX_SAMPLE_RATE = 192000


def _hidden_flags(e):
    default_flag = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    flags = getattr(e, "flags", default_flag)
    return flags if isinstance(flags, int) else default_flag


def _in_room(e):
    listener = getattr(e, "listener", None)
    if listener is None:
        return False
    return (
        getattr(listener, "saved", None) is not None
        or getattr(listener, "g", None) is not None
        or bool(getattr(listener, "key", ""))
    )


def cache_dir(e):
    return Path(e.home) / STEM


def _is_managed_cache_path(e, path_value):
    if not path_value:
        return False
    try:
        target = Path(path_value).resolve()
        root = cache_dir(e).resolve()
        return target == root or root in target.parents
    except OSError:
        return False


def _is_valid_local_song(e, song_id):
    if not isinstance(song_id, str) or not song_id.startswith("l"):
        return False
    songs = getattr(e, "songs", None)
    if not isinstance(songs, dict):
        return False
    song = songs.get(song_id)
    if not isinstance(song, dict):
        return False
    if song.get("radio") or "room" in song or song.get("offline") or song.get("transition"):
        return False
    raw_path = song.get("path")
    if not isinstance(raw_path, str) or not raw_path:
        return False
    if _is_managed_cache_path(e, raw_path):
        return False
    path = Path(raw_path)
    if path.suffix.lower() not in SUPPORTED_EXTS:
        return False
    try:
        if not path.is_file():
            return False
    except OSError:
        return False
    dur = song.get("dur")
    if isinstance(dur, bool) or not isinstance(dur, (int, float)) or not math.isfinite(dur) or dur <= 0:
        return False
    return True


def _local_candidates(e):
    seen = set()
    ordered = []
    songs = getattr(e, "songs", {}) or {}
    cur = e.current() if hasattr(e, "current") else ""
    sources = [cur] + list(getattr(e, "playq", []) or []) + list(getattr(e, "library", []) or []) + list(songs.keys())
    for sid in sources:
        if sid and sid not in seen and _is_valid_local_song(e, sid):
            seen.add(sid)
            ordered.append(sid)
    return ordered


def _cfg(studio, create=False):
    if create:
        cfg = studio.db.setdefault(STEM, {})
    else:
        raw = studio.db.get(STEM, {})
        cfg = dict(raw) if isinstance(raw, dict) else {}
    mode = cfg.get("mode", "equal_power")
    if mode not in ("equal_power", "tempo"):
        mode = "equal_power"
    fade = cfg.get("fade", DEFAULT_FADE_SECONDS)
    if isinstance(fade, bool) or not isinstance(fade, (int, float)) or not math.isfinite(fade):
        fade = DEFAULT_FADE_SECONDS
    fade = float(max(MIN_FADE_SECONDS, min(MAX_FADE_SECONDS, fade)))
    guard = cfg.get("guard", True)
    if not isinstance(guard, bool):
        guard = True
    cache_mb = cfg.get("cache_mb", DEFAULT_CACHE_MB)
    if isinstance(cache_mb, bool) or not isinstance(cache_mb, (int, float)) or not math.isfinite(cache_mb):
        cache_mb = DEFAULT_CACHE_MB
    cache_mb = int(max(16, min(1024, cache_mb)))
    bpms = cfg.get("bpms")
    if not isinstance(bpms, dict):
        bpms = {}
    if create:
        cfg["mode"] = mode
        cfg["fade"] = fade
        cfg["guard"] = guard
        cfg["cache_mb"] = cache_mb
        cfg["bpms"] = bpms
        return cfg
    return {
        "track_a": cfg.get("track_a", ""),
        "track_b": cfg.get("track_b", ""),
        "mode": mode,
        "fade": fade,
        "guard": guard,
        "cache_mb": cache_mb,
        "bpms": bpms,
        "last_mix": cfg.get("last_mix"),
    }


def _runtime(studio):
    state = getattr(studio, "_transitions_runtime", None)
    if not isinstance(state, dict):
        state = {"busy": False, "cmd": ""}
        studio._transitions_runtime = state
    return state


def _resolve_selection(studio):
    e = studio.e
    cfg = _cfg(studio, create=False)
    candidates = _local_candidates(e)
    id_a = cfg.get("track_a", "")
    id_b = cfg.get("track_b", "")
    if not _is_valid_local_song(e, id_a):
        id_a = candidates[0] if candidates else ""
    if not _is_valid_local_song(e, id_b) or id_b == id_a:
        id_b = next((cid for cid in candidates if cid != id_a), "")
    return id_a, id_b


def _bpm_key(song):
    return f"{song['id']}:{song.get('mtime', 0)}"


def _target_sample_rate(song_a, song_b, guard=True):
    rates = []
    for s in (song_a, song_b):
        r = s.get("rate")
        if not isinstance(r, bool) and isinstance(r, (int, float)) and 8000 <= r <= 384000:
            rates.append(int(r))
    rate = max(rates) if rates else MIN_SAMPLE_RATE
    if guard:
        rate = max(MIN_SAMPLE_RATE, min(MAX_SAMPLE_RATE, rate))
    return int(rate)


def validate_tracks(e, id_a, id_b):
    if _in_room(e):
        raise ValueError("同听房间模式下已禁用本地过渡混音")
    if not id_a or not id_b:
        raise ValueError("请先准备两首本机已知曲目")
    if id_a == id_b:
        raise ValueError("请选择两首不同的本机曲目")
    if not _is_valid_local_song(e, id_a) or not _is_valid_local_song(e, id_b):
        raise ValueError("仅支持曲库内存在的本机已知音频文件")
    song_a = e.songs[id_a]
    song_b = e.songs[id_b]
    if float(song_a["dur"]) < MIN_TRACK_SECONDS or float(song_b["dur"]) < MIN_TRACK_SECONDS:
        raise ValueError(f"曲目时长过短（需不少于 {MIN_TRACK_SECONDS:g} 秒）")
    return song_a, song_b


def analyze_segment_bpm(e, song, tail=False, timeout=DEFAULT_ANALYZE_TIMEOUT):
    """Decode up to 45s mono 8kHz PCM via hidden ffmpeg and analyze via sound.py."""
    dur = float(song["dur"])
    win = min(45.0, dur)
    base_start = float(song.get("start", 0) or 0.0)
    ss = max(base_start, base_start + dur - win) if tail else base_start
    ffmpeg = str(Path(e.root) / "ffmpeg.exe")
    proc = subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-loglevel",
            "error",
            "-ss",
            f"{ss:.3f}",
            "-i",
            str(song["path"]),
            "-vn",
            "-t",
            f"{win:.3f}",
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "f32le",
            "-",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        creationflags=_hidden_flags(e),
        check=True,
    )
    raw = proc.stdout or b""
    usable = len(raw) - (len(raw) % 4)
    samples = array("f", raw[:usable])
    return sound.analyze(samples, 8000)


def build_filter_plan(dur_a, dur_b, mode="equal_power", fade=DEFAULT_FADE_SECONDS, bpm_a=0, bpm_b=0, guard=True, rate=44100):
    """Build deterministic ffmpeg filter_complex and quality-guarded transition plan."""
    if dur_a < MIN_TRACK_SECONDS or dur_b < MIN_TRACK_SECONDS:
        raise ValueError(f"曲目时长过短（需不少于 {MIN_TRACK_SECONDS:g} 秒）")
    if mode not in ("equal_power", "tempo"):
        raise ValueError("不支持的过渡模式")

    req_fade = float(max(MIN_FADE_SECONDS, min(MAX_FADE_SECONDS, fade)))
    eff_fade = min(req_fade, min(dur_a, dur_b) * 0.4) if guard else min(req_fade, min(dur_a, dur_b) * 0.49)
    if eff_fade < 0.5:
        raise ValueError("可用淡入淡出时长过短")

    tempo_applied = False
    ratio_a = 1.0
    ratio_b = 1.0
    guard_note = ""

    if mode == "tempo":
        ba = int(bpm_a or 0)
        bb = int(bpm_b or 0)
        if ba <= 0 or bb <= 0:
            guard_note = "未检测到稳定节拍，已切换为等功率过渡"
        else:
            delta = abs(ba - bb) / max(ba, bb)
            if guard and delta > MAX_TEMPO_DELTA:
                guard_note = "BPM 差异超过 8%，音质护航已切换为等功率过渡"
            elif ba != bb:
                mid_bpm = (ba + bb) / 2.0
                cand_a = max(0.85, min(1.18, mid_bpm / ba))
                cand_b = max(0.85, min(1.18, mid_bpm / bb))
                if dur_a > eff_fade * cand_a + 0.4 and dur_b > eff_fade * cand_b + 0.4:
                    ratio_a = cand_a
                    ratio_b = cand_b
                    tempo_applied = True
                else:
                    guard_note = "曲目余量不足以变速，已切换为等功率过渡"

    parts = [
        f"[0:a]aformat=sample_rates={int(rate)}:channel_layouts=stereo,asetpts=PTS-STARTPTS[a0]",
        f"[1:a]aformat=sample_rates={int(rate)}:channel_layouts=stereo,asetpts=PTS-STARTPTS[a1]",
    ]

    if not tempo_applied:
        parts.append(f"[a0][a1]acrossfade=d={eff_fade:.3f}:c1=qsin:c2=qsin[mixed]")
        expected_dur = dur_a + dur_b - eff_fade
    else:
        max_r = max(ratio_a, ratio_b)
        pad = min(2.0, max(0.0, (min(dur_a, dur_b) - eff_fade * max_r - 0.5) * 0.25))
        if pad < 0.2:
            pad = 0.0
        a_src_len = (eff_fade + pad) * ratio_a
        b_src_len = (eff_fade + pad) * ratio_b
        a_cut = max(0.1, dur_a - a_src_len)
        parts.extend([
            "[a0]asplit=2[a_head_src][a_tail_src]",
            f"[a_head_src]atrim=start=0:end={a_cut:.4f},asetpts=PTS-STARTPTS[a_main]",
            f"[a_tail_src]atrim=start={a_cut:.4f}:end={dur_a:.4f},asetpts=PTS-STARTPTS,atempo={ratio_a:.5f}[a_tail]",
            "[a1]asplit=2[b_head_src][b_tail_src]",
            f"[b_head_src]atrim=start=0:end={b_src_len:.4f},asetpts=PTS-STARTPTS,atempo={ratio_b:.5f}[b_head]",
            f"[b_tail_src]atrim=start={b_src_len:.4f}:end={dur_b:.4f},asetpts=PTS-STARTPTS[b_main]",
            f"[a_tail][b_head]acrossfade=d={eff_fade:.3f}:c1=qsin:c2=qsin[xf]",
            "[a_main][xf][b_main]concat=n=3:v=0:a=1[mixed]",
        ])
        expected_dur = a_cut + eff_fade + 2.0 * pad + max(0.0, dur_b - b_src_len)

    if guard:
        parts.append("[mixed]alimiter=limit=0.98:attack=5:release=50:level=0[out]")
        out_label = "out"
    else:
        out_label = "mixed"

    return {
        "filter_complex": ";".join(parts),
        "out_label": out_label,
        "effective_fade": round(eff_fade, 3),
        "tempo_applied": tempo_applied,
        "ratio_a": round(ratio_a, 5),
        "ratio_b": round(ratio_b, 5),
        "rate": int(rate),
        "guard_note": guard_note,
        "expected_dur": round(expected_dur, 3),
    }


def cache_stats(folder):
    folder = Path(folder)
    if not folder.is_dir():
        return 0, 0, []
    files = []
    total = 0
    for item in folder.iterdir():
        if not item.is_file() or item.suffix.lower() != ".flac":
            continue
        if ".tmp." in item.name:
            continue
        try:
            st = item.stat()
        except OSError:
            continue
        files.append((st.st_mtime_ns, st.st_size, item))
        total += st.st_size
    files.sort(key=lambda x: x[0])
    return len(files), total, files


def prune_cache(folder, max_bytes=DEFAULT_CACHE_MB * 1024 * 1024, max_files=MAX_CACHE_FILES, keep=None):
    folder = Path(folder)
    if not folder.is_dir():
        return 0
    removed = 0
    keep_resolved = Path(keep).resolve() if keep else None

    for item in list(folder.iterdir()):
        if item.is_file() and ".tmp." in item.name:
            try:
                item.unlink(missing_ok=True)
                removed += 1
            except OSError:
                pass

    count, total, files = cache_stats(folder)
    for _, size, path in files:
        if total <= max_bytes and count <= max_files:
            break
        try:
            if keep_resolved and path.resolve() == keep_resolved and total <= max_bytes * 1.1:
                continue
            path.unlink(missing_ok=True)
            total -= size
            count -= 1
            removed += 1
        except OSError:
            pass
    return removed


def clear_cache(folder):
    folder = Path(folder)
    if not folder.is_dir():
        return 0
    removed = 0
    for item in list(folder.iterdir()):
        if item.is_file() and item.suffix.lower() == ".flac":
            try:
                item.unlink(missing_ok=True)
                removed += 1
            except OSError:
                pass
    return removed


def _input_args(song):
    args = []
    start = float(song.get("start", 0) or 0.0)
    if start > 0 or song.get("cue"):
        args.extend(["-ss", f"{start:.3f}", "-t", f"{float(song['dur']):.3f}"])
    args.extend(["-i", str(song["path"])])
    return args


def _measure_bpms_worker(e, song_a, song_b, cached_bpms, timeout=DEFAULT_ANALYZE_TIMEOUT):
    if _in_room(e):
        return {"ok": False, "error": "同听房间模式下已禁用"}
    bpms = dict(cached_bpms or {})
    updates = {}
    warnings = []
    for song, tail in ((song_a, True), (song_b, False)):
        key = _bpm_key(song)
        if key in bpms and isinstance(bpms[key], int) and bpms[key] >= 0:
            continue
        try:
            res = analyze_segment_bpm(e, song, tail=tail, timeout=timeout)
            updates[key] = int(res.get("bpm", 0) or 0)
            if float(res.get("rms", 0.0)) < 1e-4:
                warnings.append(f"{song.get('name', song['id'])} 采样片段接近静音")
            elif float(res.get("peak", 0.0)) >= 0.999:
                warnings.append(f"{song.get('name', song['id'])} 采样接近削波")
        except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError, ValueError) as exc:
            return {"ok": False, "error": f"节拍分析失败: {exc.__class__.__name__}"}
    return {"ok": True, "bpms": updates, "warnings": warnings}


def render_transition(
    e,
    song_a,
    song_b,
    *,
    mode="equal_power",
    fade=DEFAULT_FADE_SECONDS,
    guard=True,
    bpm_cache=None,
    cache_mb=DEFAULT_CACHE_MB,
    timeout=DEFAULT_RENDER_TIMEOUT,
):
    """Render two local known songs to a temporary lossless FLAC inside e.home/transitions."""
    try:
        validate_tracks(e, song_a["id"], song_b["id"])
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    bpms = dict(bpm_cache or {})
    bpm_updates = {}
    bpm_a = bpms.get(_bpm_key(song_a), 0)
    bpm_b = bpms.get(_bpm_key(song_b), 0)
    warnings = []

    if mode == "tempo" and (_bpm_key(song_a) not in bpms or _bpm_key(song_b) not in bpms):
        analyzed = _measure_bpms_worker(e, song_a, song_b, bpms)
        if analyzed.get("ok"):
            bpm_updates.update(analyzed.get("bpms", {}))
            bpms.update(bpm_updates)
            bpm_a = bpms.get(_bpm_key(song_a), 0)
            bpm_b = bpms.get(_bpm_key(song_b), 0)
            warnings.extend(analyzed.get("warnings", []))
        else:
            warnings.append("节拍分析未完成，回退等功率过渡")

    rate = _target_sample_rate(song_a, song_b, guard=guard)
    try:
        plan = build_filter_plan(
            float(song_a["dur"]),
            float(song_b["dur"]),
            mode=mode,
            fade=fade,
            bpm_a=bpm_a,
            bpm_b=bpm_b,
            guard=guard,
            rate=rate,
        )
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}

    folder = cache_dir(e)
    folder.mkdir(parents=True, exist_ok=True)
    max_bytes = int(cache_mb) * 1024 * 1024
    prune_cache(folder, max_bytes=max_bytes, max_files=MAX_CACHE_FILES)

    spec = "|".join([
        song_a["id"], str(song_a.get("mtime", 0)),
        song_b["id"], str(song_b.get("mtime", 0)),
        "tempo" if plan["tempo_applied"] else "equal_power",
        str(plan["effective_fade"]),
        str(plan["ratio_a"]),
        str(plan["ratio_b"]),
        str(plan["rate"]),
        "1" if guard else "0",
    ])
    digest = hashlib.sha256(spec.encode("utf-8")).hexdigest()[:24]
    dest = folder / f"mix_{digest}.flac"

    if dest.is_file() and dest.stat().st_size > 0:
        try:
            dest.touch()
        except OSError:
            pass
        note = plan["guard_note"] or "已命中缓存的临时无损混音，点击“播放混音”开始"
        return {
            "ok": True,
            "cached": True,
            "key": digest,
            "path": str(dest),
            "a": song_a["id"],
            "b": song_b["id"],
            "mode": "tempo" if plan["tempo_applied"] else "equal_power",
            "effective_fade": plan["effective_fade"],
            "tempo_applied": plan["tempo_applied"],
            "bpm_a": int(bpm_a or 0),
            "bpm_b": int(bpm_b or 0),
            "bpms": bpm_updates,
            "rate": plan["rate"],
            "size": dest.stat().st_size,
            "dur": plan["expected_dur"],
            "note": note,
        }

    tmp = folder / f"mix_{digest}.{time.time_ns()}.tmp.flac"
    ffmpeg = str(Path(e.root) / "ffmpeg.exe")
    cmd = [
        ffmpeg,
        "-nostdin",
        "-y",
        "-loglevel",
        "error",
        *_input_args(song_a),
        *_input_args(song_b),
        "-vn",
        "-filter_complex",
        plan["filter_complex"],
        "-map",
        f"[{plan['out_label']}]",
        "-c:a",
        "flac",
        "-compression_level",
        "5",
        str(tmp),
    ]
    try:
        subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=timeout,
            creationflags=_hidden_flags(e),
            check=True,
        )
        if not tmp.is_file() or tmp.stat().st_size <= 0:
            raise ValueError("空输出文件")
        tmp.replace(dest)
    except subprocess.TimeoutExpired:
        tmp.unlink(missing_ok=True)
        return {"ok": False, "error": "FFmpeg 渲染超时，已终止并清理临时文件"}
    except (subprocess.SubprocessError, OSError, ValueError) as exc:
        tmp.unlink(missing_ok=True)
        return {"ok": False, "error": f"FFmpeg 渲染失败: {exc.__class__.__name__}"}

    prune_cache(folder, max_bytes=max_bytes, max_files=MAX_CACHE_FILES, keep=dest)
    note = plan["guard_note"] or (warnings[0] if warnings else "临时无损 FLAC 已生成，点击“播放混音”开始")
    return {
        "ok": True,
        "cached": False,
        "key": digest,
        "path": str(dest),
        "a": song_a["id"],
        "b": song_b["id"],
        "mode": "tempo" if plan["tempo_applied"] else "equal_power",
        "effective_fade": plan["effective_fade"],
        "tempo_applied": plan["tempo_applied"],
        "bpm_a": int(bpm_a or 0),
        "bpm_b": int(bpm_b or 0),
        "bpms": bpm_updates,
        "rate": plan["rate"],
        "size": dest.stat().st_size,
        "dur": plan["expected_dur"],
        "note": note,
    }


def screen(studio, key):
    from studio import row, btn, op, clip, goto

    e = studio.e
    cfg = _cfg(studio, create=False)
    rt = _runtime(studio)
    id_a, id_b = _resolve_selection(studio)
    song_a = e.songs.get(id_a, {})
    song_b = e.songs.get(id_b, {})
    name_a = song_a.get("name", "未选")[:14]
    name_b = song_b.get("name", "未选")[:14]
    bpms = cfg["bpms"]
    bpm_a = bpms.get(_bpm_key(song_a), 0) if song_a else 0
    bpm_b = bpms.get(_bpm_key(song_b), 0) if song_b else 0
    mode = cfg["mode"]
    fade = int(round(cfg["fade"]))
    guard = cfg["guard"]
    in_room = _in_room(e)
    count, total_bytes, _ = cache_stats(cache_dir(e))
    mb = total_bytes / (1024 * 1024)
    limit_mb = cfg["cache_mb"]
    last_mix = cfg.get("last_mix")
    mix_ready = bool(
        isinstance(last_mix, dict)
        and last_mix.get("a") == id_a
        and last_mix.get("b") == id_b
        and _is_managed_cache_path(e, last_mix.get("path"))
        and Path(last_mix["path"]).is_file()
    )

    if key == "transitions_opts":
        rows = [
            row("切换曲目", f"{name_a} → {name_b}", op("首曲下一", "transitions_cycle", "a"), op("次曲下一", "transitions_cycle", "b"), op("交换曲目", "transitions_swap")),
            row("过渡方式", "节拍对齐" if mode == "tempo" else "等功率淡入淡出", op("等功率", "transitions_mode", "equal_power"), op("节拍对齐", "transitions_mode", "tempo")),
            row("淡入淡出", f"{fade} 秒（自动受限于曲目长度）", *[op(f"{sec}秒", "transitions_fade", sec) for sec in FADE_CHOICES]),
            row("音质护航", "限制过大变速并启用防削波限幅" if guard else "仅基础检查，不限制变速幅度", op("开启护航", "transitions_guard", True), op("关闭护航", "transitions_guard", False)),
            row("返回主屏", "设置仅保存于工作区，不改动原件", goto("返回主屏", "transitions")),
        ]
        return "过渡参数设置", "离线本地混音 · 不影响默认播放链路", rows

    if key == "transitions_cache":
        last_desc = (
            f"{last_mix.get('effective_fade', fade)}s · {last_mix.get('rate', 44100)} Hz"
            if mix_ready else "当前曲目组合尚未生成缓存"
        )
        rows = [
            row("临时缓存", f"{count} 个文件 · {mb:.1f} / {limit_mb} MB", op("修剪缓存", "transitions_prune"), op("清空缓存", "transitions_clear")),
            row("容量上限", f"超出时按最旧文件自动清理（{limit_mb} MB）", *[op(f"{m}M", "transitions_limit", m) for m in CACHE_LIMIT_CHOICES]),
            row("当前混音", last_desc, op("播放混音", "transitions_play"), op("重新生成", "transitions_render")),
            row("返回主屏", "缓存仅限 profile / transitions", goto("返回主屏", "transitions")),
        ]
        return "过渡缓存管理", "受控临时 FLAC 缓存 · 不覆盖用户文件", rows

    subtitle = "同听房间中已禁用 · 请先退出同听" if in_room else "离线临时无损 FLAC · 旁路常规播放 · 不改设备与原件"
    status_text = (
        "同听房间不可用" if in_room
        else "正在后台渲染临时 FLAC…" if rt["busy"]
        else "已生成临时混音 · 点击播放" if mix_ready
        else "尚未生成 · 需手动点击生成与播放"
    )
    rows = [
        row("首曲 → 次曲", f"{name_a} → {name_b}", op("设为首曲", "transitions_pick", "a"), op("设为次曲", "transitions_pick", "b"), op("交换曲目", "transitions_swap")),
        row("方式与时长", f"{'节拍对齐' if mode == 'tempo' else '等功率'} · {fade} 秒", op("等功率" if mode == "tempo" else "节拍对齐", "transitions_mode"), op(f"时长{fade}秒", "transitions_fade"), goto("参数设置", "transitions_opts")),
        row("节拍与护航", f"A {bpm_a or '--'} / B {bpm_b or '--'} BPM · 护航{'开' if guard else '关'}", op("检测节拍", "transitions_bpm"), op("关护航" if guard else "开护航", "transitions_guard"), goto("缓存管理", "transitions_cache")),
        row("生成与播放", status_text, op("生成混音", "transitions_render"), op("播放混音", "transitions_play"), op("清空缓存", "transitions_clear")),
        row("安全边界", f"缓存 {count} 项 · {mb:.1f} MB · 不影响房间与设备", goto("返回音频", "sound")),
    ]
    return "本地过渡混音", subtitle, rows


def handle(studio, cmd, value=None):
    e = studio.e
    if _in_room(e):
        e.note("退出同听后可使用本地过渡混音")
        return

    cfg = _cfg(studio, create=True)
    rt = _runtime(studio)

    if cmd == "transitions_guard":
        cfg["guard"] = bool(value) if isinstance(value, bool) else not cfg["guard"]
        return

    if cmd == "transitions_mode":
        if value in ("equal_power", "tempo"):
            cfg["mode"] = value
        else:
            cfg["mode"] = "tempo" if cfg["mode"] == "equal_power" else "equal_power"
        return

    if cmd == "transitions_fade":
        if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value):
            cfg["fade"] = float(max(MIN_FADE_SECONDS, min(MAX_FADE_SECONDS, value)))
        else:
            cur = int(round(cfg["fade"]))
            idx = (FADE_CHOICES.index(cur) + 1) % len(FADE_CHOICES) if cur in FADE_CHOICES else 0
            cfg["fade"] = float(FADE_CHOICES[idx])
        return

    if cmd == "transitions_limit":
        if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value):
            cfg["cache_mb"] = int(max(16, min(1024, value)))
            last = cfg.get("last_mix")
            keep = last.get("path") if isinstance(last, dict) else None
            prune_cache(cache_dir(e), max_bytes=cfg["cache_mb"] * 1024 * 1024, max_files=MAX_CACHE_FILES, keep=keep)
        return

    if cmd == "transitions_prune":
        last = cfg.get("last_mix")
        keep = last.get("path") if isinstance(last, dict) else None
        removed = prune_cache(cache_dir(e), max_bytes=cfg["cache_mb"] * 1024 * 1024, max_files=MAX_CACHE_FILES, keep=keep)
        e.note(f"已清理 {removed} 个旧缓存文件" if removed else "缓存大小在上限内")
        return

    if cmd == "transitions_clear":
        removed = clear_cache(cache_dir(e))
        cfg["last_mix"] = None
        e.note(f"已清空 {removed} 个过渡缓存文件")
        return

    if cmd == "transitions_swap":
        id_a, id_b = _resolve_selection(studio)
        if not id_a or not id_b:
            e.note("当前本机曲目不足两首")
            return
        cfg["track_a"], cfg["track_b"] = id_b, id_a
        return

    if cmd in ("transitions_pick", "transitions_cycle"):
        candidates = _local_candidates(e)
        if not candidates:
            e.note("当前没有可用的本机已知曲目")
            return
        id_a, id_b = _resolve_selection(studio)
        slot = value
        chosen = None
        if isinstance(value, (tuple, list)) and len(value) == 2:
            slot, chosen = value[0], value[1]
        elif isinstance(value, dict):
            slot, chosen = value.get("slot"), value.get("id")
        if slot not in ("a", "b"):
            slot = "a"

        other = id_b if slot == "a" else id_a
        if chosen is not None:
            if not _is_valid_local_song(e, chosen):
                e.note("仅支持选择本机已知曲目")
                return
            if chosen == other:
                e.note("首曲与次曲不能为同一首")
                return
            target_id = chosen
        elif cmd == "transitions_pick" and _is_valid_local_song(e, e.current() if hasattr(e, "current") else "") and e.current() != other:
            target_id = e.current()
        else:
            pool = [c for c in candidates if c != other]
            if not pool:
                e.note("需要至少两首不同的本机曲目")
                return
            current_slot = id_a if slot == "a" else id_b
            idx = (pool.index(current_slot) + 1) % len(pool) if current_slot in pool else 0
            target_id = pool[idx]

        if slot == "a":
            cfg["track_a"] = target_id
            if not cfg.get("track_b") and other:
                cfg["track_b"] = other
        else:
            cfg["track_b"] = target_id
            if not cfg.get("track_a") and other:
                cfg["track_a"] = other
        return

    if cmd == "transitions_bpm":
        if rt["busy"]:
            e.note("正在处理过渡任务，请稍候")
            return
        id_a, id_b = _resolve_selection(studio)
        try:
            song_a, song_b = validate_tracks(e, id_a, id_b)
        except ValueError as exc:
            e.note(str(exc))
            return
        cfg["track_a"], cfg["track_b"] = id_a, id_b
        rt["busy"] = True
        rt["cmd"] = cmd
        e.job(
            ("extension", STEM, cmd, getattr(e, "login_id", 0)),
            _measure_bpms_worker,
            e,
            dict(song_a),
            dict(song_b),
            dict(cfg["bpms"]),
        )
        e.note("正在离线检测两首曲目的 BPM…")
        return

    if cmd == "transitions_render":
        if rt["busy"]:
            e.note("正在处理过渡任务，请稍候")
            return
        id_a, id_b = _resolve_selection(studio)
        try:
            song_a, song_b = validate_tracks(e, id_a, id_b)
        except ValueError as exc:
            e.note(str(exc))
            return
        cfg["track_a"], cfg["track_b"] = id_a, id_b
        rt["busy"] = True
        rt["cmd"] = cmd
        e.job(
            ("extension", STEM, cmd, getattr(e, "login_id", 0)),
            render_transition,
            e,
            dict(song_a),
            dict(song_b),
            mode=cfg["mode"],
            fade=cfg["fade"],
            guard=cfg["guard"],
            bpm_cache=dict(cfg["bpms"]),
            cache_mb=cfg["cache_mb"],
        )
        e.note("正在后台生成临时无损过渡 FLAC…")
        return

    if cmd == "transitions_play":
        id_a, id_b = _resolve_selection(studio)
        last = cfg.get("last_mix")
        if (
            not isinstance(last, dict)
            or last.get("a") != id_a
            or last.get("b") != id_b
            or not _is_managed_cache_path(e, last.get("path"))
            or not Path(last["path"]).is_file()
        ):
            e.note("请先为当前两首曲目生成过渡混音")
            return
        items = e.imported([str(last["path"])])
        if not items:
            e.note("无法加载生成的临时混音文件")
            return
        entry = items[0]
        entry["transition"] = True
        e.songs.update((x["id"], x) for x in items)
        if hasattr(e, "emit"):
            e.emit(items=items)
        e.route("cmd", ["list", [entry["id"]], 0])
        e.note("已开始播放本地过渡混音")
        return


def complete(studio, cmd, result):
    e = studio.e
    cfg = _cfg(studio, create=True)
    rt = _runtime(studio)
    rt["busy"] = False
    rt["cmd"] = ""

    if not isinstance(result, dict):
        e.note("过渡任务返回结果无效")
        return

    if cmd == "transitions_bpm":
        if not result.get("ok"):
            e.note(result.get("error", "节拍分析失败"))
            return
        cfg["bpms"].update(result.get("bpms", {}))
        studio.save()
        id_a, id_b = _resolve_selection(studio)
        sa = e.songs.get(id_a, {})
        sb = e.songs.get(id_b, {})
        ba = cfg["bpms"].get(_bpm_key(sa), 0) if sa else 0
        bb = cfg["bpms"].get(_bpm_key(sb), 0) if sb else 0
        warnings = result.get("warnings") or []
        suffix = f"（{warnings[0]}）" if warnings else ""
        e.note(f"BPM 检测完成：A {ba or '--'} / B {bb or '--'}{suffix}")
        return

    if cmd == "transitions_render":
        if _in_room(e):
            e.note("当前处于同听房间，已取消应用过渡混音")
            return
        if not result.get("ok"):
            e.note(result.get("error", "生成过渡混音失败"))
            return
        if result.get("bpms"):
            cfg["bpms"].update(result["bpms"])
        cfg["last_mix"] = {
            "key": result.get("key", ""),
            "path": result.get("path", ""),
            "a": result.get("a", ""),
            "b": result.get("b", ""),
            "mode": result.get("mode", "equal_power"),
            "effective_fade": result.get("effective_fade", cfg["fade"]),
            "tempo_applied": bool(result.get("tempo_applied")),
            "bpm_a": int(result.get("bpm_a", 0) or 0),
            "bpm_b": int(result.get("bpm_b", 0) or 0),
            "rate": int(result.get("rate", MIN_SAMPLE_RATE) or MIN_SAMPLE_RATE),
            "dur": float(result.get("dur", 0.0) or 0.0),
        }
        studio.save()
        e.note(result.get("note", "临时无损 FLAC 已生成，点击“播放混音”开始"))
