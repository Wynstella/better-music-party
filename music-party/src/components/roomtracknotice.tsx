import { Box, Image, Portal, Text } from '@chakra-ui/react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { memo, useEffect, useRef, type CSSProperties } from 'react';
import type { Music } from '../api/api';

type NoticeSong = Pick<Music, 'name' | 'artists' | 'coverUrl'>;
export type OrderNotice = NoticeSong & { id: string; by: string; expiresAt: number };
const cardHeight = 66;
const cardGap = 8;
const exitSeconds = .3;

function TrackCard({ song, kind, label, id, slot, reduced }: {
  song: NoticeSong;
  kind: 'ordered' | 'upcoming';
  label: string;
  id: string;
  slot: number;
  reduced: boolean;
}) {
  const artists = song.artists.join(' / ');
  const previousSlot = useRef(slot);
  const movingDown = slot < previousSlot.current;
  useEffect(() => { previousSlot.current = slot; }, [slot]);
  const offset = -slot * (cardHeight + cardGap);
  return <motion.div className="room-track-notice" data-track-notice={kind} data-track-notice-id={id}
    aria-hidden="true"
    initial={reduced ? false : { opacity: 0, y: offset + 16 }}
    animate={{ opacity: 1, y: offset, transition: {
      duration: reduced ? 0 : movingDown ? .32 : .38, delay: !reduced && movingDown ? exitSeconds : 0, ease: [.22, 1, .36, 1],
    } }}
    exit={{ opacity: 0, y: offset + (reduced ? 0 : 20), transition: { duration: reduced ? 0 : exitSeconds, ease: [.4, 0, .7, .65] } }}>
    <Image className="room-track-notice-art" src={song.coverUrl || undefined} alt=""
      fallback={<Box className="room-track-notice-art room-track-notice-placeholder">♪</Box>} />
    <div className="room-track-notice-meta">
      <Text className="room-track-notice-label" noOfLines={1}>{label}</Text>
      <Text className="room-track-notice-title" noOfLines={1}>{song.name}</Text>
      {artists && <Text className="room-track-notice-artist" noOfLines={1}>{artists}</Text>}
    </div>
  </motion.div>;
}

export const RoomTrackNotice = memo(function RoomTrackNotice({ ordered, upcoming, overlayOpen }: {
  ordered: OrderNotice[];
  upcoming?: NoticeSong & { id: string };
  overlayOpen: boolean;
}) {
  const reducedMotion = Boolean(useReducedMotion());
  const latestOrder = ordered[ordered.length - 1];

  return <Portal appendToParentPortal={false}>
    <div className="room-track-notice-rail" data-overlay-open={overlayOpen}
      style={{ '--room-track-notice-height': `${cardHeight}px` } as CSSProperties}>
      <span className="room-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {latestOrder ? `${latestOrder.by} 点了《${latestOrder.name}》` : upcoming && `接下来播放：${upcoming.name}`}
      </span>
      <AnimatePresence initial={false}>
        {ordered.map((song, slot) => <TrackCard key={song.id} id={song.id} song={song} kind="ordered"
          label={`${song.by} 点了`} slot={slot} reduced={reducedMotion} />)}
        {upcoming && <TrackCard key={`upcoming:${upcoming.id}`} id={upcoming.id} song={upcoming}
          kind="upcoming" label="接下来播放" slot={ordered.length} reduced={reducedMotion} />}
      </AnimatePresence>
    </div>
  </Portal>;
});
