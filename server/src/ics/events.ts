/**
 * VEVENTs → ExternalEvent[]: Zeitzonen (TZID, UTC, floating), Ganztägiges, RRULE-Expansion,
 * EXDATE und RECURRENCE-ID-Overrides, Aufteilung über Mitternacht.
 */
import type { ExternalEvent } from '../types';
import {
  addDays, dayNumber, dayStartUtc, daysInMonth, fromDayNumber, isoDate, isValidTimeZone,
  toDateMin, Wall, wallToUtc,
} from '../time';
import { Component, findComponents, parseDuration, parseIcs, Prop, prop, props, textOf } from './parse';

/** Zeitwert eines iCalendar-Eigenschaft: ganztägig oder Wanduhrzeit in einer Zeitzone. */
export type DT =
  /** `keyTz`: ganztägig erst durch Umdeutung (Outlook-Art, siehe msAllDay) – Schlüssel wie der Zeitwert 00:00 in keyTz */
  | { allDay: true; day: number; keyTz?: string }
  | { allDay: false; wall: Wall; tz: string; /** UTC oder floating ohne TZID */ kind: 'utc' | 'tzid' | 'floating' };

const WINDOWS_TZ: Record<string, string> = {
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'GMT Standard Time': 'Europe/London',
  'Eastern Standard Time': 'America/New_York',
  'Pacific Standard Time': 'America/Los_Angeles',
  'UTC': 'UTC',
};

/** Ergebnisse von resolveTzid (Intl-Prüfungen sind teuer, auch die fehlschlagenden). */
const tzidCache = new Map<string, string>();
const MAX_TZID_LENGTH = 200;

/** Wandelt eine TZID in eine IANA-Zone um; unbekannte Werte fallen auf die Standardzone zurück. */
export function resolveTzid(tzid: string, fallback: string): string {
  const t = tzid.trim();
  if (WINDOWS_TZ[t]) return WINDOWS_TZ[t];
  // Überlange (manipulierte) TZIDs gar nicht erst prüfen – jede Prüfung kostet Rechenzeit
  if (t.length > MAX_TZID_LENGTH) return fallback;
  const key = `${t}\u0000${fallback}`;
  const hit = tzidCache.get(key);
  if (hit !== undefined) return hit;
  let out = fallback;
  if (isValidTimeZone(t)) out = t;
  else {
    // z. B. "/freeassociation.sourceforge.net/Tzfile/Europe/Berlin" → hinterste gültige Teilfolge
    // (IANA-Namen haben höchstens drei Teile, z. B. America/Argentina/Buenos_Aires)
    const parts = t.split('/').filter(Boolean);
    for (let i = Math.max(0, parts.length - 3); i < parts.length; i++) {
      const cand = parts.slice(i).join('/');
      if (cand.includes('/') && isValidTimeZone(cand)) { out = cand; break; }
    }
  }
  if (tzidCache.size > 500) tzidCache.clear();
  tzidCache.set(key, out);
  return out;
}

/** Parst einen einzelnen DATE- oder DATE-TIME-Wert. */
export function parseDateValue(value: string, params: Record<string, string>, defaultTz: string): DT | null {
  const v = value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (m[4] === undefined || params.VALUE === 'DATE') return { allDay: true, day: dayNumber(y, mo, d) };
  const wall: Wall = { y, m: mo, d, h: +m[4], mi: +m[5], s: +(m[6] ?? 0) };
  if (m[7]) return { allDay: false, wall, tz: 'UTC', kind: 'utc' };
  if (params.TZID) return { allDay: false, wall, tz: resolveTzid(params.TZID, defaultTz), kind: 'tzid' };
  return { allDay: false, wall, tz: defaultTz, kind: 'floating' };
}

/** Normalisierter Schlüssel eines Zeitpunkts (für EXDATE / RECURRENCE-ID): UTC-ms bzw. 'D'+Tag. */
export function dtKey(dt: DT): string {
  if (dt.allDay && dt.keyTz) {
    const f = fromDayNumber(dt.day);
    return String(wallToUtc({ y: f.y, m: f.m, d: f.d, h: 0, mi: 0, s: 0 }, dt.keyTz));
  }
  return dt.allDay ? `D${dt.day}` : String(wallToUtc(dt.wall, dt.tz));
}

const dtMs = (dt: DT, tz: string) =>
  dt.allDay ? (() => { const r = fromDayNumber(dt.day); return dayStartUtc(isoDate(r.y, r.m, r.d), tz); })() : wallToUtc(dt.wall, dt.tz);

