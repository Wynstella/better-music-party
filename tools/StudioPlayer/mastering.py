"""Audio DSP mastering extension: per-device settings, OPRA JSON, headroom, A/B matching,
stage reordering, offline FFmpeg true-peak/loudness analysis, latency, and M/S monitoring.
"""

from collections.abc import Mapping
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess

import sound

BANDS = sound.BANDS
DEFAULT_STAGES = ("headroom", "eq", "balance", "crossfeed", "stem", "limiter", "resample")
VALID_STAGES = frozenset(DEFAULT_STAGES)
STEM_MODES = ("stereo", "mid", "side", "vocal", "bass")
MAX_HEADROOM_DB = 24.0
MAX_OPRA_BYTES = 262144

_STAGE_LABELS = {
    "headroom": "余量",
    "eq": "均衡",
    "balance": "平衡",
    "crossfeed": "交馈",
    "stem": "M/S监听",
    "limiter": "限幅",
    "resample": "重采样",
}

_STEM_LABELS = {
    "stereo": "立体声",
    "mid": "中置M",
    "side": "侧翼S",
    "vocal": "人声段",
    "bass": "低频段",
}

_OPRA_FILTER_MAP = {
    "peaking": "PK",
    "peak": "PK",
    "pk": "PK",
    "bell": "PK",
    "low_shelf": "LSC",
    "lowshelf": "LSC",
    "lsc": "LSC",
    "ls": "LSC",
    "high_shelf": "HSC",
    "highshelf": "HSC",
    "hsc": "HSC",
    "hs": "HSC",
}

# Perceptual weights across the 10 ISO octave bands (emphasis on 125 Hz – 4 kHz).
_BAND_WEIGHTS = (0.5, 0.7, 1.0, 1.2, 1.3, 1.3, 1.2, 1.0, 0.7, 0.5)


def _num(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"invalid {name}")
    return float(value)


def _flag(value, name):
    if not isinstance(value, bool):
        raise ValueError(f"invalid {name}")
    return value


def _fmt_num(val):
    text = f"{val:.6f}".rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _normalize_stages(raw):
    if raw is None:
        return list(DEFAULT_STAGES)
    if isinstance(raw, (str, bytes, bytearray, Mapping)) or not isinstance(raw, (list, tuple)):
        raise ValueError("stages must be a sequence of stage names")
    seen = set()
    ordered = []
    for item in raw:
        if not isinstance(item, str) or item not in VALID_STAGES:
            raise ValueError(f"invalid stage name: {item!r}")
        if item in seen:
            raise ValueError(f"duplicate stage: {item!r}")
        seen.add(item)
        ordered.append(item)
    if "headroom" not in seen:
        ordered.insert(0, "headroom")
        seen.add("headroom")
    for stage in DEFAULT_STAGES:
        if stage != "resample" and stage not in seen:
            ordered.append(stage)
            seen.add(stage)
    if "resample" not in seen:
        ordered.append("resample")
    return ordered


def _normalize_mastering(fx):
    if not isinstance(fx, Mapping):
        raise ValueError("fx must be a mapping")
    headroom = _num(fx.get("headroom", 0.0), "headroom")
    if not (0.0 <= headroom <= MAX_HEADROOM_DB):
        raise ValueError("headroom must be in [0, 24]")

    ab_mode = fx.get("ab_mode", "A")
    if not isinstance(ab_mode, str) or ab_mode not in ("A", "B"):
        raise ValueError("ab_mode must be 'A' or 'B'")

    level_match = _flag(fx.get("level_match", False), "level_match")
    stages = _normalize_stages(fx.get("stages"))

    stem = fx.get("stem", "stereo")
    if not isinstance(stem, str) or stem not in STEM_MODES:
        raise ValueError(f"invalid stem mode: {stem!r}")

    return {
        "headroom": headroom,
        "ab_mode": ab_mode,
        "level_match": level_match,
        "stages": stages,
        "stem": stem,
    }


