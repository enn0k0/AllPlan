import { Block, Data, FixedEvent, Goal, Task, WINDOWS } from './types';
import { addDays, fmtDay, fmtDuration, minToHm, Now, uid, weekdayOf, weekStartOf } from './time';

type Iv = [number, number];

export const ceil15 = (m: number) => Math.ceil(m / 15) * 15;
export const weekDays = (ws: string) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));
const minutes = (b: Block) => b.end - b.start;
const counts = (b: Block) => b.status === 'done' || b.status === 'planned';
const isOf = (b: Block, type: 'goal' | 'task', id: string) => b.source.type === type && b.source.id === id;

export function eventsOn(date: string, events: FixedEvent[]) {
  const wd = weekdayOf(date);
  return events
    .filter(e => (e.date ? e.date === date : !!e.weekdays?.includes(wd)))
    .sort((a, b) => a.start - b.start);
}

/** Entfernt [s, e) aus einer Liste freier Intervalle. */
export function subtract(ivs: Iv[], s: number, e: number): Iv[] {
  const out: Iv[] = [];
  for (const [a, b] of ivs) {
    if (e <= a || s >= b) { out.push([a, b]); continue; }
    if (s > a) out.push([a, s]);
    if (e < b) out.push([e, b]);
  }
  return out;
}

const sourceExists = (d: Data, b: Block) =>
  b.source.type === 'goal' ? d.goals.some(g => g.id === b.source.id) : d.tasks.some(t => t.id === b.source.id);

export function titleOf(d: Data, b: Block) {
  const src = b.source.type === 'goal' ? d.goals.find(g => g.id === b.source.id) : d.tasks.find(t => t.id === b.source.id);
  return src?.title ?? '(gelöscht)';
}

/**
 * Plant eine Woche neu. Erledigte, verschobene, fixierte und bereits begonnene Blöcke bleiben erhalten,
 * vergangene geplante Blöcke werden als „verpasst“ markiert, alles andere wird in freie Zeit gelegt.
 */
export function planWeek(data: Data, ws: string, now: Now): Block[] {
  const { events, goals, tasks, settings: st } = data;
  const days = weekDays(ws);
  const buf = st.buffer;
  const past = (date: string, m: number) => date < now.date || (date === now.date && m <= now.min);

  const kept: Block[] = [];
  const reuse = new Map<string, string>();
  for (const b of data.blocks) {
    if (b.weekStart !== ws || !sourceExists(data, b)) continue;
    if (b.status !== 'planned') kept.push(b);
    else if (past(b.date, b.end)) kept.push({ ...b, status: 'missed' });
    else if (b.locked || past(b.date, b.start)) kept.push(b);
    else reuse.set(`${b.source.id}|${b.date}|${b.start}|${b.end}`, b.id);
  }
  const out = [...kept];

  const free: Record<string, Iv[]> = {};
  const load: Record<string, number> = {};
  for (const d of days) {
    const lo = d === now.date ? Math.max(st.dayStart, ceil15(now.min)) : st.dayStart;
    let iv: Iv[] = d < now.date || lo >= st.dayEnd ? [] : [[lo, st.dayEnd]];
    for (const e of eventsOn(d, events)) iv = subtract(iv, e.start - buf, e.end + buf);
    for (const b of kept) if (b.date === d && b.status !== 'missed') iv = subtract(iv, b.start - buf, b.end + buf);
    free[d] = iv;
    load[d] = kept.filter(b => b.date === d && counts(b)).reduce((s, b) => s + minutes(b), 0);
  }

  const slot = (d: string, dur: number, win: Iv | null): number | null => {
    if (load[d] + dur > st.maxPerDay) return null;
    for (const [a0, b0] of free[d]) {
      const a = ceil15(win ? Math.max(a0, win[0]) : a0);
      const b = win ? Math.min(b0, win[1]) : b0;
      if (b - a >= dur) return a;
    }
    return null;
  };
  const put = (d: string, start: number, dur: number, source: Block['source']) => {
    free[d] = subtract(free[d], start - buf, start + dur + buf);
    load[d] += dur;
    const id = reuse.get(`${source.id}|${d}|${start}|${start + dur}`) ?? uid();
    out.push({ id, weekStart: ws, date: d, start, end: start + dur, source, status: 'planned' });
  };
  const idx = (d: string) => days.indexOf(d);

  // --- Aufgaben ---
  const weekEnd = days[6];
  const jobs = tasks
    .filter(t => !t.done)
    .map(t => {
      let used = 0;
      for (const b of data.blocks) {
        if (!isOf(b, 'task', t.id)) continue;
        if (b.status === 'done') used += minutes(b);
        else if (b.status === 'planned' && b.weekStart < ws && !past(b.date, b.end)) used += minutes(b);
      }
      for (const b of kept) if (isOf(b, 'task', t.id) && b.status === 'planned') used += minutes(b);
      return { t, rest: Math.max(0, t.minutes - used) };
    })
    .filter(j => j.rest > 0)
    .sort((a, b) => (a.t.deadline ?? '9999').localeCompare(b.t.deadline ?? '9999') || a.t.priority - b.t.priority);

  const placeTask = ({ t, rest }: { t: Task; rest: number }) => {
    const overdue = !!t.deadline && t.deadline < now.date;
    const last = t.deadline && !overdue && t.deadline < weekEnd ? t.deadline : weekEnd;
    const cand = days.filter(d => d <= last);
    while (rest > 0) {
      const dur = Math.min(120, rest);
      const d = cand.find(c => slot(c, dur, null) !== null);
      if (!d) break;
      put(d, slot(d, dur, null)!, dur, { type: 'task', id: t.id });
      rest -= dur;
    }
  };

  // --- Ziele ---
  const placeGoal = (g: Goal) => {
    const mine = () => out.filter(b => isOf(b, 'goal', g.id) && counts(b));
    const have = mine();
    const chunks: number[] = [];
    if (g.kind === 'sessions') {
      for (let i = have.length; i < g.target; i++) chunks.push(g.sessionMinutes);
    } else {
      let rest = Math.round(g.target * 60) - have.reduce((s, b) => s + minutes(b), 0);
      while (rest >= 15) { const c = Math.min(g.sessionMinutes, rest); chunks.push(c); rest -= c; }
    }
    const allowed = days.filter(d => g.days.includes(weekdayOf(d)));
    const win = WINDOWS[g.window];
    for (const dur of chunks) {
      const used = mine();
      const cnt = (d: string) => used.filter(b => b.date === d).length;
      const dist = (d: string) => (used.length ? Math.min(...used.map(b => Math.abs(idx(b.date) - idx(d)))) : 99);
      const cand = allowed
        .filter(d => g.kind === 'hours' || cnt(d) === 0)
        .sort((a, b) => cnt(a) - cnt(b) || dist(b) - dist(a) || load[a] - load[b] || idx(a) - idx(b));
      let ok = false;
      for (const w of win ? [win, null] : [null]) {
        for (const d of cand) {
          const s = slot(d, dur, w);
          if (s !== null) { put(d, s, dur, { type: 'goal', id: g.id }); ok = true; break; }
        }
        if (ok) break;
      }
      if (!ok) break;
    }
  };

  const urgent = jobs.filter(j => j.t.deadline && j.t.deadline <= weekEnd);
  const later = jobs.filter(j => !(j.t.deadline && j.t.deadline <= weekEnd));
  urgent.forEach(placeTask);
  goals.forEach(placeGoal);
  later.forEach(placeTask);
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}

