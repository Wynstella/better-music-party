import {RecordingCheck} from './recordingcheck';
import {ModalContent,WindowOverlay as ModalOverlay} from './windowmotion';
import {RequestText,useRequested} from './today';
import {FavoriteSongButton} from './songfavorites';
import {openCatalog,openSong} from './studio';
import type {Music} from '../api/api';
import { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pinyin } from "pinyin-pro";
import {
  Alert,
  AlertDescription,
  AlertIcon,
  Badge,
  Box,
  Button,
  ButtonGroup,
  Center,
  Checkbox,
  Divider,
  Flex,
  FormControl,
  FormLabel,
  HStack,
  Image,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,

  ModalFooter,
  ModalHeader,

  Progress,
  Select,
  SimpleGrid,
  Spinner,
  Switch,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tooltip,
  Tr,
  VStack,
  Wrap,
  WrapItem,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";

type Completion = {enabled:boolean; running:boolean; done:number; total:number; updated:number; failed:number};
export interface Track {
  cloudId?:string;
  id: string;
  name: string;
  artists: string[];
  album: string;
  year: number;
  format: string;
  rate: number;
  bits: number;
  kbps: number;
  size: number;
  added: string;
  hasCover: boolean;
  hasLyrics: boolean;
  seconds: number;
  folder?: string;
}

interface LibraryResponse {
  metadata?:Completion;
  scanning: boolean;
  tracks: Track[];
  error?: string;
}

interface LocalPreferenceResponse {
  enabled: boolean;
}

type QualityTier = "hi-res" | "lossless" | "high" | "standard";
type GroupField = "none" | "artist" | "album" | "format" | "quality";
type SortField =
  | "smart"
  | "name"
  | "artist"
  | "album"
  | "year"
  | "format"
  | "quality"
  | "seconds"
  | "size"
  | "added";
type SortDir = "asc" | "desc";
type SearchScope = "all" | "name" | "artist" | "album";
type MatchFilter = "all" | "matched" | "unmatched";
type ViewMode = "all" | "duplicates" | "missing";
type MissingKind = "cover" | "lyrics" | "artist" | "album" | "year" | "suspicious";
type BrowseMode = "initial" | "artist" | "album" | "folder";

interface EditDraft {
  name: string;
  artist: string;
  album: string;
}

interface GroupBucket {
  key: string;
  label: string;
  count: number;
  seconds: number;
  size: number;
}

interface BrowseCardModel {
  key: string;
  label: string;
  subtitle: string;
  count: number;
  seconds: number;
  size: number;
  tracks: Track[];
  coverMode: "single" | "collage";
  childCount?: number;
}

type CloudTrackMetadata = Music & { artistCoverUrl?: string };

type CollectionPopup =
  | { mode: "artist" | "album"; card: BrowseCardModel }
  | { mode: "folder"; trail: BrowseCardModel[] };

interface DuplicateGroup {
  key: string;
  title: string;
  artistLabel: string;
  tracks: Track[];
  bestId: string;
}

const LOSSLESS_FORMATS: Record<string, boolean> = {
  FLAC: true,
  WAV: true,
  ALAC: true,
  AIFF: true,
  AIF: true,
  APE: true,
  WV: true,
  DSD: true,
  DSF: true,
  DFF: true,
  PCM: true,
};

const DSD_FORMATS: Record<string, boolean> = {
  DSD: true,
  DSF: true,
  DFF: true,
};

const QUALITY_META: Record<
  QualityTier,
  { label: string; shortLabel: string; rank: number; colorScheme: string }
> = {
  "hi-res": {
    label: "母带 Hi-Res",
    shortLabel: "Hi-Res",
    rank: 4,
    colorScheme: "purple",
  },
  lossless: {
    label: "无损 CD",
    shortLabel: "无损",
    rank: 3,
    colorScheme: "teal",
  },
  high: {
    label: "高品有损",
    shortLabel: "高品",
    rank: 2,
    colorScheme: "blue",
  },
  standard: {
    label: "标准有损",
    shortLabel: "标准",
    rank: 1,
    colorScheme: "gray",
  },
};

const QUALITY_ORDER: QualityTier[] = ["hi-res", "lossless", "high", "standard"];

const MISSING_META: Record<MissingKind, { label: string; shortLabel: string }> = {
  cover: { label: "缺封面", shortLabel: "封面" },
  lyrics: { label: "缺歌词", shortLabel: "歌词" },
  artist: { label: "缺艺人", shortLabel: "艺人" },
  album: { label: "缺专辑", shortLabel: "专辑" },
  suspicious: { label:"疑似标签错误",shortLabel:"需核对" },
  year: { label: "缺年份", shortLabel: "年份" },
};

const MISSING_KINDS: MissingKind[] = [
  "cover",
  "lyrics",
  "artist",
  "album",
  "year", "suspicious",
];

const PAGE_SIZES = [30, 50, 100, 200];
const UNKNOWN_ARTIST = "未知艺人";
const UNKNOWN_ALBUM = "未分类专辑";
const UNKNOWN_FOLDER = "根目录";
const UNKNOWN_FORMAT = "未知";
const POLL_INTERVAL_MS = 2000;
const BROWSE_INITIAL_ORDER = ["#", "0-9"].concat(Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ"));

function normalizeFolderPath(value: string): string {
  const raw = (value || "").trim();
  if (!raw || raw === UNKNOWN_FOLDER) return "";
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .map(part => part.trim())
    .filter(Boolean)
    .join("/");
}

function normalizeAlbumKey(value: string): string {
  return (value || UNKNOWN_ALBUM).normalize("NFKC").trim().toLocaleLowerCase();
}

function getFolderPath(track: Track): string {
  return normalizeFolderPath(track.folder || "");
}

function getTrackInitial(value: string): string {
  const first = Array.from((value || "").normalize("NFKC").trim())
    .find(character => /[A-Za-z0-9\u3400-\u9fff\uf900-\ufaff]/.test(character)) || "";
  if (/^[a-z]$/i.test(first)) return first.toUpperCase();
  if (/^[0-9]$/.test(first)) return "0-9";
  if (/^[\u3400-\u9fff\uf900-\ufaff]$/.test(first)) {
    const firstPinyin = pinyin(first, { pattern: "first", toneType: "none" }).trim().slice(0, 1).toUpperCase();
    if (/^[A-Z]$/.test(firstPinyin)) return firstPinyin;
  }
  return "#";
}

function compareBrowseInitial(a: string, b: string): number {
  return BROWSE_INITIAL_ORDER.indexOf(a) - BROWSE_INITIAL_ORDER.indexOf(b);
}

function getBrowseGroupKey(track: Track, mode: BrowseMode): string {
  if (mode === "artist") return getPrimaryArtist(track) || UNKNOWN_ARTIST;
  if (mode === "album") {
    const album = (track.album || "").trim() || UNKNOWN_ALBUM;
    return normalizeAlbumKey(album);
  }
  return getFolderPath(track);
}

function getFolderChildPath(folderPath: string, currentPath: string): string {
  const normalizedFolder = normalizeFolderPath(folderPath);
  const normalizedCurrent = normalizeFolderPath(currentPath);
  if (normalizedCurrent && normalizedFolder !== normalizedCurrent && !normalizedFolder.startsWith(`${normalizedCurrent}/`)) return "";
  const remainder = normalizedCurrent
    ? normalizedFolder.slice(normalizedCurrent.length).replace(/^\/+/, "")
    : normalizedFolder;
  const first = remainder.split("/").filter(Boolean)[0];
  if (!first) return "";
  return normalizedCurrent ? `${normalizedCurrent}/${first}` : first;
}

function getFolderLeaf(path: string): string {
  return normalizeFolderPath(path).split("/").filter(Boolean).at(-1) || UNKNOWN_FOLDER;
}

function buildFolderBrowseCards(tracks: Track[], folderPath: string): BrowseCardModel[] {
  const map = new Map<string, BrowseCardModel>();
  const childCounts = new Map<string, Set<string>>();
  for (const track of tracks) {
    const path = getFolderPath(track);
    const child = getFolderChildPath(path, folderPath);
    if (!child) continue;
    const descendants = childCounts.get(child) || new Set<string>();
    const remainder = path.slice(child.length).replace(/^\/+/, "");
    const nested = remainder.split("/").filter(Boolean)[0];
    if (nested) descendants.add(nested);
    childCounts.set(child, descendants);
    const current = map.get(child);
    if (current) {
      current.count += 1;
      current.seconds += Math.max(0, track.seconds || 0);
      current.size += Math.max(0, track.size || 0);
      current.tracks.push(track);
      current.childCount = descendants.size;
    } else {
      map.set(child, {
        key: child,
        label: getFolderLeaf(child),
        subtitle: child,
        count: 1,
        seconds: Math.max(0, track.seconds || 0),
        size: Math.max(0, track.size || 0),
        tracks: [track],
        coverMode: "collage",
        childCount: descendants.size,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => compareLibraryText(a.label, b.label));
}

function LibraryAdd({id,name,busy,add}:{id:string;name:string;busy:boolean;add:()=>void}){
  const again=useRequested(id,'Library');
  return <Button size="sm" variant="ghost" className="library-add" data-again={again} aria-label={"点歌 "+name} isLoading={busy} onClick={add}>{again?'✓':'＋'}<span>{again?'再点':'点歌'}</span></Button>;
}

function normalizeFormat(format: string): string {
  const cleaned = (format || "").trim().replace(/^\./, "").toUpperCase();
  return cleaned || UNKNOWN_FORMAT;
}

function getArtistsText(track: Track): string {
  if (!Array.isArray(track.artists)) return "";
  return track.artists
    .map((item) => (item || "").trim())
    .filter((item) => item.length > 0)
    .join(" / ");
}

function getArtistsEditText(track: Track): string {
  if (!Array.isArray(track.artists)) return "";
  return track.artists
    .map((item) => (item || "").trim())
    .filter((item) => item.length > 0)
    .join(", ");
}

function getPrimaryArtist(track: Track): string {
  if (!Array.isArray(track.artists)) return "";
  for (let i = 0; i < track.artists.length; i += 1) {
    const val = (track.artists[i] || "").trim();
    if (val) return val;
  }
  return "";
}

function getQualityTier(track: Track): QualityTier {
  const fmt = normalizeFormat(track.format);
  if (DSD_FORMATS[fmt]) return "hi-res";
  if (LOSSLESS_FORMATS[fmt]) {
    if (track.rate > 48000 || track.bits > 16) return "hi-res";
    return "lossless";
  }
  if (track.kbps >= 256) return "high";
  return "standard";
}

function getQualityScore(track: Track): number {
  const tierRank = QUALITY_META[getQualityTier(track)].rank;
  const rateScore = Math.max(0, track.rate || 0);
  const bitsScore = Math.max(0, track.bits || 0);
  const kbpsScore = Math.max(0, track.kbps || 0);
  const sizeScore = Math.max(0, track.size || 0);
  return (
    tierRank * 1e12 +
    bitsScore * 1e9 +
    Math.min(rateScore, 999999) * 1e3 +
    Math.min(kbpsScore, 9999) +
    Math.min(sizeScore / 1e10, 0.999)
  );
}

function getMissingFlags(track: Track): MissingKind[] {
  const flags: MissingKind[] = [];
  if (!track.hasCover) flags.push("cover");
  if (!track.hasLyrics) flags.push("lyrics");
  if (!getPrimaryArtist(track)) flags.push("artist");
  if (!(track.album || "").trim()) flags.push("album");
  if (!track.year || track.year <= 0) flags.push("year");
  if(track.year>new Date().getFullYear()+1 || /^(track|audio|音轨|未知歌曲)\s*\d*$/i.test(track.name) ||
    /\.(flac|mp3|ogg|wav|m4a|opus)$/i.test(track.name) || [track.name,track.album,...track.artists].some(s=>s?.includes('�'))) flags.push('suspicious');
  return flags;
}

function normalizeForDuplicate(value: string): string {
  return (value || "")
    .toLowerCase()
    .replace(
      /[\(\[（【](?:live|remix|remaster(?:ed)?|acoustic|instrumental|edit|ver(?:sion)?|demo|mono|stereo|explicit|clean|伴奏|现场|纯音乐|重制|版)[^\)\]）】]*[\)\]）】]/gi,
      ""
    )
    .replace(/[\s\u3000·•\-_—–"'`“”‘’.,!?，。！？:：;；/\\()\[\]（）【】]+/g, "")
    .trim();
}

function getDuplicateKey(track: Track): string {
  const titleNorm = normalizeForDuplicate(track.name) || (track.name || "").trim().toLowerCase();
  const artistNorm = normalizeForDuplicate(getPrimaryArtist(track));
  if (!titleNorm) return "";
  return artistNorm ? `${titleNorm}::${artistNorm}` : `${titleNorm}::`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const sText = s < 10 ? `0${s}` : `${s}`;
  if (h > 0) {
    const mText = m < 10 ? `0${m}` : `${m}`;
    return `${h}:${mText}:${sText}`;
  }
  return `${m}:${sText}`;
}

function formatTotalDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 分";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分`;
  return `${total} 秒`;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "";
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)}kHz`;
}

function formatSpecLine(track: Track): string {
  const parts: string[] = [];
  const rateText = formatRate(track.rate);
  if (rateText) parts.push(rateText);
  if (track.bits > 0) parts.push(`${track.bits}bit`);
  if (track.kbps > 0) parts.push(`${Math.round(track.kbps)}kbps`);
  return parts.join(" · ") || "—";
}

function formatAdded(added: string): string {
  if (!added) return "—";
  const parsed = Date.parse(added);
  if (Number.isNaN(parsed)) {
    return added.length > 10 ? added.slice(0, 10) : added;
  }
  const d = new Date(parsed);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return `${y}-${m < 10 ? `0${m}` : m}-${day < 10 ? `0${day}` : day}`;
}

function compareText(a: string, b: string): number {
  return (a || "").localeCompare(b || "", "zh-CN", {
    numeric: true,
    sensitivity: "base",
  });
}

function compareLibraryText(a: string, b: string): number {
  const left = (a || "").trim();
  const right = (b || "").trim();
  if (!left && right) return 1;
  if (left && !right) return -1;
  return compareText(left, right);
}

function getAddedTimestamp(added: string): number {
  if (!added) return 0;
  const ts = Date.parse(added);
  return Number.isNaN(ts) ? 0 : ts;
}

function getCoverUrl(id: string): string {
  return `/api/studio/art/${encodeURIComponent(id)}`;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `请求失败（${res.status}）`;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed && typeof parsed.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (parsed && typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      return text.slice(0, 140);
    }
    return `请求失败（${res.status}）`;
  } catch {
    return `请求失败（${res.status}）`;
  }
}

interface TrackCoverProps {
  id: string;
  name: string;
  hasCover: boolean;
  cloudCoverUrl?: string;
  boxSize?: string;
}

function TrackCover({ id, name, hasCover, cloudCoverUrl, boxSize = "34px" }: TrackCoverProps) {
  const [failedSource, setFailedSource] = useState("");
  const fallbackBg = useColorModeValue("blackAlpha.100", "whiteAlpha.100");
  const fallbackColor = useColorModeValue("gray.500", "gray.400");
  const borderColor = useColorModeValue("blackAlpha.100", "whiteAlpha.100");

  useEffect(() => {
    setFailedSource("");
  }, [id, hasCover, cloudCoverUrl]);

  const initial = ((name || "").trim().slice(0, 1) || "♪").toUpperCase();

  const fallbackEl = (
    <Center
      boxSize={boxSize}
      borderRadius="md"
      bg={fallbackBg}
      backgroundImage={`linear-gradient(145deg,hsl(${(name.charCodeAt(0)||0)*47%360} 55% 63% / .35),rgb(var(--theme-rgb)/.1))`}
      color={fallbackColor}
      borderWidth="1px"
      borderColor={borderColor}
      fontSize="xs"
      fontWeight="semibold"
      flexShrink={0}
      userSelect="none"
    >
      {initial}
    </Center>
  );

  const cloudSource = cloudCoverUrl && failedSource !== cloudCoverUrl ? cloudCoverUrl : undefined;
  const localSource = !cloudSource && hasCover && failedSource !== "local" ? getCoverUrl(id) : undefined;

  if (!cloudSource && !localSource) {
    return fallbackEl;
  }

  return (
    <Image
      src={cloudSource || localSource}
      alt={name || "封面"}
      boxSize={boxSize}
      objectFit="cover"
      borderRadius="md"
      borderWidth="1px"
      borderColor={borderColor}
      flexShrink={0}
      loading="lazy"
      fallback={fallbackEl}
      onError={() => setFailedSource(cloudSource ? cloudCoverUrl || "cloud" : "local")}
    />
  );
}

function LibraryBrowseCover({ card, cloudCoverUrl, cloudCoverUrls }: { card: BrowseCardModel; cloudCoverUrl?: string; cloudCoverUrls?: Record<string, string> }) {
  if (cloudCoverUrl) {
    return <Image className="library-card-cover library-card-cover-single" src={cloudCoverUrl} alt={`${card.label}头像`} objectFit="cover" loading="lazy" />;
  }
  const sourceFor = (track: Track) => cloudCoverUrls?.[track.id] || getCoverUrl(track.id);
  const seenCoverGroups = new Set<string>();
  const covers = card.tracks.filter(track => {
    if (!track.hasCover && !cloudCoverUrls?.[track.id]) return false;
    const group = `${getPrimaryArtist(track)}\u0000${(track.album || '').trim() || track.id}`;
    if (seenCoverGroups.has(group)) return false;
    seenCoverGroups.add(group);
    return true;
  }).slice(0, 4);
  const hash = Array.from(card.key).reduce((value, character) => (value * 31 + character.charCodeAt(0)) | 0, 0);
  const layout = Math.abs(hash) % 3;
  const fallback = card.label.trim().slice(0, 1) || "♫";

  if (!covers.length) {
    return <Center className="library-card-cover library-card-cover-empty" aria-hidden="true">{fallback}</Center>;
  }
  if (card.coverMode === "single") {
    return <Image className="library-card-cover library-card-cover-single" src={sourceFor(covers[0])} alt={`${card.label}封面`} objectFit="cover" loading="lazy" />;
  }
  const visible = covers.slice(0, layout === 1 ? 3 : 4);
  return <Box className={`library-card-cover library-card-cover-collage collage-${layout}`} aria-label={`${card.label}封面拼贴`}>
    <Image className="library-card-cover-backdrop" src={sourceFor(visible[0])} alt="" aria-hidden="true" objectFit="cover" loading="lazy" />
    {visible.map((track, index) => <Image
      key={track.id}
      className={`library-card-cover-piece piece-${index}`}
      src={sourceFor(track)}
      alt=""
      aria-hidden="true"
      objectFit="cover"
      loading="lazy"
    />)}
  </Box>;
}

function LibraryBrowseCard({ card, active, onClick, cloudCoverUrl, cloudCoverUrls }: { card: BrowseCardModel; active: boolean; onClick: () => void; cloudCoverUrl?: string; cloudCoverUrls?: Record<string, string> }) {
  const detail = card.childCount !== undefined
    ? [`${card.childCount} 个子文件夹`, `${card.count} 首`].join(" · ")
    : [card.subtitle, `${card.count} 首`].filter(Boolean).join(" · ");
  return <button
    type="button"
    className="library-browse-card"
    aria-label={`${card.label}，${card.count} 首`}
    aria-pressed={active}
    data-active={active || undefined}
    onClick={onClick}
  >
    <LibraryBrowseCover card={card} cloudCoverUrl={cloudCoverUrl} cloudCoverUrls={cloudCoverUrls} />
    <Text className="library-browse-card-title" mt={2.5} fontWeight="600" fontSize="sm" noOfLines={1} title={card.label}>{card.label}</Text>
    <Text className="library-browse-card-detail" mt={1} fontSize="xs" color="var(--win-muted)" noOfLines={1} title={detail}>{detail}</Text>
  </button>;
}

interface VersionOption { id:string; name:string; album:string; artists:string[]; duration:number; coverUrl?:string }
function ChooseEdition({track,refresh}:{track:Track;refresh:(track:Track)=>void}) {
  const [items,setItems]=useState<VersionOption[]>();
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const task=useRef<AbortController|null>(null);
  useEffect(()=>()=>task.current?.abort(),[]);
  async function load(choice?:string) {
    if(busy)return;
    const controller=new AbortController();
    task.current=controller;
    setBusy(choice||"load");
    setError("");
    try {
      const url=choice ? "enrich/"+track.id+"/"+encodeURIComponent(choice) : "versions/"+track.id;
      const response=await fetch("/api/studio/"+url,{method:choice?"POST":"GET",headers:{"X-Party":"1"},signal:controller.signal,cache:"no-store"});
      if(!response.ok)throw Error();
      if(choice){refresh(await response.json());setItems(undefined);}
      else setItems(await response.json());
    } catch {
      if(!controller.signal.aborted)setError(choice?"该版本暂无可补充的资料，或曲库已更新":"查询失败，请稍后重试");
    } finally {if(!controller.signal.aborted)setBusy("");}
  }
  return <Box w="full">
    <Button size="sm" isLoading={busy==="load"} isDisabled={!!busy} onClick={()=>void load()}>查找网易云版本</Button>
    {error && <Text role="status" fontSize="sm" mt={2}>{error}</Text>}
    {items && <Text mt={3} fontSize="sm">{items.length?"选择对应的发行版本，仅补充缺失项":"未找到歌名、歌手和时长都符合的版本"}</Text>}
    {items?.map(item=><Flex key={item.id} align="center" py={2} gap={3}>
      {item.coverUrl && <Image alt="" src={item.coverUrl} boxSize="42px" borderRadius="md"/>}
      <Box flex={1} minW={0}><Text fontWeight="600" fontSize="sm">{item.album||item.name}</Text>
        <Text fontSize="xs">{item.artists.join(" / ")} · {formatDuration(item.duration/1000)}</Text></Box>
      <Button size="sm" isDisabled={!!busy} isLoading={busy===item.id} onClick={()=>void load(item.id)}>补全</Button>
    </Flex>)}
  </Box>;
}

export function Library({shared=false}:{shared?:boolean}) {
  const toast = useToast();

  const surfaceBg = useColorModeValue("whiteAlpha.200", "blackAlpha.100");
  const subtleBg = useColorModeValue("whiteAlpha.200", "whiteAlpha.50");
  const panelBorder = useColorModeValue("blackAlpha.200", "whiteAlpha.200");
  const softBorder = useColorModeValue("blackAlpha.100", "whiteAlpha.100");
  const mutedText = useColorModeValue("gray.600", "gray.400");
  const headBg = useColorModeValue("gray.50", "gray.800");
  const rowHoverBg = useColorModeValue("blackAlpha.50", "whiteAlpha.50");
  const activeGroupBg = useColorModeValue("teal.50", "whiteAlpha.150");
  const activeGroupColor = useColorModeValue("teal.700", "teal.200");
  const groupCardBg = useColorModeValue("whiteAlpha.300", "blackAlpha.100");
  const accentText = useColorModeValue("teal.600", "teal.300");

  const [tracks, setTracks] = useState<Track[]>([]);
  const [completion,setCompletion]=useState<Completion>();
  const [scanning, setScanning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [scanTriggering, setScanTriggering] = useState(false);

  const [localEnabled, setLocalEnabled] = useState(false);
  const [localReady, setLocalReady] = useState(false);
  const [localUpdating, setLocalUpdating] = useState(false);
  const [localUnavailable, setLocalUnavailable] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>("all");
  const [search, setSearch] = useState("");
  const [groupBy, setGroupBy] = useState<GroupField>("none");
  const [selectedGroupKey, setSelectedGroupKey] = useState<string>("");
  const [browseMode, setBrowseMode] = useState<BrowseMode>("initial");
  const [browseGroupKey, setBrowseGroupKey] = useState<string>("");
  const [folderPath, setFolderPath] = useState("");
  const [collectionPopup, setCollectionPopup] = useState<CollectionPopup | null>(null);
  const [activeInitial, setActiveInitial] = useState<string>("");
  const [manage, setManage] = useState(false);

  const [artistFilter, setArtistFilter] = useState("");
  const [albumFilter, setAlbumFilter] = useState("");
  const [formatFilter, setFormatFilter] = useState("");
  const [qualityFilter, setQualityFilter] = useState<"" | QualityTier>("");
  const [missingFilters, setMissingFilters] = useState<MissingKind[]>([]);

  const [searchScope, setSearchScope] = useState<SearchScope>("all");
  const [matchFilter, setMatchFilter] = useState<MatchFilter>("all");
  const [sortField, setSortField] = useState<SortField>(shared?"name":"smart");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [playingId, setPlayingId] = useState<string | null>(null);

  const [compareGroupKey, setCompareGroupKey] = useState<string | null>(null);

  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({
    name: "",
    artist: "",
    album: "",
  });
  const [editConfirming, setEditConfirming] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  const mountedRef = useRef(true);
  const wasScanningRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const cloudMetadataRef = useRef(new Map<string, CloudTrackMetadata>());
  const cloudMetadataRequestsRef = useRef(new Map<string, Promise<CloudTrackMetadata | undefined>>());
  const [artistCoverUrls, setArtistCoverUrls] = useState<Record<string, string>>({});
  const [, refreshCloudMetadata] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const loadCloudMetadata = useCallback(async (track: Track): Promise<CloudTrackMetadata | undefined> => {
    const cached = cloudMetadataRef.current.get(track.id);
    if (cached) return cached;
    const pending = cloudMetadataRequestsRef.current.get(track.id);
    if (pending) return pending;
    const request = fetch(`/api/studio/metadata/${encodeURIComponent(track.id)}`, { cache: "no-store" })
      .then(async response => {
        if (!response.ok) return undefined;
        const data = await response.json() as { localId?: string; song?: Music; artistCoverUrl?: string };
        const song = data.song;
        if (!song || (track.cloudId && String(song.id) !== String(track.cloudId)) || typeof song.name !== "string") return undefined;
        const metadata: CloudTrackMetadata = { ...song, artistCoverUrl: typeof data.artistCoverUrl === "string" ? data.artistCoverUrl : undefined };
        cloudMetadataRef.current.set(track.id, metadata);
        if (String(data.localId || track.id) === track.id) {
          setTracks(previous => previous.map(item => item.id === track.id ? {
            ...item,
            cloudId: String(song.id),
            name: song.name || item.name,
            artists: song.artists?.length ? song.artists : item.artists,
            album: song.album || item.album || "",
          } : item));
        }
        refreshCloudMetadata(value => value + 1);
        return metadata;
      })
      .catch(() => undefined)
      .finally(() => { cloudMetadataRequestsRef.current.delete(track.id); });
    cloudMetadataRequestsRef.current.set(track.id, request);
    return request;
  }, []);

  const fetchLibrary = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = Boolean(opts && opts.silent);
      if (!silent) {
        setRefreshing(true);
      }
      try {
        const res = await fetch(shared?"/api/studio/shared-library":"/api/studio/library", {
          method: "GET",
          cache: "no-store",
        });
        if (!res.ok) {
          if (shared && res.status===403) {
            setTracks([]); window.dispatchEvent(new Event("mp-options"));
          }
          const msg = shared && res.status===403 ? "共享已关闭或连接已断开" : await readErrorMessage(res);
          if (mountedRef.current) {
            setLibraryError(msg);
          }
          return;
        }
        const data = (await res.json()) as Partial<LibraryResponse>;
        if (!mountedRef.current) return;

        const nextTracks = Array.isArray(data.tracks) ? data.tracks : [];
        const nextScanning = Boolean(data.scanning);
        setTracks(nextTracks);
        setScanning(nextScanning);
        setCompletion(data.metadata);
        setLibraryError(
          typeof data.error === "string" && data.error.trim()
            ? data.error.trim()
            : null
        );

        if (wasScanningRef.current && !nextScanning) {
          toast({
            title: "曲库扫描已完成",
            description: `当前共索引 ${nextTracks.length} 首曲目`,
            status: "success",
            duration: 2800,
            isClosable: true,
          });
        }
        wasScanningRef.current = nextScanning;
      } catch (err) {
        if (!mountedRef.current) return;
        setLibraryError(
          err instanceof Error && err.message
            ? `加载曲库失败：${err.message}`
            : "加载曲库失败，请稍后重试。"
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          if (!silent) {
            setRefreshing(false);
          }
        }
      }
    },
    [toast,shared]
  );

  const fetchLocalPreference = useCallback(async () => {
    try {
      const res = await fetch("/api/studio/local", {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        if (mountedRef.current) {
          setLocalUnavailable(true);
          setLocalReady(true);
        }
        return;
      }
      const data = (await res.json()) as Partial<LocalPreferenceResponse>;
      if (!mountedRef.current) return;
      setLocalEnabled(Boolean(data.enabled));
      setLocalUnavailable(false);
      setLocalReady(true);
    } catch {
      if (mountedRef.current) {
        setLocalUnavailable(true);
        setLocalReady(true);
      }
    }
  }, []);

  useEffect(() => {
    void fetchLibrary({ silent: true });
    if(!shared)void fetchLocalPreference();
  }, [fetchLibrary, fetchLocalPreference,shared]);

  useEffect(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (!scanning && !completion?.running) return;
    pollTimerRef.current = window.setInterval(() => {
      void fetchLibrary({ silent: true });
    }, scanning ? POLL_INTERVAL_MS : 5000);
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [scanning, completion?.running, fetchLibrary]);

  const retryMissing = async () => {
    try {
      const response=await fetch("/api/studio/enrich",{method:"POST",headers:{"X-Party":"1"}});
      if(!response.ok && response.status!==409)throw Error();
      await fetchLibrary({silent:true});
    } catch {toast({title:"未能启动网易云补全，请稍后重试",status:"warning"});}
  };
  const completed=useMemo(()=>tracks.filter(t=>t.cloudId).length,[tracks]);


  const handleToggleLocal = useCallback(
    async (nextEnabled: boolean) => {
      if (localUpdating || !localReady || localUnavailable) return;
      const previous = localEnabled;
      setLocalEnabled(nextEnabled);
      setLocalUpdating(true);
      try {
        const res = await fetch(
          `/api/studio/local?enabled=${nextEnabled ? "true" : "false"}`,
          {
            method: "POST",
            headers: { "X-Party": "1" },
          }
        );
        if (!res.ok) {
          const msg = await readErrorMessage(res);
          if (mountedRef.current) {
            setLocalEnabled(previous);
            toast({
              title: "切换本地曲库偏好失败",
              description: msg,
              status: "error",
              duration: 3000,
              isClosable: true,
            });
          }
          return;
        }
        window.dispatchEvent(new Event("mp-options"));
        if (mountedRef.current) {
          toast({
            title: nextEnabled ? "已开启本地曲库" : "已关闭本地曲库",
            status: "success",
            duration: 2000,
            isClosable: true,
          });
        }
      } catch (err) {
        if (mountedRef.current) {
          setLocalEnabled(previous);
          toast({
            title: "切换本地曲库偏好失败",
            description: err instanceof Error ? err.message : "网络异常",
            status: "error",
            duration: 3000,
            isClosable: true,
          });
        }
      } finally {
        if (mountedRef.current) {
          setLocalUpdating(false);
        }
      }
    },
    [localEnabled, localReady, localUnavailable, localUpdating, toast]
  );

  const handleScan = useCallback(async () => {
    if (scanTriggering || scanning) return;
    setScanTriggering(true);
    try {
      const res = await fetch("/api/studio/scan", {
        method: "POST",
        headers: { "X-Party": "1" },
      });
      if (!res.ok) {
        const msg = await readErrorMessage(res);
        toast({
          title: "启动扫描失败",
          description: msg,
          status: "error",
          duration: 3200,
          isClosable: true,
        });
        return;
      }
      if (mountedRef.current) {
        wasScanningRef.current = true;
        setScanning(true);
        toast({
          title: "已开始扫描本地曲库",
          description: "扫描期间将自动刷新进度",
          status: "info",
          duration: 2200,
          isClosable: true,
        });
      }
      await fetchLibrary({ silent: true });
    } catch (err) {
      toast({
        title: "启动扫描失败",
        description: err instanceof Error ? err.message : "网络异常",
        status: "error",
        duration: 3200,
        isClosable: true,
      });
    } finally {
      if (mountedRef.current) {
        setScanTriggering(false);
      }
    }
  }, [fetchLibrary, scanTriggering, scanning, toast]);

  const handlePlay = useCallback(
    async (track: Track) => {
      if (playingId === track.id) return;
      setPlayingId(track.id);
      try {
        const res = await fetch(
          `/api/studio/play/${encodeURIComponent(track.id)}`,
          {
            method: "POST",
            headers: { "X-Party": "1" },
          }
        );
        if (!res.ok) {
          const msg = await readErrorMessage(res);
          toast({
            title: "点播失败",
            description: msg,
            status: "error",
            duration: 3000,
            isClosable: true,
          });
          return;
        }
        toast({
          title: "已发送点播",
          description: track.name || "未命名曲目",
          status: "success",
          duration: 2200,
          isClosable: true,
        });
      } catch (err) {
        toast({
          title: "点播失败",
          description: err instanceof Error ? err.message : "网络异常",
          status: "error",
          duration: 3000,
          isClosable: true,
        });
      } finally {
        if (mountedRef.current) {
          setPlayingId((prev) => (prev === track.id ? null : prev));
        }
      }
    },
    [playingId, toast]
  );

  const openEditModal = useCallback((track: Track) => {
    setEditingTrack(track);
    setEditDraft({
      name: track.name || "",
      artist: getArtistsEditText(track),
      album: track.album || "",
    });
    setEditConfirming(false);
  }, []);

  const closeEditModal = useCallback(() => {
    if (editSaving) return;
    setEditingTrack(null);
    setEditConfirming(false);
  }, [editSaving]);

  const editOrigin = useMemo<EditDraft>(() => {
    if (!editingTrack) return { name: "", artist: "", album: "" };
    return {
      name: (editingTrack.name || "").trim(),
      artist: getArtistsEditText(editingTrack).trim(),
      album: (editingTrack.album || "").trim(),
    };
  }, [editingTrack]);

  const editNormalizedDraft = useMemo<EditDraft>(
    () => ({
      name: editDraft.name.trim(),
      artist: editDraft.artist.trim(),
      album: editDraft.album.trim(),
    }),
    [editDraft]
  );

  const editHasChanges = useMemo(
    () =>
      editNormalizedDraft.name !== editOrigin.name ||
      editNormalizedDraft.artist !== editOrigin.artist ||
      editNormalizedDraft.album !== editOrigin.album,
    [editNormalizedDraft, editOrigin]
  );

  const handleConfirmSaveTags = useCallback(async () => {
    if (!editingTrack || editSaving) return;
    if (!editNormalizedDraft.name) {
      toast({
        title: "曲名不能为空",
        status: "warning",
        duration: 2400,
        isClosable: true,
      });
      return;
    }
    setEditSaving(true);
    try {
      const res = await fetch(
        `/api/studio/tags/${encodeURIComponent(editingTrack.id)}`,
        {
          method: "POST",
          headers: {
            "X-Party": "1",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: editNormalizedDraft.name,
            artist: editNormalizedDraft.artist,
            album: editNormalizedDraft.album,
          }),
        }
      );
      if (!res.ok) {
        const msg = await readErrorMessage(res);
        toast({
          title: "保存元数据覆盖失败",
          description: msg,
          status: "error",
          duration: 3200,
          isClosable: true,
        });
        return;
      }

      const targetId = editingTrack.id;
      const parsedArtists = editNormalizedDraft.artist
        ? editNormalizedDraft.artist
            .split(/[,，/、]+/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : [];

      if (mountedRef.current) {
        setTracks((prev) =>
          prev.map((item) =>
            item.id === targetId
              ? {
                  ...item,
                  name: editNormalizedDraft.name,
                  artists: parsedArtists,
                  album: editNormalizedDraft.album,
                }
              : item
          )
        );
        setInfo(prev=>prev?.id===editingTrack.id ? {...prev,name:editNormalizedDraft.name,artists:parsedArtists,album:editNormalizedDraft.album} : prev);
        setEditingTrack(null);
        setEditConfirming(false);
        toast({
          title: "已保存元数据覆盖",
          description: "仅更新曲库显示信息，原文件未做修改",
          status: "success",
          duration: 2600,
          isClosable: true,
        });
      }
      await fetchLibrary({ silent: true });
    } catch (err) {
      toast({
        title: "保存元数据覆盖失败",
        description: err instanceof Error ? err.message : "网络异常",
        status: "error",
        duration: 3200,
        isClosable: true,
      });
    } finally {
      if (mountedRef.current) {
        setEditSaving(false);
      }
    }
  }, [editNormalizedDraft, editSaving, editingTrack, fetchLibrary, toast]);

  const missingById = useMemo(() => {
    const map = new Map<string, MissingKind[]>();
    for (let i = 0; i < tracks.length; i += 1) {
      const t = tracks[i];
      map.set(t.id, getMissingFlags(t));
    }
    return map;
  }, [tracks]);

  const duplicateInfo = useMemo(() => {
    const buckets = new Map<string, Track[]>();
    for (let i = 0; i < tracks.length; i += 1) {
      const t = tracks[i];
      const key = getDuplicateKey(t);
      if (!key) continue;
      const existing = buckets.get(key);
      if (existing) {
        existing.push(t);
      } else {
        buckets.set(key, [t]);
      }
    }

    const groups: DuplicateGroup[] = [];
    const groupByKey = new Map<string, DuplicateGroup>();
    const keyByTrackId = new Map<string, string>();
    const countByTrackId = new Map<string, number>();

    buckets.forEach((items, key) => {
      if (items.length < 2) return;
      const sorted = items.slice().sort((a, b) => {
        const diff = getQualityScore(b) - getQualityScore(a);
        if (diff !== 0) return diff;
        return compareText(a.name, b.name);
      });
      const first = sorted[0];
      const group: DuplicateGroup = {
        key,
        title: first.name || "未命名曲目",
        artistLabel: getPrimaryArtist(first) || UNKNOWN_ARTIST,
        tracks: sorted,
        bestId: first.id,
      };
      groups.push(group);
      groupByKey.set(key, group);
      for (let i = 0; i < sorted.length; i += 1) {
        keyByTrackId.set(sorted[i].id, key);
        countByTrackId.set(sorted[i].id, sorted.length);
      }
    });

    groups.sort((a, b) => {
      if (b.tracks.length !== a.tracks.length) {
        return b.tracks.length - a.tracks.length;
      }
      const titleCmp = compareText(a.title, b.title);
      if (titleCmp !== 0) return titleCmp;
      return compareText(a.artistLabel, b.artistLabel);
    });

    return { groups, groupByKey, keyByTrackId, countByTrackId };
  }, [tracks]);

  const facetOptions = useMemo(() => {
    const artistSet = new Set<string>();
    const albumSet = new Set<string>();
    const formatSet = new Set<string>();
    let totalSeconds = 0;
    let totalSize = 0;
    let missingTrackCount = 0;
    const missingCounts: Record<MissingKind, number> = {
      cover: 0,
      lyrics: 0,
      artist: 0,
      album: 0,
      year: 0, suspicious:0,
    };

    for (let i = 0; i < tracks.length; i += 1) {
      const t = tracks[i];
      totalSeconds += Math.max(0, t.seconds || 0);
      totalSize += Math.max(0, t.size || 0);

      if (Array.isArray(t.artists)) {
        for (let j = 0; j < t.artists.length; j += 1) {
          const a = (t.artists[j] || "").trim();
          if (a) artistSet.add(a);
        }
      }
      const alb = (t.album || "").trim();
      if (alb) albumSet.add(alb);
      formatSet.add(normalizeFormat(t.format));

      const flags = missingById.get(t.id) || [];
      if (flags.length > 0) {
        missingTrackCount += 1;
        for (let k = 0; k < flags.length; k += 1) {
          missingCounts[flags[k]] += 1;
        }
      }
    }

    const artists: string[] = [];
    artistSet.forEach((v) => artists.push(v));
    artists.sort(compareText);

    const albums: string[] = [];
    albumSet.forEach((v) => albums.push(v));
    albums.sort(compareText);

    const formats: string[] = [];
    formatSet.forEach((v) => formats.push(v));
    formats.sort(compareText);

    return {
      artists,
      albums,
      formats,
      totalSeconds,
      totalSize,
      missingTrackCount,
      missingCounts,
    };
  }, [missingById, tracks]);

  const baseFilteredTracks = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tracks.filter((t) => {
      if (query) {
        const title = (t.name || "").toLowerCase();
        const album = (t.album || "").toLowerCase();
        const artistJoined = getArtistsText(t).toLowerCase();
        const searchable = searchScope === "name"
          ? title
          : searchScope === "artist"
            ? artistJoined
            : searchScope === "album"
              ? album
              : `${title} ${artistJoined} ${album}`;
        if (searchable.indexOf(query) === -1) return false;
      }

      if (matchFilter === "matched" && !t.cloudId) return false;
      if (matchFilter === "unmatched" && t.cloudId) return false;

      if (artistFilter) {
        const hasArtist = Array.isArray(t.artists)
          ? t.artists.some((a) => (a || "").trim() === artistFilter)
          : false;
        if (!hasArtist) return false;
      }

      if (albumFilter && (t.album || "").trim() !== albumFilter) {
        return false;
      }

      if (formatFilter && normalizeFormat(t.format) !== formatFilter) {
        return false;
      }

      if (qualityFilter && getQualityTier(t) !== qualityFilter) {
        return false;
      }

      if (missingFilters.length > 0) {
        const flags = missingById.get(t.id) || [];
        const hasAny = missingFilters.some((f) => flags.indexOf(f) !== -1);
        if (!hasAny) return false;
      } else if (viewMode === "missing") {
        const flags = missingById.get(t.id) || [];
        if (flags.length === 0) return false;
      }

      if (viewMode === "duplicates" && !duplicateInfo.keyByTrackId.has(t.id)) {
        return false;
      }

      return true;
    });
  }, [
    albumFilter,
    artistFilter,
    duplicateInfo.keyByTrackId,
    formatFilter,
    matchFilter,
    missingById,
    missingFilters,
    qualityFilter,
    search,
    searchScope,
    tracks,
    viewMode,
  ]);

  const groupBuckets = useMemo<GroupBucket[]>(() => {
    if (groupBy === "none") return [];
    const map = new Map<string, GroupBucket>();

    const pushBucket = (key: string, label: string, t: Track) => {
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.seconds += Math.max(0, t.seconds || 0);
        existing.size += Math.max(0, t.size || 0);
      } else {
        map.set(key, {
          key,
          label,
          count: 1,
          seconds: Math.max(0, t.seconds || 0),
          size: Math.max(0, t.size || 0),
        });
      }
    };

    for (let i = 0; i < baseFilteredTracks.length; i += 1) {
      const t = baseFilteredTracks[i];
      if (groupBy === "artist") {
        const key = getPrimaryArtist(t) || UNKNOWN_ARTIST;
        pushBucket(key, key, t);
      } else if (groupBy === "album") {
        const key = (t.album || "").trim() || UNKNOWN_ALBUM;
        pushBucket(key, key, t);
      } else if (groupBy === "format") {
        const key = normalizeFormat(t.format);
        pushBucket(key, key, t);
      } else if (groupBy === "quality") {
        const tier = getQualityTier(t);
        pushBucket(tier, QUALITY_META[tier].label, t);
      }
    }

    const list: GroupBucket[] = [];
    map.forEach((b) => list.push(b));

    if (groupBy === "quality") {
      list.sort(
        (a, b) =>
          QUALITY_META[b.key as QualityTier].rank -
          QUALITY_META[a.key as QualityTier].rank
      );
    } else {
      list.sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return compareText(a.label, b.label);
      });
    }
    return list;
  }, [baseFilteredTracks, groupBy]);

  useEffect(() => {
    if (groupBy === "none") {
      setSelectedGroupKey("");
      return;
    }
    if (
      selectedGroupKey &&
      !groupBuckets.some((b) => b.key === selectedGroupKey)
    ) {
      setSelectedGroupKey("");
    }
  }, [groupBuckets, groupBy, selectedGroupKey]);

  const browseFilteredTracks = useMemo(() => {
    if (browseMode === "initial") return baseFilteredTracks;
    if (browseMode === "folder") {
      return baseFilteredTracks.filter(track => getFolderPath(track) === folderPath);
    }
    if (!browseGroupKey) return baseFilteredTracks;
    return baseFilteredTracks.filter(track => getBrowseGroupKey(track, browseMode) === browseGroupKey);
  }, [baseFilteredTracks, browseGroupKey, browseMode, folderPath]);

  const browseCards = useMemo<BrowseCardModel[]>(() => {
    if (browseMode === "initial") return [];
    const map = new Map<string, BrowseCardModel>();
    const add = (key: string, label: string, subtitle: string, track: Track, coverMode: BrowseCardModel["coverMode"], childCount?: number) => {
      const current = map.get(key);
      if (current) {
        current.count += 1;
        current.seconds += Math.max(0, track.seconds || 0);
        current.size += Math.max(0, track.size || 0);
        current.tracks.push(track);
        if (browseMode === "album") {
          current.subtitle = Array.from(new Set(current.tracks.flatMap(item => item.artists || []).map(item => item.trim()).filter(Boolean))).join(" / ");
        }
        if (childCount !== undefined) current.childCount = Math.max(current.childCount || 0, childCount);
        return;
      }
      map.set(key, {
        key,
        label,
        subtitle,
        count: 1,
        seconds: Math.max(0, track.seconds || 0),
        size: Math.max(0, track.size || 0),
        tracks: [track],
        coverMode,
        childCount,
      });
    };

    if (browseMode === "folder") return buildFolderBrowseCards(baseFilteredTracks, folderPath);

    for (const track of baseFilteredTracks) {
      if (browseMode === "artist") {
        const cloud = cloudMetadataRef.current.get(track.id);
        const primaryCloudArtist = cloud?.artistRefs?.[0];
        const label = primaryCloudArtist?.name || cloud?.artists?.[0] || getPrimaryArtist(track) || UNKNOWN_ARTIST;
        const key = primaryCloudArtist?.id ? `netease:${primaryCloudArtist.id}` : `local:${label.toLocaleLowerCase()}`;
        add(key, label, `${cloud?.album || track.album || UNKNOWN_ALBUM}`, track, "collage");
      } else {
        const cloud = cloudMetadataRef.current.get(track.id);
        const artist = cloud?.artists?.[0] || getPrimaryArtist(track) || UNKNOWN_ARTIST;
        const album = (cloud?.album || track.album || "").trim() || UNKNOWN_ALBUM;
        const key = cloud?.albumId ? `netease:${cloud.albumId}` : `local:${normalizeAlbumKey(album)}`;
        add(key, album, artist, track, "single");
      }
    }
    return Array.from(map.values()).sort((a, b) => compareLibraryText(a.label, b.label) || compareLibraryText(a.subtitle, b.subtitle));
  }, [baseFilteredTracks, browseMode, folderPath, refreshCloudMetadata]);

  useEffect(() => {
    if (browseMode !== "artist" && browseMode !== "album") return;
    let cancelled = false;
    const cards = browseCards.slice(0, 48);
    void Promise.all(cards.map(async card => {
      const matchedTrack = card.tracks[0];
      if (!matchedTrack) return;
      const metadata = await loadCloudMetadata(matchedTrack);
      const artist = browseMode === "artist"
        ? metadata?.artistRefs?.find(item => item.name === card.label) || metadata?.artistRefs?.[0]
        : undefined;
      if (!cancelled && artist && metadata?.artistCoverUrl) {
        setArtistCoverUrls(previous => previous[artist.id] === metadata.artistCoverUrl
          ? previous
          : { ...previous, [artist.id]: metadata.artistCoverUrl! });
      }
    }));
    return () => { cancelled = true; };
  }, [browseCards, browseMode, loadCloudMetadata, refreshCloudMetadata]);

  const displayTracks = useMemo(() => {
    const managementTracks =
      groupBy !== "none" && selectedGroupKey
        ? baseFilteredTracks.filter((t) => {
            if (groupBy === "artist") {
              return (getPrimaryArtist(t) || UNKNOWN_ARTIST) === selectedGroupKey;
            }
            if (groupBy === "album") {
              return ((t.album || "").trim() || UNKNOWN_ALBUM) === selectedGroupKey;
            }
            if (groupBy === "format") {
              return normalizeFormat(t.format) === selectedGroupKey;
            }
            return getQualityTier(t) === selectedGroupKey;
          })
        : baseFilteredTracks;
    const filtered = manage ? managementTracks : browseFilteredTracks;

    const factor = sortDir === "asc" ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      let cmp = 0;
      if (!manage && browseMode === "initial") {
        cmp = compareBrowseInitial(getTrackInitial(a.name), getTrackInitial(b.name));
        if (cmp === 0) cmp = compareLibraryText(a.name, b.name);
        if (cmp === 0) cmp = compareLibraryText(getArtistsText(a), getArtistsText(b));
        if (cmp === 0) cmp = compareLibraryText(a.album, b.album);
      } else if (sortField === "smart") {
        cmp = compareLibraryText(getPrimaryArtist(a), getPrimaryArtist(b));
        if (cmp === 0) cmp = compareLibraryText(a.album, b.album);
        if (cmp === 0) cmp = compareLibraryText(a.name, b.name);
      } else if (sortField === "name") {
        cmp = compareLibraryText(a.name, b.name);
      } else if (sortField === "artist") {
        cmp = compareLibraryText(getArtistsText(a), getArtistsText(b));
      } else if (sortField === "album") {
        cmp = compareLibraryText(a.album, b.album);
      } else if (sortField === "year") {
        cmp = (a.year || 0) - (b.year || 0);
      } else if (sortField === "format") {
        cmp = compareText(normalizeFormat(a.format), normalizeFormat(b.format));
      } else if (sortField === "quality") {
        cmp = getQualityScore(a) - getQualityScore(b);
      } else if (sortField === "seconds") {
        cmp = (a.seconds || 0) - (b.seconds || 0);
      } else if (sortField === "size") {
        cmp = (a.size || 0) - (b.size || 0);
      } else if (sortField === "added") {
        cmp = getAddedTimestamp(a.added) - getAddedTimestamp(b.added);
      }
      if (cmp !== 0) return cmp * factor;
      const tieArtist = compareLibraryText(getPrimaryArtist(a), getPrimaryArtist(b));
      if (tieArtist !== 0) return tieArtist;
      const tieAlbum = compareLibraryText(a.album, b.album);
      if (tieAlbum !== 0) return tieAlbum;
      const tieName = compareLibraryText(a.name, b.name);
      if (tieName !== 0) return tieName;
      return compareText(a.id, b.id);
    });
  }, [baseFilteredTracks, browseFilteredTracks, browseMode, groupBy, manage, selectedGroupKey, sortDir, sortField]);

  useEffect(() => {
    if (browseMode === "initial") {
      if (browseGroupKey) setBrowseGroupKey("");
      if (folderPath) setFolderPath("");
      return;
    }
    if (browseMode === "folder") {
      if (browseGroupKey) setBrowseGroupKey("");
      if (folderPath && !baseFilteredTracks.some(track => {
        const path = getFolderPath(track);
        return path === folderPath || path.startsWith(`${folderPath}/`);
      })) setFolderPath("");
      return;
    }
    if (folderPath) setFolderPath("");
    if (browseGroupKey && !browseCards.some(card => card.key === browseGroupKey)) {
      setBrowseGroupKey("");
    }
  }, [baseFilteredTracks, browseCards, browseGroupKey, browseMode, folderPath]);

  const browseInitialBuckets = useMemo<GroupBucket[]>(() => {
    if (browseMode !== "initial") return [];
    const map = new Map<string, GroupBucket>();
    for (let i = 0; i < displayTracks.length; i += 1) {
      const track = displayTracks[i];
      const key = getTrackInitial(track.name);
      const current = map.get(key);
      if (current) {
        current.count += 1;
        current.seconds += Math.max(0, track.seconds || 0);
        current.size += Math.max(0, track.size || 0);
      } else {
        map.set(key, {
          key,
          label: key,
          count: 1,
          seconds: Math.max(0, track.seconds || 0),
          size: Math.max(0, track.size || 0),
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => compareBrowseInitial(a.key, b.key));
  }, [browseMode, displayTracks]);

  const browseInitialNav = useMemo(() => {
    const counts = new Map(browseInitialBuckets.map(bucket => [bucket.key, bucket.count]));
    return BROWSE_INITIAL_ORDER.map(key => ({ key, count: counts.get(key) || 0 }));
  }, [browseInitialBuckets]);

  const filteredDuplicateGroups = useMemo<DuplicateGroup[]>(() => {
    if (viewMode !== "duplicates") return [];
    const allowedIds = new Set<string>();
    for (let i = 0; i < displayTracks.length; i += 1) {
      allowedIds.add(displayTracks[i].id);
    }
    return duplicateInfo.groups.filter((g) =>
      g.tracks.some((t) => allowedIds.has(t.id))
    );
  }, [displayTracks, duplicateInfo.groups, viewMode]);

  const totalPages = Math.max(1, Math.ceil(displayTracks.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);

  useEffect(() => {
    if (page !== safePage) {
      setPage(safePage);
    }
  }, [page, safePage]);

  useEffect(() => {
    setPage(1);
  }, [
    albumFilter,
    artistFilter,
    formatFilter,
    groupBy,
    matchFilter,
    missingFilters,
    pageSize,
    qualityFilter,
    search,
    searchScope,
    browseGroupKey,
    browseMode,
    selectedGroupKey,
    sortDir,
    sortField,
    viewMode,
  ]);

  const pagedTracks = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return displayTracks.slice(start, start + pageSize);
  }, [displayTracks, pageSize, safePage]);

  const compareGroup = useMemo(() => {
    if (!compareGroupKey) return null;
    return duplicateInfo.groupByKey.get(compareGroupKey) || null;
  }, [compareGroupKey, duplicateInfo.groupByKey]);

  const hasActiveFilters = Boolean(
    search.trim() ||
      searchScope !== "all" ||
      matchFilter !== "all" ||
      artistFilter ||
      albumFilter ||
      formatFilter ||
      qualityFilter ||
      browseGroupKey ||
      selectedGroupKey ||
      missingFilters.length > 0
  );

  const resetFilters = useCallback(() => {
    setSearch("");
    setSearchScope("all");
    setMatchFilter("all");
    setArtistFilter("");
    setAlbumFilter("");
    setFormatFilter("");
    setQualityFilter("");
    setBrowseGroupKey("");
    setFolderPath("");
    setSelectedGroupKey("");
    setMissingFilters([]);
  }, []);

  const toggleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setSortField(field);
        setSortDir(
          field === "added" ||
            field === "quality" ||
            field === "size" ||
            field === "year" ||
          field === "seconds"
            ? "desc"
            : "asc"
        );
      }
    },
    [sortField]
  );

  const toggleMissingKind = useCallback((kind: MissingKind) => {
    setMissingFilters((prev) =>
      prev.indexOf(kind) !== -1
        ? prev.filter((item) => item !== kind)
        : prev.concat(kind)
    );
  }, []);

  const renderSortIndicator = (field: SortField) => {
    if (sortField !== field) return null;
    return (
      <Text as="span" ml={1} color={accentText} fontWeight="bold">
        {sortDir === "asc" ? "↑" : "↓"}
      </Text>
    );
  };

  const handlePageChange = useCallback((nextPage: number) => {
    setPage(nextPage);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, []);

  const duplicateTrackCount = duplicateInfo.keyByTrackId.size;

  const groupFieldLabel =
    groupBy === "artist"
      ? "艺人"
      : groupBy === "album"
      ? "专辑"
      : groupBy === "format"
      ? "格式"
      : groupBy === "quality"
      ? "音质"
      : "";

  const [audit,setAudit] = useState(false);
  const [tool,setTool] = useState("");
  const [info,setInfo] = useState<Track|null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [first,setFirst] = useState(0);
  const [visible,setVisible] = useState(18);
  const rowHeight = 64;
  const alphabetRailRef = useRef<HTMLDivElement>(null);
  const alphabetDraggedRef = useRef(false);
  const alphabetDraggingStateRef = useRef(false);
  const [alphabetDragging, setAlphabetDragging] = useState(false);
  const [alphabetPointerY, setAlphabetPointerY] = useState<number | null>(null);
  const selectBrowseMode = useCallback((next: BrowseMode) => {
    setBrowseMode(next);
    setBrowseGroupKey("");
    setFolderPath("");
    setCollectionPopup(null);
    setActiveInitial("");
    setTool("");
    if (next === "initial") {
      setSortField("name");
      setSortDir("asc");
    } else if (next === "artist") {
      setSortField("artist");
      setSortDir("asc");
    } else if (next === "album") {
      setSortField("album");
      setSortDir("asc");
    } else {
      setSortField("name");
      setSortDir("asc");
    }
  }, []);
  const jumpToInitial = useCallback((initial: string, behavior: ScrollBehavior = "smooth") => {
    const index = displayTracks.findIndex((track) => getTrackInitial(track.name) === initial);
    if (index >= 0) {
      setActiveInitial(initial);
      viewport.current?.scrollTo({ top: index * rowHeight, behavior });
    }
  }, [displayTracks]);
  const updateAlphabetFromPointer = useCallback((clientY: number) => {
    const rail = alphabetRailRef.current;
    if (!rail) return;
    const rect = rail.getBoundingClientRect();
    const pointerY = Math.min(Math.max(0, clientY - rect.top), rect.height);
    const ratio = Math.min(0.999999, Math.max(0, pointerY / Math.max(1, rect.height)));
    const index = Math.min(BROWSE_INITIAL_ORDER.length - 1, Math.floor(ratio * BROWSE_INITIAL_ORDER.length));
    const initial = BROWSE_INITIAL_ORDER[index];
    setAlphabetPointerY(pointerY);
    setActiveInitial(initial);
    if (browseInitialNav[index]?.count) jumpToInitial(initial, "auto");
  }, [browseInitialNav, jumpToInitial]);
  const startAlphabetDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (browseMode !== "initial") return;
    event.preventDefault();
    alphabetDraggedRef.current = false;
    alphabetDraggingStateRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    setAlphabetDragging(true);
    updateAlphabetFromPointer(event.clientY);
  }, [browseMode, updateAlphabetFromPointer]);
  const moveAlphabetDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!alphabetDraggingStateRef.current) return;
    event.preventDefault();
    alphabetDraggedRef.current = true;
    updateAlphabetFromPointer(event.clientY);
  }, [updateAlphabetFromPointer]);
  const finishAlphabetDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    alphabetDraggingStateRef.current = false;
    setAlphabetDragging(false);
    setAlphabetPointerY(null);
  }, []);
  const ignoreDraggedAlphabetClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!alphabetDraggedRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    alphabetDraggedRef.current = false;
  }, []);
  useEffect(()=>{
    const el=viewport.current;
    if(!el)return;
    const observer=new ResizeObserver(()=>setVisible(Math.ceil(el.clientHeight/rowHeight)+10));
    observer.observe(el);
    return ()=>observer.disconnect();
  },[manage]);
  useEffect(()=>{
    if(viewport.current) viewport.current.scrollTop=0;
    setFirst(0);
  },[manage,search,searchScope,matchFilter,artistFilter,albumFilter,formatFilter,qualityFilter,browseMode,browseGroupKey,folderPath,sortField,sortDir]);
  const start=Math.min(first, Math.max(0,displayTracks.length-visible));
  useEffect(() => {
    const visibleTracks = displayTracks.slice(start, start + Math.min(visible, 8));
    void Promise.all(visibleTracks.map(track => loadCloudMetadata(track)));
  }, [displayTracks, loadCloudMetadata, start, visible]);
  const filtered=Boolean(searchScope!=="all"||matchFilter!=="all"||artistFilter||albumFilter||formatFilter||qualityFilter);
  const leaveManagement=()=>{
    setManage(false);setViewMode("all");setGroupBy("none");setSelectedGroupKey("");setMissingFilters([]);
  };
  const openMatchedSong = useCallback(async (track: Track, trigger?: HTMLElement) => {
    const metadata = cloudMetadataRef.current.get(track.id) || await loadCloudMetadata(track);
    const id = metadata?.id || track.cloudId;
    if (id) openSong(id, metadata, trigger);
    else {
      setInfo(track);
      toast({ title: "这首歌暂未找到可靠的网易云匹配", description: "仍可使用本地播放和本地标签。", status: "info", duration: 2600 });
    }
  }, [loadCloudMetadata, toast]);
  const openMatchedCatalog = useCallback(async (track: Track, kind: "artist" | "album", fallbackName: string) => {
    const metadata = cloudMetadataRef.current.get(track.id) || await loadCloudMetadata(track);
    if (!metadata) {
      toast({ title: "网易云资料暂时不可用", status: "warning", duration: 2200 });
      return;
    }
    if (kind === "album" && metadata.albumId && metadata.album) {
      openCatalog({ kind, id: metadata.albumId, name: metadata.album });
      return;
    }
    const artist = metadata.artistRefs?.find(item => item.name === getPrimaryArtist(track)) || metadata.artistRefs?.[0];
    if (kind === "artist" && artist) {
      openCatalog({ kind, id: artist.id, name: artist.name });
      return;
    }
    toast({ title: `${fallbackName}的网易云入口暂不可用`, status: "info", duration: 2200 });
  }, [loadCloudMetadata, toast]);
  const cloudArtistCover = useCallback((card: BrowseCardModel) => {
    const matchedTrack = card.tracks.find(track => cloudMetadataRef.current.has(track.id)) || card.tracks[0];
    const metadata = matchedTrack ? cloudMetadataRef.current.get(matchedTrack.id) : undefined;
    const artist = metadata?.artistRefs?.find(item => item.name === card.label) || metadata?.artistRefs?.[0];
    return artist ? artistCoverUrls[artist.id] : undefined;
  }, [artistCoverUrls]);
  const cloudCoverUrlsFor = useCallback((card: BrowseCardModel) => {
    const result: Record<string, string> = {};
    for (const track of card.tracks) {
      const coverUrl = cloudMetadataRef.current.get(track.id)?.coverUrl;
      if (coverUrl) result[track.id] = coverUrl;
    }
    return result;
  }, [refreshCloudMetadata]);
  const renderTrack = (track: Track, index: number, positioned: boolean, total = displayTracks.length) => {
    const tier=getQualityTier(track);
    const matched = cloudMetadataRef.current.get(track.id);
    const cloudId = matched?.id || track.cloudId;
    const shownName = matched?.name || track.name;
    const shownArtists = matched?.artists?.length ? matched.artists.join(" / ") : getArtistsText(track);
    const shownAlbum = matched?.album || track.album;
    return <div className={`library-track${positioned ? "" : " library-track-static"}`} role="listitem" key={track.id} aria-posinset={index+1} aria-setsize={total}
      style={positioned ? {top:index*rowHeight,height:rowHeight} : undefined} onContextMenu={shared?undefined:event=>{event.preventDefault();setInfo(track)}}>
      <TrackCover key={track.id} id={track.id} name={track.name} hasCover={track.hasCover} cloudCoverUrl={cloudMetadataRef.current.get(track.id)?.coverUrl} boxSize="46px"/>
      <Box className="library-name">
        <button className="library-title" title={shownName} disabled={shared} onClick={event=>void openMatchedSong(track,event.currentTarget)}>
          <strong>{shownName}</strong>
        </button>
        <span className="library-meta-line">
          {cloudId && shownArtists ? <button type="button" className="library-meta-link" title={`查看歌手 ${shownArtists}`} onClick={()=>void openMatchedCatalog(track,"artist",shownArtists)}>{shownArtists}</button> : shownArtists}
          {shownAlbum ? <>{" · "}{cloudId ? <button type="button" className="library-meta-link" title={`查看专辑 ${shownAlbum}`} onClick={()=>void openMatchedCatalog(track,"album",shownAlbum)}>{shownAlbum}</button> : shownAlbum}</> : null}
        </span>
      </Box>
      <span className="spec-hint" title={formatSpecLine(track)}>{QUALITY_META[tier].shortLabel}</span>
      <span>{formatDuration(track.seconds)}</span>
      {shared?<span aria-hidden="true"/>:<Box className="library-more-actions">
        {cloudId && <FavoriteSongButton id={cloudId} name={shownName}/>}<button title="文件详情与标签编辑" className="file-more" aria-label={"文件详情 "+track.name} onClick={()=>setInfo(track)}>•••</button>
      </Box>}
      <LibraryAdd id={track.id} name={track.name} busy={playingId===track.id} add={()=>void handlePlay(track)}/>
    </div>;
  };
  const showBrowseTracks = browseMode === "folder";
  const folderPopupTrail = collectionPopup?.mode === "folder" ? collectionPopup.trail : [];
  const folderPopupCurrent = folderPopupTrail.at(-1);
  const folderPopupCards = useMemo(
    () => folderPopupCurrent ? buildFolderBrowseCards(baseFilteredTracks, folderPopupCurrent.key) : [],
    [baseFilteredTracks, folderPopupCurrent?.key],
  );
  const popupCard = collectionPopup?.mode === "folder"
    ? folderPopupCurrent
    : collectionPopup?.card;
  const popupTracks = collectionPopup?.mode === "folder"
    ? baseFilteredTracks.filter(track => getFolderPath(track) === folderPopupCurrent?.key)
    : popupCard?.tracks || [];
  const openBrowseCard = useCallback((card: BrowseCardModel) => {
    if (browseMode === "folder") {
      setFolderPath(card.key);
      setCollectionPopup(null);
    }
    else if (browseMode === "artist" || browseMode === "album") {
      const track = card.tracks[0];
      if (track) void openMatchedCatalog(track, browseMode, card.label);
    }
  }, [browseMode, openMatchedCatalog]);

  return (
    <Box
      h="100%"
      className={manage?"mp-library management":"mp-library browse-library"} minH="0"
      display="flex"
      flexDirection="column"
      overflowY={browseMode === "folder" ? "auto" : "hidden"}
      overflowX="hidden"
      bg={surfaceBg}
      borderWidth="1px"
      borderColor={panelBorder}
      borderRadius="lg"
    >
      {!manage ? <>
        {audit&&<RecordingCheck tracks={tracks} scanning={scanning} back={()=>setAudit(false)}
          render={track=><div className="check-file" key={track.id}>
            <TrackCover id={track.id} name={track.name} hasCover={track.hasCover} boxSize="43px"/>
            <button type="button" className="library-name" title="文件详情与标签" onClick={()=>setInfo(track)}>
              <strong title={track.name}>{track.name}</strong>
              <span>{getArtistsText(track)}{track.album ? " · "+track.album : ""}</span>
            </button>
            <LibraryAdd id={track.id} name={track.name} busy={playingId===track.id} add={()=>void handlePlay(track)}/>
            <span className="check-spec">{track.format.toUpperCase()} · {formatSpecLine(track)} · {formatDuration(track.seconds)} · {formatSize(track.size)}</span>
          </div>}/>}
        <div style={{display:audit?"none":"contents"}}>
        <Flex className="library-actions" gap={2} align="center" wrap="wrap">
          {shared && <Button size="sm" variant="ghost" onClick={()=>void fetchLibrary()} isLoading={refreshing}>刷新</Button>}
          <Input flex="1" minW="145px" size="md" placeholder={shared?"搜索共享歌曲、歌手或专辑":"搜索本地歌曲、歌手或专辑"} aria-label={shared?"搜索共享曲库":"搜索本地音乐"} value={search} onChange={e=>setSearch(e.target.value)}/>
          <Select size="sm" w="110px" aria-label="搜索范围" value={searchScope} onChange={e=>setSearchScope(e.target.value as SearchScope)}>
            <option value="all">搜全部字段</option>
            <option value="name">只搜曲名</option>
            <option value="artist">只搜艺人</option>
            <option value="album">只搜专辑</option>
          </Select>
          {!shared && <Select size="sm" w="118px" aria-label="网易云匹配状态" value={matchFilter} onChange={e=>setMatchFilter(e.target.value as MatchFilter)}>
            <option value="all">全部版本</option>
            <option value="matched">已匹配网易云</option>
            <option value="unmatched">待匹配网易云</option>
          </Select>}
          <Text fontSize="sm" color="var(--win-muted)">{displayTracks.length.toLocaleString()} 首</Text>
          {(shared?["筛选","排序"]:["筛选","排序","更多"]).map(name=><Button key={name} size="sm" variant="ghost" aria-expanded={tool===name} aria-label={name} onClick={()=>setTool(tool===name?"":name)}>{name==="更多"?"•••":name}{name==="筛选"&&filtered?" •":""}</Button>)}
        </Flex>
        {tool && <Flex align="center" gap={2} wrap="wrap" className="library-tools">
          {tool==="筛选" && <>
          <Select
            size="xs"
            w="132px"
            placeholder="全部艺人"
            value={artistFilter}
            onChange={(e) => setArtistFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.artists.map((artist) => (
              <option key={artist} value={artist}>
                {artist}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="142px"
            placeholder="全部专辑"
            value={albumFilter}
            onChange={(e) => setAlbumFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.albums.map((album) => (
              <option key={album} value={album}>
                {album}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="104px"
            placeholder="全部格式"
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.formats.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="116px"
            placeholder="全部音质"
            value={qualityFilter}
            onChange={(e) => setQualityFilter(e.target.value as "" | QualityTier)}
            borderRadius="md"
          >
            {QUALITY_ORDER.map((tier) => (
              <option key={tier} value={tier}>
                {QUALITY_META[tier].label}
              </option>
            ))}
          </Select>
          {!shared && <Select
            size="xs"
            w="132px"
            placeholder="全部版本"
            value={matchFilter === "all" ? "" : matchFilter}
            onChange={(e) => setMatchFilter((e.target.value || "all") as MatchFilter)}
            borderRadius="md"
          >
            <option value="matched">已匹配网易云</option>
            <option value="unmatched">待匹配网易云</option>
          </Select>}
            <Button size="xs" variant="ghost" onClick={resetFilters}>重置</Button>
          </>}
          {tool==="排序" && <>
            <Select size="sm" w="150px" aria-label="排序依据" value={sortField} onChange={e=>setSortField(e.target.value as SortField)}>
              {!shared&&<option value="smart">智能：艺人 / 专辑 / 曲名</option>}
              {!shared&&<option value="added">入库时间</option>}
              <option value="name">曲名</option>
              <option value="artist">艺人</option>
              <option value="album">专辑</option>
              {!shared&&<option value="year">年份</option>}
              <option value="format">格式</option>
              <option value="quality">音质</option>
              <option value="seconds">时长</option>
              {!shared&&<option value="size">体积</option>}

            </Select>
            <Button size="sm" variant="ghost" onClick={()=>toggleSort(sortField)}>{sortDir==="desc"?"↓ 降序":"↑ 升序"}</Button>
          </>}
          {!shared && tool==="更多" && <>
            <Switch aria-label="启用本地库" size="sm" isChecked={localEnabled} isDisabled={!localReady||localUpdating||localUnavailable} onChange={e=>void handleToggleLocal(e.target.checked)}/>
            <Text fontSize="sm" mr="auto">本地音源优先</Text>
            <Button size="sm" variant="ghost" onClick={()=>void fetchLibrary()} isLoading={refreshing}>刷新</Button>
            <Button size="sm" variant="ghost" onClick={()=>void handleScan()} isLoading={scanTriggering||scanning}>扫描曲库</Button>
            <Button size="sm" variant="ghost" onClick={()=>setAudit(true)}>录音比对</Button>
            <Button size="sm" onClick={()=>{setManage(true);setTool("")}}>曲库管理</Button>
            {completion?.enabled && <Flex w="full" align="center" justify="space-between" gap={2}>
              <Text color="var(--win-muted)" fontSize="xs" role="status">
                网易云已匹配 {completed} 首 · 匹配与补全资料保存在本地，不改原文件
                {completion.running ? ` · 补全中 ${completion.done}/${completion.total}` :
                  completion.total>0 ? ` · 上次补全 ${completion.updated} 首${completion.failed ? "，请求失败 "+completion.failed+" 首":""}` : ""}
              </Text>
              <Button size="sm" variant="ghost" isDisabled={completion.running||scanning} onClick={()=>void retryMissing()}>重试缺失项</Button>
            </Flex>}
          </>}
        </Flex>}
        <Flex
          className="library-browse-tabs"
          role="tablist"
          aria-label="本地库浏览方式"
          gap={1.5}
          px={1}
          pb={2}
          overflowX="auto"
          flexShrink={0}
        >
          {([
            ["initial", "首字母"],
            ["artist", "歌手"],
            ["album", "专辑"],
            ...(!shared ? [["folder", "文件夹"]] : []),
          ] as [BrowseMode, string][]).map(([mode, label]) => (
            <Button
              key={mode}
              size="xs"
              flexShrink={0}
              role="tab"
              aria-selected={browseMode === mode}
              variant={browseMode === mode ? "solid" : "ghost"}
              colorScheme={browseMode === mode ? "teal" : undefined}
              onClick={() => selectBrowseMode(mode)}
            >
              {label}
            </Button>
          ))}
          <Text fontSize="xs" color="var(--win-muted)" alignSelf="center" ml={1} whiteSpace="nowrap">
            {browseMode === "initial" ? "按曲名拼音首字母浏览" : browseMode === "artist" ? "按歌手封面浏览" : browseMode === "album" ? "按专辑封面浏览" : "按文件夹层级浏览"}
          </Text>
        </Flex>
        {libraryError && <Text role="alert">{libraryError}</Text>}
        {scanning && <Progress size="xs" isIndeterminate/>}
        <Flex flex={browseMode === "folder" ? "none" : "1"} minH={browseMode === "folder" ? "auto" : "0"} minW="0" direction="column" position="relative">
          {browseMode !== "initial" && <Box className="library-collection-panel" flex={browseMode === "folder" ? "none" : "1 1 auto"} minH="0" maxH={browseMode === "folder" ? undefined : undefined} overflowY={browseMode === "folder" ? "visible" : "auto"} px={{ base: 2, md: 3 }} py={2}>
            {browseMode === "folder" && folderPath && <Flex className="library-folder-breadcrumb" align="center" gap={1} mb={2} wrap="wrap">
              {folderPath.split("/").filter(Boolean).map((part, index, parts) => {
                const path = parts.slice(0, index + 1).join("/");
                return <Button key={path} size="xs" variant={index === parts.length - 1 ? "solid" : "ghost"} colorScheme={index === parts.length - 1 ? "teal" : undefined} onClick={() => setFolderPath(path)}>{index > 0 ? "› " : ""}{part}</Button>;
              })}
              <Button size="xs" variant="ghost" ml="auto" onClick={() => setFolderPath(folderPath.split("/").filter(Boolean).slice(0, -1).join("/"))}>‹ 上一级</Button>
            </Flex>}
            {browseCards.length > 0 ? <SimpleGrid className="library-browse-grid" columns={{ base: 3, sm: 4, md: 5, lg: 6 }} spacing={{ base: 2, md: 3 }}>
              {browseCards.map(card => <LibraryBrowseCard
                key={card.key}
                card={card}
                active={browseMode === "folder" && card.key === folderPath}
                cloudCoverUrl={browseMode === "artist" ? cloudArtistCover(card) : undefined}
                cloudCoverUrls={cloudCoverUrlsFor(card)}
                onClick={() => openBrowseCard(card)}
              />)}
            </SimpleGrid> : <Text className="library-collection-empty" textAlign="center" py={5} fontSize="sm" color="var(--win-muted)">
              {browseMode === "folder" ? "当前文件夹没有下一级目录" : "没有可显示的分组"}
            </Text>}
          </Box>}
          {(browseMode === "initial" || showBrowseTracks) && <Box className="library-list-stage" flex={browseMode === "folder" ? "none" : "1"} minH={browseMode === "folder" ? "auto" : "0"} position="relative">
            <div role="list" aria-label="本地曲目" className={`soft-scroll library-scroll${browseMode === "folder" ? " folder-unified-scroll" : ""}`} ref={viewport}
              onScroll={e=>{
                const next = Math.max(0,Math.floor(e.currentTarget.scrollTop/rowHeight)-5);
                setFirst(next);
                if (browseMode === "initial") {
                  const current = displayTracks[Math.min(displayTracks.length - 1, Math.floor(e.currentTarget.scrollTop / rowHeight))];
                  if (current) setActiveInitial(getTrackInitial(current.name));
                }
              }}>
              {displayTracks.length===0 && (browseMode === "initial" || showBrowseTracks) && <Text textAlign="center" py={12}>{loading?"正在读取曲库…":hasActiveFilters?"没有匹配的歌曲":shared?"共享曲库暂时没有歌曲":"曲库暂无歌曲，可从更多菜单扫描"}</Text>}
              {browseMode === "initial" ? <div style={{height:displayTracks.length*rowHeight,position:"relative"}}>
                {displayTracks.slice(start,start+visible).map((track,i)=>renderTrack(track,start+i,true))}
              </div> : showBrowseTracks ? <Box className="library-static-track-list">
                {displayTracks.map((track,index)=>renderTrack(track,index,false))}
              </Box> : null}
            </div>
            {browseMode === "initial" && <Box
              ref={alphabetRailRef}
              className="library-alphabet-rail"
              data-dragging={alphabetDragging || undefined}
              role="navigation"
              aria-label="首字母快速滚动"
              onPointerDown={startAlphabetDrag}
              onPointerMove={moveAlphabetDrag}
              onPointerUp={finishAlphabetDrag}
              onPointerCancel={finishAlphabetDrag}
              onLostPointerCapture={finishAlphabetDrag}
              onClick={ignoreDraggedAlphabetClick}
              style={alphabetPointerY === null ? undefined : {"--alphabet-pointer-y": `${alphabetPointerY}px`} as React.CSSProperties}
            >
              {browseInitialNav.map(item => <Button
                key={item.key}
                size="xs"
                variant={activeInitial === item.key ? "solid" : "ghost"}
                colorScheme={activeInitial === item.key ? "teal" : undefined}
                data-active={activeInitial === item.key || undefined}
                data-empty={!item.count || undefined}
                aria-disabled={!item.count || undefined}
                aria-label={`跳转到 ${item.key}${item.count ? `，${item.count} 首` : "，没有歌曲"}`}
                title={item.count ? `${item.key} · ${item.count} 首` : `${item.key} · 没有歌曲`}
                onClick={() => { if (item.count) jumpToInitial(item.key); }}
              >{item.key}</Button>)}
              {alphabetDragging && activeInitial && <Box className="library-alphabet-bubble" aria-live="polite">{activeInitial}</Box>}
            </Box>}
          </Box>}
        </Flex>
        </div>
        <Modal isOpen={!!info} onClose={()=>setInfo(null)} isCentered scrollBehavior="inside">
          <ModalOverlay zIndex={1550}/><ModalContent containerProps={{zIndex:1551}} className="party-subwindow"><ModalHeader>文件详情</ModalHeader><ModalCloseButton/>
            {info && <><ModalBody><VStack align="start" spacing={2}>
              <HStack spacing={4}>
                <TrackCover id={info.id} name={info.name} hasCover={info.hasCover} boxSize="72px"/>
                <Box><Text fontWeight="bold">{info.name}</Text><Text>{getArtistsText(info)}</Text></Box>
              </HStack>
              <Text fontSize="sm">{info.hasCover?"已有封面":"缺少封面"} · {info.hasLyrics?"已有歌词":"暂无歌词"}{info.cloudId?" · 已匹配网易云":""}</Text>
              <Text>{info.album || "未知专辑"} · {info.year||"未知年份"}</Text>
              <Text>{info.format} · {formatSpecLine(info)} · {formatSize(info.size)}</Text>
              <Text>入库于 {formatAdded(info.added)} · {formatDuration(info.seconds)}</Text>
              {(!info.hasCover||!info.hasLyrics||!info.album) && <ChooseEdition key={info.id} track={info} refresh={updated=>{
                setInfo(updated);void fetchLibrary({silent:true});toast({title:"曲库资料已补全，原文件未改动",status:"success"});
              }}/>}
            </VStack></ModalBody>
            <ModalFooter><Button onClick={()=>{openEditModal(info)}}>编辑信息</Button></ModalFooter></>}
          </ModalContent>
        </Modal>
        <Modal isOpen={Boolean(collectionPopup)} onClose={()=>setCollectionPopup(null)} isCentered size="4xl" scrollBehavior="inside">
          <ModalOverlay />
          <ModalContent containerProps={{zIndex:1551}} className="catalog-modal record-window" mx={{ base: 2, md: 6 }} my={4} h="min(88dvh, 920px)" maxH="calc(100dvh - 32px)" borderRadius="24px" overflow="hidden">
            <ModalHeader flexShrink={0} borderBottom="1px solid var(--line)" py={4} pr={14}>
              {collectionPopup?.mode === "artist" ? "歌手主页" : collectionPopup?.mode === "folder" ? "文件夹" : "专辑详情"}
            </ModalHeader>
            <ModalCloseButton />
            {collectionPopup && popupCard && <ModalBody p={0} overflowY="auto" className="soft-scroll">
              <Box className="catalog-page" data-kind={collectionPopup.mode === "artist" ? "artist" : "album"} p={{ base: 4, md: 7 }}>
                <Flex className="catalog-hero" gap={{ base: 4, md: 6 }} align="center">
                  <Box className="sleeve" flexShrink={0} w={{ base: "104px", md: "168px" }} aspectRatio={1}>
                    <Box className="catalog-hero-art" w="full" h="full" borderRadius={collectionPopup.mode === "artist" ? "50%" : "18px"} overflow="hidden">
                    <LibraryBrowseCover
                      card={popupCard}
                      cloudCoverUrl={collectionPopup.mode === "artist" ? cloudArtistCover(popupCard) : undefined}
                      cloudCoverUrls={cloudCoverUrlsFor(popupCard)}
                    />
                    </Box>
                  </Box>
                  <Box minW={0}>
                    <Text as="h2" fontSize={{ base: "22px", md: "32px" }} fontWeight="700" lineHeight="1.24" overflowWrap="anywhere">{popupCard.label}</Text>
                    <Text fontSize="sm" color="gray.500" mt={3} noOfLines={2}>
                      {collectionPopup.mode === "folder" ? `${popupCard.count} 首歌曲` : `${popupCard.subtitle || "未知艺人"} · ${popupCard.count} 首歌曲`}
                    </Text>
                  </Box>
                </Flex>
                {collectionPopup.mode === "folder" && <Flex className="library-folder-breadcrumb" align="center" gap={1} mt={6} wrap="wrap">
                  {folderPopupTrail.map((folder, index) => <Button
                    key={folder.key}
                    size="xs"
                    variant={index === folderPopupTrail.length - 1 ? "solid" : "ghost"}
                    colorScheme={index === folderPopupTrail.length - 1 ? "teal" : undefined}
                    onClick={() => setCollectionPopup({ mode: "folder", trail: folderPopupTrail.slice(0, index + 1) })}
                  >{index === 0 ? folder.label : `› ${folder.label}`}</Button>)}
                  {folderPopupTrail.length > 1 && <Button size="xs" variant="ghost" ml="auto" onClick={() => setCollectionPopup({ mode: "folder", trail: folderPopupTrail.slice(0, -1) })}>‹ 上一级</Button>}
                </Flex>}
                {collectionPopup.mode === "folder" && folderPopupCards.length > 0 && <Box mt={6}>
                  <Text fontSize="md" fontWeight="700" mb={2}>子文件夹</Text>
                  <SimpleGrid className="library-browse-grid" columns={{ base: 3, sm: 4, md: 5 }} spacing={{ base: 2, md: 3 }}>
                    {folderPopupCards.map(card => <LibraryBrowseCard
                      key={card.key}
                      card={card}
                      active={false}
                      cloudCoverUrls={cloudCoverUrlsFor(card)}
                      onClick={() => setCollectionPopup({ mode: "folder", trail: [...folderPopupTrail, card] })}
                    />)}
                  </SimpleGrid>
                </Box>}
                <Box className="track-section" mt={7}>
                  <Text fontSize="md" fontWeight="700" mb={2}>{collectionPopup.mode === "folder" ? "当前文件夹歌曲" : "全部歌曲"}</Text>
                  {popupTracks.length > 0
                    ? <Box>{popupTracks.map((track, index) => renderTrack(track, index, false, popupTracks.length))}</Box>
                    : <Text color="var(--win-muted)" py={5}>{collectionPopup.mode === "folder" ? "当前文件夹没有直接歌曲" : "暂无歌曲"}</Text>}
                </Box>
              </Box>
            </ModalBody>}
          </ModalContent>
        </Modal>
      </> : <>
        <Button size="sm" variant="ghost" alignSelf="start" flexShrink={0} onClick={leaveManagement}>‹ 返回曲库</Button>
      {/* 顶部标题与全局控制 */}
      <Box
        px={3}
        py={2.5}
        borderBottomWidth="1px"
        borderColor={softBorder}
        bg={subtleBg}
        flexShrink={0}
      >
        <Flex
          align="center"
          justify="space-between"
          gap={2}
          wrap="wrap"
        >
          <VStack align="start" spacing={0.5} minW={0}>
            <HStack spacing={2} wrap="wrap">
              <Text fontSize="sm" fontWeight="semibold" letterSpacing="0.01em">
                本地曲库
              </Text>
              {scanning && (
                <Badge
                  colorScheme="teal"
                  variant="subtle"
                  fontSize="10px"
                  px={2}
                  py={0.5}
                  borderRadius="full"
                  display="inline-flex"
                  alignItems="center"
                  gap={1}
                >
                  <Spinner size="xs" />
                  扫描中
                </Badge>
              )}
              <Text fontSize="xs" color={mutedText} >
                {tracks.length} 首 · {facetOptions.artists.length} 艺人 ·{" "}
                {facetOptions.albums.length} 专辑 ·{" "}
                {formatTotalDuration(facetOptions.totalSeconds)} ·{" "}
                {formatSize(facetOptions.totalSize)}
              </Text>
            </HStack>
          </VStack>

          <HStack spacing={2} wrap="wrap">
            <Tooltip
              label={
                localUnavailable
                  ? "暂无法读取本地曲库偏好设置"
                  : "控制房主本地曲库是否参与房内点播"
              }
              hasArrow
              openDelay={300}
            >
              <HStack
                spacing={1.5}
                px={2}
                py={1}
                borderWidth="1px"
                borderColor={softBorder}
                borderRadius="md"
                bg={surfaceBg}
              >
                <Text fontSize="xs" color={mutedText} userSelect="none">
                  启用本地库
                </Text>
                <Switch
                  size="sm"
                  colorScheme="teal"
                  isChecked={localEnabled}
                  isDisabled={!localReady || localUpdating || localUnavailable}
                  onChange={(e) => void handleToggleLocal(e.target.checked)}
                />
              </HStack>
            </Tooltip>

            <Button
              size="xs"
              variant="outline"
              isLoading={refreshing}
              loadingText="刷新中"
              onClick={() => void fetchLibrary()}
            >
              刷新
            </Button>

            <Button
              size="xs"
              colorScheme="teal"
              isLoading={scanTriggering || scanning}
              loadingText={scanning ? "扫描中" : "启动中"}
              onClick={() => void handleScan()}
            >
              扫描曲库
            </Button>
          </HStack>
        </Flex>

        {scanning && (
          <Progress
            mt={2}
            size="xs"
            colorScheme="teal"
            isIndeterminate
            borderRadius="full"
          />
        )}

        {libraryError && (
          <Alert status="warning" mt={2} py={1.5} px={2.5} borderRadius="md">
            <AlertIcon boxSize="14px" />
            <AlertDescription fontSize="xs" flex="1">
              {libraryError}
            </AlertDescription>
            <Button
              size="xs"
              variant="ghost"
              colorScheme="orange"
              onClick={() => void fetchLibrary()}
            >
              重试
            </Button>
          </Alert>
        )}
      </Box>

      {/* 视图切换与筛选工具栏 */}
      <Box
        px={3}
        py={2}
        borderBottomWidth="1px"
        borderColor={softBorder}
        flexShrink={0}
      >
        <Flex gap={2} wrap="wrap" align="center" mb={2}>
          <ButtonGroup size="xs" isAttached variant="outline">
            <Button
              colorScheme={viewMode === "all" ? "teal" : "gray"}
              variant={viewMode === "all" ? "solid" : "outline"}
              onClick={() => setViewMode("all")}
            >
              曲目列表 ({tracks.length})
            </Button>
            <Button
              colorScheme={viewMode === "duplicates" ? "orange" : "gray"}
              variant={viewMode === "duplicates" ? "solid" : "outline"}
              onClick={() => setViewMode("duplicates")}
            >
              重复对比 ({duplicateInfo.groups.length} 组)
            </Button>
            <Button
              colorScheme={viewMode === "missing" ? "yellow" : "gray"}
              variant={viewMode === "missing" ? "solid" : "outline"}
              onClick={() => setViewMode("missing")}
            >
              信息缺失 ({facetOptions.missingTrackCount})
            </Button>
          </ButtonGroup>

          <Box position="relative" flex="1" minW="180px" maxW="340px">
            <Input
              size="xs"
              placeholder="搜索曲名、艺人或专辑…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              pr={search ? "44px" : undefined}
              borderRadius="md"
            />
            {search && (
              <Button
                position="absolute"
                right="2px"
                top="50%"
                transform="translateY(-50%)"
                size="xs"
                variant="ghost"
                h="18px"
                minW="auto"
                px={1.5}
                fontSize="10px"
                onClick={() => setSearch("")}
              >
                清除
              </Button>
            )}
          </Box>

          <HStack spacing={1.5} ml={{ base: 0, md: "auto" }} wrap="wrap">
            <Select
              size="xs"
              w="118px"
              value={groupBy}
              onChange={(e) => {
                setGroupBy(e.target.value as GroupField);
                setSelectedGroupKey("");
              }}
              borderRadius="md"
            >
              <option value="none">分组：不分组</option>
              <option value="artist">分组：艺人</option>
              <option value="album">分组：专辑</option>
              <option value="format">分组：格式</option>
              <option value="quality">分组：音质</option>
            </Select>

            <Select
              size="xs"
              w="116px"
              value={sortField}
              onChange={(e) => setSortField(e.target.value as SortField)}
              borderRadius="md"
            >
              <option value="smart">排序：智能（艺人 / 专辑 / 曲名）</option>
              <option value="added">排序：入库时间</option>
              <option value="name">排序：曲名</option>
              <option value="artist">排序：艺人</option>
              <option value="album">排序：专辑</option>
              <option value="year">排序：年份</option>
              <option value="format">排序：格式</option>
              <option value="quality">排序：音质</option>
              <option value="seconds">排序：时长</option>
              <option value="size">排序：体积</option>
            </Select>

            <Button
              size="xs"
              variant="outline"
              px={2}
              onClick={() => setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))}
              title={sortDir === "asc" ? "当前升序，点击切换降序" : "当前降序，点击切换升序"}
            >
              {sortDir === "asc" ? "升序 ↑" : "降序 ↓"}
            </Button>
          </HStack>
        </Flex>

        <Flex gap={2} wrap="wrap" align="center">
          <Select
            size="xs"
            w="132px"
            placeholder="全部艺人"
            value={artistFilter}
            onChange={(e) => setArtistFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.artists.map((artist) => (
              <option key={artist} value={artist}>
                {artist}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="142px"
            placeholder="全部专辑"
            value={albumFilter}
            onChange={(e) => setAlbumFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.albums.map((album) => (
              <option key={album} value={album}>
                {album}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="104px"
            placeholder="全部格式"
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
            borderRadius="md"
          >
            {facetOptions.formats.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </Select>

          <Select
            size="xs"
            w="116px"
            placeholder="全部音质"
            value={qualityFilter}
            onChange={(e) => setQualityFilter(e.target.value as "" | QualityTier)}
            borderRadius="md"
          >
            {QUALITY_ORDER.map((tier) => (
              <option key={tier} value={tier}>
                {QUALITY_META[tier].label}
              </option>
            ))}
          </Select>

          {!shared && <Select
            size="xs"
            w="132px"
            placeholder="全部版本"
            value={matchFilter === "all" ? "" : matchFilter}
            onChange={(e) => setMatchFilter((e.target.value || "all") as MatchFilter)}
            borderRadius="md"
          >
            <option value="matched">已匹配网易云</option>
            <option value="unmatched">待匹配网易云</option>
          </Select>}

          {hasActiveFilters && (
            <Button size="xs" variant="ghost" colorScheme="teal" onClick={resetFilters}>
              重置筛选
            </Button>
          )}

          <Text
            fontSize="11px"
            color={mutedText}
            ml="auto"

          >
            {viewMode === "duplicates"
              ? `匹配 ${filteredDuplicateGroups.length} 组 · 共 ${duplicateTrackCount} 首重复曲目`
              : `匹配 ${displayTracks.length} / ${tracks.length} 首`}
          </Text>
        </Flex>

        {viewMode === "missing" && (
          <Wrap spacing={2} mt={2} pt={2} borderTopWidth="1px" borderColor={softBorder}>
            {MISSING_KINDS.map((kind) => (
              <WrapItem key={kind}>
                <Checkbox
                  size="sm"
                  colorScheme="yellow"
                  isChecked={missingFilters.indexOf(kind) !== -1}
                  onChange={() => toggleMissingKind(kind)}
                >
                  <Text fontSize="xs" >
                    {MISSING_META[kind].label} ({facetOptions.missingCounts[kind]})
                  </Text>
                </Checkbox>
              </WrapItem>
            ))}
          </Wrap>
        )}
      </Box>

      {/* 主内容区域（可滚动） */}
      <Flex flex="1" minH="0" overflow="hidden" direction={{ base: "column", md: "row" }}>
        {groupBy !== "none" && viewMode !== "duplicates" && (
          <Box
            w={{ base: "100%", md: "204px" }}
            maxH={{ base: "136px", md: "100%" }}
            flexShrink={0}
            borderRightWidth={{ base: 0, md: "1px" }}
            borderBottomWidth={{ base: "1px", md: 0 }}
            borderColor={softBorder}
            overflowY="auto"
            bg={subtleBg}
            p={2}
            sx={{
              "&::-webkit-scrollbar": { width: "6px" },
              "&::-webkit-scrollbar-thumb": {
                background: "rgba(128,128,128,0.28)",
                borderRadius: "3px",
              },
            }}
          >
            <Text fontSize="11px" fontWeight="semibold" color={mutedText} px={2} mb={1.5}>
              按{groupFieldLabel}分组 ({groupBuckets.length})
            </Text>
            <VStack align="stretch" spacing={0.5}>
              <Flex
                as="button"
                type="button"
                align="center"
                justify="space-between"
                px={2}
                py={1.5}
                borderRadius="md"
                fontSize="xs"
                bg={!selectedGroupKey ? activeGroupBg : "transparent"}
                color={!selectedGroupKey ? activeGroupColor : undefined}
                fontWeight={!selectedGroupKey ? "semibold" : "normal"}
                _hover={{ bg: !selectedGroupKey ? activeGroupBg : rowHoverBg }}
                onClick={() => setSelectedGroupKey("")}
              >
                <Text noOfLines={1}>全部{groupFieldLabel}</Text>
                <Text fontSize="10px" opacity={0.75} >
                  {baseFilteredTracks.length}
                </Text>
              </Flex>

              {groupBuckets.map((bucket) => {
                const active = selectedGroupKey === bucket.key;
                return (
                  <Tooltip
                    key={bucket.key}
                    label={`${bucket.label} · ${bucket.count} 首 · ${formatTotalDuration(
                      bucket.seconds
                    )} · ${formatSize(bucket.size)}`}
                    placement="right"
                    openDelay={350}
                  >
                    <Flex
                      as="button"
                      type="button"
                      align="center"
                      justify="space-between"
                      px={2}
                      py={1.5}
                      borderRadius="md"
                      fontSize="xs"
                      textAlign="left"
                      bg={active ? activeGroupBg : "transparent"}
                      color={active ? activeGroupColor : undefined}
                      fontWeight={active ? "semibold" : "normal"}
                      _hover={{ bg: active ? activeGroupBg : rowHoverBg }}
                      onClick={() => setSelectedGroupKey(bucket.key)}
                    >
                      <Text noOfLines={1} flex="1" minW={0} mr={2}>
                        {bucket.label}
                      </Text>
                      <Text
                        fontSize="10px"
                        opacity={0.75}

                        flexShrink={0}
                      >
                        {bucket.count}
                      </Text>
                    </Flex>
                  </Tooltip>
                );
              })}
            </VStack>
          </Box>
        )}

        <Box
          ref={scrollContainerRef}
          flex="1"
          minW={0}
          minH="0"
          overflow="auto"
          sx={{
            "&::-webkit-scrollbar": { width: "7px", height: "7px" },
            "&::-webkit-scrollbar-thumb": {
              background: "rgba(128,128,128,0.28)",
              borderRadius: "4px",
            },
          }}
        >
          {loading ? (
            <Center h="100%" minH="220px" flexDirection="column" gap={2}>
              <Spinner size="sm" color="teal.500" />
              <Text fontSize="xs" color={mutedText}>
                正在加载曲库索引…
              </Text>
            </Center>
          ) : tracks.length === 0 ? (
            <Center h="100%" minH="220px" flexDirection="column" gap={2} px={4}>
              <Text fontSize="sm" fontWeight="medium">
                {scanning ? "正在扫描曲库，请稍候…" : "曲库暂无曲目"}
              </Text>
              <Text fontSize="xs" color={mutedText} textAlign="center">
                点击右上角「扫描曲库」索引房主本地音乐目录
              </Text>
              {!scanning && (
                <Button size="xs" colorScheme="teal" onClick={() => void handleScan()}>
                  立即扫描
                </Button>
              )}
            </Center>
          ) : viewMode === "duplicates" ? (
            filteredDuplicateGroups.length === 0 ? (
              <Center h="100%" minH="220px" flexDirection="column" gap={2}>
                <Text fontSize="sm" fontWeight="medium">
                  没有符合条件的重复版本
                </Text>
                <Text fontSize="xs" color={mutedText}>
                  {hasActiveFilters
                    ? "尝试调整筛选或搜索条件"
                    : "曲库当前未检测到同曲同艺人的多版本记录"}
                </Text>
              </Center>
            ) : (
              <VStack align="stretch" spacing={3} p={3}>
                {filteredDuplicateGroups.map((group) => (
                  <Box
                    key={group.key}
                    borderWidth="1px"
                    borderColor={panelBorder}
                    borderRadius="md"
                    bg={groupCardBg}
                    overflow="hidden"
                  >
                    <Flex
                      align="center"
                      justify="space-between"
                      px={3}
                      py={1.5}
                      bg={headBg}
                      borderBottomWidth="1px"
                      borderColor={softBorder}
                      gap={2}
                    >
                      <HStack spacing={2} minW={0}>
                        <Badge colorScheme="orange" fontSize="10px" flexShrink={0}>
                          {group.tracks.length} 个版本
                        </Badge>
                        <Text fontSize="xs" fontWeight="semibold" noOfLines={1}>
                          {group.title}
                        </Text>
                        <Text fontSize="xs" color={mutedText} noOfLines={1}>
                          {group.artistLabel}
                        </Text>
                      </HStack>
                      <Button
                        size="xs"
                        variant="ghost"
                        colorScheme="teal"
                        flexShrink={0}
                        onClick={() => setCompareGroupKey(group.key)}
                      >
                        展开对比
                      </Button>
                    </Flex>
                    <Box overflowX="auto">
                      <Table size="sm" variant="simple">
                        <Tbody>
                          {group.tracks.map((track) => {
                            const tier = getQualityTier(track);
                            const tierMeta = QUALITY_META[tier];
                            const flags = missingById.get(track.id) || [];
                            const isBest = track.id === group.bestId;
                            return (
                              <Tr key={track.id} _hover={{ bg: rowHoverBg }}>
                                <Td py={1.5} px={3} minW="210px">
                                  <HStack spacing={2}>
                                    <TrackCover
                                      id={track.id}
                                      name={track.name}
                                      hasCover={track.hasCover}
                                      boxSize="30px"
                                    />
                                    <VStack align="start" spacing={0} minW={0}>
                                      <HStack spacing={1.5} maxW="100%">
                                        <Text fontSize="xs" fontWeight="medium" noOfLines={1}>
                                          {track.name || "未命名"}
                                        </Text>
                                        {isBest && (
                                          <Badge colorScheme="teal" fontSize="9px" px={1}>
                                            最高规格
                                          </Badge>
                                        )}
                                      </HStack>
                                      <Text fontSize="11px" color={mutedText} noOfLines={1}>
                                        {track.album || UNKNOWN_ALBUM}
                                        {track.year > 0 ? ` · ${track.year}` : ""}
                                      </Text>
                                    </VStack>
                                  </HStack>
                                </Td>
                                <Td py={1.5} px={2} whiteSpace="nowrap">
                                  <HStack spacing={1.5}>
                                    <Badge
                                      colorScheme={tierMeta.colorScheme}
                                      variant="subtle"
                                      fontSize="10px"
                                    >
                                      {normalizeFormat(track.format)} · {tierMeta.shortLabel}
                                    </Badge>
                                    <Text
                                      fontSize="11px"
                                      color={mutedText}

                                    >
                                      {formatSpecLine(track)}
                                    </Text>
                                  </HStack>
                                </Td>
                                <Td
                                  py={1.5}
                                  px={2}
                                  isNumeric
                                  fontSize="11px"

                                  whiteSpace="nowrap"
                                >
                                  {formatDuration(track.seconds)} · {formatSize(track.size)}
                                </Td>
                                <Td py={1.5} px={2} whiteSpace="nowrap">
                                  {flags.length === 0 ? (
                                    <Text fontSize="10px" color={mutedText}>
                                      信息完整
                                    </Text>
                                  ) : (
                                    <HStack spacing={1}>
                                      {flags.map((flag) => (
                                        <Badge
                                          key={flag}
                                          colorScheme="yellow"
                                          variant="outline"
                                          fontSize="9px"
                                          px={1}
                                        >
                                          缺{MISSING_META[flag].shortLabel}
                                        </Badge>
                                      ))}
                                    </HStack>
                                  )}
                                </Td>
                                <Td py={1.5} px={3} textAlign="right" whiteSpace="nowrap">
                                  <HStack spacing={1} justify="flex-end">
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      onClick={() => openEditModal(track)}
                                    >
                                      编辑
                                    </Button>
                                    <Button
                                      size="xs"
                                      colorScheme="teal"
                                      variant="subtle"
                                      isLoading={playingId === track.id}
                                      onClick={() => void handlePlay(track)}
                                    >
                                      <RequestText id={track.id} service="Library" normal="点播"/>
                                    </Button>
                                  </HStack>
                                </Td>
                              </Tr>
                            );
                          })}
                        </Tbody>
                      </Table>
                    </Box>
                  </Box>
                ))}
              </VStack>
            )
          ) : pagedTracks.length === 0 ? (
            <Center h="100%" minH="220px" flexDirection="column" gap={2}>
              <Text fontSize="sm" fontWeight="medium">
                没有找到匹配的曲目
              </Text>
              <Button size="xs" variant="outline" onClick={resetFilters}>
                清除所有筛选
              </Button>
            </Center>
          ) : (
            <Table size="sm" variant="simple">
              <Thead position="sticky" top={0} zIndex={1} bg={headBg}>
                <Tr>
                  <Th
                    py={2}
                    px={3}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("name")}
                    whiteSpace="nowrap"
                  >
                    曲目{renderSortIndicator("name")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("artist")}
                    whiteSpace="nowrap"
                  >
                    艺人{renderSortIndicator("artist")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("album")}
                    whiteSpace="nowrap"
                  >
                    专辑{renderSortIndicator("album")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("year")}
                    isNumeric
                    whiteSpace="nowrap"
                  >
                    年份{renderSortIndicator("year")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("quality")}
                    whiteSpace="nowrap"
                  >
                    格式 / 音质{renderSortIndicator("quality")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("seconds")}
                    isNumeric
                    whiteSpace="nowrap"
                  >
                    时长{renderSortIndicator("seconds")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("size")}
                    isNumeric
                    whiteSpace="nowrap"
                  >
                    体积{renderSortIndicator("size")}
                  </Th>
                  <Th
                    py={2}
                    px={2}
                    fontSize="11px"
                    cursor="pointer"
                    userSelect="none"
                    onClick={() => toggleSort("added")}
                    whiteSpace="nowrap"
                  >
                    入库{renderSortIndicator("added")}
                  </Th>
                  <Th py={2} px={3} fontSize="11px" textAlign="right" whiteSpace="nowrap">
                    操作
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {pagedTracks.map((track) => {
                  const tier = getQualityTier(track);
                  const tierMeta = QUALITY_META[tier];
                  const flags = missingById.get(track.id) || [];
                  const dupKey = duplicateInfo.keyByTrackId.get(track.id);
                  const dupCount = duplicateInfo.countByTrackId.get(track.id) || 0;
                  const artistsText = getArtistsText(track);

                  return (
                    <Tr key={track.id} _hover={{ bg: rowHoverBg }}>
                      <Td py={1.5} px={3} minW="230px" maxW="340px">
                        <HStack spacing={2.5} align="center">
                          <TrackCover
                            id={track.id}
                            name={track.name}
                            hasCover={track.hasCover}
                          />
                          <VStack align="start" spacing={0.5} minW={0} flex="1">
                            <HStack spacing={1.5} maxW="100%">
                              <Text fontSize="xs" fontWeight="medium" noOfLines={1}>
                                {track.name || "未命名曲目"}
                              </Text>
                              {dupKey && dupCount > 1 && (
                                <Badge
                                  as="button"
                                  type="button"
                                  colorScheme="orange"
                                  variant="subtle"
                                  fontSize="9px"
                                  px={1.5}
                                  borderRadius="sm"
                                  cursor="pointer"
                                  flexShrink={0}
                                  onClick={() => setCompareGroupKey(dupKey)}
                                  title="点击对比重复版本"
                                >
                                  重复×{dupCount}
                                </Badge>
                              )}
                            </HStack>
                            {flags.length > 0 && (
                              <Wrap spacing={1}>
                                {flags.map((flag) => (
                                  <WrapItem key={flag}>
                                    <Badge
                                      colorScheme="yellow"
                                      variant="outline"
                                      fontSize="9px"
                                      px={1}
                                      lineHeight="1.35"
                                    >
                                      {MISSING_META[flag].label}
                                    </Badge>
                                  </WrapItem>
                                ))}
                              </Wrap>
                            )}
                          </VStack>
                        </HStack>
                      </Td>

                      <Td py={1.5} px={2} maxW="170px">
                        <Text
                          fontSize="xs"
                          color={artistsText ? undefined : mutedText}
                          noOfLines={1}
                        >
                          {artistsText || UNKNOWN_ARTIST}
                        </Text>
                      </Td>

                      <Td py={1.5} px={2} maxW="180px">
                        <Text
                          fontSize="xs"
                          color={(track.album || "").trim() ? undefined : mutedText}
                          noOfLines={1}
                        >
                          {(track.album || "").trim() || UNKNOWN_ALBUM}
                        </Text>
                      </Td>

                      <Td
                        py={1.5}
                        px={2}
                        isNumeric
                        fontSize="xs"
                        color={track.year > 0 ? undefined : mutedText}

                        whiteSpace="nowrap"
                      >
                        {track.year > 0 ? track.year : "—"}
                      </Td>

                      <Td py={1.5} px={2} whiteSpace="nowrap">
                        <VStack align="start" spacing={0}>
                          <HStack spacing={1}>
                            <Badge
                              colorScheme={tierMeta.colorScheme}
                              variant="subtle"
                              fontSize="9px"
                              px={1.5}
                            >
                              {normalizeFormat(track.format)}
                            </Badge>
                            <Text fontSize="10px" color={mutedText}>
                              {tierMeta.shortLabel}
                            </Text>
                          </HStack>
                          <Text
                            fontSize="10px"
                            color={mutedText}

                          >
                            {formatSpecLine(track)}
                          </Text>
                        </VStack>
                      </Td>

                      <Td
                        py={1.5}
                        px={2}
                        isNumeric
                        fontSize="xs"

                        whiteSpace="nowrap"
                      >
                        {formatDuration(track.seconds)}
                      </Td>

                      <Td
                        py={1.5}
                        px={2}
                        isNumeric
                        fontSize="xs"
                        color={mutedText}

                        whiteSpace="nowrap"
                      >
                        {formatSize(track.size)}
                      </Td>

                      <Td
                        py={1.5}
                        px={2}
                        fontSize="11px"
                        color={mutedText}

                        whiteSpace="nowrap"
                      >
                        {formatAdded(track.added)}
                      </Td>

                      <Td py={1.5} px={3} textAlign="right" whiteSpace="nowrap">
                        <HStack spacing={1} justify="flex-end">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => openEditModal(track)}
                          >
                            编辑
                          </Button>
                          <Button
                            size="xs"
                            colorScheme="teal"
                            variant="outline"
                            isLoading={playingId === track.id}
                            onClick={() => void handlePlay(track)}
                          >
                            <RequestText id={track.id} service="Library" normal="点播"/>
                          </Button>
                        </HStack>
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          )}
        </Box>
      </Flex>

      {/* 底部分页栏 */}
      {viewMode !== "duplicates" && displayTracks.length > 0 && (
        <Flex
          px={3}
          py={1.5}
          borderTopWidth="1px"
          borderColor={softBorder}
          bg={subtleBg}
          align="center"
          justify="space-between"
          gap={2}
          wrap="wrap"
          flexShrink={0}
        >
          <HStack spacing={2}>
            <Text fontSize="xs" color={mutedText} >
              第 {safePage} / {totalPages} 页 · 共 {displayTracks.length} 首
            </Text>
            <Select
              size="xs"
              w="94px"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              borderRadius="md"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size} / 页
                </option>
              ))}
            </Select>
          </HStack>

          <ButtonGroup size="xs" variant="outline" spacing={1}>
            <Button
              isDisabled={safePage <= 1}
              onClick={() => handlePageChange(1)}
            >
              首页
            </Button>
            <Button
              isDisabled={safePage <= 1}
              onClick={() => handlePageChange(safePage - 1)}
            >
              上一页
            </Button>
            <Button
              isDisabled={safePage >= totalPages}
              onClick={() => handlePageChange(safePage + 1)}
            >
              下一页
            </Button>
            <Button
              isDisabled={safePage >= totalPages}
              onClick={() => handlePageChange(totalPages)}
            >
              末页
            </Button>
          </ButtonGroup>
        </Flex>
      )}

      </>}

      {/* 重复版本对比弹窗 */}
      <Modal
        isOpen={compareGroup !== null}
        onClose={() => setCompareGroupKey(null)}
        size="3xl"
        isCentered
        scrollBehavior="inside"
      >
        <ModalOverlay zIndex={1550} />
        <ModalContent containerProps={{zIndex:1551}}>
          <ModalHeader fontSize="sm" pb={2}>
            重复版本对比
            {compareGroup && (
              <Text fontSize="xs" fontWeight="normal" color={mutedText} mt={0.5}>
                {compareGroup.title} · {compareGroup.artistLabel}（共{" "}
                {compareGroup.tracks.length} 个版本，仅做对比与点播，不执行删除）
              </Text>
            )}
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody pt={1} pb={3}>
            {compareGroup && (
              <Box overflowX="auto">
                <Table size="sm" variant="simple">
                  <Thead bg={headBg}>
                    <Tr>
                      <Th fontSize="11px">版本</Th>
                      <Th fontSize="11px">专辑 / 年份</Th>
                      <Th fontSize="11px">格式 / 规格</Th>
                      <Th fontSize="11px" isNumeric>
                        时长 / 体积
                      </Th>
                      <Th fontSize="11px">信息完整度</Th>
                      <Th fontSize="11px" textAlign="right">
                        操作
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {compareGroup.tracks.map((track) => {
                      const tier = getQualityTier(track);
                      const tierMeta = QUALITY_META[tier];
                      const flags = missingById.get(track.id) || [];
                      const isBest = track.id === compareGroup.bestId;
                      return (
                        <Tr key={track.id} _hover={{ bg: rowHoverBg }}>
                          <Td py={2}>
                            <HStack spacing={2}>
                              <TrackCover
                                id={track.id}
                                name={track.name}
                                hasCover={track.hasCover}
                                boxSize="34px"
                              />
                              <VStack align="start" spacing={0.5}>
                                <HStack spacing={1.5}>
                                  <Text fontSize="xs" fontWeight="medium">
                                    {track.name || "未命名"}
                                  </Text>
                                  {isBest && (
                                    <Badge colorScheme="teal" fontSize="9px">
                                      最高规格
                                    </Badge>
                                  )}
                                </HStack>
                                <Text fontSize="11px" color={mutedText}>
                                  {getArtistsText(track) || UNKNOWN_ARTIST}
                                </Text>
                              </VStack>
                            </HStack>
                          </Td>
                          <Td py={2} fontSize="xs">
                            <Text>{(track.album || "").trim() || UNKNOWN_ALBUM}</Text>
                            <Text fontSize="10px" color={mutedText}>
                              {track.year > 0 ? track.year : "未知年份"} · 入库{" "}
                              {formatAdded(track.added)}
                            </Text>
                          </Td>
                          <Td py={2} whiteSpace="nowrap">
                            <Badge
                              colorScheme={tierMeta.colorScheme}
                              variant="subtle"
                              fontSize="10px"
                            >
                              {normalizeFormat(track.format)} · {tierMeta.label}
                            </Badge>
                            <Text
                              fontSize="10px"
                              color={mutedText}
                              mt={0.5}

                            >
                              {formatSpecLine(track)}
                            </Text>
                          </Td>
                          <Td
                            py={2}
                            isNumeric
                            fontSize="xs"

                            whiteSpace="nowrap"
                          >
                            <Text>{formatDuration(track.seconds)}</Text>
                            <Text fontSize="10px" color={mutedText}>
                              {formatSize(track.size)}
                            </Text>
                          </Td>
                          <Td py={2}>
                            {flags.length === 0 ? (
                              <Badge colorScheme="green" variant="subtle" fontSize="9px">
                                完整
                              </Badge>
                            ) : (
                              <Wrap spacing={1}>
                                {flags.map((flag) => (
                                  <WrapItem key={flag}>
                                    <Badge
                                      colorScheme="yellow"
                                      variant="outline"
                                      fontSize="9px"
                                    >
                                      {MISSING_META[flag].label}
                                    </Badge>
                                  </WrapItem>
                                ))}
                              </Wrap>
                            )}
                          </Td>
                          <Td py={2} textAlign="right" whiteSpace="nowrap">
                            <HStack spacing={1} justify="flex-end">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  setCompareGroupKey(null);
                                  openEditModal(track);
                                }}
                              >
                                编辑
                              </Button>
                              <Button
                                size="xs"
                                colorScheme="teal"
                                isLoading={playingId === track.id}
                                onClick={() => void handlePlay(track)}
                              >
                                <RequestText id={track.id} service="Library" normal="点播此版本"/>
                              </Button>
                            </HStack>
                          </Td>
                        </Tr>
                      );
                    })}
                  </Tbody>
                </Table>
              </Box>
            )}
          </ModalBody>
          <ModalFooter pt={1}>
            <Button size="xs" variant="outline" onClick={() => setCompareGroupKey(null)}>
              关闭
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 编辑曲库标签弹窗（含确认步骤） */}
      <Modal
        isOpen={editingTrack !== null}
        onClose={closeEditModal}
        size="md"
        isCentered
        closeOnOverlayClick={!editSaving}
      >
        <ModalOverlay zIndex={1550} />
        <ModalContent containerProps={{zIndex:1551}}>
          <ModalHeader fontSize="sm" pb={2}>
            {editConfirming ? "确认更新曲库标签" : "编辑元数据覆盖"}
          </ModalHeader>
          <ModalCloseButton isDisabled={editSaving} />
          <ModalBody pt={1} pb={2}>
            {editingTrack && (
              <VStack align="stretch" spacing={3}>
                <Alert status="info" py={1.5} px={2.5} borderRadius="md">
                  <AlertIcon boxSize="14px" />
                  <AlertDescription fontSize="xs">
                    改动仅保存在 MP 曲库中，原始音乐文件保持不变。
                  </AlertDescription>
                </Alert>

                {!editConfirming ? (
                  <VStack align="stretch" spacing={2.5}>
                    <Button size="sm" onClick={async()=>{
                      try{
                        const r=await fetch('/api/studio/suggest/'+encodeURIComponent(editingTrack.id));
                        if(!r.ok)throw Error();
                        const suggestion=await r.json();
                        setEditDraft({name:suggestion.name,artist:suggestion.artists.join(' / '),album:suggestion.album});
                      }catch{toast({title:'未找到可靠匹配，请手动填写',status:'info'})}
                    }}>从网易云匹配标签</Button>
                    <FormControl isRequired>
                      <FormLabel fontSize="xs" mb={1}>
                        曲名
                      </FormLabel>
                      <Input
                        size="sm"
                        value={editDraft.name}
                        onChange={(e) =>
                          setEditDraft((prev) => ({ ...prev, name: e.target.value }))
                        }
                        placeholder="请输入曲名"
                      />
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="xs" mb={1}>
                        艺人
                      </FormLabel>
                      <Input
                        size="sm"
                        value={editDraft.artist}
                        onChange={(e) =>
                          setEditDraft((prev) => ({ ...prev, artist: e.target.value }))
                        }
                        placeholder="多位艺人可使用逗号分隔"
                      />
                    </FormControl>

                    <FormControl>
                      <FormLabel fontSize="xs" mb={1}>
                        专辑
                      </FormLabel>
                      <Input
                        size="sm"
                        value={editDraft.album}
                        onChange={(e) =>
                          setEditDraft((prev) => ({ ...prev, album: e.target.value }))
                        }
                        placeholder="请输入专辑名称"
                      />
                    </FormControl>
                  </VStack>
                ) : (
                  <Box
                    borderWidth="1px"
                    borderColor={panelBorder}
                    borderRadius="md"
                    p={3}
                    bg={subtleBg}
                  >
                    <Text fontSize="xs" color={mutedText} mb={2}>
                      请确认以下覆盖变更：
                    </Text>
                    <VStack align="stretch" spacing={2}>
                      <Box>
                        <Text fontSize="11px" color={mutedText}>
                          曲名
                        </Text>
                        <Text fontSize="xs">
                          {editOrigin.name || "（空）"} →{" "}
                          <Text as="span" fontWeight="semibold" color={accentText}>
                            {editNormalizedDraft.name || "（空）"}
                          </Text>
                        </Text>
                      </Box>
                      <Divider borderColor={softBorder} />
                      <Box>
                        <Text fontSize="11px" color={mutedText}>
                          艺人
                        </Text>
                        <Text fontSize="xs">
                          {editOrigin.artist || "（空）"} →{" "}
                          <Text as="span" fontWeight="semibold" color={accentText}>
                            {editNormalizedDraft.artist || "（空）"}
                          </Text>
                        </Text>
                      </Box>
                      <Divider borderColor={softBorder} />
                      <Box>
                        <Text fontSize="11px" color={mutedText}>
                          专辑
                        </Text>
                        <Text fontSize="xs">
                          {editOrigin.album || "（空）"} →{" "}
                          <Text as="span" fontWeight="semibold" color={accentText}>
                            {editNormalizedDraft.album || "（空）"}
                          </Text>
                        </Text>
                      </Box>
                    </VStack>
                  </Box>
                )}
              </VStack>
            )}
          </ModalBody>
          <ModalFooter gap={2} pt={2}>
            {!editConfirming ? (
              <>
                <Button size="xs" variant="outline" onClick={closeEditModal}>
                  取消
                </Button>
                <Button
                  size="xs"
                  colorScheme="teal"
                  isDisabled={!editNormalizedDraft.name || !editHasChanges}
                  onClick={() => setEditConfirming(true)}
                >
                  下一步：确认变更
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  isDisabled={editSaving}
                  onClick={() => setEditConfirming(false)}
                >
                  返回修改
                </Button>
                <Button
                  size="xs"
                  colorScheme="teal"
                  isLoading={editSaving}
                  loadingText="保存中"
                  onClick={() => void handleConfirmSaveTags()}
                >
                  确认覆盖保存
                </Button>
              </>
            )}
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
