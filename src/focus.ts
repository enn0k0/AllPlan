/**
 * Fokuszeit: EINE gemeinsame Fokuszeit mit EINER Liste (Reihenfolge) von Dingen, an denen gearbeitet wird – statt
 * Aufgaben vorab fest in den Kalender zu legen.
 *
 * Fokuszeit im Kalender (beides geht, auch zusammen):
 *  - „X Stunden pro Woche“: ein Stunden-Ziel mit `focusTime` (focusGoal); der Planer legt Fokusblöcke in freie Zeit
 *    wie bei jedem Stunden-Ziel (Tage, Tageszeit, Orte, Block-Längen).
 *  - feste Fokuszeiten: FixedEvent mit kind 'focus' (wöchentlich oder einmalig, optional an einem Ort). Sie zählen für
 *    die Wochenstunden mit (der Planer legt nur den Rest, siehe effectiveTarget in scheduler.ts).
 * Fokusblöcke tragen keine feste Aufgabe.
 *
 * Fokus-Liste (focusQueue): offene Projektaufgaben (außer „nicht in Fokuszeit“ bzw. ausgeschlossene Projekte), eigene
 * Aufgaben und Ziele „in der Fokuszeit“ (Goal.inFocus; ohne offene Aufgaben als „am Ziel arbeiten“). Vorschlag
 * (suggestedQueue): gefährdete bzw. bald fällige Fristen zuerst, dann Ausgewogenheit (Projekte/Ziele mit wenig Zeit
 * diese Woche im Verhältnis zu ihrem Anteil), dann Priorität, dann Reihenfolge im Projekt. Eigene Reihenfolge
 * (data.focus.order, Ziehen in der Liste) hat Vorrang; Fristen in Gefahr werden markiert („Frist!“, „nach oben“).
 *
 * Arbeiten (FocusSession): In der Fokuszeit wird der nächste Punkt vorgeschlagen (nextItem, Ort der Fokuszeit
 * beachtet) oder ein anderer gewählt, dazu „Wie lange?“. Die Einheit läuft (nicht vorab geplant) bis „Stopp“,
 * „Erledigt“ oder zum Ende der gewählten Dauer (autoEnd). Ihre Zeit zählt für die Aufgabe, das Projekt und das Ziel.
 */
import { Block, Data, FocusRef, FocusSession, Goal, ID, ProjectTask, Task } from './types';
import {
  absenceOn, activeEvents, ceil15, pauseOn, effectiveTarget, eventSpan, fixedFocusMinutes, goalDays, Issue, IssueAction, isFocusBlock, isFocusEvent, subtract,
} from './scheduler';
import { addDays, fmtDay, fmtDuration, Now, uid, weekdayOf, weekStartOf } from './time';
import { prefsOf } from './places';

/** id der beim Migrieren bzw. zuerst angelegten Fokuszeit (auf allen Geräten gleich). */
export const FOCUS_GOAL_ID = 'focus-time';

/** Standard der gemeinsamen Fokuszeit. */
export const FOCUS_DEFAULTS = { title: 'Fokuszeit', color: '#1a9bb0', sessionMinutes: 60, maxBlock: 180, days: [0, 1, 2, 3, 4] };

/** Wahl bei „Wie lange?“ (Minuten); dazu „bis zum Ende der Fokuszeit“. */
export const DURATIONS = [15, 30, 45, 60, 90];

/** Die Fokuszeit (Ziel mit focusTime); bei mehreren die mit der kleinsten id (auf allen Geräten gleich). */
export const focusGoal = (d: Pick<Data, 'goals'>): Goal | undefined =>
  d.goals.filter(g => g.focusTime).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];

/** Feste Fokuszeiten (FixedEvent mit kind 'focus'). */
export const focusEvents = (d: Pick<Data, 'events'>) => d.events.filter(isFocusEvent);

