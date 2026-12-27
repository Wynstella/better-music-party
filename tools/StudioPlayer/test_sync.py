"""Offline unit and protocol tests for room.py and listener.py (no network or external processes)."""
import io
import json
import queue
import random
import threading
import time
import unittest
import unittest.mock
from datetime import datetime, timedelta, timezone

from listener import Listener, apply_queue_delta
from room import Guest, cover_url, media, origin


class FakeProcess:
    def __init__(self):
        self.alive = True

    def poll(self):
        return None if self.alive else 0


class FakeEngine:
    def __init__(self):
        self.events = queue.Queue()
        self.cfg = {}
        self.library = ['solo1']
        self.songs = {'solo1': dict(id='solo1', name='Solo Song', artist='Me', album='', dur=180.0)}
        self.playq = ['solo1']
        self.cursor = 0
        self.serial = 0
        self.waiting = 0
        self.loaded = True
        self.active = True
        self.pos = 42.5
        self.paused = False
        self.device = 'auto'
        self.exclusive = False
        self.info = ''
        self.mp = FakeProcess()
        self.emitted = []
        self.ipcs = []
        self.notes = []
        self.jobs = []
        self.persisted = 0
        self.dsp_delay = 0.0
        self.buffer_delay = 0.0
        self.audio_delay_prop = 0.0
        self.speed = 1.0
        self.restored = []

    def emit(self, **kw):
        self.emitted.append(kw)
        if 'pos' in kw:
            self.pos = kw['pos']
        if 'paused' in kw:
            self.paused = kw['paused']

    def note(self, s):
        self.notes.append(s)
        self.emit(note=s)

    def persist(self):
        self.persisted += 1

    def spawn(self):
        self.mp = FakeProcess()

    def get(self, key):
        if key == 'audio-delay':
            return self.audio_delay_prop
        if key == 'speed':
            return self.speed
        return None

    def ipc(self, *args):
        self.ipcs.append(args)
        if args[0] == 'set_property':
            if args[1] == 'pause':
                self.paused = bool(args[2])
            elif args[1] == 'speed':
                self.speed = float(args[2])
        elif args[0] == 'seek':
            self.pos = float(args[1])
        elif args[0] == 'loadfile':
            opts = args[4] if len(args) > 4 else {}
            self.pos = float(opts.get('start', 0))
            self.loaded = True
            self.waiting = 0
        elif args[0] == 'stop':
            self.loaded = False

    def job(self, kind, fn, *args, **kwargs):
        self.jobs.append((kind, fn, args, kwargs))

    def decorate(self, song):
        return song

    def play(self, index, seek=0, pause=False):
        self.cursor = index
        self.pos = seek
        self.paused = pause
        self.loaded = True
        self.restored.append((index, seek, pause))


class FakeHTTPResponse:
    def __init__(self, body=b'', status=200):
        self._buf = io.BytesIO(body)
        self.status = status

    def read(self, n=-1):
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def frame(obj):
    return json.dumps(obj).encode() + b'\x1e'


def make_music(pid, name, artists, cover='/api/local-tracks/' + 'a' * 32 + '/cover'):
    return {
        'id': 'song-' + pid,
        'playbackId': pid,
        'name': name,
        'artists': artists,
        'album': 'Album',
        'length': 200000,
        'url': '/musicproxy/' + ('b' * 32),
        'coverUrl': cover,
    }


def make_order_event(ev_id, user, name, artists, cover=''):
    return {
        'id': ev_id,
        'sequence': 1,
        'kind': 'order',
        'userId': 'u1',
        'name': user,
        'sentAt': '2026-12-22T12:00:00Z',
        'songId': 's-' + ev_id,
        'songName': name,
        'songArtists': artists,
        'songCoverUrl': cover,
    }


