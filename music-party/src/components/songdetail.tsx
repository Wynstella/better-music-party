import {FavoriteSongButton} from './songfavorites';
import {useDownloadAccess} from './downloadaccess';
import {DownloadIcon} from '@chakra-ui/icons';
import {useToast,Skeleton} from '@chakra-ui/react';
import {OrderButton} from './songrows';
import {ModalContent,WindowOverlay as ModalOverlay} from './windowmotion';
import {RequestText} from './today';
import { Share } from './studio';
import { openCatalog } from './studio';
import type { ArtistReference } from '../api/api';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react';
import {
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  FormControl,
  FormHelperText,
  FormLabel,
  Heading,
  HStack,
  Image,
  Modal,
  ModalBody,
  ModalCloseButton,

  ModalHeader,

  SimpleGrid,
  Spinner,
  Switch,
  Text,
  Textarea,
  useColorModeValue,
  VStack,
} from '@chakra-ui/react';

export interface Song {
  id: string;
  name: string;
  artists: string[];
  coverUrl?: string;
  album?: string;
  albumId?: string;
  artistRefs?: ArtistReference[];
}

export interface SongDetailData {
  song: Song;
  similar: Song[];
  albumDescription: string;
  credits: string[];
  versions: string[];
  count: number;
  first?: string;
  note: string;
  blocked: boolean;
}

function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'AbortError';
  }
  return error instanceof Error && error.name === 'AbortError';
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizeSong(value: unknown): Song | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.id.trim()) return null;
  if (typeof record.name !== 'string') return null;

  const song: Song = {
    id: record.id,
    name: record.name.trim() || record.id,
    artists: normalizeStringList(record.artists),
  };

  if (typeof record.coverUrl === 'string' && record.coverUrl.trim()) {
    song.coverUrl = record.coverUrl.trim();
  }
  if (typeof record.album === 'string' && record.album.trim()) {
    song.album = record.album.trim();
  }
  if (typeof record.albumId === 'string' && /^\d{1,20}$/.test(record.albumId)) song.albumId = record.albumId;
  if (Array.isArray(record.artistRefs)) {
    song.artistRefs = record.artistRefs.filter((item): item is ArtistReference => {
      if (!item || typeof item !== 'object') return false;
      const value = item as Record<string, unknown>;
      return typeof value.id === 'string' && /^\d{1,20}$/.test(value.id) && typeof value.name === 'string';
    }).map(item => ({ id: item.id, name: item.name.trim() })).filter(item => item.name);
  }
  return song;
}

function normalizeSongDetail(value: unknown): SongDetailData | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const song = normalizeSong(record.song);
  if (!song) return null;

  const similar = Array.isArray(record.similar)
    ? record.similar
        .map((item) => normalizeSong(item))
        .filter((item): item is Song => item !== null)
    : [];

  const count =
    typeof record.count === 'number' && Number.isFinite(record.count) && record.count >= 0
      ? Math.floor(record.count)
      : 0;

  const detail: SongDetailData = {
    song,
    similar,
    albumDescription: typeof record.albumDescription==="string"?record.albumDescription.trim():"",
    credits: normalizeStringList(record.credits),
    versions: normalizeStringList(record.versions),
    count,
    note: typeof record.note === 'string' ? record.note : '',
    blocked: Boolean(record.blocked),
  };

  if (typeof record.first === 'string' && record.first.trim()) {
    detail.first = record.first.trim();
  }

  return detail;
}

function formatFirstDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(parsed);
  } catch {
    return value;
  }
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const text = (await response.text()).trim();
    if (!text) return fallback;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        if (typeof record.error === 'string' && record.error.trim()) {
          return record.error.trim();
        }
        if (typeof record.message === 'string' && record.message.trim()) {
          return record.message.trim();
        }
      }
    } catch {
      return text.length > 160 ? fallback : text;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function MusicNoteIcon({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M7 5.14v13.72a1 1 0 0 0 1.52.85l10.69-6.86a1 1 0 0 0 0-1.7L8.52 4.29A1 1 0 0 0 7 5.14Z" />
    </svg>
  );
}

interface CoverArtProps {
  src?: string;
  alt: string;
  size: { base: string; sm?: string };
  borderRadius: string;
  bg: string;
  color: string;
  borderColor: string;
  iconSize: number;
  boxShadow?: string;
}

function CoverArt({
  src,
  alt,
  size,
  borderRadius,
  bg,
  color,
  borderColor,
  iconSize,
  boxShadow,
}: CoverArtProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src && failedSrc !== src);

  return (
    <Box
      position="relative"
      w={size}
      h={size}
      flexShrink={0}
      borderRadius={borderRadius}
      overflow="hidden"
      bg={bg}
      color={color}
      borderWidth="1px"
      borderColor={borderColor}
      boxShadow={boxShadow}
    >
      {showImage ? (
        <Image
          src={src}
          alt={alt}
          w="100%"
          h="100%"
          objectFit="cover"
          onError={() => setFailedSrc(src ?? null)}
          fallback={
            <Flex
              w="100%"
              h="100%"
              align="center"
              justify="center"
              role="img"
              aria-label={alt}
            >
              <MusicNoteIcon size={iconSize} />
            </Flex>
          }
        />
      ) : (
        <Flex
          w="100%"
          h="100%"
          align="center"
          justify="center"
          role="img"
          aria-label={alt}
        >
          <MusicNoteIcon size={iconSize} />
        </Flex>
      )}
    </Box>
  );
}

