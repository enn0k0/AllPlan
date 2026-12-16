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
import { externalRanges, occurrenceKey } from './spans';
import { isMultiDay } from './multiday';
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
  /**
   * Teil eines mehrtägigen Eintrags (eigener Termin mit endDate, ganztägig oder mit Uhrzeit, bzw. zerlegter
   * Apple-Termin): id des ganzen Eintrags, erster und letzter Tag. Die Monatsansicht zeigt ihn als Balken.
   */
  span?: { id: string; first: string; last: string };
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
  const xr = externalRanges(data.external);
  const cache = new Map<string, DaySummary>();

  return (date: string) => {
    const hit = cache.get(date);
    if (hit) return hit;
    const entries: DayEntry[] = [];
    const xs = ext.get(date);
    if (xs) for (const x of externalOn({ external: xs }, date)) {
      const it = { kind: 'external' as const, x };
      const r = xr.get(occurrenceKey(x));
      entries.push({ key: `ext:${x.id}`, kind: 'external', title: x.title, color: itemColor(data, it), start: x.start, end: x.end,
        allDay: !!x.allDay, icons: entryIcons(it, iconOpts), ...(r?.multi ? { span: { id: `ext:${r.key}`, first: r.date, last: r.endDate } } : {}) });
    }
    // eigene ganztägige Termine (stehen wie Apple-Ganztägige oben)
    for (const ev of allDayOn(data, date)) {
      const it = { kind: 'event' as const, ev };
      entries.push({ key: `ad:${ev.id}`, kind: 'event', title: ev.title, color: itemColor(data, it), start: 0, end: 1440,
        allDay: true, series: !ev.date, icons: entryIcons(it, iconOpts), ...(isMultiDay(ev) ? { span: { id: `ad:${ev.id}`, first: ev.date!, last: ev.endDate! } } : {}) });
    }
    for (const ev of activeEvents(noExt, date, { external: false })) {
      const it = { kind: 'event' as const, ev };
      entries.push({ key: ev.id, kind: 'event', title: ev.title, color: itemColor(data, it), start: ev.start, end: ev.end,
        series: !ev.date, icons: entryIcons(it, iconOpts), ...(isMultiDay(ev) ? { span: { id: ev.id, first: ev.date!, last: ev.endDate! } } : {}) });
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

/** Zeilen je Tag in der Monatsansicht (Balken und Einträge; die letzte freie Zeile kann „+n“ sein). */
export const MONTH_SLOTS = 5;

/** Mehrtägiger Eintrag als Balken in einer Wochenzeile der Monatsansicht. */
export interface MonthBar {
  key: string;
  entry: DayEntry;
  /** Spalte (0 = Montag) und Zahl der Tage in dieser Woche */
  col: number;
  span: number;
  lane: number;
  from: string;
  to: string;
  /** beginnt vor bzw. endet nach dieser Woche */
  contBefore: boolean;
  contAfter: boolean;
}

export interface MonthCell {
  date: string;
  col: number;
  /** eintägige Einträge in ihrer Zeile */
  items: { entry: DayEntry; lane: number }[];
  /** nicht gezeigte Einträge des Tages (Balken und eintägige); Zeile von „+n“ */
  more: number;
  moreLane: number;
  /** alle Einträge des Tages (Balken mitgezählt) */
  total: number;
}

/**
 * Wochenzeile der Monatsansicht wie in Apple Kalender: Mehrtägige Einträge werden zu durchgehenden Balken über
 * ihre Tage (an den Wochenrändern abgeschnitten), in Zeilen gestapelt (früher Beginn, dann längere zuerst).
 * Eintägige Einträge füllen je Tag die übrigen Zeilen. Balken nutzen höchstens die ersten slots − 1 Zeilen, damit
 * jeder Tag Platz für „+n“ behält; was nicht passt, zählt in „+n“ des jeweiligen Tags. Nichts geht verloren und
 * nichts erscheint doppelt: jeder Eintrag steht genau einmal sichtbar oder in „+n“.
 */
export function monthWeekLayout(week: string[], summarize: (date: string) => DaySummary, slots = MONTH_SLOTS): { bars: MonthBar[]; cells: MonthCell[] } {
  const sums = week.map(d => summarize(d));
  const spans = new Map<string, { entry: DayEntry; cols: number[] }>();
  sums.forEach((s, i) => {
    for (const e of s.entries) {
      if (!e.span) continue;
      const cur = spans.get(e.span.id);
      if (cur) cur.cols.push(i); else spans.set(e.span.id, { entry: e, cols: [i] });
    }
  });
  const bars: MonthBar[] = [];
  const asBar = new Set<string>();
  for (const [id, { entry, cols }] of spans) {
    const a = Math.min(...cols), b = Math.max(...cols);
    // nur lückenlose Folgen als Balken (sonst bleiben es eintägige Einträge)
    if (cols.length !== b - a + 1) continue;
    asBar.add(id);
    const sp = entry.span!;
    bars.push({ key: `bar:${id}:${week[a]}`, entry, col: a, span: b - a + 1, lane: 0, from: week[a], to: week[b],
      contBefore: sp.first < week[a], contAfter: sp.last > week[b] });
  }
  // Zeilen vergeben: früherer Beginn, längere, ganztägige, dann nach Titel
  bars.sort((x, y) => x.col - y.col || y.span - x.span || Number(!!y.entry.allDay) - Number(!!x.entry.allDay)
    || x.entry.start - y.entry.start || x.entry.title.localeCompare(y.entry.title) || x.key.localeCompare(y.key));
  const laneEnd: number[] = [];
  for (const bar of bars) {
    let lane = laneEnd.findIndex(e => e < bar.col);
    if (lane < 0) lane = laneEnd.length;
    laneEnd[lane] = bar.col + bar.span - 1;
    bar.lane = lane;
  }
  const shownBars = bars.filter(b => b.lane < slots - 1);
  const cells: MonthCell[] = sums.map((s, i) => {
    const covering = bars.filter(b => b.col <= i && i < b.col + b.span);
    const used = new Set(covering.filter(b => b.lane < slots - 1).map(b => b.lane));
    const hidden = covering.length - used.size;
    const free = Array.from({ length: slots }, (_, k) => k).filter(k => !used.has(k));
    const singles = s.entries.filter(e => !(e.span && asBar.has(e.span.id)));
    const fits = hidden === 0 && singles.length <= free.length;
    const n = fits ? singles.length : free.length - 1;
    return {
      date: week[i], col: i,
      items: singles.slice(0, n).map((entry, k) => ({ entry, lane: free[k] })),
      more: fits ? 0 : singles.length - n + hidden,
      moreLane: free[free.length - 1],
      total: s.entries.length,
    };
  });
  return { bars: shownBars, cells };
}