/** Fokuszeit anlegen bzw. Wochenstunden (und weitere Felder) ändern. */
export function setFocusHours(d: Data, hours: number, patch: Partial<Goal> = {}): Data {
  const target = Math.max(0, Math.round(hours * 4) / 4);
  const g = focusGoal(d);
  if (g) return { ...d, goals: d.goals.map(x => (x.id === g.id ? { ...x, ...patch, target } : x)) };
  const id = d.goals.some(x => x.id === FOCUS_GOAL_ID) ? uid() : FOCUS_GOAL_ID;
  const goal: Goal = {
    id, title: FOCUS_DEFAULTS.title, kind: 'hours', target, sessionMinutes: FOCUS_DEFAULTS.sessionMinutes, maxBlock: FOCUS_DEFAULTS.maxBlock,
    window: 'any', days: [...FOCUS_DEFAULTS.days], color: FOCUS_DEFAULTS.color, focusTime: true, ...patch,
  };
  return { ...d, goals: [...d.goals, goal] };
}

export const refKey = (r: FocusRef) => `${r.type}:${r.id}`;
export function parseRef(k: string): FocusRef | null {
  const i = k.indexOf(':');
  const type = k.slice(0, i);
  return i > 0 && (type === 'project' || type === 'task' || type === 'goal') ? { type, id: k.slice(i + 1) } : null;
}

// ------------------------------------------------------------------------------------------ Fokuszeiten

/** Eine Fokuszeit an einem Tag: Fokusblock (blockId) oder Vorkommen einer festen Fokuszeit (eventId). */
export interface FocusSlot { key: string; date: string; start: number; end: number; placeId?: ID; blockId?: ID; eventId?: ID }

