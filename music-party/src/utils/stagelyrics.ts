import type { LyricLine } from '@applemusic-like-lyrics/core';

export function stageLines(original: {time: number; text: string; translation?: string}[], yrc: string, duration: number): LyricLine[] {
  const timed: LyricLine[] = [];
  for (const row of yrc.split(/\r?\n/)) {
    const header = /^\[(\d+),(\d+)\]/.exec(row);
    if (!header) continue;
    const words = Array.from(row.matchAll(/\((\d+),(\d+),\d+\)([\s\S]*?)(?=\(\d+,\d+,\d+\)|$)/g), m => ({startTime: +m[1], endTime: +m[1] + +m[2], word: m[3]}));
    if (!words.some(w => w.word.trim())) continue;
    const startTime = +header[1];
    const match = original.find(line => Math.abs(line.time * 1000 - startTime) <= 120 && line.translation)
      ?? original.find(line => line.translation && line.text.replace(/\s/g, '') === words.map(w => w.word).join('').replace(/\s/g, ''));
    timed.push({ words, startTime, endTime: startTime + +header[2], translatedLyric: match?.translation ?? '', romanLyric: '', isBG: false, isDuet: false });
  }
  if (timed.length) return timed.sort((a,b) => a.startTime - b.startTime);
  return original.filter(line => line.text).map((line,i,lines) => {
    const startTime = Math.round(line.time * 1000);
    const endTime = Math.max(startTime + 1, lines[i+1] ? Math.round(lines[i+1].time * 1000) : duration || startTime + 5000);
    return { words: [{word: line.text, startTime, endTime}], startTime, endTime, translatedLyric: line.translation ?? '', romanLyric: '', isBG: false, isDuet: false };
  });
}
