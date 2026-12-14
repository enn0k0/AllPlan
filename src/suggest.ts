/**
 * Vorschläge beim Tippen (wie „Vorschläge“ in Apple Kalender): Beim Anlegen eines Termins oder einer Aufgabe
 * zeigt das Titelfeld frühere und vorhandene Einträge mit passendem Titel. Wählt man einen, übernimmt das Formular
 * Titel und – wie Apple – die Eigenschaften des zuletzt verwendeten passenden Eintrags: Dauer (Beginn bleibt),
 * ganztägig, Ort, Apple-Kalender, Erinnerungen, Anfahrt/Rückweg. Notizen und Links werden nicht übernommen.
 *
 * Quellen: feste Termine (auch vergangene), Zeitfenster (Titel = Ort), Termine aus Apple (`data.external`),
 * Aufgaben, Ziele (mit ihren Blöcken), Projektaufgaben und Orte. Gleiche Titel (ohne Groß-/Kleinschreibung,
 * Umlaute ≙ ae/oe/ue, ß ≙ ss, Akzente) werden zusammengefasst; gezählt wird, wie oft der Titel vorkommt.
 *
 * Rangfolge: erst Art des Treffers (genau > Titel beginnt mit der Eingabe > ein Wort beginnt damit > enthält sie),
 * dann Häufigkeit und Aktualität. Höchstens SUGGEST_LIMIT Vorschläge. Rein lokal, kein Netz.
 * Der Index wird je Datenstand einmal gebaut (WeakMap) und ist auch für Tausende Einträge schnell genug.
 */
import { assignableCalendars, safeHex } from './appleCalendars';
import { placeLocation } from './places';
import { alarmsText } from './extras';
import { addDays, fmtDay, fmtDuration, minToHm, parseISODate, weekdayOf, WEEKDAYS } from './time';
import { CalendarExtras, Data, FixedEvent, ID, Place, TASK_COLOR, TimeWindow } from './types';
import type { QuickResult } from './quickadd';

export const SUGGEST_LIMIT = 6;

export type SuggestKind = 'event' | 'external' | 'window' | 'task' | 'goal' | 'project' | 'place';

/** Was ein Vorschlag in ein neues Formular übernimmt (alles optional; fehlt = Formular bleibt, wie es ist). */
export interface SuggestAttrs {
  /** Dauer in Minuten (Termine: Ende − Beginn; Aufgaben: Blocklänge; Ziele: Einheit). */
  duration?: number;
  allDay?: boolean;
  location?: string;
  placeId?: ID;
  /** Nur wenn der Kalender noch zuweisbar ist (`data.appleCalendars`). */
  appleCalendar?: string;
  alarms?: number[];
  travelBefore?: number;
  travelAfter?: number;
  /** Aufgaben: Aufwand, Priorität, Blocklänge, Tageszeit, Ortsvorlieben. */
  minutes?: number;
  priority?: 1 | 2 | 3;
  chunkMinutes?: number;
  window?: TimeWindow;
  preferredPlaces?: ID[];
  excludedPlaces?: ID[];
}

export interface Suggestion {
  /** Normalisierter Titel (Schlüssel der Zusammenfassung). */
  key: string;
  /** Titel in der Schreibweise des zuletzt verwendeten Eintrags. */
  title: string;
  /** Art des zuletzt verwendeten Eintrags. */
  kind: SuggestKind;
  /** Wie oft der Titel vorkommt. */
  count: number;
  /** Datum des zuletzt verwendeten Eintrags ('YYYY-MM-DD', '' = unbekannt). */
  date: string;
  /** Zusatzzeile, z. B. „Di 18:00–19:30 · 📍 Uni · Privat“. */
  hint: string;
  /** Farbe (Kalender, Ziel, Ort …) „#RRGGBB“ oder CSS-Variable. */
  color: string;
  attrs: SuggestAttrs;
}