class TestUrlAndCoverValidation(unittest.TestCase):
    def test_origin_and_media_and_cover(self):
        self.assertEqual(origin('http://127.0.0.1:5000/'), 'http://127.0.0.1:5000')
        self.assertEqual(origin('https://party.example.com'), 'https://party.example.com')
        for bad in ('http://example.com', 'https://u:p@example.com', 'file:///D:/a', 'https://example.com/?k=1'):
            with self.assertRaises(ValueError):
                origin(bad)

        local_audio = '/api/local-tracks/' + ('1' * 32) + '/audio/' + ('2' * 32)
        self.assertEqual(media('http://127.0.0.1:5000', local_audio), 'http://127.0.0.1:5000' + local_audio)
        self.assertEqual(media('https://a.com', 'https://m7.music.126.net/test.mp3'), 'https://m7.music.126.net/test.mp3')
        for bad in ('file:///x', '//a.com/x', '/api/profile', '/musicproxy/../x'):
            with self.assertRaises(ValueError):
                media('https://a.com', bad)

        local_cover = '/api/local-tracks/' + ('c' * 32) + '/cover'
        self.assertEqual(cover_url('http://127.0.0.1:5000', local_cover), 'http://127.0.0.1:5000' + local_cover)
        self.assertEqual(
            cover_url('http://127.0.0.1:5000', 'http://p1.music.126.net/abc.jpg'),
            'https://p1.music.126.net/abc.jpg',
        )
        self.assertEqual(cover_url('http://127.0.0.1:5000', 'javascript:alert(1)'), '')
        self.assertEqual(cover_url('http://127.0.0.1:5000', 'file:///C:/secret.jpg'), '')
        self.assertEqual(cover_url('http://127.0.0.1:5000', 'https://img.example.com/a b.jpg'), '')


class TestRttAndAnchorSmoothing(unittest.TestCase):
    def test_rtt_filters_jitter_spikes_and_reports_stats(self):
        g = Guest('http://127.0.0.1:5000', queue.Queue())
        for s in (0.020, 0.024, 0.240, 0.021, 0.022, 0.310, 0.023, 0.025):
            g.record_rtt(s)
        self.assertLess(g.rtt, 0.030)
        stats = g.rtt_stats()
        self.assertEqual(stats['count'], 8)
        self.assertAlmostEqual(stats['minMs'], 20.0, places=1)
        self.assertLess(stats['currentMs'], 30.0)
        self.assertGreater(stats['p95Ms'], stats['medianMs'])

    def test_anchor_smooths_heartbeats_and_snaps_large_jumps(self):
        g = Guest('http://127.0.0.1:5000', queue.Queue())
        g.record_rtt(0.020)
        t0 = 100.0
        g.anchor(10.0, t0, snap=True)
        base_stamp = g.stamp

        # 80ms positive jitter spike on routine heartbeat should be damped (~20ms shift)
        g.anchor(18.08, t0 + 8.0, snap=False)
        shift = base_stamp - g.stamp
        self.assertGreater(shift, 0.01)
        self.assertLess(shift, 0.03)

        # Large jump (> 0.45s) should snap immediately
        g.anchor(35.0, t0 + 16.0, snap=False)
        self.assertAlmostEqual(g.position, 35.0, places=3)
        self.assertAlmostEqual(g.stamp, t0 + 16.0 - g.rtt / 2, places=3)

    def test_anchor_future_start_at(self):
        g = Guest('http://127.0.0.1:5000', queue.Queue())
        future = (datetime.now(timezone.utc) + timedelta(seconds=1.5)).isoformat()
        t0 = 500.0
        g.anchor(0.0, t0, start=future, snap=True)
        self.assertGreater(g.stamp, t0 + 0.5)
        self.assertLess(g.stamp, t0 + 2.5)


