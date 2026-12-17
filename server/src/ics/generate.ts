/** Erzeugung von iCalendar-Text für AllPlan-Blöcke (inkl. VTIMEZONE, VALARM, Faltung, Escapes). */
import type { Block, CalendarExtras, Data, FocusSession, Place, Source } from '../types';
import { addDays, pad, parseIso, utcToWall, wallToUtc } from '../time';
import { Component } from './parse';

const enc = new TextEncoder();

/** TEXT-Escapes nach RFC 5545 3.3.11. */
export function escapeText(s: string): string {
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
}

/** Faltet eine Inhaltszeile auf höchstens 75 Oktette je Zeile, ohne UTF-8-Zeichen zu zerteilen. */
export function foldLine(line: string): string {
  // Schnellweg: kurze reine ASCII-Zeilen (der Normalfall) ohne Byte-Zählung
  if (line.length <= 25 || (line.length <= 75 && !/[^\x00-\x7f]/.test(line))) return line;
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

export const BERLIN_VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
];

/** Zeitzonen, für die eine VTIMEZONE fest eingebaut ist; alle anderen werden als UTC geschrieben. */
export const BUILTIN_TZ: Record<string, string[]> = { 'Europe/Berlin': BERLIN_VTIMEZONE };

const fmtWall = (y: number, m: number, d: number, h: number, mi: number) => `${pad(y, 4)}${pad(m)}${pad(d)}T${pad(h)}${pad(mi)}00`;

/** DTSTART/DTEND-Zeile für (Datum, Minute) in tz. 1440 = Mitternacht des Folgetags. */
export function dateTimeLine(name: string, date: string, min: number, tz: string): string {
  let dd = date;
  let mm = min;
  if (mm >= 1440) { dd = addDays(date, Math.floor(mm / 1440)); mm %= 1440; }
  const { y, m, d } = parseIso(dd);
  const h = Math.floor(mm / 60), mi = mm % 60;
  if (BUILTIN_TZ[tz]) return `${name};TZID=${tz}:${fmtWall(y, m, d, h, mi)}`;
  const ms = wallToUtc({ y, m, d, h, mi, s: 0 }, tz);
  const w = utcToWall(ms, 'UTC');
  return `${name}:${fmtWall(w.y, w.m, w.d, w.h, w.mi)}Z`;
}

export function utcStamp(ms: number): string {
  const w = utcToWall(ms, 'UTC');
  return `${fmtWall(w.y, w.m, w.d, w.h, w.mi).slice(0, -2)}${pad(w.s)}Z`;
}

/** Quelle (Ziel, Aufgabe oder Projektaufgabe) eines Blocks. */
export function sourceOf(data: Data, b: Block): Source | undefined {
  const list = b.source.type === 'goal' ? data.goals : b.source.type === 'project' ? data.projectTasks : data.tasks;
  return Array.isArray(list) ? list.find(s => !!s && typeof s === 'object' && s.id === b.source.id) : undefined;
}

/**
 * Titel eines Blocks; Projektaufgaben als „Projekt: Aufgabe“. Zielblöcke, die an einer Projektaufgabe arbeiten
 * (`projectTask`), tragen den Titel der Aufgabe (der Block zählt weiter für das Ziel).
 */
export function sourceTitle(data: Data, b: Block): string {
  const src = sourceOf(data, b);
  if (!src || typeof src.title !== 'string') return '(gelöscht)';
  if (b.source.type === 'goal' && typeof b.projectTask === 'string' && Array.isArray(data.projectTasks)) {
    const t = data.projectTasks.find(x => !!x && typeof x === 'object' && x.id === b.projectTask);
    if (t && typeof t.title === 'string' && t.title.trim()) return t.title;
  }
  const project = b.source.type === 'project' ? (src as { project?: unknown }).project : undefined;
  return typeof project === 'string' && project.trim() ? `${project.trim()}: ${src.title}` : src.title;
}

export function blockTitle(data: Data, b: Block): string {
  const t = sourceTitle(data, b);
  return b.status === 'done' ? `✓ ${t}` : t;
}

/** Erinnerungen höchstens so viele Minuten vorher (4 Wochen) und höchstens so viele je Termin. */
const MAX_ALARM_MIN = 40_320;
const MAX_ALARMS = 10;

