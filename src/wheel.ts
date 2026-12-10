/**
 * Reine Logik für das Drehrad (TimeWheel.tsx): Wert ↔ Index, Uhrzeit ↔ Stunde/Minute, Zeitspanne mit Beginn ≤ Ende.
 * Ohne DOM, testbar.
 */
const DAY = 24 * 60;
/** Minutenschritte des Minutenrads */
export const MIN_STEP = 5;
/** Kürzeste Dauer einer Zeitspanne */
export const MIN_DUR = 5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Index des Eintrags, der bei `scrollTop` in der Mitte steht (Höhe je Eintrag `itemH`, `n` Einträge). */
export const indexAt = (scrollTop: number, itemH: number, n: number) => clamp(Math.round(scrollTop / itemH), 0, Math.max(0, n - 1));

/** scrollTop, bei dem Eintrag `i` in der Mitte steht. */
export const scrollFor = (i: number, itemH: number) => i * itemH;

/** Index des Werts, der `v` am nächsten liegt (bei Gleichstand der kleinere). */
export function nearestIndex(values: readonly number[], v: number) {
  let best = 0;
  values.forEach((x, i) => { if (Math.abs(x - v) < Math.abs(values[best] - v)) best = i; });
  return best;
}

/** Stunden 0–23 (Ende eines Eintrags: bis 24 für „24:00“). */
export const hourValues = (allow24 = false) => Array.from({ length: allow24 ? 25 : 24 }, (_, i) => i);
/** Minuten 0, 5, …, 55 */
export const minuteValues = (step = MIN_STEP) => Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);

/** Minuten ab Mitternacht → Stunde und Minute (auf `step` gerundet, 0–24:00). */
export function splitTime(min: number, step = MIN_STEP) {
  const r = clamp(Math.round(min / step) * step, 0, DAY);
  return { h: Math.floor(r / 60), m: r % 60 };
}

/** Stunde und Minute → Minuten ab Mitternacht (höchstens 24:00). */
export const joinTime = (h: number, m: number) => clamp(h * 60 + m, 0, DAY);

export interface Span { start: number; end: number }

/** Neuer Beginn: die Dauer bleibt (am Tagesende gekürzt, mindestens `MIN_DUR`). */
export function withStart(r: Span, start: number): Span {
  const dur = Math.max(MIN_DUR, r.end - r.start);
  const s = clamp(start, 0, DAY - MIN_DUR);
  return { start: s, end: Math.min(DAY, s + dur) };
}

/** Neues Ende: liegt es nicht nach dem Beginn, rückt der Beginn mit (Dauer bleibt), sonst ändert sich die Dauer. */
export function withEnd(r: Span, end: number): Span {
  const e = clamp(end, MIN_DUR, DAY);
  if (e - r.start >= MIN_DUR) return { start: r.start, end: e };
  const dur = Math.max(MIN_DUR, r.end - r.start);
  return { start: Math.max(0, e - dur), end: e };
}
