import { AttachmentIcon } from '@chakra-ui/icons';
import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useRef, useState, type ReactNode } from 'react';
import { enqueueLocalTrack, MAX_LOCAL_TRACK_MB } from '../api/api';

const baseName = (name: string) => name.replace(/\.[^.]+$/, '').normalize('NFC').toLowerCase();

export function LocalTrackDrop({ connected, children }: { connected: boolean; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const sending = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const disabled = !connected || Boolean(progress);

  const add = async (files: File[]) => {
    if (!connected || sending.current || files.length === 0) return;
    sending.current = true;
    setError('');
    const audio = files.filter(file => !/\.lrc$/i.test(file.name));
    const audioNames = new Set(audio.map(file => baseName(file.name)));
    const lyrics = new Map<string, File | null>();
    const unused = files.filter(file => /\.lrc$/i.test(file.name)).filter(file => {
      const name = baseName(file.name);
      if (!audioNames.has(name)) return true;
      lyrics.set(name, lyrics.has(name) ? null : file);
      return false;
    });
    const errors: string[] = [];
    try {
      for (let index = 0; index < audio.length; index++) {
        const file = audio[index];
        setProgress(audio.length === 1 ? `正在添加 ${file.name}…` : `正在添加 ${index + 1}/${audio.length} · ${file.name}`);
        const lyric = lyrics.get(baseName(file.name));
        try {
          if (lyric === null) throw new Error('有多个同名歌词文件，请只保留一个。');
          await enqueueLocalTrack(file, lyric);
        } catch (reason) {
          errors.push(`${file.name} · ${reason instanceof Error ? reason.message : '上传失败，请重试。'}`);
        }
      }
      const failure = errors.length > 1 ? `${errors.length} 首未加入待播 · ${errors[0]}` : errors[0];
      const unpaired = unused.length ? `${unused[0].name}${unused.length > 1 ? `等 ${unused.length} 个歌词文件` : ''}未找到同名音频。` : '';
      setError([failure, unpaired].filter(Boolean).join(' '));
    } finally {
      sending.current = false;
      setProgress('');
    }
  };

  return <Box data-local-track-drop data-dragging={dragging || undefined}
    onDragEnter={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current++;
      if (!disabled) setDragging(true);
    }}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    }}
    onDragLeave={() => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      void add(Array.from(event.dataTransfer.files));
    }}>
    <Flex className="room-local-track-drop" data-busy={!!progress||undefined} align="center" wrap="wrap" justify="space-between" gap={2} mb={3}>
      <Box minW={0} flex="1 1 190px">
        <Text role="status" fontSize="sm" fontWeight="600" noOfLines={2}>
          {progress || (dragging ? '松开文件，加入待播' : '拖入本地歌曲')}
        </Text>
        <Text fontSize="xs" className="room-local-track-hint">
          {connected ? `可同时添加同名 .lrc · 单首 ${MAX_LOCAL_TRACK_MB} MB 以内` : '连接房间后即可添加本地歌曲'}
        </Text>
      </Box>
      <Button type="button" size="sm" variant="ghost" leftIcon={<AttachmentIcon />}
        onClick={() => input.current?.click()} isDisabled={disabled} title="拖入歌曲和同名 LRC，也可点击选择文件">本地上传</Button>
      <input ref={input} hidden type="file" name="local-tracks" aria-label="选择本地音频"
        accept=".mp3,.flac,.wav,.m4a,.ogg,.opus,.lrc" multiple disabled={disabled}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          void add(files);
        }} />
    </Flex>
    {error && <Text role="alert" fontSize="sm" mb={3} overflowWrap="anywhere">{error}</Text>}
    {children}
  </Box>;
}
