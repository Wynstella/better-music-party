"""Synthetic offline unit tests for subscriptions.py."""

import io
import json
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib import error

import feeds
import subscriptions


class FakeHeaders(dict):
    def get_content_type(self):
        return self.get('Content-Type', 'application/octet-stream').split(';', 1)[0].strip()


class FakeResponse:
    def __init__(self, body: bytes, status: int = 200, url: str = '', headers: dict | None = None):
        self._stream = io.BytesIO(body)
        self.status = status
        self._url = url
        self.headers = FakeHeaders(headers or {})

    def read(self, n: int = -1) -> bytes:
        return self._stream.read(n)

    def geturl(self) -> str:
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class FakeEngine:
    def __init__(self, home: Path):
        self.home = home
        self.songs = {}
        self.login_id = 7
        self.permissions = {'offline': False}
        self.notes = []
        self.emitted = []
        self.routed = []
        self.jobs = []

    def note(self, msg: str):
        self.notes.append(msg)

    def emit(self, **kwargs):
        self.emitted.append(kwargs)

    def route(self, kind: str, args):
        self.routed.append((kind, args))

    def job(self, kind, fn, *args, **kwargs):
        self.jobs.append((kind, fn, args, kwargs))


class FakeStudio:
    def __init__(self, home: Path):
        self.e = FakeEngine(home)
        self.db = {}
        self.key = 'subscriptions'
        self.save_calls = 0
        self.render_calls = 0

    def save(self):
        self.save_calls += 1

    def render(self):
        self.render_calls += 1


def _public_dns(host, port, *args, **kwargs):
    mapping = {
        'localhost': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('127.0.0.1', 443))],
        '127.0.0.1': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('127.0.0.1', 443))],
        '10.0.0.1': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('10.0.0.1', 443))],
        '192.168.1.5': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('192.168.1.5', 443))],
        '169.254.169.254': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('169.254.169.254', 443))],
        'internal.example': [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('10.1.2.3', 443))],
        '::1': [(socket.AF_INET6, socket.SOCK_STREAM, 0, '', ('::1', 443, 0, 0))],
    }
    if host in mapping:
        return mapping[host]
    return [(socket.AF_INET, socket.SOCK_STREAM, 0, '', ('93.184.216.34', 443))]


SAMPLE_RSS_1 = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Tech Radio</title>
  <item>
    <title>Episode One</title>
    <enclosure url="https://podcasts.example.org/ep1.mp3" type="audio/mpeg" />
  </item>
</channel></rss>"""

SAMPLE_RSS_2 = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Tech Radio</title>
  <item>
    <title>Episode One</title>
    <enclosure url="https://podcasts.example.org/ep1.mp3" type="audio/mpeg" />
  </item>
  <item>
    <title>Episode Two</title>
    <enclosure url="https://podcasts.example.org/ep2.mp3" type="audio/mpeg" />
  </item>
</channel></rss>"""

SAMPLE_PROPFIND = b"""<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/music/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/music/live/</d:href>
    <d:propstat><d:prop><d:displayname>Live Sets</d:displayname><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/music/track01.flac</d:href>
    <d:propstat><d:prop><d:displayname>Track 01</d:displayname><d:getcontentlength>4096</d:getcontentlength><d:getcontenttype>audio/flac</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/music/readme.txt</d:href>
    <d:propstat><d:prop><d:getcontentlength>128</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>https://127.0.0.1/secret.mp3</d:href>
    <d:propstat><d:prop><d:getcontenttype>audio/mpeg</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>https://evil.other.org/phish.mp3</d:href>
    <d:propstat><d:prop><d:getcontenttype>audio/mpeg</d:getcontenttype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
</d:multistatus>"""


class SubscriptionsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name).resolve()
        self.studio = FakeStudio(self.home)
        self.dns_patch = patch('socket.getaddrinfo', side_effect=_public_dns)
        self.dns_patch.start()

    def tearDown(self):
        self.dns_patch.stop()
        self.tmp.cleanup()

    def _run_last_job(self):
        kind, fn, args, kwargs = self.studio.e.jobs[-1]
        self.assertEqual(kind[:2], ('extension', 'subscriptions'))
        self.assertEqual(kind[3], self.studio.e.login_id)
        before_routed = len(self.studio.e.routed)
        result = fn(*args, **kwargs)
        self.assertEqual(len(self.studio.e.routed), before_routed, 'worker must not start playback')
        subscriptions.complete(self.studio, kind[2], result)
        return result

    def test_url_security_and_no_private_redirects(self):
        bad_urls = [
            'http://example.org/feed.xml',
            'https://user:secret@example.org/feed.xml',
            'https://:secret@example.org/feed.xml',
            'https://127.0.0.1/feed.xml',
            'https://10.0.0.1/feed.xml',
            'https://192.168.1.5/feed.xml',
            'https://169.254.169.254/latest',
            'https://internal.example/feed.xml',
            'https://[::1]/feed.xml',
            'https://example.org/feed.xml?X-Amz-Signature=deadbeef',
            'https://example.org/feed.xml?token=secret123',
            'https://example.org:8443/feed.xml',
        ]
        for bad in bad_urls:
            with self.assertRaises(ValueError, msg=bad):
                subscriptions.checked_public_url(bad)

        # Redirect to private IP must be rejected by _SafeRedirectHandler
        handler = subscriptions._SafeRedirectHandler(allow_signed=True)
        from urllib import request
        req = request.Request('https://cdn.example.org/ep.mp3')
        with self.assertRaises(ValueError):
            handler.redirect_request(req, None, 302, 'Found', {}, 'https://192.168.1.5/internal.mp3')
        with self.assertRaises(ValueError):
            handler.redirect_request(req, None, 302, 'Found', {}, 'http://cdn.example.org/ep.mp3')
        with self.assertRaises(ValueError):
            handler.redirect_request(req, None, 302, 'Found', {}, 'https://user:pw@cdn.example.org/ep.mp3')

        # Redirect to public HTTPS CDN URL (even transient signed URL) is allowed in-flight
        nxt = handler.redirect_request(
            req, None, 302, 'Found', {}, 'https://cdn2.example.org/ep.mp3?X-Amz-Signature=abc'
        )
        self.assertTrue(nxt.full_url.startswith('https://cdn2.example.org/'))

    def test_feed_add_rename_refresh_update_state_and_manifest(self):
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                SAMPLE_RSS_1, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_add', 'https://podcasts.example.org/rss.xml')
            self.assertEqual(len(self.studio.e.jobs), 1)
            self._run_last_job()

        feeds_list = self.studio.db['subscriptions']['feeds']
        self.assertEqual(len(feeds_list), 1)
        fid = feeds_list[0]['id']
        self.assertEqual(feeds_list[0]['name'], 'Tech Radio')
        self.assertEqual(feeds_list[0]['status'], 'updated')
        self.assertEqual(feeds_list[0]['new_count'], 1)
        self.assertEqual(self.studio.key, 'subscriptions_episodes')

        # Verify song['radio'] is set per engine
        ep1_id = feeds.episode('https://podcasts.example.org/ep1.mp3', 'Episode One', 'Tech Radio')['id']
        self.assertEqual(self.studio.e.songs[ep1_id]['radio'], 'https://podcasts.example.org/ep1.mp3')

        # Rename feed and ensure rename persists across refresh
        subscriptions.handle(self.studio, 'subscriptions_rename', '极客电台')
        self.assertEqual(feeds_list[0]['name'], '极客电台')
        self.assertEqual(self.studio.e.songs[ep1_id]['album'], '极客电台')

        # Refresh with 1 new episode -> new_count == 1
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                SAMPLE_RSS_2, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_refresh', fid)
            self._run_last_job()

        self.assertEqual(feeds_list[0]['status'], 'updated')
        self.assertEqual(feeds_list[0]['new_count'], 1)
        self.assertEqual(feeds_list[0]['name'], '极客电台')

        # Refresh again with same feed -> new_count == 0, status == 'ok'
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                SAMPLE_RSS_2, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_refresh_all')
            self._run_last_job()
        self.assertEqual(feeds_list[0]['status'], 'ok')
        self.assertEqual(feeds_list[0]['new_count'], 0)

        # Manifest JSON support
        manifest_json = json.dumps({
            'version': 1,
            'name': 'Manifest Cast',
            'url': 'https://podcasts.example.org/atom.xml',
            'permissions': ['feed.read'],
        })
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                SAMPLE_RSS_1, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_add', manifest_json)
            self._run_last_job()
        self.assertEqual(len(self.studio.db['subscriptions']['feeds']), 2)
        self.assertEqual(self.studio.db['subscriptions']['feeds'][1]['name'], 'Manifest Cast')

    def test_podcast_index_search_filters_unsafe_urls(self):
        payload = json.dumps({
            'results': [
                {'collectionName': 'Good Cast', 'artistName': 'Host A', 'feedUrl': 'https://podcasts.example.org/good.xml'},
                {'collectionName': 'HTTP Cast', 'artistName': 'Bad', 'feedUrl': 'http://podcasts.example.org/bad.xml'},
                {'collectionName': 'Local Cast', 'artistName': 'Bad', 'feedUrl': 'https://127.0.0.1/bad.xml'},
                {'collectionName': 'Signed Cast', 'artistName': 'Bad', 'feedUrl': 'https://podcasts.example.org/s.xml?token=abc'},
            ]
        }).encode('utf-8')
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                payload, headers={'Content-Type': 'application/json'}
            )
            subscriptions.handle(self.studio, 'subscriptions_index_search', 'tech')
            self._run_last_job()

        hits = subscriptions._mem(self.studio)['index_results']
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]['feedUrl'], 'https://podcasts.example.org/good.xml')

    def test_offline_episode_cache_size_limit_delete_and_no_signed_url_persisted(self):
        # Load feed with a signed CDN enclosure URL
        signed_rss = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>CDN Cast</title>
          <item><title>Signed Ep</title><enclosure url="https://cdn.example.org/ep.mp3?X-Amz-Signature=secret999" type="audio/mpeg" /></item>
          <item><title>Public Ep</title><enclosure url="https://cdn.example.org/ep2.mp3" type="audio/mpeg" /></item>
        </channel></rss>"""
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                signed_rss, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_add', 'https://podcasts.example.org/cdn.xml')
            self._run_last_job()

        eps = subscriptions._all_session_episodes(self.studio)
        ep_signed = eps[0]
        ep_pub = eps[1]

        # Download signed episode into cache
        audio_bytes = b'ID3' + b'\x00' * 4096
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                audio_bytes,
                url='https://cdn.example.org/ep.mp3?X-Amz-Signature=secret999',
                headers={'Content-Type': 'audio/mpeg', 'Content-Length': str(len(audio_bytes))},
            )
            subscriptions.handle(self.studio, 'subscriptions_cache_ep', ep_signed['id'])
            self._run_last_job()

        cache_meta = self.studio.db['subscriptions']['cache']
        self.assertIn(ep_signed['id'], cache_meta)
        cached_file = self.home / 'subscriptions_cache' / cache_meta[ep_signed['id']]['file']
        self.assertTrue(cached_file.is_file())

        # Verify persisted studio.db never contains signed URLs or credentials
        dumped = json.dumps(self.studio.db)
        self.assertNotIn('X-Amz-Signature', dumped)
        self.assertNotIn('secret999', dumped)

        # In offline mode, cached episode plays via local 'path' (no 'radio')
        self.studio.e.permissions['offline'] = True
        subscriptions.handle(self.studio, 'subscriptions_play', ep_signed['id'])
        self.assertEqual(self.studio.e.routed[-1], ('cmd', ['list', [ep_signed['id']], 0]))
        self.assertEqual(self.studio.e.songs[ep_signed['id']]['path'], str(cached_file))
        self.assertNotIn('radio', self.studio.e.songs[ep_signed['id']])

        # Uncached episode is blocked in offline mode
        before_routed = len(self.studio.e.routed)
        subscriptions.handle(self.studio, 'subscriptions_play', ep_pub['id'])
        self.assertEqual(len(self.studio.e.routed), before_routed)

        # Delete single cached item
        subscriptions.handle(self.studio, 'subscriptions_uncache', ep_signed['id'])
        self.assertFalse(cached_file.exists())
        self.assertNotIn(ep_signed['id'], self.studio.db['subscriptions']['cache'])

        # Size limit enforcement & pruning
        self.studio.e.permissions['offline'] = False
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                b'data' * 1024, url=ep_pub['radio'], headers={'Content-Type': 'audio/mpeg'}
            )
            subscriptions.handle(self.studio, 'subscriptions_cache_ep', ep_pub['id'])
            self._run_last_job()
        self.assertEqual(len(self.studio.db['subscriptions']['cache']), 1)

        # Reject HTML error page when caching
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                b'<html>error</html>', url=ep_pub['radio'], headers={'Content-Type': 'text/html'}
            )
            with self.assertRaises(ValueError):
                subscriptions._download_episode_worker(ep_pub, self.home / 'subscriptions_cache', 1024 * 1024)

        # Clear cache
        subscriptions.handle(self.studio, 'subscriptions_clear_cache')
        self.assertEqual(self.studio.db['subscriptions']['cache'], {})

    def test_cache_pruning_by_size_limit(self):
        cdir = self.home / 'subscriptions_cache'
        cdir.mkdir(parents=True, exist_ok=True)
        # Create two fake cached files totaling 20 MB while limit is 16 MB
        f1 = cdir / 'l_old.mp3'
        f2 = cdir / 'l_new.mp3'
        f1.write_bytes(b'a' * (10 * 1024 * 1024))
        f2.write_bytes(b'b' * (10 * 1024 * 1024))
        self.studio.db['subscriptions'] = {
            'feeds': [],
            'webdav': [],
            'cache': {
                'l_old': {'id': 'l_old', 'file': 'l_old.mp3', 'size': f1.stat().st_size, 'name': 'Old', 'cached_at': 100.0},
                'l_new': {'id': 'l_new', 'file': 'l_new.mp3', 'size': f2.stat().st_size, 'name': 'New', 'cached_at': 200.0},
            },
            'cache_limit_mb': 32,
            'progress': {},
        }
        subscriptions.handle(self.studio, 'subscriptions_cache_limit', 16)
        self.assertEqual(self.studio.db['subscriptions']['cache_limit_mb'], 16)
        self.assertFalse(f1.exists())
        self.assertTrue(f2.exists())
        self.assertNotIn('l_old', self.studio.db['subscriptions']['cache'])
        self.assertIn('l_new', self.studio.db['subscriptions']['cache'])

    def test_enqueue_remove_and_webdav_up(self):
        with patch('feeds.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(
                SAMPLE_RSS_1, headers={'Content-Type': 'application/rss+xml'}
            )
            subscriptions.handle(self.studio, 'subscriptions_add', 'https://podcasts.example.org/rss.xml')
            self._run_last_job()
        fid = self.studio.db['subscriptions']['feeds'][0]['id']
        ep1_id = feeds.episode('https://podcasts.example.org/ep1.mp3', 'Episode One', 'Tech Radio')['id']
        subscriptions.handle(self.studio, 'subscriptions_enqueue', ep1_id)
        self.assertEqual(self.studio.e.routed[-1], ('cmd', ['batch', [ep1_id]]))

        subscriptions.handle(self.studio, 'subscriptions_remove', fid)
        self.assertEqual(self.studio.db['subscriptions']['feeds'], [])

        # WebDAV navigate into subdir and back up
        sub_xml = b'<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/music/live/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.return_value = FakeResponse(SAMPLE_PROPFIND, status=207)
            subscriptions.handle(self.studio, 'subscriptions_webdav_add', 'https://dav.example.org/music/')
            self._run_last_job()
            mock_opener.return_value.open.return_value = FakeResponse(sub_xml, status=207)
            subscriptions.handle(self.studio, 'subscriptions_webdav_list', 'https://dav.example.org/music/live/')
            self._run_last_job()
            self.assertEqual(subscriptions._mem(self.studio)['webdav_view']['url'], 'https://dav.example.org/music/live/')
            mock_opener.return_value.open.return_value = FakeResponse(SAMPLE_PROPFIND, status=207)
            subscriptions.handle(self.studio, 'subscriptions_webdav_up')
            self._run_last_job()
            self.assertEqual(subscriptions._mem(self.studio)['webdav_view']['url'], 'https://dav.example.org/music/')
        subscriptions.handle(self.studio, 'subscriptions_webdav_up')
        self.assertEqual(subscriptions._mem(self.studio)['webdav_view']['url'], '')

    def test_resume_and_throttled_progress(self):
        item = {'id': 'l0123456789abcdef0123', 'name': 'Ep', 'radio': 'https://podcasts.example.org/ep1.mp3'}
        self.assertIsInstance(subscriptions.resume(self.studio, item), float)
        self.assertEqual(subscriptions.resume(self.studio, item), 0.0)

        with patch('subscriptions.time.monotonic', side_effect=[100.0, 100.5, 102.0, 106.0]):
            self.assertTrue(subscriptions.progress(self.studio, item, 42.5))
            self.assertEqual(self.studio.save_calls, 1)
            self.assertEqual(subscriptions.resume(self.studio, item), 42.5)

            # Throttled calls within 5s window do not write or save
            self.assertFalse(subscriptions.progress(self.studio, item, 43.0))
            self.assertFalse(subscriptions.progress(self.studio, item, 44.5))
            self.assertEqual(self.studio.save_calls, 1)
            self.assertEqual(subscriptions.resume(self.studio, item), 42.5)

            # Call after throttle window updates position and saves
            self.assertTrue(subscriptions.progress(self.studio, item, 48.25))
            self.assertEqual(self.studio.save_calls, 2)
            self.assertEqual(subscriptions.resume(self.studio, item), 48.25)

        # Invalid positions ignored safely
        self.assertFalse(subscriptions.progress(self.studio, item, -5))
        self.assertFalse(subscriptions.progress(self.studio, item, float('nan')))
        self.assertFalse(subscriptions.progress(self.studio, item, True))

    def test_webdav_https_anonymous_propfind_and_navigation(self):
        # Reject credentials or query params on WebDAV URL
        subscriptions.handle(self.studio, 'subscriptions_webdav_add', 'https://user:pass@dav.example.org/music/')
        self.assertEqual(self.studio.db['subscriptions']['webdav'], [])
        subscriptions.handle(self.studio, 'subscriptions_webdav_add', 'https://dav.example.org/music/?token=x')
        self.assertEqual(self.studio.db['subscriptions']['webdav'], [])

        # Reject XXE in PROPFIND XML
        with self.assertRaises(ValueError):
            subscriptions.parse_webdav_propfind(
                'https://dav.example.org/music/',
                b'<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><d:multistatus/>',
            )

        # Anonymous PROPFIND request checks
        captured = {}

        def fake_open(req, timeout=10):
            captured['method'] = req.get_method()
            captured['depth'] = req.get_header('Depth')
            captured['auth'] = req.get_header('Authorization')
            return FakeResponse(SAMPLE_PROPFIND, status=207, url=req.full_url)

        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.side_effect = fake_open
            subscriptions.handle(self.studio, 'subscriptions_webdav_add', 'https://dav.example.org/music/')
            self._run_last_job()

        self.assertEqual(captured['method'], 'PROPFIND')
        self.assertEqual(captured['depth'], '1')
        self.assertIsNone(captured['auth'])

        view = subscriptions._mem(self.studio)['webdav_view']
        self.assertEqual(len(view['dirs']), 1)
        self.assertEqual(view['dirs'][0]['url'], 'https://dav.example.org/music/live/')
        self.assertEqual(len(view['tracks']), 1)
        track = view['tracks'][0]
        self.assertEqual(track['radio'], 'https://dav.example.org/music/track01.flac')
        self.assertEqual(self.studio.e.songs[track['id']]['radio'], 'https://dav.example.org/music/track01.flac')

        # 401/403 rejected cleanly (anonymous only)
        with patch('subscriptions.request.build_opener') as mock_opener:
            mock_opener.return_value.open.side_effect = error.HTTPError(
                'https://dav.example.org/private/', 401, 'Unauthorized', {}, None
            )
            with self.assertRaises(ValueError):
                subscriptions.fetch_webdav_dir('https://dav.example.org/private/')

    def test_screen_contract_limits(self):
        # Populate state so every branch renders items
        self.studio.db['subscriptions'] = {
            'feeds': [{'id': 'f1', 'name': 'Feed 1', 'url': 'https://podcasts.example.org/r.xml', 'updated': 1.0, 'status': 'updated', 'new_count': 2, 'error': '', 'known_ids': ['l1']}],
            'webdav': [{'id': 'd1', 'name': 'Music', 'url': 'https://dav.example.org/music/'}],
            'cache': {'l1': {'id': 'l1', 'file': 'l1.mp3', 'size': 1024, 'name': 'Cached Ep', 'artist': 'Feed 1', 'cached_at': 1.0}},
            'cache_limit_mb': 256,
            'progress': {'l1': {'pos': 12.0, 'updated': 1.0}},
        }
        mem = subscriptions._mem(self.studio)
        mem['selected_feed'] = 'f1'
        mem['episodes']['f1'] = [{'id': 'l1', 'name': 'Ep 1', 'artist': 'Feed 1', 'radio': 'https://podcasts.example.org/1.mp3'}]
        mem['index_results'] = [{'name': 'Hit 1', 'artist': 'Host', 'feedUrl': 'https://podcasts.example.org/hit.xml'}]
        mem['webdav_view'] = {'root': 'https://dav.example.org/music/', 'url': 'https://dav.example.org/music/', 'dirs': [{'name': 'Sub', 'url': 'https://dav.example.org/music/sub/'}], 'tracks': [{'id': 'l2', 'name': 'Track.mp3', 'fmt': 'MP3', 'size': 2048, 'radio': 'https://dav.example.org/music/Track.mp3'}]}

        keys = [
            'subscriptions',
            'subscriptions_feeds',
            'subscriptions_episodes',
            'subscriptions_index',
            'subscriptions_cache',
            'subscriptions_webdav',
        ]
        for key in keys:
            title, subtitle, rows = subscriptions.screen(self.studio, key)
            self.assertIsInstance(title, str)
            self.assertIsInstance(subtitle, str)
            self.assertLessEqual(len(rows), 5, f'too many rows in {key}')
            for r in rows:
                self.assertEqual(len(r), 3)
                buttons = r[2]
                self.assertLessEqual(len(buttons), 3, f'too many buttons in {key}: {r}')
                for b in buttons:
                    self.assertLessEqual(len(b[0]), 5, f'button label too long in {key}: {b[0]}')


if __name__ == '__main__':
    unittest.main()
