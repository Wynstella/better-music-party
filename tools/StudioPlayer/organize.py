"""Native broker extension for offline library organization (tasks 18-26, 33)."""

from __future__ import annotations

import copy as _copy
import math as _math
import re as _re
import time as _time
from pathlib import Path as _Path

import indexer as _indexer

_ALLOWED_TAG_FIELDS = ("name", "artist", "album", "date", "genre")
_ERA_CYCLE = ["", "2020s", "2010s", "2000s", "90s", "80s"]
_GROUP_MODES = ["artist", "album", "genre", "year", "folder", "fmt"]
_GROUP_LABELS = {
    "artist": "歌手",
    "album": "专辑",
    "genre": "流派",
    "year": "年代",
    "folder": "目录",
    "fmt": "格式",
}
_RECENT_TABS = ["recent", "pending", "incomplete"]
_RECENT_TAB_LABELS = {
    "recent": "最近入库",
    "pending": "待匹配",
    "incomplete": "缺资料",
}
_DEFAULT_SAVED_QUERIES = [
    {"name": "无损未听", "query": "无损 未听", "group_by": "artist"},
    {"name": "红心收藏", "query": "已红心", "group_by": "genre"},
    {"name": "缺词待补", "query": "缺歌词 本地", "group_by": "album"},
    {"name": "近七天新曲", "query": "最近新增", "group_by": "year"},
]
_VERSION_SUFFIX_RE = _re.compile(
    r"\s*(?:"
    r"\((?:live|acoustic|remix|remaster(?:ed)?(?:\s*\d{4})?|edit|radio\s*edit|demo|instrumental|"
    r"explicit|clean|deluxe|ver\.?|version|mono|stereo|现场版?|纯音乐|伴奏|重制版?)[^)]*\)"
    r"|\[(?:live|acoustic|remix|remaster(?:ed)?(?:\s*\d{4})?|demo|instrumental|现场版?|伴奏)[^\]]*\]"
    r"|（(?:现场版?|伴奏|纯音乐|重制版?|翻唱|试听版?)[^）]*）"
    r"|【(?:现场版?|伴奏|重制版?)[^】]*】"
    r"|\s+-\s+(?:live|acoustic|remix|remaster(?:ed)?(?:\s*\d{4})?|instrumental|demo).*$"
    r")\s*$",
    _re.I,
)
_EDITION_SUFFIX_RE = _re.compile(
    r"\s*(?:"
    r"\((?:[^)]*(?:deluxe|expanded|special|anniversary|collector|limited|remaster(?:ed)?|"
    r"edition|version|legacy|super|platinum|bonus|explicit|clean|disc\s*\d+|cd\s*\d+|"
    r"豪华|典藏|纪念|限量|重制|精选|加长|特别|双碟)[^)]*)\)"
    r"|\[(?:[^\]]*(?:deluxe|expanded|special|anniversary|remaster(?:ed)?|edition|disc\s*\d+|cd\s*\d+|"
    r"豪华|典藏|纪念|重制)[^\]]*)\]"
    r"|（(?:[^）]*(?:豪华|典藏|纪念|限量|重制|精选|加长|特别|版)[^）]*)）"
    r"|【(?:[^】]*(?:豪华|典藏|纪念|重制|精选|版)[^】]*)】"
    r")\s*$",
    _re.I,
)
_DISC_FOLDER_RE = _re.compile(r"^(?:cd|disc|disk)[\s_-]*\d+$", _re.I)


def _state(studio) -> dict:
    db = getattr(studio, "db", None)
    if not isinstance(db, dict):
        return {}
    st = db.setdefault("organize", {})
    st.setdefault("path_history", {})
    st.setdefault("preferred_versions", {})
    st.setdefault("preferred_duplicates", {})
    st.setdefault("preferred_editions", {})
    st.setdefault("genre_aliases", {})
    st.setdefault("genre_hierarchy", {})
    st.setdefault("genre_undo", [])
    st.setdefault("genre_era", "")
    st.setdefault("genre_cursor", 0)
    st.setdefault("genre_child_cursor", -1)
    st.setdefault("tag_undo", [])
    st.setdefault("query_undo", [])
    if not st.get("saved_queries"):
        st["saved_queries"] = _copy.deepcopy(_DEFAULT_SAVED_QUERIES)
    st.setdefault("query_cursor", 0)
    st.setdefault("active_query", st["saved_queries"][0]["query"] if st["saved_queries"] else "")
    st.setdefault("group_by", st["saved_queries"][0]["group_by"] if st["saved_queries"] else "artist")
    st.setdefault("smart_group_cursor", 0)
    st.setdefault("ver_cursor", 0)
    st.setdefault("dup_cursor", 0)
    st.setdefault("dup_item_cursor", 0)
    st.setdefault("recent_tab", "recent")
    st.setdefault("recent_cursor", 0)
    st.setdefault("ed_album_cursor", 0)
    st.setdefault("ed_pick_cursor", 0)
    st.setdefault("rec_cursor", 0)
    st.setdefault("selection", [])
    st.setdefault("selection_reason", "")
    return st


def _songs_map(studio) -> dict[str, dict]:
    return getattr(studio.e, "songs", None) or {}


def _library_ids(studio) -> list[str]:
    songs = _songs_map(studio)
    lib = getattr(studio.e, "library", None)
    if isinstance(lib, list) and lib:
        seen = set()
        out = []
        for sid in lib:
            if sid in songs and sid not in seen:
                seen.add(sid)
                out.append(sid)
        return out
    return [sid for sid, item in songs.items() if sid.startswith("l") or "path" in item]


def _all_ids(studio) -> list[str]:
    songs = _songs_map(studio)
    lib = _library_ids(studio)
    seen = set(lib)
    out = list(lib)
    for sid in songs:
        if sid not in seen:
            seen.add(sid)
            out.append(sid)
    return out


def _effective_song(studio, sid: str) -> dict:
    songs = _songs_map(studio)
    raw = songs.get(sid) or {}
    item = dict(raw)
    item.setdefault("id", sid)
    tags = (getattr(studio, "db", {}) or {}).get("tags", {}).get(sid, {})
    if isinstance(tags, dict):
        for field in _ALLOWED_TAG_FIELDS:
            val = tags.get(field)
            if isinstance(val, str) and val.strip():
                item[field] = val.strip()
    item["year"] = _indexer._extract_year(item)
    return item


def _primary_artist(item: dict) -> str:
    artist = str(item.get("artist") or "").strip()
    if not artist:
        return "未知歌手"
    people = [s.strip() for s in _re.split(r"\s+(?:/|&|×|feat\.?|with|x)\s+|、", artist, flags=_re.I) if s.strip()]
    return people[0] if people else artist


def _norm_key(text: str) -> str:
    return _indexer._norm_alnum(str(text or ""))


def _strip_version_name(name: str) -> str:
    cur = str(name or "").strip()
    for _ in range(3):
        nxt = _VERSION_SUFFIX_RE.sub("", cur).strip()
        if nxt == cur or not nxt:
            break
        cur = nxt
    return cur or str(name or "").strip()


def _strip_edition_album(album: str) -> str:
    cur = str(album or "").strip()
    for _ in range(3):
        nxt = _EDITION_SUFFIX_RE.sub("", cur).strip()
        if nxt == cur or not nxt:
            break
        cur = nxt
    return cur or str(album or "").strip()


def _source_label(item: dict) -> str:
    sid = str(item.get("id") or "")
    if item.get("offline"):
        return "离线盘"
    if item.get("cue"):
        return "CUE"
    if item.get("radio"):
        return "电台"
    if "path" in item or sid.startswith("l"):
        return "本机"
    return "网易云"


def _is_lossless(item: dict) -> bool:
    return _indexer._is_lossless(item)


def _is_missing_lyrics(item: dict) -> bool:
    return _indexer._is_missing_lyrics(item)


def _quality_rank(studio, item: dict) -> tuple:
    sid = item.get("id", "")
    ratings = (getattr(studio, "db", {}) or {}).get("ratings", {})
    return (
        1 if not item.get("offline") else 0,
        1 if ("path" in item or str(sid).startswith("l")) else 0,
        1 if _is_lossless(item) else 0,
        int(item.get("rate") or 0),
        1 if not _is_missing_lyrics(item) else 0,
        1 if not item.get("cue") else 0,
        float(ratings.get(sid, 0) or 0),
        float(item.get("dur") or 0.0),
    )


def _diary_stats(studio) -> tuple[dict[str, int], dict[str, int], dict[str, int]]:
    e = studio.e
    play_counts = dict(getattr(e, "play_counts", {}) or {})
    skips: dict[str, int] = {}
    completes: dict[str, int] = {}
    diary = getattr(e, "diary", None)
    days = getattr(diary, "days", {}) if diary else {}
    if isinstance(days, dict):
        diary_counts: dict[str, int] = {}
        for entries in days.values():
            if not isinstance(entries, dict):
                continue
            for sid, row_val in entries.items():
                if not isinstance(row_val, list) or len(row_val) < 4:
                    continue
                extra = row_val[3]
                if not isinstance(extra, dict):
                    continue
                cnt = int(extra.get("count") or 0)
                if cnt > 0:
                    diary_counts[sid] = diary_counts.get(sid, 0) + cnt
                sk = int(extra.get("skip") or 0)
                if sk > 0:
                    skips[sid] = skips.get(sid, 0) + sk
                comp = int(extra.get("complete") or 0)
                if comp > 0:
                    completes[sid] = completes.get(sid, 0) + comp
        for sid, cnt in diary_counts.items():
            play_counts[sid] = max(int(play_counts.get(sid, 0) or 0), cnt)
    return play_counts, skips, completes


def _is_played(studio, sid: str, play_counts: dict[str, int] | None = None) -> bool:
    counts = play_counts if play_counts is not None else _diary_stats(studio)[0]
    return int(counts.get(sid, 0) or 0) > 0


def _is_liked(studio, sid: str) -> bool:
    e = studio.e
    liked = getattr(e, "liked", set()) or set()
    favs = getattr(e, "favorites", []) or []
    bindings = (getattr(studio, "db", {}) or {}).get("bindings", {}) or {}
    bound = bindings.get(sid)
    return sid in liked or sid in favs or (bool(bound) and bound in liked)


def _sync_path_history(studio) -> int:
    st = _state(studio)
    history = st.setdefault("path_history", {})
    songs = _songs_map(studio)
    changed = 0
    for sid in _library_ids(studio):
        item = songs.get(sid) or {}
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        fp = str(item.get("fingerprint") or "").strip()
        hist_key = f"fp:{fp}" if fp else f"id:{sid}"
        rec = history.get(hist_key)
        if not isinstance(rec, dict):
            history[hist_key] = {"current": path, "previous": [], "name": item.get("name", "")}
            continue
        cur = str(rec.get("current") or "")
        if cur and cur != path:
            prev = list(rec.get("previous") or [])
            if cur not in prev:
                prev.insert(0, cur)
            rec["previous"] = prev[:8]
            rec["current"] = path
            rec["name"] = item.get("name", rec.get("name", ""))
            changed += 1
        elif not cur:
            rec["current"] = path
    return changed


