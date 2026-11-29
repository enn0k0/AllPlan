export const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

export const pad = (n: number) => String(n).padStart(2, '0');

export function toISODate(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseISODate(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s: string, n: number) {
  const d = parseISODate(s);
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

/** Wochentag mit 0 = Montag */
export const weekdayOf = (s: string) => (parseISODate(s).getDay() + 6) % 7;

export const weekStartOf = (s: string) => addDays(s, -weekdayOf(s));

export function hmToMin(hm: string) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + (m || 0);
}

export const minToHm = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

export function fmtDay(s: string) {
  const d = parseISODate(s);
  return `${WEEKDAYS[weekdayOf(s)]} ${d.getDate()}.${d.getMonth() + 1}.`;
}

export function fmtDuration(min: number) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
}

export interface Now { date: string; min: number }

export function nowInfo(d = new Date()): Now {
  return { date: toISODate(d), min: d.getHours() * 60 + d.getMinutes() };
}

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