def _base_cfg(fx):
    return {
        "enabled": fx.get("enabled", False),
        "bands": fx.get("bands", [0.0] * len(BANDS)),
        "balance": fx.get("balance", 0.0),
        "crossfeed": fx.get("crossfeed", False),
        "limiter": fx.get("limiter", False),
        "resample": fx.get("resample", 0),
    }


def _device_id(studio):
    e = getattr(studio, "e", None)
    dev = getattr(e, "device", None)
    return dev if isinstance(dev, str) and dev else "auto"


def device_settings(studio):
    """Return per-device DSP/mastering settings dict stored under studio.db['devices']."""
    db = getattr(studio, "db", None)
    if not isinstance(db, dict):
        raise ValueError("studio.db must be a dict")
    dev = _device_id(studio)
    fx = db.setdefault("devices", {}).setdefault(dev, {})
    if not isinstance(fx, dict):
        fx = {}
        db["devices"][dev] = fx
    fx.setdefault("enabled", False)
    fx.setdefault("bands", [0.0] * len(BANDS))
    fx.setdefault("balance", 0.0)
    fx.setdefault("crossfeed", False)
    fx.setdefault("limiter", False)
    fx.setdefault("resample", 0)
    fx.setdefault("headroom", 0.0)
    fx.setdefault("ab_mode", "A")
    fx.setdefault("level_match", False)
    fx.setdefault("stages", list(DEFAULT_STAGES))
    fx.setdefault("stem", "stereo")
    return fx


def estimate_level_match_db(fx):
    """Estimate non-positive dB gain to match bypass (B) level to processed (A) output."""
    if not isinstance(fx, Mapping):
        raise ValueError("fx must be a mapping")
    m = _normalize_mastering(fx)
    bands = fx.get("bands", [0.0] * len(BANDS))
    if isinstance(bands, (str, bytes, bytearray, Mapping)) or len(bands) != len(BANDS):
        raise ValueError("bands must have 10 elements")
    vals = [_num(g, "band gain") for g in bands]
    weighted_mean = sum(g * w for g, w in zip(vals, _BAND_WEIGHTS)) / sum(_BAND_WEIGHTS)
    max_boost = max(0.0, max(vals))
    net_db = weighted_mean - max_boost - m["headroom"]
    return round(max(-24.0, min(0.0, net_db)), 2)


def _stem_filter(stem):
    if stem == "stereo":
        return None
    if stem == "mid":
        return "lavfi=[pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1]"
    if stem == "side":
        return "lavfi=[pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c1-0.5*c0]"
    if stem == "vocal":
        return "lavfi=[pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,highpass=f=200,lowpass=f=4000]"
    if stem == "bass":
        return "lavfi=[pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,lowpass=f=180]"
    raise ValueError(f"invalid stem mode: {stem!r}")


def _map_sound_filters(base_filters):
    mapped = {}
    for entry in base_filters:
        if entry.startswith("lavfi=[equalizer="):
            mapped["eq"] = entry
        elif entry.startswith("lavfi=[stereotools="):
            mapped["balance"] = entry
        elif entry.startswith("lavfi=[crossfeed="):
            mapped["crossfeed"] = entry
        elif entry.startswith("lavfi=[alimiter="):
            mapped["limiter"] = entry
        elif entry.startswith("lavfi=[aresample="):
            mapped["resample"] = entry
    return mapped