def _path_diff_text(old_path: str, new_path: str) -> str:
    if not old_path or not new_path or old_path == new_path:
        return ""
    p_old = _Path(old_path)
    p_new = _Path(new_path)
    if p_old.name == p_new.name:
        return f"目录迁移: {p_old.parent.name or str(p_old.parent)} → {p_new.parent.name or str(p_new.parent)}"
    return f"路径变更: {p_old.name} → {p_new.name}"


def _metadata_diffs(studio, sid: str, other_id: str | None = None) -> list[dict]:
    songs = _songs_map(studio)
    raw = songs.get(sid) or {}
    db = getattr(studio, "db", {}) or {}
    diffs: list[dict] = []
    if other_id and other_id in songs:
        other = _effective_song(studio, other_id)
        eff = _effective_song(studio, sid)
        for field in ("name", "artist", "album", "date", "genre", "fmt"):
            a = str(eff.get(field) or "")
            b = str(other.get(field) or "")
            if a != b and (a or b):
                diffs.append({"sid": sid, "other": other_id, "field": field, "old": a, "new": b, "source": "版本差异"})
        da = float(eff.get("dur") or 0.0)
        db_val = float(other.get("dur") or 0.0)
        if abs(da - db_val) > 0.5:
            diffs.append({"sid": sid, "other": other_id, "field": "dur", "old": f"{da:.1f}s", "new": f"{db_val:.1f}s", "source": "版本差异"})
        return diffs

    tag_override = (db.get("tags") or {}).get(sid, {})
    if isinstance(tag_override, dict):
        for field in _ALLOWED_TAG_FIELDS:
            if field in tag_override and str(tag_override[field]) != str(raw.get(field) or ""):
                diffs.append(
                    {
                        "sid": sid,
                        "field": field,
                        "old": str(raw.get(field) or ""),
                        "new": str(tag_override[field]),
                        "source": "缓存覆盖",
                    }
                )
    sug = (db.get("suggestions") or {}).get(sid, {})
    if isinstance(sug, dict):
        eff = _effective_song(studio, sid)
        for field in _ALLOWED_TAG_FIELDS:
            val = sug.get(field)
            if isinstance(val, str) and val.strip() and val.strip() != str(eff.get(field) or ""):
                diffs.append(
                    {
                        "sid": sid,
                        "field": field,
                        "old": str(eff.get(field) or ""),
                        "new": val.strip(),
                        "source": "待应用建议",
                    }
                )
        if sug.get("cover") and sug.get("cover") != raw.get("cover"):
            diffs.append({"sid": sid, "field": "cover", "old": str(raw.get("cover") or ""), "new": str(sug["cover"]), "source": "封面建议"})
    return diffs


def _build_version_groups(studio) -> list[dict]:
    st = _state(studio)
    db = getattr(studio, "db", {}) or {}
    songs = _songs_map(studio)
    ids = _all_ids(studio)
    if not ids:
        return []

    parent = {sid: sid for sid in ids}
    reasons: dict[tuple[str, str], set[str]] = {}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str, label: str) -> None:
        if a not in parent or b not in parent or a == b:
            return
        pair = (min(a, b), max(a, b))
        reasons.setdefault(pair, set()).add(label)
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    eff_map = {sid: _effective_song(studio, sid) for sid in ids}

    # 1. Content fingerprint links
    by_fp: dict[str, list[str]] = {}
    for sid in ids:
        fp = str(eff_map[sid].get("fingerprint") or "").strip()
        if fp:
            by_fp.setdefault(fp, []).append(sid)
    for group in by_fp.values():
        for other in group[1:]:
            union(group[0], other, "指纹相同")

    # 2. Confirmed recording bindings
    bindings = db.get("bindings", {}) or {}
    by_cloud: dict[str, list[str]] = {}
    for local_id, cloud_id in bindings.items():
        if local_id in parent and cloud_id in parent:
            union(local_id, cloud_id, "录音绑定")
        if local_id in parent and isinstance(cloud_id, str) and cloud_id:
            by_cloud.setdefault(cloud_id, []).append(local_id)
    for group in by_cloud.values():
        for other in group[1:]:
            union(group[0], other, "同云端绑定")

    # 3. Same recording signature (normalized title + artist, close duration)
    by_rec: dict[tuple[str, str], list[str]] = {}
    for sid in ids:
        it = eff_map[sid]
        n_name = _norm_key(it.get("name", ""))
        n_artist = _norm_key(it.get("artist", ""))
        if n_name and n_artist:
            by_rec.setdefault((n_name, n_artist), []).append(sid)
    for group in by_rec.values():
        for i in range(len(group)):
            a = eff_map[group[i]]
            da = float(a.get("dur") or 0.0)
            for j in range(i + 1, len(group)):
                b = eff_map[group[j]]
                db_val = float(b.get("dur") or 0.0)
                if da <= 0 or db_val <= 0 or abs(da - db_val) <= 3.5:
                    union(group[i], group[j], "同名录音")

    # 4. Alternate versions (Live / Remix / Remastered / Acoustic)
    by_base: dict[tuple[str, str], list[str]] = {}
    for sid in ids:
        it = eff_map[sid]
        base_name = _norm_key(_strip_version_name(it.get("name", "")))
        prim_artist = _norm_key(_primary_artist(it))
        if base_name and prim_artist:
            by_base.setdefault((base_name, prim_artist), []).append(sid)
    for group in by_base.values():
        for other in group[1:]:
            union(group[0], other, "不同版本")

    comps: dict[str, list[str]] = {}
    for sid in ids:
        comps.setdefault(find(sid), []).append(sid)

    path_history = st.get("path_history", {}) or {}
    groups: list[dict] = []
    for members in comps.values():
        rel_labels: set[str] = set()
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                pair = (min(members[i], members[j]), max(members[i], members[j]))
                rel_labels.update(reasons.get(pair, set()))

        path_diffs: list[str] = []
        meta_diffs: list[dict] = []
        for sid in members:
            it = eff_map[sid]
            fp = str(it.get("fingerprint") or "").strip()
            cur_path = str(it.get("path") or "").strip()
            for hk in (f"fp:{fp}" if fp else "", f"id:{sid}"):
                if not hk:
                    continue
                rec = path_history.get(hk)
                if isinstance(rec, dict) and rec.get("previous") and cur_path:
                    diff_msg = _path_diff_text(rec["previous"][0], cur_path)
                    if diff_msg:
                        rel_labels.add("路径迁移")
                        path_diffs.append(diff_msg)
            s_diffs = _metadata_diffs(studio, sid)
            if s_diffs:
                rel_labels.add("资料待核")
                meta_diffs.extend(s_diffs)

        if len(members) < 2 and not path_diffs and not meta_diffs:
            continue

        members.sort(key=lambda s: _quality_rank(studio, eff_map[s]), reverse=True)
        head = eff_map[members[0]]
        gkey = f"{_norm_key(_strip_version_name(head.get('name', '')))}|{_norm_key(_primary_artist(head))}"
        pref = st.get("preferred_versions", {}).get(gkey)
        if pref in members:
            members.remove(pref)
            members.insert(0, pref)

        if len(members) >= 2:
            anchor = members[0]
            for other in members[1:]:
                p1 = str(eff_map[anchor].get("path") or "")
                p2 = str(eff_map[other].get("path") or "")
                if p1 and p2 and p1 != p2:
                    msg = _path_diff_text(p2, p1)
                    if msg and msg not in path_diffs:
                        path_diffs.append(msg)
                meta_diffs.extend(_metadata_diffs(studio, anchor, other))

        groups.append(
            {
                "key": gkey,
                "title": _strip_version_name(head.get("name", "")) or "未命名",
                "artist": _primary_artist(head),
                "ids": members,
                "preferred": pref if pref in members else members[0],
                "relations": sorted(rel_labels) or ["版本关联"],
                "path_diffs": path_diffs,
                "meta_diffs": meta_diffs,
            }
        )

    groups.sort(key=lambda g: (-len(g["ids"]), -len(g["meta_diffs"]), g["title"].casefold()))
    return groups


def _build_duplicate_groups(studio) -> list[dict]:
    st = _state(studio)
    db = getattr(studio, "db", {}) or {}
    ids = _all_ids(studio)
    if not ids:
        return []
    eff_map = {sid: _effective_song(studio, sid) for sid in ids}

    parent = {sid: sid for sid in ids}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    # 1. Exact content fingerprint
    by_fp: dict[str, list[str]] = {}
    for sid in ids:
        fp = str(eff_map[sid].get("fingerprint") or "").strip()
        if fp:
            by_fp.setdefault(fp, []).append(sid)
    for grp in by_fp.values():
        if len(grp) >= 2:
            for other in grp[1:]:
                union(grp[0], other)

    # 2. Suspected recording duplicates (same normalized name & artist, duration <= 3.0s)
    by_rec: dict[tuple[str, str], list[str]] = {}
    for sid in ids:
        it = eff_map[sid]
        n_name = _norm_key(it.get("name", ""))
        raw_artist = str(it.get("artist") or "").strip()
        n_artist = _norm_key(raw_artist)
        if not n_name or not n_artist:
            continue
        if raw_artist == "未知歌手":
            n_album = _norm_key(it.get("album", ""))
            if not n_album:
                continue
            key = (n_name, f"{n_artist}:{n_album}")
        else:
            key = (n_name, n_artist)
        by_rec.setdefault(key, []).append(sid)
    for grp in by_rec.values():
        if len(grp) < 2:
            continue
        for i in range(len(grp)):
            da = float(eff_map[grp[i]].get("dur") or 0.0)
            for j in range(i + 1, len(grp)):
                db_val = float(eff_map[grp[j]].get("dur") or 0.0)
                if da <= 0 or db_val <= 0 or abs(da - db_val) <= 3.0:
                    union(grp[i], grp[j])

    # 3. Link bound local<->cloud pairs ONLY if they belong to a local duplicate group or same recording
    bindings = db.get("bindings", {}) or {}
    for lid, wid in bindings.items():
        if lid in parent and wid in parent:
            a, b = eff_map[lid], eff_map[wid]
            if _norm_key(a.get("name", "")) == _norm_key(b.get("name", "")):
                union(lid, wid)

    comps: dict[str, list[str]] = {}
    for sid in ids:
        comps.setdefault(find(sid), []).append(sid)

    groups: list[dict] = []
    for members in comps.values():
        if len(members) < 2:
            continue
        members.sort(key=lambda s: _quality_rank(studio, eff_map[s]), reverse=True)
        head = eff_map[members[0]]
        gkey = f"{_norm_key(head.get('name', ''))}|{_norm_key(head.get('artist', ''))}"
        pref = st.get("preferred_duplicates", {}).get(gkey)
        if pref not in members:
            pref = members[0]

        formats = sorted({str(eff_map[s].get("fmt") or "未知").upper() for s in members})
        sources = sorted({_source_label(eff_map[s]) for s in members})
        durs = [float(eff_map[s].get("dur") or 0.0) for s in members if float(eff_map[s].get("dur") or 0.0) > 0]
        dur_delta = round(max(durs) - min(durs), 2) if len(durs) >= 2 else 0.0

        tag_diffs: dict[str, list[str]] = {}
        for field in ("album", "date", "genre", "artist"):
            vals = sorted({str(eff_map[s].get(field) or "空") for s in members})
            if len(vals) > 1:
                tag_diffs[field] = vals
        lyr_states = sorted({"缺词" if _is_missing_lyrics(eff_map[s]) else "有词" for s in members})
        if len(lyr_states) > 1:
            tag_diffs["lyrics"] = lyr_states

        groups.append(
            {
                "key": gkey,
                "name": str(head.get("name") or "未命名"),
                "artist": str(head.get("artist") or "未知歌手"),
                "ids": members,
                "preferred": pref,
                "formats": formats,
                "sources": sources,
                "dur_delta": dur_delta,
                "tag_diffs": tag_diffs,
            }
        )

    groups.sort(key=lambda g: (-len(g["ids"]), g["name"].casefold()))
    return groups