class TestListenerSmoothingAndDelay(unittest.TestCase):
    def test_dsp_delay_and_smooth_speed_sync(self):
        e = FakeEngine()
        e.dsp_delay = 0.060
        e.buffer_delay = 0.020
        L = Listener(e)
        L.command('join', ['http://127.0.0.1:5000'])
        g = L.g
        g.record_rtt(0.020)

        now = time.monotonic()
        m = make_music('p1', 'Track 1', ['Artist A'])
        L.event(g, ('SetNowPlaying', (m, 'Alice', 10.0, 0, False, False), now))
        self.assertTrue(L.key)
        self.assertAlmostEqual(L.delay_cache, 0.080, places=3)

        # Simulate startup buffering lag of 200ms behind target when first loaded
        e.loaded = True
        e.pos = g.target() + L.delay_cache - 0.200
        L.sync()
        seeks = [c for c in e.ipcs if c[0] == 'seek']
        self.assertTrue(seeks)
        self.assertAlmostEqual(e.pos, g.target() + L.delay_cache, delta=0.03)

        # Moderate steady-state drift (-120ms) should adjust speed smoothly without hard seeking
        seek_count_before = len([c for c in e.ipcs if c[0] == 'seek'])
        e.pos = g.target() + L.delay_cache - 0.120
        L.sync()
        seek_count_after = len([c for c in e.ipcs if c[0] == 'seek'])
        self.assertEqual(seek_count_before, seek_count_after)
        self.assertGreater(L.speed, 1.0)
        self.assertLessEqual(L.speed, 1.04)

        # Returning inside deadband resets speed back to 1.0
        e.pos = g.target() + L.delay_cache - 0.010
        L.sync()
        self.assertEqual(L.speed, 1.0)

        # Simulate stabilized LAN loop with mild jitter and verify P95 < 150ms
        rng = random.Random(42)
        for _ in range(40):
            e.pos = g.target() + L.delay_cache + rng.uniform(-0.045, 0.045)
            L.sync()
        stats = L.stats()
        self.assertIsNotNone(stats)
        self.assertGreater(stats['drift']['count'], 30)
        self.assertLess(stats['drift']['p95Ms'], 150.0)

        # Detach resets speed and restores solo position
        e.pos = g.target() + L.delay_cache - 0.100
        L.sync()
        self.assertGreater(L.speed, 1.0)
        L.command('leave', [])
        self.assertEqual(L.speed, 1.0)
        self.assertEqual(e.speed, 1.0)
        self.assertEqual(e.restored, [(0, 42.5, False)])

    def test_audio_delay_ipc_fallback_and_same_track_reconnect(self):
        e = FakeEngine()
        del e.dsp_delay
        e.audio_delay_prop = 0.045
        L = Listener(e)
        L.command('join', ['http://127.0.0.1:5000'])
        g = L.g
        m1 = make_music('p1', 'Track 1', ['Artist'])
        t0 = time.monotonic() - 5.0
        L.event(g, ('SetNowPlaying', (m1, 'Host', 10.0, 0, False, False), t0))
        self.assertAlmostEqual(L.delay_cache, 0.045, places=3)
        e.loaded = True
        L.sync()

        # Simulate brief drop -> retry pauses, then reconnects to SAME track at 25.0s
        L.event(g, ('retry', (), t0 + 1.0))
        self.assertTrue(L.reconnecting)
        self.assertTrue(e.paused)
        L.event(g, ('SetNowPlaying', (m1, 'Host', 25.0, 0, False, False), time.monotonic()))
        self.assertFalse(L.reconnecting)
        self.assertFalse(e.paused)
        self.assertAlmostEqual(e.pos, 25.045, delta=0.1)

    def test_queue_delta_gap_triggers_recovery_and_music_cut(self):
        e = FakeEngine()
        L = Listener(e)
        L.command('join', ['http://127.0.0.1:5000'])
        g = L.g
        requested = []
        g.request_queue = lambda: requested.append(True)

        m1 = make_music('p1', 'Playing', ['A'])
        L.event(g, ('SetNowPlaying', (m1, 'Host', 5.0, 0, False, False), time.monotonic()))
        L.event(g, ('QueueState', ({'revision': 1, 'entries': []},), time.monotonic()))
        L.event(g, ('QueueDelta', ({'revision': 3, 'kind': 'remove', 'actionId': 'x'},), time.monotonic()))
        self.assertEqual(requested, [True])

        L.event(g, ('MusicCut', ('Mod', {'playbackId': 'p1'}), time.monotonic()))
        self.assertIsNone(g.track)
        self.assertEqual(L.key, '')


