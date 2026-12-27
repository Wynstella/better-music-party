"""Isolated stdlib music library indexer, CUE parser, pinyin helper, and query filter."""

from __future__ import annotations

import bisect
import ctypes
import hashlib
import os
import re
import sys
import time
import unicodedata
from pathlib import Path
from typing import Callable, Iterable

SUPPORTED = {
    ".mp3",
    ".flac",
    ".m4a",
    ".wav",
    ".ogg",
    ".opus",
    ".aac",
    ".aiff",
    ".aif",
    ".ape",
    ".wv", ".dsf", ".dff",
}

LOSSLESS_FORMATS = {"FLAC", "WAV", "ALAC", "AIFF", "AIF", "APE", "WV", "DSF", "DFF"}
LYRIC_EXTS = (".yrc", ".lrc", ".ttml", ".qrc")
RECENT_DEFAULT_DAYS = 7

# Standard GBK/Windows zh-CN pinyin initial boundary characters.
_LCMAP_BOUNDS = [
    ("a", "吖"),
    ("b", "八"),
    ("c", "攃"),
    ("d", "咑"),
    ("e", "妸"),
    ("f", "发"),
    ("g", "旮"),
    ("h", "哈"),
    ("j", "丌"),
    ("k", "咔"),
    ("l", "垃"),
    ("m", "妈"),
    ("n", "拿"),
    ("o", "哦"),
    ("p", "妑"),
    ("q", "七"),
    ("r", "呥"),
    ("s", "仨"),
    ("t", "他"),
    ("w", "屲"),
    ("x", "夕"),
    ("y", "丫"),
    ("z", "帀"),
]

# GB2312 level-1 Hanzi boundary codes (0xB0A1..0xD7F9) for cross-platform fallback.
_GB2312_BOUNDS = [
    ("a", 0xB0A1),
    ("b", 0xB0C5),
    ("c", 0xB2C1),
    ("d", 0xB4EE),
    ("e", 0xB6EA),
    ("f", 0xB7A2),
    ("g", 0xB8C1),
    ("h", 0xB9FE),
    ("j", 0xBBF7),
    ("k", 0xBFA6),
    ("l", 0xC0AC),
    ("m", 0xC2E8),
    ("n", 0xC4C3),
    ("o", 0xC5B6),
    ("p", 0xC5BE),
    ("q", 0xC6DA),
    ("r", 0xC8BB),
    ("s", 0xC8F6),
    ("t", 0xCBF0),
    ("w", 0xCDDA),
    ("x", 0xCEF4),
    ("y", 0xD1B9),
    ("z", 0xD4D1),
]
_GB2312_CODES = [code for _, code in _GB2312_BOUNDS]
_GB2312_LETTERS = [letter for letter, _ in _GB2312_BOUNDS]

# Common non-GB2312-level-1 / Traditional characters for fallback mode.
_EXTRA_HANZI_INITIALS = {
    "奕": "y",
    "喆": "z",
    "珺": "j",
    "婷": "t",
    "琪": "q",
    "怡": "y",
    "岚": "l",
    "轩": "x",
    "宇": "y",
    "嗯": "n",
    "唔": "w",
    "倫": "l",
    "鄧": "d",
    "陳": "c",
    "張": "z",
    "學": "x",
    "樂": "l",
    "愛": "a",
    "國": "g",
    "華": "h",
    "風": "f",
    "雲": "y",
    "夢": "m",
    "聽": "t",
    "歌": "g",
    "詞": "c",
    "語": "y",
    "無": "w",
    "雙": "s",
    "離": "l",
    "線": "x",
    "聲": "s",
    "詩": "s",
    "歲": "s",
    "月": "y",
    "東": "d",
    "亞": "y",
    "紅": "h",
    "藍": "l",
    "銀": "y",
    "飛": "f",
    "鳥": "n",
    "魚": "y",
    "龍": "l",
    "鳳": "f",
    "來": "l",
    "歸": "g",
    "過": "g",
    "還": "h",
    "這": "z",
    "個": "g",
    "時": "s",
    "間": "j",
    "開": "k",
    "關": "g",
    "門": "m",
    "問": "w",
    "長": "z",
    "萬": "w",
    "與": "y",
    "為": "w",
    "會": "h",
    "說": "s",
    "話": "h",
    "請": "q",
    "讓": "r",
    "記": "j",
    "憶": "y",
    "戀": "l",
    "淚": "l",
    "獨": "d",
    "自": "z",
    "遠": "y",
    "邊": "b",
    "靜": "j",
    "響": "x",
    "韻": "y",
    "願": "y",
    "點": "d",
    "點": "d",
}

_TRAD_TO_SIMP_FALLBACK = {
    "倫": "伦",
    "鄧": "邓",
    "陳": "陈",
    "張": "张",
    "學": "学",
    "樂": "乐",
    "愛": "爱",
    "國": "国",
    "華": "华",
    "風": "风",
    "雲": "云",
    "夢": "梦",
    "聽": "听",
    "詞": "词",
    "語": "语",
    "無": "无",
    "雙": "双",
    "離": "离",
    "線": "线",
    "聲": "声",
    "詩": "诗",
    "歲": "岁",
    "東": "东",
    "亞": "亚",
    "紅": "红",
    "藍": "蓝",
    "銀": "银",
    "飛": "飞",
    "鳥": "鸟",
    "魚": "鱼",
    "龍": "龙",
    "鳳": "凤",
    "來": "来",
    "歸": "归",
    "過": "过",
    "還": "还",
    "這": "这",
    "個": "个",
    "時": "时",
    "間": "间",
    "開": "开",
    "關": "关",
    "門": "门",
    "問": "问",
    "長": "长",
    "萬": "万",
    "與": "与",
    "為": "为",
    "會": "会",
    "說": "说",
    "話": "话",
    "請": "请",
    "讓": "让",
    "記": "记",
    "憶": "忆",
    "戀": "恋",
    "淚": "泪",
    "獨": "独",
    "遠": "远",
    "邊": "边",
    "靜": "静",
    "響": "响",
    "韻": "韵",
    "願": "愿",
    "點": "点",
    "傑": "杰",
    "周": "周",
}