def _genre_parts(raw: str) -> list[str]:
    return [p.strip() for p in _re.split(r"[/,;、|]+", str(raw or "")) if p.strip()]


def _resolve_genre_to_canonicals(studio, raw_part: str) -> set[str]:
    st = _state(studio)
    norm = _indexer._norm_genre_key(raw_part)
    if not norm:
        return set()
    aliases = st.get("genre_aliases", {}) or {}
    if norm in aliases:
        target = _indexer._norm_genre_key(aliases[norm])
        return set(_indexer._ALIAS_TO_CANONICAL.get(target, {target}))
    if norm in _indexer._ALIAS_TO_CANONICAL:
        return set(_indexer._ALIAS_TO_CANONICAL[norm])
    return {norm}


def _merged_hierarchy(studio) -> dict[str, set[str]]:
    st = _state(studio)
    tree: dict[str, set[str]] = {k: set(v) for k, v in _indexer._GENRE_CHILDREN.items()}
    custom = st.get("genre_hierarchy", {}) or {}
    for parent, children in custom.items():
        p_norm = _indexer._norm_genre_key(parent)
        if not p_norm or not isinstance(children, (list, set, tuple)):
            continue
        bucket = tree.setdefault(p_norm, set())
        for ch in children:
            c_norm = _indexer._norm_genre_key(ch)
            if c_norm and c_norm != p_norm:
                bucket.add(c_norm)
    return tree


def _expand_genre_tree(studio, canonical: str) -> set[str]:
    tree = _merged_hierarchy(studio)
    roots = _resolve_genre_to_canonicals(studio, canonical)
    visited: set[str] = set()
    stack = list(roots)
    while stack:
        node = stack.pop()
        if node in visited:
            continue
        visited.add(node)
        stack.extend(tree.get(node, ()))
    return visited


def _match_genre_rule(studio, item: dict, target_genre: str) -> bool:
    if not target_genre:
        return bool(str(item.get("genre") or "").strip())
    raw = str(item.get("genre") or "").strip()
    if not raw:
        return False
    accepted_canons = _expand_genre_tree(studio, target_genre)
    for part in _genre_parts(raw):
        item_canons = _resolve_genre_to_canonicals(studio, part)
        if item_canons & accepted_canons:
            return True
        part_norm = _indexer._norm_genre_key(part)
        if any(len(acc) >= 2 and acc in part_norm for acc in accepted_canons):
            return True
    return False


def _match_era(item: dict, era_spec: str) -> bool:
    if not era_spec:
        return True
    yr_range = _indexer._parse_year_spec(era_spec)
    if yr_range is None:
        return True
    yr = _indexer._extract_year(item)
    return yr_range[0] <= yr <= yr_range[1]


def _genre_catalog(studio) -> list[dict]:
    st = _state(studio)
    tree = _merged_hierarchy(studio)
    eff_items = [_effective_song(studio, sid) for sid in _all_ids(studio)]
    canon_set: set[str] = set()
    for it in eff_items:
        for part in _genre_parts(it.get("genre", "")):
            canon_set.update(_resolve_genre_to_canonicals(studio, part))
    for p, chs in (st.get("genre_hierarchy") or {}).items():
        canon_set.add(_indexer._norm_genre_key(p))
        for c in chs:
            canon_set.add(_indexer._norm_genre_key(c))
    for target in (st.get("genre_aliases") or {}).values():
        canon_set.add(_indexer._norm_genre_key(target))
    canon_set.discard("")
    if not canon_set:
        canon_set.update(["pop", "rock", "electronic", "folk", "jazz"])

    era = st.get("genre_era", "")
    out: list[dict] = []
    for canon in sorted(canon_set):
        matched = [
            it["id"]
            for it in eff_items
            if _match_genre_rule(studio, it, canon) and _match_era(it, era)
        ]
        children = sorted(tree.get(canon, set()))
        out.append({"canonical": canon, "ids": matched, "children": children})
    out.sort(key=lambda x: (-len(x["ids"]), x["canonical"]))
    return out


def _push_genre_undo(studio) -> None:
    st = _state(studio)
    snap = {
        "aliases": _copy.deepcopy(st.get("genre_aliases", {})),
        "hierarchy": _copy.deepcopy(st.get("genre_hierarchy", {})),
    }
    undo = st.setdefault("genre_undo", [])
    undo.append(snap)
    if len(undo) > 20:
        del undo[:-20]


def _push_tag_undo(studio) -> None:
    st = _state(studio)
    db = getattr(studio, "db", {})
    snap = _copy.deepcopy(db.get("tags", {}))
    undo = st.setdefault("tag_undo", [])
    undo.append(snap)
    if len(undo) > 15:
        del undo[:-15]


def _push_query_undo(studio) -> None:
    st = _state(studio)
    snap = _copy.deepcopy(st.get("saved_queries", []))
    undo = st.setdefault("query_undo", [])
    undo.append(snap)
    if len(undo) > 15:
        del undo[:-15]


def _creates_cycle(tree: dict[str, set[str]], parent: str, child: str) -> bool:
    if parent == child:
        return True
    stack = [child]
    seen = set()
    while stack:
        cur = stack.pop()
        if cur == parent:
            return True
        if cur in seen:
            continue
        seen.add(cur)
        stack.extend(tree.get(cur, ()))
    return False


def _filter_items(studio, query_str: str) -> list[dict]:
    ids = _all_ids(studio)
    eff_items = [_effective_song(studio, sid) for sid in ids]
    tokens = _indexer._tokenize_filter(query_str)
    if not tokens:
        return eff_items

    play_counts, _, _ = _diary_stats(studio)
    ratings = (getattr(studio, "db", {}) or {}).get("ratings", {}) or {}
    favs = set(getattr(studio.e, "favorites", []) or [])
    local_set = set(_library_ids(studio))

    passthrough_tokens: list[str] = []
    extra_preds = []

    i = 0
    while i < len(tokens):
        tok = tokens[i]
        tok_cf = tok.strip().casefold()
        kv = _re.match(r"^([^:=]+?)[:=](.*)$", tok)
        if kv:
            k_raw = kv.group(1).strip().casefold()
            v_raw = kv.group(2).strip()
            if k_raw in ("流派", "genre"):
                extra_preds.append(lambda it, g=v_raw: _match_genre_rule(studio, it, g))
                i += 1
                continue
            if k_raw in ("评分", "rating"):
                m = _re.fullmatch(r"(>=|<=|>|<|=)?\s*(\d(?:\.\d+)?)", v_raw)
                if m:
                    op_s, val = m.group(1) or ">=", float(m.group(2))
                    extra_preds.append(
                        lambda it, o=op_s, v=val: (
                            (float(ratings.get(it["id"], 0) or 0) >= v)
                            if o == ">="
                            else (float(ratings.get(it["id"], 0) or 0) <= v)
                            if o == "<="
                            else (float(ratings.get(it["id"], 0) or 0) > v)
                            if o == ">"
                            else (float(ratings.get(it["id"], 0) or 0) < v)
                            if o == "<"
                            else (float(ratings.get(it["id"], 0) or 0) == v)
                        )
                    )
                else:
                    extra_preds.append(lambda it: float(ratings.get(it["id"], 0) or 0) > 0)
                i += 1
                continue
            if k_raw in ("格式", "fmt", "format"):
                extra_preds.append(lambda it, f=v_raw.casefold(): str(it.get("fmt") or "").casefold() == f)
                i += 1
                continue
            if k_raw in ("歌手", "artist"):
                extra_preds.append(lambda it, q=v_raw: _indexer._match_keyword({"artist": it.get("artist", "")}, q))
                i += 1
                continue
            if k_raw in ("专辑", "album"):
                extra_preds.append(lambda it, q=v_raw: _indexer._match_keyword({"album": it.get("album", "")}, q))
                i += 1
                continue

        if tok_cf in ("流派", "genre") and i + 1 < len(tokens) and tokens[i + 1].casefold() not in _indexer._FLAG_ALIASES:
            g_val = tokens[i + 1]
            extra_preds.append(lambda it, g=g_val: _match_genre_rule(studio, it, g))
            i += 2
            continue
        if tok_cf in ("未听", "unplayed"):
            extra_preds.append(lambda it: not _is_played(studio, it["id"], play_counts))
            i += 1
            continue
        if tok_cf in ("已听", "played"):
            extra_preds.append(lambda it: _is_played(studio, it["id"], play_counts))
            i += 1
            continue
        if tok_cf in ("已红心", "红心", "liked"):
            extra_preds.append(lambda it: _is_liked(studio, it["id"]))
            i += 1
            continue
        if tok_cf in ("已收藏", "收藏", "favorited", "fav"):
            extra_preds.append(lambda it: it["id"] in favs)
            i += 1
            continue
        if tok_cf in ("高评分", "高分", "rated"):
            extra_preds.append(lambda it: float(ratings.get(it["id"], 0) or 0) >= 4)
            i += 1
            continue
        if tok_cf in ("有词", "has_lyrics"):
            extra_preds.append(lambda it: not _is_missing_lyrics(it))
            i += 1
            continue
        if tok_cf in ("本地", "local"):
            extra_preds.append(lambda it: it["id"] in local_set or "path" in it)
            i += 1
            continue
        if tok_cf in ("云端", "cloud"):
            extra_preds.append(lambda it: str(it["id"]).startswith("w") and "path" not in it)
            i += 1
            continue

        passthrough_tokens.append(tok)
        i += 1

    base = _indexer.query(eff_items, " ".join(passthrough_tokens)) if passthrough_tokens else eff_items
    if not extra_preds:
        return base
    return [it for it in base if all(pred(it) for pred in extra_preds)]