class TestNoticesAndQueueDeltas(unittest.TestCase):
    def test_realtime_request_cards_and_no_replays(self):
        e = FakeEngine()
        L = Listener(e)
        L.command('join', ['http://127.0.0.1:5000'])
        g = L.g

        # Snapshot RoomEvents (not live) must NOT emit requestCard
        hist1 = make_order_event('ev-old', 'Bob', 'Old Song', ['Singer'])
        L.event(g, ('RoomEvents', ([hist1],), time.monotonic()))
        self.assertFalse(any('requestCard' in item for item in e.emitted))

        # Live RoomEvent with same historical id is deduplicated
        L.event(g, ('RoomEvent', (hist1,), time.monotonic()))
        self.assertFalse(any('requestCard' in item for item in e.emitted))

        # Non-order live RoomEvent does not emit requestCard
        L.event(g, ('RoomEvent', ({'id': 'chat-1', 'kind': 'chat', 'name': 'Bob', 'content': 'hi'},), time.monotonic()))
        self.assertFalse(any('requestCard' in item for item in e.emitted))

        # Fresh live order emits exact requestCard shape even when room is empty
        live_ev = make_order_event('ev-new', 'Carol', 'New Song', ['Artist 1', 'Artist 2'], '/api/local-tracks/' + ('d' * 32) + '/cover')
        L.event(g, ('RoomEvent', (live_ev,), time.monotonic()))
        req_cards = [item['requestCard'] for item in e.emitted if 'requestCard' in item]
        self.assertEqual(len(req_cards), 1)
        self.assertEqual(req_cards[0], {
            'id': 'ev-new',
            'name': 'New Song',
            'artist': 'Artist 1 / Artist 2',
            'by': 'Carol',
            'cover': 'http://127.0.0.1:5000/api/local-tracks/' + ('d' * 32) + '/cover',
        })

        # Replaying same live event id is suppressed
        L.event(g, ('RoomEvent', (live_ev,), time.monotonic()))
        req_cards = [item['requestCard'] for item in e.emitted if 'requestCard' in item]
        self.assertEqual(len(req_cards), 1)

    def test_queue_state_and_deltas_emit_next_card(self):
        e = FakeEngine()
        L = Listener(e)
        L.command('join', ['http://127.0.0.1:5000'])
        g = L.g
        m1 = make_music('q1', 'First Up', ['A'], 'http://p2.music.126.net/1.jpg')
        m2 = make_music('q2', 'Second Up', ['B'], '')
        L.event(g, ('QueueState', ({'revision': 1, 'entries': [{'actionId': 'a1', 'music': m1, 'enqueuerName': 'Dan'}]},), time.monotonic()))
        self.assertEqual(e.emitted[-1]['nextCard'], {
            'name': 'First Up',
            'artist': 'A',
            'by': 'Dan',
            'cover': 'https://p2.music.126.net/1.jpg',
        })

        # Append a2 -> nextCard unchanged (still a1)
        count_before = len(e.emitted)
        L.event(g, ('QueueDelta', ({'revision': 2, 'kind': 'append', 'actionId': 'a2', 'entry': {'actionId': 'a2', 'music': m2, 'enqueuerName': 'Eve'}},), time.monotonic()))
        self.assertEqual(len(e.emitted), count_before+1)
        self.assertNotIn('nextCard',e.emitted[-1])
        self.assertEqual([x['id'] for x in e.emitted[-1]['roomQueue']],['a1','a2'])

        # Move a2 to front -> nextCard updates to Second Up
        L.event(g, ('QueueDelta', ({'revision': 3, 'kind': 'moveToFront', 'actionId': 'a2'},), time.monotonic()))
        self.assertEqual(e.emitted[-1]['nextCard'], {
            'name': 'Second Up',
            'artist': 'B',
            'by': 'Eve',
            'cover': '',
        })

        # Remove a2 and a1 -> nextCard becomes None
        L.event(g, ('QueueDelta', ({'revision': 4, 'kind': 'remove', 'actionId': 'a2'},), time.monotonic()))
        self.assertEqual(e.emitted[-1]['nextCard']['name'], 'First Up')
        L.event(g, ('QueueDelta', ({'revision': 5, 'kind': 'remove', 'actionId': 'a1'},), time.monotonic()))
        self.assertIsNone(e.emitted[-1]['nextCard'])

    def test_apply_queue_delta_move_and_gap(self):
        base = [{'actionId': 'a1'}, {'actionId': 'a2'}, {'actionId': 'a3'}]
        res = apply_queue_delta(1, base, {'revision': 2, 'kind': 'move', 'actionId': 'a1', 'targetActionId': 'a3', 'after': True})
        self.assertEqual(res[0], 2)
        self.assertEqual([x['actionId'] for x in res[1]], ['a2', 'a3', 'a1'])
        self.assertIsNone(apply_queue_delta(1, base, {'revision': 4, 'kind': 'remove', 'actionId': 'a1'}))


