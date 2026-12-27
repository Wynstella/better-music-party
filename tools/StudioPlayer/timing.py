"""Time-aligned lyric sources, in seconds. Timings are never inferred from song length."""
import copy
import re
from bisect import bisect_left, bisect_right
from pathlib import Path
from xml.etree import ElementTree as ET

_META_TAG_RE = re.compile(r'^\[([a-zA-Z]+):([^\]]*)\]$')
_OFFSET_RE = re.compile(r'(?i)\[offset:\s*([+-]?\d+)\]')
_LRC_TS_RE = re.compile(r'\[(\d+):(\d+)(?:[.:](\d+))?\]')
_ENHANCED_MARK_RE = re.compile(r'[<\[](\d+):(\d+(?:\.\d+)?)[>\]]([^<]*)')
_YRC_WORD_RE = re.compile(r'\((\d+),(\d+),\d+\)(.*?)(?=\(\d+,\d+,\d+\)|$)')
_QRC_WORD_RE = re.compile(r'(.*?)\((\d+),(\d+)\)')

_VERSION_PATTERNS = {
    'live': re.compile(r'(?i)\b(?:live|concert|unplugged|tour|mtv)\b|现场|演唱会|实况'),
    'remix': re.compile(r'(?i)\b(?:remix|rework|vip|bootleg|club\s*mix|dub|dj)\b|混音|重混'),
    'cover': re.compile(r'(?i)\b(?:cover)\b|翻唱|改编'),
    'instrumental': re.compile(r'(?i)\b(?:inst\.?|instrumental|off\s*vocal|karaoke|backing\s*track)\b|伴奏|纯音乐'),
    'acoustic': re.compile(r'(?i)\b(?:acoustic|piano\s*ver(?:sion)?)\b|木吉他|不插电|钢琴版'),
    'demo': re.compile(r'(?i)\b(?:demo)\b|小样'),
    'speed': re.compile(r'(?i)\b(?:nightcore|slowed|reverb|sped\s*up|0\.\d+x|1\.\d+x)\b|变速|降速|加速'),
    'radio': re.compile(r'(?i)\b(?:radio\s*edit|tv\s*size|short\s*ver(?:sion)?)\b|剪辑版'),
}
_PAREN_TAG_RE = re.compile(r'[\(\[（【]([^)\]）】]+)[\)\]）】]')


def _local(tag):
    return tag.split('}')[-1]


def _attr(elem, name):
    for k, v in elem.attrib.items():
        if _local(k) == name:
            return v
    return None


def _offset_seconds(text):
    m = _OFFSET_RE.search(text)
    return int(m[1]) / 1000.0 if m else 0.0


def _valid_words(words, text):
    if not words or len(words) > 256:
        return False
    if any(b[0] < a[0] or a[1] <= 0 for a, b in zip(words, words[1:])) or words[-1][1] <= 0:
        return False
    return ''.join(w[2] for w in words) == text


def _apply_shift(words, shift):
    for w in words:
        w[0] = round(w[0] - shift, 4)


