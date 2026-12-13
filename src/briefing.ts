import { absenceOn, activeEvents, Issue, titleOf } from './scheduler';
import { addDays, fmtDay, minToHm, Now } from './time';
import { Absence, Data, Task } from './types';
import { goalColor } from './theme';

export interface AgendaItem { key: string; kind: 'event' | 'block'; title: string; start: number; end: number; color: string }

export interface Briefing {
  greeting: string;
  /** Anzahl fester Termine heute (gesamt). */
  eventCount: number;
  /** Termine und geplante Blöcke von heute, die noch nicht vorbei sind. */
  agenda: AgendaItem[];
  /** Geplante Blöcke heute (gesamt, auch bereits vergangene). */
  blockCount: number;
  /** Offene Aufgaben mit Deadline bis einschließlich in 3 Tagen (auch überfällige). */
  deadlines: Task[];
  warnings: number;
  /** Abwesenheit (Urlaub, krank …), die heute gilt. */
  absence?: Absence;
}

export function greeting(min: number) {
  if (min >= 5 * 60 && min < 11 * 60) return 'Guten Morgen';
  if (min >= 11 * 60 && min < 18 * 60) return 'Guten Tag';
  return 'Guten Abend';
}

const projectColor = (data: Data, id: string) => {
  const c = data.projectTasks?.find(t => t.id === id)?.color;
  return c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : 'var(--task)';
};

export function buildBriefing(data: Data, now: Now, issues: Issue[]): Briefing {
  const events = activeEvents(data, now.date);
  const blocks = data.blocks.filter(b => b.date === now.date && b.status === 'planned');
  const agenda: AgendaItem[] = [
    ...events.map(e => ({ key: e.id, kind: 'event' as const, title: e.title, start: e.start, end: e.end, color: e.ext?.color ?? 'var(--event)' })),
    ...blocks.map(b => ({
      key: b.id, kind: 'block' as const, title: titleOf(data, b), start: b.start, end: b.end,
      color: b.source.type === 'goal' ? goalColor(data, b.source.id) ?? 'var(--task)'
        : b.source.type === 'project' ? projectColor(data, b.source.id) : 'var(--task)',
    })),
  ].filter(x => x.end > now.min).sort((a, b) => a.start - b.start);
  const limit = addDays(now.date, 3);
  const deadlines = data.tasks
    .filter(t => !t.done && t.deadline && t.deadline <= limit)
    .sort((a, b) => a.deadline!.localeCompare(b.deadline!) || a.priority - b.priority);
  return {
    greeting: greeting(now.min),
    eventCount: events.length,
    agenda,
    blockCount: blocks.length,
    deadlines,
    warnings: issues.filter(i => i.level === 'error' || i.level === 'warn').length,
    absence: absenceOn(data, now.date),
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function deadlineLabel(t: Task, today: string) {
  const dl = t.deadline!;
  if (dl < today) return 'überfällig';
  if (dl === today) return 'heute';
  if (dl === addDays(today, 1)) return 'morgen';
  return fmtDay(dl);
}

/** Kurzfassung, z. B. für die Browser-Benachrichtigung. */
export function briefingText(b: Briefing, today: string): string {
  const lines = [`${plural(b.eventCount, 'fester Termin', 'feste Termine')} heute.`];
  if (b.absence) lines.unshift(absenceLine(b.absence, today));
  const blocks = b.agenda.filter(a => a.kind === 'block');
  if (blocks.length) lines.push(`Geplant: ${blocks.map(a => `${minToHm(a.start)} ${a.title}`).join(', ')}`);
  if (b.deadlines.length) lines.push(`Deadlines: ${b.deadlines.map(t => `${t.title} (${deadlineLabel(t, today)})`).join(', ')}`);
  if (b.warnings) lines.push(`${plural(b.warnings, 'Warnung', 'Warnungen')} im Plan.`);
  return lines.join('\n');
}

/** z. B. „Heute: 🏖 Urlaub (bis So 3.1.) – es wird nichts automatisch geplant.“ */
export function absenceLine(a: Absence, today: string) {
  const until = a.to > today ? ` (bis ${fmtDay(a.to)})` : a.from < today ? ' (letzter Tag)' : '';
  return `Heute: 🏖 ${a.title}${until} – es wird nichts automatisch geplant.`;
}

const KEY = 'allplan:briefing-notified';

/** Zeigt die Briefing-Benachrichtigung höchstens einmal pro Tag. Gibt true zurück, wenn gemeldet wurde. */
export function notifyBriefingOnce(date: string, title: string, body: string): boolean {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
    if (localStorage.getItem(KEY) === date) return false;
    localStorage.setItem(KEY, date);
    new Notification(title, { body, tag: `allplan-briefing-${date}` });
    return true;
  } catch {
    return false;
  }
}