def filters(fx, rate):
    """Drop-in replacement for sound.filters supporting headroom, A/B matching,
    stage reordering, and mid-side stem monitoring. Returns [] when disabled.
    """
    m = _normalize_mastering(fx)
    base = _base_cfg(fx)
    base_filters = sound.filters(base, rate)

    if not base["enabled"]:
        return []

    if m["ab_mode"] == "B":
        if m["level_match"]:
            match_db = estimate_level_match_db(fx)
            if match_db <= -0.05:
                return [f"lavfi=[volume={match_db:.2f}dB]"]
        return []

    stage_map = _map_sound_filters(base_filters)
    bands = [_num(g, "band gain") for g in base["bands"]]
    if m["headroom"] >= 0.01:
        total_atten = max(0.0, max(bands)) + m["headroom"]
        stage_map["headroom"] = f"lavfi=[volume=-{total_atten:.2f}dB]"

    stem_expr = _stem_filter(m["stem"])
    if stem_expr:
        stage_map["stem"] = stem_expr

    return [stage_map[s] for s in m["stages"] if s in stage_map]


def latency_breakdown(fx, rate=44100):
    """Compute per-stage and total DSP latency in milliseconds."""
    fs = _num(rate, "rate")
    if fs <= 0.0:
        raise ValueError("rate must be positive")
    m = _normalize_mastering(fx)
    base = _base_cfg(fx)
    base_filters = sound.filters(base, fs)

    per_stage = {}
    if not base["enabled"] or m["ab_mode"] == "B":
        return {"total_ms": 0.0, "stages": per_stage}

    stage_map = _map_sound_filters(base_filters)
    if "eq" in stage_map:
        per_stage["eq"] = 0.2
    if "crossfeed" in stage_map:
        per_stage["crossfeed"] = 0.3
    if "limiter" in stage_map:
        per_stage["limiter"] = 5.0
    if "resample" in stage_map:
        per_stage["resample"] = 1.5
    if m["stem"] in ("vocal", "bass"):
        per_stage["stem"] = 0.2
    elif m["stem"] in ("mid", "side"):
        per_stage["stem"] = 0.0

    total = round(sum(per_stage.values()), 2)
    return {"total_ms": total, "stages": per_stage}


def estimate_latency_ms(fx, rate=44100):
    """Return total estimated DSP latency in milliseconds."""
    return latency_breakdown(fx, rate)["total_ms"]


def _extract_opra_container(obj):
    if isinstance(obj, list):
        if not obj:
            raise ValueError("OPRA JSON list is empty")
        if all(isinstance(x, Mapping) for x in obj) and any(
            k in obj[0] for k in ("frequency", "freq", "fc")
        ):
            return {"filters": obj}
        first = obj[0]
        if not isinstance(first, Mapping):
            raise ValueError("invalid OPRA preset list entry")
        obj = first
    if not isinstance(obj, Mapping):
        raise ValueError("OPRA JSON root must be an object or list")

    container = obj
    for key in ("parameters", "equalization", "data"):
        sub = obj.get(key)
        if isinstance(sub, Mapping) and any(k in sub for k in ("filters", "bands", "peq")):
            container = sub
            break
    return obj, container