const cleanAlarms = (a: unknown): number[] | undefined =>
  Array.isArray(a)
    ? [...new Set(a.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= MAX_ALARM_MIN).map(Math.round))]
      .sort((x, y) => x - y)
      .slice(0, MAX_ALARMS)
    : undefined;

/**
 * „Standard-Erinnerung“ der App (eine Einstellung für In-App-Mitteilungen und Apple): settings.defaultAlarms. Daten
 * älterer App-Versionen haben ggf. nur `remindMin` (damals nur In-App) – dann gilt sie wie in der App (normalize).
 */
export function standardAlarms(settings: Data['settings'] | undefined): number[] | undefined {
  const own = cleanAlarms(settings?.defaultAlarms);
  if (own !== undefined) return own;
  const old = settings?.remindMin;
  return typeof old === 'number' && Number.isFinite(old) && old >= 0 && old <= MAX_ALARM_MIN ? [Math.round(old)] : undefined;
}

/** Erinnerungen eines Blocks: Block vor Quelle, sonst die Standard-Erinnerung (unabhängig vom Kanal). */
export const blockAlarms = (data: Data, b: Block): number[] | undefined =>
  cleanAlarms(b.alarms) ?? cleanAlarms(sourceOf(data, b)?.alarms) ?? standardAlarms(data.settings);

/**
 * Erinnerungen eines festen Termins, sonst die Standard-Erinnerung (unabhängig vom Kanal). Ganztägige Termine nur
 * mit eigenen Erinnerungen (Minuten vor 0:00) – „10 min vorher“ um 23:50 am Vortag wäre sinnlos.
 */
export const eventAlarms = (data: Data, ev: Source): number[] | undefined =>
  cleanAlarms(ev.alarms) ?? (isAllDayEvent(ev) ? undefined : standardAlarms(data.settings));

/** Ganztägiger fester Termin (App: `allDay`, nie bei Zeitfenstern). */
export const isAllDayEvent = (ev: Source) => ev?.allDay === true && ev.kind !== 'window';

/** DTSTART/DTEND als ganzer Tag: `NAME;VALUE=DATE:YYYYMMDD`. */
export const dateLine = (name: string, date: string) => `${name};VALUE=DATE:${date.replace(/-/g, '')}`;

/**
 * Kanal der Erinnerungen („Erinnerungen über“, settings.notify.channel): 'push' = nur Web Push, 'apple' = nur
 * Apple Kalender (VALARM), 'both' = beides. Fehlt die Einstellung, gilt 'apple' (Verhalten vor Web Push).
 */
export type ReminderChannel = 'push' | 'apple' | 'both';
export function reminderChannel(settings: Data['settings'] | undefined): ReminderChannel {
  const n = settings?.notify;
  const c = n && typeof n === 'object' ? (n as { channel?: unknown }).channel : undefined;
  return c === 'push' || c === 'both' ? c : 'apple';
}

/** Erinnerungen, die als VALARM nach Apple gehen: bei „nur Push“ keine (sonst doppelte Mitteilungen). */
const icsAlarms = (data: Data, a: number[] | undefined) => (reminderChannel(data.settings) === 'push' ? undefined : a);

/** Ort mit dieser ID aus `data.places` (nur wohlgeformte Einträge). */
export function placeOf(data: Data, id: unknown): Place | undefined {
  if (typeof id !== 'string' || !id || !Array.isArray(data.places)) return undefined;
  return data.places.find(p => !!p && typeof p === 'object' && p.id === id && typeof p.name === 'string');
}

/** LOCATION eines Orts: Adresse, sonst Name. */
export function placeLocation(p: Place): string | undefined {
  const a = typeof p.address === 'string' ? p.address.trim() : '';
  return a || p.name.trim() || undefined;
}

/** Ort eines Ziels, einer Aufgabe oder eines Termins: verknüpfter Ort (placeId) vor freiem Text. */
export function sourceLocation(data: Data, s: Source | undefined): string | undefined {
  const p = placeOf(data, s?.placeId);
  if (p) return placeLocation(p);
  return typeof s?.location === 'string' && s.location.trim() ? s.location.trim() : undefined;
}

