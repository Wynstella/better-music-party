import { useSafeLayoutEffect } from '@chakra-ui/react';
import { FocusEventHandler, PointerEventHandler, useEffect, useRef, useState } from 'react';

const MESSAGE_ROW = '[data-chat-id]';
const FOLLOW_DISTANCE = 28;

function nearBottom(log: HTMLElement) {
  return log.scrollHeight - log.scrollTop - log.clientHeight <= FOLLOW_DISTANCE;
}

function messageAtReadingLine(log: HTMLElement) {
  const viewport = log.getBoundingClientRect();
  const readingLine = viewport.top + log.clientHeight * .52;
  let nearest: HTMLElement | undefined;
  let distance = Infinity;
  for (const row of Array.from(log.querySelectorAll<HTMLElement>(MESSAGE_ROW))) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= viewport.top || box.top >= viewport.bottom) continue;
    const gap = Math.max(box.top - readingLine, readingLine - box.bottom, 0);
    if (gap < distance) {
      nearest = row;
      distance = gap;
    }
    if (gap === 0) break;
  }
  return nearest?.dataset.chatId;
}

function keyboardMessage(log: HTMLElement | null) {
  const active = document.activeElement;
  if (!active || !log?.contains(active) || !active.matches(':focus-visible')) return;
  return active.closest<HTMLElement>(MESSAGE_ROW)?.dataset.chatId;
}

export function useChatViewport(ids: readonly string[]) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const previousIds = useRef<Set<string>>();
  const latestId = useRef<string>();
  const followsEnd = useRef(true);
  const frame = useRef<number>();
  const pointer = useRef<{ x: number; y: number }>();
  const pointerRow = useRef<string>();
  const [focusedId, setFocusedId] = useState<string>();
  const [arrivingId, setArrivingId] = useState<string>();
  const [unread, setUnread] = useState(0);
  function followLatest() {
    const log = scrollRef.current;
    if (!log) return;
    followsEnd.current = true;
    log.scrollTop = log.scrollHeight;
    setFocusedId(latestId.current);
    setUnread(0);
  }

  useSafeLayoutEffect(() => {
    const previous = previousIds.current;
    const current = new Set(ids);
    const additions = previous ? Array.from(current).filter(id => !previous.has(id)) : [];
    previousIds.current = current;
    latestId.current = ids[ids.length - 1];
    const log = scrollRef.current;
    const keyboardId = keyboardMessage(log);
    if (followsEnd.current && !keyboardId && (!previous || additions.length)) {
      followLatest();
      const arrival = additions[additions.length - 1];
      if (arrival && (previous?.size || additions.length === 1)) setArrivingId(arrival);
    } else if (additions.length) {
      setUnread(count => count + additions.length);
    }
    if (log && focusedId && !current.has(focusedId)) {
      setFocusedId(keyboardId ?? (followsEnd.current ? latestId.current : messageAtReadingLine(log)));
    }
  }, [ids]);

  function updateScrollFocus() {
    const log = scrollRef.current;
    if (!log) return;
    followsEnd.current = nearBottom(log);
    if (followsEnd.current) setUnread(0);
    setFocusedId(followsEnd.current ? latestId.current : messageAtReadingLine(log));
  }

  function cancelScrollFrame() {
    if (frame.current === undefined) return;
    cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }

  function onScroll() {
    const log = scrollRef.current;
    if (!log) return;
    // Capture the scroll intent before a room event can arrive in the same frame.
    followsEnd.current = nearBottom(log);
    if (followsEnd.current) setUnread(0);
    if (frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      updateScrollFocus();
    });
  }

  const onPointerMove: PointerEventHandler<HTMLDivElement> = event => {
    if (event.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = event;
    if (pointer.current?.x === x && pointer.current?.y === y) return;
    pointer.current = { x, y };
    const row = (event.target as HTMLElement).closest<HTMLElement>(MESSAGE_ROW);
    const rowId = row?.dataset.chatId;
    if (rowId && pointerRow.current !== rowId) {
      pointerRow.current = rowId;
      cancelScrollFrame();
      setFocusedId(rowId);
    }
  };

  function onPointerLeave() {
    pointer.current = undefined;
    pointerRow.current = undefined;
    const keyboardId = keyboardMessage(scrollRef.current);
    if (keyboardId) setFocusedId(keyboardId);
    else updateScrollFocus();
  }

  const onFocusCapture: FocusEventHandler<HTMLDivElement> = event => {
    const row = event.target.closest<HTMLElement>(MESSAGE_ROW);
    if (row && row.matches(':focus-visible')) {
      cancelScrollFrame();
      setFocusedId(row.dataset.chatId);
    }
  };

  const onBlurCapture: FocusEventHandler<HTMLDivElement> = event => {
    if (!event.currentTarget.contains(event.relatedTarget)) updateScrollFocus();
  };

  useEffect(() => cancelScrollFrame, []);
  return { scrollRef, focusedId, arrivingId, unread, onScroll, onPointerMove, onPointerLeave, onFocusCapture, onBlurCapture, followLatest };
}
