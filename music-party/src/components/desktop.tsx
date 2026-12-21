import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  HStack,
  Kbd,
  Stack,
  Text,
} from "@chakra-ui/react";

export interface DesktopToolsProps {
  taskbarActive?: boolean;
  name: string;
  artist: string;
  cover?: string;
  lyric: string;
  playing: boolean;
  owner: boolean;
  onAction: (action: string) => void;
}

type ShortcutAction =
  | "pause"
  | "next"
  | "heart"
  | "discover"
  | "fullscreen"
  | "mini";

type ShortcutMap = Record<ShortcutAction, string>;

interface ActionMeta {
  id: ShortcutAction;
  label: string;
  description: string;
  defaultKey: string;
}

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPictureInPictureAPI {
  requestWindow: (options?: DocumentPictureInPictureOptions) => Promise<Window>;
  window?: Window | null;
}

const STORAGE_KEY = "mp_shortcuts_v1";
const SHORTCUTS_EVENT = "mp-shortcuts-changed";
const MINI_EVENT = "mp-mini";
const MINI_STYLE_ID = "mp-mini-style";
const MINI_ROOT_ID = "mp-mini-root";

const ACTION_META: ActionMeta[] = [
  {
    id: "pause",
    label: "播放 / 暂停",
    description: "切换当前歌曲播放状态",
    defaultKey: "Space",
  },
  {
    id: "next",
    label: "下一首",
    description: "切歌（需拥有房主切歌权限）",
    defaultKey: "Shift+ArrowRight",
  },
  {
    id: "heart",
    label: "喜欢 / 收藏",
    description: "收藏或取消收藏当前歌曲",
    defaultKey: "Shift+L",
  },
  {
    id: "discover",
    label: "发现音乐",
    description: "打开或切换发现页面",
    defaultKey: "Shift+D",
  },
  {
    id: "fullscreen",
    label: "全屏模式",
    description: "切换全屏歌词或沉浸视图",
    defaultKey: "Shift+F",
  },
  {
    id: "mini",
    label: "迷你播放器",
    description: "显示或收起任务栏播放器，浮窗模式下打开浮窗",
    defaultKey: "Shift+M",
  },
];

const DEFAULT_SHORTCUTS: ShortcutMap = {
  pause: "Space",
  next: "Shift+ArrowRight",
  heart: "Shift+L",
  discover: "Shift+D",
  fullscreen: "Shift+F",
  mini: "Shift+M",
};

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];

const CODE_KEY_MAP: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  NumpadAdd: "NumpadAdd",
  NumpadSubtract: "NumpadSubtract",
  NumpadMultiply: "NumpadMultiply",
  NumpadDivide: "NumpadDivide",
  NumpadDecimal: "NumpadDecimal",
};

const DISPLAY_KEY_MAP: Record<string, string> = {
  Space: "空格",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  Backspace: "Backspace",
  Delete: "Delete",
  Enter: "Enter",
  Tab: "Tab",
  Plus: "+",
  NumpadAdd: "Num+",
  NumpadSubtract: "Num-",
  NumpadMultiply: "Num*",
  NumpadDivide: "Num/",
  NumpadDecimal: "Num.",
};

let recordingActiveCount = 0;

function setRecordingActive(active: boolean): void {
  if (active) {
    recordingActiveCount += 1;
  } else {
    recordingActiveCount = Math.max(0, recordingActiveCount - 1);
  }
  if (typeof document !== "undefined" && document.documentElement) {
    if (recordingActiveCount > 0) {
      document.documentElement.dataset.mpShortcutRecording = "1";
    } else {
      delete document.documentElement.dataset.mpShortcutRecording;
    }
  }
}

function isRecordingActive(): boolean {
  if (recordingActiveCount > 0) return true;
  if (typeof document !== "undefined" && document.documentElement) {
    return document.documentElement.dataset.mpShortcutRecording === "1";
  }
  return false;
}

function cloneDefaultShortcuts(): ShortcutMap {
  return {
    pause: DEFAULT_SHORTCUTS.pause,
    next: DEFAULT_SHORTCUTS.next,
    heart: DEFAULT_SHORTCUTS.heart,
    discover: DEFAULT_SHORTCUTS.discover,
    fullscreen: DEFAULT_SHORTCUTS.fullscreen,
    mini: DEFAULT_SHORTCUTS.mini,
  };
}

