import { Icon } from '@chakra-ui/react';

export function PlaybackGlyph({ playing, small, rounded }: { playing: boolean; small?: boolean; rounded?: boolean }) {
  if (rounded) return (
    <span className="rounded-playback" data-playing={playing} aria-hidden>
      <svg viewBox="0 0 24 24" fill="currentColor">
        <path d="M6.5 7.2 C6.5 6 7.8 5.25 8.84 5.85 L17.16 10.65 C18.2 11.25 18.2 12.75 17.16 13.35 L8.84 18.15 C7.8 18.75 6.5 18 6.5 16.8 Z" />
      </svg>
      <svg viewBox="0 0 24 24" fill="currentColor">
        <rect x="6.5" y="5" width="4" height="14" rx="1.5" />
        <rect x="13.5" y="5" width="4" height="14" rx="1.5" />
      </svg>
    </span>
  );
  return <span className={`playback-glyph${small ? ' small' : ''}`} data-playing={playing} aria-hidden="true">
    <i /><i />
  </span>;
}

export const ThumbUp = ({ filled = false }: { filled?: boolean }) => <Icon viewBox="0 0 24 24" boxSize="18px" aria-hidden="true">
  <path d="M7 10v11H3V10h4Zm0 0 5-8c2 0 3 2 2.5 4L14 9h5.2a2 2 0 0 1 2 2.4l-1.5 7.8a2 2 0 0 1-2 1.8H7" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
</Icon>;
export const Heart = ({ filled = false }: { filled?: boolean }) => <Icon viewBox="0 0 24 24" boxSize="18px" aria-hidden="true">
  <path d="m12 21-8.5-8.3a5.6 5.6 0 0 1 8-7.9L12 5.3l.5-.5a5.6 5.6 0 0 1 8 7.9L12 21Z" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
</Icon>;
