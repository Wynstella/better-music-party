import {RequestText} from './today';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  HStack,
  IconButton,
  SimpleGrid,
  Spinner,
  Text,
  Tooltip,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";

interface CalendarResponse {
  days: Record<string, number>;
}

interface DayMusic {
  id: string;
  name: string;
  artists: string[];
}

interface DayEntry {
  music: DayMusic;
  serviceName: string;
  enqueuerName: string;
  playedAt: string;
  heardSeconds?: number;
  listeners?: string[];
  skipped?: boolean;
}

interface HeatmapCell {
  date: string | null;
  month: number;
  day: number;
  weekday: number;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

interface MonthMarker {
  label: string;
  weekIndex: number;
}

interface YearStats {
  totalPlays: number;
  activeDays: number;
  maxDayCount: number;
  peakDate: string | null;
  longestStreak: number;
}

const CELL_SIZE = 7;
const CELL_GAP = 2;
const WEEKDAY_LABELS: ReadonlyArray<{ row: number; label: string }> = [
  { row: 0, label: "一" },
  { row: 2, label: "三" },
  { row: 4, label: "五" },
  { row: 6, label: "日" },
];
const WEEKDAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_YEAR = 2000;
const NETEASE_SERVICE = "NeteaseCloudMusic";

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

function getBeijingDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const parts = formatter.formatToParts(date);
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (part.type === "year") year = Number(part.value);
      else if (part.type === "month") month = Number(part.value);
      else if (part.type === "day") day = Number(part.value);
      else if (part.type === "hour") hour = Number(part.value) % 24;
      else if (part.type === "minute") minute = Number(part.value);
      else if (part.type === "second") second = Number(part.value);
    }
    if (year > 0 && month > 0 && day > 0) {
      return { year, month, day, hour, minute, second };
    }
  } catch {
    // Fallback to fixed UTC+8 offset (China Standard Time has no DST)
  }
  const shifted = new Date(date.getTime() + 8 * 3600 * 1000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

function getBeijingToday(): { year: number; dateKey: string } {
  const parts = getBeijingDateParts(new Date());
  return {
    year: parts.year,
    dateKey: formatDateKey(parts.year, parts.month, parts.day),
  };
}

function parseDateKeyWeekday(dateKey: string): string {
  if (!DATE_KEY_RE.test(dateKey)) return "";
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  const day = Number(dateKey.slice(8, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(d.getTime())) return "";
  return WEEKDAY_NAMES[d.getUTCDay()] || "";
}

function formatChineseDate(dateKey: string): string {
  if (!DATE_KEY_RE.test(dateKey)) return "日期未知";
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  const day = Number(dateKey.slice(8, 10));
  const weekday = parseDateKeyWeekday(dateKey);
  return `${year}年${month}月${day}日${weekday ? ` ${weekday}` : ""}`;
}

function formatPlayedAt(
  playedAt: string | undefined,
  selectedDate: string
): { timeText: string; dateNote: string | null } {
  if (typeof playedAt !== "string" || playedAt.trim().length === 0) {
    return { timeText: "时间未知", dateNote: null };
  }
  const parsed = new Date(playedAt);
  if (Number.isNaN(parsed.getTime())) {
    return { timeText: "时间未知", dateNote: null };
  }
  const parts = getBeijingDateParts(parsed);
  const entryDateKey = formatDateKey(parts.year, parts.month, parts.day);
  const timeText = `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
  if (entryDateKey !== selectedDate) {
    return {
      timeText,
      dateNote: `${pad2(parts.month)}-${pad2(parts.day)}`,
    };
  }
  return { timeText, dateNote: null };
}

function formatDuration(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "时长未知";
  }
  const total = Math.floor(seconds);
  if (total < 60) {
    return `${total}秒`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${pad2(mins)}:${pad2(secs)}`;
  }
  return `${mins}:${pad2(secs)}`;
}

function formatServiceLabel(serviceName: string | undefined): string {
  if (typeof serviceName !== "string" || serviceName.trim().length === 0) {
    return "未知来源";
  }
  const trimmed = serviceName.trim();
  if (trimmed === NETEASE_SERVICE) {
    return "网易云音乐";
  }
  return trimmed;
}

function computeLevel(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || maxCount <= 0) return 0;
  if (maxCount <= 4) {
    if (count >= 4) return 4;
    if (count === 3) return 3;
    if (count === 2) return 2;
    return 1;
  }
  const ratio = Math.sqrt(count / maxCount);
  if (ratio < 0.35) return 1;
  if (ratio < 0.6) return 2;
  if (ratio < 0.82) return 3;
  return 4;
}

function normalizeCalendarDays(payload: unknown, year: number): Record<string, number> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("日历数据格式无效");
  }
  const record = payload as Record<string, unknown>;
  const rawDays = record.days;
  if (typeof rawDays !== "object" || rawDays === null || Array.isArray(rawDays)) {
    throw new Error("日历数据缺少有效的 days 字段");
  }
  const prefix = `${year}-`;
  const normalized: Record<string, number> = {};
  const entries = Object.entries(rawDays as Record<string, unknown>);
  for (let i = 0; i < entries.length; i += 1) {
    const key = entries[i][0];
    const value = entries[i][1];
    if (
      DATE_KEY_RE.test(key) &&
      key.indexOf(prefix) === 0 &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      value > 0
    ) {
      normalized[key] = Math.floor(value);
    }
  }
  return normalized;
}

