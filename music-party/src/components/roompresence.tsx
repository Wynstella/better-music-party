import { Box, Button } from '@chakra-ui/react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Music, RoomMember } from '../api/musichub';
import { Members } from './roompanels';

export interface RoomPresenceProps {
  users: RoomMember[];
  current?: Music;
  connected?: boolean;
}

const AUTO_HIDE_MS = 4000;
const HOVER_CLOSE_DELAY_MS = 220;

function isFinePointerEvent(pointerType: string) {
  if (pointerType === 'mouse') return true;
  if (pointerType === 'touch') return false;
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches === true;
}

export function RoomPresence({ users, current, connected = true }: RoomPresenceProps) {
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const [manualOpen, setManualOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoTick, setAutoTick] = useState(0);
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const isOpen = manualOpen || hoverOpen || autoOpen;
  const inspecting = pointerInside || focusInside;

  const rosterKey = useMemo(
    () => Array.from(new Set(users.map(user => user.id))).sort().join('\0'),
    [users]
  );

  const initializedRef = useRef(false);
  const prevRosterKeyRef = useRef(rosterKey);
  const prevConnectedRef = useRef(connected);

  useEffect(() => {
    if (prevConnectedRef.current !== connected) {
      prevConnectedRef.current = connected;
      setAnnouncement(connected ? `房间已连接，当前 ${users.length} 人在线` : '房间连接中断，正在重连');
    }
  }, [connected, users.length]);

  useEffect(() => {
    if (!connected) {
      initializedRef.current = false;
      return;
    }
    if (!initializedRef.current) {
      if (!users.length) return;
      initializedRef.current = true;
      prevRosterKeyRef.current = rosterKey;
      return;
    }
    if (rosterKey === prevRosterKeyRef.current) return;

    prevRosterKeyRef.current = rosterKey;
    setAnnouncement(`在线成员已更新，当前 ${users.length} 人在线`);
    setAutoOpen(true);
    setAutoTick(tick => tick + 1);
  }, [connected, rosterKey, users.length]);

  useEffect(() => {
    if (!hoverOpen || pointerInside || focusInside) return;
    const timer = window.setTimeout(() => {
      setHoverOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [hoverOpen, pointerInside, focusInside]);

  useEffect(() => {
    if (!autoOpen || manualOpen || inspecting) return;
    const timer = window.setTimeout(() => {
      setAutoOpen(false);
    }, AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [autoOpen, manualOpen, inspecting, autoTick]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setManualOpen(false);
        setHoverOpen(false);
        setAutoOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const focusInPanel = Boolean(panelRef.current?.contains(document.activeElement));
      setManualOpen(false);
      setHoverOpen(false);
      setAutoOpen(false);
      if (focusInPanel) {
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleToggle = () => {
    if (isOpen) {
      setManualOpen(false);
      setHoverOpen(false);
      setAutoOpen(false);
      return;
    }
    setHoverOpen(false);
    setAutoOpen(false);
    setManualOpen(true);
  };

  const triggerLabel = connected
    ? `当前 ${users.length} 人在线，${isOpen ? '收起' : '查看'}成员列表`
    : `房间连接中断，当前记录 ${users.length} 位成员，${isOpen ? '收起' : '查看'}成员列表`;

  return (
    <Box
      ref={rootRef}
      className="room-presence-wrap"
      onPointerEnter={event => {
        if (!isFinePointerEvent(event.pointerType)) return;
        setPointerInside(true);
        setHoverOpen(true);
      }}
      onPointerLeave={event => {
        if (!isFinePointerEvent(event.pointerType)) return;
        setPointerInside(false);
      }}
      onFocusCapture={() => setFocusInside(true)}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusInside(false);
        }
      }}
    >
      <Button
        ref={triggerRef}
        type="button"
        size="sm"
        variant="ghost"
        className="room-presence-edge room-glass-button"
        data-connected={connected ? 'true' : 'false'}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label={triggerLabel}
        onClick={handleToggle}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
        <Box as="span" className="room-presence-edge-count" aria-hidden="true">{users.length}</Box>
      </Button>

      <Box
        ref={panelRef}
        id={panelId}
        className="room-presence-panel"
        role="region"
        aria-label="在线成员列表"
        aria-hidden={!isOpen}
        data-open={isOpen ? 'true' : 'false'}
        onPointerDown={event => {
          if (event.pointerType === 'touch') {
            setManualOpen(true);
          }
        }}
      >
        <Members users={users} current={current} />
      </Box>

      <Box as="span" className="room-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </Box>
    </Box>
  );
}
