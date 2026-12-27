"""Opt-in Win32 system tray icon and global hotkeys via ctypes.

Main-loop integration:
    ctrl = wincontrols.start(e)
    ctrl.update(tray_enabled, keys_enabled)
    ctrl.close()
"""

from __future__ import annotations

import atexit
import ctypes
import ctypes.wintypes as wt
import os
import sys
import threading
import weakref

# Window / tray / hotkey Win32 constants
WM_NULL = 0x0000
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_ENDSESSION = 0x0016
WM_COMMAND = 0x0111
WM_HOTKEY = 0x0312
WM_APP = 0x8000

WM_TRAYICON = WM_APP + 1
WM_APP_SYNC = WM_APP + 2

WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205
WM_CONTEXTMENU = 0x007B

NIM_ADD = 0x00000000
NIM_MODIFY = 0x00000001
NIM_DELETE = 0x00000002

NIF_MESSAGE = 0x00000001
NIF_ICON = 0x00000002
NIF_TIP = 0x00000004

MF_STRING = 0x00000000
MF_SEPARATOR = 0x00000800

TPM_RIGHTBUTTON = 0x0002
TPM_RETURNCMD = 0x0100

SW_SHOW = 5
SW_RESTORE = 9

GW_OWNER = 4

IDI_APPLICATION = 32512

MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

VK_ESCAPE = 0x1B
VK_SPACE = 0x20
VK_LEFT = 0x25
VK_RIGHT = 0x27
VK_DELETE = 0x2E
VK_OEM_COMMA = 0xBC
VK_OEM_PERIOD = 0xBE

TRAY_ICON_ID = 1

CMD_RESTORE = 1001
CMD_PAUSE = 1002
CMD_RESUME = 1003
CMD_TOGGLE = 1004
CMD_PREV = 1005
CMD_NEXT = 1006

HOTKEY_SPECS = (
    (1, 'pause', (MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE), (MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, ord('P'))),
    (2, 'prev', (MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_OEM_COMMA), (MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, VK_LEFT)),
    (3, 'next', (MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_OEM_PERIOD), (MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, VK_RIGHT)),
)

LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
WNDENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

_CONTROLLERS: weakref.WeakKeyDictionary[object, WinControlsController] = weakref.WeakKeyDictionary()
_CONTROLLERS_BY_ID: dict[int, tuple[object, WinControlsController]] = {}


def _set_controller(e, ctrl: WinControlsController) -> None:
    try:
        _CONTROLLERS[e] = ctrl
    except TypeError:
        _CONTROLLERS_BY_ID[id(e)] = (e, ctrl)


def _get_controller(e) -> WinControlsController | None:
    try:
        ctrl = _CONTROLLERS.get(e)
        if ctrl is not None:
            return ctrl
    except TypeError:
        pass
    entry = _CONTROLLERS_BY_ID.get(id(e))
    if entry is not None and entry[0] is e:
        return entry[1]
    return None


def _pop_controller(e) -> None:
    try:
        _CONTROLLERS.pop(e, None)
    except TypeError:
        pass
    entry = _CONTROLLERS_BY_ID.get(id(e))
    if entry is not None and entry[0] is e:
        _CONTROLLERS_BY_ID.pop(id(e), None)


class GUID(ctypes.Structure):
    _fields_ = [
        ('Data1', wt.DWORD),
        ('Data2', wt.WORD),
        ('Data3', wt.WORD),
        ('Data4', ctypes.c_ubyte * 8),
    ]


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ('cbSize', wt.UINT),
        ('style', wt.UINT),
        ('lpfnWndProc', WNDPROC),
        ('cbClsExtra', ctypes.c_int),
        ('cbWndExtra', ctypes.c_int),
        ('hInstance', wt.HINSTANCE),
        ('hIcon', wt.HICON),
        ('hCursor', wt.HANDLE),
        ('hbrBackground', wt.HBRUSH),
        ('lpszMenuName', wt.LPCWSTR),
        ('lpszClassName', wt.LPCWSTR),
        ('hIconSm', wt.HICON),
    ]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ('cbSize', wt.DWORD),
        ('hWnd', wt.HWND),
        ('uID', wt.UINT),
        ('uFlags', wt.UINT),
        ('uCallbackMessage', wt.UINT),
        ('hIcon', wt.HICON),
        ('szTip', ctypes.c_wchar * 128),
        ('dwState', wt.DWORD),
        ('dwStateMask', wt.DWORD),
        ('szInfo', ctypes.c_wchar * 256),
        ('uTimeoutOrVersion', wt.UINT),
        ('szInfoTitle', ctypes.c_wchar * 64),
        ('dwInfoFlags', wt.DWORD),
        ('guidItem', GUID),
        ('hBalloonIcon', wt.HICON),
    ]