function normalizeDayEntries(payload: unknown): DayEntry[] {
  if (!Array.isArray(payload)) {
    throw new Error("当日记录格式无效");
  }
  const result: DayEntry[] = [];
  for (let i = 0; i < payload.length; i += 1) {
    const item = payload[i];
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const raw = item as Record<string, unknown>;
    const rawMusic =
      typeof raw.music === "object" && raw.music !== null
        ? (raw.music as Record<string, unknown>)
        : {};
    const rawArtists = Array.isArray(rawMusic.artists) ? rawMusic.artists : [];
    const artists: string[] = [];
    for (let j = 0; j < rawArtists.length; j += 1) {
      const artist = rawArtists[j];
      if (typeof artist === "string" && artist.trim().length > 0) {
        artists.push(artist.trim());
      }
    }
    let listeners: string[] | undefined;
    if (Array.isArray(raw.listeners)) {
      const cleanListeners: string[] = [];
      for (let j = 0; j < raw.listeners.length; j += 1) {
        const listener = raw.listeners[j];
        if (typeof listener === "string" && listener.trim().length > 0) {
          cleanListeners.push(listener.trim());
        }
      }
      listeners = cleanListeners;
    }
    const heardSeconds =
      typeof raw.heardSeconds === "number" &&
      Number.isFinite(raw.heardSeconds) &&
      raw.heardSeconds >= 0
        ? raw.heardSeconds
        : undefined;
    const skipped = typeof raw.skipped === "boolean" ? raw.skipped : undefined;
    result.push({
      music: {
        id: typeof rawMusic.id === "string" ? rawMusic.id.trim() : "",
        name: typeof rawMusic.name === "string" ? rawMusic.name.trim() : "",
        artists,
      },
      serviceName: typeof raw.serviceName === "string" ? raw.serviceName.trim() : "",
      enqueuerName: typeof raw.enqueuerName === "string" ? raw.enqueuerName.trim() : "",
      playedAt: typeof raw.playedAt === "string" ? raw.playedAt : "",
      heardSeconds,
      listeners,
      skipped,
    });
  }
  return result;
}

function buildHeatmap(
  year: number,
  days: Record<string, number>,
  todayKey: string,
  currentYear: number
): { weeks: HeatmapCell[][]; months: MonthMarker[]; stats: YearStats; latestActiveDate: string | null } {
  const jan1Weekday = (new Date(Date.UTC(year, 0, 1)).getUTCDay() + 6) % 7;
  const maxDayLimit = year === currentYear ? todayKey : null;

  let maxDayCount = 0;
  let totalPlays = 0;
  let activeDays = 0;
  let peakDate: string | null = null;
  let latestActiveDate: string | null = null;
  let currentStreak = 0;
  let longestStreak = 0;

  const weeks: HeatmapCell[][] = [];
  const months: MonthMarker[] = [];
  let currentWeek: HeatmapCell[] = [];

  for (let pad = 0; pad < jan1Weekday; pad += 1) {
    currentWeek.push({
      date: null,
      month: 0,
      day: 0,
      weekday: pad,
      count: 0,
      level: 0,
    });
  }

  for (let month = 1; month <= 12; month += 1) {
    const dim = daysInMonth(year, month);
    for (let day = 1; day <= dim; day += 1) {
      const dateKey = formatDateKey(year, month, day);
      const count = hasOwn(days, dateKey) ? days[dateKey] : 0;
      const weekday = currentWeek.length;

      if (day === 1) {
        months.push({ label: `${month}月`, weekIndex: weeks.length });
      }

      if (count > 0) {
        totalPlays += count;
        activeDays += 1;
        latestActiveDate = dateKey;
        if (count >= maxDayCount) {
          maxDayCount = count;
          peakDate = dateKey;
        }
      }

      if (maxDayLimit === null || dateKey <= maxDayLimit) {
        if (count > 0) {
          currentStreak += 1;
          if (currentStreak > longestStreak) {
            longestStreak = currentStreak;
          }
        } else {
          currentStreak = 0;
        }
      }

      currentWeek.push({
        date: dateKey,
        month,
        day,
        weekday,
        count,
        level: 0,
      });

      if (currentWeek.length === 7) {
        weeks.push(currentWeek);
        currentWeek = [];
      }
    }
  }

  if (currentWeek.length > 0) {
    while (currentWeek.length < 7) {
      currentWeek.push({
        date: null,
        month: 0,
        day: 0,
        weekday: currentWeek.length,
        count: 0,
        level: 0,
      });
    }
    weeks.push(currentWeek);
  }

  for (let w = 0; w < weeks.length; w += 1) {
    const week = weeks[w];
    for (let r = 0; r < week.length; r += 1) {
      const cell = week[r];
      if (cell.date !== null && cell.count > 0) {
        cell.level = computeLevel(cell.count, maxDayCount);
      }
    }
  }

  return {
    weeks,
    months,
    stats: {
      totalPlays,
      activeDays,
      maxDayCount,
      peakDate,
      longestStreak,
    },
    latestActiveDate,
  };
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { name?: string }).name === "AbortError"
  );
}

function ChevronLeftIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M15 18L9 12L15 6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M9 18L15 12L9 6"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M21 12A9 9 0 1 1 18.36 5.64L21 8"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 3V8H16"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4.75C7 4.13 7.7 3.76 8.21 4.11L19.12 11.36C19.58 11.66 19.58 12.34 19.12 12.64L8.21 19.89C7.7 20.24 7 19.87 7 19.25V4.75Z" />
    </svg>
  );
}

function CalendarGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="3"
        y="5"
        width="18"
        height="16"
        rx="3"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path d="M8 3V7M16 3V7M3 10H21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Calendar({ play,total }: { total:string; play: (id: string) => void }) {
  const initialToday = useMemo(() => getBeijingToday(), []);
  const currentYear = initialToday.year;
  const todayKey = initialToday.dateKey;

  const [year, setYear] = useState<number>(currentYear);
  const [calendarDays, setCalendarDays] = useState<Record<string, number> | null>(null);
  const [calendarLoading, setCalendarLoading] = useState<boolean>(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState<number>(0);

  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [dayEntries, setDayEntries] = useState<DayEntry[]>([]);
  const [dayLoading, setDayLoading] = useState<boolean>(false);
  const [dayError, setDayError] = useState<string | null>(null);
  const [dayRefreshKey, setDayRefreshKey] = useState<number>(0);

  const calendarAbortRef = useRef<AbortController | null>(null);
  const calendarReqIdRef = useRef<number>(0);
  const dayAbortRef = useRef<AbortController | null>(null);
  const dayReqIdRef = useRef<number>(0);
  const pendingJumpDateRef = useRef<string | null>(null);

  const cardBg = useColorModeValue("white", "gray.800");
  const subCardBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const borderColor = useColorModeValue("gray.200", "whiteAlpha.200");
  const subtleBorder = useColorModeValue("gray.100", "whiteAlpha.100");
  const textPrimary = useColorModeValue("gray.800", "gray.100");
  const textSecondary = useColorModeValue("gray.600", "gray.400");
  const textMuted = useColorModeValue("gray.500", "gray.500");
  const accentText = useColorModeValue("teal.700", "teal.300");
  const accentBg = useColorModeValue("teal.50", "rgba(45, 212, 191, 0.14)");
  const hoverRowBg = useColorModeValue("gray.50", "whiteAlpha.50");
  const playBtnBg = useColorModeValue("teal.500", "teal.400");
  const playBtnHover = useColorModeValue("teal.600", "teal.300");
  const playBtnColor = useColorModeValue("white", "gray.900");
  const disabledBtnBg = useColorModeValue("gray.100", "whiteAlpha.100");
  const disabledBtnColor = useColorModeValue("gray.400", "gray.500");
  const selectedRing = useColorModeValue("#0f766e", "#5eead4");
  const todayRing = useColorModeValue("#64748b", "#94a3b8");
  const errorBg = useColorModeValue("red.50", "rgba(245, 101, 101, 0.14)");
  const errorBorder = useColorModeValue("red.200", "rgba(245, 101, 101, 0.35)");
  const errorText = useColorModeValue("red.700", "red.300");
  const skippedBg = useColorModeValue("orange.50", "rgba(237, 137, 54, 0.16)");
  const skippedColor = useColorModeValue("orange.700", "orange.300");
  const neteaseBg = useColorModeValue("red.50", "rgba(245, 101, 101, 0.14)");
  const neteaseColor = useColorModeValue("red.600", "red.300");
  const otherServiceBg = useColorModeValue("gray.100", "whiteAlpha.100");
  const otherServiceColor = useColorModeValue("gray.600", "gray.300");
  const skeletonCell = useColorModeValue("gray.100", "whiteAlpha.100");

  const level0 = useColorModeValue("#edf2f7", "#232a35");
  const level1 = useColorModeValue("#b2f0dd", "#134e43");
  const level2 = useColorModeValue("#5fd9b4", "#1b7a64");
  const level3 = useColorModeValue("#1fb386", "#2ba884");
  const level4 = useColorModeValue("#0d7a5b", "#5eead4");
  const levelColors = useMemo(
    () => [level0, level1, level2, level3, level4] as const,
    [level0, level1, level2, level3, level4]
  );

  useEffect(() => {
    return () => {
      if (calendarAbortRef.current) {
        calendarAbortRef.current.abort();
      }
      if (dayAbortRef.current) {
        dayAbortRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (calendarAbortRef.current) {
      calendarAbortRef.current.abort();
    }
    const controller = new AbortController();
    calendarAbortRef.current = controller;
    const reqId = calendarReqIdRef.current + 1;
    calendarReqIdRef.current = reqId;

    setCalendarLoading(true);
    setCalendarError(null);
    setCalendarDays(null);

    const url = `/api/studio/calendar?year=${encodeURIComponent(String(year))}`;

    fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`加载年度日历失败（HTTP ${res.status}）`);
        }
        const json: unknown = await res.json();
        const normalizedDays = normalizeCalendarDays(json as CalendarResponse, year);
        if (controller.signal.aborted || calendarReqIdRef.current !== reqId) {
          return;
        }
        setCalendarDays(normalizedDays);
        setCalendarLoading(false);

        const jumpDate = pendingJumpDateRef.current;
        pendingJumpDateRef.current = null;
        if (jumpDate && jumpDate.indexOf(`${year}-`) === 0) {
          setSelectedDate(jumpDate);
          return;
        }

        setSelectedDate(prev=>prev?.startsWith(year+"-") ? prev : null);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted || calendarReqIdRef.current !== reqId) {
          return;
        }
        pendingJumpDateRef.current = null;
        setCalendarDays(null);
        setCalendarLoading(false);
        setCalendarError(err instanceof Error ? err.message : "加载年度日历失败");
      });

    return () => {
      controller.abort();
    };
  }, [year, calendarRefreshKey, currentYear, todayKey]);

  useEffect(() => {
    if (dayAbortRef.current) {
      dayAbortRef.current.abort();
    }
    if (!selectedDate) {
      setDayEntries([]);
      setDayLoading(false);
      setDayError(null);
      return;
    }

    const controller = new AbortController();
    dayAbortRef.current = controller;
    const reqId = dayReqIdRef.current + 1;
    dayReqIdRef.current = reqId;

    setDayLoading(true);
    setDayError(null);
    setDayEntries([]);

    const url = `/api/studio/day?date=${encodeURIComponent(selectedDate)}`;

    fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`加载当日记录失败（HTTP ${res.status}）`);
        }
        const json: unknown = await res.json();
        const normalized = normalizeDayEntries(json);
        if (controller.signal.aborted || dayReqIdRef.current !== reqId) {
          return;
        }
        setDayEntries(normalized);
        setDayLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted || dayReqIdRef.current !== reqId) {
          return;
        }
        setDayEntries([]);
        setDayLoading(false);
        setDayError(err instanceof Error ? err.message : "加载当日记录失败");
      });

    return () => {
      controller.abort();
    };
  }, [selectedDate, dayRefreshKey]);

  const heatmap = useMemo(() => {
    return buildHeatmap(year, calendarDays || {}, todayKey, currentYear);
  }, [year, calendarDays, todayKey, currentYear]);

  const handleChangeYear = useCallback(
    (nextYear: number) => {
      if (nextYear < MIN_YEAR || nextYear > currentYear || nextYear === year) {
        return;
      }
      pendingJumpDateRef.current = null;
      if (dayAbortRef.current) {
        dayAbortRef.current.abort();
      }
      setSelectedDate(null);
      setDayEntries([]);
      setDayError(null);
      setDayLoading(false);
      setYear(nextYear);
    },
    [currentYear, year]
  );

  const handleJumpToday = useCallback(() => {
    if (year !== currentYear) {
      pendingJumpDateRef.current = todayKey;
      if (dayAbortRef.current) {
        dayAbortRef.current.abort();
      }
      setSelectedDate(null);
      setDayEntries([]);
      setDayError(null);
      setDayLoading(false);
      setYear(currentYear);
      return;
    }
    if (selectedDate === todayKey) {
      setDayRefreshKey((v) => v + 1);
    } else {
      setSelectedDate(todayKey);
    }
  }, [year, currentYear, todayKey, selectedDate]);

  const handleRefreshAll = useCallback(() => {
    setCalendarRefreshKey((v) => v + 1);
    if (selectedDate) {
      setDayRefreshKey((v) => v + 1);
    }
  }, [selectedDate]);

  const handleSelectDate = useCallback((dateKey: string) => {
    setSelectedDate(prev => prev === dateKey ? null : dateKey);
  }, []);

  const gridWidth = heatmap.weeks.length * (CELL_SIZE + CELL_GAP) - CELL_GAP;
  const gridHeight = 7 * CELL_SIZE + 6 * CELL_GAP;
  const statsReady = calendarDays !== null && !calendarLoading && !calendarError;
  const selectedDayCountFromHeatmap =
    selectedDate && calendarDays && hasOwn(calendarDays, selectedDate)
      ? calendarDays[selectedDate]
      : 0;

  return (
    <Box w="100%" maxW="580px" minW={0} mx="auto" color={textPrimary}>
      <VStack spacing={3} align="stretch" w="100%">
        <Flex align="center" justify="space-between" gap={2} wrap="wrap">
          <HStack spacing={2} minW={0}>
            <Flex
              w="28px"
              h="28px"
              borderRadius="lg"
              bg={accentBg}
              color={accentText}
              align="center"
              justify="center"
              flexShrink={0}
            >
              <CalendarGlyph />
            </Flex>
            <Box minW={0}>
              <Text fontSize="sm" fontWeight="700" lineHeight="1.2">
                听歌日历
              </Text>
              <Text fontSize="11px" color={textMuted} lineHeight="1.2" mt="2px">
                北京时间（UTC+8）归档
              </Text>
            </Box>
          </HStack>

          <HStack spacing={1.5} flexShrink={0}>
            <HStack
              spacing={0}
              bg={cardBg}
              borderWidth="1px"
              borderColor={borderColor}
              borderRadius="lg"
              p="2px"
            >
              <IconButton
                aria-label="上一年"
                icon={<ChevronLeftIcon />}
                size="xs"
                variant="ghost"
                borderRadius="md"
                isDisabled={year <= MIN_YEAR}
                onClick={() => handleChangeYear(year - 1)}
              />
              <Text
                px={2}
                fontSize="xs"
                fontWeight="700"

                userSelect="none"
                minW="44px"
                textAlign="center"
              >
                {year}
              </Text>
              <IconButton
                aria-label="下一年"
                icon={<ChevronRightIcon />}
                size="xs"
                variant="ghost"
                borderRadius="md"
                isDisabled={year >= currentYear}
                onClick={() => handleChangeYear(year + 1)}
              />
            </HStack>

            <Button
              size="xs"
              variant={selectedDate === todayKey && year === currentYear ? "subtle" : "outline"}
              borderRadius="lg"
              borderColor={borderColor}
              bg={selectedDate === todayKey && year === currentYear ? accentBg : cardBg}
              color={selectedDate === todayKey && year === currentYear ? accentText : textSecondary}
              fontWeight="600"
              h="28px"
              px={2.5}
              onClick={handleJumpToday}
            >
              今天
            </Button>

            <Tooltip label="刷新数据" placement="top" hasArrow openDelay={250}>
              <IconButton
                aria-label="刷新日历和当日记录"
                icon={<RefreshIcon />}
                size="xs"
                variant="outline"
                borderRadius="lg"
                borderColor={borderColor}
                bg={cardBg}
                color={textSecondary}
                h="28px"
                w="28px"
                minW="28px"
                onClick={handleRefreshAll}
              />
            </Tooltip>
          </HStack>
        </Flex>



        <Box className="calendar-paper"
          bg={cardBg}
          borderWidth="1px"
          borderColor={borderColor}
          borderRadius="xl"
          p={3.5}
          minW={0}
        >
          {calendarError ? (
            <Flex
              direction="column"
              align="center"
              justify="center"
              py={6}
              px={3}
              bg={errorBg}
              borderWidth="1px"
              borderColor={errorBorder}
              borderRadius="lg"
              gap={2.5}
              textAlign="center"
            >
              <Text fontSize="xs" fontWeight="600" color={errorText}>
                {calendarError}
              </Text>
              <Button
                size="xs"
                colorScheme="red"
                variant="outline"
                borderRadius="md"
                onClick={() => setCalendarRefreshKey((v) => v + 1)}
              >
                重试
              </Button>
            </Flex>
          ) : (
            <Box>
              <Box overflowX="auto" pb={1}>
                <Flex align="flex-start" gap="6px" w="max-content" minW="100%">
                  <Box
                    position="relative"
                    w="14px"
                    h={`${gridHeight}px`}
                    mt="16px"
                    flexShrink={0}
                    userSelect="none"
                  >
                    {WEEKDAY_LABELS.map((item) => (
                      <Text
                        key={item.row}
                        position="absolute"
                        top={`${item.row * (CELL_SIZE + CELL_GAP) - 1}px`}
                        left="0"
                        fontSize="9px"
                        lineHeight={`${CELL_SIZE + 2}px`}
                        color={textMuted}
                      >
                        {item.label}
                      </Text>
                    ))}
                  </Box>

                  <Box flexShrink={0}>
                    <Box position="relative" h="14px" mb="2px" w={`${gridWidth}px`}>
                      {heatmap.months.map((m) => (
                        <Text
                          key={m.label}
                          position="absolute"
                          left={`${m.weekIndex * (CELL_SIZE + CELL_GAP)}px`}
                          top="0"
                          fontSize="9.5px"
                          lineHeight="12px"
                          color={textMuted}
                          whiteSpace="nowrap"
                          userSelect="none"
                        >
                          {m.label}
                        </Text>
                      ))}
                    </Box>

                    <Box position="relative" w={`${gridWidth}px`} h={`${gridHeight}px`}>
                      <Flex gap={`${CELL_GAP}px`} opacity={calendarLoading ? 0.55 : 1}>
                        {heatmap.weeks.map((week, weekIdx) => (
                          <Flex key={weekIdx} direction="column" gap={`${CELL_GAP}px`}>
                            {week.map((cell, rowIdx) => {
                              if (cell.date === null) {
                                return (
                                  <Box
                                    key={`empty-${weekIdx}-${rowIdx}`}
                                    w={`${CELL_SIZE}px`}
                                    h={`${CELL_SIZE}px`}
                                  />
                                );
                              }
                              if (calendarLoading) {
                                return (
                                  <Box
                                    key={cell.date}
                                    w={`${CELL_SIZE}px`}
                                    h={`${CELL_SIZE}px`}
                                    borderRadius="2px"
                                    bg={skeletonCell}
                                  />
                                );
                              }
                              const dateKey = cell.date;
                              const isSelected = selectedDate === dateKey;
                              const isToday = dateKey === todayKey;
                              const tooltipText = `${formatChineseDate(dateKey)} · ${
                                cell.count > 0 ? `${cell.count} 次播放` : "无播放记录"
                              }`;
                              return (
                                <Tooltip
                                  key={dateKey}
                                  label={tooltipText}
                                  placement="top"
                                  hasArrow
                                  openDelay={120}
                                  fontSize="11px"
                                  borderRadius="md"
                                  px={2}
                                  py={1}
                                >
                                  <Box
                                    as="button"
                                    type="button"
                                    aria-label={tooltipText}
                                    aria-pressed={isSelected}
                                    w={`${CELL_SIZE}px`}
                                    h={`${CELL_SIZE}px`}
                                    p={0}
                                    borderRadius="2px"
                                    border="none"
                                    bg={levelColors[cell.level]}
                                    cursor="pointer"
                                    outline={
                                      isSelected
                                        ? `2px solid ${selectedRing}`
                                        : isToday
                                        ? `1px solid ${todayRing}`
                                        : "none"
                                    }
                                    outlineOffset={isSelected ? "1px" : "0px"}
                                    transition="transform 0.1s ease, filter 0.1s ease"
                                    _hover={{
                                      transform: "scale(1.3)",
                                      zIndex: 2,
                                      position: "relative",
                                      filter: "brightness(1.06)",
                                    }}
                                    _focusVisible={{
                                      outline: `2px solid ${selectedRing}`,
                                      outlineOffset: "1px",
                                    }}
                                    onClick={() => handleSelectDate(dateKey)}
                                  />
                                </Tooltip>
                              );
                            })}
                          </Flex>
                        ))}
                      </Flex>

                      {calendarLoading && (
                        <Flex
                          position="absolute"
                          inset={0}
                          align="center"
                          justify="center"
                          gap={2}
                          bg={useColorModeValue("rgba(255,255,255,0.45)", "rgba(26,32,44,0.45)")}
                          borderRadius="md"
                        >
                          <Spinner size="xs" color={accentText} thickness="2px" />
                          <Text fontSize="11px" color={textSecondary} fontWeight="500">
                            正在加载年度日历…
                          </Text>
                        </Flex>
                      )}
                    </Box>
                  </Box>
                </Flex>
              </Box>

              <Flex align="center" justify="space-between" mt={2.5} gap={2} wrap="wrap">
                <Text fontSize="10.5px" color={textMuted}>
                  {statsReady && heatmap.stats.activeDays === 0
                    ? `${year} 年暂无听歌记录`
                    : "点击任意日期查看当天播放详情"}
                </Text>

                <HStack spacing="3px" fontSize="10px" color={textMuted} userSelect="none">
                  <Text mr="2px">少</Text>
                  {levelColors.map((bg, idx) => (
                    <Box
                      key={idx}
                      w={`${CELL_SIZE}px`}
                      h={`${CELL_SIZE}px`}
                      borderRadius="2px"
                      bg={bg}
                    />
                  ))}
                  <Text ml="2px">多</Text>
                </HStack>
              </Flex>
            </Box>
          )}
        </Box>

        <SimpleGrid columns={4} spacing={2}>
          <Box
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            borderRadius="xl"
            px={2.5}
            py={2}
          >
            <Text fontSize="10px" color={textMuted} lineHeight="1.2">
              累计听歌
            </Text>
            <Text
              fontSize="sm"
              fontWeight="700"

              mt="3px"
              lineHeight="1.2"
            >
              {total}
            </Text>
          </Box>

          <Box
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            borderRadius="xl"
            px={2.5}
            py={2}
          >
            <Text fontSize="10px" color={textMuted} lineHeight="1.2">
              活跃天数
            </Text>
            <Text
              fontSize="sm"
              fontWeight="700"

              mt="3px"
              lineHeight="1.2"
            >
              {statsReady ? `${heatmap.stats.activeDays} 天` : "—"}
            </Text>
          </Box>

          <Box
            as="button" type="button" disabled={!statsReady || !heatmap.stats.peakDate}
            textAlign="left"
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            borderRadius="xl"
            px={2.5}
            py={2}
            transition="border-color 0.15s ease"
            cursor={statsReady && heatmap.stats.peakDate ? "pointer" : "default"}
            _hover={
              statsReady && heatmap.stats.peakDate ? { borderColor: selectedRing } : undefined
            }
            onClick={
              statsReady && heatmap.stats.peakDate
                ? () => handleSelectDate(heatmap.stats.peakDate as string)
                : undefined
            }
            title={
              statsReady && heatmap.stats.peakDate
                ? `点击跳转至单日最高：${heatmap.stats.peakDate}`
                : undefined
            }
          >
            <Text fontSize="10px" color={textMuted} lineHeight="1.2">
              单日最高
            </Text>
            <Text
              fontSize="sm"
              fontWeight="700"

              mt="3px"
              lineHeight="1.2"
              color={statsReady && heatmap.stats.peakDate ? accentText : textPrimary}
            >
              {statsReady ? `${heatmap.stats.maxDayCount} 次` : "—"}
            </Text>
          </Box>

          <Box
            bg={cardBg}
            borderWidth="1px"
            borderColor={borderColor}
            borderRadius="xl"
            px={2.5}
            py={2}
          >
            <Text fontSize="10px" color={textMuted} lineHeight="1.2">
              最长连听
            </Text>
            <Text
              fontSize="sm"
              fontWeight="700"

              mt="3px"
              lineHeight="1.2"
            >
              {statsReady ? `${heatmap.stats.longestStreak} 天` : "—"}
            </Text>
          </Box>
        </SimpleGrid>
        {selectedDate && <Box
          bg={cardBg}
          borderWidth="1px"
          borderColor={borderColor}
          borderRadius="xl"
          overflow="hidden"
          minW={0}
        >
          <Flex
            align="center"
            justify="space-between"
            px={3.5}
            py={2.5}
            bg={subCardBg}
            borderBottomWidth="1px"
            borderColor={subtleBorder}
            gap={2}
          >
            <HStack spacing={2} minW={0}>
              <Text fontSize="xs" fontWeight="700" noOfLines={1}>
                {selectedDate ? formatChineseDate(selectedDate) : "未选择日期"}
              </Text>
              {selectedDate === todayKey && (
                <Badge
                  bg={accentBg}
                  color={accentText}
                  fontSize="9.5px"
                  fontWeight="600"
                  px={1.5}
                  py="1px"
                  borderRadius="md"
                >
                  今天
                </Badge>
              )}
            </HStack>

            {selectedDate && !dayError && (
              <Text fontSize="11px" color={textMuted}  flexShrink={0}>
                {dayLoading
                  ? selectedDayCountFromHeatmap > 0
                    ? `预计 ${selectedDayCountFromHeatmap} 条`
                    : "加载中…"
                  : `共 ${dayEntries.length} 条记录`}
              </Text>
            )}
          </Flex>

          {!selectedDate ? (
            <Flex direction="column" align="center" justify="center" py={8} px={4} gap={1}>
              <Text fontSize="xs" color={textSecondary} fontWeight="500">
                {calendarLoading
                  ? "正在定位最近听歌日期…"
                  : `${year} 年暂无可展示的播放记录`}
              </Text>
              {!calendarLoading && (
                <Text fontSize="11px" color={textMuted}>
                  可点击上方热力图中的任意日期或切换年份
                </Text>
              )}
            </Flex>
          ) : dayLoading ? (
            <Flex align="center" justify="center" py={8} gap={2}>
              <Spinner size="xs" color={accentText} thickness="2px" />
              <Text fontSize="xs" color={textSecondary}>
                正在加载当日记录…
              </Text>
            </Flex>
          ) : dayError ? (
            <Flex
              direction="column"
              align="center"
              justify="center"
              py={6}
              px={4}
              m={3}
              bg={errorBg}
              borderWidth="1px"
              borderColor={errorBorder}
              borderRadius="lg"
              gap={2.5}
              textAlign="center"
            >
              <Text fontSize="xs" fontWeight="600" color={errorText}>
                {dayError}
              </Text>
              <Button
                size="xs"
                colorScheme="red"
                variant="outline"
                borderRadius="md"
                onClick={() => setDayRefreshKey((v) => v + 1)}
              >
                重试
              </Button>
            </Flex>
          ) : dayEntries.length === 0 ? (
            <Flex direction="column" align="center" justify="center" py={8} px={4} gap={1}>
              <Text fontSize="xs" color={textSecondary} fontWeight="500">
                当天暂无听歌记录
              </Text>
              <Text fontSize="11px" color={textMuted}>
                切换其他高亮日期查看历史播放列表
              </Text>
            </Flex>
          ) : (
            <VStack spacing={0} align="stretch" divider={<Divider borderColor={subtleBorder} />}>
              {dayEntries.map((entry, idx) => {
                const title = entry.music.name || "未知曲目";
                const artistsText =
                  entry.music.artists.length > 0 ? entry.music.artists.join(" / ") : "未知歌手";
                const enqueuerText = entry.enqueuerName || "未知点歌人";
                const serviceLabel = formatServiceLabel(entry.serviceName);
                const isNetease = entry.serviceName === NETEASE_SERVICE;
                const hasPlayableId = entry.music.id.length > 0;
                const canPlay = isNetease && hasPlayableId;
                const { timeText, dateNote } = formatPlayedAt(entry.playedAt, selectedDate);
                const durationText = formatDuration(entry.heardSeconds);
                const listenersList = entry.listeners || [];
                const listenersSummary =
                  listenersList.length === 0
                    ? "听众未知"
                    : listenersList.length <= 3
                    ? listenersList.join("、")
                    : `${listenersList.slice(0, 3).join("、")} 等 ${listenersList.length} 人`;
                const listenersFull = listenersList.length > 3 ? listenersList.join("、") : null;
                const playDisabledReason = !isNetease
                  ? `仅支持网易云音乐按 ID 播放（当前：${serviceLabel}）`
                  : "缺少歌曲 ID，无法播放";

                return (
                  <Flex
                    key={`${entry.playedAt || "t"}-${entry.music.id || "id"}-${idx}`}
                    align="center"
                    gap={2.5}
                    px={3.5}
                    py={2.5}
                    transition="background-color 0.12s ease"
                    _hover={{ bg: hoverRowBg }}
                  >
                    <Box w="56px" flexShrink={0} textAlign="left">
                      <Text
                        fontSize="11px"
                        fontWeight="600"
                        color={textSecondary}

                        lineHeight="1.25"
                      >
                        {timeText}
                      </Text>
                      {dateNote && (
                        <Text
                          fontSize="9.5px"
                          color={textMuted}

                          lineHeight="1.2"
                          mt="2px"
                        >
                          {dateNote}
                        </Text>
                      )}
                    </Box>

                    <Box flex="1" minW={0}>
                      <HStack spacing={1.5} align="center" minW={0}>
                        <Text
                          fontSize="xs"
                          fontWeight="600"
                          color={textPrimary}
                          noOfLines={1}
                          title={title}
                        >
                          {title}
                        </Text>
                        {entry.skipped === true && (
                          <Badge
                            bg={skippedBg}
                            color={skippedColor}
                            fontSize="9.5px"
                            fontWeight="600"
                            px={1.5}
                            py="1px"
                            borderRadius="sm"
                            flexShrink={0}
                            textTransform="none"
                          >
                            已跳过
                          </Badge>
                        )}
                      </HStack>

                      <HStack spacing={1.5} mt="2px" minW={0} align="center">
                        <Text
                          fontSize="11px"
                          color={textSecondary}
                          noOfLines={1}
                          title={artistsText}
                          flexShrink={1}
                        >
                          {artistsText}
                        </Text>
                        <Badge
                          bg={isNetease ? neteaseBg : otherServiceBg}
                          color={isNetease ? neteaseColor : otherServiceColor}
                          fontSize="9px"
                          fontWeight="600"
                          px={1.5}
                          py="0.5px"
                          borderRadius="sm"
                          flexShrink={0}
                          textTransform="none"
                        >
                          {serviceLabel}
                        </Badge>
                      </HStack>

                      <Flex
                        mt="3px"
                        gap={2}
                        wrap="wrap"
                        fontSize="10.5px"
                        color={textMuted}
                        lineHeight="1.3"
                      >
                        <Text noOfLines={1} title={`点歌人：${enqueuerText}`}>
                          点歌：{enqueuerText}
                        </Text>
                        <Text >
                          已听：{durationText}
                        </Text>
                        {listenersFull ? (
                          <Tooltip
                            label={`听众：${listenersFull}`}
                            placement="top"
                            hasArrow
                            openDelay={200}
                            fontSize="11px"
                          >
                            <Text cursor="help" noOfLines={1}>
                              听众：{listenersSummary}
                            </Text>
                          </Tooltip>
                        ) : (
                          <Text noOfLines={1}>听众：{listenersSummary}</Text>
                        )}
                      </Flex>
                    </Box>

                    <Box flexShrink={0}>
                      {canPlay ? (
                        <Tooltip label="播放" placement="left" hasArrow openDelay={200}>
                          <IconButton
                            aria-label={`播放 ${title}`}
                            icon={<RequestText id={entry.music.id} />}
                            size="sm"
                            w="44px"
                            h="28px"
                            minW="28px"
                            borderRadius="full"
                            bg={playBtnBg}
                            color={playBtnColor}
                            _hover={{ bg: playBtnHover, transform: "scale(1.06)" }}
                            _active={{ transform: "scale(0.96)" }}
                            transition="transform 0.12s ease, background-color 0.12s ease"
                            onClick={() => play(entry.music.id)}
                          />
                        </Tooltip>
                      ) : (
                        <Tooltip
                          label={playDisabledReason}
                          placement="left"
                          hasArrow
                          openDelay={150}
                          fontSize="11px"
                        >
                          <Box as="span" display="inline-flex">
                            <IconButton
                              aria-label={playDisabledReason}
                              icon={<PlayIcon />}
                              size="sm"
                              w="28px"
                              h="28px"
                              minW="28px"
                              borderRadius="full"
                              bg={disabledBtnBg}
                              color={disabledBtnColor}
                              isDisabled
                              _disabled={{
                                opacity: 0.7,
                                cursor: "not-allowed",
                              }}
                            />
                          </Box>
                        </Tooltip>
                      )}
                    </Box>
                  </Flex>
                );
              })}
            </VStack>
          )}
        </Box>}
      </VStack>
    </Box>
  );
}