/** Fokuszeiten an einem Tag (geplante und erledigte Fokusblöcke, feste Fokuszeiten), nach Beginn sortiert. */
export function focusSlotsOn(d: Data, date: string): FocusSlot[] {
  const out: FocusSlot[] = [];
  for (const b of d.blocks)
    if (b.date === date && (b.status === 'planned' || b.status === 'done') && isFocusBlock(d, b))
      out.push({ key: b.id, date, start: b.start, end: b.end, placeId: b.placeId, blockId: b.id });
  for (const e of activeEvents(d, date, { external: false }))
    if (isFocusEvent(e)) out.push({ key: `${e.id}@${date}`, date, start: e.start, end: e.end, placeId: e.placeId, eventId: e.id });
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Fokuszeit, die gerade läuft. */
export const focusSlotAt = (d: Data, now: Now) => focusSlotsOn(d, now.date).find(s => s.start <= now.min && now.min < s.end);

/** Nächste Fokuszeit ab jetzt (höchstens `days` Tage voraus). */
export function nextFocusSlot(d: Data, now: Now, days = 14): FocusSlot | undefined {
  for (let i = 0; i <= days; i++) {
    const date = addDays(now.date, i);
    const s = focusSlotsOn(d, date).find(x => date > now.date || x.end > now.min);
    if (s) return s;
  }
  return undefined;
}

/** Fokuszeit, zu der ein Block bzw. Vorkommen gehört (für das Popup). */
export function slotOf(d: Data, at: { blockId?: ID; eventId?: ID; date: string }): FocusSlot | undefined {
  return focusSlotsOn(d, at.date).find(s => (at.blockId ? s.blockId === at.blockId : s.eventId === at.eventId));
}

/**
 * Fokuszeit (min) ab jetzt bis einschließlich Tag `until`: geplante Fokusblöcke und feste Fokuszeiten. Wochen nach der
 * laufenden, für die noch keine Fokusblöcke geplant sind, werden geschätzt: Wochenstunden der Fokuszeit (ohne die
 * festen) gleichmäßig auf ihre erlaubten Tage ohne Urlaub verteilt.
 */
export function focusAvailable(d: Data, now: Now, until: string): number {
  if (until < now.date) return 0;
  const g = focusGoal(d);
  const cur = weekStartOf(now.date);
  const plannedWeeks = new Set(g ? d.blocks.filter(b => b.source.type === 'goal' && b.source.id === g.id).map(b => b.weekStart) : []);
  const last = until < addDays(now.date, 366) ? until : addDays(now.date, 366);
  const perDay = new Map<string, number>();
  const estimate = (ws: string, date: string) => {
    if (!g) return 0;
    if (!perDay.has(ws)) {
      const allowed = Array.from({ length: 7 }, (_, i) => addDays(ws, i))
        .filter(x => goalDays(g, d.settings.freeDays ?? []).includes(weekdayOf(x)) && !absenceOn(d, x) && !pauseOn(d, x));
      perDay.set(ws, allowed.length ? (effectiveTarget(d, g, ws) * 60) / allowed.length : 0);
      perDay.set(`${ws}|days`, allowed.length ? 1 : 0);
      for (const x of allowed) perDay.set(`ok|${x}`, 1);
    }
    return perDay.get(`ok|${date}`) ? perDay.get(ws)! : 0;
  };
  let n = 0;
  for (let date = now.date; date <= last; date = addDays(date, 1)) {
    const ws = weekStartOf(date);
    const est = ws > cur && !plannedWeeks.has(ws);
    for (const s of focusSlotsOn(d, date)) {
      if (est && s.blockId) continue;
      const from = date === now.date ? Math.max(s.start, now.min) : s.start;
      n += Math.max(0, s.end - from);
    }
    if (est) n += estimate(ws, date);
  }
  return Math.round(n);
}

// ------------------------------------------------------------------------------------------ Einheiten

/** Laufende Fokus-Einheit (höchstens eine). */
export const runningSession = (d: Pick<Data, 'focusSessions'>) => (d.focusSessions ?? []).find(s => s.end === undefined);

/** Spätestes Ende einer Einheit: gewählte Dauer, höchstens Mitternacht. */
const limitOf = (s: FocusSession) => Math.min(1440, s.start + (s.plan && s.plan > 0 ? s.plan : 1440));

/** Minuten einer Einheit; laufende bis jetzt (bzw. bis zu ihrem spätesten Ende). */
export function sessionMinutes(s: FocusSession, now?: Now): number {
  if (s.end !== undefined) return Math.max(0, Math.min(1440, s.end) - s.start);
  if (!now || now.date < s.date) return 0;
  const end = now.date > s.date ? limitOf(s) : Math.min(now.min, limitOf(s));
  return Math.max(0, end - s.start);
}

/** Titel eines Punkts (Projektaufgaben „Projekt: Aufgabe“). */
export function refTitle(d: Data, r: FocusRef): string {
  if (r.type === 'project') { const t = d.projectTasks?.find(x => x.id === r.id); return t ? `${t.project}: ${t.title}` : '(gelöscht)'; }
  if (r.type === 'task') return d.tasks.find(x => x.id === r.id)?.title ?? '(gelöscht)';
  return d.goals.find(x => x.id === r.id)?.title ?? '(gelöscht)';
}

/** Projekt und Ziel, für die die Zeit eines Punkts zählt. */
function countsFor(d: Data, r: FocusRef): { projectId?: ID; goalId?: ID } {
  if (r.type === 'goal') return { goalId: r.id };
  if (r.type === 'project') {
    const t = d.projectTasks?.find(x => x.id === r.id);
    return { ...(t ? { projectId: t.projectId } : {}), ...(t?.goalId && d.goals.some(g => g.id === t.goalId) ? { goalId: t.goalId } : {}) };
  }
  return {};
}

/** Einheit beginnen (eine laufende wird vorher beendet). minutes = „Wie lange?“. */
export function startSession(d: Data, ref: FocusRef, now: Now, minutes: number, at: { blockId?: ID; eventId?: ID } = {}): Data {
  const x = stopSession(d, now);
  const s: FocusSession = {
    id: uid(), date: now.date, start: now.min, plan: Math.max(5, Math.round(minutes)), ref, title: refTitle(d, ref),
    ...countsFor(d, ref), ...(at.blockId ? { blockId: at.blockId } : {}), ...(at.eventId ? { eventId: at.eventId } : {}),
  };
  return { ...x, focusSessions: [...(x.focusSessions ?? []), s] };
}

/** Laufende Einheit beenden (done: als erledigt markiert). Eine Einheit ohne Dauer (sofort gestoppt) entfällt. */
export function stopSession(d: Data, now: Now, done = false): Data {
  const s = runningSession(d);
  if (!s) return d;
  const end = now.date > s.date ? limitOf(s) : Math.min(Math.max(now.min, s.start), limitOf(s));
  const list = (d.focusSessions ?? []).filter(x => x.id !== s.id);
  if (end <= s.start && !done) return { ...d, focusSessions: list };
  const next = { ...d, focusSessions: [...list, { ...s, end, ...(done ? { done: true } : {}) }] };
  // „Erledigt“: Punkt abhaken (Projektaufgaben zusätzlich im Projektmanager, siehe App.tsx)
  return done ? finishRef(next, s.ref) : next;
}

/** Einheiten, deren gewählte Dauer abgelaufen ist, beenden (gleiches Objekt, wenn nichts abläuft). */
export function autoEnd(d: Data, now: Now): Data {
  const s = runningSession(d);
  if (!s || (now.date === s.date && now.min < limitOf(s)) || now.date < s.date) return d;
  return { ...d, focusSessions: (d.focusSessions ?? []).map(x => (x.id === s.id ? { ...x, end: limitOf(s) } : x)) };
}

/**
 * Punkt erledigen (im Planer-Dokument): eigene Aufgabe done, Projektaufgabe im Spiegel done (der Projektmanager wird
 * von der App aktualisiert, siehe App.tsx). Ziele bleiben (sie sind nie „erledigt“).
 */
export function finishRef(d: Data, r: FocusRef): Data {
  if (r.type === 'task') return { ...d, tasks: d.tasks.map(t => (t.id === r.id ? { ...t, done: true } : t)) };
  if (r.type === 'project') return { ...d, projectTasks: (d.projectTasks ?? []).map(t => (t.id === r.id ? { ...t, done: true } : t)) };
  return d;
}

/**
 * Schon geleistete Minuten an einem Punkt: Fokus-Einheiten (laufende bis jetzt), dazu erledigte Blöcke von früher
 * (bis v3 fest eingeplant, auch „Block im Block“) und archivierte Wochen.
 */
export function spentOn(d: Data, r: FocusRef, now?: Now): number {
  let n = 0;
  for (const s of d.focusSessions ?? []) if (s.ref.type === r.type && s.ref.id === r.id) n += sessionMinutes(s, now);
  if (r.type === 'goal') return n;
  for (const b of d.blocks)
    if (b.status === 'done' && ((b.source.type === r.type && b.source.id === r.id) || (r.type === 'project' && b.projectTask === r.id))) n += b.end - b.start;
  for (const w of d.history ?? []) n += w.tasks?.[r.id] ?? 0;
  return n;
}

/** Minuten in Woche ws, die für ein Ziel zählen (Fokus-Einheiten am Ziel bzw. an seinen Aufgaben). */
export function goalFocusMinutes(d: Data, goalId: ID, ws: string, now?: Now): number {
  const end = addDays(ws, 6);
  let n = 0;
  for (const s of d.focusSessions ?? []) if (s.date >= ws && s.date <= end && s.goalId === goalId) n += sessionMinutes(s, now);
  return n;
}

/** Minuten in Woche ws je Projekt (Fokus-Einheiten an seinen Aufgaben). */
export function projectFocusMinutes(d: Pick<Data, 'focusSessions'>, projectId: ID, ws: string, now?: Now): number {
  const end = addDays(ws, 6);
  let n = 0;
  for (const s of d.focusSessions ?? []) if (s.date >= ws && s.date <= end && s.projectId === projectId) n += sessionMinutes(s, now);
  return n;
}

/** Einheiten in einer Fokuszeit (gleicher Tag, überlappend), nach Beginn. */
export const sessionsIn = (d: Pick<Data, 'focusSessions'>, date: string, start: number, end: number) =>
  (d.focusSessions ?? []).filter(s => s.date === date && s.start < end && (s.end ?? 1440) > start).sort((a, b) => a.start - b.start);

// ------------------------------------------------------------------------------------------ Fokus-Liste

export interface QueueItem {
  key: string;
  ref: FocusRef;
  title: string;
  /** Wofür die Zeit zählt (Ausgewogenheit): 'project:<id>', 'goal:<id>' oder 'tasks' */
  owner: string;
  ownerName: string;
  color?: string;
  projectId?: ID;
  goalId?: ID;
  /** Schätzung (min, 0 = ohne); bei Zielen der Wochenanteil */
  estimate: number;
  spent: number;
  /** noch offen (min): Schätzung − geleistet (Ziele: Rest der Woche) */
  remaining: number;
  deadline?: string;
  priority: 1 | 2 | 3;
  order: number;
  preferredPlaces: ID[];
  excludedPlaces: ID[];
  /** Frist in Gefahr: bis zur Frist fehlen `missing` Minuten Fokuszeit (bzw. überfällig) */
  risk?: { deadline: string; missing: number; overdue: boolean };
}

/** Wochenanteil eines Ziels in Minuten. */
function goalShare(d: Data, g: Goal, ws: string): number {
  const t = effectiveTarget(d, g, ws);
  return g.kind === 'hours' ? t * 60 : t * g.sessionMinutes;
}

/**
 * Alle Punkte der Fokus-Liste (ohne Reihenfolge). `all`: auch Ziele, die diese Woche schon genug Zeit hatten (für
 * „Andere wählen“).
 */
export function queueCandidates(d: Data, now: Now, opts: { all?: boolean } = {}): QueueItem[] {
  const ws = weekStartOf(now.date);
  const excluded = new Set(d.focus?.excludedProjects ?? []);
  const focusGoals = new Map(d.goals.filter(g => g.inFocus && !g.focusTime).map(g => [g.id, g]));
  const out: QueueItem[] = [];
  const base = (x: Task) => ({ priority: x.priority, preferredPlaces: prefsOf(d, x).preferred, excludedPlaces: prefsOf(d, x).excluded, ...(x.deadline ? { deadline: x.deadline } : {}) });
  for (const t of (d.projectTasks ?? []) as ProjectTask[]) {
    if (t.done || excluded.has(t.projectId)) continue;
    const ref: FocusRef = { type: 'project', id: t.id };
    const spent = spentOn(d, ref, now);
    const g = t.goalId ? focusGoals.get(t.goalId) : undefined;
    out.push({
      key: refKey(ref), ref, title: t.title, owner: g ? `goal:${g.id}` : `project:${t.projectId}`, ownerName: g ? `${g.title} · ${t.project}` : t.project,
      color: t.color ?? g?.color, projectId: t.projectId, ...(t.goalId ? { goalId: t.goalId } : {}),
      estimate: t.minutes, spent, remaining: Math.max(0, t.minutes - spent), order: t.order ?? 0, ...base(t),
    });
  }
  for (const t of d.tasks) {
    if (t.done) continue;
    const ref: FocusRef = { type: 'task', id: t.id };
    const spent = spentOn(d, ref, now);
    out.push({ key: refKey(ref), ref, title: t.title, owner: 'tasks', ownerName: 'Aufgaben', estimate: t.minutes, spent, remaining: Math.max(0, t.minutes - spent), order: 0, ...base(t) });
  }
  for (const g of focusGoals.values()) {
    if (!opts.all && out.some(x => x.owner === `goal:${g.id}`)) continue;
    const ref: FocusRef = { type: 'goal', id: g.id };
    const share = goalShare(d, g, ws);
    const spent = goalFocusMinutes(d, g.id, ws, now);
    if (!opts.all && share - spent <= 0) continue;
    out.push({
      key: refKey(ref), ref, title: g.title, owner: `goal:${g.id}`, ownerName: 'Ziel', color: g.color, goalId: g.id,
      estimate: share, spent, remaining: Math.max(0, share - spent), priority: 2, order: 0,
      preferredPlaces: prefsOf(d, g).preferred, excludedPlaces: prefsOf(d, g).excluded,
    });
  }
  return out;
}

/**
 * Fristen in Gefahr (früheste Frist zuerst, EDF): Restzeit aller Punkte mit Frist bis D gegen die Fokuszeit bis D.
 * Überfällige Punkte sind immer in Gefahr.
 */
export function markRisks(d: Data, now: Now, items: QueueItem[]): QueueItem[] {
  const dl = items.filter(i => i.deadline && i.remaining > 0)
    .sort((a, b) => a.deadline!.localeCompare(b.deadline!) || a.priority - b.priority || a.order - b.order || a.key.localeCompare(b.key));
  const avail = new Map<string, number>();
  const risk = new Map<string, QueueItem['risk']>();
  let cum = 0;
  for (const it of dl) {
    cum += it.remaining;
    if (it.deadline! < now.date) { risk.set(it.key, { deadline: it.deadline!, missing: it.remaining, overdue: true }); continue; }
    if (!avail.has(it.deadline!)) avail.set(it.deadline!, focusAvailable(d, now, it.deadline!));
    const missing = cum - avail.get(it.deadline!)!;
    if (missing > 0) risk.set(it.key, { deadline: it.deadline!, missing, overdue: false });
  }
  return items.map(i => (risk.has(i.key) ? { ...i, risk: risk.get(i.key) } : i));
}

/** Bald fällig (heute oder morgen) bzw. in Gefahr: kommt im Vorschlag nach oben. */
const urgent = (i: QueueItem, now: Now) => !!i.risk || (!!i.deadline && i.deadline <= addDays(now.date, 1));

/**
 * Vorschlag für die Reihenfolge (siehe oben). Ausgewogenheit je Projekt/Ziel: Anteil = Wochenziel bzw. Wochenzeit des
 * Projekts; zuerst wer seinen Anteil noch nicht hat (geringster Anteil erreicht zuerst), dann ohne Anteil (wenigste
 * Minuten diese Woche zuerst), dann wer seinen Anteil schon hat.
 */
export function suggestedQueue(d: Data, now: Now): QueueItem[] {
  const ws = weekStartOf(now.date);
  const items = markRisks(d, now, queueCandidates(d, now));
  const week = new Map<string, number>();
  const end = addDays(ws, 6);
  for (const s of d.focusSessions ?? []) {
    if (s.date < ws || s.date > end) continue;
    const m = sessionMinutes(s, now);
    const own = s.goalId && d.goals.find(g => g.id === s.goalId)?.inFocus ? `goal:${s.goalId}` : s.projectId ? `project:${s.projectId}` : s.ref.type === 'task' ? 'tasks' : `goal:${s.ref.id}`;
    week.set(own, (week.get(own) ?? 0) + m);
  }
  const share = (owner: string): number | undefined => {
    if (owner.startsWith('goal:')) { const g = d.goals.find(x => x.id === owner.slice(5)); return g ? goalShare(d, g, ws) : undefined; }
    if (owner.startsWith('project:')) { const w = d.projectTasks?.find(t => t.projectId === owner.slice(8) && t.weekly)?.weekly; return w || undefined; }
    return undefined;
  };
  const rank = new Map<string, [number, number]>();
  for (const o of new Set(items.map(i => i.owner))) {
    const s = share(o), done = week.get(o) ?? 0;
    rank.set(o, s ? (done < s ? [0, done / s] : [2, done / s]) : [1, done]);
  }
  const cmpOwner = (a: QueueItem, b: QueueItem) => {
    const x = rank.get(a.owner)!, y = rank.get(b.owner)!;
    return x[0] - y[0] || x[1] - y[1];
  };
  return [...items].sort((a, b) => {
    const ua = urgent(a, now), ub = urgent(b, now);
    if (ua !== ub) return ua ? -1 : 1;
    if (ua) return a.deadline!.localeCompare(b.deadline!) || a.priority - b.priority || a.order - b.order || a.key.localeCompare(b.key);
    return cmpOwner(a, b) || a.priority - b.priority || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999')
      || a.owner.localeCompare(b.owner) || a.order - b.order || a.title.localeCompare(b.title, 'de') || a.key.localeCompare(b.key);
  });
}

/** Fokus-Liste in der gültigen Reihenfolge: eigene Reihenfolge (soweit vorhanden), neue Punkte im Vorschlag dahinter. */
export function focusQueue(d: Data, now: Now): { items: QueueItem[]; manual: boolean } {
  const sug = suggestedQueue(d, now);
  const order = d.focus?.order ?? [];
  if (!order.length) return { items: sug, manual: false };
  const pos = new Map(order.map((k, i) => [k, i]));
  const known = sug.filter(i => pos.has(i.key)).sort((a, b) => pos.get(a.key)! - pos.get(b.key)!);
  return { items: [...known, ...sug.filter(i => !pos.has(i.key))], manual: true };
}

/** Eigene Reihenfolge setzen (Schlüssel in der neuen Reihenfolge); [] = zurück zum Vorschlag. */
export const setOrder = (d: Data, keys: string[]): Data => ({ ...d, focus: { ...d.focus, order: [...new Set(keys)] } });

/** Punkt in der aktuellen Liste an Position `to` verschieben (Ziehen bzw. „nach oben“ mit to = 0). */
export function moveInQueue(d: Data, now: Now, key: string, to: number): Data {
  const keys = focusQueue(d, now).items.map(i => i.key);
  const from = keys.indexOf(key);
  if (from < 0) return d;
  keys.splice(from, 1);
  keys.splice(Math.max(0, Math.min(to, keys.length)), 0, key);
  return setOrder(d, keys);
}

/**
 * Nächster Punkt für eine Fokuszeit (bzw. jetzt): erster der Fokus-Liste, der dort sein darf. Liegt die Fokuszeit an
 * einem Ort, kommen Punkte, die diesen Ort bevorzugen, zuerst; Punkte, die ihn ausschließen bzw. einen anderen Ort
 * bevorzugen, zuletzt bzw. gar nicht. `skip`: Schlüssel, die nicht vorgeschlagen werden sollen.
 */
export function nextItem(d: Data, now: Now, slot?: Pick<FocusSlot, 'placeId'>, skip: string[] = []): QueueItem | undefined {
  return placeOrder(focusQueue(d, now).items.filter(i => !skip.includes(i.key)), slot?.placeId)[0];
}

/** Liste für einen Ort ordnen (siehe nextItem). */
export function placeOrder(items: QueueItem[], placeId?: ID): QueueItem[] {
  if (!placeId) return items;
  const ok = items.filter(i => !i.excludedPlaces.includes(placeId));
  const g = (i: QueueItem) => (i.preferredPlaces.includes(placeId) ? 0 : i.preferredPlaces.length ? 2 : 1);
  return ok.map((i, k) => ({ i, k })).sort((a, b) => g(a.i) - g(b.i) || a.k - b.k).map(x => x.i);
}

/**
 * Vorschlag für „Wie lange?“: Restschätzung (auf 15 min) bzw. 60 min, höchstens bis zum Ende der Fokuszeit
 * (`rest` = verbleibende Minuten der Fokuszeit, falls in einer).
 */
export function defaultDuration(item: Pick<QueueItem, 'remaining'> | undefined, rest?: number): number {
  const want = item && item.remaining > 0 ? ceil15(item.remaining) : 60;
  return Math.max(15, rest !== undefined && rest > 0 ? Math.min(want, rest) : want);
}

// ------------------------------------------------------------------------------------------ Assistent

/** Freie Zeit an einem Tag ab `from` (ohne Termine, Blöcke, Puffer), für zusätzliche Fokuszeit. */
function freeOn(d: Data, date: string, from: number): [number, number][] {
  const st = d.settings;
  if ((st.freeDays ?? []).includes(weekdayOf(date)) || absenceOn(d, date) || pauseOn(d, date)) return [];
  let iv: [number, number][] = [[Math.max(st.dayStart, ceil15(from)), st.dayEnd]];
  if (iv[0][1] <= iv[0][0]) return [];
  for (const e of activeEvents(d, date)) { const sp = eventSpan(e); iv = subtract(iv, sp.start - st.buffer, sp.end + st.buffer); }
  for (const b of d.blocks) if (b.date === date && (b.status === 'planned' || b.status === 'done')) iv = subtract(iv, b.start - st.buffer, b.end + st.buffer);
  return iv;
}

/**
 * Zusätzliche Fokuszeit (min) bis einschließlich `until` (bzw. 14 Tage) in die erste freie Zeit legen: fixierte
 * Fokusblöcke (je höchstens 3 h, mindestens 30 min), die zusätzlich zum Wochenziel zählen (`extra`). Legt die
 * Fokuszeit an, falls es sie noch nicht gibt (0 h pro Woche).
 */
export function addFocusTime(d0: Data, now: Now, minutes: number, until?: string): Data {
  let d = focusGoal(d0) ? d0 : setFocusHours(d0, 0);
  const g = focusGoal(d)!;
  let rest = ceil15(minutes);
  const last = until && until >= now.date ? until : addDays(now.date, 13);
  for (let date = now.date; date <= last && rest > 0; date = addDays(date, 1)) {
    for (const [a0, z] of freeOn(d, date, date === now.date ? now.min : 0)) {
      // mehrere Blöcke in einer Lücke: mit Puffer dazwischen
      for (let a = ceil15(a0); rest > 0; a = ceil15(a + d.settings.buffer)) {
        const len = Math.min(rest, 180, Math.floor((z - a) / 15) * 15);
        if (len < Math.min(30, rest)) break;
        const b: Block = { id: uid(), weekStart: weekStartOf(date), date, start: a, end: a + len, source: { type: 'goal', id: g.id }, status: 'planned', locked: true, extra: len };
        d = { ...d, blocks: [...d.blocks, b] };
        rest -= len;
        a += len;
      }
    }
  }
  return d;
}

/**
 * Hinweise zur Fokuszeit (Woche ws, ab jetzt): Fristen, die die Fokuszeit nicht mehr schafft (mit „Fokuszeit
 * hinzufügen“), keine Fokuszeit trotz offener Punkte, Ziele in der Fokuszeit brauchen mehr als die Fokuszeit hat.
 */
export function focusIssues(d: Data, ws: string, now: Now): Issue[] {
  if (ws < weekStartOf(now.date)) return [];
  const out: Issue[] = [];
  const g = focusGoal(d);
  const items = markRisks(d, now, queueCandidates(d, now));
  const fixed = focusEvents(d).length > 0;
  if (!g && !fixed) {
    const open = items.filter(i => i.ref.type !== 'goal' && (i.remaining > 0 || i.estimate === 0));
    if (open.length)
      out.push({
        level: 'warn',
        text: `Keine Fokuszeit eingerichtet: ${open.length === 1 ? '1 Punkt wartet' : `${open.length} Punkte warten`} in der Fokus-Liste.`,
        actions: [{ label: 'Fokuszeit einrichten (5 h pro Woche)', apply: x => setFocusHours(x, 5) }],
      });
  }
  // Fristen: je Frist einmal (die erste gefährdete Aufgabe nennt die Lücke bis dahin)
  const seen = new Set<string>();
  for (const it of [...items].filter(i => i.risk).sort((a, b) => a.risk!.deadline.localeCompare(b.risk!.deadline) || b.risk!.missing - a.risk!.missing)) {
    const r = it.risk!;
    const name = it.ref.type === 'project' ? `${it.ownerName.split(' · ').pop()}: ${it.title}` : it.title;
    if (r.overdue) {
      out.push({ level: 'error', text: `„${name}“ ist überfällig (fällig ${fmtDay(r.deadline)}) – steht oben in der Fokus-Liste.` });
      continue;
    }
    if (seen.has(r.deadline)) continue;
    seen.add(r.deadline);
    const others = items.filter(i => i.risk && !i.risk.overdue && i.risk.deadline === r.deadline && i.key !== it.key).length;
    const add = ceil15(r.missing);
    const actions: IssueAction[] = [{ label: `+${fmtDuration(add)} Fokuszeit bis ${fmtDay(r.deadline)}`, apply: (x, n) => addFocusTime(x, n, add, r.deadline) }];
    if (g) {
      const more = Math.ceil(r.missing / 60);
      actions.push({ label: `Fokuszeit auf ${fmtDuration((g.target + more) * 60)} pro Woche`, apply: x => setFocusHours(x, (focusGoal(x)?.target ?? 0) + more) });
    }
    out.push({
      level: 'warn',
      text: `Bis ${fmtDay(r.deadline)} fehlen ${fmtDuration(r.missing)} Fokuszeit für „${name}“${others ? ` (und ${others} weitere)` : ''}.`,
      actions,
    });
  }
  // Ziele in der Fokuszeit brauchen mehr, als die Fokuszeit pro Woche hat
  const need = d.goals.filter(x => x.inFocus && !x.focusTime).reduce((s, x) => s + goalShare(d, x, ws), 0);
  const have = (g ? effectiveTarget(d, g, ws) * 60 : 0) + fixedFocusMinutes(d, ws);
  if (need > have + 0.5) {
    // Wochenstunden der Fokuszeit zählen die festen Fokuszeiten mit
    const hours = Math.ceil((need / 60) * 2) / 2;
    out.push({
      level: 'warn',
      text: `Ziele in der Fokuszeit brauchen ${fmtDuration(need)} pro Woche, die Fokuszeit hat ${fmtDuration(have)}.`,
      actions: [{ label: `Fokuszeit auf ${fmtDuration(hours * 60)} pro Woche`, apply: x => setFocusHours(x, hours) }],
    });
  }
  return out;
}
