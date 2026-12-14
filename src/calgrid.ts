/**
 * Datumsraster und Tageszusammenfassungen für Monats- und Jahresansicht (reine Funktionen, ohne React).
 */
import { activeEvents, absenceOn, blockTask, externalOn, titleOf, windowsOn } from './scheduler';
import { goalGroups } from './goalgroup';
import { placeById } from './places';
import { allDayOn } from './allday';
import { safeHex } from './appleCalendars';
import { itemColor } from './DayColumn';
import { EntryIconInfo, entryIcons, recurringExternal } from './entryIcon';
import { addDays, pad, parseISODate, weekStartOf } from './time';
import { Absence, Block, Data, ExternalEvent } from './types';

export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** Wochentags-Initialen, 0 = Montag */
export const WEEKDAY_LETTERS = ['M', 'D', 'M', 'D', 'F', 'S', 'S'];

/** Erster Tag des Monats von `date` ('YYYY-MM-01'). */
export const monthStartOf = (date: string) => `${date.slice(0, 7)}-01`;

/** Gleicher Tag n Monate später; am Monatsende auf den letzten Tag begrenzt (31.1. + 1 → 28./29.2.). */
export function addMonths(date: string, n: number) {
  const d = parseISODate(date);
  const total = d.getFullYear() * 12 + d.getMonth() + n;
  const y = Math.floor(total / 12), m = total - y * 12;
  const last = new Date(y, m + 1, 0).getDate();
  return `${y}-${pad(m + 1)}-${pad(Math.min(d.getDate(), last))}`;
}

/** „Dezember 2026“ */
export const monthLabel = (date: string) => `${MONTHS[parseISODate(date).getMonth()]} ${date.slice(0, 4)}`;

/**
 * Monatsraster: ganze Wochen (Montag zuerst) von der Woche des Ersten bis zur Woche des Letzten,
 * also mit Tagen des Vor- und Folgemonats am Rand (4–6 Zeilen).
 */
export function monthGrid(date: string): string[][] {
  const first = monthStartOf(date);
  const last = addDays(addMonths(first, 1), -1);
  const weeks: string[][] = [];
  for (let ws = weekStartOf(first); ws <= last; ws = addDays(ws, 7))
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(ws, i)));
  return weeks;
}

/** Die 12 Monate eines Jahres, je mit Monatsanfang und Raster. */
export const yearLayout = (year: number) =>
  Array.from({ length: 12 }, (_, m) => {
    const start = `${year}-${pad(m + 1)}-01`;
    return { month: m, start, weeks: monthGrid(start) };
  });

/** Ein Eintrag eines Tages, wie ihn Monats- und Jahresansicht zeigen. */
export interface DayEntry {
  key: string;
  kind: 'event' | 'block' | 'external';
  title: string;
  color: string;
  start: number;
  end: number;
  allDay?: boolean;
  /** wöchentlicher Termin */
  series?: boolean;
  status?: Block['status'];
  /** Typ-Symbole wie in Woche/Tag (siehe entryIcon.tsx) */
  icons: EntryIconInfo[];
}

export interface DaySummary {
  date: string;
  entries: DayEntry[];
  absence?: Absence;
  /** Verschiedene Farben der Einträge in Reihenfolge des Auftretens (für Punkte). */
  colors: string[];
  /** Zeitfenster an Orten (nur dezent angezeigt; keine Einträge). */
  windows: { key: string; name: string; color: string; start: number; end: number }[];
}


/**
 * Liefert eine Funktion date → DaySummary mit Zwischenspeicher je Tag. Blöcke und Apple-Termine werden
 * einmal nach Datum gruppiert; so kostet ein Jahr O(365 · Termine + Blöcke) statt O(365 · alles).
 */
export function makeSummarizer(data: Data): (date: string) => DaySummary {
  const blocks = new Map<string, Block[]>();
  for (const b of data.blocks) {
    if (b.status === 'skipped') continue;
    const list = blocks.get(b.date);
    if (list) list.push(b); else blocks.set(b.date, [b]);
  }
  const ext = new Map<string, ExternalEvent[]>();
  for (const x of data.external ?? []) {
    const list = ext.get(x.date);
    if (list) list.push(x); else ext.set(x.date, [x]);
  }
  const noExt = { ...data, external: undefined };
  const iconOpts = { highlightApple: !!data.settings.highlightApple, recurringExternal: recurringExternal(data.external) };
  const cache = new Map<string, DaySummary>();

  return (date: string) => {
    const hit = cache.get(date);
    if (hit) return hit;
    const entries: DayEntry[] = [];
    const xs = ext.get(date);
    if (xs) for (const x of externalOn({ external: xs }, date)) {
      const it = { kind: 'external' as const, x };
      entries.push({ key: `ext:${x.id}`, kind: 'external', title: x.title, color: itemColor(data, it), start: x.start, end: x.end,
        allDay: !!x.allDay, icons: entryIcons(it, iconOpts) });
    }
    // eigene ganztägige Termine (stehen wie Apple-Ganztägige oben)
    for (const ev of allDayOn(data, date)) {
      const it = { kind: 'event' as const, ev };
      entries.push({ key: `ad:${ev.id}`, kind: 'event', title: ev.title, color: itemColor(data, it), start: 0, end: 1440,
        allDay: true, series: !ev.date, icons: entryIcons(it, iconOpts) });
    }
    for (const ev of activeEvents(noExt, date, { external: false })) {
      const it = { kind: 'event' as const, ev };
      entries.push({ key: ev.id, kind: 'event', title: ev.title, color: itemColor(data, it), start: ev.start, end: ev.end,
        series: !ev.date, icons: entryIcons(it, iconOpts) });
    }
    // Zielblock mit Aufgaben („Block im Block“): kompakt als ein Eintrag „Ziel: Aufgabe A, Aufgabe B“
    const dayBlocks = blocks.get(date) ?? [];
    const groups = goalGroups(dayBlocks);
    const inGroup = new Set(groups.flat().map(b => b.id));
    for (const g of groups) {
      const b = g[0];
      const it = { kind: 'block' as const, b: { ...b, projectTask: undefined } };
      const tasks = [...new Set(g.map(x => blockTask(data, x)?.title).filter((t): t is string => !!t))];
      const goal = data.goals.find(x => x.id === b.source.id)?.title ?? '';
      entries.push({ key: `grp:${b.id}`, kind: 'block', title: `${goal}: ${tasks.join(', ')}`, color: itemColor(data, it), start: b.start,
        end: g[g.length - 1].end, status: g.every(x => x.status === 'done') ? 'done' : g.find(x => x.status !== 'done')!.status, icons: entryIcons(it, iconOpts) });
    }
    for (const b of dayBlocks) {
      if (inGroup.has(b.id)) continue;
      const it = { kind: 'block' as const, b };
      entries.push({ key: b.id, kind: 'block', title: titleOf(data, b), color: itemColor(data, it), start: b.start, end: b.end,
        status: b.status, icons: entryIcons(it, iconOpts) });
    }
    // Ganztägige zuerst, dann nach Beginn
    entries.sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.start - b.start || a.end - b.end);
    const colors: string[] = [];
    for (const e of entries) if (!colors.includes(e.color)) colors.push(e.color);
    const windows = windowsOn(data, date).map(w => {
      const p = placeById(data, w.placeId)!;
      return { key: w.id, name: p.name, color: safeHex(p.color) ?? 'var(--event)', start: w.start, end: w.end };
    });
    const s: DaySummary = { date, entries, absence: absenceOn(data, date), colors, windows };
    cache.set(date, s);
    return s;
  };
}