def _group_filtered(studio, items: list[dict], group_by: str) -> list[tuple[str, list[str]]]:
    buckets: dict[str, list[str]] = {}
    for it in items:
        if group_by == "artist":
            key = _primary_artist(it)
        elif group_by == "album":
            key = str(it.get("album") or "未标注专辑").strip() or "未标注专辑"
        elif group_by == "genre":
            parts = _genre_parts(it.get("genre", ""))
            if parts:
                canons = sorted(_resolve_genre_to_canonicals(studio, parts[0]))
                key = canons[0] if canons else parts[0]
            else:
                key = "未分类"
        elif group_by == "year":
            yr = _indexer._extract_year(it)
            key = f"{(yr // 10) * 10}s" if yr > 0 else "未知年代"
        elif group_by == "folder":
            p = str(it.get("path") or "").strip()
            key = (_Path(p).parent.name or str(_Path(p).parent)) if p else "云端曲目"
        elif group_by == "fmt":
            key = str(it.get("fmt") or "未知").upper()
        else:
            key = "全部"
        buckets.setdefault(key, []).append(it["id"])
    return sorted(buckets.items(), key=lambda kv: (-len(kv[1]), kv[0].casefold()))


def _recent_buckets(studio) -> dict[str, list[dict]]:
    db = getattr(studio, "db", {}) or {}
    bindings = db.get("bindings", {}) or {}
    suggestions = db.get("suggestions", {}) or {}
    local_items = [_effective_song(studio, sid) for sid in _library_ids(studio)]

    recent_sorted = sorted(
        local_items,
        key=lambda it: (float(it.get("firstSeen") or 0.0), str(it.get("name") or "").casefold()),
        reverse=True,
    )
    pending = [
        it
        for it in local_items
        if it["id"] not in bindings or bool(_metadata_diffs(studio, it["id"]))
    ]
    incomplete = [
        it
        for it in local_items
        if not str(it.get("album") or "").strip()
        or not str(it.get("genre") or "").strip()
        or _indexer._extract_year(it) == 0
        or _is_missing_lyrics(it)
    ]
    pending_apply_count = sum(
        1
        for sid in suggestions
        if sid in _songs_map(studio) and any(d["source"] == "待应用建议" for d in _metadata_diffs(studio, sid))
    )
    return {
        "recent": recent_sorted,
        "pending": pending,
        "incomplete": incomplete,
        "pending_apply_count": pending_apply_count,
    }


def _build_album_editions(studio) -> list[dict]:
    st = _state(studio)
    ids = _all_ids(studio)
    eff_map = {sid: _effective_song(studio, sid) for sid in ids}

    works: dict[tuple[str, str], dict] = {}
    for sid in ids:
        it = eff_map[sid]
        album = str(it.get("album") or "").strip()
        if not album:
            continue
        base_album = _strip_edition_album(album)
        alb_artist = str(it.get("albumartist") or _primary_artist(it)).strip()
        wkey_tuple = (_norm_key(base_album), _norm_key(alb_artist))
        if not wkey_tuple[0]:
            continue
        work = works.setdefault(
            wkey_tuple,
            {
                "key": f"{wkey_tuple[0]}|{wkey_tuple[1]}",
                "title": base_album,
                "artist": alb_artist,
                "editions": {},
            },
        )
        year = _indexer._extract_year(it)
        tier = "无损" if _is_lossless(it) else (str(it.get("fmt") or "有损").upper())
        source = "本机" if ("path" in it or sid.startswith("l")) else "网易云"
        folder = ""
        if it.get("path"):
            p = _Path(it["path"]).parent
            if _DISC_FOLDER_RE.match(p.name) and p.parent.name:
                folder = p.parent.name
            else:
                folder = p.name
        ed_key = f"{album.casefold()}|{year or 0}|{tier}|{source}|{folder.casefold()}"
        ed = work["editions"].setdefault(
            ed_key,
            {
                "key": ed_key,
                "album": album,
                "year": year,
                "date": str(it.get("date") or ""),
                "tier": tier,
                "source": source,
                "folder": folder,
                "tracks": [],
            },
        )
        ed["tracks"].append(it)

    result: list[dict] = []
    pref_map = st.get("preferred_editions", {}) or {}
    for work in works.values():
        editions = list(work["editions"].values())
        for ed in editions:
            ed["tracks"].sort(
                key=lambda t: (
                    int(t.get("disc") or 0),
                    int(t.get("track") or 10000),
                    str(t.get("name") or "").casefold(),
                )
            )
            ed["ids"] = [t["id"] for t in ed["tracks"]]
            discs = {int(t.get("disc") or 0) for t in ed["tracks"] if int(t.get("disc") or 0) > 0}
            ed["disc_count"] = max(1, len(discs))
            ed["lossless_count"] = sum(1 for t in ed["tracks"] if _is_lossless(t))
            ed["lyric_count"] = sum(1 for t in ed["tracks"] if not _is_missing_lyrics(t))
            label_parts = [ed["album"]]
            if ed["year"]:
                label_parts.append(str(ed["year"]))
            label_parts.append(ed["tier"])
            if ed["source"] != "本机":
                label_parts.append(ed["source"])
            ed["label"] = " · ".join(label_parts)

        editions.sort(
            key=lambda e: (
                1 if e["key"] == pref_map.get(work["key"]) else 0,
                e["lossless_count"],
                len(e["ids"]),
                1 if e["source"] == "本机" else 0,
                e["lyric_count"],
                e["year"],
            ),
            reverse=True,
        )
        preferred = pref_map.get(work["key"])
        if preferred not in {e["key"] for e in editions}:
            preferred = editions[0]["key"]
        result.append(
            {
                "key": work["key"],
                "title": work["title"],
                "artist": work["artist"],
                "editions": editions,
                "preferred": preferred,
            }
        )

    result.sort(key=lambda w: (-len(w["editions"]), -sum(len(e["ids"]) for e in w["editions"]), w["title"].casefold()))
    return result


def _recommend_tracks(studio, limit: int = 12) -> list[dict]:
    e = studio.e
    db = getattr(studio, "db", {}) or {}
    ratings = db.get("ratings", {}) or {}
    bindings = db.get("bindings", {}) or {}
    room_likes = db.get("room_likes", {}) or {}
    liked = set(getattr(e, "liked", set()) or set())
    favs = set(getattr(e, "favorites", []) or [])
    orders = dict(getattr(e, "orders", {}) or {})
    blocked = set(getattr(e, "blocked", set()) or set())
    play_counts, skips, completes = _diary_stats(studio)

    ids = [sid for sid in _all_ids(studio) if sid not in blocked]
    eff_map = {sid: _effective_song(studio, sid) for sid in ids}

    # Build artist & genre affinity from user signals
    artist_affinity: dict[str, float] = {}
    genre_affinity: dict[str, float] = {}
    for sid, it in eff_map.items():
        w = 0.0
        r = float(ratings.get(sid, 0) or 0)
        if r >= 4:
            w += 3.0
        elif r >= 3:
            w += 1.5
        if sid in liked or bindings.get(sid) in liked:
            w += 3.0
        if sid in favs:
            w += 2.5
        if sid in orders or sid in room_likes:
            w += 2.0
        w += min(4.0, float(play_counts.get(sid, 0) or 0) * 0.6)
        if w > 0:
            pa = _norm_key(_primary_artist(it))
            if pa:
                artist_affinity[pa] = artist_affinity.get(pa, 0.0) + w
            for part in _genre_parts(it.get("genre", "")):
                for canon in _resolve_genre_to_canonicals(studio, part):
                    genre_affinity[canon] = genre_affinity.get(canon, 0.0) + w

    scored: list[dict] = []
    for sid in ids:
        it = eff_map[sid]
        score = 0.0
        reasons: list[str] = []
        sources: list[str] = []

        r = float(ratings.get(sid, 0) or 0)
        if r > 0:
            if r >= 4:
                score += 45.0 + r * 3.0
                reasons.append(f"本机评分 {r:g}★")
            elif r >= 3:
                score += 18.0
                reasons.append(f"本机评分 {r:g}★")
            else:
                score -= 25.0
                reasons.append(f"本机低分 {r:g}★")
            sources.append("rating")

        if sid in liked or (bindings.get(sid) and bindings.get(sid) in liked):
            score += 42.0
            reasons.append("网易云红心")
            sources.append("netease_like")

        if sid in favs:
            score += 36.0
            reasons.append("本机收藏")
            sources.append("favorite")

        if sid in orders or room_likes.get(sid):
            score += 28.0
            reasons.append("房间点赞")
            sources.append("room_like")

        pa = _norm_key(_primary_artist(it))
        aff = artist_affinity.get(pa, 0.0)
        if aff >= 2.0:
            bonus = min(26.0, aff * 3.0)
            score += bonus
            reasons.append(f"偏好艺人 {_primary_artist(it)}")
            sources.append("artist_affinity")

        pc = int(play_counts.get(sid, 0) or 0)
        comp = int(completes.get(sid, 0) or 0)
        sk = int(skips.get(sid, 0) or 0)
        if pc > 0:
            score += min(18.0, pc * 3.0 + comp * 2.0)
            reasons.append(f"常听 {pc} 次")
            sources.append("diary")
        elif aff >= 2.0:
            score += 12.0
            reasons.append("同艺人未听")
            sources.append("discovery")
        if sk > comp + 1:
            score -= min(24.0, (sk - comp) * 6.0)

        matched_genres = []
        for part in _genre_parts(it.get("genre", "")):
            for canon in _resolve_genre_to_canonicals(studio, part):
                if genre_affinity.get(canon, 0.0) >= 2.5:
                    matched_genres.append(canon)
        if matched_genres:
            score += 10.0
            reasons.append(f"偏好流派 {matched_genres[0]}")
            sources.append("genre_affinity")

        if not reasons:
            if _is_lossless(it):
                score += 4.0
                reasons.append("无损本机曲目")
            else:
                score += 1.0
                reasons.append("曲库收录")
            sources.append("catalog")

        scored.append(
            {
                "id": sid,
                "name": str(it.get("name") or sid),
                "artist": str(it.get("artist") or "未知歌手"),
                "score": round(score, 2),
                "reasons": reasons,
                "reason_text": " · ".join(reasons[:3]),
                "sources": sources,
            }
        )

    scored.sort(key=lambda x: (-x["score"], x["name"].casefold(), x["id"]))
    return scored[: max(1, limit)]


