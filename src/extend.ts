/**
 * Block verlängern („+15“, „+30“, „+60 Min.“, Ende ziehen) und teilen („Teilen“, „Pause einfügen“).
 *
 * Verlängern: Das Ende des Blocks rückt nach hinten. Liegt etwas im Weg, das nicht weicht (fester Termin, Apple-Termin,
 * fixierter oder erledigter Block), wird es nicht überdeckt: Der Block wächst bis zu dessen Beginn, der Rest geht als
 * Fortsetzung (gleiche Quelle/Aufgabe/Ziel, fixiert) direkt nach dem Hindernis weiter – über weitere Hindernisse
 * hinweg. Ist an diesem Tag kein Platz mehr (Ende des Planungsfensters), geht es am nächsten freien Platz weiter
 * (folgende Tage; bei Zielen nur in derselben Woche). Nicht fixierte geplante Blöcke im Weg weichen wie immer
 * (Planer, relocate.ts meldet es) – die Fortsetzung kommt trotzdem direkt hinter das Hindernis.
 *
 * Innerer Aufgaben-Teil eines Zielblocks („Block im Block“): Die folgenden Teile desselben Zielblocks rücken hinter
 * die Verlängerung bzw. Fortsetzung (am selben Tag, ebenfalls um Hindernisse herum). Was von ihnen an diesem Tag nicht
 * mehr passt, gibt der Block frei: Der Planer plant die Zielzeit neu und vergibt sie der Reihe nach an die Aufgaben.
 *
 * Abrechnung (Entscheidungen, siehe README):
 *  - Aufgaben und Projektaufgaben (auch als Teil eines Zielblocks): Verlängern heißt „die Aufgabe braucht länger“.
 *    Würde die Aufgabe damit (erledigt + geplant, alle Wochen) ihre Schätzung überschreiten, wächst die Schätzung um
 *    den Überhang (höchstens um die verlängerte Zeit). Projektaufgaben: über den Projektmanager (Sync), siehe
 *    `estimate` im Ergebnis. Andere Blöcke der Aufgabe bleiben so, wie sie sind.
 *  - Stunden-Ziel mit verknüpften Aufgaben: Die Verlängerung kommt zum Wochenziel hinzu (`extra` am Block, zählt nicht
 *    gegen das Ziel) – spätere Zielblöcke behalten ihre Zeit, die folgenden Aufgaben rutschen in der Reihenfolge des
 *    Ziels nach hinten (was nicht mehr in die Zielzeit der Woche passt, wie bisher: nächste Woche bzw. Zusatzblöcke
 *    vor der Fälligkeit mit Hinweis).
 *  - Stunden-Ziel ohne Aufgaben: wie jede Nutzeränderung – das Wochenziel bleibt, spätere nicht fixierte Blöcke des
 *    Ziels werden entsprechend gekürzt.
 *  - Einheiten-/Täglich-Ziele: Jeder Block zählt als Einheit, deshalb keine Fortsetzung als zweiter Block und kein
 *    Teilen (Verlängern bis zum Hindernis geht).
 *
 * Teilen: Block (bzw. ganzer Zielblock mit Aufgaben) an einer Uhrzeit in zwei fixierte Teile; Aufgaben-Teile werden an
 * der Stelle geschnitten. Mit Pause rückt der zweite Teil (samt folgender Aufgaben-Teile) um die Pause nach hinten –
 * um Hindernisse herum wie beim Verlängern; nicht fixierte Blöcke dort weichen.
 */
import { absenceOn, activeEvents, blockTask, ceil15, countsFor, eventSpan, goalTasks, subtract, titleOf } from './scheduler';
import { groupOf } from './goalgroup';
import { addDays, fmtDay, fmtDuration, minToHm, Now, uid, weekdayOf, weekStartOf } from './time';
import { Block, Data, Task } from './types';

type Iv = [number, number];
/** Kleinster eigener Teil einer Fortsetzung (min); kleinere Lücken zwischen Hindernissen werden übersprungen. */
export const MIN_PART = 15;
/** Wie viele Tage nach dem Block höchstens nach Platz für die Fortsetzung gesucht wird (Aufgaben). */
const SEARCH_DAYS = 14;

const len = (b: { start: number; end: number }) => b.end - b.start;
const byTime = (a: Block, b: Block) => a.date.localeCompare(b.date) || a.start - b.start;