# Genre taxonomy: canonical genre -> aliases, and parent -> child canonical genres.
_GENRE_ALIASES = {
    "pop": {"pop", "流行", "流行乐", "流行音乐", "c-pop", "cpop", "华语流行", "欧美流行"},
    "mandopop": {"mandopop", "国语流行", "华语流行"},
    "cantopop": {"cantopop", "粤语流行", "港乐"},
    "j-pop": {"j-pop", "jpop", "日语流行", "日系流行"},
    "k-pop": {"k-pop", "kpop", "韩语流行", "韩流"},
    "rock": {"rock", "摇滚", "摇滚乐"},
    "alt-rock": {"alt-rock", "alternative rock", "alternative", "另类摇滚", "另类"},
    "indie-rock": {"indie-rock", "indie rock", "独立摇滚"},
    "post-rock": {"post-rock", "post rock", "后摇", "后摇滚"},
    "punk": {"punk", "朋克", "庞克"},
    "metal": {"metal", "重金属", "金属"},
    "hard-rock": {"hard-rock", "hard rock", "硬摇滚"},
    "electronic": {"electronic", "electronica", "电子", "电音", "电子乐", "电子音乐"},
    "edm": {"edm", "dance", "舞曲", "电子舞曲"},
    "house": {"house", "浩室"},
    "techno": {"techno", "科技舞曲"},
    "trance": {"trance", "迷幻舞曲"},
    "dubstep": {"dubstep"},
    "ambient": {"ambient", "氛围", "氛围音乐"},
    "synthpop": {"synthpop", "synth-pop", "合成器流行"},
    "lofi": {"lo-fi", "lofi", "低保真"},
    "folk": {"folk", "民谣", "民歌"},
    "indie-folk": {"indie-folk", "indie folk", "独立民谣"},
    "city-folk": {"city-folk", "city folk", "城市民谣"},
    "singer-songwriter": {"singer-songwriter", "唱作人", "创作歌手"},
    "jazz": {"jazz", "爵士", "爵士乐"},
    "bossa-nova": {"bossa-nova", "bossa nova", "波萨诺瓦"},
    "swing": {"swing", "摇摆乐"},
    "fusion": {"fusion", "jazz fusion", "融合爵士"},
    "acid-jazz": {"acid-jazz", "acid jazz", "酸爵士"},
    "classical": {"classical", "古典", "古典乐", "古典音乐"},
    "orchestral": {"orchestral", "symphony", "交响", "交响乐", "管弦乐"},
    "chamber": {"chamber", "chamber music", "室内乐"},
    "baroque": {"baroque", "巴洛克"},
    "romantic": {"romantic", "浪漫主义", "浪漫派"},
    "hip-hop": {"hip-hop", "hip hop", "hiphop", "嘻哈", "说唱", "rap"},
    "trap": {"trap", "陷阱说唱"},
    "r&b": {"r&b", "rnb", "节奏布鲁斯", "当代r&b"},
    "soul": {"soul", "灵魂乐"},
    "funk": {"funk", "放克"},
    "blues": {"blues", "蓝调", "布鲁斯"},
    "country": {"country", "乡村", "乡村音乐"},
    "soundtrack": {"soundtrack", "ost", "原声", "原声带", "影视原声", "配乐", "score"},
    "anime": {"anime", "acg", "动漫", "动画原声"},
    "game": {"game", "vgm", "游戏原声", "游戏音乐"},
    "instrumental": {"instrumental", "纯音乐", "轻音乐", "器乐", "easy listening"},
    "new-age": {"new-age", "new age", "新世纪"},
    "reggae": {"reggae", "雷鬼", "ska"},
    "indie": {"indie", "独立", "独立音乐"},
    "city-pop": {"city-pop", "city pop", "都市流行"},
}

_GENRE_CHILDREN = {
    "pop": {"mandopop", "cantopop", "j-pop", "k-pop", "synthpop", "city-pop"},
    "rock": {"alt-rock", "indie-rock", "post-rock", "punk", "metal", "hard-rock"},
    "electronic": {"edm", "house", "techno", "trance", "dubstep", "ambient", "synthpop", "lofi"},
    "folk": {"indie-folk", "city-folk", "singer-songwriter"},
    "jazz": {"bossa-nova", "swing", "fusion", "acid-jazz"},
    "classical": {"orchestral", "chamber", "baroque", "romantic"},
    "hip-hop": {"trap"},
    "r&b": {"soul", "funk"},
    "soundtrack": {"anime", "game"},
    "instrumental": {"new-age", "ambient"},
    "indie": {"indie-rock", "indie-folk"},
}


def _norm_genre_key(text: str) -> str:
    return re.sub(r"[\s_\-]+", "", str(text or "").strip().casefold())


_ALIAS_TO_CANONICAL: dict[str, set[str]] = {}
for _canon, _aliases in _GENRE_ALIASES.items():
    for _alias in {_canon, *_aliases}:
        _ALIAS_TO_CANONICAL.setdefault(_norm_genre_key(_alias), set()).add(_canon)


class _WinLCMap:
    """Lazy Windows kernel32 LCMapStringW wrapper for Simplified conversion & Pinyin sort keys."""

    _LOCALE_ZH_CN = 0x0804
    _LCMAP_SORTKEY = 0x00000400
    _LCMAP_SIMPLIFIED_CHINESE = 0x02000000

    def __init__(self) -> None:
        self.available = False
        self._fn = None
        self._keys: list[bytes] = []
        self._letters: list[str] = []
        if sys.platform != "win32":
            return
        try:
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            fn = k32.LCMapStringW
            fn.argtypes = [
                ctypes.c_uint32,
                ctypes.c_uint32,
                ctypes.c_wchar_p,
                ctypes.c_int,
                ctypes.c_void_p,
                ctypes.c_int,
            ]
            fn.restype = ctypes.c_int
            self._fn = fn
            keys = []
            letters = []
            for letter, ch in _LCMAP_BOUNDS:
                sk = self.sortkey(ch)
                if not sk:
                    return
                keys.append(sk)
                letters.append(letter)
            self._keys = keys
            self._letters = letters
            self.available = True
        except (AttributeError, OSError, ValueError):
            self.available = False

    def to_simplified(self, text: str) -> str:
        if not self._fn or not text:
            return text
        try:
            cap = len(text) + 1
            buf = ctypes.create_unicode_buffer(cap)
            n = self._fn(
                self._LOCALE_ZH_CN,
                self._LCMAP_SIMPLIFIED_CHINESE,
                text,
                len(text),
                buf,
                cap,
            )
            return buf.value[:n] if n > 0 else text
        except (OSError, ValueError, TypeError):
            return text

    def sortkey(self, text: str) -> bytes:
        if not self._fn or not text:
            return b""
        try:
            buf = (ctypes.c_ubyte * 64)()
            n = self._fn(self._LOCALE_ZH_CN, self._LCMAP_SORTKEY, text, len(text), buf, 64)
            return bytes(buf[: max(0, n - 1)]) if n > 0 else b""
        except (OSError, ValueError, TypeError):
            return b""

    def hanzi_initial(self, ch: str) -> str:
        if not self.available or not ch:
            return ""
        simp = self.to_simplified(ch)
        key = self.sortkey(simp)
        if not key or not self._keys:
            return ""
        if key < self._keys[0] or key[0] > 210:
            return ""
        idx = bisect.bisect_right(self._keys, key) - 1
        return self._letters[idx] if idx >= 0 else ""