def _set_selection(studio, ids: list[str], reason: str) -> list[str]:
    songs = _songs_map(studio)
    valid_ids = [sid for sid in ids if sid in songs and str(sid)[:1] in ("w", "l")]
    st = _state(studio)
    st["selection"] = valid_ids
    st["selection_reason"] = reason
    return valid_ids


def _resolve_active_selection(studio, key: str) -> tuple[list[str], str]:
    st = _state(studio)
    songs = _songs_map(studio)
    saved = [sid for sid in st.get("selection", []) if sid in songs]
    if key == "organize":
        recs = _recommend_tracks(studio)
        if saved:
            return saved, st.get("selection_reason") or "当前选中"
        return [r["id"] for r in recs], (recs[0]["reason_text"] if recs else "推荐曲目")
    if key == "organize_versions":
        groups = _build_version_groups(studio)
        if groups:
            grp = groups[st["ver_cursor"] % len(groups)]
            return grp["ids"], f"{grp['title']} · {' / '.join(grp['relations'])}"
    if key == "organize_duplicates":
        groups = _build_duplicate_groups(studio)
        if groups:
            grp = groups[st["dup_cursor"] % len(groups)]
            return grp["ids"], f"重复对照 · {grp['name']}"
    if key == "organize_genres":
        cat = _genre_catalog(studio)
        if cat:
            cur = cat[st["genre_cursor"] % len(cat)]
            target = cur["canonical"]
            if st["genre_child_cursor"] >= 0 and cur["children"]:
                target = cur["children"][st["genre_child_cursor"] % len(cur["children"])]
            era = st.get("genre_era", "")
            items = [
                it["id"]
                for it in (_effective_song(studio, sid) for sid in _all_ids(studio))
                if _match_genre_rule(studio, it, target) and _match_era(it, era)
            ]
            return items, f"流派 {target}" + (f" · {era}" if era else "")
    if key == "organize_smart":
        items = _filter_items(studio, st.get("active_query", ""))
        grouped = _group_filtered(studio, items, st.get("group_by", "artist"))
        if saved:
            return saved, st.get("selection_reason") or "筛选选中"
        if grouped:
            gname, gids = grouped[st["smart_group_cursor"] % len(grouped)]
            return gids, f"{_GROUP_LABELS.get(st.get('group_by', 'artist'), '分组')}: {gname}"
        return [it["id"] for it in items], st.get("active_query") or "全部曲目"
    if key == "organize_recent":
        buckets = _recent_buckets(studio)
        tab = st.get("recent_tab", "recent")
        items = buckets.get(tab, [])
        return [it["id"] for it in items], _RECENT_TAB_LABELS.get(tab, "最近入库")
    if key in ("organize_editions", "organize_album_editions"):
        works = _build_album_editions(studio)
        if works:
            wk = works[st["ed_album_cursor"] % len(works)]
            eds = wk["editions"]
            ed = eds[st["ed_pick_cursor"] % len(eds)]
            return ed["ids"], f"《{wk['title']}》· {ed['label']}"
    return saved, st.get("selection_reason") or "当前选中"


def _play_ids(studio, ids: list[str], index: int = 0, reason: str = "") -> bool:
    songs = _songs_map(studio)
    clean = [sid for sid in ids if sid in songs and str(sid)[:1] in ("w", "l")]
    if not clean:
        studio.e.note("当前没有可播放的曲目")
        return False
    idx = max(0, min(int(index), len(clean) - 1))
    _set_selection(studio, clean, reason or "当前播放")
    studio.e.route("cmd", ["list", clean, idx])
    return True


def _queue_ids(studio, ids: list[str], reason: str = "") -> bool:
    songs = _songs_map(studio)
    clean = [sid for sid in ids if sid in songs and str(sid)[:1] in ("w", "l")]
    if not clean:
        studio.e.note("当前没有可加入队列的曲目")
        return False
    _set_selection(studio, clean, reason or "已加入队列")
    studio.e.route("cmd", ["batch", clean])
    return True


def _parse_pair(value, seps: tuple[str, ...]) -> tuple[str, str] | None:
    if isinstance(value, (list, tuple)) and len(value) >= 2:
        a, b = str(value[0]).strip(), str(value[1]).strip()
        return (a, b) if a and b else None
    if isinstance(value, dict):
        for ka, kb in (("alias", "canonical"), ("parent", "child"), ("from", "to"), ("a", "b")):
            if value.get(ka) and value.get(kb):
                return str(value[ka]).strip(), str(value[kb]).strip()
    text = str(value or "").strip()
    for sep in seps:
        if sep in text:
            a, b = text.split(sep, 1)
            a, b = a.strip(), b.strip()
            if a and b:
                return a, b
    return None