def _format_lrc_ts(seconds):
    t = max(0.0, float(seconds))
    # Preserve 4th decimal only when sub-millisecond precision is present.
    prec = 3 if abs(t - round(t, 3)) < 1e-6 else 4
    t = round(t, prec)
    minutes = int(t // 60)
    rem = t - minutes * 60
    width = 6 if prec == 3 else 7
    return f'{minutes:02d}:{rem:0{width}.{prec}f}'


def align(rows, source, column):
    """One-to-one monotonic alignment within 0.72s, avoiding cross-matching on short lines."""
    if not rows or not source:
        return
    clean_source = []
    for item in source:
        if len(item) < 2:
            continue
        val = str(item[1]).strip()
        if val:
            clean_source.append((float(item[0]), val))
    if not clean_source:
        return
    clean_source.sort(key=lambda x: x[0])
    m = len(clean_source)
    s_times = [x[0] for x in clean_source]

    # Fenwick tree stores best (count, neg_distance, node_index) over source indices.
    bit = [(0, 0.0, -1)] * (m + 1)

    def bit_query(idx):
        best = (0, 0.0, -1)
        while idx > 0:
            if bit[idx][:2] > best[:2]:
                best = bit[idx]
            idx -= idx & -idx
        return best

    def bit_update(idx, val):
        while idx <= m:
            if val[:2] > bit[idx][:2]:
                bit[idx] = val
            idx += idx & -idx

    row_order = sorted(range(len(rows)), key=lambda i: (rows[i][0], i))
    nodes = []
    for i in row_order:
        row_t = rows[i][0]
        row_text = rows[i][1].strip()
        lo = bisect_left(s_times, row_t - 0.72 - 1e-9)
        hi = bisect_right(s_times, row_t + 0.72 + 1e-9)
        # Descend k so updates from row i cannot chain within the same row.
        for k in range(hi - 1, lo - 1, -1):
            val = clean_source[k][1]
            if val == row_text:
                continue
            d = abs(s_times[k] - row_t)
            if d > 0.72 + 1e-9:
                continue
            cnt, neg_d, prev_node = bit_query(k)
            node_id = len(nodes)
            nodes.append((i, k, prev_node))
            bit_update(k + 1, (cnt + 1, neg_d - d, node_id))

    _, _, cur = bit_query(m)
    chosen = []
    while cur != -1:
        i, k, prev_node = nodes[cur]
        chosen.append((i, k))
        cur = prev_node
    for i, k in reversed(chosen):
        row = rows[i]
        while len(row) <= column:
            row.append('')
        row[column] = clean_source[k][1]


def _parse_qrc_line(head_start, head_dur, body, shift):
    """Parse one QRC line body; falls back to line-only if word timings are missing/invalid."""
    start = int(head_start) / 1000.0
    line_dur = int(head_dur) / 1000.0
    matches = list(_QRC_WORD_RE.finditer(body))
    if matches:
        tail = body[matches[-1].end():]
        if not tail.strip():
            words = []
            for m in matches:
                seg, t_ms, d_ms = m.group(1), int(m.group(2)), int(m.group(3))
                if seg:
                    words.append([t_ms / 1000.0, max(0.001, d_ms / 1000.0), seg])
            if words and words[0][0] < start - 0.08 and words[-1][0] <= line_dur + 0.08:
                for w in words:
                    w[0] += start
            text = ''.join(w[2] for w in words)
            if _valid_words(words, text):
                _apply_shift(words, shift)
                line_start = words[0][0]
                if -60.0 <= line_start <= 86400.0:
                    return [line_start, text, '', '', words]
                return None
    plain = _QRC_WORD_RE.sub(r'\1', body).strip()
    if not plain:
        return None
    line_start = round(start - shift, 4)
    if not -60.0 <= line_start <= 86400.0:
        return None
    return [line_start, plain, '', '']


def merge(text, rows, translated, roman):
    shift = _offset_seconds(text)
    parsed = {}
    for line in text.splitlines():
        line = line.strip()
        head = re.match(r'^\[(\d+),(\d+)\](.*)$', line)
        words = None
        if head:
            start = int(head[1]) / 1000.0
            body = head[3]
            yrc_hits = _YRC_WORD_RE.findall(body)
            if yrc_hits:
                words = [[int(t) / 1000.0, max(0.001, int(d) / 1000.0), s] for t, d, s in yrc_hits if s]
                if words and words[0][0] < start - 0.08 and words[-1][0] <= int(head[2]) / 1000.0:
                    for x in words:
                        x[0] += start
            else:
                qrc_row = _parse_qrc_line(head[1], head[2], body, shift)
                if qrc_row is not None:
                    parsed[qrc_row[0]] = qrc_row
                continue
        else:
            if not re.match(r'^\[\d+:[\d.]+\]', line) or not re.search(r'<\d+:[\d.]+>', line):
                continue
            marks = [(int(a) * 60 + float(b), s) for a, b, s in _ENHANCED_MARK_RE.findall(line)]
            words = [[t, round(max(0.001, (marks[i + 1][0] if i + 1 < len(marks) else t + 0.4) - t), 4), s]
                     for i, (t, s) in enumerate(marks) if s]
        if not words or len(words) > 256 or any(b[0] < a[0] for a, b in zip(words, words[1:])):
            continue
        _apply_shift(words, shift)
        start = words[0][0]
        if not -60.0 <= start <= 86400.0:
            continue
        parsed[start] = [start, ''.join(x[2] for x in words), '', '', words]
    out = list(parsed.values())
    if parsed:
        align(out, [[r[0], r[2]] for r in rows if len(r) > 2], 2)
        align(out, [[r[0], r[3]] for r in rows if len(r) > 3], 3)
        if not re.search(r'(?m)^\[\d+,\d+\]', text):
            out.extend(list(r) for r in rows if all(abs(r[0] - t) > 0.1 for t in parsed))
    else:
        out = [list(r) for r in rows]
    out.sort(key=lambda r: r[0])
    align(out, translated, 2)
    align(out, roman, 3)
    return out


def qrc(text):
    """Parse plaintext or XML-wrapped QRC into the same row schema as ttml()."""
    try:
        if isinstance(text, Path):
            if not text.is_file() or text.stat().st_size > 3000000:
                return []
            raw = text.read_text(encoding='utf-8-sig')
        elif isinstance(text, str):
            raw = text
        else:
            return []
        if not raw or not raw.strip():
            return []
        stripped = raw.lstrip()
        if stripped.startswith('<'):
            upper = stripped.upper()
            if '<!DOCTYPE' in upper or '<!ENTITY' in upper:
                return []
            root = ET.fromstring(stripped)
            contents = [el.attrib['LyricContent'] for el in root.iter() if 'LyricContent' in el.attrib]
            if not contents:
                return []
            raw = '\n'.join(contents)
        shift = _offset_seconds(raw)
        rows = []
        for line in raw.splitlines():
            line = line.strip()
            if not line or _META_TAG_RE.match(line):
                continue
            head = re.match(r'^\[(\d+),(\d+)\](.*)$', line)
            if not head:
                continue
            row = _parse_qrc_line(head[1], head[2], head[3], shift)
            if row is not None:
                rows.append(row)
        return sorted(rows, key=lambda r: r[0])
    except (OSError, ValueError, ET.ParseError, OverflowError):
        return []


def lrc(text):
    """Parse standard or enhanced LRC into rows [start, text, tr, ro(, words)]."""
    if isinstance(text, Path):
        if not text.is_file() or text.stat().st_size > 3000000:
            return []
        text = text.read_text(encoding='utf-8-sig')
    if not isinstance(text, str) or not text.strip():
        return []
    shift = _offset_seconds(text)
    grouped = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or _META_TAG_RE.match(line):
            continue
        if re.match(r'^\[\d+:[\d.]+\]', line) and re.search(r'<\d+:[\d.]+>', line):
            marks = [(int(a) * 60 + float(b), s) for a, b, s in _ENHANCED_MARK_RE.findall(line)]
            words = [[t, round(max(0.001, (marks[i + 1][0] if i + 1 < len(marks) else t + 0.4) - t), 4), s]
                     for i, (t, s) in enumerate(marks) if s]
            if words and len(words) <= 256 and not any(b[0] < a[0] for a, b in zip(words, words[1:])):
                _apply_shift(words, shift)
                start = words[0][0]
                if -60.0 <= start <= 86400.0:
                    entry = grouped.setdefault(start, {'texts': [], 'words': None})
                    if entry['words'] is None:
                        entry['words'] = words
                        text_val = ''.join(w[2] for w in words)
                        if not entry['texts']:
                            entry['texts'].append(text_val)
                continue
        stamps = _LRC_TS_RE.findall(line)
        if not stamps:
            continue
        plain = re.sub(r'\[[^\]]+\]|<\d+:\d+[^>]*>', '', line).strip()
        if not plain:
            continue
        for m_s, s_s, d_s in stamps:
            t = round(int(m_s) * 60 + int(s_s) + float('0.' + (d_s or '0')) - shift, 4)
            if not -60.0 <= t <= 86400.0:
                continue
            entry = grouped.setdefault(t, {'texts': [], 'words': None})
            if plain not in entry['texts']:
                entry['texts'].append(plain)
    out = []
    for t in sorted(grouped):
        texts = grouped[t]['texts']
        if not texts:
            continue
        main = texts[0]
        tr = texts[1] if len(texts) > 1 else ''
        ro = texts[2] if len(texts) > 2 else ''
        words = grouped[t]['words']
        if words and _valid_words(words, main):
            out.append([t, main, tr, ro, words])
        else:
            out.append([t, main, tr, ro])
    return out


def export_lrc(rows, *, include_translation=True, include_roman=True):
    """Export rows to enhanced LRC text preserving word and line timings."""
    lines = []
    for row in sorted(rows, key=lambda r: r[0]):
        if not row or len(row) < 2:
            continue
        t = max(0.0, float(row[0]))
        ts = _format_lrc_ts(t)
        text = str(row[1])
        words = row[4] if len(row) > 4 and row[4] else None
        if words and _valid_words(words, text):
            chunks = [f'[{ts}]']
            prev_end = None
            for w_start, w_dur, w_text in words:
                ws = max(0.0, float(w_start))
                wd = max(0.001, float(w_dur))
                if prev_end is not None and ws - prev_end >= 0.0005:
                    chunks.append(f'<{_format_lrc_ts(prev_end)}>')
                chunks.append(f'<{_format_lrc_ts(ws)}>{w_text}')
                prev_end = ws + wd
            if prev_end is not None:
                chunks.append(f'<{_format_lrc_ts(prev_end)}>')
            lines.append(''.join(chunks))
        elif text.strip():
            lines.append(f'[{ts}]{text}')
        else:
            continue
        tr = row[2].strip() if include_translation and len(row) > 2 and row[2] else ''
        ro = row[3].strip() if include_roman and len(row) > 3 and row[3] else ''
        if tr:
            lines.append(f'[{ts}]{tr}')
        if ro and tr:
            lines.append(f'[{ts}]{ro}')
        elif ro and not include_translation:
            lines.append(f'[{ts}]{ro}')
    return '\n'.join(lines)


def clock(value):
    if not value:
        return None
    value = value.strip()
    if not value:
        return None
    if value.endswith('ms'):
        n = float(value[:-2]) / 1000.0
    elif value.endswith('h'):
        n = float(value[:-1]) * 3600.0
    elif value.endswith('m'):
        n = float(value[:-1]) * 60.0
    else:
        fields = value.rstrip('s').split(':')
        if len(fields) > 3:
            return None
        n = 0.0
        for f in fields:
            n = n * 60.0 + float(f)
    if not 0.0 <= n <= 86400.0:
        raise ValueError()
    return round(n, 4)


def _elem_times(elem):
    begin = clock(_attr(elem, 'begin'))
    end = clock(_attr(elem, 'end'))
    dur = clock(_attr(elem, 'dur'))
    if begin is not None and end is None and dur is not None:
        end = round(begin + dur, 4)
    span_dur = round(end - begin, 4) if (begin is not None and end is not None and end >= begin) else dur
    return begin, end, span_dur


def _should_shift_children(parent_begin, parent_dur, child_bounds):
    if parent_begin is None or parent_begin <= 0.08:
        return False
    begins = [b for b, _ in child_bounds if b is not None]
    if not begins:
        return False
    if min(begins) >= parent_begin - 0.08:
        return False
    ends = [e for _, e in child_bounds if e is not None]
    if parent_dur is not None and ends and max(ends) > parent_dur + 0.25:
        return False
    return True


def _resolve_child_times(children, parent_begin, parent_end, parent_dur, time_container, inherited_shift=0.0):
    """Resolve child element absolute (begin, end, dur) under par or seq containers."""
    resolved = []
    if time_container == 'seq':
        cursor = parent_begin or 0.0
        for ch in children:
            b, e, d = _elem_times(ch)
            start = round(cursor + (b or 0.0), 4)
            end = round(start + d, 4) if d is not None else (round(cursor + e, 4) if e is not None else None)
            if end is not None and end >= start:
                cursor = end
            resolved.append([start, end, round(end - start, 4) if end is not None else d])
        return resolved

    raw = [list(_elem_times(ch)) for ch in children]
    bounds = [(b, e) for b, e, _ in raw]
    if _should_shift_children(parent_begin, parent_dur, bounds):
        shift = parent_begin
    elif inherited_shift > 0.08 and _should_shift_children(inherited_shift, None, bounds):
        # Children may be relative to an enclosing ancestor (e.g. <p>) rather than wrapper <span>.
        shift = inherited_shift
    else:
        shift = 0.0
    for idx, item in enumerate(raw):
        if shift:
            if item[0] is not None:
                item[0] = round(item[0] + shift, 4)
            if item[1] is not None:
                item[1] = round(item[1] + shift, 4)
        if item[0] is None and parent_begin is not None and (_attr(children[idx], 'begin') is None):
            # Untimed structural wrapper inherits parent start/end for relative descendants.
            item[0] = parent_begin
            item[1] = parent_end if item[1] is None else item[1]
            item[2] = parent_dur if item[2] is None else item[2]
        resolved.append(item)
    return resolved


def _is_meta_role(role):
    return 'translation' in role or 'roman' in role or 'translit' in role


def _extract_ttml_voice(elem, elem_begin, elem_end, elem_dur, default_agent='', default_role='main', inherited_shift=0.0):
    """Extract main voice row and any nested voice-part sub-rows (x-bg or distinct agents)."""
    agent = _attr(elem, 'agent') or default_agent
    own_role = (_attr(elem, 'role') or '').lower()
    role = 'bg' if 'bg' in own_role else default_role

    # Determine whether children split into distinct agent voice parts inside this element.
    child_spans = [c for c in elem if _local(c.tag) == 'span']
    content_spans = [c for c in child_spans if not _is_meta_role((_attr(c, 'role') or '').lower())]
    child_agents = {_attr(c, 'agent') for c in content_spans if _attr(c, 'agent')}
    split_agents = len(child_agents) > 1 or (len(child_agents) == 1 and agent and child_agents != {agent})

    tc = (_attr(elem, 'timeContainer') or 'par').lower()
    content_times = _resolve_child_times(content_spans, elem_begin, elem_end, elem_dur, tc, inherited_shift)
    time_map = {id(sp): tm for sp, tm in zip(content_spans, content_times)}

    # Fill missing span end from next sibling start or container end only when explicit.
    for idx, sp in enumerate(content_spans):
        tm = time_map[id(sp)]
        if tm[0] is not None and tm[1] is None:
            nxt = content_times[idx + 1][0] if idx + 1 < len(content_spans) else elem_end
            if nxt is not None and nxt > tm[0]:
                tm[1] = nxt
                tm[2] = round(nxt - tm[0], 4)

    parts = []
    words = []
    tr_list = []
    ro_list = []
    sub_tracks = []
    has_untimed_text = False

    if elem.text and elem.text.strip():
        parts.append(elem.text)
        has_untimed_text = True

    def tail_text(span, has_following_main):
        tail = span.tail or ''
        if not tail:
            return ''
        if not tail.strip():
            return ' ' if ('\n' not in tail and has_following_main) else ''
        return tail.strip()

    for pos_idx, child in enumerate(elem):
        if _local(child.tag) != 'span':
            continue
        c_role = (_attr(child, 'role') or '').lower()
        if 'translation' in c_role:
            t_txt = ''.join(child.itertext()).strip()
            if t_txt:
                tr_list.append(t_txt)
            continue
        if 'roman' in c_role or 'translit' in c_role:
            r_txt = ''.join(child.itertext()).strip()
            if r_txt:
                ro_list.append(r_txt)
            continue

        c_begin, c_end, c_dur = time_map.get(id(child), [None, None, None])
        c_agent = _attr(child, 'agent') or agent
        is_bg = 'bg' in c_role
        is_split = is_bg or (split_agents and _attr(child, 'agent') and _attr(child, 'agent') != agent)
        if is_split:
            sub_tracks.extend(_extract_ttml_voice(
                child, c_begin, c_end, c_dur,
                default_agent=c_agent,
                default_role='bg' if is_bg else 'main',
                inherited_shift=elem_begin or inherited_shift,
            ))
            if child.tail and child.tail.strip():
                parts.append(child.tail.strip())
                has_untimed_text = True
            continue

        # Check if there is a following non-meta, non-split content sibling.
        following_main = False
        for nxt in elem[pos_idx + 1:]:
            if _local(nxt.tag) != 'span':
                continue
            nr = (_attr(nxt, 'role') or '').lower()
            if _is_meta_role(nr) or 'bg' in nr:
                continue
            if split_agents and _attr(nxt, 'agent') and _attr(nxt, 'agent') != agent:
                continue
            following_main = True
            break

        # Recurse if child itself contains nested spans (for words, roles, or nested meta).
        nested_spans = [g for g in child if _local(g.tag) == 'span']
        if nested_spans:
            nested = _extract_ttml_voice(
                child, c_begin, c_end, c_dur,
                default_agent=c_agent,
                default_role=role,
                inherited_shift=elem_begin or inherited_shift,
            )
            if nested:
                # Primary nested chunk merges into current row; extra sub-tracks stay separate.
                first = nested[0]
                sub_tracks.extend(nested[1:])
                row = first['row']
                if row[2]:
                    tr_list.append(row[2])
                if row[3]:
                    ro_list.append(row[3])
                tail_s = tail_text(child, following_main)
                if len(row) > 4 and row[4]:
                    sub_words = [list(w) for w in row[4]]
                    if tail_s:
                        sub_words[-1][2] += tail_s
                    words.extend(sub_words)
                    parts.append(''.join(w[2] for w in sub_words))
                else:
                    frag = row[1] + tail_s
                    parts.append(frag)
                    if c_begin is not None and c_end is not None and c_end > c_begin:
                        words.append([c_begin, round(c_end - c_begin, 4), frag])
                    else:
                        has_untimed_text = True
            continue

        # Leaf content span.
        txt = ''.join(child.itertext())
        tail_s = tail_text(child, following_main)
        part = txt + tail_s
        if not part:
            continue
        parts.append(part)
        if _attr(child, 'begin') is not None and c_begin is not None and c_end is not None and c_end > c_begin:
            words.append([c_begin, round(c_end - c_begin, 4), part])
        else:
            has_untimed_text = True

    text = ''.join(parts)
    tr = ' '.join(tr_list)
    ro = ' '.join(ro_list)
    out = []
    if text.strip():
        if not has_untimed_text and _valid_words(words, text):
            row = [words[0][0], text, tr, ro, words]
            out.append({'row': row, 'role': role, 'agent': agent, 'end': round(words[-1][0] + words[-1][1], 4)})
        elif elem_begin is not None:
            row = [elem_begin, text.strip(), tr, ro]
            out.append({'row': row, 'role': role, 'agent': agent, 'end': elem_end})
    out.extend(sub_tracks)
    return out


def _walk_ttml_containers(node, parent_begin, parent_end, parent_dur, time_container, out):
    """Traverse body/div containers down to <p>, resolving relative container timings."""
    relevant = [c for c in node if _local(c.tag) in ('body', 'div', 'p')]
    if not relevant:
        return
    times = _resolve_child_times(relevant, parent_begin, parent_end, parent_dur, time_container)
    for child, (b, e, d) in zip(relevant, times):
        tag = _local(child.tag)
        tc = (_attr(child, 'timeContainer') or 'par').lower()
        if tag == 'p':
            out.extend(_extract_ttml_voice(child, b, e, d))
        else:
            _walk_ttml_containers(child, b, e, d, tc, out)


def ttml_tracks(path):
    """Parse TTML into track dicts: {'row': [...], 'role': 'main'|'bg', 'agent': str, 'end': float|None}."""
    try:
        if isinstance(path, str):
            raw = path if path.lstrip().startswith('<') else Path(path).read_text(encoding='utf-8-sig')
        else:
            if not path.is_file() or path.stat().st_size > 3000000:
                return []
            raw = path.read_text(encoding='utf-8-sig')
        if '<!DOCTYPE' in raw.upper() or '<!ENTITY' in raw.upper():
            return []
        root = ET.fromstring(raw)
        tracks = []
        _walk_ttml_containers(root, None, None, None, (_attr(root, 'timeContainer') or 'par').lower(), tracks)
        tracks.sort(key=lambda item: item['row'][0])
        return tracks
    except (OSError, ValueError, ET.ParseError, OverflowError):
        return []


def ttml(path):
    """Local TTML: nested voice parts, relative/absolute clock values, and translation roles."""
    return [item['row'] for item in ttml_tracks(path)]


def filter_tracks(tracks, *, agents=None, include_bg=True):
    """Filter ttml_tracks output by agent or backing-vocal role without altering timing."""
    allowed = set(agents) if agents is not None else None
    out = []
    for item in tracks:
        if not include_bg and item.get('role') == 'bg':
            continue
        if allowed is not None and item.get('agent') not in allowed:
            continue
        out.append(copy.deepcopy(item['row']))
    return out


def toggle_tracks(rows, *, original=True, translation=True, roman=True):
    """Non-destructively toggle display tracks without mutating row or word timings."""
    out = []
    for row in rows:
        item = copy.deepcopy(list(row))
        if not original and len(item) > 1:
            item[1] = ''
        if not translation and len(item) > 2:
            item[2] = ''
        if not roman and len(item) > 3:
            item[3] = ''
        out.append(item)
    return out


def select_timeline(*, ttml_rows=None, qrc_text='', yrc_text='', lrc_text='', translated=(), roman=()):
    """Select one primary timeline (TTML > QRC > YRC/enhanced LRC > local LRC fallback)."""
    base_lrc = lrc(lrc_text) if lrc_text else []
    tr_source = list(translated) if translated else [[r[0], r[2]] for r in base_lrc if len(r) > 2 and r[2]]
    ro_source = list(roman) if roman else [[r[0], r[3]] for r in base_lrc if len(r) > 3 and r[3]]

    primary = None
    if isinstance(ttml_rows, (Path, str)):
        ttml_rows = ttml(ttml_rows)
    if ttml_rows:
        primary = copy.deepcopy(list(ttml_rows))
    elif qrc_text:
        q_rows = qrc(qrc_text)
        if q_rows:
            primary = q_rows
    if primary is None and yrc_text:
        y_rows = merge(yrc_text, [], [], [])
        if y_rows:
            primary = y_rows
    if primary is None:
        primary = copy.deepcopy(base_lrc)

    if primary:
        if tr_source and not any(len(r) > 2 and r[2] for r in primary):
            align(primary, tr_source, 2)
        if ro_source and not any(len(r) > 3 and r[3] for r in primary):
            align(primary, ro_source, 3)
    return primary


def step_offset(offset, delta_steps=0, *, step=0.05, limit=5.0):
    """Step lyric offset in fixed increments (default 50ms) and clamp to [-limit, limit]."""
    val = round(float(offset) + delta_steps * step, 3)
    return max(-limit, min(limit, val))


def shift_rows(rows, delta):
    """Return a deep-copied row list with all line and word timestamps shifted by delta seconds."""
    out = []
    for row in rows:
        item = copy.deepcopy(list(row))
        item[0] = round(item[0] + delta, 4)
        if len(item) > 4 and item[4]:
            for w in item[4]:
                w[0] = round(w[0] + delta, 4)
        out.append(item)
    return out


def extract_version_tags(title, album=''):
    """Extract normalized recording-version traits (live, remix, cover, instrumental, etc.)."""
    combined = f'{title or ""} {album or ""}'
    tags = {name for name, pat in _VERSION_PATTERNS.items() if pat.search(combined)}
    return tags


def recording_key(song):
    """Build a version-aware recording key so studio and Live/Remix versions never share offsets."""
    title = str(song.get('name') or song.get('title') or '').casefold()
    title_core = re.sub(r'[\W_]+', '', _PAREN_TAG_RE.sub('', title))
    artist = re.sub(r'[\W_]+', '', str(song.get('artist') or '').casefold())
    tags = ','.join(sorted(extract_version_tags(song.get('name') or song.get('title') or '', song.get('album') or '')))
    dur = round(float(song.get('dur') or song.get('duration') or 0))
    return f'{title_core}|{artist}|{tags or "original"}|{dur // 3}'


def line_end(row):
    """Return reliable end time of a row from word timings, or None when unavailable."""
    if len(row) > 4 and row[4]:
        words = row[4]
        if all(len(w) >= 2 and w[1] > 0 for w in words):
            return round(max(w[0] + w[1] for w in words), 4)
    return None


def line_bounds(rows, index, *, default_dur=3.0):
    """Return (start, end) loop range for rows[index]."""
    if not 0 <= index < len(rows):
        raise IndexError('line index out of range')
    row = rows[index]
    start = float(row[0])
    end = line_end(row)
    if end is not None and end > start:
        return start, end
    if index + 1 < len(rows) and rows[index + 1][0] > start:
        return start, float(rows[index + 1][0])
    return start, round(start + default_dur, 4)


def stamp_line(rows, index, timestamp):
    """Return new rows with line[index] stamped to timestamp, shifting any words by the same delta."""
    if not 0 <= index < len(rows):
        raise IndexError('line index out of range')
    t = round(max(0.0, float(timestamp)), 4)
    out = copy.deepcopy(list(rows))
    row = list(out[index])
    delta = t - row[0]
    row[0] = t
    if len(row) > 4 and row[4]:
        for w in row[4]:
            w[0] = round(max(0.0, w[0] + delta), 4)
    out[index] = row
    out.sort(key=lambda r: r[0])
    return out


def drag_word_boundary(rows, line_index, word_index, new_time, *, min_dur=0.02):
    """Adjust the end boundary of words[word_index], keeping monotonic order and min_dur."""
    if not 0 <= line_index < len(rows):
        raise IndexError('line index out of range')
    out = copy.deepcopy(list(rows))
    row = list(out[line_index])
    if len(row) <= 4 or not row[4]:
        raise ValueError('line has no word timings')
    words = row[4]
    if not 0 <= word_index < len(words):
        raise IndexError('word index out of range')
    cur = words[word_index]
    lo = cur[0] + min_dur
    if word_index + 1 < len(words):
        nxt = words[word_index + 1]
        nxt_end = nxt[0] + nxt[1]
        hi = nxt_end - min_dur
        if hi < lo:
            hi = lo
        t = round(max(lo, min(hi, float(new_time))), 4)
        cur_end = cur[0] + cur[1]
        was_adjacent = abs(nxt[0] - cur_end) < 0.002
        cur[1] = round(max(min_dur, t - cur[0]), 4)
        if was_adjacent or t > nxt[0]:
            nxt[0] = t
            nxt[1] = round(max(min_dur, nxt_end - t), 4)
    else:
        t = round(max(lo, float(new_time)), 4)
        cur[1] = round(max(min_dur, t - cur[0]), 4)
    out[line_index] = row
    return out


class Editor:
    """In-memory non-destructive lyric timing editor with undo/redo/cancel and LRC export."""

    def __init__(self, rows):
        self._initial = copy.deepcopy(list(rows))
        self.rows = copy.deepcopy(list(rows))
        self._undo = []
        self._redo = []

    @property
    def can_undo(self):
        return bool(self._undo)

    @property
    def can_redo(self):
        return bool(self._redo)

    def _commit_state(self, next_rows):
        self._undo.append(copy.deepcopy(self.rows))
        self._redo.clear()
        self.rows = next_rows

    def stamp(self, index, timestamp):
        self._commit_state(stamp_line(self.rows, index, timestamp))

    def drag_boundary(self, line_index, word_index, new_time, *, min_dur=0.02):
        self._commit_state(drag_word_boundary(self.rows, line_index, word_index, new_time, min_dur=min_dur))

    def shift(self, delta):
        self._commit_state(shift_rows(self.rows, delta))

    def edit_text(self, index, *, text=None, translation=None, roman=None):
        next_rows = copy.deepcopy(self.rows)
        row = list(next_rows[index])
        if text is not None:
            row[1] = text
            if len(row) > 4 and row[4] and ''.join(w[2] for w in row[4]) != text:
                row = row[:4]
        if translation is not None:
            while len(row) <= 2:
                row.append('')
            row[2] = translation
        if roman is not None:
            while len(row) <= 3:
                row.append('')
            row[3] = roman
        next_rows[index] = row
        self._commit_state(next_rows)

    def undo(self):
        if not self._undo:
            return False
        self._redo.append(copy.deepcopy(self.rows))
        self.rows = self._undo.pop()
        return True

    def redo(self):
        if not self._redo:
            return False
        self._undo.append(copy.deepcopy(self.rows))
        self.rows = self._redo.pop()
        return True

    def cancel(self):
        self.rows = copy.deepcopy(self._initial)
        self._undo.clear()
        self._redo.clear()

    def loop_range(self, index, *, default_dur=3.0):
        return line_bounds(self.rows, index, default_dur=default_dur)

    def export_lrc(self, *, include_translation=True, include_roman=True):
        return export_lrc(self.rows, include_translation=include_translation, include_roman=include_roman)


def word_progress(rows, pos, offset=0.0):
    """Compute active line index, pre-intro flag, and per-word [0, 1] mask fractions."""
    if not rows:
        return {'line': -1, 'pre': False, 'words': []}
    t = float(pos) + float(offset)
    starts = [r[0] for r in rows]
    cur = bisect_right(starts, t)
    if cur == 0:
        return {'line': 0, 'pre': True, 'words': []}
    idx = cur - 1
    row = rows[idx]
    words = row[4] if len(row) > 4 and row[4] else None
    if not words:
        return {'line': idx, 'pre': False, 'words': []}
    progress = []
    blocked = False
    for w_start, w_dur, _ in words:
        if blocked:
            progress.append(0.0)
            continue
        elapsed = t - w_start
        if elapsed < 0:
            progress.append(0.0)
            blocked = True
        else:
            q = min(1.0, max(0.0, elapsed / max(0.001, w_dur)))
            progress.append(round(q, 4))
            if q < 1.0:
                blocked = True
    return {'line': idx, 'pre': False, 'words': progress}


def is_instrumental(rows, raw_text=''):
    """Distinguish instrumental tracks from missing/failed lyric fetches."""
    if raw_text and _VERSION_PATTERNS['instrumental'].search(raw_text) and len(rows) <= 2:
        return True
    if len(rows) == 1 and _VERSION_PATTERNS['instrumental'].search(rows[0][1]):
        return True
    return False


def segments(rows, *, min_gap=8.0, min_intro=4.0, duration=None, status=None, raw_text=''):
    """Identify intro, interludes (only from reliable word end times), outro, and track status."""
    if not rows:
        kind = 'instrumental' if (status == 'instrumental' or is_instrumental(rows, raw_text)) else ('failed' if status == 'failed' else 'empty')
        return {'status': kind, 'intro': None, 'interludes': [], 'outro': None}
    if is_instrumental(rows, raw_text):
        return {'status': 'instrumental', 'intro': None, 'interludes': [], 'outro': None}
    intro = (0.0, round(float(rows[0][0]), 4)) if rows[0][0] >= min_intro else None
    interludes = []
    for a, b in zip(rows, rows[1:]):
        end = line_end(a)
        if end is None:
            continue
        if b[0] - end >= min_gap:
            interludes.append((end, round(float(b[0]), 4)))
    outro = None
    if duration is not None:
        tail_end = line_end(rows[-1])
        if tail_end is not None and duration - tail_end >= min_gap:
            outro = (tail_end, round(float(duration), 4))
    return {'status': 'synced', 'intro': intro, 'interludes': interludes, 'outro': outro}


def _norm_text(s):
    return re.sub(r'[\W_]+', '', str(s or '').casefold())


def _core_title(s):
    return _norm_text(_PAREN_TAG_RE.sub('', str(s or '')))


def _split_artists(s):
    parts = re.split(r'\s*(?:/|&|,|、|feat\.?|ft\.?)\s*', str(s or '').casefold())
    return {_norm_text(p) for p in parts if _norm_text(p)}


def _token_similarity(a, b):
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if a in b or b in a:
        return min(len(a), len(b)) / max(len(a), len(b))
    sa, sb = set(a), set(b)
    return len(sa & sb) / max(len(sa | sb), 1)


def bind_recording(bindings, local_id, target_id):
    """Return an updated manual binding mapping local_id -> target_id."""
    out = dict(bindings or {})
    if target_id is None:
        out.pop(local_id, None)
    else:
        out[local_id] = target_id
    return out


def match_recording(query, candidates, *, bindings=None):
    """Match a track against candidates: manual binding > source_id > metadata + version guard."""
    bindings = bindings or {}
    q_id = query.get('id')
    q_src = query.get('source_id')

    def cand_id(c):
        return c.get('source_id') if c.get('source_id') is not None else c.get('id')

    # 1. Manual binding takes absolute precedence.
    bound_target = bindings.get(q_id)
    if bound_target is not None:
        for c in candidates:
            if cand_id(c) == bound_target or c.get('id') == bound_target:
                return {'status': 'bound', 'candidate': c, 'candidates': [c], 'reason': 'manual_binding'}
        return {'status': 'pending', 'candidate': None, 'candidates': [], 'reason': 'missing_bound_target'}

    # 2. Exact source ID lookup before fuzzy metadata comparison.
    if q_src is not None:
        for c in candidates:
            if c.get('source_id') == q_src or c.get('id') == q_src:
                return {'status': 'matched', 'candidate': c, 'candidates': [c], 'reason': 'source_id'}

    q_title = query.get('name') or query.get('title') or ''
    q_album = query.get('album') or ''
    q_tags = extract_version_tags(q_title, q_album)
    q_core = _core_title(q_title)
    q_artists = _split_artists(query.get('artist'))
    q_dur = float(query.get('dur') or query.get('duration') or 0.0)
    q_alb_norm = _norm_text(q_album)

    scored = []
    for c in candidates:
        c_title = c.get('name') or c.get('title') or ''
        c_album = c.get('album') or ''
        c_tags = extract_version_tags(c_title, c_album)
        # Never mix original, live, remix, cover, instrumental, or speed-modified versions.
        if q_tags != c_tags:
            continue
        t_sim = _token_similarity(q_core, _core_title(c_title))
        if t_sim < 0.55:
            continue
        c_artists = _split_artists(c.get('artist'))
        if q_artists and c_artists:
            overlap = len(q_artists & c_artists) / max(len(q_artists), len(c_artists))
            if overlap == 0:
                a_sim = max(_token_similarity(qa, ca) for qa in q_artists for ca in c_artists)
                if a_sim < 0.6:
                    continue
            else:
                a_sim = overlap
        else:
            a_sim = 0.5 if not (q_artists or c_artists) else 0.0

        c_dur = float(c.get('dur') or c.get('duration') or 0.0)
        dur_diff = abs(q_dur - c_dur) if (q_dur > 0 and c_dur > 0) else 0.0
        if dur_diff > 15.0:
            continue
        dur_score = max(0.0, 1.0 - dur_diff / 15.0) if (q_dur > 0 and c_dur > 0) else 0.6

        c_alb_norm = _norm_text(c_album)
        alb_score = _token_similarity(q_alb_norm, c_alb_norm) if (q_alb_norm and c_alb_norm) else 0.5

        score = 0.42 * t_sim + 0.30 * a_sim + 0.20 * dur_score + 0.08 * alb_score
        scored.append((round(score, 4), dur_diff, c))

    if not scored:
        return {'status': 'unmatched', 'candidate': None, 'candidates': [], 'reason': 'no_compatible_candidate'}

    scored.sort(key=lambda x: (-x[0], x[1]))
    top_score, top_dur_diff, top_cand = scored[0]
    if top_score < 0.68:
        return {'status': 'unmatched', 'candidate': None, 'candidates': [], 'reason': 'low_confidence'}

    ambiguous = len(scored) > 1 and (top_score - scored[1][0] < 0.06)
    needs_confirm = ambiguous or top_score < 0.85 or top_dur_diff > 5.0
    if needs_confirm:
        return {
            'status': 'pending',
            'candidate': top_cand,
            'candidates': [x[2] for x in scored[:5]],
            'reason': 'conflict' if ambiguous else 'duration_or_metadata_mismatch',
        }
    return {'status': 'matched', 'candidate': top_cand, 'candidates': [top_cand], 'reason': 'metadata'}