// ---------------------------------------------------------------------------------------------- RRULE

export interface RRule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count?: number;
  until?: DT;
  byDay?: Array<{ n: number; wd: number }>; // n = 0 → jeder
  byMonthDay?: number[];
  byMonth?: number[];
  bySetPos?: number[];
  wkst: number;
}

const WD: Record<string, number> = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };
/** Obergrenze für Einträge je BY…-Liste (Schutz vor künstlich aufgeblähten Regeln). */
const MAX_BY = 64;
/** Ganze Zahlen aus einer Komma-Liste, nur im Bereich [-max, max] ohne 0, ohne Doppelte. */
const nums = (s: string, max: number) =>
  [...new Set(s.split(',').map(x => parseInt(x, 10)).filter(x => Number.isInteger(x) && x !== 0 && Math.abs(x) <= max))].slice(0, MAX_BY);

/** Größte erlaubte INTERVAL-/COUNT-Werte; größere Werte sind sinnlos und werden gekappt. */
const MAX_INTERVAL = 100_000;
const MAX_COUNT = 1_000_000;

export function parseRRule(value: string, defaultTz: string): RRule | null {
  const map: Record<string, string> = {};
  for (const part of value.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) map[part.slice(0, i).toUpperCase()] = part.slice(i + 1);
  }
  const freq = map.FREQ?.toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const interval = Math.min(MAX_INTERVAL, Math.max(1, parseInt(map.INTERVAL ?? '1', 10) || 1));
  const r: RRule = { freq, interval, wkst: WD[map.WKST?.toUpperCase() ?? 'MO'] ?? 0 };
  if (map.COUNT) r.count = Math.min(MAX_COUNT, Math.max(0, parseInt(map.COUNT, 10) || 0));
  if (map.UNTIL) r.until = parseDateValue(map.UNTIL, {}, defaultTz) ?? undefined;
  if (map.BYDAY) {
    const seen = new Set<string>();
    r.byDay = [];
    for (const t of map.BYDAY.split(',')) {
      const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(t.trim());
      if (!m) continue;
      const e = { n: m[1] ? parseInt(m[1], 10) : 0, wd: WD[m[2].toUpperCase()] };
      const k = `${e.n}${e.wd}`;
      if (seen.has(k) || r.byDay.length >= MAX_BY) continue;
      seen.add(k);
      r.byDay.push(e);
    }
  }
  if (map.BYMONTHDAY) r.byMonthDay = nums(map.BYMONTHDAY, 31);
  if (map.BYMONTH) r.byMonth = nums(map.BYMONTH, 12).filter(x => x > 0);
  if (map.BYSETPOS) r.bySetPos = nums(map.BYSETPOS, 366);
  return r;
}

/** Wochentag (0 = Mo) einer Tagesnummer; 1970-01-01 war ein Donnerstag. */
const wdOf = (day: number) => (((day + 3) % 7) + 7) % 7;

/** Tage eines Monats, die zu BYMONTHDAY/BYDAY passen (ordinal innerhalb des Monats). */
function monthDays(y: number, m: number, r: RRule, startDay: { d: number }): number[] {
  const dim = daysInMonth(y, m);
  const first = dayNumber(y, m, 1);
  let days: number[];
  if (r.byMonthDay?.length) {
    days = r.byMonthDay
      .map(md => (md > 0 ? md : dim + md + 1))
      .filter(md => md >= 1 && md <= dim)
      .map(md => first + md - 1);
    if (r.byDay?.length) days = days.filter(d => r.byDay!.some(b => b.wd === wdOf(d)));
  } else if (r.byDay?.length) {
    days = [];
    const byWd: number[][] = [[], [], [], [], [], [], []];
    for (let d = first; d < first + dim; d++) byWd[wdOf(d)].push(d);
    for (const b of r.byDay) {
      const all = byWd[b.wd];
      if (b.n === 0) days.push(...all);
      else {
        const pick = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
        if (pick !== undefined) days.push(pick);
      }
    }
  } else {
    days = startDay.d <= dim ? [first + startDay.d - 1] : [];
  }
  return days;
}

