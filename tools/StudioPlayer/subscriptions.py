"""Read-only HTTPS podcast feeds, anonymous WebDAV listing, offline cache, and resume."""

from __future__ import annotations

import hashlib
import ipaddress
import json
import math
import re
import socket
import time
from pathlib import Path
from urllib import error, parse, request
from xml.etree import ElementTree as ET

import feeds

STEM = 'subscriptions'
MAX_BODY_BYTES = 2_000_000
DEFAULT_CACHE_LIMIT_MB = 512
MIN_CACHE_LIMIT_MB = 16
MAX_CACHE_LIMIT_MB = 4096
MAX_EPISODE_BYTES = 256 * 1024 * 1024
PROGRESS_THROTTLE = 5.0
MAX_PROGRESS_ITEMS = 500
MAX_KNOWN_IDS = 200
FEEDS_PER_PAGE = 3
ITEMS_PER_PAGE = 3

AUDIO_EXTS = {
    '.mp3', '.flac', '.m4a', '.wav', '.ogg', '.opus',
    '.aac', '.aiff', '.aif', '.ape', '.wv', '.dsf', '.dff',
}

_SIGNED_PARAMS = {
    'signature', 'sig', 'sign', 'x-amz-signature', 'x-amz-credential',
    'x-amz-security-token', 'x-amz-date', 'x-amz-expires',
    'x-amz-signedheaders', 'x-amz-algorithm', 'x-goog-signature',
    'x-goog-credential', 'x-goog-algorithm', 'x-goog-expires',
    'x-oss-signature', 'ossaccesskeyid', 'awsaccesskeyid',
    'expires', 'exp', 'token', 'access_token', 'auth', 'auth_token',
    'hmac', 'hash', 'key', 'secret', 'policy', 'key-pair-id',
    'se', 'sp', 'sv', 'sr',
}

_SIGNED_PREFIXES = ('x-amz-', 'x-goog-', 'x-oss-')

_PROPFIND_BODY = (
    b'<?xml version="1.0" encoding="utf-8"?>'
    b'<d:propfind xmlns:d="DAV:">'
    b'<d:prop>'
    b'<d:displayname/><d:resourcetype/>'
    b'<d:getcontentlength/><d:getcontenttype/><d:getlastmodified/>'
    b'</d:prop></d:propfind>'
)

_FALLBACK_MEM: dict[int, dict] = {}


def _mem(studio) -> dict:
    mem = getattr(studio, '_sub_mem', None)
    if mem is None:
        base = {
            'episodes': {},
            'webdav_view': {'root': '', 'url': '', 'dirs': [], 'tracks': []},
            'index_results': [],
            'index_query': '',
            'selected_feed': '',
            'feed_page': 0,
            'ep_page': 0,
            'idx_page': 0,
            'cache_page': 0,
            'dav_page': 0,
            'progress_tick': {},
        }
        try:
            setattr(studio, '_sub_mem', base)
            mem = base
        except AttributeError:
            mem = _FALLBACK_MEM.setdefault(id(studio), base)
    return mem


def _state(studio) -> dict:
    sub = studio.db.setdefault('subscriptions', {})
    if not isinstance(sub.get('feeds'), list):
        sub['feeds'] = []
    if not isinstance(sub.get('webdav'), list):
        sub['webdav'] = []
    if not isinstance(sub.get('cache'), dict):
        sub['cache'] = {}
    if not isinstance(sub.get('progress'), dict):
        sub['progress'] = {}
    limit = sub.get('cache_limit_mb', DEFAULT_CACHE_LIMIT_MB)
    if not isinstance(limit, int) or isinstance(limit, bool):
        limit = DEFAULT_CACHE_LIMIT_MB
    sub['cache_limit_mb'] = max(MIN_CACHE_LIMIT_MB, min(MAX_CACHE_LIMIT_MB, limit))
    return sub


def is_signed_url(url: str) -> bool:
    """Return True if URL carries query parameters indicative of a signed or auth URL."""
    p = parse.urlsplit(str(url or '').strip())
    if p.username is not None or p.password is not None:
        return True
    if not p.query:
        return False
    for name, _ in parse.parse_qsl(p.query, keep_blank_values=True):
        low = name.casefold()
        if low in _SIGNED_PARAMS or low.startswith(_SIGNED_PREFIXES):
            return True
    return False


def _is_public_ip(raw_ip: str) -> bool:
    ip = ipaddress.ip_address(raw_ip)
    mapped = getattr(ip, 'ipv4_mapped', None)
    if mapped is not None:
        ip = mapped
    return bool(
        ip.is_global
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_multicast
        and not ip.is_reserved
        and not ip.is_unspecified
    )


def checked_public_url(url: str, *, allow_query: bool = True, allow_signed: bool = False) -> str:
    """Validate an HTTPS public URL with no plaintext credentials or private IPs."""
    url = str(url or '').strip()
    if not url or any(ord(c) < 33 for c in url) or '\\' in url:
        raise ValueError('无效 URL')
    p = parse.urlsplit(url)
    if (
        not p.hostname
        or p.scheme != 'https'
        or p.port not in (443, None)
        or p.username is not None
        or p.password is not None
        or p.fragment
    ):
        raise ValueError('仅支持无凭据的公开 HTTPS 地址')
    if not allow_query and p.query:
        raise ValueError('该地址不允许查询参数')
    if not allow_signed and is_signed_url(url):
        raise ValueError('不允许保存签名或鉴权 URL')
    feeds.checked(url)
    infos = socket.getaddrinfo(p.hostname, 443)
    if not infos or not all(_is_public_ip(info[4][0]) for info in infos):
        raise ValueError('拒绝访问内网或保留地址')
    return url