_WIN_LCMAP = _WinLCMap()


def _fallback_to_simplified(text: str) -> str:
    if not text:
        return ""
    return "".join(_TRAD_TO_SIMP_FALLBACK.get(ch, ch) for ch in text)


def _to_simplified(text: str, use_win: bool = True) -> str:
    if use_win and _WIN_LCMAP.available:
        return _WIN_LCMAP.to_simplified(text)
    return _fallback_to_simplified(text)


def _fallback_hanzi_initial(ch: str) -> str:
    simp = _fallback_to_simplified(ch)
    if simp in _EXTRA_HANZI_INITIALS:
        return _EXTRA_HANZI_INITIALS[simp]
    if ch in _EXTRA_HANZI_INITIALS:
        return _EXTRA_HANZI_INITIALS[ch]
    try:
        raw = simp.encode("gbk")
    except UnicodeEncodeError:
        return ""
    if len(raw) != 2:
        return ""
    code = (raw[0] << 8) | raw[1]
    if not (0xB0A1 <= code <= 0xD7F9):
        return ""
    idx = bisect.bisect_right(_GB2312_CODES, code) - 1
    return _GB2312_LETTERS[idx] if idx >= 0 else ""


def pinyin_initial(ch: str, use_win: bool = True) -> str:
    """Return the lowercase pinyin or ASCII initial for a single character."""
    if not ch:
        return ""
    norm = unicodedata.normalize("NFKC", ch)
    if len(norm) == 1 and norm.isascii() and norm.isalnum():
        return norm.lower()
    if use_win and _WIN_LCMAP.available:
        res = _WIN_LCMAP.hanzi_initial(norm)
        if res:
            return res
    return _fallback_hanzi_initial(norm)


def _initials_tokens(text: str, use_win: bool = True) -> list[str]:
    if not text:
        return []
    text_nfkc = unicodedata.normalize("NFKC", str(text))
    variants = [text_nfkc]
    core = re.sub(r"\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】", " ", text_nfkc).strip()
    if core and core != text_nfkc:
        variants.append(core)

    tokens: list[str] = []
    for variant in variants:
        parts: list[str] = []
        # Split into CJK characters and ASCII alphanumeric words.
        for piece in re.findall(r"[A-Za-z0-9]+|[\u3400-\u9fff\uf900-\ufaff]", variant):
            if piece.isascii():
                parts.append(piece[0].lower())
                word = piece.lower()
                if len(word) > 1 and word not in tokens:
                    tokens.append(word)
            else:
                ini = pinyin_initial(piece, use_win=use_win)
                if ini:
                    parts.append(ini)
        joined = "".join(parts)
        if joined and joined not in tokens:
            tokens.append(joined)
    return tokens


def pinyin_keywords(item: dict, use_win: bool = True) -> str:
    """Build space-separated lowercase pinyin initial keywords for a song dict."""
    tokens: list[str] = []
    seen: set[str] = set()
    for field in ("name", "artist", "album", "albumartist"):
        val = str(item.get(field) or "").strip()
        if not val or val == "未知歌手":
            continue
        for tok in _initials_tokens(val, use_win=use_win):
            if tok not in seen:
                seen.add(tok)
                tokens.append(tok)
    return " ".join(tokens)


def _norm_path(path: str | Path) -> str:
    return os.path.normcase(os.path.abspath(str(path)))


def _is_under_root(path_norm: str, root_norm: str) -> bool:
    try:
        return os.path.commonpath([path_norm, root_norm]) == root_norm
    except ValueError:
        return False


def _extract_year(item: dict) -> int:
    raw_year = item.get("year")
    if isinstance(raw_year, int) and not isinstance(raw_year, bool) and raw_year > 0:
        return raw_year
    if isinstance(raw_year, str) and raw_year.strip().isdigit():
        val = int(raw_year.strip())
        if val > 0:
            return val
    date_str = str(item.get("date") or "").strip()
    m = re.match(r"^(1[89]\d{2}|20\d{2})\b", date_str)
    if m:
        return int(m.group(1))
    return 0


def _norm_date_text(value: str) -> str:
    m = re.match(r"^(1[89]\d{2}|20\d{2})(?:[./-](\d{1,2}))?(?:[./-](\d{1,2}))?", str(value or "").strip())
    if not m:
        return str(value or "").strip()
    return "/".join(g.zfill(2) for g in m.groups() if g)