class TestOfflineProtocolReconnectAndRestart(unittest.TestCase):
    def test_reconnect_snapshots_skip_two_songs_and_server_restart(self):
        e = FakeEngine()
        L = Listener(e)
        e.listener = L

        # Scripted SignalR LongPolling server in-memory (no sockets, no network)
        state = {
            'phase': 1,
            'poll_n': 0,
            'deleted': [],
            'invocations': [],
        }
        phase2_gate = threading.Event()
        phase3_gate = threading.Event()

        m1 = make_music('p1', 'Song One', ['Alpha'])
        m3 = make_music('p3', 'Song Three', ['Gamma'])
        m4 = make_music('p4', 'Restart Song', ['Delta'])

        def fake_open(req, timeout=8):
            url = req.full_url
            method = req.get_method()
            if url.endswith('/api/profile'):
                return FakeHTTPResponse(b'{"id":"guest-1","name":"Tester"}')
            if '/music/negotiate' in url:
                tok = f'tok-{state["phase"]}'
                return FakeHTTPResponse(json.dumps({'connectionToken': tok}).encode())
            if method == 'DELETE':
                state['deleted'].append(url)
                return FakeHTTPResponse(b'', status=200)
            if method == 'POST':
                raw = req.data or b''
                for part in raw.split(b'\x1e'):
                    if not part:
                        continue
                    msg = json.loads(part)
                    if msg.get('type') == 1:
                        state['invocations'].append((state['phase'], msg.get('target'), msg.get('invocationId')))
                return FakeHTTPResponse(b'')

            # GET /music?id=...
            state['poll_n'] += 1
            phase = state['phase']
            if 'tok-1' in url:
                # Poll 1: initial connect, Poll 2: handshake ack, Poll 3: initial snapshots + live order, Poll 4: drop (204)
                if state['poll_n'] == 1:
                    return FakeHTTPResponse(b'')
                if state['poll_n'] == 2:
                    return FakeHTTPResponse(frame({}))
                if state['poll_n'] == 3:
                    # Wait briefly so invocations are registered, or match by order
                    time.sleep(0.02)
                    inv = {t: iid for ph, t, iid in state['invocations'] if ph == 1}
                    payload = (
                        frame({'type': 6})
                        + frame({'type': 1, 'target': 'SetNowPlaying', 'arguments': [m1, 'Host', 12.0, 0, False, False]})
                        + frame({'type': 3, 'invocationId': inv.get('GetQueueState', '2'), 'result': {
                            'revision': 5,
                            'entries': [{'actionId': 'act-2', 'music': make_music('p2', 'Song Two', ['Beta']), 'enqueuerName': 'U2'}],
                        }})
                        + frame({'type': 3, 'invocationId': inv.get('GetRoomEvents', '3'), 'result': [
                            make_order_event('ev-init', 'Host', 'Song One', ['Alpha'])
                        ]})
                        + frame({'type': 1, 'target': 'RoomEvent', 'arguments': [
                            make_order_event('ev-live-1', 'UserA', 'Song Two', ['Beta'])
                        ]})
                    )
                    return FakeHTTPResponse(payload)
                # Hold poll 4 until test asserts phase 1, then drop (204)
                phase2_gate.wait(timeout=2.0)
                state['phase'] = 2
                return FakeHTTPResponse(b'', status=204)

            if 'tok-2' in url:
                if url not in [u for u in state['deleted']]:
                    pass
                if 'p2_step' not in state:
                    state['p2_step'] = 0
                state['p2_step'] += 1
                if state['p2_step'] == 1:
                    return FakeHTTPResponse(b'')
                if state['p2_step'] == 2:
                    return FakeHTTPResponse(frame({}))
                if state['p2_step'] == 3:
                    time.sleep(0.02)
                    inv = {t: iid for ph, t, iid in state['invocations'] if ph == 2}
                    # Skipped Song Two and arrived on Song Three; GetRoomEvents has missed orders -> NO replays!
                    payload = (
                        frame({'type': 1, 'target': 'SetNowPlaying', 'arguments': [m3, 'U3', 4.5, 0, False, False]})
                        + frame({'type': 3, 'invocationId': inv.get('GetQueueState', ''), 'result': {
                            'revision': 7,
                            'entries': [{'actionId': 'act-4', 'music': m4, 'enqueuerName': 'U4'}],
                        }})
                        + frame({'type': 3, 'invocationId': inv.get('GetRoomEvents', ''), 'result': [
                            make_order_event('ev-missed-2', 'U2', 'Song Two', ['Beta']),
                            make_order_event('ev-missed-3', 'U3', 'Song Three', ['Gamma']),
                        ]})
                    )
                    return FakeHTTPResponse(payload)
                # Hold poll 4 until test asserts phase 2, then simulate server restart (type 7)
                phase3_gate.wait(timeout=2.0)
                state['phase'] = 3
                return FakeHTTPResponse(frame({'type': 7}))

            if 'tok-3' in url:
                if 'p3_step' not in state:
                    state['p3_step'] = 0
                state['p3_step'] += 1
                if state['p3_step'] == 1:
                    return FakeHTTPResponse(b'')
                if state['p3_step'] == 2:
                    return FakeHTTPResponse(frame({}))
                if state['p3_step'] == 3:
                    time.sleep(0.02)
                    inv = {t: iid for ph, t, iid in state['invocations'] if ph == 3}
                    # Server restarted: queue revision reset to 0 (empty), room stopped then playing m4
                    payload = (
                        frame({'type': 3, 'invocationId': inv.get('GetQueueState', ''), 'result': {'revision': 0, 'entries': []}})
                        + frame({'type': 1, 'target': 'SetNowPlaying', 'arguments': [m4, 'RestartUser', 1.0, 0, False, False]})
                    )
                    return FakeHTTPResponse(payload)
                time.sleep(0.05)
                return FakeHTTPResponse(frame({'type': 6}))

            return FakeHTTPResponse(b'', status=204)

        orig_init = Guest.__init__

        def patched_init(self_g, url, events):
            orig_init(self_g, url, events)
            self_g.http.open = fake_open
            orig_wait = self_g.stop.wait
            self_g.stop.wait = lambda secs=None: orig_wait(0.02)

        with unittest.mock.patch.object(Guest, '__init__', patched_init):
            L.command('join', ['http://127.0.0.1:5000'])

        def pump_until(cond, timeout=5.0):
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                try:
                    k, data = e.events.get(timeout=0.02)
                    L.event(k[1], data)
                except queue.Empty:
                    pass
                if cond():
                    return
            raise AssertionError('Timed out waiting for condition')

        try:
            # Phase 1: Song One playing, Song Two next, ev-live-1 emitted (ev-init NOT replayed)
            pump_until(lambda: L.g.track == 'p1' and isinstance(L.next_card, dict) and L.next_card['name'] == 'Song Two' and any('requestCard' in x for x in e.emitted))
            req_ids = [x['requestCard']['id'] for x in e.emitted if 'requestCard' in x]
            self.assertEqual(req_ids, ['ev-live-1'])

            # Inject a stale packet with old conn_id=0 -> must be ignored
            L.event(L.g, ('PlaybackStopped', ('p1',), time.monotonic(), 0))
            self.assertEqual(L.g.track, 'p1')

            # Phase 2: after disconnect & reconnect across 2 songs -> recovers Song Three, NO replayed cards
            phase2_gate.set()
            pump_until(lambda: L.g.track == 'p3' and isinstance(L.next_card, dict) and L.next_card['name'] == 'Restart Song')
            req_ids_after_p2 = [x['requestCard']['id'] for x in e.emitted if 'requestCard' in x]
            self.assertEqual(req_ids_after_p2, ['ev-live-1'])

            # Phase 3: server restart resets queue revision from 7 -> 0 -> nextCard clears to None, plays m4
            phase3_gate.set()
            pump_until(lambda: L.g.track == 'p4' and L.next_card is None)
            self.assertEqual(L.queue_revision, 0)

            # Leave restores solo track at saved pos=42.5, paused=False and clears nextCard
            L.command('leave', [])
            self.assertIsNone(L.saved)
            self.assertEqual(e.restored, [(0, 42.5, False)])
            self.assertIsNone(e.emitted[-1].get('nextCard'))
        finally:
            phase2_gate.set()
            phase3_gate.set()
            if L.g:
                L.g.close()


if __name__ == '__main__':
    unittest.main()