def parse_opra(raw):
    """Parse an OPRA JSON preset into safe 10-band gains via sound.parse_preset."""
    if isinstance(raw, str):
        text = raw.lstrip("\ufeff").strip()
        if not text or len(text) > MAX_OPRA_BYTES:
            raise ValueError("OPRA JSON must be a non-empty string within size limit")
        try:
            obj = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid OPRA JSON: {exc}") from exc
    elif isinstance(raw, (Mapping, list)):
        obj = raw
    else:
        raise ValueError("OPRA input must be JSON string or mapping")

    extracted = _extract_opra_container(obj)
    if isinstance(extracted, tuple):
        meta, container = extracted
    else:
        meta, container = extracted, extracted

    name = str(
        meta.get("name")
        or meta.get("product")
        or meta.get("title")
        or meta.get("model")
        or "OPRA"
    ).strip()[:80] or "OPRA"

    raw_preamp = container.get("preamp_db", container.get("preamp", container.get("preampDb", 0.0)))
    preamp = _num(raw_preamp, "preamp")
    if abs(preamp) > 60.0:
        raise ValueError("OPRA preamp out of range")
    safe_preamp = min(0.0, preamp)

    raw_filters = container.get("filters")
    if raw_filters is None:
        raw_filters = container.get("bands")
    if raw_filters is None:
        raw_filters = container.get("peq")
    if not isinstance(raw_filters, list) or not raw_filters:
        raise ValueError("OPRA JSON contains no filters")

    eq_type = str(container.get("type", meta.get("type", ""))).strip().lower()
    is_graphic = eq_type in ("graphic_eq", "graphiceq")

    if not is_graphic and all(
        isinstance(item, Mapping)
        and "q" not in item
        and "Q" not in item
        and "q_factor" not in item
        and "type" not in item
        and "filter_type" not in item
        and "kind" not in item
        for item in raw_filters
    ):
        is_graphic = True

    if is_graphic:
        points = []
        for item in raw_filters:
            if not isinstance(item, Mapping):
                raise ValueError("invalid OPRA graphic band")
            fc = _num(item.get("frequency", item.get("freq", item.get("fc"))), "frequency")
            gain = _num(item.get("gain_db", item.get("gain", item.get("gainDb", item.get("g")))), "gain")
            if fc <= 0.0 or abs(gain) > 60.0:
                raise ValueError("OPRA graphic band out of range")
            points.append(f"{_fmt_num(fc)} {_fmt_num(gain)}")
        preset_text = f"Preamp: {_fmt_num(safe_preamp)} dB\nGraphicEQ: {'; '.join(points)}\n"
        bands = sound.parse_preset(preset_text)
        return {"name": name, "preamp": round(safe_preamp, 2), "bands": bands, "filters": []}

    parsed_filters = []
    lines = [f"Preamp: {_fmt_num(safe_preamp)} dB"]
    for idx, item in enumerate(raw_filters, start=1):
        if not isinstance(item, Mapping):
            raise ValueError("invalid OPRA filter entry")
        enabled = _flag(item.get("enabled", True), "filter enabled")
        raw_kind = str(
            item.get("type") or item.get("filter_type") or item.get("kind") or "peaking"
        ).strip().lower()
        kind = _OPRA_FILTER_MAP.get(raw_kind)
        if not kind:
            raise ValueError(f"unsupported OPRA filter type: {raw_kind!r}")
        fc = _num(item.get("frequency", item.get("freq", item.get("fc"))), "frequency")
        gain = _num(item.get("gain_db", item.get("gain", item.get("gainDb", item.get("g")))), "gain")
        if fc <= 0.0 or abs(gain) > 60.0:
            raise ValueError("OPRA filter frequency or gain out of range")
        raw_q = item.get("q", item.get("Q", item.get("q_factor")))
        if raw_q is None and kind in ("LSC", "HSC") and "slope" in item:
            _num(item["slope"], "slope")
            q = 0.707
        else:
            q = _num(raw_q, "q")
        if q <= 0.0:
            raise ValueError("OPRA filter Q must be positive")
        if enabled:
            parsed_filters.append({"type": kind, "fc": fc, "gain": gain, "q": q})
            lines.append(
                f"Filter {idx}: ON {kind} Fc {_fmt_num(fc)} Hz Gain {_fmt_num(gain)} dB Q {_fmt_num(q)}"
            )

    if not parsed_filters:
        raise ValueError("OPRA preset has no enabled filters")

    bands = sound.parse_preset("\n".join(lines))
    return {
        "name": name,
        "preamp": round(safe_preamp, 2),
        "bands": bands,
        "filters": parsed_filters,
    }


def reorder_stages(stages, index, delta):
    """Move a stage at index by delta (-1 or +1), returning (new_stages, new_index)."""
    normalized = _normalize_stages(stages)
    if not normalized:
        return [], 0
    idx = index % len(normalized)
    step = -1 if delta < 0 else 1
    target = idx + step
    if 0 <= target < len(normalized):
        normalized[idx], normalized[target] = normalized[target], normalized[idx]
        idx = target
    return normalized, idx