class _SafeRedirectHandler(request.HTTPRedirectHandler):
    """Redirect handler that rejects redirects to private IPs, HTTP, or credentials."""

    max_redirects = 3

    def __init__(self, *, allow_query: bool = True, allow_signed: bool = False, same_host_only: bool = False):
        self.allow_query = allow_query
        self.allow_signed = allow_signed
        self.same_host_only = same_host_only

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        hops = getattr(req, '_sub_hops', 0) + 1
        if hops > self.max_redirects:
            raise ValueError('重定向次数过多')
        target = parse.urljoin(req.full_url, newurl)
        checked_public_url(target, allow_query=self.allow_query, allow_signed=self.allow_signed)
        if self.same_host_only:
            if parse.urlsplit(target).hostname != parse.urlsplit(req.full_url).hostname:
                raise ValueError('拒绝跨主机重定向')
        new_req = request.Request(
            target,
            data=req.data if code in (307, 308) else None,
            headers={k: v for k, v in req.header_items() if k.casefold() not in ('authorization', 'cookie')},
            method=req.get_method() if code in (307, 308) else 'GET',
        )
        new_req._sub_hops = hops
        return new_req


def _open_public(req: request.Request, *, timeout: float = 10, allow_query: bool = True,
                 allow_signed: bool = False, allow_redirect: bool = True, same_host_only: bool = False):
    checked_public_url(req.full_url, allow_query=allow_query, allow_signed=allow_signed)
    if allow_redirect:
        handler = _SafeRedirectHandler(
            allow_query=allow_query, allow_signed=allow_signed, same_host_only=same_host_only
        )
    else:
        handler = feeds.Direct()
    return request.build_opener(handler).open(req, timeout=timeout)


def _offline(studio) -> bool:
    perms = getattr(studio.e, 'permissions', None) or {}
    return bool(perms.get('offline'))


def _cache_dir(studio) -> Path:
    d = Path(studio.e.home) / 'subscriptions_cache'
    d.mkdir(parents=True, exist_ok=True)
    return d


def _safe_cache_path(cache_dir: Path, filename: str) -> Path | None:
    if not filename or not re.fullmatch(r'[A-Za-z0-9_.-]+', filename):
        return None
    base = cache_dir.resolve()
    candidate = (base / filename).resolve()
    if candidate.parent != base:
        return None
    return candidate


def _item_id(item) -> str:
    if isinstance(item, str):
        return item.strip()
    if isinstance(item, dict):
        ident = str(item.get('id') or '').strip()
        if ident:
            return ident
        radio = str(item.get('radio') or '').strip()
        if radio and not is_signed_url(radio):
            return 'l' + hashlib.sha256(radio.encode()).hexdigest()[:20]
    return ''


def _clean_song(ep: dict, cache_dir: Path | None = None, cache_entry: dict | None = None) -> dict:
    song = dict(ep,episode=True)
    if cache_dir is not None and cache_entry:
        local = _safe_cache_path(cache_dir, cache_entry.get('file', ''))
        if local and local.is_file():
            song['path'] = str(local)
            song.pop('radio', None)
            if cache_entry.get('fmt'):
                song['fmt'] = cache_entry['fmt']
            return song
    if song.get('radio'):
        song.pop('path', None)
    return song


def _sync_song_entry(studio, ep: dict) -> dict:
    state = _state(studio)
    ep_id = ep.get('id', '')
    cache_entry = state['cache'].get(ep_id)
    cache_dir = _cache_dir(studio)
    song = _clean_song(ep, cache_dir, cache_entry)
    if ep_id:
        studio.e.songs[ep_id] = song
    return song


def _all_session_episodes(studio) -> list[dict]:
    mem = _mem(studio)
    seen = {}
    for feed_eps in mem['episodes'].values():
        for ep in feed_eps:
            seen[ep['id']] = ep
    return list(seen.values())


def _find_episode(studio, ep_id: str) -> dict | None:
    mem = _mem(studio)
    for feed_eps in mem['episodes'].values():
        for ep in feed_eps:
            if ep.get('id') == ep_id:
                return ep
    for t in mem['webdav_view'].get('tracks', []):
        if t.get('id') == ep_id:
            return t
    if ep_id in studio.e.songs:
        return studio.e.songs[ep_id]
    cache_entry = _state(studio)['cache'].get(ep_id)
    if cache_entry:
        return {
            'id': ep_id,
            'name': cache_entry.get('name', ep_id),
            'artist': cache_entry.get('artist', '播客'),
            'album': cache_entry.get('album', '离线缓存'),
            'dur': 0,
            'fmt': cache_entry.get('fmt', 'MP3'),
        }
    return None


def _prune_cache(studio, state: dict, cache_dir: Path) -> int:
    limit_bytes = state['cache_limit_mb'] * 1024 * 1024
    cache = state['cache']
    valid = []
    stale_keys = []
    for key, meta in list(cache.items()):
        p = _safe_cache_path(cache_dir, meta.get('file', ''))
        if not p or not p.is_file():
            stale_keys.append(key)
            continue
        size = p.stat().st_size
        meta['size'] = size
        valid.append((meta.get('cached_at', 0.0), key, p, size))
    for k in stale_keys:
        cache.pop(k, None)
    total = sum(x[3] for x in valid)
    valid.sort(key=lambda x: x[0])
    removed = 0
    for _, key, path, size in valid:
        if total <= limit_bytes:
            break
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        cache.pop(key, None)
        total -= size
        removed += 1
        ep = _find_episode(studio, key)
        if ep and ep.get('radio'):
            studio.e.songs[key] = dict(ep)
        elif key in studio.e.songs:
            studio.e.songs[key].pop('path', None)
    return removed


def _cache_usage(state: dict) -> tuple[int, int]:
    total = sum(int(v.get('size', 0)) for v in state['cache'].values())
    return total, state['cache_limit_mb']


def resume(studio, item) -> float:
    """Return saved playback resume position in seconds as float."""
    ident = _item_id(item)
    if not ident:
        return 0.0
    entry = _state(studio)['progress'].get(ident)
    if isinstance(entry, dict):
        pos = entry.get('pos', 0.0)
    else:
        pos = entry
    if isinstance(pos, (int, float)) and not isinstance(pos, bool) and math.isfinite(pos) and pos > 0:
        return float(pos)
    return 0.0