def _file_fingerprint(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        size=path.stat().st_size
        if size<=262144:
            h.update(f.read())
        else:
            h.update(str(size).encode())
            for start in (0,size//3,2*size//3,size-65536):
                f.seek(start)
                h.update(f.read(65536))
    return h.hexdigest()


def _cue_track_fingerprint(file_fp: str, start: float, dur: float) -> str:
    payload = f"{file_fp}:{round(float(start), 3):.3f}:{round(float(dur), 3):.3f}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _norm_alnum(text: str, use_win: bool = True) -> str:
    nfkc = unicodedata.normalize("NFKC", str(text or ""))
    simp = _to_simplified(nfkc, use_win=use_win)
    return re.sub(r"[\W_]+", "", simp.casefold())


def _default_tags(path: Path) -> dict:
    st = path.stat()
    return dict(
        id="l" + hashlib.sha256(str(path).encode("utf-8")).hexdigest()[:20],
        date="",
        albumartist="",
        disc=0,
        track=0,
        name=path.stem,
        artist="未知歌手",
        album="",
        dur=0.0,
        path=str(path),
        fmt=path.suffix[1:].upper(),
        mtime=st.st_mtime_ns,
    )


def _sanitize_filename(name: str) -> str:
    return re.sub(r'[<>:"/\\|?*]+', "_", str(name or "")).strip()


def _has_lyrics(path: Path, is_cue: bool = False, track_name: str = "") -> bool:
    for ext in LYRIC_EXTS:
        try:
            if path.with_suffix(ext).is_file():
                return True
            if is_cue and track_name:
                clean = _sanitize_filename(track_name)
                for candidate in (track_name, clean):
                    if candidate and (path.parent / f"{candidate}{ext}").is_file():
                        return True
        except OSError:
            continue
    return False


def _read_text_auto(path: Path) -> str:
    data = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "utf-16", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _parse_cue_time(value: str) -> float | None:
    m = re.match(r"^\s*(\d+):(\d{1,2}):(\d{1,2})\s*$", value)
    if not m:
        return None
    mins, secs, frames = int(m.group(1)), int(m.group(2)), int(m.group(3))
    return round(mins * 60 + secs + frames / 75.0, 3)


def _unquote_cue(value: str) -> str:
    s = value.strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        return s[1:-1]
    return s


def _resolve_cue_audio(cue_dir: Path, ref_name: str, cue_stem: str) -> Path | None:
    ref_base = Path(ref_name.replace("\\", "/")).name
    for rel in (ref_name, ref_base):
        candidate = cue_dir / rel
        if candidate.is_file() and candidate.suffix.lower() in SUPPORTED:
            return candidate
    ref_lower = ref_base.casefold()
    ref_stem_lower = Path(ref_base).stem.casefold()
    try:
        entries = [p for p in cue_dir.iterdir() if p.is_file() and p.suffix.lower() in SUPPORTED]
    except OSError:
        return None
    for p in entries:
        if p.name.casefold() == ref_lower:
            return p
    for p in entries:
        if p.stem.casefold() == ref_stem_lower:
            return p
    cue_stem_lower = cue_stem.casefold()
    for p in entries:
        if p.stem.casefold() == cue_stem_lower:
            return p
    return None


def _parse_cue_file(cue_path: Path) -> list[dict]:
    """Parse a CUE sheet into raw track sections grouped by FILE."""
    try:
        text = _read_text_auto(cue_path)
    except OSError:
        return []

    album_meta = {"title": "", "performer": "", "date": "", "genre": ""}
    current_file: str | None = None
    current_track: dict | None = None
    tracks: list[dict] = []

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        upper = line.upper()
        if upper.startswith("REM "):
            rest = line[4:].strip()
            parts = rest.split(None, 1)
            if len(parts) == 2:
                key, val = parts[0].upper(), _unquote_cue(parts[1])
                if key == "DATE" and current_track is None:
                    album_meta["date"] = val
                elif key == "GENRE" and current_track is None:
                    album_meta["genre"] = val
            continue

        if upper.startswith("FILE "):
            m = re.match(r'^FILE\s+"([^"]+)"(?:\s+\S+)?\s*$', line, re.I)
            if not m:
                m = re.match(r"^FILE\s+(\S+)(?:\s+\S+)?\s*$", line, re.I)
            if m:
                current_file = m.group(1)
                current_track = None
            continue

        if upper.startswith("TRACK "):
            m = re.match(r"^TRACK\s+(\d+)\s+(\S+)", line, re.I)
            if m:
                track_no = int(m.group(1))
                kind = m.group(2).upper()
                if kind == "AUDIO" and current_file is not None:
                    current_track = {
                        "file": current_file,
                        "track": track_no,
                        "title": "",
                        "performer": "",
                        "index01": None,
                        "index00": None,
                    }
                    tracks.append(current_track)
                else:
                    current_track = None
            continue

        if upper.startswith("TITLE "):
            val = _unquote_cue(line[6:])
            if current_track is not None:
                current_track["title"] = val
            else:
                album_meta["title"] = val
            continue

        if upper.startswith("PERFORMER "):
            val = _unquote_cue(line[10:])
            if current_track is not None:
                current_track["performer"] = val
            else:
                album_meta["performer"] = val
            continue

        if upper.startswith("INDEX ") and current_track is not None:
            m = re.match(r"^INDEX\s+(\d+)\s+(\S+)", line, re.I)
            if m:
                idx_no = int(m.group(1))
                secs = _parse_cue_time(m.group(2))
                if secs is not None:
                    if idx_no == 1:
                        current_track["index01"] = secs
                    elif idx_no == 0 and current_track["index00"] is None:
                        current_track["index00"] = secs

    # Attach album metadata and resolve start times.
    valid: list[dict] = []
    for tr in tracks:
        start = tr["index01"] if tr["index01"] is not None else tr["index00"]
        if start is None:
            continue
        valid.append(
            {
                **tr,
                "start": float(start),
                "album": album_meta["title"],
                "albumartist": album_meta["performer"],
                "date": album_meta["date"],
                "genre": album_meta["genre"],
            }
        )
    return valid


def _enrich_item(
    raw: dict,
    *,
    now: float,
    offline: bool,
    fingerprint: str = "",
    has_lrc_hint: bool | None = None,
    cue: bool | None = None,
    start: float | None = None,
) -> dict:
    item = dict(raw)
    if "genre" in item and isinstance(item["genre"], (list, tuple)):
        genre_val = " / ".join(str(x).strip() for x in item["genre"] if str(x).strip())
    else:
        genre_val = str(item.get("genre") or "").strip()
    item["genre"] = genre_val

    if "date" in item and item["date"]:
        item["date"] = _norm_date_text(str(item["date"]))
    else:
        item["date"] = ""

    item["year"] = _extract_year(item)

    fs = item.get("firstSeen")
    if isinstance(fs, (int, float)) and not isinstance(fs, bool) and fs > 0:
        item["firstSeen"] = float(fs / 1000.0 if fs > 1e12 else fs)
    else:
        item["firstSeen"] = float(now)

    item["offline"] = bool(offline)
    item["fingerprint"] = str(fingerprint or item.get("fingerprint") or "")
    item["cue"] = bool(item.get("cue", False) if cue is None else cue)
    item["start"] = float(item.get("start", 0.0) if start is None else start)
    item["dur"] = float(item.get("dur") or 0.0)

    if has_lrc_hint is not None:
        item["missingLyrics"] = not bool(has_lrc_hint)
    elif "missingLyrics" in item:
        item["missingLyrics"] = bool(item["missingLyrics"])
    elif "has_lrc" in item:
        item["missingLyrics"] = not bool(item["has_lrc"])
    else:
        item["missingLyrics"] = True

    item["duplicate"] = bool(item.get("duplicate", False))
    item["pinyin"] = pinyin_keywords(item)
    return item


def _mark_duplicates(items: list[dict]) -> None:
    for item in items:
        item["duplicate"] = False

    # 1. Exact content fingerprint duplicates.
    fp_groups: dict[str, list[int]] = {}
    for idx, item in enumerate(items):
        fp = item.get("fingerprint") or ""
        if fp:
            fp_groups.setdefault(fp, []).append(idx)
    for indices in fp_groups.values():
        if len(indices) >= 2:
            for idx in indices:
                items[idx]["duplicate"] = True

    # 2. Suspected recording duplicates: same normalized (name, artist) and close duration.
    rec_groups: dict[tuple[str, str], list[int]] = {}
    for idx, item in enumerate(items):
        n_name = _norm_alnum(str(item.get("name") or ""))
        raw_artist = str(item.get("artist") or "").strip()
        n_artist = _norm_alnum(raw_artist)
        if not n_name or not n_artist:
            continue
        if raw_artist == "未知歌手":
            n_album = _norm_alnum(str(item.get("album") or ""))
            if not n_album:
                continue
            key = (n_name, f"{n_artist}:{n_album}")
        else:
            key = (n_name, n_artist)
        rec_groups.setdefault(key, []).append(idx)

    for indices in rec_groups.values():
        if len(indices) < 2:
            continue
        for i in range(len(indices)):
            a = indices[i]
            dur_a = float(items[a].get("dur") or 0.0)
            for j in range(i + 1, len(indices)):
                b = indices[j]
                dur_b = float(items[b].get("dur") or 0.0)
                if dur_a <= 0 or dur_b <= 0 or abs(dur_a - dur_b) <= 3.0:
                    items[a]["duplicate"] = True
                    items[b]["duplicate"] = True


def _item_key(item: dict) -> tuple[str, float | None]:
    p = _norm_path(item.get("path") or "")
    if item.get("cue"):
        return (p, round(float(item.get("start") or 0.0), 3))
    return (p, None)


def scan(
    roots: Iterable[str | Path],
    old: Iterable[dict] | None,
    tags: Callable[[Path], dict] | None,
) -> list[dict]:
    """Scan music directories incrementally and return enriched song dictionaries."""
    now = float(time.time())
    tag_fn = tags if callable(tags) else _default_tags

    root_entries: list[tuple[Path, str, bool]] = []
    seen_roots: set[str] = set()
    for root in roots or ():
        r_path = Path(root)
        r_norm = _norm_path(r_path)
        if r_norm in seen_roots:
            continue
        seen_roots.add(r_norm)
        is_online = r_path.is_dir()
        root_entries.append((r_path, r_norm, is_online))

    online_roots = [r for r in root_entries if r[2]]
    offline_roots = [r for r in root_entries if not r[2]]

    old_list = [dict(x) for x in (old or ())]
    old_by_key: dict[tuple[str, float | None], dict] = {}
    old_file_fp_by_path: dict[tuple[str, int], str] = {}
    offline_items: list[dict] = []
    online_old_items: list[dict] = []

    for entry in old_list:
        raw_path = entry.get("path")
        if not raw_path:
            continue
        p_norm = _norm_path(raw_path)
        under_online = any(_is_under_root(p_norm, r_norm) for _, r_norm, _ in online_roots)
        under_offline = any(_is_under_root(p_norm, r_norm) for _, r_norm, _ in offline_roots)

        if under_offline and not under_online:
            offline_items.append(
                _enrich_item(
                    entry,
                    now=now,
                    offline=True,
                )
            )
            continue

        if under_online:
            online_old_items.append(entry)
            old_by_key[_item_key(entry)] = entry
            if not entry.get("cue") and entry.get("fingerprint") and entry.get("mtime") is not None:
                old_file_fp_by_path[(p_norm, int(entry["mtime"]))] = str(entry["fingerprint"])

    # Discover audio and cue files across all online roots without duplicates.
    audio_files: dict[str, Path] = {}
    cue_files: dict[str, Path] = {}
    for root_path, _, _ in online_roots:
        try:
            for dirpath, _, filenames in os.walk(root_path):
                dp = Path(dirpath)
                for fname in filenames:
                    fp = dp / fname
                    ext = fp.suffix.lower()
                    if ext == ".cue":
                        cue_files.setdefault(_norm_path(fp), fp)
                    elif ext in SUPPORTED:
                        audio_files.setdefault(_norm_path(fp), fp)
        except OSError:
            continue

    base_tags_cache: dict[str, dict] = {}
    file_fp_cache: dict[str, str] = {}

    def get_file_fp(path: Path, mtime_ns: int) -> str:
        p_norm = _norm_path(path)
        if p_norm in file_fp_cache:
            return file_fp_cache[p_norm]
        cached = old_file_fp_by_path.get((p_norm, int(mtime_ns)))
        if cached:
            file_fp_cache[p_norm] = cached
            return cached
        try:fp = _file_fingerprint(path)
        except OSError:return ""
        file_fp_cache[p_norm] = fp
        return fp

    def get_base_tags(path: Path, mtime_ns: int) -> dict | None:
        p_norm = _norm_path(path)
        if p_norm in base_tags_cache:
            return dict(base_tags_cache[p_norm])
        old_entry = old_by_key.get((p_norm, None))
        if old_entry and old_entry.get("mtime") == mtime_ns:
            data = dict(old_entry)
        else:
            try:
                raw = tag_fn(path)
                if not isinstance(raw, dict):
                    return None
                data = dict(raw)
            except Exception:
                return None
        data.setdefault("path", str(path))
        data.setdefault("fmt", path.suffix[1:].upper())
        data.setdefault("mtime", mtime_ns)
        base_tags_cache[p_norm] = dict(data)
        return data

    matched_old_keys: set[tuple[str, float | None]] = set()
    scanned_items: list[dict] = []
    new_items_indices: list[int] = []
    cue_covered_files: set[str] = set()

    # 1. Process CUE sheets first so whole-image files are not counted twice.
    for _, cue_path in sorted(cue_files.items()):
        parsed_tracks = _parse_cue_file(cue_path)
        if not parsed_tracks:
            continue
        try:
            cue_mtime = cue_path.stat().st_mtime_ns
        except OSError:
            continue

        by_file: dict[str, list[dict]] = {}
        for tr in parsed_tracks:
            by_file.setdefault(tr["file"], []).append(tr)

        for ref_file, group in by_file.items():
            audio_path = _resolve_cue_audio(cue_path.parent, ref_file, cue_path.stem)
            if audio_path is None:
                continue
            try:
                audio_mtime = audio_path.stat().st_mtime_ns
            except OSError:
                continue
            audio_norm = _norm_path(audio_path)
            combined_mtime = max(int(audio_mtime), int(cue_mtime))
            group.sort(key=lambda t: (t["start"], t["track"]))

            # Only call tag_fn / file hash when any CUE track is missing or stale.
            all_cached = all(
                (old_cue := old_by_key.get((audio_norm, round(float(tr["start"]), 3)))) is not None
                and old_cue.get("mtime") == combined_mtime
                and bool(old_cue.get("fingerprint"))
                for tr in group
            )
            if all_cached:
                base = {"fmt": audio_path.suffix[1:].upper(), "dur": 0.0}
                total_dur = 0.0
                file_fp = ""
            else:
                base = get_base_tags(audio_path, audio_mtime)
                if base is None:
                    continue
                total_dur = float(base.get("dur") or 0.0)
                file_fp = get_file_fp(audio_path, audio_mtime)

            cue_covered_files.add(audio_norm)

            for idx, tr in enumerate(group):
                start = float(tr["start"])
                key = (audio_norm, round(start, 3))
                old_cue = old_by_key.get(key)
                if old_cue and old_cue.get("mtime") == combined_mtime:
                    merged = dict(old_cue)
                    dur = float(merged.get("dur") or 0.0)
                    track_fp = str(merged.get("fingerprint") or _cue_track_fingerprint(file_fp, start, dur))
                    in_place = True
                else:
                    if idx + 1 < len(group):
                        dur = max(0.0, round(float(group[idx + 1]["start"]) - start, 3))
                    elif total_dur > 0:
                        dur = max(0.0, round(total_dur - start, 3))
                    else:
                        dur = 0.0
                    in_place = False
                    track_id = (
                        "l"
                        + hashlib.sha256(
                            f"{audio_path}#cue:{tr['track']}:{round(start, 3)}".encode("utf-8")
                        ).hexdigest()[:20]
                    )
                    merged = dict(base)
                    merged.update(
                        id=track_id,
                        name=tr["title"] or f"Track {tr['track']:02d}",
                        artist=tr["performer"] or tr["albumartist"] or base.get("artist") or "未知歌手",
                        album=tr["album"] or base.get("album") or cue_path.stem,
                        albumartist=tr["albumartist"] or base.get("albumartist") or "",
                        track=int(tr["track"]),
                        date=_norm_date_text(tr["date"]) if tr["date"] else base.get("date", ""),
                        genre=tr["genre"] or base.get("genre", ""),
                        dur=dur,
                        path=str(audio_path),
                        fmt=base.get("fmt") or audio_path.suffix[1:].upper(),
                        mtime=combined_mtime,
                    )
                    track_fp = _cue_track_fingerprint(file_fp, start, dur)
                has_lrc = bool(merged.get("has_lrc")) or _has_lyrics(
                    audio_path, is_cue=True, track_name=str(merged.get("name") or "")
                )
                enriched = _enrich_item(
                    merged,
                    now=now,
                    offline=False,
                    fingerprint=track_fp,
                    has_lrc_hint=has_lrc,
                    cue=True,
                    start=start,
                )
                out_idx = len(scanned_items)
                scanned_items.append(enriched)
                if in_place or key in old_by_key:
                    if key in old_by_key:
                        matched_old_keys.add(key)
                        if not in_place:
                            # Same path & start, modified mtime: keep original id/firstSeen.
                            enriched["id"] = old_by_key[key].get("id", enriched["id"])
                            if old_by_key[key].get("firstSeen"):
                                enriched["firstSeen"] = float(old_by_key[key]["firstSeen"])
                else:
                    new_items_indices.append(out_idx)

    # 2. Process standalone audio files (excluding CUE-covered whole-image files).
    for audio_norm, audio_path in sorted(audio_files.items()):
        if audio_norm in cue_covered_files:
            continue
        try:
            st = audio_path.stat()
        except OSError:
            continue
        mtime_ns = st.st_mtime_ns
        key = (audio_norm, None)
        old_entry = old_by_key.get(key)

        if old_entry and old_entry.get("mtime") == mtime_ns:
            raw_item = dict(old_entry)
            in_place = True
        else:
            in_place = False
            raw_item = get_base_tags(audio_path, mtime_ns)
            if raw_item is None:
                continue

        fp = get_file_fp(audio_path, mtime_ns)
        has_lrc = _has_lyrics(audio_path, is_cue=False)
        enriched = _enrich_item(
            raw_item,
            now=now,
            offline=False,
            fingerprint=fp,
            has_lrc_hint=has_lrc,
            cue=False,
            start=0.0,
        )
        out_idx = len(scanned_items)
        scanned_items.append(enriched)
        if in_place or old_entry is not None:
            matched_old_keys.add(key)
            if not in_place and old_entry is not None:
                enriched["id"] = old_entry.get("id", enriched["id"])
                if old_entry.get("firstSeen"):
                    enriched["firstSeen"] = float(old_entry["firstSeen"])
        else:
            new_items_indices.append(out_idx)

    # 3. Preserve id and firstSeen on moved files (fingerprint primary, metadata fallback).
    unmatched_old = [e for e in online_old_items if _item_key(e) not in matched_old_keys]
    old_by_fp: dict[str, list[dict]] = {}
    old_no_fp: dict[tuple[str, str, str, int, str], list[dict]] = {}
    for e in unmatched_old:
        efp = str(e.get("fingerprint") or "")
        if efp:
            old_by_fp.setdefault(efp, []).append(e)
        else:
            sig = (
                str(e.get("name") or "").casefold(),
                str(e.get("artist") or "").casefold(),
                str(e.get("album") or "").casefold(),
                round(float(e.get("dur") or 0.0)),
                str(e.get("fmt") or "").upper(),
            )
            old_no_fp.setdefault(sig, []).append(e)

    still_new: list[int] = []
    for idx in new_items_indices:
        item = scanned_items[idx]
        fp = item.get("fingerprint") or ""
        candidates = old_by_fp.get(fp)
        if candidates:
            old_match = candidates.pop(0)
            if old_match.get("id"):
                item["id"] = old_match["id"]
            if old_match.get("firstSeen"):
                item["firstSeen"] = float(old_match["firstSeen"])
        else:
            still_new.append(idx)

    for idx in still_new:
        item = scanned_items[idx]
        sig = (
            str(item.get("name") or "").casefold(),
            str(item.get("artist") or "").casefold(),
            str(item.get("album") or "").casefold(),
            round(float(item.get("dur") or 0.0)),
            str(item.get("fmt") or "").upper(),
        )
        candidates = old_no_fp.get(sig)
        if candidates and len(candidates) == 1:
            old_match = candidates.pop(0)
            if old_match.get("id"):
                item["id"] = old_match["id"]
            if old_match.get("firstSeen"):
                item["firstSeen"] = float(old_match["firstSeen"])

    all_items = scanned_items + offline_items
    _mark_duplicates(all_items)

    all_items.sort(
        key=lambda x: (
            str(x.get("name") or "").casefold(),
            str(x.get("path") or "").casefold(),
            float(x.get("start") or 0.0),
        )
    )
    return all_items


def _parse_year_spec(spec: str) -> tuple[int, int] | None:
    s = str(spec or "").strip().casefold()
    if not s:
        return None
    # Range e.g. 2000-2009 or 2000..2009
    m = re.fullmatch(r"(1[89]\d{2}|20\d{2})\s*(?:-|~|\.\.)\s*(1[89]\d{2}|20\d{2})", s)
    if m:
        lo, hi = int(m.group(1)), int(m.group(2))
        return (min(lo, hi), max(lo, hi))
    # 4-digit decade e.g. 2000s, 2000年代
    m = re.fullmatch(r"(1[89]\d0|20\d0)\s*(?:s|年代)", s)
    if m:
        start = int(m.group(1))
        return (start, start + 9)
    # 2-digit decade e.g. 90s, 90年代, 00s, 00年代
    m = re.fullmatch(r"(\d0)\s*(?:s|年代)", s)
    if m:
        d = int(m.group(1))
        base = 2000 + d if d <= 20 else 1900 + d
        return (base, base + 9)
    # Exact 4-digit year e.g. 2023
    m = re.fullmatch(r"(1[89]\d{2}|20\d{2})", s)
    if m:
        y = int(m.group(1))
        return (y, y)
    return None


def _expand_genre_targets(target: str) -> set[str]:
    norm = _norm_genre_key(target)
    if not norm:
        return set()
    canon_roots = _ALIAS_TO_CANONICAL.get(norm)
    if not canon_roots:
        return {norm}
    expanded_canons: set[str] = set()
    stack = list(canon_roots)
    while stack:
        c = stack.pop()
        if c in expanded_canons:
            continue
        expanded_canons.add(c)
        stack.extend(_GENRE_CHILDREN.get(c, ()))
    accepted: set[str] = set()
    for c in expanded_canons:
        accepted.add(_norm_genre_key(c))
        for alias in _GENRE_ALIASES.get(c, ()):
            accepted.add(_norm_genre_key(alias))
    return accepted


def _match_genre(item_genre: str, filter_val: str) -> bool:
    if not filter_val:
        return bool(str(item_genre or "").strip())
    if not item_genre:
        return False
    accepted = _expand_genre_targets(filter_val)
    raw_parts = [p.strip() for p in re.split(r"[/,;、|]+", str(item_genre)) if p.strip()]
    for part in raw_parts:
        part_norm = _norm_genre_key(part)
        if part_norm in accepted:
            return True
        for acc in accepted:
            if len(acc) >= 2 and acc in part_norm:
                return True
    return False


def _match_folder(item_path: str, filter_val: str) -> bool:
    if not item_path:
        return False
    parent_norm = str(Path(item_path).parent).replace("\\", "/").rstrip("/").casefold()
    if not filter_val:
        return bool(parent_norm)
    val_norm = str(filter_val).strip().replace("\\", "/").rstrip("/").casefold()
    if not val_norm:
        return bool(parent_norm)
    if parent_norm == val_norm or parent_norm.startswith(val_norm + "/"):
        return True
    segments = [seg for seg in parent_norm.split("/") if seg]
    return val_norm in segments or val_norm in parent_norm


def _is_lossless(item: dict) -> bool:
    if item.get("lossless") is True:
        return True
    return str(item.get("fmt") or "").strip().upper() in LOSSLESS_FORMATS


def _is_missing_lyrics(item: dict) -> bool:
    if "missingLyrics" in item:
        return bool(item["missingLyrics"])
    if "has_lrc" in item:
        return not bool(item["has_lrc"])
    return True


def _match_keyword(item: dict, kw: str) -> bool:
    kw_nfkc = unicodedata.normalize("NFKC", kw).strip()
    if not kw_nfkc:
        return True
    kw_cf = _to_simplified(kw_nfkc).casefold()
    kw_raw_cf = kw_nfkc.casefold()
    kw_alnum = _norm_alnum(kw_nfkc)

    fields = [
        str(item.get("name") or ""),
        str(item.get("artist") or ""),
        str(item.get("album") or ""),
        str(item.get("albumartist") or ""),
        str(item.get("genre") or ""),
        str(item.get("fmt") or ""),
        str(item.get("path") or ""),
    ]
    for f in fields:
        if not f:
            continue
        f_nfkc = unicodedata.normalize("NFKC", f)
        if kw_raw_cf in f_nfkc.casefold() or kw_cf in _to_simplified(f_nfkc).casefold():
            return True
        if kw_alnum and kw_alnum in _norm_alnum(f_nfkc):
            return True

    py_str = str(item.get("pinyin") or "")
    if not py_str:
        py_str = pinyin_keywords(item)
    py_tokens = py_str.split()
    if kw_alnum and any(kw_alnum in tok for tok in py_tokens):
        return True
    if any(kw_raw_cf in tok for tok in py_tokens):
        return True
    return False


def _tokenize_filter(filterstr: str) -> list[str]:
    text = str(filterstr or "").strip()
    if not text:
        return []
    tokens: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    in_token = False

    for ch in text:
        if quote is not None:
            if ch == quote:
                quote = None
            else:
                buf.append(ch)
            continue
        if ch in ('"', "'"):
            quote = ch
            in_token = True
            continue
        if ch.isspace():
            if in_token:
                tokens.append("".join(buf))
                buf.clear()
                in_token = False
            continue
        buf.append(ch)
        in_token = True

    if in_token:
        tokens.append("".join(buf))
    return tokens


_KEYED_PREFIXES = {
    "文件夹": "folder",
    "folder": "folder",
    "dir": "folder",
    "path": "folder",
    "年代": "year",
    "year": "year",
    "decade": "year",
    "流派": "genre",
    "genre": "genre",
    "最近新增": "recent",
    "recent": "recent",
}

_FLAG_ALIASES = {
    "无损": "lossless",
    "无损音质": "lossless",
    "lossless": "lossless",
    "有损": "lossy",
    "lossy": "lossy",
    "缺歌词": "missing_lyrics",
    "无歌词": "missing_lyrics",
    "missing": "missing_lyrics",
    "missinglyrics": "missing_lyrics",
    "missing_lyrics": "missing_lyrics",
    "重复": "duplicate",
    "duplicate": "duplicate",
    "dup": "duplicate",
    "最近新增": "recent",
    "最近": "recent",
    "recent": "recent",
    "离线": "offline",
    "offline": "offline",
    "在线": "online",
    "online": "online",
    "全部": "all",
    "全部音乐": "all",
    "all": "all",
}


def query(items: Iterable[dict], filterstr: str | None) -> list[dict]:
    """Filter song dictionaries by user filter tokens and keywords without mutating originals."""
    item_list = list(items or ())
    tokens = _tokenize_filter(filterstr or "")
    if not tokens:
        return [dict(item) for item in item_list]

    predicates: list[Callable[[dict], bool]] = []
    now = float(time.time())
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        tok_cf = tok.strip().casefold()

        # Check key:value or key=value (split on first ':' or '=' to preserve Windows drive letters).
        kv_match = re.match(r"^([^:=]+?)[:=](.*)$", tok)
        if kv_match:
            k_raw = kv_match.group(1).strip().casefold()
            v_raw = kv_match.group(2).strip()
            mapped = _KEYED_PREFIXES.get(k_raw)
            if mapped == "folder":
                predicates.append(lambda it, v=v_raw: _match_folder(str(it.get("path") or ""), v))
                i += 1
                continue
            if mapped == "year":
                yr_range = _parse_year_spec(v_raw)
                if yr_range is not None:
                    lo, hi = yr_range
                    predicates.append(lambda it, a=lo, b=hi: a <= _extract_year(it) <= b)
                elif not v_raw:
                    predicates.append(lambda it: _extract_year(it) > 0)
                else:
                    predicates.append(lambda _it: False)
                i += 1
                continue
            if mapped == "genre":
                predicates.append(lambda it, v=v_raw: _match_genre(str(it.get("genre") or ""), v))
                i += 1
                continue
            if mapped == "recent":
                m_days = re.fullmatch(r"(\d+)d?", v_raw.casefold())
                days = int(m_days.group(1)) if m_days else RECENT_DEFAULT_DAYS
                cutoff = now - days * 86400.0
                predicates.append(
                    lambda it, c=cutoff: (
                        isinstance(it.get("firstSeen"), (int, float))
                        and not isinstance(it.get("firstSeen"), bool)
                        and float(it["firstSeen"]) > 0
                        and (
                            float(it["firstSeen"]) / 1000.0
                            if float(it["firstSeen"]) > 1e12
                            else float(it["firstSeen"])
                        )
                        >= c
                    )
                )
                i += 1
                continue

        # Space-separated "年代 2000s" / "流派 摇滚" / "文件夹 /path".
        if tok_cf in ("年代", "year", "decade"):
            if i + 1 < len(tokens):
                yr_range = _parse_year_spec(tokens[i + 1])
                if yr_range is not None:
                    lo, hi = yr_range
                    predicates.append(lambda it, a=lo, b=hi: a <= _extract_year(it) <= b)
                    i += 2
                    continue
            predicates.append(lambda it: _extract_year(it) > 0)
            i += 1
            continue

        if tok_cf in ("流派", "genre"):
            if i + 1 < len(tokens) and tokens[i + 1].casefold() not in _FLAG_ALIASES:
                val = tokens[i + 1]
                predicates.append(lambda it, v=val: _match_genre(str(it.get("genre") or ""), v))
                i += 2
            else:
                predicates.append(lambda it: bool(str(it.get("genre") or "").strip()))
                i += 1
            continue

        if tok_cf in ("文件夹", "folder", "dir"):
            if i + 1 < len(tokens) and (
                "/" in tokens[i + 1] or "\\" in tokens[i + 1] or ":" in tokens[i + 1]
            ):
                val = tokens[i + 1]
                predicates.append(lambda it, v=val: _match_folder(str(it.get("path") or ""), v))
                i += 2
            else:
                predicates.append(lambda it: bool(str(it.get("path") or "").strip()))
                i += 1
            continue

        # Standalone flag tokens.
        flag = _FLAG_ALIASES.get(tok_cf)
        if flag == "all":
            i += 1
            continue
        if flag == "lossless":
            predicates.append(_is_lossless)
            i += 1
            continue
        if flag == "lossy":
            predicates.append(lambda it: not _is_lossless(it))
            i += 1
            continue
        if flag == "missing_lyrics":
            predicates.append(_is_missing_lyrics)
            i += 1
            continue
        if flag == "duplicate":
            predicates.append(lambda it: bool(it.get("duplicate")))
            i += 1
            continue
        if flag == "offline":
            predicates.append(lambda it: bool(it.get("offline")))
            i += 1
            continue
        if flag == "online":
            predicates.append(lambda it: not bool(it.get("offline")))
            i += 1
            continue
        if flag == "recent":
            cutoff = now - RECENT_DEFAULT_DAYS * 86400.0
            predicates.append(
                lambda it, c=cutoff: (
                    isinstance(it.get("firstSeen"), (int, float))
                    and not isinstance(it.get("firstSeen"), bool)
                    and float(it["firstSeen"]) > 0
                    and (
                        float(it["firstSeen"]) / 1000.0
                        if float(it["firstSeen"]) > 1e12
                        else float(it["firstSeen"])
                    )
                    >= c
                )
            )
            i += 1
            continue

        # Standalone decade token like 2000s / 90年代 / 2010-2020.
        if re.fullmatch(r"(?:\d{2,4}\s*(?:s|年代)|(?:1[89]\d{2}|20\d{2})\s*(?:-|~|\.\.)\s*(?:1[89]\d{2}|20\d{2}))", tok_cf):
            yr_range = _parse_year_spec(tok_cf)
            if yr_range is not None:
                lo, hi = yr_range
                predicates.append(lambda it, a=lo, b=hi: a <= _extract_year(it) <= b)
                i += 1
                continue

        # Plain keyword.
        predicates.append(lambda it, k=tok: _match_keyword(it, k))
        i += 1

    return [dict(item) for item in item_list if all(pred(item) for pred in predicates)]