/**
 * Wirksame Zusatzangaben: Block-Feld vor Quelle; Erinnerungen notfalls die Standard-Erinnerung (standardAlarms),
 * bei Kanal „nur Push“ keine (siehe reminderChannel).
 * Ort: ausdrückliches Block-`location` (auch leer) > Ort des Zeitfensters (`block.placeId`) > Ort der Quelle.
 */
export function effectiveExtras(data: Data, b: Block): CalendarExtras {
  const src = sourceOf(data, b);
  // Ein Block-Feld gewinnt auch als leere Zeichenkette (= ausdrücklich „kein Ort“ usw.).
  const pick = (bv: unknown, sv: unknown) => {
    const v = typeof bv === 'string' ? bv : typeof sv === 'string' ? sv : undefined;
    return v !== undefined && v.trim() ? v.trim() : undefined;
  };
  const out: CalendarExtras = {};
  const winPlace = placeOf(data, b.placeId);
  const location = typeof b.location === 'string' ? pick(b.location, undefined)
    : winPlace ? placeLocation(winPlace) : sourceLocation(data, src);
  const notes = pick(b.notes, src?.notes);
  const url = pick(b.url, src?.url);
  const alarms = icsAlarms(data, blockAlarms(data, b));
  if (location !== undefined) out.location = location;
  if (notes !== undefined) out.notes = notes;
  if (url !== undefined) out.url = url;
  if (alarms !== undefined) out.alarms = alarms;
  return out;
}

// ------------------------------------------------------------------ Fokuszeit

/** Überschrift des Abschnitts, den der Server an die Notiz von Fokuszeiten hängt (beim Zurücklesen entfernt). */
export const FOCUS_NOTES_HEAD = 'In der Fokuszeit:';

/** Fokusblock: Block der gemeinsamen Fokuszeit (Ziel mit focusTime). */
export const isFocusBlock = (data: Data, b: Block) => b.source?.type === 'goal' && sourceOf(data, b)?.focusTime === true;

/** Feste Fokuszeit (fester Termin mit kind 'focus'). */
export const isFocusEvent = (ev: Source) => ev?.kind === 'focus';

const validSession = (s: unknown): s is FocusSession => {
  const x = s as FocusSession;
  return !!x && typeof x === 'object' && typeof x.date === 'string' && typeof x.start === 'number' && typeof x.title === 'string';
};

/**
 * Abschnitt „In der Fokuszeit:“ – woran in einer Fokuszeit gearbeitet wurde (Fokus-Einheiten, die sie überlappen),
 * z. B. „✓ Thesis: Kapitel 2 (45 min)“. undefined, wenn nichts.
 */
export function focusNotes(data: Data, at: { date: string; start: number; end: number }): string | undefined {
  const list = (Array.isArray(data.focusSessions) ? data.focusSessions : [])
    .filter(validSession)
    .filter(s => s.date === at.date && s.start < at.end && (typeof s.end === 'number' ? s.end : 1440) > at.start)
    .sort((a, b) => a.start - b.start);
  if (!list.length) return undefined;
  const lines = list.map(s => {
    const t = s.title.replace(/[\r\n]+/g, ' ').trim() || '(ohne Titel)';
    if (typeof s.end !== 'number') return `▶ ${t} (läuft)`;
    return `${s.done ? '✓' : '•'} ${t} (${Math.max(0, Math.round(s.end - s.start))} min)`;
  });
  return [FOCUS_NOTES_HEAD, ...lines].join('\n');
}

/** Notiz mit angehängtem Fokus-Abschnitt. */
function withFocus(x: CalendarExtras, section: string | undefined): CalendarExtras {
  if (!section) return x;
  return { ...x, notes: x.notes ? `${x.notes}\n\n${section}` : section };
}

/** Notiz aus Apple ohne den Fokus-Abschnitt (damit er beim Zurücklesen nicht als eigene Notiz übernommen wird). */
export function stripFocusNotes(notes: string | undefined): string | undefined {
  if (notes === undefined) return undefined;
  const i = notes.indexOf(FOCUS_NOTES_HEAD);
  if (i < 0) return notes;
  return notes.slice(0, i).replace(/\s+$/, '');
}