/** Normalisierung für Vergleich und Zusammenfassung: klein, Umlaute ≙ ae/oe/ue, ß ≙ ss, ohne Akzente, ein Leerzeichen. */
export function normTitle(s: string): string {
  return s
    .toLocaleLowerCase('de-DE')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([aou])e/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Occ {
  key: string;
  title: string;
  kind: SuggestKind;
  /** Bezugsdatum für „zuletzt“ ('' = unbekannt). */
  date: string;
  /** Wie oft zählt dieser Eintrag. */
  weight: number;
  hint: string;
  color: string;
  attrs: SuggestAttrs;
}

interface Entry {
  key: string;
  /** Wörter des normalisierten Titels (für „ein Wort beginnt mit …“). */
  words: string[];
  count: number;
  best: Occ;
}

export interface SuggestIndex {
  titles: Entry[];
  locations: Entry[];
  today: string;
}

const clean = <T extends object>(x: T): T => {
  const out = {} as T;
  for (const [k, v] of Object.entries(x)) if (v !== undefined && v !== '' && !(Array.isArray(v) && !v.length && k !== 'alarms')) (out as Record<string, unknown>)[k] = v;
  return out;
};

/** Dauer als Text für die Zusatzzeile: „18:00–19:30“. */
const span = (start: number, end: number) => `${minToHm(start)}–${minToHm(end)}`;

/**
 * Welches Vorkommen gilt als „zuletzt verwendet“: das jüngste bis heute; liegen alle in der Zukunft, das nächste.
 * Ergebnis als Zahl zum Vergleichen (größer = besser).
 */
function recencyRank(date: string, today: string): number {
  if (!date) return -1e9;
  const t = parseISODate(date).getTime() / 864e5;
  const now = parseISODate(today).getTime() / 864e5;
  return t <= now ? t - now : -(t - now) - 0.5;
}

/** Aktualität 0…1 (heute/zukünftig = 1, vor 30 Tagen = 0,5 …). */
function recencyScore(date: string, today: string): number {
  if (!date) return 0;
  const ago = (parseISODate(today).getTime() - parseISODate(date).getTime()) / 864e5;
  return 1 / (1 + Math.max(0, ago) / 30);
}

function collect(data: Data, today: string): { titles: Occ[]; locations: Occ[] } {
  const titles: Occ[] = [];
  const locations: Occ[] = [];
  const places = Array.isArray(data.places) ? data.places : [];
  const placeOf = (id: ID | undefined): Place | undefined => (id ? places.find(p => p.id === id) : undefined);
  const cals = assignableCalendars(data);
  const calOf = (id: string | undefined) => (id ? cals.find(c => c.id === id) : undefined);
  const where = (placeId: ID | undefined, location: string | undefined) => {
    const p = placeOf(placeId);
    const text = p ? p.name : location?.trim();
    return text ? `📍 ${text}` : '';
  };
  const join = (...parts: (string | undefined | false)[]) => parts.filter(Boolean).join(' · ');
  const addLoc = (placeId: ID | undefined, location: string | undefined, date: string) => {
    const p = placeOf(placeId);
    const text = (p ? p.name : location ?? '').trim();
    if (!text) return;
    locations.push({
      key: normTitle(text), title: text, kind: p ? 'place' : 'event', date, weight: 1,
      hint: p ? join('Ort', p.address && p.address.trim()) : '', color: safeHex(p?.color) ?? 'var(--event)',
      attrs: p ? { placeId: p.id } : { location: text },
    });
  };
  // Letztes Datum je Ziel/Aufgabe aus den Blöcken (Aufgaben und Ziele haben kein eigenes Datum)
  const lastBlock = new Map<string, { date: string; n: number; start: number; end: number }>();
  for (const b of Array.isArray(data.blocks) ? data.blocks : []) {
    if (!b?.source) continue;
    const k = `${b.source.type}:${b.source.id}`;
    const cur = lastBlock.get(k);
    if (!cur) lastBlock.set(k, { date: b.date, n: 1, start: b.start, end: b.end });
    else {
      cur.n++;
      if (recencyRank(b.date, today) > recencyRank(cur.date, today)) Object.assign(cur, { date: b.date, start: b.start, end: b.end });
    }
  }

  for (const ev of Array.isArray(data.events) ? data.events : []) {
    if (!ev || typeof ev.title !== 'string') continue;
    const weekly = !ev.date;
    const allDay = !!ev.allDay;
    if (ev.kind === 'window') {
      const p = placeOf(ev.placeId);
      if (!p) continue;
      const date = weekly ? today : ev.date!;
      titles.push({
        key: normTitle(p.name), title: p.name, kind: 'window', date, weight: weekly ? 3 : 1,
        hint: join('Zeitfenster', (weekly ? (ev.weekdays ?? []).map(w => WEEKDAYS[w]).join(', ') : WEEKDAYS[weekdayOf(date)]) + ' ' + span(ev.start, ev.end)),
        color: safeHex(p.color) ?? 'var(--event)',
        attrs: clean({ duration: ev.endDate ? undefined : ev.end - ev.start, placeId: p.id, appleCalendar: calOf(ev.appleCalendar)?.id }),
      });
      continue;
    }
    if (!ev.title.trim()) continue;
    // Wöchentliche Serien sind „aktuell“ und zählen mehr als ein einzelner Termin
    const date = weekly ? today : ev.date!;
    const cal = calOf(ev.appleCalendar);
    const days = weekly ? [...(ev.weekdays ?? [])].sort((a, b) => a - b).map(w => WEEKDAYS[w]).join(', ') : WEEKDAYS[weekdayOf(date)];
    titles.push({
      key: normTitle(ev.title), title: ev.title.trim(), kind: 'event', date, weight: weekly ? 3 : 1,
      hint: join(`${days} ${allDay ? 'ganztägig' : ev.endDate ? `${minToHm(ev.start)} – ${fmtDay(ev.endDate)} ${minToHm(ev.end)}` : span(ev.start, ev.end)}`,
        where(ev.placeId, ev.location), cal?.name),
      color: safeHex(cal?.color) ?? 'var(--event)',
      attrs: clean({
        duration: allDay || ev.endDate ? undefined : ev.end - ev.start, allDay: allDay || undefined,
        location: placeOf(ev.placeId) ? undefined : ev.location?.trim(), placeId: placeOf(ev.placeId)?.id,
        appleCalendar: cal?.id, alarms: ev.alarms, travelBefore: ev.travelBefore, travelAfter: ev.travelAfter,
      }),
    });
    addLoc(ev.placeId, ev.location, date);
  }

  const seenExt = new Set<string>();
  for (const x of Array.isArray(data.external) ? data.external : []) {
    if (!x || typeof x.title !== 'string' || !x.title.trim() || typeof x.date !== 'string') continue;
    // Mehrtägige Termine stehen je Tag in der Liste: nur einmal zählen
    const k = `${x.uid}|${x.title}|${x.allDay ? '' : x.start}`;
    const dayKey = `${k}|${x.date}`;
    if (seenExt.has(dayKey) || seenExt.has(`${k}|${addDays(x.date, -1)}`)) { seenExt.add(dayKey); continue; }
    seenExt.add(dayKey);
    const cal = calOf(x.calendarId);
    titles.push({
      key: normTitle(x.title), title: x.title.trim(), kind: 'external', date: x.date, weight: 1,
      hint: join(`${WEEKDAYS[weekdayOf(x.date)]} ${x.allDay ? 'ganztägig' : span(x.start, x.end)}`, where(undefined, x.location), typeof x.calendar === 'string' ? x.calendar : undefined),
      color: safeHex(x.color) ?? 'var(--event)',
      attrs: clean({
        duration: x.allDay || x.end <= x.start ? undefined : x.end - x.start, allDay: x.allDay || undefined,
        location: x.location?.trim(), appleCalendar: cal?.id, alarms: Array.isArray(x.alarms) ? x.alarms : undefined,
      }),
    });
    addLoc(undefined, x.location, x.date);
  }

  for (const t of Array.isArray(data.tasks) ? data.tasks : []) {
    if (!t || typeof t.title !== 'string' || !t.title.trim()) continue;
    const lb = lastBlock.get(`task:${t.id}`);
    const date = lb?.date ?? t.deadline ?? (t.done ? '' : today);
    const cal = calOf(t.appleCalendar);
    titles.push({
      key: normTitle(t.title), title: t.title.trim(), kind: 'task', date, weight: 1,
      hint: join('Aufgabe', fmtDuration(t.minutes), where(t.placeId, t.location), cal?.name),
      color: safeHex(cal?.color) ?? TASK_COLOR,
      attrs: clean({
        duration: Math.min(t.minutes, t.chunkMinutes ?? 120) || undefined, minutes: t.minutes, priority: t.priority,
        chunkMinutes: t.chunkMinutes, window: t.window, preferredPlaces: t.preferredPlaces, excludedPlaces: t.excludedPlaces,
        location: placeOf(t.placeId) ? undefined : t.location?.trim(), placeId: placeOf(t.placeId)?.id, appleCalendar: cal?.id, alarms: t.alarms,
      }),
    });
    addLoc(t.placeId, t.location, date);
  }

  for (const g of Array.isArray(data.goals) ? data.goals : []) {
    if (!g || typeof g.title !== 'string' || !g.title.trim()) continue;
    const lb = lastBlock.get(`goal:${g.id}`);
    const cal = calOf(g.appleCalendar);
    titles.push({
      key: normTitle(g.title), title: g.title.trim(), kind: 'goal', date: lb?.date ?? today, weight: 1 + Math.min(lb?.n ?? 0, 20) / 4,
      hint: join('Ziel', `${fmtDuration(g.sessionMinutes)} je Einheit`, where(g.placeId, g.location), cal?.name),
      color: safeHex(cal?.color) ?? safeHex(g.color) ?? 'var(--accent)',
      attrs: clean({
        duration: g.sessionMinutes || undefined, location: placeOf(g.placeId) ? undefined : g.location?.trim(), placeId: placeOf(g.placeId)?.id,
        appleCalendar: cal?.id, alarms: g.alarms, preferredPlaces: g.preferredPlaces, excludedPlaces: g.excludedPlaces,
      }),
    });
    addLoc(g.placeId, g.location, lb?.date ?? today);
  }

  for (const t of Array.isArray(data.projectTasks) ? data.projectTasks : []) {
    if (!t || typeof t.title !== 'string' || !t.title.trim()) continue;
    const lb = lastBlock.get(`project:${t.id}`);
    titles.push({
      key: normTitle(t.title), title: t.title.trim(), kind: 'project', date: lb?.date ?? t.deadline ?? '', weight: 0.5,
      hint: join(`Projekt ${t.project}`, t.minutes ? fmtDuration(t.minutes) : ''),
      color: safeHex(t.color) ?? TASK_COLOR,
      attrs: clean({ duration: t.minutes ? Math.min(t.minutes, t.chunkMinutes ?? 120) : undefined, minutes: t.minutes || undefined }),
    });
  }

  for (const p of places) {
    if (!p || typeof p.name !== 'string' || !p.name.trim()) continue;
    // Orte immer als Ortsvorschlag (verknüpft); Gewicht 2, damit sie vor gleich geschriebenem freiem Text kommen
    locations.push({
      key: normTitle(p.name), title: p.name.trim(), kind: 'place', date: today, weight: 2,
      hint: join('Ort', p.address?.trim() && placeLocation(p)), color: safeHex(p.color) ?? 'var(--event)', attrs: { placeId: p.id },
    });
  }
  return { titles, locations };
}

/** Fasst Vorkommen mit gleichem normalisiertem Titel zusammen; Eigenschaften vom zuletzt verwendeten. */
function merge(list: Occ[], today: string, prefer?: (o: Occ) => number): Entry[] {
  const map = new Map<string, Entry>();
  for (const o of list) {
    if (!o.key) continue;
    const cur = map.get(o.key);
    if (!cur) { map.set(o.key, { key: o.key, words: o.key.split(/[\s\-–/,.:;()]+/).filter(Boolean), count: o.weight, best: o }); continue; }
    cur.count += o.weight;
    const a = (prefer?.(o) ?? 0) - (prefer?.(cur.best) ?? 0);
    if (a > 0 || (a === 0 && recencyRank(o.date, today) > recencyRank(cur.best.date, today))) cur.best = o;
  }
  return [...map.values()];
}

const cache = new WeakMap<Data, Map<string, SuggestIndex>>();

/** Index über alle Einträge (je Datenstand und Tag zwischengespeichert). */
export function suggestIndex(data: Data, today: string): SuggestIndex {
  let byDay = cache.get(data);
  if (!byDay) { byDay = new Map(); cache.set(data, byDay); }
  const hit = byDay.get(today);
  if (hit) return hit;
  const { titles, locations } = collect(data, today);
  // Bei Orten gewinnt der verknüpfte Ort vor freiem Text gleichen Namens
  const idx: SuggestIndex = { titles: merge(titles, today), locations: merge(locations, today, o => (o.kind === 'place' ? 1 : 0)), today };
  byDay.set(today, idx);
  return idx;
}

/** 4 = genau, 3 = Titel beginnt mit der Eingabe, 2 = ein Wort beginnt damit, 1 = enthält sie, 0 = kein Treffer. */
function matchClass(e: Entry, q: string): number {
  if (e.key === q) return 4;
  if (e.key.startsWith(q)) return 3;
  if (!q.includes(' ') && e.words.some(w => w.startsWith(q))) return 2;
  return q.length >= 2 && e.key.includes(q) ? 1 : 0;
}

export interface SuggestOptions {
  limit?: number;
  /** Nur diese Arten (des zuletzt verwendeten Eintrags) anbieten. */
  kinds?: SuggestKind[];
}

function rank(entries: Entry[], query: string, today: string, opts: SuggestOptions = {}): Suggestion[] {
  const q = normTitle(query);
  if (!q) return [];
  const limit = opts.limit ?? SUGGEST_LIMIT;
  const scored: { e: Entry; m: number; s: number }[] = [];
  for (const e of entries) {
    if (opts.kinds && !opts.kinds.includes(e.best.kind)) continue;
    const m = matchClass(e, q);
    if (!m) continue;
    scored.push({ e, m, s: Math.log2(1 + e.count) + 2 * recencyScore(e.best.date, today) });
  }
  scored.sort((a, b) => b.m - a.m || b.s - a.s || a.e.key.localeCompare(b.e.key));
  return scored.slice(0, limit).map(({ e }) => ({
    key: e.key, title: e.best.title, kind: e.best.kind, count: e.count, date: e.best.date, hint: e.best.hint, color: e.best.color, attrs: e.best.attrs,
  }));
}

/** Titelvorschläge zur Eingabe `query` (leer = keine). */
export const suggestTitles = (idx: SuggestIndex, query: string, opts?: SuggestOptions) => rank(idx.titles, query, idx.today, opts);

/** Ortsvorschläge (Orte aus `data.places` und früher verwendete Ortsangaben). */
export const suggestLocations = (idx: SuggestIndex, query: string, opts?: SuggestOptions) => rank(idx.locations, query, idx.today, opts);

/* ---------------- Übernehmen ---------------- */

/** Ende nach Dauer `d` ab `start`, höchstens bis Mitternacht. */
export const endFor = (start: number, d: number) => Math.min(24 * 60, start + d);

/**
 * Eigenschaften für einen neuen festen Termin (Apple: Dauer bei gewähltem Beginn, ganztägig, Ort, Kalender,
 * Erinnerungen, Fahrzeit). `start` = gewählter Beginn. Ort: entweder verknüpfter Ort oder freier Text.
 */
export function eventPatch(s: Suggestion, start: number) {
  const a = s.attrs;
  return {
    title: s.title,
    allDay: a.allDay ? true : undefined,
    end: a.allDay || !a.duration ? undefined : endFor(start, a.duration),
    placeId: a.placeId,
    location: a.placeId ? undefined : a.location,
    appleCalendar: a.appleCalendar,
    alarms: a.alarms,
    travelBefore: a.travelBefore,
    travelAfter: a.travelAfter,
  };
}

/** Eigenschaften für eine neue Aufgabe (Aufwand aus Aufgabe bzw. Dauer, Ort, Kalender, Erinnerungen, Vorlieben). */
export function taskPatch(s: Suggestion) {
  const a = s.attrs;
  return {
    title: s.title,
    minutes: a.minutes ?? a.duration,
    priority: a.priority,
    chunkMinutes: a.chunkMinutes,
    window: a.window,
    preferredPlaces: a.preferredPlaces,
    excludedPlaces: a.excludedPlaces,
    placeId: a.placeId,
    location: a.placeId ? undefined : a.location,
    appleCalendar: a.appleCalendar,
    alarms: a.alarms,
  };
}

/** Entfernt undefined-Felder (damit ein Patch vorhandene Formularwerte nur überschreibt, wo es etwas gibt). */
export function defined<T extends object>(p: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** Der Vorschlag mit genau diesem Titel (normalisiert), z. B. für die Schnelleingabe. */
export function exactSuggestion(idx: SuggestIndex, title: string, opts?: SuggestOptions): Suggestion | undefined {
  const q = normTitle(title);
  return q ? rank(idx.titles.filter(e => e.key === q), title, idx.today, opts)[0] : undefined;
}

/**
 * Schnelleingabe: Hat ein Termin bzw. eine Aufgabe genau den Titel eines früheren Eintrags, übernimmt sie wie
 * Apple dessen Ort, Kalender, Erinnerungen und Fahrzeit (Uhrzeit und Dauer kommen aus dem Text). Gesetzte Felder
 * bleiben. Liefert das ergänzte Ergebnis und eine kurze Beschreibung des Übernommenen („📍 Uni · Privat“).
 */
export function enrichQuick(idx: SuggestIndex, r: QuickResult, names: { calendar?: (id: string) => string | undefined; place?: (id: ID) => string | undefined } = {}): { result: QuickResult; carried: string } {
  if ((r.kind !== 'event' || r.item.kind === 'window') && r.kind !== 'task') return { result: r, carried: '' };
  const s = exactSuggestion(idx, r.item.title, { kinds: ['event', 'external', 'task', 'goal'] });
  if (!s) return { result: r, carried: '' };
  const a = s.attrs;
  const item = { ...r.item } as Record<string, unknown> & CalendarExtras & { appleCalendar?: string; travelBefore?: number; travelAfter?: number };
  const parts: string[] = [];
  if (!item.placeId && !item.location?.trim()) {
    if (a.placeId) { item.placeId = a.placeId; parts.push(`📍 ${names.place?.(a.placeId) ?? 'Ort'}`); }
    else if (a.location) { item.location = a.location; parts.push(`📍 ${a.location}`); }
  }
  if (!item.appleCalendar && a.appleCalendar) { item.appleCalendar = a.appleCalendar; parts.push(names.calendar?.(a.appleCalendar) ?? 'Apple-Kalender'); }
  if (item.alarms === undefined && a.alarms) { item.alarms = a.alarms; parts.push(`🔔 ${alarmsText(a.alarms)}`); }
  if (r.kind === 'event' && !(r.item as FixedEvent).allDay && item.travelBefore === undefined && item.travelAfter === undefined && (a.travelBefore || a.travelAfter)) {
    item.travelBefore = a.travelBefore; item.travelAfter = a.travelAfter;
    parts.push(`Fahrt ${(a.travelBefore ?? 0) + (a.travelAfter ?? 0)} min`);
  }
  for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k];
  return { result: { ...r, item } as QuickResult, carried: parts.join(' · ') };
}