def progress(studio, item, pos) -> bool:
    """Record playback resume position from main loop with throttling."""
    ident = _item_id(item)
    if not ident:
        return False
    if not isinstance(pos, (int, float)) or isinstance(pos, bool) or not math.isfinite(pos) or pos < 0:
        return False
    now = time.monotonic()
    mem = _mem(studio)
    tick_state = mem['progress_tick']
    last_id = tick_state.get('id')
    last_t = tick_state.get('time', -1e9)
    if ident == last_id and (now - last_t) < PROGRESS_THROTTLE:
        return False
    state = _state(studio)
    prog = state['progress']
    val = round(float(pos), 3)
    if val <= 0.0:
        prog.pop(ident, None)
    else:
        prog[ident] = {'pos': val, 'updated': time.time()}
        if len(prog) > MAX_PROGRESS_ITEMS:
            victims = sorted(prog.items(), key=lambda kv: kv[1].get('updated', 0.0))
            for k, _ in victims[:len(prog) - MAX_PROGRESS_ITEMS]:
                prog.pop(k, None)
    tick_state['id'] = ident
    tick_state['time'] = now
    studio.save()
    return True


def _feed_id(url: str) -> str:
    return hashlib.sha256(url.encode()).hexdigest()[:12]


def _fetch_feed_worker(url: str, preferred_name: str = '', feed_id: str | None = None) -> dict:
    url = checked_public_url(url, allow_signed=False)
    eps = feeds.discover(url)
    inferred = preferred_name.strip() if preferred_name else ''
    if not inferred and eps:
        inferred = str(eps[0].get('artist') or '').strip()
    if not inferred:
        inferred = parse.urlsplit(url).hostname or '播客'
    return {
        'ok': True,
        'feed_id': feed_id or _feed_id(url),
        'url': url,
        'name': inferred[:60],
        'episodes': eps,
    }


def _refresh_all_worker(feed_specs: list[tuple[str, str, str]]) -> list[dict]:
    out = []
    for fid, url, name in feed_specs:
        try:
            out.append(_fetch_feed_worker(url, name, fid))
        except Exception as exc:
            out.append({'ok': False, 'feed_id': fid, 'url': url, 'name': name, 'error': type(exc).__name__})
    return out


def _audio_ext_from_response(url: str, content_type: str) -> str:
    path_ext = Path(parse.urlsplit(url).path).suffix.lower()
    if path_ext in AUDIO_EXTS:
        return path_ext
    ctype = (content_type or '').split(';', 1)[0].strip().lower()
    mapping = {
        'audio/mpeg': '.mp3',
        'audio/mp3': '.mp3',
        'audio/mp4': '.m4a',
        'audio/x-m4a': '.m4a',
        'audio/aac': '.aac',
        'audio/ogg': '.ogg',
        'application/ogg': '.ogg',
        'audio/opus': '.opus',
        'audio/flac': '.flac',
        'audio/wav': '.wav',
        'audio/x-wav': '.wav',
    }
    return mapping.get(ctype, '.mp3')


def _download_episode_worker(ep: dict, cache_dir: Path, max_bytes: int) -> dict:
    url = checked_public_url(ep.get('radio', ''), allow_signed=True)
    ep_id = str(ep.get('id') or '')
    if not re.fullmatch(r'[A-Za-z0-9_-]+', ep_id):
        raise ValueError('无效节目 ID')
    req = request.Request(url, headers={'User-Agent': 'MP-Solo/1'})
    cap = min(max_bytes, MAX_EPISODE_BYTES)
    with _open_public(req, timeout=15, allow_signed=True, allow_redirect=True) as resp:
        ctype = (resp.headers.get_content_type() or '').lower()
        ext = _audio_ext_from_response(resp.geturl() or url, ctype)
        if not (ctype.startswith('audio/') or ctype == 'application/ogg' or (ctype == 'application/octet-stream' and Path(parse.urlsplit(url).path).suffix.lower() in AUDIO_EXTS)):
            raise ValueError('响应非音频内容')
        clen = resp.headers.get('Content-Length')
        if clen and clen.isdigit() and int(clen) > cap:
            raise ValueError('单集大小超出缓存上限')
        filename = f'{ep_id}{ext}'
        final_path = _safe_cache_path(cache_dir, filename)
        part_path = _safe_cache_path(cache_dir, f'{ep_id}.part')
        if not final_path or not part_path:
            raise ValueError('缓存路径无效')
        total = 0
        try:
            with part_path.open('wb') as fh:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > cap:
                        raise ValueError('单集大小超出缓存上限')
                    fh.write(chunk)
            part_path.replace(final_path)
        except Exception:
            part_path.unlink(missing_ok=True)
            raise
    return {
        'id': ep_id,
        'file': filename,
        'size': total,
        'name': str(ep.get('name') or ep_id)[:180],
        'artist': str(ep.get('artist') or '播客')[:120],
        'album': str(ep.get('album') or '网络音频')[:120],
        'feed_id': str(ep.get('feed_id') or ''),
        'fmt': ext[1:].upper(),
        'cached_at': time.time(),
    }


def parse_podcast_index(body: bytes) -> list[dict]:
    """Parse public podcast directory JSON response and validate public HTTPS feed URLs."""
    data = json.loads(body.decode('utf-8'))
    raw_items = data.get('results') or data.get('feeds') or []
    hits = []
    seen = set()
    for entry in raw_items[:30]:
        if not isinstance(entry, dict):
            continue
        raw_feed = entry.get('feedUrl') or entry.get('url') or ''
        try:
            feed_url = checked_public_url(raw_feed, allow_signed=False)
        except (OSError, ValueError):
            continue
        if feed_url in seen:
            continue
        seen.add(feed_url)
        title = str(entry.get('collectionName') or entry.get('title') or parse.urlsplit(feed_url).hostname or '播客')[:120]
        author = str(entry.get('artistName') or entry.get('author') or '公开播客')[:80]
        hits.append({'name': title, 'artist': author, 'feedUrl': feed_url})
    return hits


def _search_podcast_index_worker(query: str) -> dict:
    q = str(query or '').strip()
    if not q:
        return {'query': '', 'results': []}
    search_url = f'https://itunes.apple.com/search?media=podcast&entity=podcast&limit=15&term={parse.quote(q)}'
    req = request.Request(search_url, headers={'User-Agent': 'MP-Solo/1'})
    with _open_public(req, timeout=8, allow_query=True, allow_signed=False, allow_redirect=True) as resp:
        raw = resp.read(MAX_BODY_BYTES + 1)
    if len(raw) > MAX_BODY_BYTES:
        raise ValueError('索引响应过大')
    return {'query': q, 'results': parse_podcast_index(raw)}