/** Zusatzfelder, wie sie im Kalenderobjekt eines Blocks stehen (Fokusblöcke mit Fokus-Abschnitt). */
export function blockIcsExtras(data: Data, b: Block): CalendarExtras {
  const x = effectiveExtras(data, b);
  return isFocusBlock(data, b) ? withFocus(x, focusNotes(data, b)) : x;
}

/** Zusatzfelder eines Vorkommens eines festen Termins (feste Fokuszeiten mit Fokus-Abschnitt). */
export function eventIcsExtras(data: Data, ev: Source, occ: { date: string; start: number; end: number }): CalendarExtras {
  const x = eventExtras(data, ev);
  return isFocusEvent(ev) ? withFocus(x, focusNotes(data, occ)) : x;
}

export interface BlockIcs {
  /** Vollständiger Text mit CRLF. */
  ics: string;
  /** Text ohne DTSTAMP – Grundlage für den Änderungs-Hash. */
  stable: string;
}

/** UID des Kalenderobjekts; Steuerzeichen (Zeilenumbrüche) werden entfernt, damit keine Zeilen eingeschleust werden. */
export const blockUid = (blockId: string) => `allplan-${String(blockId).replace(/[\x00-\x1f\x7f]/g, '')}`;

/**
 * Erzeugt das VCALENDAR für einen Block. `extras` sind unveränderte Rohzeilen fremder Eigenschaften
 * und Komponenten des entfernten VEVENT, die beibehalten werden sollen.
 */
export function blockToIcs(data: Data, b: Block, tz: string, opts: { now?: number; extras?: string[] } = {}): BlockIcs {
  return vcalendar(
    { uid: blockUid(b.id), title: blockTitle(data, b), date: b.date, start: b.start, end: b.end, x: blockIcsExtras(data, b), marker: `X-ALLPLAN-BLOCK:${escapeText(b.id)}` },
    tz, opts,
  );
}

/** UID eines Vorkommens eines festen Termins: „allplan-ev-<Termin-ID>-<YYYYMMDD>“ (stabil je Termin und Tag). */
export const eventUid = (eventId: string, date: string) =>
  `allplan-ev-${String(eventId).replace(/[\x00-\x1f\x7f]/g, '')}-${date.replace(/-/g, '')}`;

/** Wirksame Zusatzangaben eines festen Termins; Erinnerungen notfalls die Standard-Erinnerung (wie in der App). */
export function eventExtras(data: Data, ev: Source): CalendarExtras {
  const out: CalendarExtras = {};
  const location = sourceLocation(data, ev);
  if (location) out.location = location;
  for (const k of ['notes', 'url'] as const) {
    const v = typeof ev[k] === 'string' ? (ev[k] as string).trim() : '';
    if (v) out[k] = v;
  }
  const alarms = icsAlarms(data, eventAlarms(data, ev));
  if (alarms !== undefined) out.alarms = alarms;
  return out;
}

/** „Zeitfenster an einem Ort“ (fester Termin mit kind 'window'). */
export const isWindowEvent = (ev: Source) => ev?.kind === 'window';

/** Titel eines festen Termins; Zeitfenster heißen wie ihr Ort. */
export function eventTitle(data: Data, ev: Source): string {
  return (isWindowEvent(ev) ? placeOf(data, ev.placeId)?.name : undefined) ?? ev.title;
}

/** VCALENDAR für ein Vorkommen eines festen Termins (Richtung nur AllPlan → Apple). Zeitfenster als „frei“ (TRANSP). */
export function eventToIcs(
  data: Data, ev: Source, occ: { date: string; start: number; end: number; endDate?: string; allDay?: boolean }, tz: string, opts: { now?: number; extras?: string[] } = {},
): BlockIcs {
  // Ganztägig wie in Apple Kalender: DATE-Werte, Ende exklusiv (Tag nach dem letzten Tag), „frei“ (TRANSP)
  const allDay = !!occ.allDay;
  return vcalendar(
    { uid: eventUid(ev.id, occ.date), title: eventTitle(data, ev), date: occ.date, start: occ.start, end: occ.end, endDate: occ.endDate, x: eventIcsExtras(data, ev, occ), marker: `X-ALLPLAN-EVENT:${escapeText(ev.id)}`,
      transparent: isWindowEvent(ev) || allDay, allDay },
    tz, opts,
  );
}

