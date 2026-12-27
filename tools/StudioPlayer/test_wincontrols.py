import ctypes
import queue
import threading
import types
import unittest
from unittest.mock import MagicMock, patch

import wincontrols as wc


class FakeWin32API:
    """Thread-safe in-memory Win32 API mock with real message pump semantics."""

    def __init__(self, windows=None, failing_hotkeys=None, menu_choice=0):
        self.windows = dict(windows or {})  # hwnd -> dict(pid, owner, visible, iconic, area)
        self.failing_hotkeys = set(failing_hotkeys or ())
        self.menu_choice = menu_choice

        self.calls = []
        self.tray_icons = {}  # (hwnd, icon_id) -> dict
        self.hotkeys = {}  # (hwnd, hotkey_id) -> (mods, vk)
        self.classes = {}  # class_name -> wndproc
        self.alive_hwnds = set()
        self.menus = {}
        self.next_hwnd = 0x1000
        self.next_menu = 0x5000
        self.taskbar_msg = 0xC123
        self.msg_queue = queue.Queue()
        self.lock = threading.RLock()

    def get_module_handle(self):
        return 0x400000

    def load_default_icon(self):
        return 0x2000

    def register_window_message(self, name):
        self.calls.append(('RegisterWindowMessageW', name))
        return self.taskbar_msg

    def register_class(self, class_name, wndproc_cb, hinstance):
        self.calls.append(('RegisterClassExW', class_name, hinstance))
        self.classes[class_name] = wndproc_cb
        return 1

    def unregister_class(self, class_name, hinstance):
        self.calls.append(('UnregisterClassW', class_name, hinstance))
        self.classes.pop(class_name, None)
        return True

    def create_window(self, class_name, title, hinstance):
        with self.lock:
            self.next_hwnd += 1
            hwnd = self.next_hwnd
            self.alive_hwnds.add(hwnd)
            self._active_class = class_name
            self.calls.append(('CreateWindowExW', hwnd, class_name, title))
            return hwnd

    def destroy_window(self, hwnd):
        self.calls.append(('DestroyWindow', hwnd))
        with self.lock:
            if hwnd not in self.alive_hwnds:
                return False
            self.alive_hwnds.remove(hwnd)
        wndproc = self.classes.get(self._active_class)
        if wndproc is not None:
            wndproc(hwnd, wc.WM_DESTROY, 0, 0)
        return True

    def def_window_proc(self, hwnd, msg, wparam, lparam):
        return 0

    def post_message(self, hwnd, msg, wparam=0, lparam=0):
        self.calls.append(('PostMessageW', hwnd, msg, wparam, lparam))
        self.msg_queue.put((hwnd, msg, wparam, lparam))
        return True

    def post_quit_message(self, code=0):
        self.calls.append(('PostQuitMessage', code))
        self.msg_queue.put((0, None, code, 0))

    def pump_messages(self):
        while True:
            hwnd, msg, wparam, lparam = self.msg_queue.get()
            if msg is None:
                break
            wndproc = self.classes.get(self._active_class)
            if wndproc is not None:
                wndproc(hwnd, msg, wparam, lparam)

    def shell_notify_icon(self, message, hwnd, icon_id, flags=0, callback_msg=0, hicon=0, tip=''):
        self.calls.append(('Shell_NotifyIconW', message, hwnd, icon_id, flags, callback_msg, hicon, tip))
        key = (hwnd, icon_id)
        if message == wc.NIM_ADD:
            self.tray_icons[key] = {'flags': flags, 'callback': callback_msg, 'hicon': hicon, 'tip': tip}
            return True
        if message == wc.NIM_MODIFY:
            if key in self.tray_icons:
                self.tray_icons[key].update(flags=flags, tip=tip)
                return True
            return False
        if message == wc.NIM_DELETE:
            return self.tray_icons.pop(key, None) is not None
        return False

    def register_hotkey(self, hwnd, hotkey_id, modifiers, vk):
        self.calls.append(('RegisterHotKey', hwnd, hotkey_id, modifiers, vk))
        if (modifiers, vk) in self.failing_hotkeys:
            return False
        self.hotkeys[(hwnd, hotkey_id)] = (modifiers, vk)
        return True

    def unregister_hotkey(self, hwnd, hotkey_id):
        self.calls.append(('UnregisterHotKey', hwnd, hotkey_id))
        return self.hotkeys.pop((hwnd, hotkey_id), None) is not None

    def enum_windows(self):
        return list(self.windows.keys())

    def get_window_pid(self, hwnd):
        return self.windows.get(hwnd, {}).get('pid', 0)

    def get_owner(self, hwnd):
        return self.windows.get(hwnd, {}).get('owner', 0)

    def is_window(self, hwnd):
        return hwnd in self.windows or hwnd in self.alive_hwnds

    def is_window_visible(self, hwnd):
        return self.windows.get(hwnd, {}).get('visible', False)

    def is_iconic(self, hwnd):
        return self.windows.get(hwnd, {}).get('iconic', False)

    def has_window_area(self, hwnd):
        return self.windows.get(hwnd, {}).get('area', False)

    def show_window(self, hwnd, cmd):
        self.calls.append(('ShowWindow', hwnd, cmd))
        if hwnd in self.windows:
            if cmd == wc.SW_RESTORE:
                self.windows[hwnd]['iconic'] = False
                self.windows[hwnd]['visible'] = True
            elif cmd == wc.SW_SHOW:
                self.windows[hwnd]['visible'] = True
        return True

    def set_foreground_window(self, hwnd):
        self.calls.append(('SetForegroundWindow', hwnd))
        return True

    def bring_window_to_top(self, hwnd):
        self.calls.append(('BringWindowToTop', hwnd))
        return True

    def create_popup_menu(self):
        self.next_menu += 1
        hmenu = self.next_menu
        self.menus[hmenu] = []
        return hmenu

    def append_menu(self, hmenu, flags, item_id, text):
        self.menus[hmenu].append((flags, item_id, text))
        return True

    def destroy_menu(self, hmenu):
        self.calls.append(('DestroyMenu', hmenu))
        self.menus.pop(hmenu, None)
        return True

    def get_cursor_pos(self):
        return (120, 240)

    def track_popup_menu(self, hmenu, flags, x, y, hwnd):
        self.calls.append(('TrackPopupMenu', hmenu, flags, x, y, hwnd, list(self.menus.get(hmenu, []))))
        return self.menu_choice