function isModifierKeyName(key: string): boolean {
  return (
    key === "Control" ||
    key === "Shift" ||
    key === "Alt" ||
    key === "Meta" ||
    key === "OS" ||
    key === "AltGraph"
  );
}

function extractKeyToken(e: KeyboardEvent): string | null {
  if (isModifierKeyName(e.key)) {
    return null;
  }

  const code = e.code;
  if (code) {
    if (code.indexOf("Key") === 0 && code.length === 4) {
      return code.charAt(3).toUpperCase();
    }
    if (code.indexOf("Digit") === 0 && code.length === 6) {
      return code.charAt(5);
    }
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
      return code;
    }
    if (/^Numpad[0-9]$/.test(code)) {
      return code;
    }
    if (Object.prototype.hasOwnProperty.call(CODE_KEY_MAP, code)) {
      return CODE_KEY_MAP[code];
    }
  }

  if (!e.key) {
    return null;
  }
  if (e.key === " ") {
    return "Space";
  }
  if (e.key === "+") {
    return "Plus";
  }
  if (e.key.length === 1) {
    return e.key.toUpperCase();
  }
  return e.key;
}

function eventToShortcut(e: KeyboardEvent): string | null {
  const token = extractKeyToken(e);
  if (!token) {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(token);
  return parts.join("+");
}

function canonicalizeToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "space" || lower === "spacebar" || raw === " ") return "Space";
  if (lower === "esc" || lower === "escape") return "Escape";
  if (lower === "up" || lower === "arrowup") return "ArrowUp";
  if (lower === "down" || lower === "arrowdown") return "ArrowDown";
  if (lower === "left" || lower === "arrowleft") return "ArrowLeft";
  if (lower === "right" || lower === "arrowright") return "ArrowRight";
  if (lower === "return" || lower === "enter") return "Enter";
  if (lower === "del" || lower === "delete") return "Delete";
  if (lower === "plus") return "Plus";
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(trimmed)) return trimmed.toUpperCase();
  if (/^numpad[0-9]$/i.test(trimmed)) {
    return "Numpad" + trimmed.charAt(trimmed.length - 1);
  }
  if (trimmed.length === 1) return trimmed.toUpperCase();
  return trimmed;
}

function canonicalizeShortcut(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "+") return "Plus";

  const segments = trimmed.split("+");
  const modSet: Record<string, boolean> = {};
  let mainKey = "";

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const norm = seg.trim().toLowerCase();
    if (!norm) continue;
    if (norm === "ctrl" || norm === "control") {
      modSet.Ctrl = true;
    } else if (norm === "alt" || norm === "option") {
      modSet.Alt = true;
    } else if (norm === "shift") {
      modSet.Shift = true;
    } else if (norm === "meta" || norm === "cmd" || norm === "command" || norm === "win") {
      modSet.Meta = true;
    } else {
      mainKey = canonicalizeToken(seg);
    }
  }

  if (!mainKey) {
    return "";
  }

  const ordered: string[] = [];
  for (let i = 0; i < MODIFIER_ORDER.length; i += 1) {
    const mod = MODIFIER_ORDER[i];
    if (modSet[mod]) {
      ordered.push(mod);
    }
  }
  ordered.push(mainKey);
  return ordered.join("+");
}

function formatShortcut(shortcut: string): string {
  const canonical = canonicalizeShortcut(shortcut);
  if (!canonical) return "未设置";
  const parts = canonical.split("+");
  const formatted: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (Object.prototype.hasOwnProperty.call(DISPLAY_KEY_MAP, part)) {
      formatted.push(DISPLAY_KEY_MAP[part]);
    } else {
      formatted.push(part);
    }
  }
  return formatted.join(" + ");
}

function loadShortcuts(): ShortcutMap {
  const result = cloneDefaultShortcuts();
  if (typeof window === "undefined") {
    return result;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return result;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return result;
    }
    const record = parsed as Record<string, unknown>;
    for (let i = 0; i < ACTION_META.length; i += 1) {
      const action = ACTION_META[i].id;
      if (
        Object.prototype.hasOwnProperty.call(record, action) &&
        typeof record[action] === "string"
      ) {
        const value = record[action] as string;
        result[action] = value.trim() === "" ? "" : canonicalizeShortcut(value);
      }
    }
  } catch {
    return result;
  }
  return result;
}

