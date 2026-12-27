"""Offline PCM analysis, AutoEQ preset parsing, and mpv lavfi filter building."""

from collections.abc import Mapping
import math
import re

BANDS = (31.25, 62.5, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0)
MIN_GAIN_DB = -24.0
MAX_GAIN_DB = 24.0
MIN_RESAMPLE = 8000
MAX_RESAMPLE = 768000


def _num(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"invalid {name}")
    return float(value)


def _flag(value, name):
    if not isinstance(value, bool):
        raise ValueError(f"invalid {name}")
    return value


def _estimate_bpm(buf, rate):
    if len(buf) / rate < 2.0:
        return 0
    hop = max(1, round(rate * 0.01))
    hop_sq = [
        sum(x * x for x in buf[i : i + hop])
        for i in range(0, len(buf) - hop + 1, hop)
    ]
    if len(hop_sq) < 3:
        return 0
    inv_win = 1.0 / (2 * hop)
    env = [math.sqrt((hop_sq[i] + hop_sq[i + 1]) * inv_win) for i in range(len(hop_sq) - 1)]
    if len(env) < 150:
        return 0
    mean_env = sum(env) / len(env)
    if mean_env <= 1e-9:
        return 0
    std_env = math.sqrt(sum((v - mean_env) ** 2 for v in env) / len(env))
    if std_env / mean_env < 0.04:
        return 0

    flux = [max(0.0, env[i] - env[i - 1]) for i in range(1, len(env))]
    if len(flux) < 120:
        return 0
    sflux = [
        0.25 * flux[i - 1] + 0.5 * flux[i] + 0.25 * flux[i + 1]
        for i in range(1, len(flux) - 1)
    ]
    n = len(sflux)
    mean_f = sum(sflux) / n
    centered = [v - mean_f for v in sflux]
    var = sum(v * v for v in centered)
    if var <= 1e-18:
        return 0

    fps = rate / hop
    min_lag = max(2, int(round(60.0 * fps / 205.0)))
    max_lag = min(n // 2, int(round(60.0 * fps / 55.0)))
    if max_lag <= min_lag:
        return 0

    ac = {}
    for lag in range(min_lag, max_lag + 1):
        ac[lag] = sum(centered[i] * centered[i + lag] for i in range(n - lag)) / var

    best_lag = max(ac, key=ac.__getitem__)

    def unbiased(lag):
        return ac[lag] * n / (n - lag)

    if unbiased(best_lag) < 0.25:
        return 0

    # Prefer fundamental tempo if a half-lag (double BPM) has comparable periodicity.
    half = best_lag // 2
    best_half = None
    best_half_score = -1.0
    for cand in (half - 1, half, half + 1):
        if cand in ac:
            score = unbiased(cand)
            if score > best_half_score:
                best_half_score = score
                best_half = cand
    if best_half is not None and best_half_score >= 0.85 * unbiased(best_lag):
        best_lag = best_half

    exact_lag = float(best_lag)
    if (best_lag - 1) in ac and (best_lag + 1) in ac:
        y0, y1, y2 = ac[best_lag - 1], ac[best_lag], ac[best_lag + 1]
        denom = y0 - 2.0 * y1 + y2
        if denom < 0.0:
            shift = max(-0.5, min(0.5, 0.5 * (y0 - y2) / denom))
            exact_lag += shift

    bpm = 60.0 * fps / exact_lag
    if not (55.0 <= bpm <= 205.0):
        return 0
    return int(round(bpm))


def analyze(samples, rate):
    """Analyze mono PCM float samples offline, returning bpm, peak, and rms."""
    fs = _num(rate, "rate")
    if fs <= 0.0:
        raise ValueError("rate must be positive")
    if samples is None or isinstance(samples, (str, bytes, bytearray, Mapping)):
        raise ValueError("samples must be a numeric sequence")

    buf = [_num(x, "sample") for x in samples]
    if not buf:
        return {"bpm": 0, "peak": 0.0, "rms": 0.0}

    peak = 0.0
    sq_sum = 0.0
    for x in buf:
        ax = abs(x)
        if ax > peak:
            peak = ax
        sq_sum += x * x
    rms = math.sqrt(sq_sum / len(buf))
    bpm = 0 if rms <= 1e-9 else _estimate_bpm(buf, fs)
    return {"bpm": bpm, "peak": float(peak), "rms": float(rms)}


def filters(settings, rate):
    """Validate DSP settings and return mpv af lavfi filter strings (or [] on bypass)."""
    fs = _num(rate, "rate")
    if fs <= 0.0:
        raise ValueError("rate must be positive")
    if not isinstance(settings, Mapping):
        raise ValueError("settings must be a dict")

    enabled = _flag(settings.get("enabled", False), "enabled")
    raw_bands = settings.get("bands", [0.0] * len(BANDS))
    if isinstance(raw_bands, (str, bytes, bytearray, Mapping)) or not isinstance(raw_bands, (list, tuple)):
        raise ValueError("bands must be a 10-element sequence")
    if len(raw_bands) != len(BANDS):
        raise ValueError("bands must have 10 elements")
    bands = []
    for g in raw_bands:
        val = _num(g, "band gain")
        if not (MIN_GAIN_DB <= val <= MAX_GAIN_DB):
            raise ValueError("band gain out of range")
        bands.append(val)

    balance = _num(settings.get("balance", 0.0), "balance")
    if not (-1.0 <= balance <= 1.0):
        raise ValueError("balance must be in [-1, 1]")

    crossfeed = _flag(settings.get("crossfeed", False), "crossfeed")
    limiter = _flag(settings.get("limiter", False), "limiter")

    resample = settings.get("resample", 0)
    if isinstance(resample, bool) or not isinstance(resample, int):
        raise ValueError("resample must be an integer")
    if resample != 0 and not (MIN_RESAMPLE <= resample <= MAX_RESAMPLE):
        raise ValueError("resample rate out of range")

    if not enabled:
        return []

    out = []
    eq_parts = []
    nyquist_limit = fs * 0.49
    for freq, gain in zip(BANDS, bands):
        if freq < nyquist_limit and abs(gain) >= 1e-3:
            eq_parts.append(f"equalizer=f={freq:g}:t=q:w=1.41:g={gain:.2f}")
    if eq_parts:
        out.append(f"lavfi=[{','.join(eq_parts)}]")

    if abs(balance) >= 1e-4:
        out.append(f"lavfi=[stereotools=balance_out={balance:.4f}]")

    if crossfeed:
        out.append("lavfi=[crossfeed=strength=0.2:range=0.5:slope=0.5:level_in=0.9:level_out=1.0]")

    if limiter:
        out.append("lavfi=[alimiter=limit=0.98:attack=5:release=50:level=0]")

    if resample and int(round(fs)) != resample:
        out.append(f"lavfi=[aresample={resample}]")

    return out


def _biquad_mag_db(kind, fc, gain_db, q, freq, fs=48000.0):
    if abs(gain_db) < 1e-9 or fc <= 0.0 or q <= 0.0 or fc >= fs * 0.5:
        return 0.0
    a_lin = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * fc / fs
    cw = math.cos(w0)
    sw = math.sin(w0)
    alpha = sw / (2.0 * q)

    if kind == "PK":
        b0 = 1.0 + alpha * a_lin
        b1 = -2.0 * cw
        b2 = 1.0 - alpha * a_lin
        a0 = 1.0 + alpha / a_lin
        a1 = -2.0 * cw
        a2 = 1.0 - alpha / a_lin
    elif kind in ("LSC", "LS"):
        two_sqrt_a_alpha = 2.0 * math.sqrt(a_lin) * alpha
        b0 = a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cw + two_sqrt_a_alpha)
        b1 = 2.0 * a_lin * ((a_lin - 1.0) - (a_lin + 1.0) * cw)
        b2 = a_lin * ((a_lin + 1.0) - (a_lin - 1.0) * cw - two_sqrt_a_alpha)
        a0 = (a_lin + 1.0) + (a_lin - 1.0) * cw + two_sqrt_a_alpha
        a1 = -2.0 * ((a_lin - 1.0) + (a_lin + 1.0) * cw)
        a2 = (a_lin + 1.0) + (a_lin - 1.0) * cw - two_sqrt_a_alpha
    elif kind in ("HSC", "HS"):
        two_sqrt_a_alpha = 2.0 * math.sqrt(a_lin) * alpha
        b0 = a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cw + two_sqrt_a_alpha)
        b1 = -2.0 * a_lin * ((a_lin - 1.0) + (a_lin + 1.0) * cw)
        b2 = a_lin * ((a_lin + 1.0) + (a_lin - 1.0) * cw - two_sqrt_a_alpha)
        a0 = (a_lin + 1.0) - (a_lin - 1.0) * cw + two_sqrt_a_alpha
        a1 = 2.0 * ((a_lin - 1.0) - (a_lin + 1.0) * cw)
        a2 = (a_lin + 1.0) - (a_lin - 1.0) * cw - two_sqrt_a_alpha
    else:
        return 0.0

    w = 2.0 * math.pi * freq / fs
    c1, s1 = math.cos(-w), math.sin(-w)
    c2, s2 = math.cos(-2.0 * w), math.sin(-2.0 * w)
    num_re = b0 + b1 * c1 + b2 * c2
    num_im = b1 * s1 + b2 * s2
    den_re = a0 + a1 * c1 + a2 * c2
    den_im = a1 * s1 + a2 * s2
    mag_sq = (num_re * num_re + num_im * num_im) / max(1e-24, den_re * den_re + den_im * den_im)
    return 10.0 * math.log10(max(1e-24, mag_sq))