def parse_webdav_propfind(base_url: str, body: bytes) -> tuple[list[dict], list[dict]]:
    """Parse WebDAV PROPFIND XML safely into subdirectories and audio track dicts."""
    base_url = checked_public_url(base_url, allow_query=False, allow_signed=False)
    upper = body.upper()
    if b'<!DOCTYPE' in upper or b'<!ENTITY' in upper:
        raise ValueError('拒绝包含 DOCTYPE/ENTITY 的 XML')
    doc = ET.fromstring(body)
    base_norm = parse.urlsplit(base_url).path.rstrip('/')
    host = parse.urlsplit(base_url).hostname or 'WebDAV'
    dir_label = parse.unquote(Path(base_norm).name) or host
    dirs = []
    tracks = []
    seen_urls = set()

    for resp_el in doc.findall('.//{*}response'):
        href = (resp_el.findtext('{*}href') or '').strip()
        if not href:
            continue
        item_url = parse.urljoin(base_url, href)
        try:
            item_url = checked_public_url(item_url, allow_query=False, allow_signed=False)
        except (OSError, ValueError):
            continue
        item_path = parse.urlsplit(item_url).path.rstrip('/')
        if parse.urlsplit(item_url).hostname != host:
            continue
        if item_path == base_norm or item_url in seen_urls:
            continue
        seen_urls.add(item_url)

        propstats = resp_el.findall('{*}propstat')
        active_prop = None
        for ps in propstats:
            st = (ps.findtext('{*}status') or '200').strip()
            if ' 200 ' in f' {st} ' or st == '200':
                active_prop = ps.find('{*}prop')
                break
        if active_prop is None and propstats:
            continue
        if active_prop is None:
            active_prop = resp_el.find('{*}prop')

        is_col = False
        ctype = ''
        size = 0
        display = ''
        if active_prop is not None:
            rtype = active_prop.find('{*}resourcetype')
            if rtype is not None and rtype.find('{*}collection') is not None:
                is_col = True
            ctype = (active_prop.findtext('{*}getcontenttype') or '').split(';', 1)[0].strip().lower()
            raw_len = (active_prop.findtext('{*}getcontentlength') or '').strip()
            if raw_len.isdigit():
                size = int(raw_len)
            display = (active_prop.findtext('{*}displayname') or '').strip()

        raw_name = parse.unquote(Path(item_path).name) or host
        name = (display or raw_name)[:180]
        if is_col or href.endswith('/'):
            dir_url = item_url if item_url.endswith('/') else item_url + '/'
            dirs.append({'name': name, 'url': dir_url})
            continue

        ext = Path(item_path).suffix.lower()
        if not (ctype.startswith('audio/') or ctype == 'application/ogg' or ext in AUDIO_EXTS):
            continue
        fmt = ext[1:].upper() if ext in AUDIO_EXTS else 'HTTPS'
        tracks.append({
            'id': 'l' + hashlib.sha256(item_url.encode()).hexdigest()[:20],
            'name': name,
            'artist': dir_label[:120],
            'album': 'WebDAV',
            'dur': 0,
            'radio': item_url,
            'fmt': fmt,
            'size': size,
        })
    return dirs, tracks


def fetch_webdav_dir(url: str) -> dict:
    """Execute anonymous read-only HTTPS PROPFIND Depth:1 on a public WebDAV directory."""
    url = checked_public_url(url, allow_query=False, allow_signed=False)
    req = request.Request(
        url,
        data=_PROPFIND_BODY,
        method='PROPFIND',
        headers={
            'Depth': '1',
            'Content-Type': 'application/xml; charset=utf-8',
            'User-Agent': 'MP-Solo/1',
        },
    )
    try:
        with _open_public(
            req, timeout=10, allow_query=False, allow_signed=False, allow_redirect=True, same_host_only=True
        ) as resp:
            if resp.status not in (200, 207):
                raise ValueError(f'WebDAV HTTP {resp.status}')
            raw = resp.read(MAX_BODY_BYTES + 1)
    except error.HTTPError as exc:
        exc.close()
        if exc.code in (401, 403):
            raise ValueError('仅支持匿名公开 WebDAV，拒绝凭据') from exc
        raise
    if len(raw) > MAX_BODY_BYTES:
        raise ValueError('WebDAV 列表过大')
    dirs, tracks = parse_webdav_propfind(url, raw)
    return {'url': url, 'dirs': dirs, 'tracks': tracks}


def _apply_feed_result(studio, res: dict) -> tuple[str, int]:
    state = _state(studio)
    mem = _mem(studio)
    if not res.get('ok'):
        for f in state['feeds']:
            if f['id'] == res.get('feed_id'):
                f['status'] = 'error'
                f['error'] = str(res.get('error') or '刷新失败')[:40]
        return 'error', 0

    url = checked_public_url(res['url'], allow_signed=False)
    fid = res.get('feed_id') or _feed_id(url)
    episodes = [dict(ep, feed_id=fid) for ep in (res.get('episodes') or [])]
    feed = next((f for f in state['feeds'] if f['id'] == fid or f['url'] == url), None)
    if feed is None:
        feed = {
            'id': fid,
            'name': str(res.get('name') or '播客')[:60],
            'url': url,
            'updated': 0.0,
            'status': 'ok',
            'new_count': 0,
            'error': '',
            'known_ids': [],
        }
        state['feeds'].append(feed)
    old_known = set(feed.get('known_ids') or [])
    new_ids = [ep['id'] for ep in episodes]
    new_count = sum(1 for eid in new_ids if eid not in old_known)
    merged_known = list(dict.fromkeys(new_ids + list(feed.get('known_ids') or [])))[:MAX_KNOWN_IDS]
    feed['known_ids'] = merged_known
    feed['updated'] = time.time()
    feed['new_count'] = new_count
    feed['status'] = 'updated' if new_count else 'ok'
    feed['error'] = ''

    for ep in episodes:
        ep['album'] = feed['name']
        _sync_song_entry(studio, ep)
    mem['episodes'][fid] = episodes
    if episodes:
        studio.e.emit(items=[studio.e.songs[ep['id']] for ep in episodes if ep['id'] in studio.e.songs])
    return feed['status'], new_count