interface IcsInput {
  uid: string;
  title: string;
  date: string;
  start: number;
  end: number;
  /** Mehrtägig: Tag des Endes (DTEND an diesem Tag, end darf dann vor start liegen). */
  endDate?: string;
  x: CalendarExtras;
  /** Kennzeichnung als AllPlan-Objekt, z. B. X-ALLPLAN-BLOCK:<id>. */
  marker: string;
  /** TRANSP:TRANSPARENT – belegt in Apple keine Zeit (Zeitfenster an Orten, ganztägige Termine). */
  transparent?: boolean;
  /** Ganztägig: DTSTART;VALUE=DATE (date) und DTEND;VALUE=DATE (Tag nach endDate bzw. date, exklusiv). */
  allDay?: boolean;
}

function vcalendar(inp: IcsInput, tz: string, opts: { now?: number; extras?: string[] }): BlockIcs {
  const { x, title } = inp;
  const ev: string[] = [
    'BEGIN:VEVENT',
    `UID:${inp.uid}`,
    '@@DTSTAMP@@',
    ...(inp.allDay
      ? [dateLine('DTSTART', inp.date), dateLine('DTEND', addDays(inp.endDate && inp.endDate > inp.date ? inp.endDate : inp.date, 1))]
      : [
        dateTimeLine('DTSTART', inp.date, inp.start, tz),
        inp.endDate && inp.endDate > inp.date
          ? dateTimeLine('DTEND', inp.endDate, inp.end, tz)
          : dateTimeLine('DTEND', inp.date, Math.max(inp.end, inp.start + 1), tz),
      ]),
    `SUMMARY:${escapeText(title)}`,
  ];
  if (inp.transparent) ev.push('TRANSP:TRANSPARENT');
  if (x.location) ev.push(`LOCATION:${escapeText(x.location)}`);
  if (x.notes) ev.push(`DESCRIPTION:${escapeText(x.notes)}`);
  if (x.url) ev.push(`URL:${x.url.replace(/[\x00-\x1f\x7f]/g, '')}`);
  ev.push(inp.marker);
  ev.push(...(opts.extras ?? []));
  for (const m of x.alarms ?? []) {
    ev.push('BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:${m === 0 ? 'PT0M' : `-PT${m}M`}`, `DESCRIPTION:${escapeText(title)}`, 'END:VALARM');
  }
  ev.push('END:VEVENT');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AllPlan//AllPlan Server//DE',
    'CALSCALE:GREGORIAN',
    ...(BUILTIN_TZ[tz] ?? []),
    ...ev,
    'END:VCALENDAR',
  ];
  const stable = lines.filter(l => l !== '@@DTSTAMP@@').map(foldLine).join('\r\n') + '\r\n';
  const stamp = `DTSTAMP:${utcStamp(opts.now ?? Date.now())}`;
  const ics = lines.map(l => (l === '@@DTSTAMP@@' ? stamp : l)).map(foldLine).join('\r\n') + '\r\n';
  return { ics, stable };
}

/** Eigenschaften, die der Server selbst verwaltet; alles andere wird als „fremd“ beibehalten. */
const MANAGED = new Set([
  'UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'DURATION', 'SUMMARY', 'LOCATION', 'DESCRIPTION', 'URL',
  'X-ALLPLAN-BLOCK', 'X-ALLPLAN-EVENT', 'RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID', 'SEQUENCE', 'LAST-MODIFIED',
]);

function serialize(c: Component): string[] {
  return [`BEGIN:${c.name}`, ...c.props.map(p => p.raw), ...c.components.flatMap(serialize), `END:${c.name}`];
}

/**
 * Rohzeilen eines entfernten VEVENT, die der Server nicht verwaltet (z. B. X-APPLE-…-Eigenschaften,
 * ATTENDEE, Erinnerungen mit absolutem Zeitpunkt). Werden beim nächsten PUT unverändert mitgeschickt.
 */
export function foreignLines(ev: Component, isManagedAlarm: (a: Component) => boolean): string[] {
  const out: string[] = [];
  for (const p of ev.props) if (!MANAGED.has(p.name)) out.push(p.raw);
  for (const c of ev.components) {
    if (c.name === 'VALARM' && isManagedAlarm(c)) continue;
    out.push(...serialize(c));
  }
  return out;
}
