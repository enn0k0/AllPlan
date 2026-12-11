import { activeEvents, titleOf } from './scheduler';
import { addDays, Now } from './time';
import { Block, CalendarExtras, Data, Goal, Task } from './types';

/** Auswahl für Erinnerungen (Minuten vor Beginn). */
export const ALARM_OPTIONS = [0, 5, 10, 15, 30, 60, 120, 1440];

export const alarmLabel = (m: number) =>
  m === 0 ? 'zu Beginn' : m >= 1440 && m % 1440 === 0 ? (m === 1440 ? '1 Tag' : `${m / 1440} Tage`) : m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`;

export const alarmsText = (a: number[] | undefined) =>
  a === undefined ? 'Standard' : a.length ? [...a].sort((x, y) => x - y).map(alarmLabel).join(', ') : 'keine';

/** Ziel bzw. Aufgabe eines Blocks. */
export const sourceOf = (data: Data, b: Block): Goal | Task | undefined =>
  b.source.type === 'goal' ? data.goals.find(g => g.id === b.source.id) : data.tasks.find(t => t.id === b.source.id);

/**
 * Wirksame Zusatzfelder eines Blocks (Regeln wie im Server-Vertrag): Block-Feld vor Feld der Quelle, auch wenn es leer
 * ist ('' bzw. []); `alarms` fehlt überall → settings.defaultAlarms; fehlt auch das → undefined.
 * Leere Texte werden als undefined geliefert.
 */
export function resolveExtras(data: Data, b: Block): CalendarExtras {
  const src = sourceOf(data, b);
  const pick = (f: 'location' | 'notes' | 'url') => (b[f] !== undefined ? b[f] : src?.[f]) || undefined;
  return {
    location: pick('location'),
    notes: pick('notes'),
    url: pick('url'),
    alarms: b.alarms ?? src?.alarms ?? data.settings.defaultAlarms,
  };
}

/** Für das Speichern von Formularen (Ziel/Aufgabe/Termin): leere Texte → undefined, Erinnerungen sortiert und eindeutig. */
export function cleanExtras<T extends CalendarExtras>(x: T): T {
  const out = { ...x };
  for (const f of ['location', 'notes', 'url'] as const) {
    const v = out[f]?.trim();
    out[f] = v ? v : undefined;
  }
  if (out.alarms) out.alarms = [...new Set(out.alarms)].sort((a, b) => a - b);
  return out;
}

export interface Reminder { key: string; title: string; date: string; start: number; alarm: number }

/**
 * Fällige In-App-Erinnerungen (heute und morgen): je Termin bzw. geplantem Block und Erinnerungszeit.
 * Erinnerungen: Block → resolveExtras().alarms, fester Termin und Apple-Termin → eigene alarms; fehlen sie, gilt die
 * Standard-Erinnerung settings.defaultAlarms (dieselbe, die der Server nach Apple schreibt). Fällig ist eine Erinnerung von (Beginn − alarm) bis Beginn. `seen` enthält die
 * Schlüssel bereits gemeldeter Erinnerungen und wird ergänzt; pro Eintrag wird höchstens eine gemeldet (die nächste),
 * frühere Erinnerungszeiten gelten dann mit als gemeldet.
 */
export function dueReminders(data: Data, now: Now, seen: Set<string>): Reminder[] {
  const out: Reminder[] = [];
  const fallback = data.settings.defaultAlarms ?? [];
  for (const [offset, date] of [[0, now.date], [1440, addDays(now.date, 1)]] as const) {
    const items = [
      // mehrtägige Termine: nur am ersten Tag (Folgetage beginnen nur scheinbar um 0:00)
      ...activeEvents(data, date).filter(e => !e.date || e.date === date).map(e => ({
        id: `e${e.id}${date}`, title: e.title, start: e.start,
        alarms: e.alarms ?? fallback,
      })),
      ...data.blocks.filter(b => b.date === date && b.status === 'planned').map(b => ({
        id: `b${b.id}`, title: titleOf(data, b), start: b.start, alarms: resolveExtras(data, b).alarms ?? fallback,
      })),
    ];
    for (const it of items) {
      const diff = it.start + offset - now.min;
      if (diff < 0) continue;
      const due = it.alarms.filter(a => a >= diff).sort((a, b) => a - b);
      if (!due.length) continue;
      const key = `${it.id}|${due[0]}`;
      if (seen.has(key)) continue;
      due.forEach(a => seen.add(`${it.id}|${a}`));
      out.push({ key, title: it.title, date, start: it.start, alarm: due[0] });
    }
  }
  return out;
}