def complete(studio, cmd, result) -> None:
    """Handle completion of background jobs submitted via studio.e.job."""
    state = _state(studio)
    mem = _mem(studio)
    if cmd in ('subscriptions_add', 'subscriptions_refresh'):
        status, new_count = _apply_feed_result(studio, result or {})
        fid = (result or {}).get('feed_id', '')
        if cmd == 'subscriptions_add' and fid:
            mem['selected_feed'] = fid
            mem['ep_page'] = 0
            studio.key = 'subscriptions_episodes'
        if status == 'error':
            studio.e.note('订阅刷新失败')
        else:
            studio.e.note(f'订阅已更新，新增 {new_count} 集' if new_count else '订阅已刷新，暂无新节目')
    elif cmd == 'subscriptions_refresh_all':
        total_new = 0
        errors = 0
        for item in (result or []):
            st, cnt = _apply_feed_result(studio, item)
            total_new += cnt
            if st == 'error':
                errors += 1
        studio.e.note(f'刷新完成：新增 {total_new} 集' + (f'，{errors} 个失败' if errors else ''))
    elif cmd == 'subscriptions_cache_ep':
        if result and result.get('id'):
            ep_id = result['id']
            state['cache'][ep_id] = result
            pruned = _prune_cache(studio, state, _cache_dir(studio))
            ep = _find_episode(studio, ep_id) or result
            _sync_song_entry(studio, ep)
            studio.e.emit(items=[studio.e.songs[ep_id]])
            studio.e.note(f"已离线缓存：{result['name'][:20]}" + (f'（清理 {pruned} 集旧缓存）' if pruned else ''))
    elif cmd == 'subscriptions_index_search':
        if isinstance(result, dict):
            mem['index_query'] = result.get('query', mem.get('index_query', ''))
            mem['index_results'] = list(result.get('results') or [])
            mem['idx_page'] = 0
            studio.e.note(f"索引检索完成：{len(mem['index_results'])} 个播客")
    elif cmd == 'subscriptions_webdav_list':
        if isinstance(result, dict) and result.get('url'):
            url = checked_public_url(result['url'], allow_query=False, allow_signed=False)
            tracks = list(result.get('tracks') or [])
            for tr in tracks:
                _sync_song_entry(studio, tr)
            if tracks:
                studio.e.emit(items=[studio.e.songs[tr['id']] for tr in tracks if tr['id'] in studio.e.songs])
            view = mem['webdav_view']
            if not view.get('root') or not url.startswith(view['root']):
                view['root'] = url
            view['url'] = url
            view['dirs'] = list(result.get('dirs') or [])
            view['tracks'] = tracks
            mem['dav_page'] = 0
            studio.key = 'subscriptions_webdav'
            studio.e.note(f"WebDAV：{len(view['dirs'])} 个目录，{len(tracks)} 个音频")
    studio.save()
    if callable(getattr(studio, 'render', None)):
        studio.render()


def _parse_feed_input(raw_value: str) -> tuple[str, str]:
    text = str(raw_value or '').strip()
    if text.startswith('{'):
        spec = feeds.manifest(text)
        url = checked_public_url(spec['url'], allow_query=False, allow_signed=False)
        return url, spec['name']
    text = text.strip('"').strip()
    url = checked_public_url(text, allow_signed=False)
    return url, ''