def is_safe_hotkey(modifiers: int, vk: int) -> bool:
    """Return True if hotkey uses non-conflicting global modifiers."""
    if not isinstance(modifiers, int) or not isinstance(vk, int):
        return False
    if vk <= 0 or vk >= 255:
        return False
    if modifiers & MOD_WIN:
        return False
    base = modifiers & (MOD_ALT | MOD_CONTROL | MOD_SHIFT)
    # Require at least two modifier keys so global shortcuts never collide with
    # unmodified keys or single-modifier app shortcuts (e.g. Ctrl+K, Alt+F4).
    if bin(base).count('1') < 2:
        return False
    if base == (MOD_CONTROL | MOD_ALT) and vk == VK_DELETE:
        return False
    if base == (MOD_CONTROL | MOD_SHIFT) and vk == VK_ESCAPE:
        return False
    return True


class _Win32:
    """Thin ctypes binding wrapper for Win32 user32/shell32/kernel32 calls."""

    def __init__(self) -> None:
        windll = getattr(ctypes, 'windll', None)
        if windll is None:
            raise OSError('Win32 ctypes.windll is unavailable on this platform')
        self.user32 = windll.user32
        self.shell32 = windll.shell32
        self.kernel32 = windll.kernel32
        self._configure()

    def _configure(self) -> None:
        u = self.user32
        s = self.shell32
        k = self.kernel32

        k.GetModuleHandleW.argtypes = [wt.LPCWSTR]
        k.GetModuleHandleW.restype = wt.HMODULE

        u.RegisterClassExW.argtypes = [ctypes.POINTER(WNDCLASSEXW)]
        u.RegisterClassExW.restype = wt.ATOM
        u.UnregisterClassW.argtypes = [wt.LPCWSTR, wt.HINSTANCE]
        u.UnregisterClassW.restype = wt.BOOL

        u.CreateWindowExW.argtypes = [
            wt.DWORD, wt.LPCWSTR, wt.LPCWSTR, wt.DWORD,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wt.HWND, wt.HMENU, wt.HINSTANCE, wt.LPVOID,
        ]
        u.CreateWindowExW.restype = wt.HWND
        u.DestroyWindow.argtypes = [wt.HWND]
        u.DestroyWindow.restype = wt.BOOL
        u.DefWindowProcW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
        u.DefWindowProcW.restype = LRESULT
        u.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
        u.PostMessageW.restype = wt.BOOL
        u.GetMessageW.argtypes = [ctypes.POINTER(wt.MSG), wt.HWND, wt.UINT, wt.UINT]
        u.GetMessageW.restype = ctypes.c_int
        u.TranslateMessage.argtypes = [ctypes.POINTER(wt.MSG)]
        u.TranslateMessage.restype = wt.BOOL
        u.DispatchMessageW.argtypes = [ctypes.POINTER(wt.MSG)]
        u.DispatchMessageW.restype = LRESULT
        u.PostQuitMessage.argtypes = [ctypes.c_int]
        u.PostQuitMessage.restype = None

        u.LoadIconW.argtypes = [wt.HINSTANCE, wt.LPCWSTR]
        u.LoadIconW.restype = wt.HICON
        u.RegisterWindowMessageW.argtypes = [wt.LPCWSTR]
        u.RegisterWindowMessageW.restype = wt.UINT

        u.RegisterHotKey.argtypes = [wt.HWND, ctypes.c_int, wt.UINT, wt.UINT]
        u.RegisterHotKey.restype = wt.BOOL
        u.UnregisterHotKey.argtypes = [wt.HWND, ctypes.c_int]
        u.UnregisterHotKey.restype = wt.BOOL

        u.EnumWindows.argtypes = [WNDENUMPROC, wt.LPARAM]
        u.EnumWindows.restype = wt.BOOL
        u.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
        u.GetWindowThreadProcessId.restype = wt.DWORD
        u.GetWindow.argtypes = [wt.HWND, wt.UINT]
        u.GetWindow.restype = wt.HWND
        u.IsWindow.argtypes = [wt.HWND]
        u.IsWindow.restype = wt.BOOL
        u.IsWindowVisible.argtypes = [wt.HWND]
        u.IsWindowVisible.restype = wt.BOOL
        u.IsIconic.argtypes = [wt.HWND]
        u.IsIconic.restype = wt.BOOL
        u.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
        u.GetWindowRect.restype = wt.BOOL
        u.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
        u.ShowWindow.restype = wt.BOOL
        u.SetForegroundWindow.argtypes = [wt.HWND]
        u.SetForegroundWindow.restype = wt.BOOL
        u.BringWindowToTop.argtypes = [wt.HWND]
        u.BringWindowToTop.restype = wt.BOOL

        u.CreatePopupMenu.argtypes = []
        u.CreatePopupMenu.restype = wt.HMENU
        u.AppendMenuW.argtypes = [wt.HMENU, wt.UINT, ctypes.c_size_t, wt.LPCWSTR]
        u.AppendMenuW.restype = wt.BOOL
        u.DestroyMenu.argtypes = [wt.HMENU]
        u.DestroyMenu.restype = wt.BOOL
        u.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
        u.GetCursorPos.restype = wt.BOOL
        u.TrackPopupMenu.argtypes = [
            wt.HMENU, wt.UINT, ctypes.c_int, ctypes.c_int,
            ctypes.c_int, wt.HWND, ctypes.c_void_p,
        ]
        u.TrackPopupMenu.restype = wt.BOOL

        s.Shell_NotifyIconW.argtypes = [wt.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
        s.Shell_NotifyIconW.restype = wt.BOOL

    def get_module_handle(self) -> int:
        return int(self.kernel32.GetModuleHandleW(None) or 0)

    def load_default_icon(self) -> int:
        res = ctypes.cast(ctypes.c_void_p(IDI_APPLICATION), wt.LPCWSTR)
        return int(self.user32.LoadIconW(None, res) or 0)

    def register_window_message(self, name: str) -> int:
        return int(self.user32.RegisterWindowMessageW(name) or 0)

    def register_class(self, class_name: str, wndproc_cb: WNDPROC, hinstance: int) -> int:
        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = wndproc_cb
        wc.hInstance = hinstance
        wc.lpszClassName = class_name
        return int(self.user32.RegisterClassExW(ctypes.byref(wc)) or 0)

    def unregister_class(self, class_name: str, hinstance: int) -> bool:
        return bool(self.user32.UnregisterClassW(class_name, hinstance))

    def create_window(self, class_name: str, title: str, hinstance: int) -> int:
        return int(self.user32.CreateWindowExW(
            0, class_name, title, 0,
            0, 0, 0, 0, None, None, hinstance, None,
        ) or 0)

    def destroy_window(self, hwnd: int) -> bool:
        return bool(self.user32.DestroyWindow(hwnd))

    def def_window_proc(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        return int(self.user32.DefWindowProcW(hwnd, msg, wparam, lparam))

    def post_message(self, hwnd: int, msg: int, wparam: int = 0, lparam: int = 0) -> bool:
        return bool(self.user32.PostMessageW(hwnd, msg, wparam, lparam))

    def post_quit_message(self, code: int = 0) -> None:
        self.user32.PostQuitMessage(code)

    def pump_messages(self) -> None:
        msg = wt.MSG()
        while self.user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            self.user32.TranslateMessage(ctypes.byref(msg))
            self.user32.DispatchMessageW(ctypes.byref(msg))

    def shell_notify_icon(self, message: int, hwnd: int, icon_id: int, flags: int = 0,
                          callback_msg: int = 0, hicon: int = 0, tip: str = '') -> bool:
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = hwnd
        nid.uID = icon_id
        nid.uFlags = flags
        nid.uCallbackMessage = callback_msg
        nid.hIcon = hicon
        if tip:
            nid.szTip = tip[:127]
        return bool(self.shell32.Shell_NotifyIconW(message, ctypes.byref(nid)))

    def register_hotkey(self, hwnd: int, hotkey_id: int, modifiers: int, vk: int) -> bool:
        return bool(self.user32.RegisterHotKey(hwnd, hotkey_id, modifiers, vk))

    def unregister_hotkey(self, hwnd: int, hotkey_id: int) -> bool:
        return bool(self.user32.UnregisterHotKey(hwnd, hotkey_id))

    def enum_windows(self) -> list[int]:
        hwnds: list[int] = []

        @WNDENUMPROC
        def _collect(hwnd: int, _lparam: int) -> bool:
            hwnds.append(int(hwnd))
            return True

        self.user32.EnumWindows(_collect, 0)
        return hwnds

    def get_window_pid(self, hwnd: int) -> int:
        pid = wt.DWORD(0)
        self.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        return int(pid.value)

    def get_owner(self, hwnd: int) -> int:
        return int(self.user32.GetWindow(hwnd, GW_OWNER) or 0)

    def is_window(self, hwnd: int) -> bool:
        return bool(self.user32.IsWindow(hwnd))

    def is_window_visible(self, hwnd: int) -> bool:
        return bool(self.user32.IsWindowVisible(hwnd))

    def is_iconic(self, hwnd: int) -> bool:
        return bool(self.user32.IsIconic(hwnd))

    def has_window_area(self, hwnd: int) -> bool:
        rect = wt.RECT()
        if not self.user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return False
        return (rect.right - rect.left) > 0 and (rect.bottom - rect.top) > 0

    def show_window(self, hwnd: int, cmd: int) -> bool:
        return bool(self.user32.ShowWindow(hwnd, cmd))

    def set_foreground_window(self, hwnd: int) -> bool:
        return bool(self.user32.SetForegroundWindow(hwnd))

    def bring_window_to_top(self, hwnd: int) -> bool:
        return bool(self.user32.BringWindowToTop(hwnd))

    def create_popup_menu(self) -> int:
        return int(self.user32.CreatePopupMenu() or 0)

    def append_menu(self, hmenu: int, flags: int, item_id: int, text: str | None) -> bool:
        return bool(self.user32.AppendMenuW(hmenu, flags, item_id, text))

    def destroy_menu(self, hmenu: int) -> bool:
        return bool(self.user32.DestroyMenu(hmenu))

    def get_cursor_pos(self) -> tuple[int, int]:
        pt = wt.POINT()
        self.user32.GetCursorPos(ctypes.byref(pt))
        return int(pt.x), int(pt.y)

    def track_popup_menu(self, hmenu: int, flags: int, x: int, y: int, hwnd: int) -> int:
        return int(self.user32.TrackPopupMenu(hmenu, flags, x, y, 0, hwnd, None) or 0)


class WinControlsController:
    """Manages opt-in Win32 tray icon, global hotkeys, and parent window restore."""

    def __init__(
        self,
        e,
        tray_enabled: bool = False,
        keys_enabled: bool = False,
        *,
        api=None,
        parent_pid: int | None = None,
        tip: str = 'MP Solo',
    ) -> None:
        self._e = e
        self._api_override = api
        self._api = api
        self._parent_pid_override = parent_pid
        self._tip = tip

        self._lock = threading.RLock()
        self._closed = False
        self._tray_enabled = False
        self._keys_enabled = False
        self._tray_active = False
        self._registered_hotkeys: dict[int, str] = {}
        self._hotkey_combos: dict[int, tuple[int, int]] = {}

        self._hwnd = 0
        self._hinstance = 0
        self._class_name = ''
        self._taskbar_created_msg = 0
        self._wndproc_ref = None
        self._thread: threading.Thread | None = None
        self._thread_id: int | None = None
        self._ready_event: threading.Event | None = None
        self._startup_error: BaseException | None = None
        self._sync_events: list[threading.Event] = []
        self._parent_hwnd = 0

        self._atexit_ref = weakref.ref(self)
        self._atexit_cb = lambda ref=self._atexit_ref: _close_from_atexit(ref)
        atexit.register(self._atexit_cb)

        if tray_enabled or keys_enabled:
            self.update(tray_enabled, keys_enabled)

    @property
    def tray_enabled(self) -> bool:
        return self._tray_enabled

    @property
    def keys_enabled(self) -> bool:
        return self._keys_enabled

    @property
    def tray_active(self) -> bool:
        return self._tray_active

    @property
    def registered_hotkeys(self) -> dict[int, str]:
        return dict(self._registered_hotkeys)

    @property
    def hotkey_combos(self) -> dict[int, tuple[int, int]]:
        return dict(self._hotkey_combos)

    @property
    def closed(self) -> bool:
        return self._closed

    def __enter__(self) -> WinControlsController:
        return self

    def __exit__(self, _exc_type, _exc, _tb) -> None:
        self.close()

    def _get_api(self):
        if self._api is None:
            if self._api_override is not None:
                self._api = self._api_override
            elif sys.platform == 'win32':
                self._api = _Win32()
        return self._api

    def _target_parent_pid(self) -> int:
        pid = os.getppid() if self._parent_pid_override is None else self._parent_pid_override
        if not isinstance(pid, int) or pid <= 0 or pid == os.getpid():
            return 0
        return pid

    def find_parent_window(self) -> int:
        """Locate the parent process's top-level window strictly by PID."""
        pid = self._target_parent_pid()
        if not pid:
            return 0
        api = self._get_api()
        if api is None:
            return 0

        if (
            self._parent_hwnd
            and self._parent_hwnd != self._hwnd
            and api.is_window(self._parent_hwnd)
            and api.get_window_pid(self._parent_hwnd) == pid
        ):
            return self._parent_hwnd

        best_hwnd = 0
        best_rank = (-1, -1, -1)
        for hwnd in api.enum_windows():
            if not hwnd or hwnd == self._hwnd:
                continue
            if api.get_window_pid(hwnd) != pid:
                continue
            unowned = 1 if api.get_owner(hwnd) == 0 else 0
            visible = 1 if api.is_window_visible(hwnd) else 0
            has_area = 1 if api.has_window_area(hwnd) else 0
            rank = (unowned, visible, has_area)
            if rank > best_rank:
                best_rank = rank
                best_hwnd = hwnd

        if best_hwnd:
            self._parent_hwnd = best_hwnd
        return best_hwnd

    def restore_window(self) -> bool:
        """Restore and focus the parent window identified by PID."""
        api = self._get_api()
        if api is None:
            return False
        hwnd = self.find_parent_window()
        if not hwnd:
            return False
        if api.is_iconic(hwnd):
            api.show_window(hwnd, SW_RESTORE)
        elif not api.is_window_visible(hwnd):
            api.show_window(hwnd, SW_SHOW)
        api.bring_window_to_top(hwnd)
        api.set_foreground_window(hwnd)
        return True

    def update(self, tray_enabled: bool, keys_enabled: bool) -> None:
        """Opt-in or opt-out tray icon and global hotkeys cleanly."""
        tray_flag = bool(tray_enabled)
        keys_flag = bool(keys_enabled)

        with self._lock:
            if self._closed:
                return
            self._tray_enabled = tray_flag
            self._keys_enabled = keys_flag

            if not tray_flag and not keys_flag and self._thread is None:
                return

            if (tray_flag or keys_flag) and self._thread is None:
                if self._get_api() is None:
                    return
                self._start_worker_locked()

            hwnd = self._hwnd
            thread = self._thread
            thread_id = self._thread_id

        if thread is None or not hwnd:
            return

        if threading.get_ident() == thread_id:
            self._sync_state()
            return

        done = threading.Event()
        with self._lock:
            if self._closed or not self._hwnd:
                return
            self._sync_events.append(done)
            target_hwnd = self._hwnd
        if self._api.post_message(target_hwnd, WM_APP_SYNC, 0, 0):
            done.wait(timeout=3.0)
        else:
            with self._lock:
                if done in self._sync_events:
                    self._sync_events.remove(done)

        if not tray_flag and not keys_flag:
            thread.join(timeout=3.0)
            with self._lock:
                if self._thread is thread and not thread.is_alive():
                    self._thread = None
                    self._thread_id = None

    def close(self) -> None:
        """Cleanly remove tray icon, unregister hotkeys, and stop message loop."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._tray_enabled = False
            self._keys_enabled = False
            hwnd = self._hwnd
            thread = self._thread
            thread_id = self._thread_id
            api = self._api

        try:
            atexit.unregister(self._atexit_cb)
        except Exception:
            pass

        if thread is not None:
            if threading.get_ident() == thread_id:
                self._cleanup_resources()
                if hwnd and api is not None:
                    api.destroy_window(hwnd)
            else:
                if hwnd and api is not None:
                    api.post_message(hwnd, WM_CLOSE, 0, 0)
                thread.join(timeout=3.0)
                if thread.is_alive() and api is not None:
                    self._cleanup_resources()
        else:
            self._cleanup_resources()

        with self._lock:
            self._thread = None
            self._thread_id = None
            self._hwnd = 0
            self._flush_sync_events_locked()
        _pop_controller(self._e)

    def _flush_sync_events_locked(self) -> None:
        while self._sync_events:
            self._sync_events.pop().set()

    def _start_worker_locked(self) -> None:
        self._startup_error = None
        ready = threading.Event()
        self._ready_event = ready
        t = threading.Thread(target=self._worker_main, args=(ready,), name='wincontrols-win32', daemon=True)
        self._thread = t
        t.start()
        ready.wait(timeout=5.0)
        if self._startup_error is not None or not self._hwnd:
            self._thread = None
            self._thread_id = None

    def _worker_main(self, ready: threading.Event) -> None:
        api = self._get_api()
        self._thread_id = threading.get_ident()
        try:
            self._hinstance = api.get_module_handle()
            self._class_name = f'MPSoloWinControls_{os.getpid()}_{id(self)}'
            self._taskbar_created_msg = api.register_window_message('TaskbarCreated')

            @WNDPROC
            def _wndproc(hwnd: int, msg: int, wparam: int, lparam: int) -> int:
                return self._handle_message(int(hwnd), int(msg), int(wparam), int(lparam))

            self._wndproc_ref = _wndproc
            atom = api.register_class(self._class_name, _wndproc, self._hinstance)
            if not atom:
                raise OSError('RegisterClassExW failed')

            hwnd = api.create_window(self._class_name, 'MPSoloWinControls', self._hinstance)
            if not hwnd:
                raise OSError('CreateWindowExW failed')
            self._hwnd = hwnd
            # update() posts the initial sync after ready. An eager sync here
            # can acknowledge a later command before its message is read.
            ready.set()
            api.pump_messages()
        except BaseException as exc:
            self._startup_error = exc
            ready.set()
        finally:
            self._cleanup_resources()
            if self._class_name and api is not None:
                try:
                    api.unregister_class(self._class_name, self._hinstance)
                except Exception:
                    pass
            with self._lock:
                self._hwnd = 0
                self._class_name = ''
                self._wndproc_ref = None
                self._flush_sync_events_locked()

    def _handle_message(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        api = self._api
        if msg == WM_APP_SYNC:
            self._sync_state()
            return 0
        if msg == WM_TRAYICON:
            event = lparam & 0xFFFF
            if event == WM_LBUTTONDBLCLK:
                self.restore_window()
            elif event in (WM_RBUTTONUP, WM_CONTEXTMENU):
                self._show_menu()
            return 0
        if msg == WM_COMMAND:
            self._on_command(wparam & 0xFFFF)
            return 0
        if msg == WM_HOTKEY:
            action = self._registered_hotkeys.get(wparam)
            if action:
                self._send_cmd([action])
            return 0
        if self._taskbar_created_msg and msg == self._taskbar_created_msg:
            if self._tray_enabled and not self._closed:
                self._tray_active = False
                self._ensure_tray()
            return 0
        if msg == WM_CLOSE:
            self._cleanup_resources()
            if hwnd and api is not None:
                api.destroy_window(hwnd)
            return 0
        if msg == WM_ENDSESSION:
            if wparam:
                self._cleanup_resources()
            return 0
        if msg == WM_DESTROY:
            self._cleanup_resources()
            if api is not None:
                api.post_quit_message(0)
            return 0
        if api is not None:
            return api.def_window_proc(hwnd, msg, wparam, lparam)
        return 0

    def _sync_state(self) -> None:
        try:
            with self._lock:
                tray_want = self._tray_enabled and not self._closed
                keys_want = self._keys_enabled and not self._closed
                hwnd = self._hwnd
            if not hwnd:
                return

            if tray_want:
                self._ensure_tray()
            else:
                self._remove_tray()

            if keys_want:
                self._ensure_hotkeys()
            else:
                self._remove_hotkeys()

            if not tray_want and not keys_want and self._hwnd and self._api is not None:
                self._api.destroy_window(self._hwnd)
        finally:
            with self._lock:
                self._flush_sync_events_locked()

    def _ensure_tray(self) -> None:
        if self._tray_active or not self._hwnd or self._api is None:
            return
        hicon = self._api.load_default_icon()
        ok = self._api.shell_notify_icon(
            NIM_ADD,
            self._hwnd,
            TRAY_ICON_ID,
            NIF_MESSAGE | NIF_ICON | NIF_TIP,
            WM_TRAYICON,
            hicon,
            self._tip,
        )
        if ok:
            self._tray_active = True

    def _remove_tray(self) -> None:
        if not self._tray_active:
            return
        self._tray_active = False
        if self._hwnd and self._api is not None:
            try:
                self._api.shell_notify_icon(NIM_DELETE, self._hwnd, TRAY_ICON_ID)
            except Exception:
                pass

    def _ensure_hotkeys(self) -> None:
        if not self._hwnd or self._api is None:
            return
        for hotkey_id, action, primary, fallback in HOTKEY_SPECS:
            if hotkey_id in self._registered_hotkeys:
                continue
            for mods, vk in (primary, fallback):
                if not is_safe_hotkey(mods, vk):
                    continue
                if self._api.register_hotkey(self._hwnd, hotkey_id, mods, vk):
                    self._registered_hotkeys[hotkey_id] = action
                    self._hotkey_combos[hotkey_id] = (mods, vk)
                    break

    def _remove_hotkeys(self) -> None:
        if not self._registered_hotkeys:
            return
        ids = list(self._registered_hotkeys)
        self._registered_hotkeys.clear()
        self._hotkey_combos.clear()
        if self._hwnd and self._api is not None:
            for hotkey_id in ids:
                try:
                    self._api.unregister_hotkey(self._hwnd, hotkey_id)
                except Exception:
                    pass

    def _cleanup_resources(self) -> None:
        self._remove_tray()
        self._remove_hotkeys()

    def _show_menu(self) -> None:
        api = self._api
        if api is None or not self._hwnd:
            return
        hmenu = api.create_popup_menu()
        if not hmenu:
            return
        try:
            paused = bool(getattr(self._e, 'paused', False))
            api.append_menu(hmenu, MF_STRING, CMD_RESTORE, '显示窗口')
            api.append_menu(hmenu, MF_SEPARATOR, 0, None)
            if paused:
                api.append_menu(hmenu, MF_STRING, CMD_RESUME, '继续播放')
            else:
                api.append_menu(hmenu, MF_STRING, CMD_PAUSE, '暂停播放')
            api.append_menu(hmenu, MF_STRING, CMD_PREV, '上一首')
            api.append_menu(hmenu, MF_STRING, CMD_NEXT, '下一首')

            x, y = api.get_cursor_pos()
            api.set_foreground_window(self._hwnd)
            cmd = api.track_popup_menu(hmenu, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, self._hwnd)
            api.post_message(self._hwnd, WM_NULL, 0, 0)
            if cmd:
                self._on_command(cmd)
        finally:
            api.destroy_menu(hmenu)

    def _on_command(self, cmd_id: int) -> None:
        if cmd_id == CMD_RESTORE:
            self.restore_window()
        elif cmd_id in (CMD_PAUSE, CMD_RESUME, CMD_TOGGLE):
            self._send_cmd(['pause'])
        elif cmd_id == CMD_PREV:
            self._send_cmd(['prev'])
        elif cmd_id == CMD_NEXT:
            self._send_cmd(['next'])

    def _send_cmd(self, args: list) -> None:
        events = getattr(self._e, 'events', None)
        if events is not None:
            events.put(('cmd', list(args)))


def _close_from_atexit(ref: weakref.ref[WinControlsController]) -> None:
    ctrl = ref()
    if ctrl is not None:
        ctrl.close()


def start(
    e,
    tray_enabled: bool | None = None,
    keys_enabled: bool | None = None,
    *,
    api=None,
    parent_pid: int | None = None,
) -> WinControlsController:
    """Create and return the main-loop wincontrols controller (opt-in by default)."""
    prefs = getattr(e, 'prefs', None)
    if tray_enabled is None:
        tray_enabled = bool(prefs.get('tray', False)) if isinstance(prefs, dict) else False
    if keys_enabled is None:
        keys_enabled = bool(prefs.get('global_keys', False)) if isinstance(prefs, dict) else False

    ctrl = WinControlsController(
        e,
        tray_enabled=bool(tray_enabled),
        keys_enabled=bool(keys_enabled),
        api=api,
        parent_pid=parent_pid,
    )
    _set_controller(e, ctrl)
    return ctrl


def screen(studio, key):
    """Extension screen contract for toggling tray icon and global hotkeys."""
    from studio import row, op

    cfg = studio.db.get('wincontrols', {})
    tray_on = bool(cfg.get('tray', False))
    keys_on = bool(cfg.get('keys', False))
    rows = [
        row(
            '系统托盘图标',
            '开启' if tray_on else '关闭',
            op('关闭托盘' if tray_on else '开启托盘', 'wincontrols_tray', not tray_on),
            op('恢复窗口', 'wincontrols_restore'),
        ),
        row(
            '全局快捷键',
            'Ctrl+Alt+Space / , / .' if keys_on else '关闭',
            op('关闭热键' if keys_on else '开启热键', 'wincontrols_keys', not keys_on),
        ),
        row(
            '播放控制',
            '通过主循环队列派发命令',
            op('暂停继续', 'wincontrols_cmd', 'pause'),
            op('上一首', 'wincontrols_cmd', 'prev'),
            op('下一首', 'wincontrols_cmd', 'next'),
        ),
        row('托盘行为', '双击恢复窗口，关闭时自动清理图标'),
    ]
    return ('托盘与热键', '可选启用，不修改系统设置', rows)


def handle(studio, cmd, value):
    """Extension command handler for wincontrols_* actions."""
    cfg = studio.db.setdefault('wincontrols', {})
    ctrl = _get_controller(studio.e)

    if cmd == 'wincontrols_tray':
        cfg['tray'] = bool(value)
        if ctrl is not None:
            ctrl.update(bool(cfg.get('tray', False)), bool(cfg.get('keys', False)))
        studio.save()
        studio.e.note('已开启托盘图标' if cfg['tray'] else '已关闭托盘图标')
    elif cmd == 'wincontrols_keys':
        cfg['keys'] = bool(value)
        if ctrl is not None:
            ctrl.update(bool(cfg.get('tray', False)), bool(cfg.get('keys', False)))
        studio.save()
        studio.e.note('已开启全局热键' if cfg['keys'] else '已关闭全局热键')
    elif cmd == 'wincontrols_restore':
        if ctrl is not None:
            ctrl.restore_window()
        studio.save()
    elif cmd == 'wincontrols_cmd' and value in ('pause', 'prev', 'next'):
        studio.e.events.put(('cmd', [value]))
        studio.save()