function saveShortcuts(map: ShortcutMap): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(SHORTCUTS_EVENT));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function getActionLabel(action: ShortcutAction): string {
  for (let i = 0; i < ACTION_META.length; i += 1) {
    if (ACTION_META[i].id === action) {
      return ACTION_META[i].label;
    }
  }
  return action;
}

function getConflictsByAction(
  map: ShortcutMap
): Partial<Record<ShortcutAction, ShortcutAction[]>> {
  const byKey: Record<string, ShortcutAction[]> = {};
  for (let i = 0; i < ACTION_META.length; i += 1) {
    const action = ACTION_META[i].id;
    const key = canonicalizeShortcut(map[action]);
    if (!key) continue;
    if (!byKey[key]) {
      byKey[key] = [];
    }
    byKey[key].push(action);
  }

  const conflicts: Partial<Record<ShortcutAction, ShortcutAction[]>> = {};
  const keys = Object.keys(byKey);
  for (let i = 0; i < keys.length; i += 1) {
    const list = byKey[keys[i]];
    if (list.length > 1) {
      for (let j = 0; j < list.length; j += 1) {
        const current = list[j];
        conflicts[current] = list.filter((item) => item !== current);
      }
    }
  }
  return conflicts;
}

function findConflictingAction(
  map: ShortcutMap,
  targetAction: ShortcutAction,
  shortcut: string
): ShortcutAction | null {
  const canonical = canonicalizeShortcut(shortcut);
  if (!canonical) return null;
  for (let i = 0; i < ACTION_META.length; i += 1) {
    const action = ACTION_META[i].id;
    if (action === targetAction) continue;
    if (canonicalizeShortcut(map[action]) === canonical) {
      return action;
    }
  }
  return null;
}

function isTextInputElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  const htmlEl = el as HTMLElement;
  if (htmlEl.isContentEditable) {
    return true;
  }
  const editable = el.getAttribute("contenteditable");
  if (editable === "" || editable === "true" || editable === "plaintext-only") {
    return true;
  }
  if (
    el.closest(
      '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"]'
    )
  ) {
    return true;
  }
  return false;
}

function hasOpenDialog(target: Element | null): boolean {
  const selector =
    '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
  if (target && target.closest(selector)) {
    return true;
  }
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  const dialogs = document.querySelectorAll(selector);
  for (let i = 0; i < dialogs.length; i += 1) {
    const dialog = dialogs[i] as HTMLElement;
    if (dialog.getAttribute("aria-hidden") === "true") continue;
    if (dialog.hidden) continue;
    const style = window.getComputedStyle(dialog);
    if (style.display === "none" || style.visibility === "hidden") continue;
    return true;
  }
  return false;
}

function shouldIgnoreKeyEvent(e: KeyboardEvent): boolean {
  if (isRecordingActive()) return true;
  if (e.repeat) return true;
  if (e.defaultPrevented) return true;
  if (e.isComposing || e.keyCode === 229) return true;

  const eventTarget = e.target instanceof Element ? e.target : null;
  const activeElement =
    typeof document !== "undefined" && document.activeElement instanceof Element
      ? document.activeElement
      : null;

  if (isTextInputElement(eventTarget) || isTextInputElement(activeElement)) {
    return true;
  }
  if (hasOpenDialog(eventTarget) || hasOpenDialog(activeElement)) {
    return true;
  }
  return false;
}