def screen(studio, key):
    from studio import row, btn, op, clip, goto

    st = _state(studio)
    lib_ids = _library_ids(studio)
    all_ids = _all_ids(studio)

    if key == "organize":
        recs = _recommend_tracks(studio, limit=12)
        ver_groups = _build_version_groups(studio)
        dup_groups = _build_duplicate_groups(studio)
        ed_works = _build_album_editions(studio)
        buckets = _recent_buckets(studio)
        cur_idx = st["rec_cursor"] % max(1, len(recs))
        top_rec = recs[cur_idx] if recs else None
        sel_ids, sel_reason = _resolve_active_selection(studio, "organize")
        title = "曲库整理"
        subtitle = f"只读索引 · 本机 {len(lib_ids)} 首 · 全部 {len(all_ids)} 首 · 推荐 {len(recs)} 首"
        rows = [
            row(
                "版本与重复对照",
                f"{len(ver_groups)} 组版本关联 · {len(dup_groups)} 组重复 · {len(ed_works)} 张专辑",
                goto("版本关系", "organize_versions"),
                goto("重复对照", "organize_duplicates"),
                goto("专辑版本", "organize_editions"),
            ),
            row(
                "分类、筛选与入库",
                f"待核对 {len(buckets['pending'])} 首 · 缺资料 {len(buckets['incomplete'])} 首 · 规则 {len(st.get('genre_aliases', {}))} 条",
                goto("流派树", "organize_genres"),
                goto("智能筛选", "organize_smart"),
                goto("最近入库", "organize_recent"),
            ),
            row(
                f"推荐: {top_rec['name']}" if top_rec else "推荐曲目",
                f"{top_rec['artist']} · {top_rec['reason_text']}" if top_rec else "暂无可推荐曲目",
                op("下条推荐", "organize_rec_next"),
                op("选推荐", "organize_pick_rec"),
                op("播推荐", "organize_play_rec"),
            ),
            row(
                f"已选 {len(sel_ids)} 首",
                sel_reason or "基于评分、红心、艺人偏好与房间点赞",
                op("播放选中", "organize_play"),
                op("加入队列", "organize_queue"),
                op("清空选中", "organize_clear_sel"),
            ),
            row(
                "曲库索引只读",
                "绝不修改原始音频文件，仅管理索引与播放列表",
                op("刷新整理", "organize_refresh"),
                goto("返回曲库", "library"),
            ),
        ]
        return title, subtitle, rows

    if key == "organize_versions":
        groups = _build_version_groups(studio)
        if not groups:
            return (
                "版本与资料差异",
                "只读索引 · 暂未发现版本关联或待核对差异",
                [
                    row("暂无版本关联", "曲库中未检测到同指纹、已绑定或同曲多版本", op("刷新检测", "organize_refresh"), goto("返回整理", "organize")),
                    row("快捷跳转", "查看重复项或最近入库", goto("重复对照", "organize_duplicates"), goto("最近入库", "organize_recent")),
                ],
            )
        g = groups[st["ver_cursor"] % len(groups)]
        songs = _songs_map(studio)
        pref = _effective_song(studio, g["preferred"])
        rel_desc = " · ".join(g["relations"])
        path_info = g["path_diffs"][0] if g["path_diffs"] else f"共 {len(g['ids'])} 个版本 · 无路径迁移差异"
        diffs = g["meta_diffs"]
        diff_desc = (
            f"{diffs[0]['field']}: {diffs[0]['old'] or '空'} → {diffs[0]['new'] or '空'} (共 {len(diffs)} 处)"
            if diffs
            else "各版本基础标签一致"
        )
        ver_summary = " / ".join(
            f"{_source_label(songs.get(sid, {}))}·{songs.get(sid, {}).get('fmt', '?')}"
            for sid in g["ids"][:4]
        )
        title = "版本与资料差异"
        subtitle = f"第 {(st['ver_cursor'] % len(groups)) + 1}/{len(groups)} 组 · {g['title']} - {g['artist']}"
        rows = [
            row(
                f"{g['title']} ({len(g['ids'])} 版)",
                rel_desc,
                op("上一组", "organize_ver_nav", -1),
                op("下一组", "organize_ver_nav", 1),
                goto("返回整理", "organize"),
            ),
            row(
                f"首选: {pref.get('fmt', '')} · {_source_label(pref)}",
                ver_summary,
                op("轮换首选", "organize_ver_prefer"),
                op("播放此组", "organize_play"),
                op("加入队列", "organize_queue"),
            ),
            row(
                "元数据差异 (只读原件)",
                diff_desc,
                op("应用缓存", "organize_tag_apply"),
                op("撤销缓存", "organize_tag_undo"),
                op("恢复原标", "organize_tag_clear"),
            ),
            row(
                "迁移与路径对照",
                path_info,
                op("选中整组", "organize_ver_select"),
                goto("重复对照", "organize_duplicates"),
            ),
            row(
                "扩展视图",
                "查看专辑发行版本或待核对列表",
                goto("专辑版本", "organize_editions"),
                goto("最近入库", "organize_recent"),
            ),
        ]
        return title, subtitle, rows

    if key == "organize_duplicates":
        groups = _build_duplicate_groups(studio)
        if not groups:
            return (
                "重复曲目对照",
                "只读索引 · 当前曲库未发现疑似重复录音",
                [
                    row("无重复项", "已按内容指纹与标题/艺人/时长核对", op("刷新检测", "organize_refresh"), goto("返回整理", "organize")),
                    row("相关整理", "查看跨版本关联或智能筛选", goto("版本关系", "organize_versions"), goto("智能筛选", "organize_smart")),
                ],
            )
        g = groups[st["dup_cursor"] % len(groups)]
        pick_sid = g["ids"][st["dup_item_cursor"] % len(g["ids"])]
        pick_it = _effective_song(studio, pick_sid)
        pref_it = _effective_song(studio, g["preferred"])
        diff_parts = []
        for f, vals in list(g["tag_diffs"].items())[:2]:
            diff_parts.append(f"{f}: {' / '.join(vals[:2])}")
        tag_desc = " · ".join(diff_parts) if diff_parts else "标签完全一致"
        title = "重复曲目对照"
        subtitle = f"第 {(st['dup_cursor'] % len(groups)) + 1}/{len(groups)} 组 · {g['name']} - {g['artist']}"
        rows = [
            row(
                f"{g['name']} ({len(g['ids'])} 个副本)",
                f"格式 {'/'.join(g['formats'])} · 来源 {'/'.join(g['sources'])} · 时长差 {g['dur_delta']}s",
                op("上一组", "organize_dup_nav", -1),
                op("下一组", "organize_dup_nav", 1),
                goto("返回整理", "organize"),
            ),
            row(
                f"当前查看: {pick_it.get('fmt', '')} ({_source_label(pick_it)})",
                f"时长 {float(pick_it.get('dur') or 0):.1f}s · {'有词' if not _is_missing_lyrics(pick_it) else '缺词'} · {pick_it.get('album') or '无专辑'}",
                op("切换副本", "organize_dup_pick", 1),
                op("设为首选", "organize_dup_prefer"),
                op("播首选", "organize_dup_play_pref"),
            ),
            row(
                f"首选副本: {pref_it.get('fmt', '')} ({_source_label(pref_it)})",
                tag_desc,
                op("全组播放", "organize_play"),
                op("全组排队", "organize_queue"),
                btn("筛选重复", "local_query", "重复"),
            ),
            row(
                "仅对照不删文件",
                "只标记首选副本，保留所有磁盘原件",
                goto("版本关系", "organize_versions"),
                goto("专辑版本", "organize_editions"),
            ),
        ]
        return title, subtitle, rows

    if key == "organize_genres":
        cat = _genre_catalog(studio)
        cur = cat[st["genre_cursor"] % len(cat)] if cat else {"canonical": "pop", "ids": [], "children": []}
        era = st.get("genre_era", "")
        children = cur["children"]
        child_idx = st.get("genre_child_cursor", -1)
        active_genre = cur["canonical"]
        if 0 <= child_idx < len(children):
            active_genre = children[child_idx]
        active_ids = [
            it["id"]
            for it in (_effective_song(studio, sid) for sid in all_ids)
            if _match_genre_rule(studio, it, active_genre) and _match_era(it, era)
        ]
        aliases = st.get("genre_aliases", {}) or {}
        hier = st.get("genre_hierarchy", {}) or {}
        undo_n = len(st.get("genre_undo", []) or [])
        title = "流派与年代层级"
        subtitle = f"保留原标签 · 当前: {active_genre} ({len(active_ids)} 首)" + (f" · 年代 {era}" if era else "")
        rows = [
            row(
                f"主类: {cur['canonical']} ({len(cur['ids'])} 首)",
                f"子流派: {', '.join(children[:4]) or '无'}" + (f" · 当前子项: {active_genre}" if active_genre != cur["canonical"] else ""),
                op("下个流派", "organize_genre_nav", 1),
                op("切子流派", "organize_genre_child"),
                goto("返回整理", "organize"),
            ),
            row(
                f"年代过滤: {era or '全部年代'}",
                f"命中 {len(active_ids)} 首 · 仅内存/索引分类，不改原标签",
                op("切换年代", "organize_genre_era"),
                op("播放本类", "organize_play"),
                op("本类排队", "organize_queue"),
            ),
            row(
                f"流派别名 ({len(aliases)} 条 · 可撤销 {undo_n})",
                "剪贴板格式 别名=规范名 · 支持撤销",
                clip("添别名", "organize_genre_alias"),
                op("撤销规则", "organize_genre_undo"),
                op("重置规则", "organize_genre_reset"),
            ),
            row(
                f"父子层级 ({sum(len(v) for v in hier.values())} 条)",
                "剪贴板格式 父流派>子流派 · 选父自动含子",
                clip("设父子", "organize_genre_parent"),
                op("选中本类", "organize_genre_select"),
                btn("流派筛选", "local_query", f"流派:{active_genre}"),
            ),
            row(
                "关联浏览",
                "组合流派、无损、未听与红心条件",
                goto("智能筛选", "organize_smart"),
                goto("最近入库", "organize_recent"),
            ),
        ]
        return title, subtitle, rows

    if key == "organize_smart":
        queries = st.get("saved_queries", []) or _DEFAULT_SAVED_QUERIES
        q_idx = st["query_cursor"] % len(queries)
        cur_saved = queries[q_idx]
        active_q = st.get("active_query", "")
        group_by = st.get("group_by", "artist")
        matched = _filter_items(studio, active_q)
        grouped = _group_filtered(studio, matched, group_by)
        grp_idx = st["smart_group_cursor"] % max(1, len(grouped))
        cur_grp = grouped[grp_idx] if grouped else ("无结果", [])
        title = "分组智能筛选"
        subtitle = f"条件: {active_q or '全部'} · 命中 {len(matched)} 首 · {len(grouped)} 组"
        rows = [
            row(
                f"已存: {cur_saved['name']} ({q_idx + 1}/{len(queries)})",
                f"关键词: {active_q or '全部'}",
                op("下个查询", "organize_smart_nav", 1),
                clip("存查询", "organize_smart_save"),
                goto("返回整理", "organize"),
            ),
            row(
                f"按{_GROUP_LABELS.get(group_by, group_by)}分组 ({len(grouped)} 组)",
                f"当前组: {cur_grp[0]} ({len(cur_grp[1])} 首)",
                op("切分组", "organize_smart_group"),
                op("上一组", "organize_smart_grp_nav", -1),
                op("下一组", "organize_smart_grp_nav", 1),
            ),
            row(
                "常用条件组合",
                "点击追加或取消筛选词",
                op("无损", "organize_smart_toggle", "无损"),
                op("未听", "organize_smart_toggle", "未听"),
                op("已红心", "organize_smart_toggle", "已红心"),
            ),
            row(
                "状态筛选",
                "支持拼音、年代(如 2000s)、流派: 与 评分:>=4",
                op("缺歌词", "organize_smart_toggle", "缺歌词"),
                op("仅本机", "organize_smart_toggle", "本地"),
                op("清空条件", "organize_smart_clear"),
            ),
            row(
                "执行选中组或全部命中",
                f"将操作当前组 {len(cur_grp[1])} 首" if grouped else "暂无命中曲目",
                op("删此查询", "organize_smart_delete"),
                op("播放选中", "organize_play"),
                op("加入队列", "organize_queue"),
            ),
        ]
        return title, subtitle, rows

    if key == "organize_recent":
        buckets = _recent_buckets(studio)
        tab = st.get("recent_tab", "recent")
        if tab not in _RECENT_TABS:
            tab = "recent"
        items = buckets.get(tab, [])
        idx = st["recent_cursor"] % max(1, len(items))
        cur_item = items[idx] if items else None
        recent_7d = sum(1 for it in buckets["recent"] if _time.time() - float(it.get("firstSeen") or 0.0) <= 7 * 86400)
        pending_apply = buckets["pending_apply_count"]
        undo_n = len(st.get("tag_undo", []) or [])
        item_desc = "当前分类暂无曲目"
        if cur_item:
            missing_parts = []
            if not cur_item.get("album"):
                missing_parts.append("缺专辑")
            if not cur_item.get("genre"):
                missing_parts.append("缺流派")
            if not cur_item.get("year"):
                missing_parts.append("缺年份")
            if _is_missing_lyrics(cur_item):
                missing_parts.append("缺歌词")
            item_desc = f"{cur_item.get('artist', '未知')} · " + (" / ".join(missing_parts) if missing_parts else (cur_item.get("album") or "资料完整"))
        title = "最近入库与待核对"
        subtitle = f"{_RECENT_TAB_LABELS[tab]} {len(items)} 首 · 七日内 {recent_7d} 首 · 待应用缓存 {pending_apply} 首"
        rows = [
            row(
                f"视图: {_RECENT_TAB_LABELS[tab]}",
                f"最近 {len(buckets['recent'])} · 待匹配 {len(buckets['pending'])} · 缺资料 {len(buckets['incomplete'])}",
                op("切分类", "organize_recent_tab"),
                op("刷新", "organize_refresh"),
                goto("返回整理", "organize"),
            ),
            row(
                f"曲目 {idx + 1}/{len(items)}: {cur_item['name']}" if cur_item else "暂无曲目",
                item_desc,
                op("上一首", "organize_recent_nav", -1),
                op("下一首", "organize_recent_nav", 1),
                op("选中整类", "organize_recent_select"),
            ),
            row(
                f"独立缓存应用 ({pending_apply} 待应用 · 可撤销 {undo_n})",
                "仅写入本机索引缓存，原始音乐文件只读不变",
                op("批应用", "organize_recent_apply_all"),
                op("撤销应用", "organize_recent_undo"),
                goto("版本详情", "organize_versions"),
            ),
            row(
                "队列与筛选",
                f"播放或排队当前分类 {len(items)} 首",
                op("播放此列", "organize_play"),
                op("加入队列", "organize_queue"),
                btn("近7天", "local_query", "最近新增"),
            ),
            row(
                "其他整理视图",
                "前往智能筛选或重复对照",
                goto("智能筛选", "organize_smart"),
                goto("重复对照", "organize_duplicates"),
            ),
        ]
        return title, subtitle, rows

    if key in ("organize_editions", "organize_album_editions"):
        works = _build_album_editions(studio)
        if not works:
            return (
                "专辑版本与曲序",
                "只读索引 · 曲库暂无带专辑标签的曲目",
                [
                    row("暂无专辑数据", "请先扫描带专辑标签的本地或云端曲目", op("刷新检测", "organize_refresh"), goto("返回整理", "organize")),
                    row("其他视图", "查看智能筛选或最近入库", goto("智能筛选", "organize_smart"), goto("最近入库", "organize_recent")),
                ],
            )
        wk = works[st["ed_album_cursor"] % len(works)]
        eds = wk["editions"]
        ed = eds[st["ed_pick_cursor"] % len(eds)]
        pref_ed = next((e for e in eds if e["key"] == wk["preferred"]), eds[0])
        is_pref = ed["key"] == wk["preferred"]
        first_trk = ed["tracks"][0] if ed["tracks"] else {}
        order_preview = f"共 {ed['disc_count']} 碟 {len(ed['ids'])} 首 · 首曲 D{first_trk.get('disc') or 1}-T{first_trk.get('track') or 1} {first_trk.get('name', '')}"
        title = "专辑版本与曲序"
        subtitle = f"第 {(st['ed_album_cursor'] % len(works)) + 1}/{len(works)} 张 · 《{wk['title']}》 · {len(eds)} 个版本"
        rows = [
            row(
                f"《{wk['title']}》 - {wk['artist']}",
                f"共 {len(eds)} 个版本 · 首选: {pref_ed['tier']} ({pref_ed['year'] or '年份未知'})",
                op("上张专辑", "organize_ed_album", -1),
                op("下张专辑", "organize_ed_album", 1),
                goto("返回整理", "organize"),
            ),
            row(
                f"当前版: {ed['label']}" + (" [首选]" if is_pref else ""),
                order_preview,
                op("换版本", "organize_ed_pick", 1),
                op("设为首选", "organize_ed_prefer"),
                op("播首选版", "organize_ed_play_pref"),
            ),
            row(
                "多碟与音轨排序",
                f"按 Disc → Track 排序 · 无损 {ed['lossless_count']}/{len(ed['ids'])} · 有词 {ed['lyric_count']}/{len(ed['ids'])}",
                op("播放本版", "organize_play"),
                op("本版排队", "organize_queue"),
                op("播全首选", "organize_ed_play_all_pref"),
            ),
            row(
                "关联视图",
                "核对单曲版本或重复文件差异",
                goto("版本关系", "organize_versions"),
                goto("重复对照", "organize_duplicates"),
            ),
        ]
        return title, subtitle, rows

    return screen(studio, "organize")