def parse_ebur128(text):
    """Parse FFmpeg ebur128=peak=true stderr output for integrated loudness, LRA, and true peak."""
    if not isinstance(text, str) or not text.strip():
        raise ValueError("ebur128 output must be non-empty text")

    section = text.split("Summary:")[-1] if "Summary:" in text else text
    i_matches = re.findall(r"\bI:\s*([+-]?\d+(?:\.\d+)?)\s*LUFS", section)
    lra_matches = re.findall(r"\bLRA:\s*([+-]?\d+(?:\.\d+)?)\s*LU\b", section)
    tp_matches = re.findall(r"\bPeak:\s*([+-]?\d+(?:\.\d+)?)\s*dBFS", section)
    if not tp_matches:
        tp_matches = re.findall(r"\bTPK:\s*([+-]?\d+(?:\.\d+)?)\s*dBFS", section)

    if not i_matches or not tp_matches:
        raise ValueError("unable to parse ebur128 loudness and true peak")

    return {
        "integrated_lufs": round(float(i_matches[-1]), 2),
        "lra_lu": round(float(lra_matches[-1]), 2) if lra_matches else 0.0,
        "true_peak_db": round(float(tp_matches[-1]), 2),
    }


def check_clipping(true_peak_db, fx=None, target_dbtp=-1.0):
    """Evaluate true-peak clipping risk and recommended headroom in dB."""
    tp = _num(true_peak_db, "true_peak_db")
    target = _num(target_dbtp, "target_dbtp")
    projected = tp
    limiter_on = False
    if fx is not None:
        m = _normalize_mastering(fx)
        enabled = bool(fx.get("enabled", False))
        limiter_on = bool(fx.get("limiter", False))
        if enabled and m["ab_mode"] == "A":
            projected = tp - m["headroom"]

    effective = projected if fx is not None else tp
    clipping = (effective >= -0.1 and not limiter_on) or (tp >= 0.0 and fx is None)
    recommended = round(max(0.0, min(MAX_HEADROOM_DB, tp - target)), 2)
    warning = (
        f"真峰值 {tp:+.1f} dBFS，建议留 {recommended:.1f} dB 余量"
        if clipping
        else ""
    )
    return {
        "clipping": clipping,
        "projected_peak_db": round(projected, 2),
        "recommended_headroom": recommended,
        "warning": warning,
    }


def _find_ffmpeg(ffmpeg_path=None):
    if ffmpeg_path:
        p = Path(ffmpeg_path)
        if p.is_file():
            return str(p)
        raise FileNotFoundError(f"ffmpeg not found: {ffmpeg_path}")
    local = Path.cwd() / "ffmpeg.exe"
    if local.is_file():
        return str(local)
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError("ffmpeg executable not found")


def _unwrap_lavfi(filter_list):
    parts = []
    for item in filter_list:
        if isinstance(item, str) and item.startswith("lavfi=[") and item.endswith("]"):
            parts.append(item[7:-1])
    return ",".join(parts)