def handle(studio, cmd, value=None) -> None:
    """Handle subscriptions_* extension commands on main thread."""
    state = _state(studio)
    mem = _mem(studio)
    e = studio.e

    if cmd == 'subscriptions_add':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        try:
            url, name = _parse_feed_input(value)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            e.note('仅支持公开 HTTPS 订阅源或标准 JSON 声明，拒绝凭据与签名地址')
            return
        e.job(('extension', STEM, cmd, e.login_id), _fetch_feed_worker, url, name)
        e.note('正在添加并读取订阅源…')
        return

    if cmd == 'subscriptions_refresh':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        fid = str(value or mem.get('selected_feed') or '')
        feed = next((f for f in state['feeds'] if f['id'] == fid), None)
        if not feed:
            e.note('未找到对应订阅')
            return
        try:
            url = checked_public_url(feed['url'], allow_signed=False)
        except (OSError, ValueError):
            e.note('订阅地址不符合安全规则')
            return
        e.job(('extension', STEM, cmd, e.login_id), _fetch_feed_worker, url, feed['name'], feed['id'])
        e.note('正在刷新订阅…')
        return

    if cmd == 'subscriptions_refresh_all':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        specs = []
        for f in state['feeds']:
            try:
                specs.append((f['id'], checked_public_url(f['url'], allow_signed=False), f['name']))
            except (OSError, ValueError):
                f['status'] = 'error'
                f['error'] = '地址无效'
        if not specs:
            e.note('暂无可刷新的订阅')
            return
        e.job(('extension', STEM, cmd, e.login_id), _refresh_all_worker, specs)
        e.note('正在刷新全部订阅…')
        return

    if cmd == 'subscriptions_select':
        fid = str(value or '')
        if any(f['id'] == fid for f in state['feeds']):
            mem['selected_feed'] = fid
            mem['ep_page'] = 0
            studio.key = 'subscriptions_episodes'
        return

    if cmd == 'subscriptions_rename':
        fid = mem.get('selected_feed', '')
        new_name = ''
        if isinstance(value, dict):
            fid = str(value.get('id') or fid)
            new_name = str(value.get('name') or '')
        else:
            raw = str(value or '').strip()
            if '|' in raw:
                left, right = raw.split('|', 1)
                if any(f['id'] == left.strip() for f in state['feeds']):
                    fid = left.strip()
                    new_name = right
                else:
                    new_name = raw
            else:
                new_name = raw
        new_name = re.sub(r'[\r\n\t]+', ' ', new_name).strip()[:60]
        feed = next((f for f in state['feeds'] if f['id'] == fid), None)
        if not feed or not new_name:
            e.note('请输入有效的订阅名称')
            return
        feed['name'] = new_name
        for ep in mem['episodes'].get(fid, []):
            ep['album'] = new_name
            if ep['id'] in e.songs:
                e.songs[ep['id']]['album'] = new_name
        studio.save()
        e.note(f'已重命名为 {new_name}')
        return

    if cmd == 'subscriptions_remove':
        fid = str(value or '')
        before = len(state['feeds'])
        state['feeds'] = [f for f in state['feeds'] if f['id'] != fid]
        mem['episodes'].pop(fid, None)
        if mem.get('selected_feed') == fid:
            mem['selected_feed'] = ''
        if len(state['feeds']) < before:
            studio.save()
            e.note('已移除订阅')
        return

    if cmd == 'subscriptions_cache_ep':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        ep_id = str(value or '')
        ep = _find_episode(studio, ep_id)
        if not ep or not ep.get('radio'):
            e.note('未找到可缓存的网络节目')
            return
        try:
            checked_public_url(ep['radio'], allow_signed=True)
        except (OSError, ValueError):
            e.note('仅支持从公开 HTTPS 地址缓存')
            return
        limit_bytes = state['cache_limit_mb'] * 1024 * 1024
        e.job(('extension', STEM, cmd, e.login_id), _download_episode_worker, dict(ep), _cache_dir(studio), limit_bytes)
        e.note('正在缓存节目到本地…')
        return

    if cmd == 'subscriptions_uncache':
        ep_id = str(value or '')
        entry = state['cache'].pop(ep_id, None)
        if entry:
            p = _safe_cache_path(_cache_dir(studio), entry.get('file', ''))
            if p and p.is_file():
                p.unlink(missing_ok=True)
            ep = _find_episode(studio, ep_id)
            if ep and ep.get('radio'):
                e.songs[ep_id] = dict(ep)
            elif ep_id in e.songs:
                e.songs[ep_id].pop('path', None)
            studio.save()
            e.note('已删除离线缓存')
        return

    if cmd == 'subscriptions_clear_cache':
        cdir = _cache_dir(studio)
        for ep_id, entry in list(state['cache'].items()):
            p = _safe_cache_path(cdir, entry.get('file', ''))
            if p and p.is_file():
                p.unlink(missing_ok=True)
            ep = _find_episode(studio, ep_id)
            if ep and ep.get('radio'):
                e.songs[ep_id] = dict(ep)
            elif ep_id in e.songs:
                e.songs[ep_id].pop('path', None)
        state['cache'].clear()
        studio.save()
        e.note('已清空全部离线缓存')
        return

    if cmd == 'subscriptions_cache_limit':
        try:
            mb = int(value)
        except (TypeError, ValueError):
            return
        state['cache_limit_mb'] = max(MIN_CACHE_LIMIT_MB, min(MAX_CACHE_LIMIT_MB, mb))
        pruned = _prune_cache(studio, state, _cache_dir(studio))
        studio.save()
        e.note(f"缓存上限已设为 {state['cache_limit_mb']} MB" + (f'（清理 {pruned} 集）' if pruned else ''))
        return

    if cmd in ('subscriptions_play', 'subscriptions_enqueue'):
        ep_id = str(value or '')
        ep = _find_episode(studio, ep_id)
        if not ep:
            e.note('未找到对应节目')
            return
        song = _sync_song_entry(studio, ep)
        if not song.get('path') and _offline(studio):
            e.note('离线模式仅可播放已缓存节目')
            return
        if not song.get('path') and not song.get('radio'):
            e.note('节目缺少可播放来源')
            return
        e.emit(items=[song])
        if cmd == 'subscriptions_enqueue':
            e.route('cmd', ['batch', [ep_id]])
        else:
            res = resume(studio, song)
            e.route('cmd', ['list', [ep_id], 0])
            if res > 0:
                e.note(f'从断点 {res:.0f}s 开始播放')
        return

    if cmd == 'subscriptions_index_search':
        q = str(value or '').strip()[:80]
        mem['index_query'] = q
        mem['idx_page'] = 0
        if not q:
            mem['index_results'] = []
            return
        if _offline(studio):
            e.note('离线模式仅检索已订阅节目索引')
            return
        e.job(('extension', STEM, cmd, e.login_id), _search_podcast_index_worker, q)
        e.note('正在检索公开播客索引…')
        return

    if cmd == 'subscriptions_index_clear':
        mem['index_query'] = ''
        mem['index_results'] = []
        mem['idx_page'] = 0
        return

    if cmd == 'subscriptions_webdav_add':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        raw = str(value or '').strip().strip('"').strip()
        try:
            url = checked_public_url(raw, allow_query=False, allow_signed=False)
        except (OSError, ValueError):
            e.note('仅支持匿名公开 HTTPS WebDAV 地址，拒绝明文凭据或查询参数')
            return
        if not url.endswith('/'):
            url += '/'
        did = _feed_id(url)
        existing = next((d for d in state['webdav'] if d['id'] == did or d['url'] == url), None)
        if not existing:
            name = parse.unquote(Path(parse.urlsplit(url).path.rstrip('/')).name) or (parse.urlsplit(url).hostname or 'WebDAV')
            state['webdav'].append({'id': did, 'name': name[:40], 'url': url})
            studio.save()
        mem['webdav_view']['root'] = url
        e.job(('extension', STEM, 'subscriptions_webdav_list', e.login_id), fetch_webdav_dir, url)
        e.note('正在读取匿名 WebDAV 目录…')
        return

    if cmd == 'subscriptions_webdav_list':
        if _offline(studio):
            e.note('当前为离线模式')
            return
        raw = str(value or mem['webdav_view'].get('url') or '').strip()
        try:
            url = checked_public_url(raw, allow_query=False, allow_signed=False)
        except (OSError, ValueError):
            e.note('WebDAV 地址无效或包含凭据')
            return
        if not url.endswith('/'):
            url += '/'
        e.job(('extension', STEM, cmd, e.login_id), fetch_webdav_dir, url)
        e.note('正在读取目录…')
        return

    if cmd == 'subscriptions_webdav_up':
        view = mem['webdav_view']
        cur = view.get('url', '')
        root = view.get('root', '')
        if not cur or cur.rstrip('/') == root.rstrip('/'):
            view['url'] = ''
            view['dirs'] = []
            view['tracks'] = []
            mem['dav_page'] = 0
            return
        parent = parse.urljoin(cur.rstrip('/'), '.')
        if not parent.endswith('/'):
            parent += '/'
        if root and not parent.startswith(root):
            view['url'] = ''
            view['dirs'] = []
            view['tracks'] = []
            return
        if _offline(studio):
            e.note('当前为离线模式')
            return
        e.job(('extension', STEM, 'subscriptions_webdav_list', e.login_id), fetch_webdav_dir, parent)
        return

    if cmd == 'subscriptions_webdav_roots':
        mem['webdav_view']['url'] = ''
        mem['webdav_view']['dirs'] = []
        mem['webdav_view']['tracks'] = []
        mem['dav_page'] = 0
        return

    if cmd == 'subscriptions_webdav_del':
        did = str(value or '')
        state['webdav'] = [d for d in state['webdav'] if d['id'] != did]
        studio.save()
        e.note('已移除 WebDAV 目录')
        return

    page_map = {
        'subscriptions_page': 'feed_page',
        'subscriptions_ep_page': 'ep_page',
        'subscriptions_idx_page': 'idx_page',
        'subscriptions_cache_page': 'cache_page',
        'subscriptions_dav_page': 'dav_page',
    }
    if cmd in page_map:
        try:
            delta = int(value or 0)
        except (TypeError, ValueError):
            delta = 0
        mem[page_map[cmd]] = max(0, mem.get(page_map[cmd], 0) + delta)