export interface Obstacle { start: number; end: number; title: string }

/**
 * Was an Tag date nicht überdeckt werden darf: feste Termine und Apple-Termine (mit Anfahrt/Rückweg), erledigte und
 * fixierte Blöcke (außer `ignore`). soft: auch nicht fixierte geplante Blöcke (für „freien“ Platz an späteren Tagen).
 */
export function obstaclesOn(d: Data, date: string, ignore: Set<string>, soft = false): Obstacle[] {
  const out: Obstacle[] = activeEvents(d, date).map(e => ({ ...eventSpan(e), title: e.title }));
  for (const b of d.blocks) {
    if (b.date !== date || ignore.has(b.id) || b.status === 'skipped' || b.status === 'missed') continue;
    if (b.status === 'done' || b.locked || soft) out.push({ start: b.start, end: b.end, title: titleOf(d, b) });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

const freeIvs = (obs: Obstacle[], lo: number, hi: number): Iv[] =>
  obs.reduce<Iv[]>((ivs, o) => subtract(ivs, o.start, o.end), hi > lo ? [[lo, hi]] : []);

/** Zu legender Inhalt: Teil `part` mit `len` Minuten (die erste Fortsetzung schließt ggf. direkt an `part` an). */
interface Job { part: Block; len: number; sameDay?: boolean }
/** Gelegtes Stück; `after` = Hindernis direkt davor (für die Meldung). */
export interface Piece { part: Block; date: string; start: number; end: number; after?: string }

/**
 * Füllt die freien Intervalle eines Tages der Reihe nach mit den Jobs. Ein Intervall wird genommen, wenn es direkt
 * am letzten Stück anschließt oder mindestens MIN_PART lang ist.
 */
function fillDay(jobs: Job[], date: string, ivs: Iv[], obs: Obstacle[], from: number, out: Piece[]) {
  let prevEnd = from;
  for (const [a0, z] of ivs) {
    const a = Math.max(a0, from);
    if (!jobs.length) break;
    if (z <= a || (a !== prevEnd && z - a < MIN_PART)) continue;
    // Hindernis direkt davor (nur wenn das Stück nicht direkt anschließt)
    const before = a === prevEnd ? undefined : obs.filter(o => o.end <= a && o.end > prevEnd).sort((x, y) => y.end - x.end)[0];
    let cur = a;
    let first = true;
    while (jobs.length && cur < z) {
      const j = jobs[0];
      let take = Math.min(z - cur, j.len);
      // Kein Rest unter MIN_PART für später (z. B. 25 + 5 min): hier entsprechend weniger nehmen bzw. überspringen
      if (take < j.len && j.len - take < MIN_PART) {
        take = j.len - MIN_PART;
        if (take <= 0 || (take < MIN_PART && cur === a && a !== prevEnd)) break;
      }
      out.push({ part: j.part, date, start: cur, end: cur + take, ...(first && before ? { after: before.title } : {}) });
      first = false;
      j.len -= take;
      cur += take;
      if (j.len <= 0) jobs.shift();
    }
    if (cur > a) prevEnd = cur;
  }
}

interface FlowOpts { hi: number; sameWeek: boolean; ws: string; now: Now; nextDays: boolean }

/**
 * Legt die Jobs ab (date, min): erst an diesem Tag bis `hi`, dann (nextDays) an den folgenden Tagen im
 * Planungsfenster – bevorzugt in einer Lücke ohne andere Blöcke, sonst über nicht fixierte Blöcke (die weichen).
 * Jobs mit sameDay werden nur an diesem Tag gelegt (Rest = übrig). Liefert die Stücke und was übrig blieb.
 */
function flow(d: Data, jobs: Job[], at: { date: string; min: number }, ignore: Set<string>, o: FlowOpts): { pieces: Piece[]; left: Job[] } {
  const st = d.settings;
  const pieces: Piece[] = [];
  const obs0 = obstaclesOn(d, at.date, ignore);
  fillDay(jobs, at.date, freeIvs(obs0, at.min, o.hi), obs0, at.min, pieces);
  const left = jobs.filter(j => j.sameDay);
  const rest = jobs.filter(j => !j.sameDay);
  if (!o.nextDays) return { pieces, left: [...left, ...rest] };
  for (let k = 1; k <= SEARCH_DAYS && rest.length; k++) {
    const date = addDays(at.date, k);
    if (o.sameWeek && weekStartOf(date) !== o.ws) break;
    if (date < o.now.date || (st.freeDays ?? []).includes(weekdayOf(date)) || absenceOn(d, date)) continue;
    const lo = date === o.now.date ? Math.max(st.dayStart, ceil15(o.now.min)) : st.dayStart;
    const total = rest.reduce((s, j) => s + j.len, 0);
    const hard = obstaclesOn(d, date, ignore);
    const clean = freeIvs(obstaclesOn(d, date, ignore, true), lo, st.dayEnd).find(([a, z]) => z - ceil15(a) >= total);
    if (clean) fillDay(rest, date, [[ceil15(clean[0]), clean[1]]], hard, ceil15(clean[0]), pieces);
    else fillDay(rest, date, freeIvs(hard, lo, st.dayEnd).map(([a, z]): Iv => [ceil15(a), z]).filter(([a, z]) => z > a), hard, lo, pieces);
  }
  return { pieces, left: [...left, ...rest] };
}

/** Änderung der Schätzung einer Aufgabe (Projektaufgaben: an den Projektmanager weitergeben). */
export interface EstimateChange { type: 'task' | 'project'; id: string; title: string; from: number; to: number }

export interface BlockPlan {
  data: Data;
  /** Kurze Meldung für den Nutzer */
  message: string;
  estimate?: EstimateChange;
  /** Neue Teile (Vorschau beim Ziehen) */
  pieces: { date: string; start: number; end: number }[];
  /** Geht etwas hinter einem Hindernis bzw. an einem anderen Tag weiter? */
  crossed: boolean;
}
export type PlanResult = BlockPlan | { error: string };

const goalOf = (d: Data, b: Block) => (b.source.type === 'goal' ? d.goals.find(g => g.id === b.source.id) : undefined);
/** Einheiten-/Täglich-Ziel: jeder Block zählt als Einheit. */
const countGoal = (d: Data, b: Block) => { const g = goalOf(d, b); return !!g && g.kind !== 'hours'; };

/**
 * Teile, die zusammen verschoben werden: Block id und (innerer Teil eines Zielblocks) die folgenden verschiebbaren
 * Teile desselben Zielblocks.
 */
function unitFrom(d: Data, b: Block): Block[] {
  const grp = groupOf(d.blocks, b.id);
  if (!grp) return [b];
  const k = grp.findIndex(x => x.id === b.id);
  const out = [b];
  for (const p of grp.slice(k + 1)) { if (p.status !== 'planned') break; out.push(p); }
  return out;
}

/**
 * Aus Stücken Blöcke machen: erstes Stück eines Teils behält dessen id, weitere bekommen neue; alle fixiert.
 * keep: bestehender Teil, an den direkt anschließende Stücke angehängt werden. extraOf: Teil, dessen neue Minuten
 * als `extra` zählen (Verlängerung bei Zielen mit Aufgaben).
 */
function build(pieces: Piece[], keep: Map<string, Block>, extraOf?: string): Block[] {
  const out: Block[] = [];
  const used = new Set<string>();
  for (const p of pieces) {
    const base = keep.get(p.part.id);
    // direkt an den bestehenden (verlängerten) Teil anschließend: dieser wird länger
    if (base && base.date === p.date && base.end === p.start) {
      base.end = p.end;
      if (extraOf === base.id) base.extra = (base.extra ?? 0) + len(p);
      continue;
    }
    const first = !base && !used.has(p.part.id);
    used.add(p.part.id);
    const n: Block = { ...p.part, id: first ? p.part.id : uid(), date: p.date, weekStart: weekStartOf(p.date), start: p.start, end: p.end, status: 'planned', locked: true };
    if (extraOf === p.part.id && !first) n.extra = len(p);
    else if (!first) delete n.extra;
    delete n.placeId; // vergibt der Planer neu (Zeitfenster)
    out.push(n);
  }
  return [...keep.values(), ...out];
}

/** Aufgabe hinter dem Block (eigener Block bzw. Projektaufgabe, an der ein Zielblock arbeitet). */
function taskOf(d: Data, b: Block): { t: Task; type: 'task' | 'project' } | undefined {
  if (b.source.type === 'task') { const t = d.tasks.find(x => x.id === b.source.id); return t && { t, type: 'task' }; }
  if (b.source.type === 'project') { const t = d.projectTasks?.find(x => x.id === b.source.id); return t && { t, type: 'project' }; }
  const t = blockTask(d, b);
  return t && { t, type: 'project' };
}

/** Schätzung anpassen, wenn erledigt + geplant + add sie überschreitet (siehe oben). */
function bumpEstimate(d: Data, b: Block, add: number): { data: Data; change?: EstimateChange } {
  const x = taskOf(d, b);
  if (!x || !(x.t.minutes > 0)) return { data: d };
  const { t, type } = x;
  let used = 0;
  for (const y of d.blocks) if (countsFor(y, type, t.id) && (y.status === 'done' || y.status === 'planned')) used += len(y);
  for (const w of d.history ?? []) used += w.tasks?.[t.id] ?? 0;
  const over = Math.min(add, used + add - t.minutes);
  if (over <= 0) return { data: d };
  const to = t.minutes + over;
  const change: EstimateChange = { type, id: t.id, title: t.title, from: t.minutes, to };
  return {
    change,
    data: type === 'task'
      ? { ...d, tasks: d.tasks.map(y => (y.id === t.id ? { ...y, minutes: to } : y)) }
      : { ...d, projectTasks: (d.projectTasks ?? []).map(y => (y.id === t.id ? { ...y, minutes: to } : y)) },
  };
}

const names = (xs: string[]) => {
  const q = xs.map(x => `„${x}“`);
  return q.length <= 1 ? q.join('') : q.length === 2 ? `${q[0]} und ${q[1]}` : `${q[0]}, ${q[1]} und weitere`;
};
const where = (p: Piece, from: Block) =>
  p.date !== from.date ? `${fmtDay(p.date)} um ${minToHm(p.start)}` : p.after ? `nach „${p.after}“ um ${minToHm(p.start)}` : `um ${minToHm(p.start)}`;

/**
 * Block `id` um `add` Minuten verlängern (siehe oben). opts.hi: Grenze am Tag des Blocks (Standard: Ende des
 * Planungsfensters bzw. das bisherige Ende, falls später); beim Ziehen 24:00 und ohne Folgetage.
 */
export function planExtend(d: Data, id: string, add: number, now: Now, opts: { hi?: number; nextDays?: boolean } = {}): PlanResult {
  const b = d.blocks.find(x => x.id === id);
  if (!b || b.status !== 'planned') return { error: 'Nur geplante Blöcke lassen sich verlängern.' };
  if (!(add > 0)) return { error: 'Keine Verlängerung angegeben.' };
  const unit = unitFrom(d, b);
  const ids = new Set(unit.map(x => x.id));
  const tail = unit.slice(1);
  const unitEnd = unit[unit.length - 1].end;
  const g = goalOf(d, b);
  const jobs: Job[] = [{ part: b, len: add }, ...tail.map(p => ({ part: p, len: len(p), sameDay: true }))];
  const r = flow(d, jobs, { date: b.date, min: b.end }, ids, {
    hi: opts.hi ?? Math.min(24 * 60, Math.max(d.settings.dayEnd, unitEnd)), sameWeek: !!g, ws: b.weekStart, now, nextDays: opts.nextDays ?? true,
  });
  const title = titleOf(d, b);
  const own = r.pieces.filter(p => p.part.id === b.id);
  const placed = own.reduce((s, p) => s + len(p), 0);
  if (placed < add) {
    const why = obstaclesOn(d, b.date, ids).find(o => o.start >= b.end && o.start < b.end + add);
    return { error: placed === 0 && why && opts.nextDays === false ? `„${why.title}“ liegt im Weg.` : `Kein Platz mehr: „${title}“ passt ${g ? 'diese Woche' : 'in den nächsten Tagen'} nicht mehr ${add} Min. länger.` };
  }
  const cont = own.find(p => p.date !== b.date || p.start !== b.end);
  if (cont && countGoal(d, b))
    return { error: `„${title}“ zählt als Einheit – ein zweiter Block hinter „${cont.after ?? 'dem Hindernis'}“ ginge nicht. Bitte kürzer verlängern oder den Block verschieben.` };

  // Neue Blöcke: der verlängerte Teil (bzw. Fortsetzungen) und die nachgerückten Teile; Rest der Teile wird frei
  const keep = new Map<string, Block>([[b.id, { ...b, locked: true }]]);
  const linked = !!g && g.kind === 'hours' && goalTasks(d, g.id).length > 0;
  const blocks = build(r.pieces, keep, linked ? b.id : undefined);
  let data: Data = { ...d, blocks: [...d.blocks.filter(x => !ids.has(x.id)), ...blocks].sort(byTime) };
  const est = bumpEstimate(data, b, add);
  data = est.data;

  // Meldung
  const parts: string[] = [];
  const task = b.source.type === 'goal' ? blockTask(d, b) : undefined;
  let msg = `+${add} Min.${task ? ` für „${task.title}“` : ''}`;
  if (cont) parts.push(cont.date !== b.date ? `an diesem Tag kein Platz mehr, geht ${where(cont, b)} weiter` : `geht ${where(cont, b)} weiter`);
  const pushed = r.pieces.find(p => p.part.id !== b.id && (p.after || p.date !== b.date));
  if (pushed) {
    const pt = blockTask(d, pushed.part);
    parts.push(`${pt ? `„${pt.title}“` : 'der Rest des Zielblocks'} geht ${where(pushed, b)} weiter`);
  }
  if (r.left.length) parts.push(`${names([...new Set(r.left.map(j => blockTask(d, j.part)?.title ?? g?.title ?? ''))])} passt heute nicht mehr dahinter und wird neu eingeplant`);
  if (linked && task) {
    // Aufgaben des Ziels nach dieser, die diese Woche Zielzeit haben: rutschen nach hinten
    const order = goalTasks(d, g!.id);
    const i = order.findIndex(t => t.id === task.id);
    const later = order.slice(i + 1).filter(t => d.blocks.some(x => x.projectTask === t.id && x.weekStart === b.weekStart && x.status === 'planned'));
    if (later.length) parts.push(`${names(later.map(t => t.title))} ${later.length > 1 ? 'rutschen' : 'rutscht'} nach hinten`);
  } else if (g && g.kind === 'hours' && !linked && d.blocks.some(x => x.source.type === 'goal' && x.source.id === g.id && x.weekStart === b.weekStart
    && x.status === 'planned' && !x.locked && !ids.has(x.id) && (x.date > b.date || (x.date === b.date && x.start > b.end)))) {
    parts.push(`spätere Blöcke von „${g.title}“ werden kürzer (Wochenziel bleibt)`);
  }
  if (parts.length) msg += ` – ${parts.join('; ')}.`;
  if (est.change) msg += ` Schätzung von „${est.change.title}“: ${fmtDuration(est.change.from)} → ${fmtDuration(est.change.to)}.`;

  const pieces = blocks.map(x => ({ date: x.date, start: x.start, end: x.end }));
  const crossed = !!cont || !!pushed || r.left.length > 0;
  return { data, message: msg, estimate: est.change, pieces, crossed };
}

/**
 * Freie Minuten zwischen dem Ende von Block id und `end` (wie planExtend sie füllen würde): Hindernisse zählen nicht,
 * Lücken unter MIN_PART zwischen Hindernissen auch nicht.
 */
export function freeUntil(d: Data, id: string, end: number): number {
  const b = d.blocks.find(x => x.id === id);
  if (!b) return 0;
  const ids = new Set(unitFrom(d, b).map(x => x.id));
  let n = 0;
  for (const [a, z] of freeIvs(obstaclesOn(d, b.date, ids), b.end, 24 * 60)) {
    if (a !== b.end && z - a < MIN_PART) continue;
    n += Math.max(0, Math.min(z, end) - a);
  }
  return n;
}

/**
 * Ende ziehen: Block id soll bis `end` gehen. Hindernisse dazwischen werden ausgespart (Teile davor und danach), die
 * Zeit im Block ist die freie Zeit bis `end`. null = kein Verlängern (kürzer bzw. gleich).
 */
export function planExtendTo(d: Data, id: string, end: number, now: Now): PlanResult | null {
  const b = d.blocks.find(x => x.id === id);
  if (!b || end <= b.end) return null;
  const add = freeUntil(d, id, end);
  if (add <= 0) {
    const o = obstaclesOn(d, b.date, new Set([id])).find(o => o.start <= b.end && o.end > b.end) ?? obstaclesOn(d, b.date, new Set([id])).find(o => o.start >= b.end && o.start < end);
    return { error: o ? `„${o.title}“ liegt im Weg.` : 'Kein Platz zum Verlängern.' };
  }
  return planExtend(d, id, add, now, { hi: 24 * 60, nextDays: false });
}

/** Ausführen (z. B. innerhalb von update): neue Daten oder unverändert. */
export const extendBlock = (d: Data, id: string, add: number, now: Now) => { const r = planExtend(d, id, add, now); return 'error' in r ? d : r.data; };

/** Grenzen fürs Teilen von Block id: ganzer Zielblock mit Aufgaben bzw. der Block selbst. */
export function splitRange(d: Data, id: string): { start: number; end: number } | undefined {
  const b = d.blocks.find(x => x.id === id);
  if (!b) return undefined;
  const u = groupOf(d.blocks, id) ?? [b];
  return { start: u[0].start, end: u[u.length - 1].end };
}

/** Vorschlag für die Teilungszeit: Mitte, auf 15 min gerundet. */
export function splitDefault(r: { start: number; end: number }): number {
  const m = Math.round((r.start + r.end) / 2 / 15) * 15;
  return Math.min(r.end - MIN_PART, Math.max(r.start + MIN_PART, m));
}

/**
 * Block id (bzw. seinen Zielblock mit Aufgaben) um `at` teilen; mit `pause` (min) rückt der zweite Teil um so viel
 * nach hinten (um Hindernisse herum). Beide Teile sind fixiert.
 */
export function planSplit(d: Data, id: string, at: number, pause: number, now: Now): PlanResult {
  const b = d.blocks.find(x => x.id === id);
  if (!b || b.status !== 'planned') return { error: 'Nur geplante Blöcke lassen sich teilen.' };
  if (countGoal(d, b)) return { error: 'Teilen geht bei Einheiten-Zielen nicht (jeder Block zählt als Einheit).' };
  const unit = groupOf(d.blocks, id) ?? [b];
  const S = unit[0].start, E = unit[unit.length - 1].end;
  if (at < S + MIN_PART || at > E - MIN_PART) return { error: `Teilen geht frühestens ${MIN_PART} Min. nach Beginn und spätestens ${MIN_PART} Min. vor Ende.` };
  const right = unit.filter(x => x.end > at);
  if (right.some(x => x.status !== 'planned')) return { error: 'Der Teil nach der Teilung ist schon erledigt.' };
  if (b.date < now.date || (b.date === now.date && at <= now.min)) return { error: 'Die Teilung läge in der Vergangenheit.' };
  const ids = new Set(unit.map(x => x.id));
  const out: Block[] = [];
  const rightParts: Block[] = [];
  for (const x of unit) {
    if (x.end <= at) { out.push(x.status === 'planned' ? { ...x, locked: true } : x); continue; }
    if (x.start < at) {
      out.push({ ...x, end: at, locked: true });
      const r: Block = { ...x, id: uid(), start: at, locked: true };
      delete r.extra;
      rightParts.push(r);
    } else rightParts.push({ ...x, locked: true });
  }
  const title = titleOf(d, b);
  let pieces: Piece[];
  if (pause > 0) {
    const g = goalOf(d, b);
    const jobs: Job[] = rightParts.map(p => ({ part: p, len: len(p) }));
    const rr = flow(d, jobs, { date: b.date, min: at + pause }, ids, {
      hi: Math.min(24 * 60, Math.max(d.settings.dayEnd, E + pause)), sameWeek: !!g, ws: b.weekStart, now, nextDays: true,
    });
    if (rr.left.length) return { error: `Kein Platz mehr für den zweiten Teil von „${title}“ ${g ? 'in dieser Woche' : 'in den nächsten Tagen'}.` };
    pieces = rr.pieces;
  } else pieces = rightParts.map(p => ({ part: p, date: p.date, start: p.start, end: p.end }));
  const made = build(pieces, new Map());
  const blocks = [...out, ...made];
  const data: Data = { ...d, blocks: [...d.blocks.filter(x => !ids.has(x.id)), ...blocks].sort(byTime) };
  const first = pieces[0];
  const message = pause > 0
    ? `Pause ${minToHm(at)}–${minToHm(at + pause)} eingefügt – „${title}“ geht ${where(first, b)} weiter.`
    : `„${title}“ um ${minToHm(at)} geteilt.`;
  return { data, message, pieces: blocks.map(x => ({ date: x.date, start: x.start, end: x.end })), crossed: pause > 0 };
}

export const splitBlock = (d: Data, id: string, at: number, pause: number, now: Now) => { const r = planSplit(d, id, at, pause, now); return 'error' in r ? d : r.data; };