def _interp_log_curve(points, target_freq):
    if target_freq <= points[0][0]:
        return points[0][1]
    if target_freq >= points[-1][0]:
        return points[-1][1]
    lt = math.log2(target_freq)
    for (f0, g0), (f1, g1) in zip(points, points[1:]):
        if f0 <= target_freq <= f1:
            lf0 = math.log2(f0)
            lf1 = math.log2(f1)
            if lf1 == lf0:
                return g0
            t = (lt - lf0) / (lf1 - lf0)
            return g0 + t * (g1 - g0)
    return points[-1][1]


def parse_preset(text):
    """Parse AutoEQ GraphicEQ or ParametricEQ preset text into 10 safe dB band gains."""
    if not isinstance(text, str) or not text.strip():
        raise ValueError("preset text must be a non-empty string")
    text = text.lstrip("\ufeff")

    preamp = 0.0
    preamp_match = re.search(r"(?im)^\s*Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*(?:dB)?\s*$", text)
    if preamp_match:
        preamp = float(preamp_match.group(1))
        if not math.isfinite(preamp) or abs(preamp) > 60.0:
            raise ValueError("invalid preamp value")
        # Preamp safety: never apply a positive preamp boost.
        if preamp > 0.0:
            preamp = 0.0

    graphic_match = re.search(r"(?im)^\s*GraphicEQ\s*:\s*(.+)$", text)
    if graphic_match:
        raw_body = graphic_match.group(1).strip()
        points = []
        for chunk in raw_body.split(";"):
            part = chunk.strip()
            if not part:
                continue
            tokens = part.split()
            if len(tokens) != 2:
                raise ValueError(f"invalid GraphicEQ pair: {part!r}")
            freq = float(tokens[0])
            gain = float(tokens[1])
            if not (math.isfinite(freq) and math.isfinite(gain)) or freq <= 0.0:
                raise ValueError(f"invalid GraphicEQ values: {part!r}")
            points.append((freq, gain))
        if not points:
            raise ValueError("GraphicEQ contains no points")
        points.sort(key=lambda p: p[0])
        # Deduplicate identical frequencies, keeping the last specified gain.
        merged = {}
        for f, g in points:
            merged[f] = g
        curve = sorted(merged.items())
        gains = [_interp_log_curve(curve, f) + preamp for f in BANDS]
    else:
        param_re = re.compile(
            r"(?im)^\s*Filter\s+\d+\s*:\s*(ON|OFF)\s+(PK|LSC|LS|HSC|HS)\s+"
            r"Fc\s+([+-]?\d+(?:\.\d+)?)\s*(?:Hz)?\s+"
            r"Gain\s+([+-]?\d+(?:\.\d+)?)\s*(?:dB)?\s+"
            r"Q\s+([+-]?\d+(?:\.\d+)?)\s*$"
        )
        peq_filters = []
        for m in param_re.finditer(text):
            state, kind, fc_s, g_s, q_s = m.groups()
            fc, g, q = float(fc_s), float(g_s), float(q_s)
            if not (math.isfinite(fc) and math.isfinite(g) and math.isfinite(q)) or fc <= 0.0 or q <= 0.0:
                raise ValueError("invalid parametric filter values")
            if state.upper() == "ON":
                peq_filters.append((kind.upper(), fc, g, q))
        if not peq_filters:
            raise ValueError("no GraphicEQ or parametric filters found")
        gains = [
            preamp + sum(_biquad_mag_db(kind, fc, g, q, band_f) for kind, fc, g, q in peq_filters)
            for band_f in BANDS
        ]

    # Preamp safety: attenuate uniformly if any band exceeds 0 dB so output never clips.
    peak_gain = max(gains)
    if peak_gain > 0.0:
        gains = [g - peak_gain for g in gains]

    return [round(max(MIN_GAIN_DB, min(0.0, g)), 2) for g in gains]