def make_engine():
    return types.SimpleNamespace(
        events=queue.Queue(),
        prefs={'tray': False, 'global_keys': False},
        paused=False,
        note_messages=[],
        note=lambda msg: None,
    )


class WinControlsTests(unittest.TestCase):
    def test_opt_in_default_creates_no_ui_or_threads(self):
        e = make_engine()
        api = FakeWin32API()
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            self.assertFalse(ctrl.tray_enabled)
            self.assertFalse(ctrl.keys_enabled)
            self.assertFalse(ctrl.tray_active)
            self.assertEqual(ctrl.registered_hotkeys, {})
            self.assertEqual(api.calls, [])
            self.assertIsNone(ctrl._thread)
        finally:
            ctrl.close()

    def test_update_lifecycle_and_no_orphan_on_close(self):
        e = make_engine()
        api = FakeWin32API()
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            ctrl.update(True, False)
            self.assertTrue(ctrl.tray_active)
            self.assertEqual(len(api.tray_icons), 1)
            self.assertEqual(len(api.hotkeys), 0)

            # Idempotent update must not create duplicate tray icons
            ctrl.update(True, False)
            add_calls = [c for c in api.calls if c[0] == 'Shell_NotifyIconW' and c[1] == wc.NIM_ADD]
            self.assertEqual(len(add_calls), 1)

            # Enable hotkeys alongside tray
            ctrl.update(True, True)
            self.assertTrue(ctrl.tray_active)
            self.assertEqual(set(ctrl.registered_hotkeys.values()), {'pause', 'prev', 'next'})
            self.assertEqual(len(api.hotkeys), 3)
            for mods, vk in api.hotkeys.values():
                self.assertTrue(wc.is_safe_hotkey(mods, vk))

            # Disable tray while keeping hotkeys
            ctrl.update(False, True)
            self.assertFalse(ctrl.tray_active)
            self.assertEqual(len(api.tray_icons), 0)
            self.assertEqual(len(api.hotkeys), 3)

            # Re-enable tray and close cleanly -> no orphan tray or hotkeys
            ctrl.update(True, True)
            self.assertEqual(len(api.tray_icons), 1)
            self.assertEqual(len(api.hotkeys), 3)
        finally:
            ctrl.close()

        self.assertTrue(ctrl.closed)
        self.assertFalse(ctrl.tray_active)
        self.assertEqual(len(api.tray_icons), 0)
        self.assertEqual(len(api.hotkeys), 0)
        self.assertEqual(len(api.alive_hwnds), 0)
        self.assertEqual(len(api.classes), 0)

        # Idempotent close and update-after-close safety
        ctrl.close()
        ctrl.update(True, True)
        self.assertEqual(len(api.tray_icons), 0)
        self.assertEqual(len(api.hotkeys), 0)

    def test_opt_out_both_tears_down_and_can_re_enable(self):
        e = make_engine()
        api = FakeWin32API()
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            ctrl.update(True, True)
            self.assertIsNotNone(ctrl._thread)
            ctrl.update(False, False)
            self.assertEqual(len(api.tray_icons), 0)
            self.assertEqual(len(api.hotkeys), 0)
            self.assertIsNone(ctrl._thread)

            ctrl.update(False, True)
            self.assertEqual(len(api.tray_icons), 0)
            self.assertEqual(len(api.hotkeys), 3)
        finally:
            ctrl.close()
        self.assertEqual(len(api.hotkeys), 0)

    def test_find_parent_window_strictly_by_pid_and_restore(self):
        e = make_engine()
        windows = {
            0x2001: {'pid': 9999, 'owner': 0, 'visible': True, 'iconic': False, 'area': True},
            0x2002: {'pid': 4242, 'owner': 0x2003, 'visible': True, 'iconic': False, 'area': True},
            0x2003: {'pid': 4242, 'owner': 0, 'visible': False, 'iconic': True, 'area': True},
        }
        api = FakeWin32API(windows=windows)
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            ctrl.update(True, False)
            hwnd = ctrl._hwnd
            # Double-click tray icon restores unowned parent window 0x2003 (not 0x2001 or owned 0x2002)
            done = threading.Event()
            api.post_message(hwnd, wc.WM_TRAYICON, wc.TRAY_ICON_ID, wc.WM_LBUTTONDBLCLK)
            with ctrl._lock:
                ctrl._sync_events.append(done)
            api.post_message(hwnd, wc.WM_APP_SYNC, 0, 0)
            self.assertTrue(done.wait(timeout=2.0))

            self.assertIn(('ShowWindow', 0x2003, wc.SW_RESTORE), api.calls)
            self.assertIn(('BringWindowToTop', 0x2003), api.calls)
            self.assertIn(('SetForegroundWindow', 0x2003), api.calls)
            self.assertFalse(any(c[1] == 0x2001 for c in api.calls if c[0] == 'ShowWindow'))
            self.assertFalse(any(c[1] == 0x2002 for c in api.calls if c[0] == 'ShowWindow'))
        finally:
            ctrl.close()

    def test_os_getppid_used_by_default_and_rejects_self_pid(self):
        e = make_engine()
        api = FakeWin32API(windows={
            0x3001: {'pid': 7777, 'owner': 0, 'visible': False, 'iconic': False, 'area': True},
        })
        with patch('wincontrols.os.getppid', return_value=7777), patch('wincontrols.os.getpid', return_value=8888):
            ctrl = wc.start(e, api=api)
            try:
                self.assertEqual(ctrl.find_parent_window(), 0x3001)
                self.assertTrue(ctrl.restore_window())
                self.assertIn(('ShowWindow', 0x3001, wc.SW_SHOW), api.calls)
            finally:
                ctrl.close()

        with patch('wincontrols.os.getppid', return_value=8888), patch('wincontrols.os.getpid', return_value=8888):
            ctrl2 = wc.start(e, api=api)
            try:
                self.assertEqual(ctrl2.find_parent_window(), 0)
                self.assertFalse(ctrl2.restore_window())
            finally:
                ctrl2.close()

    def test_tray_context_menu_actions_pause_resume_prev_next(self):
        for paused_state, expected_id, expected_label in [
            (False, wc.CMD_PAUSE, '暂停播放'),
            (True, wc.CMD_RESUME, '继续播放'),
        ]:
            e = make_engine()
            e.paused = paused_state
            api = FakeWin32API(menu_choice=expected_id)
            ctrl = wc.start(e, api=api, parent_pid=4242)
            try:
                ctrl.update(True, False)
                ctrl._handle_message(ctrl._hwnd, wc.WM_TRAYICON, wc.TRAY_ICON_ID, wc.WM_RBUTTONUP)

                menu_calls = [c for c in api.calls if c[0] == 'TrackPopupMenu']
                self.assertEqual(len(menu_calls), 1)
                items = menu_calls[0][6]
                self.assertIn((wc.MF_STRING, expected_id, expected_label), items)
                self.assertIn((wc.MF_STRING, wc.CMD_PREV, '上一首'), items)
                self.assertIn((wc.MF_STRING, wc.CMD_NEXT, '下一首'), items)
                self.assertIn((wc.MF_STRING, wc.CMD_RESTORE, '显示窗口'), items)
                self.assertEqual(e.events.get_nowait(), ('cmd', ['pause']))

                # Direct prev/next menu commands
                ctrl._handle_message(ctrl._hwnd, wc.WM_COMMAND, wc.CMD_PREV, 0)
                ctrl._handle_message(ctrl._hwnd, wc.WM_COMMAND, wc.CMD_NEXT, 0)
                self.assertEqual(e.events.get_nowait(), ('cmd', ['prev']))
                self.assertEqual(e.events.get_nowait(), ('cmd', ['next']))
                self.assertEqual(len(api.menus), 0)
            finally:
                ctrl.close()

    def test_hotkeys_non_conflicting_fallback_and_dispatch(self):
        self.assertFalse(wc.is_safe_hotkey(0, wc.VK_SPACE))
        self.assertFalse(wc.is_safe_hotkey(wc.MOD_CONTROL, ord('K')))
        self.assertFalse(wc.is_safe_hotkey(wc.MOD_ALT, 0x73))  # Alt+F4
        self.assertFalse(wc.is_safe_hotkey(wc.MOD_WIN | wc.MOD_CONTROL, wc.VK_SPACE))
        self.assertFalse(wc.is_safe_hotkey(wc.MOD_CONTROL | wc.MOD_ALT, wc.VK_DELETE))
        self.assertFalse(wc.is_safe_hotkey(wc.MOD_CONTROL | wc.MOD_SHIFT, wc.VK_ESCAPE))
        self.assertTrue(wc.is_safe_hotkey(wc.MOD_CONTROL | wc.MOD_ALT | wc.MOD_NOREPEAT, wc.VK_SPACE))
        self.assertTrue(wc.is_safe_hotkey(wc.MOD_ALT | wc.MOD_SHIFT | wc.MOD_NOREPEAT, ord('P')))

        # Simulate primary pause hotkey already taken -> falls back cleanly
        primary_pause = wc.HOTKEY_SPECS[0][2]
        fallback_pause = wc.HOTKEY_SPECS[0][3]
        e = make_engine()
        api = FakeWin32API(failing_hotkeys={primary_pause})
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            ctrl.update(False, True)
            self.assertEqual(ctrl.hotkey_combos[1], fallback_pause)
            for hid in (1, 2, 3):
                ctrl._handle_message(ctrl._hwnd, wc.WM_HOTKEY, hid, 0)
            self.assertEqual(e.events.get_nowait(), ('cmd', ['pause']))
            self.assertEqual(e.events.get_nowait(), ('cmd', ['prev']))
            self.assertEqual(e.events.get_nowait(), ('cmd', ['next']))
        finally:
            ctrl.close()

    def test_taskbar_recreate_and_endsession_cleanup(self):
        e = make_engine()
        api = FakeWin32API()
        ctrl = wc.start(e, api=api, parent_pid=4242)
        try:
            ctrl.update(True, True)
            self.assertTrue(ctrl.tray_active)
            # Simulate explorer restart broadcast
            ctrl._handle_message(ctrl._hwnd, api.taskbar_msg, 0, 0)
            add_calls = [c for c in api.calls if c[0] == 'Shell_NotifyIconW' and c[1] == wc.NIM_ADD]
            self.assertEqual(len(add_calls), 2)

            # Simulate Windows session shutdown
            ctrl._handle_message(ctrl._hwnd, wc.WM_ENDSESSION, 1, 0)
            self.assertFalse(ctrl.tray_active)
            self.assertEqual(len(api.tray_icons), 0)
            self.assertEqual(len(api.hotkeys), 0)
        finally:
            ctrl.close()

    def test_ctypes_win32_wrapper_mocked_windll(self):
        fake_user32 = MagicMock()
        fake_shell32 = MagicMock()
        fake_kernel32 = MagicMock()
        fake_kernel32.GetModuleHandleW.return_value = 0x1000
        fake_user32.LoadIconW.return_value = 0x2000
        fake_user32.RegisterWindowMessageW.return_value = 0xC001
        fake_user32.RegisterClassExW.return_value = 1
        fake_user32.CreateWindowExW.return_value = 0x3000
        fake_user32.RegisterHotKey.return_value = 1
        fake_user32.UnregisterHotKey.return_value = 1
        fake_user32.DestroyWindow.return_value = 1
        fake_user32.UnregisterClassW.return_value = 1
        fake_shell32.Shell_NotifyIconW.return_value = 1

        fake_windll = types.SimpleNamespace(
            user32=fake_user32,
            shell32=fake_shell32,
            kernel32=fake_kernel32,
        )
        with patch.object(ctypes, 'windll', fake_windll, create=True):
            backend = wc._Win32()
            self.assertGreater(ctypes.sizeof(wc.NOTIFYICONDATAW), 0)
            self.assertGreater(ctypes.sizeof(wc.WNDCLASSEXW), 0)
            self.assertEqual(backend.get_module_handle(), 0x1000)
            self.assertTrue(backend.shell_notify_icon(wc.NIM_ADD, 0x3000, 1, wc.NIF_MESSAGE, wc.WM_TRAYICON, 0x2000, 'MP Solo'))
            self.assertTrue(backend.register_hotkey(0x3000, 1, wc.MOD_CONTROL | wc.MOD_ALT | wc.MOD_NOREPEAT, wc.VK_SPACE))
            self.assertTrue(backend.unregister_hotkey(0x3000, 1))
            self.assertTrue(backend.destroy_window(0x3000))
            fake_shell32.Shell_NotifyIconW.assert_called_once()
            fake_user32.RegisterHotKey.assert_called_once()
            fake_user32.UnregisterHotKey.assert_called_once()

    def test_extension_screen_and_handle_contract(self):
        notes = []
        saves = []
        e = types.SimpleNamespace(events=queue.Queue(), prefs={}, paused=False, note=notes.append)
        api = FakeWin32API()
        ctrl = wc.start(e, api=api, parent_pid=4242)
        studio_obj = types.SimpleNamespace(e=e, db={}, key='wincontrols', save=lambda: saves.append(True))
        try:
            title, subtitle, rows = wc.screen(studio_obj, 'wincontrols')
            self.assertTrue(title and subtitle)
            self.assertLessEqual(len(rows), 5)
            for r in rows:
                buttons = r[2]
                self.assertLessEqual(len(buttons), 3)
                for b in buttons:
                    self.assertLessEqual(len(b[0]), 5)

            wc.handle(studio_obj, 'wincontrols_tray', True)
            self.assertTrue(studio_obj.db['wincontrols']['tray'])
            self.assertTrue(ctrl.tray_active)
            wc.handle(studio_obj, 'wincontrols_keys', True)
            self.assertEqual(len(ctrl.registered_hotkeys), 3)
            wc.handle(studio_obj, 'wincontrols_cmd', 'next')
            self.assertEqual(e.events.get_nowait(), ('cmd', ['next']))
            self.assertGreaterEqual(len(saves), 3)
            self.assertGreaterEqual(len(notes), 2)
        finally:
            ctrl.close()


if __name__ == '__main__':
    unittest.main()