function prepareMiniWindow(win: Window): HTMLDivElement {
  const doc = win.document;
  doc.title = "MusicParty 迷你播放器";

  const existingStyle = doc.getElementById(MINI_STYLE_ID);
  if (!existingStyle && doc.head) {
    const style = doc.createElement("style");
    style.id = MINI_STYLE_ID;
    style.textContent = [
      "*, *::before, *::after { box-sizing: border-box; }",
      "html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }",
      'body { background: radial-gradient(circle at top left, #25263a 0%, #14151c 58%, #0f1015 100%); color: #f4f4f8; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; -webkit-font-smoothing: antialiased; user-select: none; }',
      "#mp-mini-root { width: 100%; height: 100%; }",
      ".mp-mini-btn { appearance: none; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.08); color: #f4f4f8; border-radius: 9999px; width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; transition: transform 0.12s ease, background 0.16s ease, border-color 0.16s ease, color 0.16s ease; }",
      ".mp-mini-btn:hover { background: rgba(255,255,255,0.18); border-color: rgba(255,255,255,0.28); transform: translateY(-1px); }",
      ".mp-mini-btn:active { transform: scale(0.94); }",
      ".mp-mini-btn:focus-visible { outline: 2px solid #90cdf4; outline-offset: 2px; }",
      ".mp-mini-btn-primary { background: #f4f4f8; color: #14151c; border-color: transparent; }",
      ".mp-mini-btn-primary:hover { background: #ffffff; border-color: transparent; }",
      ".mp-mini-btn-heart:hover { color: #ff758f; border-color: rgba(255,117,143,0.45); background: rgba(255,117,143,0.14); }",
    ].join("\n");
    doc.head.appendChild(style);
  }

  let root = doc.getElementById(MINI_ROOT_ID) as HTMLDivElement | null;
  if (!root) {
    while (doc.body.firstChild) {
      doc.body.removeChild(doc.body.firstChild);
    }
    root = doc.createElement("div");
    root.id = MINI_ROOT_ID;
    doc.body.appendChild(root);
  }
  return root;
}

const miniContainerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
  width: "100%",
  height: "100%",
  padding: "14px",
};

const miniCoverWrapStyle: CSSProperties = {
  width: "92px",
  height: "92px",
  minWidth: "92px",
  borderRadius: "12px",
  overflow: "hidden",
  background: "linear-gradient(135deg, #2d314d 0%, #1d1e2b 100%)",
  border: "1px solid rgba(255,255,255,0.1)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
};

const miniCoverImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "cover",
  display: "block",
};

const miniContentStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: "100%",
  display: "flex",
  flexDirection: "column",
  justifyContent: "space-between",
  padding: "2px 0",
};

const miniTitleStyle: CSSProperties = {
  fontSize: "14px",
  fontWeight: 600,
  lineHeight: 1.3,
  color: "#ffffff",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const miniArtistStyle: CSSProperties = {
  fontSize: "12px",
  lineHeight: 1.3,
  color: "rgba(244,244,248,0.68)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  marginTop: "2px",
};

const miniLyricStyle: CSSProperties = {
  fontSize: "12px",
  lineHeight: 1.35,
  color: "#b7c9ff",
  overflow: "hidden",
  textOverflow: "ellipsis",
  display: "-webkit-box",
  WebkitLineClamp: 2,
  WebkitBoxOrient: "vertical",
  margin: "4px 0",
};

const miniActionsStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
};

interface MiniPlayerViewProps {
  name: string;
  artist: string;
  cover?: string;
  lyric: string;
  playing: boolean;
  owner: boolean;
  onAction: (action: string) => void;
}