/** Tage eines Jahres für FREQ=YEARLY. */
function yearDays(y: number, r: RRule, start: { m: number; d: number }): number[] {
  const months = r.byMonth?.length ? r.byMonth : [start.m];
  // BYDAY mit Ordinalzahl ohne BYMONTH: n-ter Wochentag im Jahr
  if (!r.byMonth?.length && r.byDay?.some(b => b.n !== 0) && !r.byMonthDay?.length) {
    const first = dayNumber(y, 1, 1);
    const last = dayNumber(y, 12, 31);
    const byWd: number[][] = [[], [], [], [], [], [], []];
    for (let d = first; d <= last; d++) byWd[wdOf(d)].push(d);
    const out: number[] = [];
    for (const b of r.byDay!) {
      const all = byWd[b.wd];
      if (b.n === 0) out.push(...all);
      else {
        const pick = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
        if (pick !== undefined) out.push(pick);
      }
    }
    return out;
  }
  const out: number[] = [];
  for (const m of months) {
    if (m < 1 || m > 12) continue;
    if (!r.byMonthDay?.length && !r.byDay?.length) {
      if (start.d <= daysInMonth(y, m)) out.push(dayNumber(y, m, start.d));
    } else out.push(...monthDays(y, m, r, start));
  }
  return out;
}

