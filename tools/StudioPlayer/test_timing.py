import tempfile
import unittest
from pathlib import Path

import timing


class TimingTests(unittest.TestCase):
    def test_existing_merge_and_align_compat(self):
        # Enhanced LRC with offset
        src = '[offset:200]\n[00:03.00]<00:03.00>A <00:03.20>B<00:03.60>'
        base = [[3.0, 'A B']]
        line = timing.merge(src, base, [], [])[0]
        self.assertEqual(line[0], 2.8)
        self.assertEqual(line[4][1][0], 3.0)
        self.assertEqual(line[1], 'A B')

        # YRC relative & absolute word timings
        yrc_rel = '[12000,2500](100,500,0)你(600,800,0)好'
        self.assertEqual(timing.merge(yrc_rel, [], [], [])[0][0], 12.1)
        yrc_abs = '[12000,2500](12100,500,0)你(12600,800,0)好'
        self.assertEqual(timing.merge(yrc_abs, [], [], [])[0][4][1][0], 12.6)

        # Bilingual 1-to-1 matching
        rows = timing.merge('', [[1, 'A'], [1.5, 'B']], [[1.45, '甲']], [[1, 'a']])
        self.assertEqual(rows, [[1, 'A', '', 'a'], [1.5, 'B', '甲']])

    def test_align_no_cross_translation_on_adjacent_short_lines(self):
        rows = [[1.0, 'Line A'], [1.4, 'Line B']]
        # 1.21 is slightly closer to 1.4 than 1.0, but monotonic 1-to-1 must pair (A->甲, B->乙).
        timing.align(rows, [[1.60, '乙'], [1.21, '甲']], 2)
        self.assertEqual(rows[0][2], '甲')
        self.assertEqual(rows[1][2], '乙')

        # Empty or identical lines must not consume a slot.
        rows2 = [[1.0, 'Same'], [2.0, 'Target']]
        timing.align(rows2, [[1.0, ''], [1.0, 'Same'], [2.0, '翻译']], 2)
        self.assertEqual(len(rows2[0]), 2)
        self.assertEqual(rows2[1][2], '翻译')

    def test_ttml_compat_nested_relative_and_voices(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / 'test.ttml'
            # Existing compat case
            p.write_text(
                '<tt xmlns="http://www.w3.org/ns/ttml"><body>'
                '<p begin="0:03.00"><span begin="3s" end="3.5s">A</span> '
                '<span begin="3500ms" end="4s">B</span>'
                '<span role="x-translation">例</span></p></body></tt>',
                encoding='utf-8',
            )
            row = timing.ttml(p)[0]
            self.assertEqual(row[:3], [3.0, 'A B', '例'])
            self.assertEqual(row[4][1][0], 3.5)

            # Nested relative div + relative spans + nested voice parts (x-bg + agents)
            p.write_text(
                '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">'
                '<body>'
                '<div begin="10s" dur="12s">'
                '<p begin="0s" dur="4s" ttm:agent="v1">'
                '<span begin="0s" dur="1s">Hel</span><span begin="1s" end="2s">lo</span>'
                '<span ttm:role="x-bg" begin="2s" end="4s">'
                '<span begin="0s" dur="1s">(oh</span> <span begin="1s" dur="1s">yeah)</span>'
                '<span ttm:role="x-translation">（哦耶）</span>'
                '</span>'
                '<span ttm:role="x-translation">你好</span>'
                '<span ttm:role="x-roman">he-lo</span>'
                '</p>'
                '<p begin="5s" end="8s">'
                '<span ttm:agent="v1" begin="0s" end="1.5s">You</span>'
                '<span ttm:agent="v2" begin="1s" end="3s">Me</span>'
                '</p>'
                '</div>'
                '</body></tt>',
                encoding='utf-8',
            )
            tracks = timing.ttml_tracks(p)
            self.assertEqual(len(tracks), 4)
            self.assertEqual(tracks[0]['row'][:4], [10.0, 'Hello', '你好', 'he-lo'])
            self.assertEqual(tracks[0]['row'][4], [[10.0, 1.0, 'Hel'], [11.0, 1.0, 'lo']])
            self.assertEqual(tracks[0]['agent'], 'v1')
            self.assertEqual(tracks[0]['role'], 'main')

            self.assertEqual(tracks[1]['row'][:3], [12.0, '(oh yeah)', '（哦耶）'])
            self.assertEqual(tracks[1]['role'], 'bg')
            self.assertEqual(tracks[1]['row'][4], [[12.0, 1.0, '(oh '], [13.0, 1.0, 'yeah)']])

            # Overlapping duet parts split cleanly without losing word timings
            self.assertEqual(tracks[2]['agent'], 'v1')
            self.assertEqual(tracks[2]['row'][:2], [15.0, 'You'])
            self.assertEqual(tracks[3]['agent'], 'v2')
            self.assertEqual(tracks[3]['row'][:2], [16.0, 'Me'])

            # Filter out harmony (bg) or isolate one duet agent without shifting main timing
            no_bg = timing.filter_tracks(tracks, include_bg=False)
            self.assertEqual([r[1] for r in no_bg], ['Hello', 'You', 'Me'])
            self.assertEqual(no_bg[0][0], 10.0)

            # Seq container + metric clock units
            p.write_text(
                '<tt xmlns="http://www.w3.org/ns/ttml">'
                '<body timeContainer="seq">'
                '<p dur="0.05m">First</p>'
                '<p begin="1s" dur="2000ms">Second</p>'
                '</body></tt>',
                encoding='utf-8',
            )
            seq_rows = timing.ttml(p)
            self.assertEqual(seq_rows[0][:2], [0.0, 'First'])
            self.assertEqual(seq_rows[1][:2], [4.0, 'Second'])

            # Reject bad XML and DOCTYPE/ENTITY
            p.write_text('bad', encoding='utf-8')
            self.assertEqual(timing.ttml(p), [])
            p.write_text('<!DOCTYPE tt><tt><body><p begin="1s">x</p></body></tt>', encoding='utf-8')
            self.assertEqual(timing.ttml(p), [])

    def test_qrc_plaintext_xml_and_fallback(self):
        plain_qrc = (
            '[ti:Test]\n'
            '[offset:200]\n'
            '[1000,2000]Hel(1000,400)lo (1400,600)world(2000,1000)\n'
            '[5000,1500]你(100,400)好(500,600)\n'
            '[8000,2000]纯行文本\n'
            '[11000,2000]坏(12000,500)轴(11500,500)\n'
        )
        rows = timing.qrc(plain_qrc)
        self.assertEqual(len(rows), 4)
        # Offset 200ms shifts by -0.2s
        self.assertEqual(rows[0][0], 0.8)
        self.assertEqual(rows[0][1], 'Hello world')
        self.assertEqual(rows[0][4], [[0.8, 0.4, 'Hel'], [1.2, 0.6, 'lo '], [1.8, 1.0, 'world']])
        # Relative word times inside line
        self.assertEqual(rows[1][0], 4.9)
        self.assertEqual(rows[1][4], [[4.9, 0.4, '你'], [5.3, 0.6, '好']])
        # Line-only fallback when no word tags or invalid monotonic word axis
        self.assertEqual(rows[2], [7.8, '纯行文本', '', ''])
        self.assertEqual(rows[3], [10.8, '坏轴', '', ''])

        # XML-wrapped QRC
        xml_qrc = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<QrcInfos><LyricInfo><Lyric_1 LyricType="1" '
            'LyricContent="[2000,1000]A(2000,500)B(2500,500)"/></LyricInfo></QrcInfos>'
        )
        self.assertEqual(timing.qrc(xml_qrc), [[2.0, 'AB', '', '', [[2.0, 0.5, 'A'], [2.5, 0.5, 'B']]]])

        # Corrupt / non-QRC returns [] and merge falls back to local LRC rows
        self.assertEqual(timing.qrc('not a qrc'), [])
        lrc_rows = timing.lrc('[00:01.00]Fallback\n[00:01.00]回退')
        self.assertEqual(timing.merge('not a qrc', lrc_rows, [], []), lrc_rows)

    def test_select_timeline_and_toggle_tracks(self):
        lrc_text = '[00:02.00]Hello\n[00:02.00]你好\n[00:02.00]he-lo'
        qrc_text = '[2000,1000]Hel(2000,500)lo(2500,500)'
        selected = timing.select_timeline(qrc_text=qrc_text, lrc_text=lrc_text)
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0][:4], [2.0, 'Hello', '你好', 'he-lo'])
        self.assertEqual(selected[0][4], [[2.0, 0.5, 'Hel'], [2.5, 0.5, 'lo']])

        # Bad QRC falls back to local LRC
        fallback = timing.select_timeline(qrc_text='invalid', lrc_text=lrc_text)
        self.assertEqual(fallback, [[2.0, 'Hello', '你好', 'he-lo']])

        # Turning off translation/roman leaves main timing and words untouched
        no_tr = timing.toggle_tracks(selected, translation=False, roman=False)
        self.assertEqual(no_tr[0][0], 2.0)
        self.assertEqual(no_tr[0][2], '')
        self.assertEqual(no_tr[0][3], '')
        self.assertEqual(no_tr[0][4], selected[0][4])

    def test_export_lrc_roundtrip_and_editor(self):
        rows = [
            [1.0, 'Hello world', '你好世界', 'he-lo', [[1.0, 0.4, 'Hel'], [1.4, 0.6, 'lo '], [2.5, 0.75, 'world']]],
            [5.125, 'Plain line', '纯行', ''],
        ]
        exported = timing.export_lrc(rows)
        re_read = timing.lrc(exported)
        self.assertEqual(re_read[0][:4], rows[0][:4])
        self.assertEqual(re_read[0][4], rows[0][4])
        self.assertEqual(re_read[1], rows[1])
        merged_back = timing.merge(exported, re_read, [], [])
        self.assertEqual(merged_back[0][:4], rows[0][:4])
        self.assertEqual(merged_back[0][4], rows[0][4])
        self.assertEqual(merged_back[1], rows[1])

        # Editor: loop bounds, stamp, drag boundary, edit_text, shift, undo/redo, cancel
        ed = timing.Editor(rows)
        self.assertEqual(ed.loop_range(0), (1.0, 3.25))
        self.assertEqual(ed.loop_range(1), (5.125, 8.125))

        ed.stamp(0, 1.5)
        self.assertEqual(ed.rows[0][0], 1.5)
        self.assertEqual(ed.rows[0][4][0][0], 1.5)

        ed.drag_boundary(0, 0, 2.1)
        # Adjacent word 0 and 1 split at 2.1 -> word 0 dur = 0.6, word 1 starts at 2.1 dur = 0.4
        self.assertEqual(ed.rows[0][4][0][1], 0.6)
        self.assertEqual(ed.rows[0][4][1][:2], [2.1, 0.4])

        ed.edit_text(1, translation='新翻译')
        self.assertEqual(ed.rows[1][2], '新翻译')
        ed.shift(0.25)
        self.assertEqual(ed.rows[1][0], 5.375)

        # Undo and redo
        self.assertTrue(ed.undo())
        self.assertEqual(ed.rows[1][0], 5.125)
        self.assertTrue(ed.undo())
        self.assertTrue(ed.undo())
        self.assertEqual(ed.rows[0][4][0][1], 0.4)
        self.assertTrue(ed.redo())
        self.assertEqual(ed.rows[0][4][0][1], 0.6)

        # Cancel reverts to initial state
        ed.cancel()
        self.assertEqual(ed.rows, rows)
        self.assertFalse(ed.can_undo)

    def test_offset_version_key_and_word_progress(self):
        self.assertEqual(timing.step_offset(0.0, 1), 0.05)
        self.assertEqual(timing.step_offset(4.95, 5), 5.0)
        self.assertEqual(timing.step_offset(-4.95, -5), -5.0)

        studio = {'name': 'Song', 'artist': 'Singer', 'album': 'Debut', 'dur': 210}
        live = {'name': 'Song (Live)', 'artist': 'Singer', 'album': 'Tour', 'dur': 210}
        self.assertNotEqual(timing.recording_key(studio), timing.recording_key(live))

        rows = [
            [2.0, 'AB', '', '', [[2.0, 1.0, 'A'], [3.0, 1.0, 'B']]],
            [6.0, 'CD', '', '', [[6.0, 1.0, 'C'], [7.0, 1.0, 'D']]],
        ]
        # Before first line
        self.assertEqual(timing.word_progress(rows, 1.0), {'line': 0, 'pre': True, 'words': []})
        # Mid-line, pause freezes at same pos, second line never lights early
        p1 = timing.word_progress(rows, 2.5)
        self.assertEqual(p1, {'line': 0, 'pre': False, 'words': [0.5, 0.0]})
        self.assertEqual(timing.word_progress(rows, 2.5), p1)
        # Seek forward to line 1 then backward seek to line 0 resets cleanly
        self.assertEqual(timing.word_progress(rows, 6.5)['line'], 1)
        self.assertEqual(timing.word_progress(rows, 3.5), {'line': 0, 'pre': False, 'words': [1.0, 0.5]})

    def test_segments_and_instrumental_vs_failed(self):
        # Reliable word ends detect interlude and outro
        word_rows = [
            [6.0, 'A', '', '', [[6.0, 2.0, 'A']]],
            [20.0, 'B', '', '', [[20.0, 2.0, 'B']]],
        ]
        seg = timing.segments(word_rows, min_gap=8.0, min_intro=4.0, duration=35.0)
        self.assertEqual(seg['status'], 'synced')
        self.assertEqual(seg['intro'], (0.0, 6.0))
        self.assertEqual(seg['interludes'], [(8.0, 20.0)])
        self.assertEqual(seg['outro'], (22.0, 35.0))

        # Line-only rows have no reliable end time -> never guess interludes or outro
        line_rows = [[6.0, 'A', '', ''], [20.0, 'B', '', '']]
        seg_no_end = timing.segments(line_rows, min_gap=8.0, min_intro=4.0, duration=35.0)
        self.assertEqual(seg_no_end['intro'], (0.0, 6.0))
        self.assertEqual(seg_no_end['interludes'], [])
        self.assertIsNone(seg_no_end['outro'])

        # Distinguish instrumental from failed fetch
        self.assertEqual(timing.segments([], raw_text='[00:00.00]纯音乐，请欣赏')['status'], 'instrumental')
        self.assertEqual(timing.segments([], status='failed')['status'], 'failed')

    def test_match_recording_and_manual_binding(self):
        q = {'id': 'local1', 'name': '晴天', 'artist': '周杰伦', 'album': '叶惠美', 'dur': 269}
        cands = [
            {'id': 'w1', 'name': '晴天 (Live)', 'artist': '周杰伦', 'album': '演唱会', 'dur': 270},
            {'id': 'w2', 'name': '晴天 (Remix)', 'artist': '周杰伦', 'album': 'Remix', 'dur': 269},
            {'id': 'w3', 'name': '晴天', 'artist': '翻唱歌手', 'album': 'Cover', 'dur': 269},
            {'id': 'w4', 'name': '晴天', 'artist': '周杰伦', 'album': '叶惠美', 'dur': 269},
        ]
        res = timing.match_recording(q, cands)
        self.assertEqual(res['status'], 'matched')
        self.assertEqual(res['candidate']['id'], 'w4')

        # Never mix original with live/remix/cover even when only live exists
        only_live = [cands[0], cands[1]]
        self.assertEqual(timing.match_recording(q, only_live)['status'], 'unmatched')

        # Source ID takes priority before metadata
        q_src = {'id': 'local1', 'source_id': 'w1', 'name': 'Wrong', 'artist': 'Wrong', 'dur': 10}
        self.assertEqual(timing.match_recording(q_src, cands)['candidate']['id'], 'w1')

        # Conflict / ambiguity triggers pending confirmation
        ambig = [
            {'id': 'a1', 'name': 'Halo', 'artist': 'Artist', 'album': 'Album A', 'dur': 200},
            {'id': 'a2', 'name': 'Halo', 'artist': 'Artist', 'album': 'Album B', 'dur': 200},
        ]
        res_ambig = timing.match_recording({'id': 'q1', 'name': 'Halo', 'artist': 'Artist', 'dur': 200}, ambig)
        self.assertEqual(res_ambig['status'], 'pending')
        self.assertEqual(len(res_ambig['candidates']), 2)

        # Manual binding persists and overrides
        bindings = timing.bind_recording({}, 'q1', 'a2')
        res_bound = timing.match_recording({'id': 'q1', 'name': 'Halo', 'artist': 'Artist', 'dur': 200}, ambig, bindings=bindings)
        self.assertEqual(res_bound['status'], 'bound')
        self.assertEqual(res_bound['candidate']['id'], 'a2')


if __name__ == '__main__':
    unittest.main()