/** Plant die aktuelle und ggf. die angezeigte Woche neu. Vergangene Wochen bleiben unverändert. */
export function replan(d: Data, weeks: string[], now: Now): Data {
  const cur = weekStartOf(now.date);
  let blocks = d.blocks;
  for (const ws of new Set(weeks)) {
    if (ws < cur) continue;
    const planned = planWeek({ ...d, blocks }, ws, now);
    blocks = blocks.filter(b => b.weekStart !== ws).concat(planned);
  }
  return { ...d, blocks };
}

export function goalProgress(g: Goal, weekBlocks: Block[]) {
  let done = 0, planned = 0;
  for (const b of weekBlocks) {
    if (!isOf(b, 'goal', g.id)) continue;
    const v = g.kind === 'sessions' ? 1 : minutes(b) / 60;
    if (b.status === 'done') done += v;
    if (b.status === 'planned') planned += v;
  }
  return { done, planned, target: g.target };
}

export interface Issue { level: 'error' | 'warn' | 'info'; text: string }

/** Der „Assistent“: findet Überschneidungen, Lücken bei Zielen, gefährdete Deadlines und verpasste Blöcke. */
export function analyze(data: Data, ws: string, now: Now): Issue[] {
  const issues: Issue[] = [];
  const wb = data.blocks.filter(b => b.weekStart === ws);
  const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

  for (const d of weekDays(ws)) {
    const evs = eventsOn(d, data.events);
    for (let i = 0; i < evs.length; i++)
      for (let j = i + 1; j < evs.length; j++)
        if (overlap(evs[i], evs[j]))
          issues.push({ level: 'error', text: `Überschneidung ${fmtDay(d)}: „${evs[i].title}“ und „${evs[j].title}“.` });
    for (const b of wb)
      if (b.date === d && b.status === 'planned' && evs.some(e => overlap(e, b)))
        issues.push({ level: 'warn', text: `${fmtDay(d)}: „${titleOf(data, b)}“ (fixiert) kollidiert mit einem Termin.` });
  }

  if (ws >= weekStartOf(now.date)) {
    for (const g of data.goals) {
      const p = goalProgress(g, wb);
      const missing = p.target - p.done - p.planned;
      if (missing > 0.01)
        issues.push({
          level: 'warn',
          text: `„${g.title}“: ${g.kind === 'sessions' ? `${missing}× ` : fmtDuration(missing * 60) + ' '}passen diese Woche nicht mehr in den Plan.`,
        });
    }
  }

  for (const t of data.tasks) {
    if (t.done || !t.deadline) continue;
    const got = data.blocks
      .filter(b => isOf(b, 'task', t.id) && counts(b) && b.date <= t.deadline!)
      .reduce((s, b) => s + minutes(b), 0);
    if (got >= t.minutes) continue;
    if (t.deadline < now.date) issues.push({ level: 'error', text: `Aufgabe „${t.title}“ ist überfällig (Deadline ${fmtDay(t.deadline)}).` });
    else if (t.deadline <= addDays(ws, 6))
      issues.push({ level: 'error', text: `Aufgabe „${t.title}“ passt nicht vollständig vor die Deadline (${fmtDay(t.deadline)}).` });
  }

  for (const b of wb)
    if (b.status === 'missed')
      issues.push({ level: 'info', text: `Verpasst: „${titleOf(data, b)}“ ${fmtDay(b.date)} ${minToHm(b.start)} – wird, wenn möglich, neu eingeplant.` });

  return issues;
}