def _paginate(items: list, page: int, size: int) -> tuple[list, int, int]:
    total_pages = max(1, math.ceil(len(items) / size))
    cur = page % total_pages
    return items[cur * size:(cur + 1) * size], cur, total_pages


def _local_index_hits(studio, query: str) -> list[dict]:
    q = query.casefold().strip()
    eps = _all_session_episodes(studio)
    if not q:
        return eps
    return [
        ep for ep in eps
        if q in str(ep.get('name', '')).casefold()
        or q in str(ep.get('artist', '')).casefold()
        or q in str(ep.get('album', '')).casefold()
    ]


def screen(studio, key: str) -> tuple[str, str, list]:
    """Build (title, subtitle, rows) for subscriptions and subscriptions_* subkeys."""
    from studio import row, btn, op, clip, goto

    state = _state(studio)
    mem = _mem(studio)
    feeds_list = state['feeds']
    cache_map = state['cache']
    davs = state['webdav']
    used_bytes, limit_mb = _cache_usage(state)
    used_mb = used_bytes / 1_048_576
    all_eps = _all_session_episodes(studio)
    new_total = sum(int(f.get('new_count', 0)) for f in feeds_list)

    if key == 'subscriptions_feeds':
        title = '订阅管理'
        subtitle = f'共 {len(feeds_list)} 个公开 HTTPS 订阅'
        slice_items, cur, pages = _paginate(feeds_list, mem['feed_page'], FEEDS_PER_PAGE)
        mem['feed_page'] = cur
        rows = [row('订阅源', 'RSS / Atom / JSON 声明', clip('添加源', 'subscriptions_add'), op('全刷新', 'subscriptions_refresh_all'), goto('返回', 'subscriptions'))]
        for f in slice_items:
            st_map = {'updated': f"新 {f.get('new_count', 0)}", 'ok': '已最新', 'error': f.get('error') or '失败'}
            desc = st_map.get(f.get('status', 'ok'), '待刷新')
            rows.append(row(f['name'], desc, op('打开', 'subscriptions_select', f['id']), op('刷新', 'subscriptions_refresh', f['id']), op('删除', 'subscriptions_remove', f['id'])))
        rows.append(row(f'第 {cur + 1}/{pages} 页', '打开后可改名与缓存', op('上一页', 'subscriptions_page', -1), op('下一页', 'subscriptions_page', 1)))
        return title, subtitle, rows[:5]

    if key == 'subscriptions_episodes':
        fid = mem.get('selected_feed', '')
        feed = next((f for f in feeds_list if f['id'] == fid), None)
        eps = mem['episodes'].get(fid, []) if feed else all_eps
        title = feed['name'] if feed else '节目列表'
        subtitle = f"{len(eps)} 集 · 新 {feed.get('new_count', 0)}" if feed else f'全部 {len(eps)} 集'
        slice_items, cur, pages = _paginate(eps, mem['ep_page'], ITEMS_PER_PAGE)
        mem['ep_page'] = cur
        if feed:
            rows = [row(feed['name'], '点击改名可粘贴新名称', op('刷新', 'subscriptions_refresh', feed['id']), clip('改名', 'subscriptions_rename'), goto('返回', 'subscriptions_feeds'))]
        else:
            rows = [row('全部节目', f'共 {len(eps)} 集', op('全刷新', 'subscriptions_refresh_all'), goto('订阅', 'subscriptions_feeds'), goto('返回', 'subscriptions'))]
        for ep in slice_items:
            eid = ep['id']
            res = resume(studio, ep)
            cached = eid in cache_map
            parts = [ep.get('artist', '')]
            if cached:
                parts.append('已缓存')
            if res > 0:
                parts.append(f'续 {res:.0f}s')
            desc = ' · '.join(p for p in parts if p)
            rows.append(row(
                ep['name'],
                desc or '网络音频',
                op('续播' if res > 0 else '播放', 'subscriptions_play', eid),
                op('入队', 'subscriptions_enqueue', eid),
                op('删缓存', 'subscriptions_uncache', eid) if cached else op('缓存', 'subscriptions_cache_ep', eid),
            ))
        rows.append(row(f'第 {cur + 1}/{pages} 页', '自动节流保存断点', op('上一页', 'subscriptions_ep_page', -1), op('下一页', 'subscriptions_ep_page', 1), goto('缓存', 'subscriptions_cache')))
        return title, subtitle, rows[:5]

    if key == 'subscriptions_index':
        q = mem.get('index_query', '')
        remote_hits = mem.get('index_results', [])
        local_hits = _local_index_hits(studio, q)
        combined = [('remote', h) for h in remote_hits] + [('local', ep) for ep in local_hits]
        title = '播客索引'
        subtitle = f'本地 {len(local_hits)} 条 · 在线 {len(remote_hits)} 条'
        slice_items, cur, pages = _paginate(combined, mem['idx_page'], ITEMS_PER_PAGE)
        mem['idx_page'] = cur
        rows = [row('检索索引', f'关键词：{q}' if q else '粘贴关键词搜索播客', clip('搜索引', 'subscriptions_index_search'), op('清空', 'subscriptions_index_clear'), goto('返回', 'subscriptions'))]
        for kind, item in slice_items:
            if kind == 'remote':
                rows.append(row(item['name'], item.get('artist', '公开播客'), op('订阅', 'subscriptions_add', item['feedUrl'])))
            else:
                eid = item['id']
                cached = eid in cache_map
                rows.append(row(item['name'], f"{item.get('artist', '')} · {'已缓存' if cached else '在线'}", op('播放', 'subscriptions_play', eid), op('入队', 'subscriptions_enqueue', eid)))
        rows.append(row(f'第 {cur + 1}/{pages} 页', '仅公开 HTTPS 播客源', op('上一页', 'subscriptions_idx_page', -1), op('下一页', 'subscriptions_idx_page', 1)))
        return title, subtitle, rows[:5]

    if key == 'subscriptions_cache':
        title = '离线缓存'
        subtitle = f'{len(cache_map)} 集 · {used_mb:.1f} / {limit_mb} MB'
        entries = sorted(cache_map.values(), key=lambda c: c.get('cached_at', 0.0), reverse=True)
        slice_items, cur, pages = _paginate(entries, mem['cache_page'], ITEMS_PER_PAGE)
        mem['cache_page'] = cur
        rows = [row('容量控制', f'上限 {limit_mb} MB', op('128M', 'subscriptions_cache_limit', 128), op('512M', 'subscriptions_cache_limit', 512), op('清缓存', 'subscriptions_clear_cache'))]
        for c in slice_items:
            eid = c['id']
            res = resume(studio, eid)
            mb = c.get('size', 0) / 1_048_576
            desc = f"{c.get('artist', '')} · {mb:.1f} MB" + (f' · 续 {res:.0f}s' if res > 0 else '')
            rows.append(row(c.get('name', eid), desc, op('续播' if res > 0 else '播放', 'subscriptions_play', eid), op('删缓存', 'subscriptions_uncache', eid)))
        rows.append(row(f'第 {cur + 1}/{pages} 页', '离线模式可播放已缓存集', op('上一页', 'subscriptions_cache_page', -1), op('下一页', 'subscriptions_cache_page', 1), goto('返回', 'subscriptions')))
        return title, subtitle, rows[:5]

    if key == 'subscriptions_webdav':
        view = mem['webdav_view']
        cur_url = view.get('url', '')
        title = 'WebDAV 目录'
        if cur_url:
            subtitle = cur_url
            combined = [('dir', d) for d in view.get('dirs', [])] + [('track', t) for t in view.get('tracks', [])]
            slice_items, cur, pages = _paginate(combined, mem['dav_page'], ITEMS_PER_PAGE)
            mem['dav_page'] = cur
            rows = [row('当前目录', cur_url, op('刷新', 'subscriptions_webdav_list', cur_url), op('上级', 'subscriptions_webdav_up'), goto('返回', 'subscriptions'))]
            for kind, item in slice_items:
                if kind == 'dir':
                    rows.append(row(item['name'], '目录', op('进入', 'subscriptions_webdav_list', item['url'])))
                else:
                    sz = item.get('size', 0)
                    sz_str = f'{sz / 1_048_576:.1f} MB' if sz > 0 else 'HTTPS'
                    rows.append(row(item['name'], f"{item.get('fmt', 'HTTPS')} · {sz_str}", op('播放', 'subscriptions_play', item['id']), op('入队', 'subscriptions_enqueue', item['id'])))
            rows.append(row(f'第 {cur + 1}/{pages} 页', '匿名 PROPFIND 只读', op('上一页', 'subscriptions_dav_page', -1), op('下一页', 'subscriptions_dav_page', 1), op('目录表', 'subscriptions_webdav_roots')))
            return title, subtitle, rows[:5]

        subtitle = f'{len(davs)} 个匿名 HTTPS 目录'
        slice_items, cur, pages = _paginate(davs, mem['dav_page'], ITEMS_PER_PAGE)
        mem['dav_page'] = cur
        rows = [row('匿名只读', '仅公开 HTTPS，拒收凭据', clip('加DAV', 'subscriptions_webdav_add'), goto('返回', 'subscriptions'))]
        for d in slice_items:
            rows.append(row(d['name'], d['url'], op('打开', 'subscriptions_webdav_list', d['url']), op('删除', 'subscriptions_webdav_del', d['id'])))
        rows.append(row(f'第 {cur + 1}/{pages} 页', '仅列出音频与子目录', op('上一页', 'subscriptions_dav_page', -1), op('下一页', 'subscriptions_dav_page', 1)))
        return title, subtitle, rows[:5]

    title = '订阅与网络源'
    subtitle = f'{len(feeds_list)} 订阅 · {len(cache_map)} 离线 ({used_mb:.1f} MB) · {len(davs)} DAV'
    rows = [
        row('播客订阅', f'{len(feeds_list)} 个订阅 · {new_total} 条更新' if new_total else f'{len(feeds_list)} 个订阅', clip('添加源', 'subscriptions_add'), op('全刷新', 'subscriptions_refresh_all'), goto('管理', 'subscriptions_feeds')),
        row('播客索引', f'{len(all_eps)} 条节目 · 断点续播', goto('节目表', 'subscriptions_episodes'), goto('搜播客', 'subscriptions_index')),
        row('离线缓存', f'{len(cache_map)} 集 · {used_mb:.1f} / {limit_mb} MB', goto('管理', 'subscriptions_cache'), op('清缓存', 'subscriptions_clear_cache')),
        row('WebDAV', f'{len(davs)} 个只读 HTTPS 目录', clip('加DAV', 'subscriptions_webdav_add'), goto('浏览', 'subscriptions_webdav')),
        row('返回来源', '仅公开 HTTPS，不存签名与凭据', goto('返回', 'sources')),
    ]
    return title, subtitle, rows