def handle(studio, cmd, value=None):
    st = _state(studio)
    db = getattr(studio, "db", {})
    e = studio.e

    if cmd == "organize_refresh":
        moved = _sync_path_history(studio)
        studio.save()
        e.note(f"已刷新只读整理索引（检测到 {moved} 处路径变化）" if moved else "已刷新只读整理索引")
        return

    if cmd == "organize_rec_next":
        recs = _recommend_tracks(studio, limit=12)
        if recs:
            st["rec_cursor"] = (st["rec_cursor"] + (int(value) if value is not None else 1)) % len(recs)
            cur = recs[st["rec_cursor"]]
            _set_selection(studio, [cur["id"]], cur["reason_text"])
        studio.save()
        return

    if cmd == "organize_pick_rec":
        recs = _recommend_tracks(studio, limit=12)
        if not recs:
            e.note("暂无可推荐曲目")
            return
        cur = recs[st["rec_cursor"] % len(recs)]
        _set_selection(studio, [r["id"] for r in recs], f"推荐列表 · 首推理由: {cur['reason_text']}")
        studio.save()
        e.note(f"已选中 {len(recs)} 首推荐曲目")
        return

    if cmd == "organize_play_rec":
        recs = _recommend_tracks(studio, limit=12)
        if not recs:
            e.note("暂无可播放推荐")
            return
        idx = st["rec_cursor"] % len(recs)
        _play_ids(studio, [r["id"] for r in recs], idx, recs[idx]["reason_text"])
        studio.save()
        return

    if cmd == "organize_clear_sel":
        st["selection"] = []
        st["selection_reason"] = ""
        studio.save()
        e.note("已清空当前选中")
        return

    if cmd == "organize_play":
        ids, reason = _resolve_active_selection(studio, getattr(studio, "key", "organize"))
        idx = 0
        if isinstance(value, int) and ids:
            idx = value % len(ids)
        _play_ids(studio, ids, idx, reason)
        studio.save()
        return

    if cmd == "organize_queue":
        ids, reason = _resolve_active_selection(studio, getattr(studio, "key", "organize"))
        _queue_ids(studio, ids, reason)
        studio.save()
        return

    # --- Versions & metadata diffs ---
    if cmd == "organize_ver_nav":
        groups = _build_version_groups(studio)
        if groups:
            step = int(value) if value is not None else 1
            st["ver_cursor"] = (st["ver_cursor"] + step) % len(groups)
        studio.save()
        return

    if cmd == "organize_ver_prefer":
        groups = _build_version_groups(studio)
        if not groups:
            e.note("当前没有版本组")
            return
        g = groups[st["ver_cursor"] % len(groups)]
        ids = g["ids"]
        cur_pref = g["preferred"]
        nxt = ids[(ids.index(cur_pref) + 1) % len(ids)] if cur_pref in ids else ids[0]
        st.setdefault("preferred_versions", {})[g["key"]] = nxt
        _set_selection(studio, [nxt] + [x for x in ids if x != nxt], f"首选版本: {g['title']}")
        studio.save()
        e.note("已更新首选录音版本")
        return

    if cmd == "organize_ver_select":
        groups = _build_version_groups(studio)
        if groups:
            g = groups[st["ver_cursor"] % len(groups)]
            _set_selection(studio, g["ids"], f"版本组: {g['title']}")
            studio.save()
            e.note(f"已选中 {len(g['ids'])} 个版本")
        return

    if cmd == "organize_tag_apply":
        groups = _build_version_groups(studio)
        if not groups:
            e.note("没有可应用的建议缓存")
            return
        g = groups[st["ver_cursor"] % len(groups)]
        sugs = db.get("suggestions", {}) or {}
        applied = 0
        _push_tag_undo(studio)
        tags_map = db.setdefault("tags", {})
        for sid in g["ids"]:
            sug = sugs.get(sid)
            if isinstance(sug, dict):
                patch = {f: sug[f].strip() for f in _ALLOWED_TAG_FIELDS if isinstance(sug.get(f), str) and sug[f].strip()}
                if patch:
                    tags_map[sid] = patch
                    applied += 1
        if not applied:
            if st.get("tag_undo"):
                st["tag_undo"].pop()
            e.note("该组暂无待应用的建议元数据")
            return
        studio.save()
        e.note(f"已将 {applied} 首写入只读索引缓存，原文件未修改")
        return

    if cmd == "organize_tag_undo":
        undo = st.get("tag_undo") or []
        if not undo:
            e.note("没有可撤销的缓存修改")
            return
        db["tags"] = undo.pop()
        studio.save()
        e.note("已撤销上次元数据缓存修改")
        return

    if cmd == "organize_tag_clear":
        groups = _build_version_groups(studio)
        if not groups:
            return
        g = groups[st["ver_cursor"] % len(groups)]
        tags_map = db.get("tags", {})
        if any(sid in tags_map for sid in g["ids"]):
            _push_tag_undo(studio)
            for sid in g["ids"]:
                tags_map.pop(sid, None)
            studio.save()
            e.note("已清除缓存覆盖，恢复音频原标签")
        else:
            e.note("当前组未使用索引覆盖")
        return

    # --- Duplicates ---
    if cmd == "organize_dup_nav":
        groups = _build_duplicate_groups(studio)
        if groups:
            step = int(value) if value is not None else 1
            st["dup_cursor"] = (st["dup_cursor"] + step) % len(groups)
            st["dup_item_cursor"] = 0
        studio.save()
        return

    if cmd == "organize_dup_pick":
        groups = _build_duplicate_groups(studio)
        if groups:
            g = groups[st["dup_cursor"] % len(groups)]
            step = int(value) if value is not None else 1
            st["dup_item_cursor"] = (st["dup_item_cursor"] + step) % len(g["ids"])
        studio.save()
        return

    if cmd == "organize_dup_prefer":
        groups = _build_duplicate_groups(studio)
        if not groups:
            return
        g = groups[st["dup_cursor"] % len(groups)]
        pick_sid = g["ids"][st["dup_item_cursor"] % len(g["ids"])]
        st.setdefault("preferred_duplicates", {})[g["key"]] = pick_sid
        _set_selection(studio, [pick_sid], f"首选副本 · {g['name']}")
        studio.save()
        e.note("已标记首选副本（未删除任何文件）")
        return

    if cmd == "organize_dup_play_pref":
        groups = _build_duplicate_groups(studio)
        if not groups:
            e.note("暂无重复组")
            return
        g = groups[st["dup_cursor"] % len(groups)]
        _play_ids(studio, [g["preferred"]], 0, f"首选副本 · {g['name']}")
        studio.save()
        return

    # --- Genres (undoable aliases & hierarchy + era) ---
    if cmd == "organize_genre_nav":
        cat = _genre_catalog(studio)
        if cat:
            step = int(value) if value is not None else 1
            st["genre_cursor"] = (st["genre_cursor"] + step) % len(cat)
            st["genre_child_cursor"] = -1
        studio.save()
        return

    if cmd == "organize_genre_child":
        cat = _genre_catalog(studio)
        if not cat:
            return
        cur = cat[st["genre_cursor"] % len(cat)]
        children = cur["children"]
        if not children:
            st["genre_child_cursor"] = -1
            e.note("当前流派暂无子分类")
            return
        idx = st.get("genre_child_cursor", -1)
        st["genre_child_cursor"] = -1 if idx + 1 >= len(children) else idx + 1
        studio.save()
        return

    if cmd == "organize_genre_era":
        if isinstance(value, str) and value.strip():
            era = value.strip()
            st["genre_era"] = "" if era in ("全部", "all") else era
        else:
            cur_era = st.get("genre_era", "")
            idx = _ERA_CYCLE.index(cur_era) if cur_era in _ERA_CYCLE else 0
            st["genre_era"] = _ERA_CYCLE[(idx + 1) % len(_ERA_CYCLE)]
        studio.save()
        return

    if cmd == "organize_genre_alias":
        pair = _parse_pair(value, ("=", "->", "→", ":", "：", ",", "，"))
        if not pair:
            e.note("请提供 别名=规范流派 格式")
            return
        alias_raw, canon_raw = pair
        a_norm = _indexer._norm_genre_key(alias_raw)
        c_norm = _indexer._norm_genre_key(canon_raw)
        if not a_norm or not c_norm:
            e.note("流派别名不能为空")
            return
        _push_genre_undo(studio)
        st.setdefault("genre_aliases", {})[a_norm] = c_norm
        studio.save()
        e.note(f"已添加流派别名 {alias_raw} → {c_norm}")
        return

    if cmd == "organize_genre_parent":
        pair = _parse_pair(value, (">", "->", "→", ":", "：", ","))
        if not pair:
            if isinstance(value, str) and "<" in value:
                ch, pa = (x.strip() for x in value.split("<", 1))
                pair = (pa, ch) if pa and ch else None
        if not pair:
            e.note("请提供 父流派>子流派 格式")
            return
        p_norm = _indexer._norm_genre_key(pair[0])
        c_norm = _indexer._norm_genre_key(pair[1])
        if not p_norm or not c_norm or p_norm == c_norm:
            e.note("父子流派无效")
            return
        tree = _merged_hierarchy(studio)
        if _creates_cycle(tree, p_norm, c_norm):
            e.note("检测到流派层级循环，已拒绝")
            return
        _push_genre_undo(studio)
        hier = st.setdefault("genre_hierarchy", {})
        children = list(hier.get(p_norm, []))
        if c_norm not in children:
            children.append(c_norm)
        hier[p_norm] = children
        studio.save()
        e.note(f"已建立层级 {p_norm} > {c_norm}")
        return

    if cmd == "organize_genre_undo":
        undo = st.get("genre_undo") or []
        if not undo:
            e.note("没有可撤销的流派规则")
            return
        snap = undo.pop()
        st["genre_aliases"] = snap.get("aliases", {})
        st["genre_hierarchy"] = snap.get("hierarchy", {})
        studio.save()
        e.note("已撤销上次流派规则修改")
        return

    if cmd == "organize_genre_reset":
        if st.get("genre_aliases") or st.get("genre_hierarchy"):
            _push_genre_undo(studio)
            st["genre_aliases"] = {}
            st["genre_hierarchy"] = {}
            st["genre_child_cursor"] = -1
            studio.save()
            e.note("已重置自定义流派规则（可撤销）")
        else:
            e.note("当前无自定义流派规则")
        return

    if cmd == "organize_genre_select":
        ids, reason = _resolve_active_selection(studio, "organize_genres")
        _set_selection(studio, ids, reason)
        studio.save()
        e.note(f"已选中 {len(ids)} 首")
        return

    # --- Smart grouped filtering & saved queries ---
    if cmd == "organize_smart_nav":
        queries = st.get("saved_queries", []) or _DEFAULT_SAVED_QUERIES
        if queries:
            step = int(value) if value is not None else 1
            st["query_cursor"] = (st["query_cursor"] + step) % len(queries)
            cur = queries[st["query_cursor"]]
            st["active_query"] = cur["query"]
            st["group_by"] = cur.get("group_by") or "artist"
            st["smart_group_cursor"] = 0
            db["filter"] = cur["query"][:100]
            _set_selection(studio, [], "")
        studio.save()
        return

    if cmd == "organize_smart_group":
        if isinstance(value, str) and value in _GROUP_MODES:
            st["group_by"] = value
        else:
            cur_g = st.get("group_by", "artist")
            idx = _GROUP_MODES.index(cur_g) if cur_g in _GROUP_MODES else 0
            st["group_by"] = _GROUP_MODES[(idx + 1) % len(_GROUP_MODES)]
        st["smart_group_cursor"] = 0
        _set_selection(studio, [], "")
        studio.save()
        return

    if cmd == "organize_smart_grp_nav":
        matched = _filter_items(studio, st.get("active_query", ""))
        grouped = _group_filtered(studio, matched, st.get("group_by", "artist"))
        if grouped:
            step = int(value) if value is not None else 1
            st["smart_group_cursor"] = (st["smart_group_cursor"] + step) % len(grouped)
            gname, gids = grouped[st["smart_group_cursor"]]
            _set_selection(studio, gids, f"{_GROUP_LABELS.get(st.get('group_by', 'artist'), '分组')}: {gname}")
        studio.save()
        return

    if cmd == "organize_smart_toggle":
        tok = str(value or "").strip()
        if not tok:
            return
        cur_tokens = _indexer._tokenize_filter(st.get("active_query", ""))
        if tok in cur_tokens:
            cur_tokens = [t for t in cur_tokens if t != tok]
        else:
            cur_tokens.append(tok)
        st["active_query"] = " ".join(cur_tokens)[:100]
        st["smart_group_cursor"] = 0
        db["filter"] = st["active_query"]
        _set_selection(studio, [], "")
        studio.save()
        return

    if cmd == "organize_smart_clear":
        st["active_query"] = ""
        st["smart_group_cursor"] = 0
        db["filter"] = ""
        _set_selection(studio, [], "")
        studio.save()
        return

    if cmd == "organize_smart_save":
        name = ""
        query_text = ""
        group_by = st.get("group_by", "artist")
        if isinstance(value, dict):
            name = str(value.get("name") or "").strip()
            query_text = str(value.get("query") or st.get("active_query", "")).strip()
            if value.get("group_by") in _GROUP_MODES:
                group_by = value["group_by"]
        else:
            raw = str(value or "").strip()
            if "|" in raw:
                n_part, q_part = raw.split("|", 1)
                name, query_text = n_part.strip(), q_part.strip()
            elif raw:
                query_text = raw
                name = raw[:16]
            else:
                query_text = st.get("active_query", "").strip()
                name = (query_text or "全部曲目")[:16]
        if not query_text:
            e.note("请先组合条件或复制筛选关键词")
            return
        _push_query_undo(studio)
        queries = st.setdefault("saved_queries", [])
        entry = {"name": name[:24], "query": query_text[:100], "group_by": group_by}
        replaced = False
        for idx, q in enumerate(queries):
            if q["name"] == entry["name"]:
                queries[idx] = entry
                st["query_cursor"] = idx
                replaced = True
                break
        if not replaced:
            queries.insert(0, entry)
            st["query_cursor"] = 0
        st["active_query"] = entry["query"]
        st["group_by"] = entry["group_by"]
        st["smart_group_cursor"] = 0
        db["filter"] = entry["query"]
        studio.save()
        e.note(f"已保存筛选「{entry['name']}」")
        return

    if cmd == "organize_smart_delete":
        queries = st.get("saved_queries", [])
        if len(queries) <= 1:
            e.note("至少保留一条筛选方案")
            return
        _push_query_undo(studio)
        idx = st["query_cursor"] % len(queries)
        removed = queries.pop(idx)
        st["query_cursor"] = 0
        st["active_query"] = queries[0]["query"]
        st["group_by"] = queries[0].get("group_by") or "artist"
        st["smart_group_cursor"] = 0
        studio.save()
        e.note(f"已删除筛选「{removed['name']}」")
        return

    if cmd == "organize_smart_undo":
        undo = st.get("query_undo") or []
        if not undo:
            e.note("没有可撤销的筛选更改")
            return
        st["saved_queries"] = undo.pop()
        st["query_cursor"] = 0
        if st["saved_queries"]:
            st["active_query"] = st["saved_queries"][0]["query"]
            st["group_by"] = st["saved_queries"][0].get("group_by", "artist")
        studio.save()
        e.note("已撤销筛选列表更改")
        return

    # --- Recent & metadata cache apply ---
    if cmd == "organize_recent_tab":
        if isinstance(value, str) and value in _RECENT_TABS:
            st["recent_tab"] = value
        else:
            cur = st.get("recent_tab", "recent")
            idx = _RECENT_TABS.index(cur) if cur in _RECENT_TABS else 0
            st["recent_tab"] = _RECENT_TABS[(idx + 1) % len(_RECENT_TABS)]
        st["recent_cursor"] = 0
        studio.save()
        return

    if cmd == "organize_recent_nav":
        buckets = _recent_buckets(studio)
        items = buckets.get(st.get("recent_tab", "recent"), [])
        if items:
            step = int(value) if value is not None else 1
            st["recent_cursor"] = (st["recent_cursor"] + step) % len(items)
        studio.save()
        return

    if cmd == "organize_recent_select":
        ids, reason = _resolve_active_selection(studio, "organize_recent")
        _set_selection(studio, ids, reason)
        studio.save()
        e.note(f"已选中 {len(ids)} 首")
        return

    if cmd == "organize_recent_apply_all":
        sugs = db.get("suggestions", {}) or {}
        songs = _songs_map(studio)
        patches: dict[str, dict[str, str]] = {}
        for sid, sug in sugs.items():
            if sid not in songs or not isinstance(sug, dict):
                continue
            if not any(d["source"] == "待应用建议" for d in _metadata_diffs(studio, sid)):
                continue
            patch = {f: sug[f].strip() for f in _ALLOWED_TAG_FIELDS if isinstance(sug.get(f), str) and sug[f].strip()}
            if patch:
                patches[sid] = patch
        if not patches:
            e.note("暂无待应用的建议元数据")
            return
        _push_tag_undo(studio)
        db.setdefault("tags", {}).update(patches)
        studio.save()
        e.note(f"已批量应用 {len(patches)} 首到索引缓存（原文件不变）")
        return

    if cmd == "organize_recent_undo":
        undo = st.get("tag_undo") or []
        if not undo:
            e.note("没有可撤销的缓存修改")
            return
        db["tags"] = undo.pop()
        studio.save()
        e.note("已撤销批量缓存修改")
        return

    # --- Album editions ---
    if cmd == "organize_ed_album":
        works = _build_album_editions(studio)
        if works:
            step = int(value) if value is not None else 1
            st["ed_album_cursor"] = (st["ed_album_cursor"] + step) % len(works)
            st["ed_pick_cursor"] = 0
        studio.save()
        return

    if cmd == "organize_ed_pick":
        works = _build_album_editions(studio)
        if works:
            wk = works[st["ed_album_cursor"] % len(works)]
            step = int(value) if value is not None else 1
            st["ed_pick_cursor"] = (st["ed_pick_cursor"] + step) % len(wk["editions"])
        studio.save()
        return

    if cmd == "organize_ed_prefer":
        works = _build_album_editions(studio)
        if not works:
            return
        wk = works[st["ed_album_cursor"] % len(works)]
        ed = wk["editions"][st["ed_pick_cursor"] % len(wk["editions"])]
        st.setdefault("preferred_editions", {})[wk["key"]] = ed["key"]
        _set_selection(studio, ed["ids"], f"首选专辑版: 《{wk['title']}》")
        studio.save()
        e.note(f"已将「{ed['label']}」设为首选版本")
        return

    if cmd == "organize_ed_play_pref":
        works = _build_album_editions(studio)
        if not works:
            e.note("暂无专辑版本")
            return
        wk = works[st["ed_album_cursor"] % len(works)]
        pref_ed = next((ed for ed in wk["editions"] if ed["key"] == wk["preferred"]), wk["editions"][0])
        _play_ids(studio, pref_ed["ids"], 0, f"首选专辑版: 《{wk['title']}》")
        studio.save()
        return

    if cmd == "organize_ed_play_all_pref":
        works = _build_album_editions(studio)
        if not works:
            e.note("暂无专辑版本")
            return
        all_pref_ids: list[str] = []
        seen: set[str] = set()
        for wk in works:
            pref_ed = next((ed for ed in wk["editions"] if ed["key"] == wk["preferred"]), wk["editions"][0])
            for sid in pref_ed["ids"]:
                if sid not in seen:
                    seen.add(sid)
                    all_pref_ids.append(sid)
        _play_ids(studio, all_pref_ids, 0, f"全部首选专辑版本 ({len(works)} 张)")
        studio.save()
        return

    e.note(f"未知整理指令: {cmd}")