def analyze_loudness(path, ffmpeg_path=None, fx=None, rate=44100, start=0.0, duration=60.0, flags=0):
    """Run offline FFmpeg ebur128=peak=true analysis on a local audio file."""
    src = Path(path)
    if not src.is_file():
        raise FileNotFoundError(f"audio file not found: {src}")
    exe = _find_ffmpeg(ffmpeg_path)

    af_chain = "ebur128=peak=true"
    if fx is not None:
        active = filters(fx, rate)
        inner = _unwrap_lavfi(active)
        if inner:
            af_chain = f"{inner},ebur128=peak=true"

    cmd = [exe, "-nostdin", "-hide_banner", "-loglevel", "info"]
    if start and start > 0:
        cmd += ["-ss", str(float(start))]
    cmd += ["-i", str(src), "-vn", "-sn"]
    if duration and duration > 0:
        cmd += ["-t", str(float(duration))]
    cmd += ["-af", af_chain, "-f", "null", "-"]

    creation = flags if flags else (subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
        creationflags=creation,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg ebur128 failed with exit code {proc.returncode}")

    metrics = parse_ebur128(proc.stderr)
    clip_info = check_clipping(metrics["true_peak_db"], fx=fx)
    return {**metrics, **clip_info}


def analyze_song(e, song, fx=None):
    """Background-safe loudness/true-peak analysis entry point for engine.job."""
    if not isinstance(song, Mapping) or not song.get("path"):
        raise ValueError("song must contain a local path")
    root = getattr(e, "root", None)
    candidate = (Path(root) / "ffmpeg.exe") if root else None
    ffmpeg_path = candidate if candidate and candidate.is_file() else None
    flags = getattr(e, "flags", 0)
    dur = min(60.0, float(song.get("dur") or 60.0))
    rate = int(song.get("rate") or 44100)
    return analyze_loudness(
        song["path"],
        ffmpeg_path=ffmpeg_path,
        fx=fx,
        rate=rate,
        start=float(song.get("start") or 0.0),
        duration=dur,
        flags=flags,
    )


def _apply(studio):
    fn = getattr(studio, "apply", None)
    if callable(fn):
        fn()


def _current_rate(studio):
    e = getattr(studio, "e", None)
    get_fn = getattr(e, "get", None)
    if callable(get_fn):
        try:params = get_fn("audio-params") or {}
        except OSError:params = {}
        if isinstance(params, Mapping) and params.get("samplerate"):
            return int(params["samplerate"])
    return 44100


def screen(studio, key):
    """Return (title, subtitle, rows) for 'mastering' and 'mastering_*' subkeys."""
    from studio import row, btn, op, clip, goto

    fx = device_settings(studio)
    m = _normalize_mastering(fx)
    rate = _current_rate(studio)
    enabled = bool(fx.get("enabled", False))
    lat = estimate_latency_ms(fx, rate)
    dev_name = _device_id(studio)

    if key == "mastering_stages":
        stages = m["stages"]
        idx = getattr(studio, "_mastering_stage_idx", 0) % len(stages)
        cur = stages[idx]
        first_half = " → ".join(f"{i+1}.{_STAGE_LABELS[s]}" for i, s in enumerate(stages[:4]))
        second_half = " → ".join(f"{i+5}.{_STAGE_LABELS[s]}" for i, s in enumerate(stages[4:]))
        bd = latency_breakdown(fx, rate)
        rows = [
            row(
                f"当前选中 #{idx+1} {_STAGE_LABELS[cur]}",
                f"代码名 {cur}",
                op("选下个", "mastering_stage_next"),
                op("上移", "mastering_stage_move", -1),
                op("下移", "mastering_stage_move", 1),
            ),
            row("前段顺序", first_half),
            row("后段顺序", second_half or "无"),
            row("当前总延迟", f"{bd['total_ms']:.1f} ms · 已启用 {len(bd['stages'])} 级"),
            row(
                "顺序管理",
                "仅对本机当前输出设备生效",
                op("默认序", "mastering_stage_reset"),
                goto("返回", "mastering"),
            ),
        ]
        return ("效果链排序", "按顺序串联滤镜 · 选定后上下调整", rows)

    if key == "mastering_monitor":
        stem = m["stem"]
        limiter_on = bool(fx.get("limiter", False))
        ab = m["ab_mode"]
        rows = [
            row(
                "矩阵监听模式",
                f"当前: {_STEM_LABELS[stem]} · M/S 差和矩阵，非 AI 分离",
                op("立体声", "mastering_stem", "stereo"),
                op("中置M", "mastering_stem", "mid"),
                op("侧翼S", "mastering_stem", "side"),
            ),
            row(
                "频段辅助聚焦",
                "M/S 中置叠加频带滤波，仅供独听参考",
                op("人声段", "mastering_stem", "vocal"),
                op("低频段", "mastering_stem", "bass"),
            ),
            row(
                "保护与对比",
                f"限幅 {'开启' if limiter_on else '关闭'} · 余量 {m['headroom']:.1f} dB · 模式 {ab}",
                op("限幅" if limiter_on else "开限幅", "mastering_limiter"),
                op("切A/B", "mastering_ab"),
            ),
            row("提示", "仅作用于本机独听，不修改原始音频文件", goto("返回", "mastering")),
        ]
        return ("M/S 监听", "基于中置/侧翼矩阵与频带滤波，非 AI 隔离", rows)

    analysis = getattr(studio, "mastering_analysis", None)
    cur_id = studio.e.current() if callable(getattr(studio.e, "current", None)) else ""
    if isinstance(analysis, Mapping) and analysis.get("song_id") == cur_id:
        tp = analysis["true_peak_db"]
        lufs = analysis["integrated_lufs"]
        warn = " · ⚠ 削波预警" if analysis.get("clipping") else " · 安全"
        peak_desc = f"{lufs:.1f} LUFS / 真峰值 {tp:+.1f} dBFS{warn}"
    else:
        peak_desc = "离线 FFmpeg EBU R128 真峰值检测"

    opra_name = fx.get("opra_name") or "未加载 OPRA"
    stage_brief = "→".join(_STAGE_LABELS[s] for s in m["stages"][:4]) + "…"
    state_txt = "处理中" if enabled else "旁路"
    match_txt = "等响" if m["level_match"] else "原电平"
    next_ab = "B" if m["ab_mode"] == "A" else "A"

    rows = [
        row(
            "处理与 A/B 对比",
            f"当前 {m['ab_mode']} ({'效果' if m['ab_mode']=='A' else '直通'}) · 对比 {match_txt}",
            op("关闭" if enabled else "开启", "mastering_toggle"),
            op(f"切{next_ab}", "mastering_ab"),
            op("等响" if m["level_match"] else "原电平", "mastering_match"),
        ),
        row(
            "峰值余量与延迟",
            f"余量 -{m['headroom']:.1f} dB · 延迟 {lat:.1f} ms",
            op("余量-", "mastering_headroom", -0.5),
            op("余量+", "mastering_headroom", 0.5),
            op("重置", "mastering_reset"),
        ),
        row(
            "真峰值与削波预警",
            peak_desc,
            op("测峰值", "mastering_analyze"),
            op("自动量", "mastering_autoheadroom"),
        ),
        row(
            "OPRA 与效果排序",
            f"{opra_name} · {stage_brief}",
            clip("导OPRA", "mastering_opra"),
            goto("链排序", "mastering_stages"),
        ),
        row(
            "M/S 监听 (非AI)",
            f"当前: {_STEM_LABELS[m['stem']]} · 仅矩阵/频带参考",
            goto("监听", "mastering_monitor"),
            goto("均衡器", "mix"),
        ),
    ]
    subtitle = f"设备 {dev_name} · {state_txt} · {m['ab_mode']} · {lat:.1f} ms"
    return ("母带与监听", subtitle, rows)


def handle(studio, cmd, value=None):
    """Handle mastering_* extension commands."""
    if not isinstance(cmd, str) or not cmd.startswith("mastering_"):
        return False

    e = studio.e
    fx = device_settings(studio)

    if cmd == "mastering_toggle":
        fx["enabled"] = not bool(fx.get("enabled", False))
        _apply(studio)
    elif cmd == "mastering_ab":
        if value in ("A", "B"):
            fx["ab_mode"] = value
        else:
            fx["ab_mode"] = "B" if fx.get("ab_mode", "A") == "A" else "A"
        _apply(studio)
    elif cmd == "mastering_match":
        fx["level_match"] = not bool(fx.get("level_match", False)) if value is None else bool(value)
        _apply(studio)
    elif cmd == "mastering_headroom":
        delta = _num(0.0 if value is None else value, "headroom delta")
        cur = _num(fx.get("headroom", 0.0), "headroom")
        fx["headroom"] = round(max(0.0, min(MAX_HEADROOM_DB, cur + delta)), 2)
        _apply(studio)
    elif cmd == "mastering_autoheadroom":
        analysis = getattr(studio, "mastering_analysis", None)
        cur_id = e.current() if callable(getattr(e, "current", None)) else ""
        if not isinstance(analysis, Mapping) or analysis.get("song_id") != cur_id:
            e.note("请先运行离线真峰值分析")
            return True
        fx["headroom"] = round(max(0.0, min(MAX_HEADROOM_DB, float(analysis["recommended_headroom"]))), 2)
        _apply(studio)
    elif cmd == "mastering_opra":
        try:
            parsed = parse_opra(value)
        except ValueError:
            e.note("OPRA JSON 无效，未修改当前均衡")
            return True
        fx["bands"] = parsed["bands"]
        fx["opra_name"] = parsed["name"]
        fx["enabled"] = True
        _apply(studio)
        e.note(f"已导入 OPRA 预设：{parsed['name']}")
    elif cmd == "mastering_stage_next":
        stages = _normalize_stages(fx.get("stages"))
        fx["stages"] = stages
        idx = getattr(studio, "_mastering_stage_idx", 0)
        studio._mastering_stage_idx = (idx + 1) % len(stages)
    elif cmd == "mastering_stage_move":
        delta = -1 if (value or 0) < 0 else 1
        idx = getattr(studio, "_mastering_stage_idx", 0)
        new_stages, new_idx = reorder_stages(fx.get("stages"), idx, delta)
        fx["stages"] = new_stages
        studio._mastering_stage_idx = new_idx
        _apply(studio)
    elif cmd == "mastering_stage_reset":
        fx["stages"] = list(DEFAULT_STAGES)
        studio._mastering_stage_idx = 0
        _apply(studio)
    elif cmd == "mastering_stem":
        if value not in STEM_MODES:
            raise ValueError(f"invalid stem mode: {value!r}")
        fx["stem"] = value
        _apply(studio)
    elif cmd == "mastering_limiter":
        fx["limiter"] = not bool(fx.get("limiter", False))
        _apply(studio)
    elif cmd == "mastering_reset":
        fx.clear()
        fx.update(
            {
                "enabled": False,
                "bands": [0.0] * len(BANDS),
                "balance": 0.0,
                "crossfeed": False,
                "limiter": False,
                "resample": 0,
                "headroom": 0.0,
                "ab_mode": "A",
                "level_match": False,
                "stages": list(DEFAULT_STAGES),
                "stem": "stereo",
            }
        )
        _apply(studio)
    elif cmd == "mastering_analyze":
        cur_id = e.current() if callable(getattr(e, "current", None)) else ""
        songs = getattr(e, "songs", {}) or {}
        item = songs.get(cur_id, {})
        if not item.get("path"):
            e.note("请先播放本地文件")
            return True
        login_id = getattr(e, "login_id", 0)
        e.job(("extension", "mastering", "mastering_analyze", login_id), analyze_song, e, dict(item), dict(fx))
        e.note("正在分析真峰值与响度…")
        return True
    else:
        return False

    studio.save()
    return True


def complete(studio, cmd, result):
    """Handle background job completion for mastering_* commands."""
    if cmd != "mastering_analyze" or not isinstance(result, Mapping):
        return False
    e = studio.e
    cur_id = e.current() if callable(getattr(e, "current", None)) else ""
    saved = dict(result)
    saved["song_id"] = cur_id
    studio.mastering_analysis = saved
    if saved.get("clipping"):
        e.note(saved.get("warning") or f"检测到削波风险 ({saved['true_peak_db']:+.1f} dBFS)")
    else:
        e.note(f"响度 {saved['integrated_lufs']:.1f} LUFS · 真峰值 {saved['true_peak_db']:+.1f} dBFS")
    return True
