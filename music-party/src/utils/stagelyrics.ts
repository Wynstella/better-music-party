import type { LyricLine } from '@applemusic-like-lyrics/core';

type SourceLyricLine = { time: number; text: string; translation?: string; roman?: string };

type LineMeta = {
  isBG: boolean;
  isDuet?: boolean;
  singerKey?: string;
};

function matchSecondary(original: SourceLyricLine[], startTime: number, lineText: string, field: 'translation' | 'roman'): string {
  const matched = original.find(line => Math.abs(line.time * 1000 - startTime) <= 120 && line[field])
    ?? original.find(line => line[field] && line.text.replace(/\s/g, '') === lineText);
  return matched?.[field] ?? '';
}

function isParenthetical(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const stack: string[] = [];
  let hasContent = false;
  for (const ch of trimmed) {
    if (ch === '(') stack.push(')');
    else if (ch === '（') stack.push('）');
    else if (ch === ')' || ch === '）') {
      if (stack.pop() !== ch) return false;
    } else if (!/\s/.test(ch)) {
      if (!stack.length) return false;
      hasContent = true;
    }
  }
  return stack.length === 0 && hasContent;
}

function parseLineMeta(raw: string): LineMeta {
  let rest = raw.trim();
  let isBG = false;
  let isDuet: boolean | undefined;
  let singerKey: string | undefined;

  for (let i = 0; i < 2; i += 1) {
    if (!isBG) {
      const bgMatch = /^(?:[\[【]\s*(?:bg|backing|和声)\s*[\]】]|(?:bg|backing)\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (bgMatch) {
        isBG = true;
        rest = bgMatch[1].trim();
        continue;
      }
    }
    if (isDuet === undefined && !singerKey) {
      const numberedMatch = /^(?:[\[【(]\s*(?:v|voice|singer)\s*([1-9]\d*)\s*[\]】)]|(?:v|voice|singer)\s*([1-9]\d*)\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (numberedMatch) {
        const index = +(numberedMatch[1] ?? numberedMatch[2]);
        singerKey = `v:${index}`;
        isDuet = index >= 2;
        rest = numberedMatch[3].trim();
        continue;
      }
      const letterMatch = /^(?:[\[【]\s*(?:singer|voice)\s*([a-z])\s*[\]】]|(?:singer|voice)\s*([a-z])\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (letterMatch) {
        const label = (letterMatch[1] ?? letterMatch[2]).toLowerCase();
        singerKey = `singer:${label}`;
        rest = letterMatch[3].trim();
        continue;
      }
      const duetMatch = /^(?:[\[【]\s*duet\s*[\]】]|duet\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (duetMatch) {
        isDuet = true;
        rest = duetMatch[1].trim();
        continue;
      }
      const togetherMatch = /^(?:[\[【]\s*(?:合|合唱|both|all)\s*[\]】]|(?:合|合唱|both|all)\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (togetherMatch) {
        isDuet = false;
        rest = togetherMatch[1].trim();
        continue;
      }
      const maleMatch = /^(?:[\[【]\s*(?:男|男声|male)\s*[\]】]|(?:男|男声|male)\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (maleMatch) {
        singerKey = 'tag:m';
        rest = maleMatch[1].trim();
        continue;
      }
      const femaleMatch = /^(?:[\[【]\s*(?:女|女声|female)\s*[\]】]|(?:女|女声|female)\s*[:：])\s*([\s\S]+)$/i.exec(rest);
      if (femaleMatch) {
        singerKey = 'tag:f';
        rest = femaleMatch[1].trim();
        continue;
      }
    }
    break;
  }

  if (!isBG && isParenthetical(rest)) {
    isBG = true;
  }

  return { isBG, isDuet, singerKey };
}

function finalizeLines(entries: Array<{ line: LyricLine; meta: LineMeta }>): LyricLine[] {
  const seenSingers: string[] = [];
  for (const { meta } of entries) {
    if (meta.isDuet === undefined && meta.singerKey && !seenSingers.includes(meta.singerKey)) {
      seenSingers.push(meta.singerKey);
    }
  }
  const primarySinger = seenSingers.length >= 2 ? seenSingers[0] : undefined;
  return entries.map(({ line, meta }) => ({
    ...line,
    isBG: meta.isBG,
    isDuet: meta.isDuet ?? (primarySinger !== undefined && meta.singerKey !== undefined && meta.singerKey !== primarySinger),
  }));
}

export function stageLines(original: SourceLyricLine[], yrc: string, duration: number): LyricLine[] {
  const timed: Array<{ line: LyricLine; meta: LineMeta }> = [];
  for (const row of yrc.split(/\r?\n/)) {
    const header = /^\[(\d+),(\d+)\]/.exec(row);
    if (!header) continue;
    const words = Array.from(row.matchAll(/\((\d+),(\d+),\d+\)([\s\S]*?)(?=\(\d+,\d+,\d+\)|$)/g), m => ({startTime: +m[1], endTime: +m[1] + +m[2], word: m[3]}));
    if (!words.some(w => w.word.trim())) continue;
    const startTime = +header[1];
    const rawText = words.map(w => w.word).join('');
    const lineText = rawText.replace(/\s/g, '');
    timed.push({
      line: {
        words,
        startTime,
        endTime: startTime + +header[2],
        translatedLyric: matchSecondary(original, startTime, lineText, 'translation'),
        romanLyric: matchSecondary(original, startTime, lineText, 'roman'),
        isBG: false,
        isDuet: false,
      },
      meta: parseLineMeta(rawText),
    });
  }
  if (timed.length) {
    timed.sort((a, b) => a.line.startTime - b.line.startTime);
    return finalizeLines(timed);
  }
  return finalizeLines(original.filter(line => line.text).map((line, i, lines) => {
    const startTime = Math.round(line.time * 1000);
    const endTime = Math.max(startTime + 1, lines[i + 1] ? Math.round(lines[i + 1].time * 1000) : duration || startTime + 5000);
    return {
      line: {
        words: [{word: line.text, startTime, endTime}],
        startTime,
        endTime,
        translatedLyric: line.translation ?? '',
        romanLyric: line.roman ?? '',
        isBG: false,
        isDuet: false,
      },
      meta: parseLineMeta(line.text),
    };
  }));
}