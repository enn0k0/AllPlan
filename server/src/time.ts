/** Datums- und Zeitzonen-Hilfen. Daten als 'YYYY-MM-DD', Zeiten in Minuten ab Mitternacht. */

export interface Wall {
  y: number;
  m: number; // 1–12
  d: number;
  h: number;
  mi: number;
  s: number;
}

export const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const isoDate = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export function parseIso(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

/** Tage seit 1970-01-01 (UTC-Kalender) – für reine Datumsrechnung ohne Zeitzone. */
export const dayNumber = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86400000);

export function fromDayNumber(n: number): { y: number; m: number; d: number } {
  const dt = new Date(n * 86400000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

export function addDays(s: string, n: number): string {
  const { y, m, d } = parseIso(s);
  const r = fromDayNumber(dayNumber(y, m, d) + n);
  return isoDate(r.y, r.m, r.d);
}

/** Wochentag mit 0 = Montag. */
export function weekdayOf(s: string): number {
  const { y, m, d } = parseIso(s);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export const weekStartOf = (s: string) => addDays(s, -weekdayOf(s));

export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Prüft, ob Intl die Zeitzone kennt. */
export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

function intlWall(ms: number, tz: string): Wall {
  const w: Wall = { y: 0, m: 0, d: 0, h: 0, mi: 0, s: 0 };
  for (const p of formatter(tz).formatToParts(new Date(ms))) {
    switch (p.type) {
      case 'year': w.y = +p.value; break;
      case 'month': w.m = +p.value; break;
      case 'day': w.d = +p.value; break;
      case 'hour': w.h = +p.value % 24; break;
      case 'minute': w.mi = +p.value; break;
      case 'second': w.s = +p.value; break;
    }
  }
  return w;
}

/**
 * Zwischenspeicher für UTC-Abstände je Zone und 15-Minuten-Abschnitt. Heutige Zonen haben Abstände in
 * Vielfachen von 15 Minuten und wechseln nur zu solchen Zeitpunkten; innerhalb eines Abschnitts ist der Abstand
 * also konstant. Intl.formatToParts ist teuer (einige µs), das spart beim Auswerten von Serien viel CPU-Zeit.
 */
const OFFSET_SLOT = 15 * 60_000;
const offsetCache = new Map<string, Map<number, number>>();

function cachedOffset(ms: number, tz: string): number {
  let m = offsetCache.get(tz);
  if (!m) { m = new Map(); offsetCache.set(tz, m); }
  const slot = Math.floor(ms / OFFSET_SLOT);
  let off = m.get(slot);
  if (off === undefined) {
    if (m.size > 20_000) m.clear();
    const at = slot * OFFSET_SLOT;
    off = wallMs(intlWall(at, tz)) - at;
    m.set(slot, off);
  }
  return off;
}

/** Wanduhrzeit eines Zeitpunkts in einer Zeitzone. */
export function utcToWall(ms: number, tz: string): Wall {
  const d = new Date(tz === 'UTC' ? ms : ms + cachedOffset(ms, tz));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

const wallMs = (w: Wall) => Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);

/** Abstand Wanduhr − UTC in ms zum Zeitpunkt ms. */
function offsetAt(ms: number, tz: string): number {
  const sec = Math.floor(ms / 1000) * 1000;
  return wallMs(utcToWall(sec, tz)) - sec;
}

/** Wanduhrzeit in einer Zeitzone → UTC-Zeitpunkt (ms). Lücken bei Zeitumstellung werden nach vorn verschoben. */
export function wallToUtc(w: Wall, tz: string): number {
  const local = wallMs(w);
  if (tz === 'UTC') return local;
  const o1 = offsetAt(local, tz);
  let t = local - o1;
  const o2 = offsetAt(t, tz);
  if (o2 !== o1) {
    const t2 = local - o2;
    // Bei mehrdeutigen Zeiten (Herbst) die frühere nehmen, bei Lücken (Frühjahr) die spätere.
    t = offsetAt(t2, tz) === o2 ? Math.min(t, t2) : Math.max(t, t2);
  }
  return t;
}

/** Heutiges Datum in einer Zeitzone. */
export function todayIn(tz: string, now = Date.now()): string {
  const w = utcToWall(now, tz);
  return isoDate(w.y, w.m, w.d);
}

/** Beginn eines Kalendertags (00:00) in einer Zeitzone als UTC-ms. */
export function dayStartUtc(date: string, tz: string): number {
  const { y, m, d } = parseIso(date);
  return wallToUtc({ y, m, d, h: 0, mi: 0, s: 0 }, tz);
}

/** Zeitpunkt → (Datum, Minute) in einer Zeitzone. */
export function toDateMin(ms: number, tz: string): { date: string; min: number } {
  const w = utcToWall(ms, tz);
  return { date: isoDate(w.y, w.m, w.d), min: w.h * 60 + w.mi };
}