function MiniPlayerView(props: MiniPlayerViewProps) {
  const { name, artist, cover, lyric, playing, owner, onAction } = props;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [cover]);

  const showCover = Boolean(cover && !imgFailed);
  const displayName = name || "未在播放";
  const displayArtist = artist || "等待点歌";
  const displayLyric = lyric || "暂无歌词";

  return (
    <div style={miniContainerStyle}>
      <div style={miniCoverWrapStyle}>
        {showCover ? (
          <img
            src={cover}
            alt={displayName}
            style={miniCoverImgStyle}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <svg
            width="32"
            height="32"
            viewBox="0 0 24 24"
            fill="none"
            stroke="rgba(244,244,248,0.55)"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        )}
      </div>

      <div style={miniContentStyle}>
        <div style={{ minWidth: 0 }}>
          <div style={miniTitleStyle} title={displayName}>
            {displayName}
          </div>
          <div style={miniArtistStyle} title={displayArtist}>
            {displayArtist}
          </div>
        </div>

        <div style={miniLyricStyle} title={displayLyric}>
          {displayLyric}
        </div>

        <div style={miniActionsStyle}>
          <button
            type="button"
            className="mp-mini-btn mp-mini-btn-primary"
            aria-label={playing ? "暂停" : "播放"}
            title={playing ? "暂停" : "播放"}
            onClick={() => onAction("pause")}
          >
            {playing ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 4.5v15a1 1 0 0 0 1.53.85l11.5-7.5a1 1 0 0 0 0-1.7L8.53 3.65A1 1 0 0 0 7 4.5Z" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="mp-mini-btn mp-mini-btn-heart"
            aria-label="喜欢"
            title="喜欢"
            onClick={() => onAction("heart")}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z" />
            </svg>
          </button>

          {owner ? (
            <button
              type="button"
              className="mp-mini-btn"
              aria-label="下一首"
              title="下一首"
              onClick={() => onAction("next")}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M5 5.5v13a1 1 0 0 0 1.55.83L15.5 13v5.5a1 1 0 0 0 2 0v-13a1 1 0 0 0-2 0V11L6.55 4.67A1 1 0 0 0 5 5.5Z" />
              </svg>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function DesktopTools(props: DesktopToolsProps) {
  const { name, artist, cover, lyric, playing, owner, onAction } = props;

  const [miniContainer, setMiniContainer] = useState<HTMLDivElement | null>(null);
  const miniWindowRef = useRef<Window | null>(null);
  const miniCleanupRef = useRef<(() => void) | null>(null);
  const openingRef = useRef(false);
  const mountedRef = useRef(true);
  const onActionRef = useRef(onAction);
  const shortcutsRef = useRef<ShortcutMap>(cloneDefaultShortcuts());

  onActionRef.current = onAction;

  const closeMiniWindow = useCallback(() => {
    const cleanup = miniCleanupRef.current;
    miniCleanupRef.current = null;
    if (cleanup) {
      cleanup();
    }
    const win = miniWindowRef.current;
    miniWindowRef.current = null;
    if (win) {
      try {
        if (!win.closed) {
          win.close();
        }
      } catch {
        // Ignore cross-window close errors.
      }
    }
    if (mountedRef.current) {
      setMiniContainer(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    shortcutsRef.current = loadShortcuts();

    const syncShortcuts = () => {
      shortcutsRef.current = loadShortcuts();
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        syncShortcuts();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreKeyEvent(e)) {
        return;
      }
      const combo = eventToShortcut(e);
      if (!combo) {
        return;
      }
      const map = shortcutsRef.current;
      for (let i = 0; i < ACTION_META.length; i += 1) {
        const action = ACTION_META[i].id;
        if (canonicalizeShortcut(map[action]) === combo) {
          e.preventDefault();
          onActionRef.current(action);
          return;
        }
      }
    };

    const openMiniWindow = async () => {
      const existing = miniWindowRef.current;
      if (existing && !existing.closed) {
        try {
          existing.focus();
        } catch {
          // Ignore focus errors.
        }
        return;
      }
      if (openingRef.current) {
        return;
      }
      openingRef.current = true;

      let win: Window | null = null;
      const pipApi = (
        window as Window & {
          documentPictureInPicture?: DocumentPictureInPictureAPI;
        }
      ).documentPictureInPicture;

      if (pipApi && typeof pipApi.requestWindow === "function") {
        try {
          win = await pipApi.requestWindow({ width: 380, height: 148 });
        } catch {
          win = null;
        }
      }

      if (!mountedRef.current) {
        openingRef.current = false;
        if (win) {
          try {
            if (!win.closed) win.close();
          } catch {
            // Ignore close errors.
          }
        }
        return;
      }

      if (!win) {
        try {
          win = window.open(
            "",
            "music-party-mini",
            "popup=yes,width=392,height=168,menubar=no,toolbar=no,location=no,status=no,resizable=yes"
          );
        } catch {
          win = null;
        }
      }

      openingRef.current = false;
      if (!win) {
        return;
      }

      let container: HTMLDivElement;
      try {
        container = prepareMiniWindow(win);
      } catch {
        try {
          if (!win.closed) win.close();
        } catch {
          // Ignore close errors.
        }
        return;
      }

      const handleMiniClose = () => {
        if (miniWindowRef.current === win) {
          const cleanup = miniCleanupRef.current;
          miniCleanupRef.current = null;
          miniWindowRef.current = null;
          if (cleanup) cleanup();
          if (mountedRef.current) {
            setMiniContainer(null);
          }
        }
      };

      const detachListeners = () => {
        try {
          win?.removeEventListener("pagehide", handleMiniClose);
          win?.removeEventListener("beforeunload", handleMiniClose);
        } catch {
          // Ignore detached window errors.
        }
      };

      win.addEventListener("pagehide", handleMiniClose);
      win.addEventListener("beforeunload", handleMiniClose);

      miniWindowRef.current = win;
      miniCleanupRef.current = detachListeners;
      setMiniContainer(container);
    };

    const handleMiniEvent = () => {
      void openMiniWindow();
    };

    const handleParentUnload = () => {
      closeMiniWindow();
    };

    window.addEventListener(SHORTCUTS_EVENT, syncShortcuts);
    window.addEventListener("storage", handleStorage);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener(MINI_EVENT, handleMiniEvent);
    window.addEventListener("pagehide", handleParentUnload);
    window.addEventListener("beforeunload", handleParentUnload);

    return () => {
      mountedRef.current = false;
      window.removeEventListener(SHORTCUTS_EVENT, syncShortcuts);
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(MINI_EVENT, handleMiniEvent);
      window.removeEventListener("pagehide", handleParentUnload);
      window.removeEventListener("beforeunload", handleParentUnload);
      closeMiniWindow();
    };
  }, [closeMiniWindow]);

  useEffect(() => {
    if (props.taskbarActive) closeMiniWindow();
  }, [props.taskbarActive, closeMiniWindow]);

  useEffect(() => {
    const win = miniWindowRef.current;
    if (!win || win.closed) return;
    try {
      win.document.title = name
        ? `${name}${artist ? ` - ${artist}` : ""} | MusicParty`
        : "MusicParty 迷你播放器";
    } catch {
      // Ignore document title update errors.
    }
  }, [name, artist, miniContainer]);

  if (!miniContainer) {
    return null;
  }

  return createPortal(
    <MiniPlayerView
      name={name}
      artist={artist}
      cover={cover}
      lyric={lyric}
      playing={playing}
      owner={owner}
      onAction={(action) => onActionRef.current(action)}
    />,
    miniContainer
  );
}

export function ShortcutSettings() {
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() =>
    cloneDefaultShortcuts()
  );
  const [recordingAction, setRecordingAction] = useState<ShortcutAction | null>(
    null
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setShortcuts(loadShortcuts());

    const sync = () => {
      setShortcuts(loadShortcuts());
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === null) {
        sync();
      }
    };

    window.addEventListener(SHORTCUTS_EVENT, sync);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(SHORTCUTS_EVENT, sync);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  useEffect(() => {
    if (!recordingAction) {
      return;
    }

    setRecordingActive(true);

    const handleRecordKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.repeat) {
        return;
      }

      if (e.key === "Escape") {
        setRecordingAction(null);
        setErrorMessage(null);
        return;
      }

      if (isModifierKeyName(e.key)) {
        return;
      }

      const combo = eventToShortcut(e);
      if (!combo) {
        return;
      }

      setShortcuts((prev) => {
        const conflict = findConflictingAction(prev, recordingAction, combo);
        if (conflict) {
          setErrorMessage(
            `快捷键「${formatShortcut(combo)}」已被「${getActionLabel(
              conflict
            )}」占用，请先清除冲突项或更换按键。`
          );
          return prev;
        }
        const next: ShortcutMap = {
          pause: prev.pause,
          next: prev.next,
          heart: prev.heart,
          discover: prev.discover,
          fullscreen: prev.fullscreen,
          mini: prev.mini,
        };
        next[recordingAction] = combo;
        saveShortcuts(next);
        setErrorMessage(null);
        return next;
      });
      setRecordingAction(null);
    };

    window.addEventListener("keydown", handleRecordKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleRecordKeyDown, true);
      setRecordingActive(false);
    };
  }, [recordingAction]);

  const conflictsByAction = getConflictsByAction(shortcuts);
  const hasStoredConflicts = Object.keys(conflictsByAction).length > 0;

  const handleToggleRecord = (action: ShortcutAction) => {
    setErrorMessage(null);
    setRecordingAction((current) => (current === action ? null : action));
  };

  const handleClear = (action: ShortcutAction) => {
    setErrorMessage(null);
    if (recordingAction === action) {
      setRecordingAction(null);
    }
    setShortcuts((prev) => {
      const next: ShortcutMap = {
        pause: prev.pause,
        next: prev.next,
        heart: prev.heart,
        discover: prev.discover,
        fullscreen: prev.fullscreen,
        mini: prev.mini,
      };
      next[action] = "";
      saveShortcuts(next);
      return next;
    });
  };

  const handleReset = () => {
    const defaults = cloneDefaultShortcuts();
    setRecordingAction(null);
    setErrorMessage(null);
    setShortcuts(defaults);
    saveShortcuts(defaults);
  };

  return (
    <Box
      borderWidth="1px"
      borderRadius="lg"
      borderColor="whiteAlpha.200"
      p={4}
    >
      <Flex
        justify="space-between"
        align={{ base: "flex-start", sm: "center" }}
        direction={{ base: "column", sm: "row" }}
        gap={3}
        mb={3}
      >
        <Box>
          <Text fontSize="md" fontWeight="semibold">
            键盘快捷键
          </Text>
          <Text fontSize="xs" color="gray.400" mt={0.5}>
            在输入框、弹窗打开或按键长按重复时自动忽略；录制时按 Esc 取消。
          </Text>
        </Box>
        <Button size="sm" variant="outline" onClick={handleReset} type="button">
          恢复默认
        </Button>
      </Flex>

      {recordingAction ? (
        <Alert status="info" borderRadius="md" py={2} mb={3} fontSize="sm">
          <AlertIcon />
          <AlertDescription>
            正在为「{getActionLabel(recordingAction)}」录制快捷键，请按下目标按键或组合键（Esc 取消）。
          </AlertDescription>
        </Alert>
      ) : null}

      {errorMessage ? (
        <Alert status="error" borderRadius="md" py={2} mb={3} fontSize="sm">
          <AlertIcon />
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      {hasStoredConflicts ? (
        <Alert status="warning" borderRadius="md" py={2} mb={3} fontSize="sm">
          <AlertIcon />
          <AlertDescription>
            检测到重复的快捷键绑定，请修改标有「冲突」的项目或点击「恢复默认」。
          </AlertDescription>
        </Alert>
      ) : null}

      <Divider borderColor="whiteAlpha.200" mb={2} />

      <Stack spacing={2}>
        {ACTION_META.map((meta) => {
          const binding = shortcuts[meta.id];
          const isRecording = recordingAction === meta.id;
          const conflictedWith = conflictsByAction[meta.id];
          const hasConflict = Boolean(conflictedWith && conflictedWith.length > 0);

          return (
            <Flex
              key={meta.id}
              align={{ base: "flex-start", sm: "center" }}
              justify="space-between"
              direction={{ base: "column", sm: "row" }}
              gap={2}
              p={2.5}
              borderRadius="md"
              borderWidth="1px"
              borderColor={
                isRecording
                  ? "blue.400"
                  : hasConflict
                  ? "red.400"
                  : "whiteAlpha.100"
              }
            >
              <Box minW={0}>
                <HStack spacing={2}>
                  <Text fontSize="sm" fontWeight="medium">
                    {meta.label}
                  </Text>
                  {hasConflict ? (
                    <Badge colorScheme="red" fontSize="xs" borderRadius="sm">
                      冲突
                    </Badge>
                  ) : null}
                </HStack>
                <Text fontSize="xs" color="gray.400">
                  {meta.description}
                </Text>
              </Box>

              <HStack spacing={2} flexShrink={0} wrap="wrap">
                {binding ? (
                  <Kbd px={2} py={1} fontSize="xs">
                    {formatShortcut(binding)}
                  </Kbd>
                ) : (
                  <Text fontSize="xs" color="gray.500" px={1}>
                    未设置
                  </Text>
                )}

                <Button
                  type="button"
                  size="xs"
                  colorScheme={isRecording ? "blue" : "gray"}
                  variant={isRecording ? "solid" : "outline"}
                  onClick={() => handleToggleRecord(meta.id)}
                >
                  {isRecording ? "按下按键…" : "录制"}
                </Button>

                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  isDisabled={!binding}
                  onClick={() => handleClear(meta.id)}
                >
                  清除
                </Button>
              </HStack>
            </Flex>
          );
        })}
      </Stack>
    </Box>
  );
}
