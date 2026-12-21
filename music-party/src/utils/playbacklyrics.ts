export type LyricLine = { time: number; text: string; translation?: string; roman?: string };

function parseLyrics(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const row of source.split(/\r?\n/)) {
    const text = row.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '').trim();
    for (const tag of Array.from(row.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g))) {
      lines.push({ time: Number(tag[1]) * 60 + Number(tag[2]) + (tag[3] ? Number(`0.${tag[3]}`) : 0), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function attachSecondary(
  lines: LyricLine[],
  source: string,
  field: 'translation' | 'roman',
  accept?: (matchText: string, lineText: string) => boolean,
) {
  if (!source) return;
  const secondary = parseLyrics(source).filter(line => line.text);
  let cursor = 0;
  for (let i = 0; i < lines.length && cursor < secondary.length; i++) {
    const line = lines[i];
    if (!line.text) continue;
    while (cursor < secondary.length && secondary[cursor].time < line.time - 0.12) cursor++;
    const match = secondary[cursor];
    if (!match || Math.abs(match.time - line.time) > 0.12) continue;
    const next = lines[i + 1];
    if (next && Math.abs(next.time - match.time) < Math.abs(line.time - match.time)) continue;
    if (match.text !== line.text && (!accept || accept(match.text, line.text))) line[field] = match.text;
    cursor++;
  }
}

export function bilingualLyrics(original: string, translated: string, roman = ''): LyricLine[] {
  const lines = parseLyrics(original);
  attachSecondary(lines, translated, 'translation', text => /[\u3400-\u9fff]/.test(text));
  attachSecondary(lines, roman, 'roman');
  return lines;
}
export function formatTime(value: number) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