export function SongDetail({
  id,preview,cover,
  close,
  play,
  owner,
}: {
  id: string;
  preview?:Song;cover?:import('./catalogmotion').CatalogOrigin;
  close: () => void;
  play: (id: string) => void;
  owner: boolean;
}) {
  const access=useDownloadAccess(), toast=useToast();
  const [saving,setSaving]=useState(false);
  async function saveTrack(){
    setSaving(true);
    try{const result=await access.download([id]);toast({title:result.count?'已加入下载任务':'已下载或正在处理中',duration:2000})}
    catch{toast({title:'未能提交下载任务',status:'warning'})}
    finally{setSaving(false)}
  }
  const [visible,setVisible]=useState(true);
  const [data, setData] = useState<SongDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [draftNote, setDraftNote] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteSaved, setNoteSaved] = useState(false);

  const [togglingBlock, setTogglingBlock] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [blockStatus, setBlockStatus] = useState<string | null>(null);

  const currentIdRef = useRef(id);
  currentIdRef.current = id;

  const noteFieldId = useId();
  const noteStatusId = useId();
  const blockFieldId = useId();
  const blockHelperId = useId();
  const creditsHeadingId = useId();
  const versionsHeadingId = useId();
  const historyHeadingId = useId();
  const similarHeadingId = useId();

  const overlayBg = useColorModeValue('rgba(15, 18, 24, 0.36)', 'rgba(5, 7, 11, 0.62)');
  const glassBg = useColorModeValue('rgba(252, 251, 248, 0.84)', 'rgba(20, 22, 27, 0.82)');
  const surfaceBg = useColorModeValue('rgba(255, 255, 255, 0.25)', 'rgba(255, 255, 255, 0.04)');
  const surfaceHoverBg = useColorModeValue('rgba(255, 255, 255, 0.90)', 'rgba(255, 255, 255, 0.08)');
  const borderColor = useColorModeValue('rgba(24, 24, 27, 0.10)', 'rgba(255, 255, 255, 0.12)');
  const subtleDivider = useColorModeValue('rgba(24, 24, 27, 0.08)', 'rgba(255, 255, 255, 0.10)');
  const textPrimary = useColorModeValue('gray.900', 'gray.50');
  const textSecondary = useColorModeValue('gray.600', 'gray.300');
  const textMuted = useColorModeValue('gray.500', 'gray.400');
  const artBg = useColorModeValue('blackAlpha.50', 'whiteAlpha.100');
  const inputBg = useColorModeValue('rgba(255, 255, 255, 0.82)', 'rgba(12, 14, 18, 0.64)');
  const accentBg = useColorModeValue('gray.900', 'gray.100');
  const accentColor = useColorModeValue('white', 'gray.900');
  const accentHoverBg = useColorModeValue('gray.700', 'white');
  const successColor = useColorModeValue('teal.700', 'teal.300');
  const modalShadow = useColorModeValue(
    '0 24px 64px -20px rgba(15, 23, 42, 0.28)',
    '0 28px 72px -18px rgba(0, 0, 0, 0.68)',
  );
  const coverShadow = useColorModeValue(
    '0 14px 32px -12px rgba(15, 23, 42, 0.28)',
    '0 16px 36px -12px rgba(0, 0, 0, 0.65)',
  );
  const scrollbarThumb = useColorModeValue('rgba(24, 24, 27, 0.18)', 'rgba(255, 255, 255, 0.20)');

  const loadDetail = useCallback(async (songId: string, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    setData(null);
    setDraftNote('');
    setSavingNote(false);
    setNoteError(null);
    setNoteSaved(false);
    setTogglingBlock(false);
    setBlockError(null);
    setBlockStatus(null);

    try {
      const response = await fetch(`/api/studio/song/${encodeURIComponent(songId)}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Party': '1',
        },
        signal,
      });

      if (!response.ok) {
        const message = await readErrorMessage(
          response,
          `无法读取歌曲详情（HTTP ${response.status}）`,
        );
        throw new Error(message);
      }

      const raw: unknown = await response.json();
      const parsed = normalizeSongDetail(raw);
      if (!parsed) {
        throw new Error('歌曲详情返回格式异常');
      }

      if (signal?.aborted || currentIdRef.current !== songId) return;
      setData(parsed);
      setDraftNote(parsed.note);
    } catch (err: unknown) {
      if (isAbortError(err) || signal?.aborted || currentIdRef.current !== songId) {
        return;
      }
      setError(err instanceof Error && err.message ? err.message : '无法读取歌曲详情');
    } finally {
      if (!signal?.aborted && currentIdRef.current === songId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDetail(id, controller.signal);
    return () => {
      controller.abort();
    };
  }, [id, loadDetail]);

  const isNoteDirty = data !== null && draftNote !== data.note;

  const submitNote = useCallback(async () => {
    if (!data || savingNote || draftNote === data.note) return;

    const targetId = id;
    const nextNote = draftNote;
    setSavingNote(true);
    setNoteError(null);
    setNoteSaved(false);

    try {
      const response = await fetch(`/api/studio/note/${encodeURIComponent(targetId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Party': '1',
        },
        body: JSON.stringify({ note: nextNote }),
      });

      if (!response.ok) {
        const message = await readErrorMessage(
          response,
          `保存笔记失败（HTTP ${response.status}）`,
        );
        throw new Error(message);
      }

      if (currentIdRef.current !== targetId) return;
      setData((prev) => (prev ? { ...prev, note: nextNote } : prev));
      setNoteSaved(true);
    } catch (err: unknown) {
      if (currentIdRef.current !== targetId) return;
      setNoteError(err instanceof Error && err.message ? err.message : '保存笔记失败，请重试');
    } finally {
      if (currentIdRef.current === targetId) {
        setSavingNote(false);
      }
    }
  }, [data, draftNote, id, savingNote]);

  const handleNoteSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitNote();
  };

  const handleNoteChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setDraftNote(event.target.value);
    if (noteSaved) setNoteSaved(false);
    if (noteError) setNoteError(null);
  };

  const handleNoteKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void submitNote();
    }
  };

  const handleToggleBlock = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      if (!data || togglingBlock) return;

      const targetId = id;
      const nextBlocked = event.target.checked;
      setTogglingBlock(true);
      setBlockError(null);
      setBlockStatus(null);

      try {
        const response = await fetch(
          `/api/studio/block/${encodeURIComponent(targetId)}?enabled=${
            nextBlocked ? 'true' : 'false'
          }`,
          {
            method: 'POST',
            headers: {
              'X-Party': '1',
            },
          },
        );

        if (!response.ok) {
          const message = await readErrorMessage(
            response,
            `更新推荐反馈失败（HTTP ${response.status}）`,
          );
          throw new Error(message);
        }

        if (currentIdRef.current !== targetId) return;
        setData((prev) => (prev ? { ...prev, blocked: nextBlocked } : prev));
        setBlockStatus(nextBlocked ? '已标记为减少推荐' : '已恢复正常推荐');
      } catch (err: unknown) {
        if (currentIdRef.current !== targetId) return;
        setBlockError(
          err instanceof Error && err.message ? err.message : '更新推荐反馈失败，请重试',
        );
      } finally {
        if (currentIdRef.current === targetId) {
          setTogglingBlock(false);
        }
      }
    },
    [data, id, togglingBlock],
  );

  const artistEntries = data?.song.artistRefs?.length ? data.song.artistRefs : (data?.song.artists ?? []).map(name => ({ id: '', name }));

  return (
    <Modal
      isOpen={visible}
      onClose={()=>setVisible(false)} onCloseComplete={close}
      isCentered
      scrollBehavior="inside"
      size="2xl"

    >
      <ModalOverlay
        bg={overlayBg}
        backdropFilter="blur(8px)"
        sx={{ WebkitBackdropFilter: 'blur(8px)' }}
      />
      <ModalContent coverOrigin={cover}
        className="catalog-modal song-detail record-window"
        mx={{ base: 3, sm: 4 }}
        my={4}
        h="min(84dvh,920px)"
        maxH={{ base: '88vh', md: '84vh' }}
        bg={glassBg}
        color={textPrimary}
        borderWidth="1px"
        borderColor={borderColor}
        borderRadius="2xl"
        boxShadow={modalShadow}
        backdropFilter="blur(24px) saturate(160%)"
        overflow="hidden"
        sx={{
          WebkitBackdropFilter: 'blur(24px) saturate(160%)',
        }}
      >
        <ModalHeader
          px={{ base: 5, sm: 7 }}
          pt={5}
          pb={3}
          borderBottomWidth="1px"
          borderColor={subtleDivider}
        >
          <HStack spacing={2.5} pr={8} flex="1" justify="space-between">
            <Text
              fontSize="xs"
              fontWeight="semibold"
              letterSpacing="0.16em"
              color={textMuted}
            >
              曲目档案
            </Text>
            {data&&<Share kind="song" id={id} name={data.song.name}/>}
            {data?.blocked && (
              <Badge
                colorScheme="orange"
                variant="subtle"
                borderRadius="full"
                px={2.5}
                py={0.5}
                fontSize="xs"
                fontWeight="medium"
              >
                已减少推荐
              </Badge>
            )}
          </HStack>
        </ModalHeader>
        <ModalCloseButton
          top={3.5}
          right={4}
          borderRadius="full"
          color={textSecondary}
          aria-label="关闭歌曲详情"
        />

        <ModalBody
          px={{ base: 5, sm: 7 }}
          py={{ base: 5, sm: 6 }}
          overflowY="auto"
          sx={{
            '&::-webkit-scrollbar': { width: '6px' },
            '&::-webkit-scrollbar-track': { background: 'transparent' },
            '&::-webkit-scrollbar-thumb': {
              background: scrollbarThumb,
              borderRadius: '999px',
            },
          }}
        >
          {loading ? (
            <div className="song-spread song-preview" role="status" aria-label="正在载入曲目信息">
              <div className="song-sleeve">
                <div className="sleeve">{preview?.coverUrl?<img alt="" src={preview.coverUrl}/>:<Skeleton aspectRatio={1}/>}</div>
                <h2>{preview?.name || '正在载入曲目信息…'}</h2>
                <p>{preview?.artists.join(' / ')}</p><small>{preview?.album}</small>
              </div>
              <VStack align="stretch" className="liner" spacing={3}>{[0,1,2,3,4].map(n=><Skeleton key={n} h="56px" borderRadius="12px"/>)}</VStack>
            </div>
          ) : error ? (
            <VStack
              align="stretch"
              justify="center"
              minH="220px"
              spacing={4}
              role="alert"
            >
              <Alert
                status="error"
                variant="subtle"
                borderRadius="xl"
                borderWidth="1px"
                borderColor={borderColor}
              >
                <AlertIcon />
                <AlertDescription fontSize="sm">{error}</AlertDescription>
              </Alert>
              <HStack justify="flex-end" spacing={3}>
                <Button variant="ghost" size="sm" onClick={close}>
                  关闭
                </Button>
                <Button
                  size="sm"
                  bg={accentBg}
                  color={accentColor}
                  _hover={{ bg: accentHoverBg }}
                  onClick={() => void loadDetail(id)}
                >
                  重试
                </Button>
              </HStack>
            </VStack>
          ) : data ? (
            <VStack className="song-spread" align="stretch" spacing={6}>
              {data.song.coverUrl && <Box className="sleeve-tone" aria-hidden="true" style={{backgroundImage: 'url(' + JSON.stringify(data.song.coverUrl) + ')'}} />}
              <Flex className="song-sleeve"
                direction={{ base: 'column', sm: 'row' }}
                align={{ base: 'flex-start', sm: 'center' }}
                gap={{ base: 4, sm: 6 }}
              >
                <div className="sleeve"><CoverArt
                  src={data.song.coverUrl}
                  alt={data.song.name}
                  size={{ base: '124px', sm: '164px' }}
                  borderRadius="xl"
                  bg={artBg}
                  color={textMuted}
                  borderColor={borderColor}
                  iconSize={40}
                  boxShadow={coverShadow}
                /></div>

                <VStack align="stretch" spacing={2.5} flex={1} minW={0}>
                  <Heading
                    as="h2"
                    fontSize={{ base: '2xl', sm: '3xl' }}
                    lineHeight="1.2"
                    fontWeight="semibold"
                    letterSpacing="-0.02em"
                    color={textPrimary}
                    wordBreak="break-word"
                  >
                    {data.song.name}
                  </Heading>

                  {artistEntries.length > 0 && (
                    <Text fontSize="md" color={textSecondary} lineHeight="1.5">
                      {artistEntries.map((artist, index) => <span key={`${artist.id}-${index}`}>
                        {index > 0 && <span aria-hidden="true"> / </span>}
                        {/^\d{1,20}$/.test(artist.id) ? <button type="button" className="music-text-link" onClick={() => openCatalog({ kind: 'artist', id: artist.id, name: artist.name })}>{artist.name}</button> : artist.name}
                      </span>)}
                    </Text>
                  )}

                  {data.song.album && (
                    <Text fontSize="sm" color={textMuted} lineHeight="1.5">
                      专辑：{data.song.albumId && /^\d{1,20}$/.test(data.song.albumId) ? <button type="button" className="music-text-link" onClick={() => openCatalog({ kind: 'album', id: data.song.albumId!, name: data.song.album! })}>{data.song.album}</button> : data.song.album}
                    </Text>
                  )}

                  <HStack pt={2} spacing={3} flexWrap="wrap">
                    <Button
                      size="sm"
                      px={5}
                      borderRadius="full"
                      bg={accentBg}
                      color={accentColor}
                      _hover={{ bg: accentHoverBg }}
                      leftIcon={<PlayIcon />}
                      onClick={() => play(data.song.id)}
                      aria-label={`点歌 ${data.song.name}`}
                    >
                      <RequestText id={data.song.id}/>
                    </Button>
                    <FavoriteSongButton id={id} name={data.song.name}/>
                    {access.owner && <Button size="sm" aria-label={'下载 '+data.song.name} variant="ghost" leftIcon={<DownloadIcon/>} isLoading={saving} isDisabled={access.has(data.song)} onClick={()=>void saveTrack()}>{access.has(data.song)?'已下载':'下载'}</Button>}
                  </HStack>
                </VStack>
                {data.albumDescription && <div className="sleeve-notes"><strong>专辑简介</strong>
                  <Text mt={2} fontSize="sm" lineHeight={1.7} whiteSpace="pre-line">{data.albumDescription}</Text></div>}
              </Flex>

              <VStack className="liner" align="stretch" spacing={5}>
              <Box as="section" aria-labelledby={similarHeadingId}>
                <Heading
                  id={similarHeadingId}
                  as="h3"
                  fontSize="xs"
                  fontWeight="semibold"
                  letterSpacing="0.14em"
                  color={textMuted}
                  mb={3}
                >
                  相似歌曲
                </Heading>

                {data.similar.length > 0 ? (
                  <VStack as="ul" listStyleType="none" align="stretch" spacing={2}>
                    {data.similar.map((item) => {
                      const itemArtists = item.artists.join(' / ');
                      const meta = [itemArtists, item.album].filter(Boolean).join(' · ');
                      return (
                        <Flex
                          as="li"
                          className="song-row similar-row" key={item.id}
                          align="center"
                          gap={3}
                          p={2.5}
                          borderRadius="xl"
                          bg={surfaceBg}
                          borderWidth="1px"
                          borderColor={borderColor}
                          transition="background-color 0.16s ease"
                          _hover={{ bg: surfaceHoverBg }}
                        >
                          <CoverArt
                            src={item.coverUrl}
                            alt={item.name}
                            size={{ base: '44px', sm: '48px' }}
                            borderRadius="md"
                            bg={artBg}
                            color={textMuted}
                            borderColor={borderColor}
                            iconSize={18}
                          />
                          <Box flex={1} minW={0}>
                            <Text
                              fontSize="sm"
                              fontWeight="medium"
                              color={textPrimary}
                              noOfLines={1}
                            >
                              {item.name}
                            </Text>
                            {meta && (
                              <Text fontSize="xs" color={textMuted} noOfLines={1}>
                                {meta}
                              </Text>
                            )}
                          </Box>
                          <OrderButton song={item} enqueue={async id=>play(id)} />
                        </Flex>
                      );
                    })}
                  </VStack>
                ) : (
                  <Text fontSize="sm" color={textMuted}>
                    暂无相似歌曲
                  </Text>
                )}
              </Box>
              {data.credits.length>0 && <section className="liner-credits" aria-labelledby={creditsHeadingId}>
                <h3 id={creditsHeadingId}>制作与发行</h3>
                {data.credits.map((credit,index)=><p key={index}>{credit}</p>)}
              </section>}
              <section className="liner-history" aria-labelledby={historyHeadingId}>
                <h3 id={historyHeadingId}>播放记录</h3>
                <span>已播 {data.count} 次</span>{data.first && <span>首次记录　{formatFirstDate(data.first)}</span>}
              </section>
              {owner && data.versions.length>0 && <details className="liner-fold">
                <summary id={versionsHeadingId}>本地版本 · {data.versions.length}</summary>
                {data.versions.map((v,i)=><p key={i}>{v}</p>)}
              </details>}
              <Box as="section" aria-label="个人笔记与推荐反馈">
                <VStack align="stretch" spacing={4}>
                  <details className="liner-fold"><summary>个人笔记{data.note?" · 已记录":""}</summary>
                  <Box
                    as="form"
                    onSubmit={handleNoteSubmit}
                    p={4}
                    borderRadius="xl"
                    bg={surfaceBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <FormControl>
                      <Flex align="baseline" justify="space-between" mb={2} gap={2}>
                        <FormLabel
                          htmlFor={noteFieldId}
                          m={0}
                          fontSize="xs"
                          fontWeight="semibold"
                          letterSpacing="0.14em"
                          color={textMuted}
                        >
                          个人笔记
                        </FormLabel>
                        <Text
                          id={noteStatusId}
                          fontSize="xs"
                          color={noteSaved ? successColor : textMuted}
                          role="status"
                          aria-live="polite"
                        >
                          {noteSaved ? '已保存' : isNoteDirty ? '有未保存修改' : ''}
                        </Text>
                      </Flex>
                      <Textarea
                        id={noteFieldId}
                        value={draftNote}
                        onChange={handleNoteChange}
                        onKeyDown={handleNoteKeyDown}
                        placeholder="记下听感、场景或备忘…"
                        rows={3}
                        resize="vertical"
                        bg={inputBg}
                        borderColor={borderColor}
                        borderRadius="lg"
                        fontSize="sm"
                        lineHeight="1.6"
                        isDisabled={savingNote}
                        aria-describedby={noteStatusId}
                      />
                    </FormControl>

                    {noteError && (
                      <Alert
                        status="error"
                        variant="subtle"
                        borderRadius="lg"
                        mt={3}
                        py={2}
                        role="alert"
                      >
                        <AlertIcon boxSize={4} />
                        <AlertDescription fontSize="xs">{noteError}</AlertDescription>
                      </Alert>
                    )}

                    <Flex mt={3} justify="flex-end" align="center" gap={2}>
                      {isNoteDirty && (
                        <Button
                          size="xs"
                          variant="ghost"
                          isDisabled={savingNote}
                          onClick={() => {
                            setDraftNote(data.note);
                            setNoteError(null);
                            setNoteSaved(false);
                          }}
                        >
                          撤销修改
                        </Button>
                      )}
                      <Button
                        type="submit"
                        size="xs"
                        px={4}
                        borderRadius="full"
                        bg={accentBg}
                        color={accentColor}
                        _hover={{ bg: accentHoverBg }}
                        isLoading={savingNote}
                        loadingText="保存中"
                        isDisabled={!isNoteDirty || savingNote}
                      >
                        保存笔记
                      </Button>
                    </Flex>
                  </Box></details>

                  <Box
                    p={4}
                    borderRadius="xl"
                    bg={surfaceBg}
                    borderWidth="1px"
                    borderColor={borderColor}
                  >
                    <FormControl
                      display="flex"
                      alignItems="flex-start"
                      justifyContent="space-between"
                      gap={4}
                    >
                      <Box minW={0}>
                        <FormLabel
                          htmlFor={blockFieldId}
                          m={0}
                          fontSize="sm"
                          fontWeight="medium"
                          color={textPrimary}
                        >
                          减少推荐 / 屏蔽此曲
                        </FormLabel>
                        <FormHelperText id={blockHelperId} mt={1} fontSize="xs" color={textMuted}>
                          {data.blocked
                            ? '已开启屏蔽，后续推荐将尽量避开这首歌。'
                            : '开启后，这首歌将在推荐反馈中被标记为屏蔽。'}
                        </FormHelperText>
                      </Box>
                      <Switch
                        id={blockFieldId}
                        pt={0.5}
                        colorScheme="orange"
                        isChecked={data.blocked}
                        isDisabled={togglingBlock}
                        onChange={(event) => void handleToggleBlock(event)}
                        aria-describedby={blockHelperId}
                      />
                    </FormControl>

                    {blockStatus && (
                      <Text
                        mt={2}
                        fontSize="xs"
                        color={successColor}
                        role="status"
                        aria-live="polite"
                      >
                        {blockStatus}
                      </Text>
                    )}

                    {blockError && (
                      <Alert
                        status="error"
                        variant="subtle"
                        borderRadius="lg"
                        mt={3}
                        py={2}
                        role="alert"
                      >
                        <AlertIcon boxSize={4} />
                        <AlertDescription fontSize="xs">{blockError}</AlertDescription>
                      </Alert>
                    )}
                  </Box>
                </VStack>
              </Box>




              </VStack>
            </VStack>
          ) : null}
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