function applySetPos(days: number[], setPos?: number[]): number[] {
  if (!setPos?.length && days.length <= 1) return days;
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (!setPos?.length) return sorted;
  const out: number[] = [];
  for (const p of setPos) {
    const v = p > 0 ? sorted[p - 1] : sorted[sorted.length + p];
    if (v !== undefined) out.push(v);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * Liefert die Starttage (Tagesnummern in der Zone von DTSTART) einer Serie, aufsteigend.
 * `isPastUntil(day)` prüft UNTIL inkl. Uhrzeit; `lastDay` begrenzt die Suche nach oben.
 */
export function expandDays(
  r: RRule,
  startDay: number,
  lastDay: number,
  isPastUntil: (day: number) => boolean,
  firstUsefulDay = -Infinity,
): number[] {
  const s = fromDayNumber(startDay);
  const out: number[] = [];
  let produced = 0;
  const limit = r.count ?? Infinity;
  const canSkip = r.count === undefined; // ohne COUNT darf man direkt zum Fenster springen

  let i = 0;
  if (canSkip && firstUsefulDay > startDay) {
    const gap = firstUsefulDay - startDay;
    switch (r.freq) {
      case 'DAILY': i = Math.floor(gap / r.interval) - 1; break;
      case 'WEEKLY': i = Math.floor(gap / (7 * r.interval)) - 1; break;
      case 'MONTHLY': i = Math.floor(gap / 31 / r.interval) - 1; break;
      case 'YEARLY': i = Math.floor(gap / 366 / r.interval) - 1; break;
    }
    i = Math.max(0, i);
  }

  const weekStart0 = startDay - ((wdOf(startDay) - r.wkst + 7) % 7);
  for (let guard = 0; guard < 100000; guard++, i++) {
    let cands: number[];
    let periodStart: number;
    switch (r.freq) {
      case 'DAILY': {
        const d = startDay + i * r.interval;
        periodStart = d;
        cands = [d];
        if (r.byDay?.length) cands = cands.filter(x => r.byDay!.some(b => b.wd === wdOf(x)));
        if (r.byMonthDay?.length) cands = cands.filter(x => {
          const f = fromDayNumber(x);
          const dim = daysInMonth(f.y, f.m);
          return r.byMonthDay!.some(md => (md > 0 ? md : dim + md + 1) === f.d);
        });
        break;
      }
      case 'WEEKLY': {
        const ws = weekStart0 + i * 7 * r.interval;
        periodStart = ws;
        const wds = r.byDay?.length ? r.byDay.map(b => b.wd) : [wdOf(startDay)];
        cands = [];
        for (let k = 0; k < 7; k++) if (wds.includes(wdOf(ws + k))) cands.push(ws + k);
        break;
      }
      case 'MONTHLY': {
        const mi = (s.m - 1) + i * r.interval;
        const y = s.y + Math.floor(mi / 12);
        const m = (mi % 12) + 1;
        periodStart = dayNumber(y, m, 1);
        cands = monthDays(y, m, r, s);
        break;
      }
      case 'YEARLY': {
        const y = s.y + i * r.interval;
        periodStart = dayNumber(y, 1, 1);
        cands = yearDays(y, r, s);
        break;
      }
    }
    if (periodStart > lastDay) break;
    if (r.byMonth?.length && r.freq !== 'YEARLY') cands = cands.filter(x => r.byMonth!.includes(fromDayNumber(x).m));
    cands = applySetPos(cands, r.bySetPos);
    for (const d of cands) {
      if (d < startDay) continue;
      if (isPastUntil(d) || produced >= limit) return out;
      produced++;
      if (d > lastDay) return out;
      out.push(d);
    }
    if (produced >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------------------------------- Ereignisse

export interface Occurrence {
  key: string; // RECURRENCE-ID-Schlüssel
  allDay: boolean;
  startMs: number; // bei ganztägig: Tagesnummer
  endMs: number; // bei ganztägig: Tagesnummer (exklusiv)
  ev: Component;
}

export interface EventInfo {
  title: string;
  location?: string;
  notes?: string;
  url?: string;
  alarms?: number[];
}

/** Erinnerungen in Minuten vor Beginn (nur relative Trigger am Beginn, ≤ 0). */
export function alarmMinutes(ev: Component): number[] | undefined {
  const out: number[] = [];
  for (const a of ev.components.filter(c => c.name === 'VALARM')) {
    const m = alarmMinutesOf(a);
    if (m !== null) out.push(m);
  }
  return out.length ? [...new Set(out)].sort((a, b) => a - b) : undefined;
}

/** Minuten vor Beginn eines VALARM oder null, wenn nicht als „n Minuten vorher“ darstellbar. */
export function alarmMinutesOf(a: Component): number | null {
  const t = prop(a, 'TRIGGER');
  if (!t || t.params.VALUE === 'DATE-TIME' || t.params.RELATED === 'END') return null;
  const sec = parseDuration(t.value);
  if (sec === null || sec > 0) return null;
  return Math.round(-sec / 60);
}

export function eventInfo(ev: Component): EventInfo {
  const info: EventInfo = { title: textOf(ev, 'SUMMARY')?.trim() || '(ohne Titel)' };
  const loc = textOf(ev, 'LOCATION')?.trim();
  if (loc) info.location = loc;
  const notes = textOf(ev, 'DESCRIPTION')?.trim();
  if (notes) info.notes = notes;
  const url = prop(ev, 'URL')?.value.trim();
  if (url) info.url = url;
  const al = alarmMinutes(ev);
  if (al) info.alarms = al;
  return info;
}

/**
 * Ganztägig nach Outlook/Exchange-Art: Beginn (und Ende) um 00:00 mit Uhrzeit statt VALUE=DATE, gekennzeichnet durch
 * X-MICROSOFT-CDO-ALLDAYEVENT bzw. X-MICROSOFT-MSNCALENDAR-ALLDAYEVENT. Solche Termine (z. B. Einladungen aus Outlook)
 * wären sonst ein Termin „0–24 Uhr“, der die ganze Planung des Tages blockiert. Ohne Kennzeichen bleibt ein Termin
 * von Mitternacht bis Mitternacht bewusst ein Termin mit Uhrzeit (er kann absichtlich als Blocker gedacht sein).
 */
const MS_ALLDAY = ['X-MICROSOFT-CDO-ALLDAYEVENT', 'X-MICROSOFT-MSNCALENDAR-ALLDAYEVENT'];
const msAllDay = (ev: Component) => MS_ALLDAY.some(n => prop(ev, n)?.value.trim().toUpperCase() === 'TRUE');
const atMidnight = (w: Wall) => w.h === 0 && w.mi === 0 && w.s === 0;

/** Beginn/Ende eines einzelnen VEVENT (ohne Serie). */
export function eventTimes(ev: Component, tz: string): { start: DT; durationMs: number; durationDays: number } | null {
  const ds = prop(ev, 'DTSTART');
  if (!ds) return null;
  let start = parseDateValue(ds.value, ds.params, tz);
  if (!start) return null;
  const de = prop(ev, 'DTEND');
  const du = prop(ev, 'DURATION');
  let end = de ? parseDateValue(de.value, de.params, tz) : null;
  if (!start.allDay && atMidnight(start.wall) && msAllDay(ev) && (!end || (!end.allDay && atMidnight(end.wall)))) {
    const w = start.wall;
    const day = dayNumber(w.y, w.m, w.d);
    start = { allDay: true, day, keyTz: start.tz };
    if (end && !end.allDay) end = { allDay: true, day: dayNumber(end.wall.y, end.wall.m, end.wall.d) };
  }
  if (start.allDay) {
    let days = 1;
    if (end?.allDay) days = Math.max(1, end.day - start.day);
    else if (du) days = Math.max(1, Math.round((parseDuration(du.value.trim()) ?? 86400) / 86400));
    return { start, durationMs: 0, durationDays: days };
  }
  let durationMs = 0;
  if (end && !end.allDay) durationMs = Math.max(0, wallToUtc(end.wall, end.tz) - wallToUtc(start.wall, start.tz));
  else if (du) durationMs = Math.max(0, (parseDuration(du.value.trim()) ?? 0) * 1000);
  return { start, durationMs, durationDays: 0 };
}

function exdateKeys(ev: Component, tz: string): Set<string> {
  const keys = new Set<string>();
  for (const p of props(ev, 'EXDATE')) {
    for (const v of p.value.split(',')) {
      const dt = parseDateValue(v, p.params, tz);
      if (dt) keys.add(dtKey(dt));
    }
  }
  return keys;
}

function recurrenceKey(p: Prop, tz: string): string | null {
  const dt = parseDateValue(p.value, p.params, tz);
  return dt ? dtKey(dt) : null;
}

/** Vorkommen eines Masters (mit RRULE) im Fenster [fromDay, toDay] (Tagesnummern in tz). */
function masterOccurrences(ev: Component, tz: string, fromDay: number, toDay: number): Occurrence[] {
  const t = eventTimes(ev, tz);
  if (!t) return [];
  const rr = prop(ev, 'RRULE');
  const rule = rr ? parseRRule(rr.value, tz) : null;
  const ex = exdateKeys(ev, tz);
  const occ: Occurrence[] = [];

  const push = (dt: DT) => {
    const key = dtKey(dt);
    if (ex.has(key) || (dt.allDay && dt.keyTz && ex.has(`D${dt.day}`))) return;
    if (dt.allDay) occ.push({ key, allDay: true, startMs: dt.day, endMs: dt.day + t.durationDays, ev });
    else {
      const s = wallToUtc(dt.wall, dt.tz);
      occ.push({ key, allDay: false, startMs: s, endMs: s + t.durationMs, ev });
    }
  };

  const st = t.start;
  if (!rule) {
    push(st);
    return occ;
  }
  const startDay = st.allDay ? st.day : dayNumber(st.wall.y, st.wall.m, st.wall.d);
  const spanDays = st.allDay ? t.durationDays : Math.ceil(t.durationMs / 86400000);
  const until = rule.until;
  const isPastUntil = (day: number) => {
    if (!until) return false;
    if (until.allDay) return day > until.day;
    if (st.allDay) return day > dayNumber(until.wall.y, until.wall.m, until.wall.d);
    const f = fromDayNumber(day);
    const w: Wall = { ...st.wall, y: f.y, m: f.m, d: f.d };
    const occMs = wallToUtc(w, st.tz);
    const untilMs = until.kind === 'utc' ? wallToUtc(until.wall, 'UTC') : wallToUtc(until.wall, st.tz);
    return occMs > untilMs;
  };
  // Puffer von 1 Tag wegen Zeitzonenunterschied zwischen Ereigniszone und Zielzone
  const days = expandDays(rule, startDay, toDay + 1, isPastUntil, fromDay - spanDays - 1);
  for (const d of days) {
    if (d + spanDays + 1 < fromDay) continue;
    if (occ.length >= MAX_ENTRIES) break; // nur bei manipulierten Serien (z. B. tägliche Termine über Jahrhunderte)
    if (st.allDay) push({ allDay: true, day: d, ...(st.keyTz ? { keyTz: st.keyTz } : {}) });
    else {
      const f = fromDayNumber(d);
      push({ allDay: false, wall: { ...st.wall, y: f.y, m: f.m, d: f.d }, tz: st.tz, kind: st.kind });
    }
  }
  return occ;
}

/** Höchstens so viele Tageseinträge erzeugt eine Auswertung (Lesefenster ≈ 130 Tage). */
export const MAX_ENTRIES = 2000;

/**
 * Alle VEVENTs eines oder mehrerer Kalenderobjekte (gleiche UID = Serie + Overrides)
 * zu ExternalEvents im Fenster [from, to] (inklusive, Daten in tz) umwandeln.
 */
export function eventsFromComponents(
  vevents: Component[],
  opts: { tz: string; from: string; to: string; calendar: string; calendarId: string; color?: string },
): ExternalEvent[] {
  const { tz, from, to } = opts;
  const f = from.split('-').map(Number);
  const tt = to.split('-').map(Number);
  const fromDay = dayNumber(f[0], f[1], f[2]);
  const toDay = dayNumber(tt[0], tt[1], tt[2]);
  const winStart = dayStartUtc(from, tz);
  const winEnd = dayStartUtc(addDays(to, 1), tz);

  const byUid = new Map<string, Component[]>();
  for (const ev of vevents) {
    const uid = prop(ev, 'UID')?.value.trim() || `nouid-${byUid.size}`;
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid)!.push(ev);
  }

  const out: ExternalEvent[] = [];
  /** Obergrenze für Tageseinträge je Aufruf (eine Ressource): schützt Rechenzeit und Größe des Datendokuments. */
  const full = () => out.length >= MAX_ENTRIES;
  for (const [uid, comps] of byUid) {
    if (full()) break;
    const masters = comps.filter(c => !prop(c, 'RECURRENCE-ID'));
    const overrides = comps.filter(c => prop(c, 'RECURRENCE-ID'));
    const overridden = new Set<string>();
    for (const o of overrides) {
      const k = recurrenceKey(prop(o, 'RECURRENCE-ID')!, tz);
      if (k) overridden.add(k);
    }
    const occs: Occurrence[] = [];
    for (const m of masters) {
      if (textOf(m, 'STATUS')?.toUpperCase() === 'CANCELLED') continue;
      for (const o of masterOccurrences(m, tz, fromDay, toDay)) if (!overridden.has(o.key)) occs.push(o);
    }
    for (const o of overrides) {
      if (textOf(o, 'STATUS')?.toUpperCase() === 'CANCELLED') continue;
      const key = recurrenceKey(prop(o, 'RECURRENCE-ID')!, tz)!;
      for (const occ of masterOccurrences(stripRule(o), tz, fromDay, toDay)) occs.push({ ...occ, key });
    }

    for (const o of occs) {
      if (full()) break;
      const info = eventInfo(o.ev);
      const base = {
        uid, calendar: opts.calendar, calendarId: opts.calendarId,
        ...(opts.color ? { color: opts.color } : {}),
        title: info.title,
        ...(info.location ? { location: info.location } : {}),
        ...(info.notes ? { notes: info.notes } : {}),
        ...(info.url ? { url: info.url } : {}),
        ...(info.alarms ? { alarms: info.alarms } : {}),
      };
      if (o.allDay) {
        for (let d = Math.max(o.startMs, fromDay); d < Math.min(o.endMs, toDay + 1); d++) {
          const r = fromDayNumber(d);
          const date = isoDate(r.y, r.m, r.d);
          out.push({ id: `${uid}|${o.key}|${date}`, ...base, date, start: 0, end: 1440, allDay: true });
        }
        continue;
      }
      if (o.endMs < winStart || o.startMs >= winEnd || (o.endMs === winStart && o.startMs < winStart)) continue;
      if (o.endMs === o.startMs) {
        const p = toDateMin(o.startMs, tz);
        out.push({ id: `${uid}|${o.key}|${p.date}`, ...base, date: p.date, start: p.min, end: p.min, allDay: false });
        continue;
      }
      // Nur den Teil im Fenster zerlegen: ein (manipulierter) Termin über Jahrhunderte darf nicht Tag für Tag
      // durchlaufen werden. winStart/winEnd sind Tagesgrenzen in tz, die Zerlegung bleibt also gleich.
      let cur = Math.max(o.startMs, winStart);
      const stop = Math.min(o.endMs, winEnd);
      while (cur < stop) {
        const p = toDateMin(cur, tz);
        const nextDay = dayStartUtc(addDays(p.date, 1), tz);
        const segEnd = Math.min(o.endMs, nextDay);
        const endMin = segEnd === nextDay ? 1440 : toDateMin(segEnd, tz).min;
        if (p.date >= from && p.date <= to && endMin > p.min) {
          out.push({ id: `${uid}|${o.key}|${p.date}`, ...base, date: p.date, start: p.min, end: endMin, allDay: false });
        }
        cur = segEnd;
      }
    }
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start || a.id.localeCompare(b.id)));
  return out;
}

const stripRule = (c: Component): Component => ({ ...c, props: c.props.filter(p => p.name !== 'RRULE' && p.name !== 'EXDATE') });

/** Bequemlichkeit: mehrere ICS-Texte (z. B. aus einem REPORT) → ExternalEvents. */
export function eventsFromIcs(
  texts: string[],
  opts: { tz: string; from: string; to: string; calendar: string; calendarId: string; color?: string },
): ExternalEvent[] {
  const vevents: Component[] = [];
  for (const t of texts) vevents.push(...findComponents(parseIcs(t), 'VEVENT'));
  return eventsFromComponents(vevents, opts);
}

export { dtMs };
