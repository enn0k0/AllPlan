/**
 * MCP-Werkzeuge für Claude: nur Projektdaten (Projekte, Aufgaben, Unteraufgaben). Jede Änderung läuft über
 * dieselbe Zusammenführung wie die App (applyOps) und wird mit source = 'claude' protokolliert.
 */
import type { Db } from '../db';
import { applyOps, getItem, listItems, listProjects, Op } from '../projects/store';
import { Column, defaultColumn, doneColumn, ITEM_FIELDS, LIMITS, newId, Rec, ValidationError } from '../projects/model';
import { todayIn, addDays, weekdayOf } from '../time';
import { loadDoc } from '../doc';
import type { Data } from '../types';
import type { Scope } from '../tokens';

export class ToolError extends Error {}

export interface ToolCtx {
  db: Db;
  now: number;
  tz: string;
  tokenId: string;
  scopes: Scope[];
}

type Args = Record<string, unknown>;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write: boolean;
  run: (a: Args, c: ToolCtx) => Promise<unknown>;
}

const PRIORITIES = ['none', 'low', 'medium', 'high'] as const;

// ------------------------------------------------------------------------------------------ Eingaben

const fail = (m: string): never => { throw new ToolError(m); };

function only(a: Args, keys: string[]) {
  const extra = Object.keys(a).filter(k => !keys.includes(k));
  if (extra.length) fail(`Unknown argument(s): ${extra.map(k => k.slice(0, 40)).join(', ')}. Allowed: ${keys.join(', ')}`);
}

function str(a: Args, k: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = a[k];
  if (v === undefined || v === null) return opts.required ? fail(`${k} is required.`) : undefined;
  if (typeof v !== 'string') return fail(`${k} must be a string.`);
  const s = v.trim();
  if (opts.required && !s) fail(`${k} must not be empty.`);
  if (opts.max && s.length > opts.max) fail(`${k} is too long (max ${opts.max} characters).`);
  return s;
}

function num(a: Args, k: string, min: number, max: number): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return fail(`${k} must be an integer between ${min} and ${max}.`);
  return v;
}

function priority(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3) return v;
  const i = typeof v === 'string' ? PRIORITIES.indexOf(v.toLowerCase() as (typeof PRIORITIES)[number]) : -1;
  return i >= 0 ? i : fail('priority must be one of none, low, medium, high (or 0–3).');
}

function dueTime(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(v.trim()) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return fail('dueTime must be "HH:MM" (24h) or null.');
  return Number(m[1]) * 60 + Number(m[2]);
}

const hhmm = (m: number | null | undefined) => (m == null ? null : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

/** Prüft ein Feld mit dem Prüfer des Datenmodells (gleiche Regeln wie die REST-API). */
function modelCheck(key: string, v: unknown): unknown {
  const fd = ITEM_FIELDS.find(x => x.key === key)!;
  try { return fd.check(v, key); } catch (e) { if (e instanceof ValidationError) fail(e.message); throw e; }
}

function checklistArg(v: unknown, prev: { id: string; text: string; done: boolean }[] = []) {
  if (!Array.isArray(v)) return fail('checklist must be an array of strings or {text, done} objects.');
  const used = new Set<string>();
  const out = v.map((x, i) => {
    const o = typeof x === 'string' ? { text: x, done: false } : x && typeof x === 'object' ? (x as Record<string, unknown>) : fail(`checklist[${i}] is invalid.`);
    const text = typeof o.text === 'string' ? o.text.trim() : fail(`checklist[${i}].text must be a string.`);
    const done = o.done === undefined ? false : typeof o.done === 'boolean' ? o.done : fail(`checklist[${i}].done must be boolean.`);
    // vorhandene IDs bei gleichem Text behalten (für die Synchronisation der App)
    const keep = prev.find(p => p.text === text && !used.has(p.id));
    const id = keep?.id ?? newId();
    used.add(id);
    return { id, text, done };
  });
  return modelCheck('checklist', out);
}

// ------------------------------------------------------------------------------------------ Daten

interface View { projects: Rec[]; items: Rec[] }

async function load(c: ToolCtx, projectId?: string): Promise<View> {
  const [projects, items] = await Promise.all([listProjects(c.db), listItems(c.db, projectId ? { projectId } : {})]);
  return { projects, items };
}

/** Projekt per ID oder Name (exakt, dann eindeutiger Teil). */
function findProject(projects: Rec[], ref: string): Rec {
  const byId = projects.find(p => p.id === ref);
  if (byId) return byId;
  const l = ref.toLowerCase();
  const exact = projects.filter(p => String(p.name).toLowerCase() === l);
  if (exact.length === 1) return exact[0];
  const part = projects.filter(p => String(p.name).toLowerCase().includes(l));
  if (part.length === 1) return part[0];
  if (exact.length > 1 || part.length > 1) fail(`Project "${ref}" is ambiguous: ${(exact.length > 1 ? exact : part).map(p => `${p.name} (${p.id})`).join(', ')}`);
  return fail(`Project "${ref}" not found. Use list_projects.`);
}

function findColumn(cols: Column[], ref: string): Column {
  const l = ref.toLowerCase();
  return cols.find(c => c.id === ref) ?? cols.find(c => c.name.toLowerCase() === l) ?? cols.find(c => c.id.toLowerCase() === l)
    ?? fail(`Unknown status "${ref}". Columns: ${cols.map(c => `${c.id} (${c.name}${c.done ? ', done' : ''})`).join(', ')}`);
}

const isDone = (it: Rec, p: Rec | undefined) => !!p && (p.columns as Column[]).some(c => c.done && c.id === it.status);

function taskSummary(it: Rec, p: Rec | undefined, items: Rec[]) {
  const cols = (p?.columns as Column[] | undefined) ?? [];
  const col = cols.find(c => c.id === it.status);
  const subs = items.filter(s => s.parentId === it.id);
  const cl = it.checklist as { done: boolean }[];
  return {
    id: it.id,
    title: it.title,
    project: p?.name ?? null,
    projectId: it.projectId,
    status: it.status,
    statusName: col?.name ?? null,
    done: isDone(it, p),
    priority: PRIORITIES[Number(it.priority)] ?? 'none',
    due: it.due ?? null,
    dueTime: hhmm(it.dueTime as number | null),
    estimateMinutes: it.estimate ?? null,
    tags: it.tags,
    ...(it.parentId ? { parentId: it.parentId } : {}),
    ...(subs.length ? { subtasks: subs.length, subtasksDone: subs.filter(s => isDone(s, p)).length } : {}),
    ...(cl.length ? { checklist: `${cl.filter(x => x.done).length}/${cl.length}` } : {}),
    ...(it.noSchedule ? { noSchedule: true } : {}),
    // eigenes Ziel der Aufgabe: null = wie Hauptaufgabe/Projekt, '' = ausdrücklich keins
    goalId: it.goalId ?? null,
  };
}

function taskDetail(it: Rec, p: Rec | undefined, items: Rec[]) {
  return {
    ...taskSummary(it, p, items),
    notes: it.notes,
    checklist: it.checklist,
    places: it.places,
    subtasks: items.filter(s => s.parentId === it.id).sort((a, b) => Number(a.sort) - Number(b.sort)).map(s => taskSummary(s, p, items)),
    reminder: it.reminderId ? { list: it.reminderList } : null,
    version: it.version,
    createdAt: new Date(it.createdAt).toISOString(),
    updatedAt: new Date(it.updatedAt).toISOString(),
  };
}

/** sort-Wert für eine Position unter Geschwistern (gleiches Projekt, gleiche Ebene, gleiche Spalte). */
function sortFor(siblings: Rec[], position: unknown, selfId?: string): number {
  const s = siblings.filter(x => x.id !== selfId).map(x => Number(x.sort)).sort((a, b) => a - b);
  if (!s.length) return 0;
  if (position === undefined || position === 'bottom') return s[s.length - 1] + 1;
  if (position === 'top') return s[0] - 1;
  if (typeof position === 'number' && Number.isInteger(position) && position >= 0) {
    if (position === 0) return s[0] - 1;
    if (position >= s.length) return s[s.length - 1] + 1;
    return (s[position - 1] + s[position]) / 2;
  }
  return fail('position must be "top", "bottom" or a 0-based index.');
}

async function write(c: ToolCtx, ops: Op[]) {
  const r = await applyOps(c.db, ops, { source: 'claude', actor: c.tokenId, now: c.now });
  const bad = r.results.find(x => !x.ok);
  if (bad && !bad.ok) fail(bad.error);
  return r;
}

async function reload(c: ToolCtx, id: string) {
  const it = await getItem(c.db, id);
  const v = await load(c, it?.projectId as string);
  return taskDetail(it!, v.projects.find(p => p.id === it!.projectId), v.items);
}

/** Gemeinsame optionale Felder für create_task / update_task / add_subtask. */
function fieldArgs(a: Args, prev?: Rec): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  const title = str(a, 'title', { max: LIMITS.title });
  if (title !== undefined) set.title = modelCheck('title', title);
  const p = priority(a.priority);
  if (p !== undefined) set.priority = p;
  if (a.due !== undefined) set.due = a.due === null || a.due === '' ? null : modelCheck('due', a.due);
  const t = dueTime(a.dueTime);
  if (t !== undefined) set.dueTime = t;
  const est = a.estimateMinutes === null ? null : num(a, 'estimateMinutes', 0, 100_000);
  if (est !== undefined) set.estimate = est;
  if (a.tags !== undefined) set.tags = modelCheck('tags', a.tags);
  if (a.notes !== undefined) set.notes = modelCheck('notes', a.notes);
  if (a.appendNotes !== undefined) {
    const add = str(a, 'appendNotes', { max: LIMITS.notesBytes }) ?? '';
    const base = String(set.notes ?? prev?.notes ?? '');
    set.notes = modelCheck('notes', base ? `${base}\n\n${add}` : add);
  }
  if (a.checklist !== undefined) set.checklist = checklistArg(a.checklist, (prev?.checklist as { id: string; text: string; done: boolean }[]) ?? []);
  if (a.noSchedule !== undefined) {
    if (typeof a.noSchedule !== 'boolean') fail('noSchedule must be boolean.');
    set.noSchedule = a.noSchedule;
  }
  if (a.goalId !== undefined) {
    if (a.goalId !== null && typeof a.goalId !== 'string') fail('goalId must be a string or null.');
    set.goalId = modelCheck('goalId', a.goalId);
  }
  if (set.dueTime != null && set.due === undefined && !prev?.due) fail('dueTime needs a due date.');
  return set;
}

// ------------------------------------------------------------------------------------------ Schemas

const S = {
  str: (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra }),
  int: (description: string, minimum: number, maximum: number) => ({ type: 'integer', description, minimum, maximum }),
};

const TASK_FIELDS_SCHEMA = {
  title: S.str('Task title', { maxLength: LIMITS.title }),
  priority: { type: 'string', enum: [...PRIORITIES], description: 'Priority' },
  due: { type: ['string', 'null'], description: 'Due date YYYY-MM-DD, null to clear' },
  dueTime: { type: ['string', 'null'], description: 'Due time HH:MM (24h, server time zone), null to clear' },
  estimateMinutes: { type: ['integer', 'null'], minimum: 0, maximum: 100000, description: 'Estimated duration in minutes' },
  tags: { type: 'array', items: { type: 'string', maxLength: LIMITS.tag }, maxItems: LIMITS.tags, description: 'Tags (replaces the list)' },
  notes: S.str('Notes in Markdown (replaces existing notes)', { maxLength: LIMITS.notesBytes }),
  checklist: {
    type: 'array', maxItems: LIMITS.checklist, description: 'Checklist (replaces the list); strings or {text, done}',
    items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' }, done: { type: 'boolean' } }, required: ['text'], additionalProperties: false }] },
  },
  noSchedule: { type: 'boolean', description: 'true = "not in focus time": the task does not appear in the planner\'s focus queue (open tasks are worked on in the shared focus time by default)' },
  goalId: {
    type: ['string', 'null'], maxLength: 64,
    description: 'Weekly goal of the AllPlan planner that time spent on this task counts for (goal id from the app; not validated by the server, unknown ids are ignored by the app). null = inherit from the parent task or the project\'s default goal, "" = explicitly no goal. Tasks never get own calendar blocks: all open tasks are worked on in the shared focus time; the goal only receives the time.',
  },
};

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

// ------------------------------------------------------------------------------------------ Fokuszeit

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Montag der Woche (Wochentag 0 = Montag). */
const weekStart = (d: string) => addDays(d, -weekdayOf(d));

/**
 * Fokuszeit aus dem Planer-Dokument (nur lesen): Wochenstunden, feste Fokuszeiten, geplante Fokuszeit der nächsten
 * 7 Tage, diese Woche gearbeitete Minuten und der Anfang der Fokus-Liste (Projektaufgaben). `projects`: nur diese.
 */
export function focusInfo(data: Data | null, today: string, projects?: Set<string>) {
  if (!data || typeof data !== 'object') return null;
  const goals = Array.isArray(data.goals) ? data.goals : [];
  const goal = goals.filter(g => g && g.focusTime === true).sort((a, b) => String(a.id).localeCompare(String(b.id)))[0];
  const events = (Array.isArray(data.events) ? data.events : []).filter(e => e && e.kind === 'focus' && isNum(e.start) && isNum(e.end));
  const fixed = events.map(e => ({
    ...(typeof e.date === 'string' ? { date: e.date } : { weekdays: Array.isArray(e.weekdays) ? e.weekdays : [] }),
    start: e.start, end: e.end, ...(typeof e.placeId === 'string' ? { placeId: e.placeId } : {}),
  }));
  const until = addDays(today, 6);
  let planned = 0;
  for (const b of Array.isArray(data.blocks) ? data.blocks : [])
    if (goal && b && b.source?.type === 'goal' && b.source.id === goal.id && b.status === 'planned' && b.date >= today && b.date <= until) planned += b.end - b.start;
  for (let d = today; d <= until; d = addDays(d, 1))
    for (const e of events) {
      const skip = Array.isArray(e.skipDates) && (e.skipDates as unknown[]).includes(d);
      if (!skip && (e.date === d || (typeof e.date !== 'string' && Array.isArray(e.weekdays) && (e.weekdays as unknown[]).includes(weekdayOf(d))))) planned += (e.end as number) - (e.start as number);
    }
  const ws = weekStart(today);
  const sessions = (Array.isArray(data.focusSessions) ? data.focusSessions : []).filter(s => s && typeof s.date === 'string' && isNum(s.start));
  const worked = sessions.filter(s => s.date >= ws && s.date <= addDays(ws, 6) && isNum(s.end)).reduce((n, s) => n + Math.max(0, (s.end as number) - s.start), 0);
  const running = sessions.find(s => s.end === undefined);
  const excluded = new Set(Array.isArray((data.focus as { excludedProjects?: unknown })?.excludedProjects) ? (data.focus as { excludedProjects: unknown[] }).excludedProjects : []);
  const order = Array.isArray((data.focus as { order?: unknown })?.order) ? ((data.focus as { order: unknown[] }).order) : [];
  const pos = new Map(order.map((k, i) => [k, i]));
  const spent = new Map<string, number>();
  for (const s of sessions) if (s.ref?.type === 'project' && isNum(s.end)) spent.set(s.ref.id, (spent.get(s.ref.id) ?? 0) + Math.max(0, s.end - s.start));
  const open = (Array.isArray(data.projectTasks) ? data.projectTasks : [])
    .filter(t => t && t.done !== true && !excluded.has(t.projectId) && (!projects || projects.has(String(t.projectId))));
  const key = (t: { id: string }) => `project:${t.id}`;
  open.sort((a, b) => {
    const pa = pos.get(key(a)), pb = pos.get(key(b));
    if (pa !== undefined || pb !== undefined) return (pa ?? Infinity) - (pb ?? Infinity);
    return String(a.deadline ?? '9999').localeCompare(String(b.deadline ?? '9999')) || Number(a.priority ?? 3) - Number(b.priority ?? 3) || String(a.title).localeCompare(String(b.title));
  });
  return {
    weeklyHours: goal && isNum(goal.target) ? goal.target : 0,
    fixedFocusTimes: fixed,
    plannedNext7DaysMinutes: planned,
    workedThisWeekMinutes: worked,
    ...(running ? { running: { title: running.title, since: running.start, date: running.date } } : {}),
    manualOrder: order.length > 0,
    queue: open.slice(0, 20).map(t => ({
      id: t.id, title: t.title, project: t.project ?? null, due: t.deadline ?? null,
      remainingMinutes: isNum(t.minutes) && t.minutes > 0 ? Math.max(0, t.minutes - (spent.get(t.id) ?? 0)) : null,
    })),
    queueLength: open.length,
  };
}

// ------------------------------------------------------------------------------------------ Werkzeuge

export const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'Lists all AllPlan projects with their status columns (one column is the "done" column), task counts, weekly time share in the focus time and default goal (goalId: weekly goal of the planner that time on tasks without own goalId counts for).',
    inputSchema: obj({ includeArchived: { type: 'boolean', description: 'Include archived projects (default false)' } }),
    write: false,
    run: async (a, c) => {
      only(a, ['includeArchived']);
      const v = await load(c);
      return {
        projects: v.projects.filter(p => a.includeArchived === true || !p.archived).map(p => {
          const its = v.items.filter(i => i.projectId === p.id);
          const cols = p.columns as Column[];
          return {
            id: p.id, name: p.name, archived: p.archived, color: p.color,
            columns: cols.map(col => ({ id: col.id, name: col.name, done: col.done, tasks: its.filter(i => i.status === col.id && !i.parentId).length })),
            openTasks: its.filter(i => !i.parentId && !isDone(i, p)).length,
            weeklyTargetMinutes: p.weeklyMinutes ?? null,
            goalId: p.goalId ?? null,
            remindersList: p.remindersList ?? null,
          };
        }),
      };
    },
  },
  {
    name: 'list_tasks',
    title: 'List tasks',
    description: 'Lists tasks (and subtasks) with optional filters. By default done tasks are hidden. Dates are YYYY-MM-DD.',
    inputSchema: obj({
      project: S.str('Project id or name'),
      status: S.str('Column id or name (requires project)'),
      dueBefore: S.str('Only tasks due on or before this date (YYYY-MM-DD)'),
      text: S.str('Case-insensitive text filter on title, notes and tags'),
      includeDone: { type: 'boolean', description: 'Include tasks in the done column (default false)' },
      includeSubtasks: { type: 'boolean', description: 'Include subtasks (default true)' },
      limit: S.int('Maximum number of tasks (default 100)', 1, 500),
    }),
    write: false,
    run: async (a, c) => {
      only(a, ['project', 'status', 'dueBefore', 'text', 'includeDone', 'includeSubtasks', 'limit']);
      const projectRef = str(a, 'project', { max: 200 });
      const all = await listProjects(c.db);
      const project = projectRef ? findProject(all, projectRef) : undefined;
      const statusRef = str(a, 'status', { max: 60 });
      if (statusRef && !project) fail('status requires project.');
      const col = statusRef ? findColumn(project!.columns as Column[], statusRef) : undefined;
      const dueBefore = a.dueBefore === undefined ? undefined : (modelCheck('due', a.dueBefore) as string);
      const text = str(a, 'text', { max: 200 })?.toLowerCase();
      const limit = num(a, 'limit', 1, 500) ?? 100;
      const items = await listItems(c.db, project ? { projectId: project.id } : {});
      const byId = new Map(all.map(p => [p.id, p]));
      const hits = items.filter(it => {
        const p = byId.get(it.projectId as string);
        if (!p) return false;
        if (!project && p.archived) return false;
        if (col && it.status !== col.id) return false;
        if (!col && a.includeDone !== true && isDone(it, p)) return false;
        if (a.includeSubtasks === false && it.parentId) return false;
        if (dueBefore && (!it.due || String(it.due) > dueBefore)) return false;
        if (text && ![it.title, it.notes, ...(it.tags as string[])].some(s => String(s).toLowerCase().includes(text))) return false;
        return true;
      });
      return {
        total: hits.length,
        tasks: hits.slice(0, limit).map(it => taskSummary(it, byId.get(it.projectId as string), items)),
        ...(hits.length > limit ? { truncated: true } : {}),
      };
    },
  },
  {
    name: 'get_task',
    title: 'Get task',
    description: 'Returns one task with notes, checklist and subtasks.',
    inputSchema: obj({ id: S.str('Task id') }, ['id']),
    write: false,
    run: async (a, c) => {
      only(a, ['id']);
      const id = str(a, 'id', { required: true, max: 64 })!;
      const it = await getItem(c.db, id);
      if (!it || it.deleted) fail(`Task ${id} not found.`);
      return reload(c, id);
    },
  },
  {
    name: 'create_task',
    title: 'Create task',
    description: 'Creates a task in a project. Without status the task goes to the default column ("todo" or the first open column).',
    inputSchema: obj({
      project: S.str('Project id or name'),
      ...TASK_FIELDS_SCHEMA,
      status: S.str('Column id or name'),
      position: { description: '"top", "bottom" (default) or 0-based index within the column', anyOf: [{ type: 'string', enum: ['top', 'bottom'] }, { type: 'integer', minimum: 0 }] },
    }, ['project', 'title']),
    write: true,
    run: async (a, c) => {
      only(a, ['project', 'title', 'status', 'position', 'priority', 'due', 'dueTime', 'estimateMinutes', 'tags', 'notes', 'checklist', 'noSchedule', 'goalId']);
      const projects = await listProjects(c.db);
      const p = findProject(projects, str(a, 'project', { required: true, max: 200 })!);
      if (a.title === undefined) fail('title is required.');
      const set = fieldArgs(a);
      const cols = p.columns as Column[];
      const status = a.status !== undefined ? findColumn(cols, str(a, 'status', { required: true, max: 60 })!).id : defaultColumn(cols);
      const items = await listItems(c.db, { projectId: p.id });
      const id = newId();
      set.projectId = p.id;
      set.status = status;
      set.sort = sortFor(items.filter(i => !i.parentId && i.status === status), a.position);
      await write(c, [{ type: 'item', id, base: 0, set }]);
      return { created: await reload(c, id) };
    },
  },
  {
    name: 'add_subtask',
    title: 'Add subtask',
    description: 'Adds a subtask to an existing task (only one level of subtasks).',
    inputSchema: obj({ parentId: S.str('Id of the parent task'), ...TASK_FIELDS_SCHEMA }, ['parentId', 'title']),
    write: true,
    run: async (a, c) => {
      only(a, ['parentId', 'title', 'priority', 'due', 'dueTime', 'estimateMinutes', 'tags', 'notes', 'checklist', 'noSchedule', 'goalId']);
      const parentId = str(a, 'parentId', { required: true, max: 64 })!;
      const parent = await getItem(c.db, parentId);
      if (!parent || parent.deleted) fail(`Task ${parentId} not found.`);
      if (parent!.parentId) fail('Subtasks cannot have subtasks; use the top-level task as parent.');
      if (a.title === undefined) fail('title is required.');
      const set = fieldArgs(a);
      const projects = await listProjects(c.db);
      const p = projects.find(x => x.id === parent!.projectId)!;
      const items = await listItems(c.db, { projectId: p.id });
      const id = newId();
      Object.assign(set, {
        projectId: p.id, parentId, status: defaultColumn(p.columns as Column[]),
        sort: sortFor(items.filter(i => i.parentId === parentId), 'bottom'),
      });
      await write(c, [{ type: 'item', id, base: 0, set }]);
      return { created: await reload(c, id) };
    },
  },
  {
    name: 'update_task',
    title: 'Update task',
    description: 'Changes fields of a task. Only the given fields change. Use appendNotes to add text to the notes without replacing them. To change status, project or order use move_task.',
    inputSchema: obj({
      id: S.str('Task id'),
      ...TASK_FIELDS_SCHEMA,
      appendNotes: S.str('Text appended to the existing notes (separated by a blank line)'),
    }, ['id']),
    write: true,
    run: async (a, c) => {
      only(a, ['id', 'title', 'priority', 'due', 'dueTime', 'estimateMinutes', 'tags', 'notes', 'appendNotes', 'checklist', 'noSchedule', 'goalId']);
      const id = str(a, 'id', { required: true, max: 64 })!;
      const it = await getItem(c.db, id);
      if (!it || it.deleted) fail(`Task ${id} not found.`);
      const set = fieldArgs(a, it!);
      if (!Object.keys(set).length) fail('Nothing to change.');
      await write(c, [{ type: 'item', id, base: it!.version, set }]);
      return { updated: await reload(c, id) };
    },
  },
  {
    name: 'move_task',
    title: 'Move task',
    description: 'Moves a task to another status column, project, parent task or position. Set done=true to move it to the project\'s done column (mark complete). Moving a task with subtasks moves its subtasks along.',
    inputSchema: obj({
      id: S.str('Task id'),
      status: S.str('Target column id or name'),
      done: { type: 'boolean', description: 'true: move to the done column; false: move back to the default open column' },
      project: S.str('Target project id or name'),
      parentId: { type: ['string', 'null'], description: 'New parent task id (makes it a subtask) or null (top-level task)' },
      position: { description: '"top", "bottom" or 0-based index among its new siblings', anyOf: [{ type: 'string', enum: ['top', 'bottom'] }, { type: 'integer', minimum: 0 }] },
    }, ['id']),
    write: true,
    run: async (a, c) => {
      only(a, ['id', 'status', 'done', 'project', 'parentId', 'position']);
      const id = str(a, 'id', { required: true, max: 64 })!;
      const it = await getItem(c.db, id);
      if (!it || it.deleted) fail(`Task ${id} not found.`);
      const projects = await listProjects(c.db);
      const projectRef = str(a, 'project', { max: 200 });
      const target = projectRef ? findProject(projects, projectRef) : projects.find(p => p.id === it!.projectId)!;
      const cols = target.columns as Column[];
      const set: Record<string, unknown> = {};
      if (target.id !== it!.projectId) set.projectId = target.id;
      let parentId = it!.parentId as string | null;
      if (a.parentId !== undefined) {
        if (a.parentId !== null && typeof a.parentId !== 'string') fail('parentId must be a string or null.');
        parentId = (a.parentId as string | null) || null;
      } else if (set.projectId) parentId = null; // beim Projektwechsel wird eine Unteraufgabe zur Aufgabe
      if (parentId !== it!.parentId) set.parentId = parentId;
      if (a.status !== undefined && a.done !== undefined) fail('Use either status or done, not both.');
      let status = it!.status as string;
      if (a.status !== undefined) status = findColumn(cols, str(a, 'status', { required: true, max: 60 })!).id;
      else if (a.done === true) status = doneColumn(cols)!;
      else if (a.done === false) status = cols.some(col => col.id === status && !col.done) ? status : defaultColumn(cols);
      else if (!cols.some(col => col.id === status)) status = defaultColumn(cols);
      if (status !== it!.status || set.projectId) set.status = status;
      if (a.position !== undefined || set.projectId || set.status || 'parentId' in set) {
        const items = await listItems(c.db, { projectId: target.id });
        set.sort = sortFor(items.filter(i => (i.parentId ?? null) === parentId && (parentId ? true : i.status === status)), a.position ?? 'bottom', id);
      }
      if (!Object.keys(set).length) fail('Nothing to change.');
      await write(c, [{ type: 'item', id, base: it!.version, set }]);
      return { moved: await reload(c, id) };
    },
  },
  {
    name: 'search',
    title: 'Search',
    description: 'Full-text search over project names and task titles, notes and tags (including done tasks).',
    inputSchema: obj({ query: S.str('Search text'), limit: S.int('Maximum results (default 30)', 1, 200) }, ['query']),
    write: false,
    run: async (a, c) => {
      only(a, ['query', 'limit']);
      const q = str(a, 'query', { required: true, max: 200 })!.toLowerCase();
      const limit = num(a, 'limit', 1, 200) ?? 30;
      const v = await load(c);
      const byId = new Map(v.projects.map(p => [p.id, p]));
      const projects = v.projects.filter(p => String(p.name).toLowerCase().includes(q)).map(p => ({ id: p.id, name: p.name }));
      const score = (it: Rec) => (String(it.title).toLowerCase().includes(q) ? 2 : 0) + ((it.tags as string[]).some(t => t.toLowerCase().includes(q)) ? 1 : 0) + (String(it.notes).toLowerCase().includes(q) ? 0.5 : 0);
      const tasks = v.items.map(it => ({ it, s: score(it) })).filter(x => x.s > 0 && byId.has(x.it.projectId as string))
        .sort((x, y) => y.s - x.s).slice(0, limit).map(x => taskSummary(x.it, byId.get(x.it.projectId as string), v.items));
      return { projects, tasks };
    },
  },
  {
    name: 'get_schedule_info',
    title: 'Schedule info',
    description: 'Read-only planning overview per project (weekly time share, open tasks, estimated remaining minutes, tasks without estimate, overdue, due within 7 days) plus the shared focus time: weekly focus hours, fixed focus times, focus time planned in the next 7 days, focus minutes worked this week, and the start of the focus queue (open tasks, in the app\'s manual order if set, otherwise by due date and priority – the app\'s own suggestion may differ). Tasks are not scheduled as fixed blocks; they are worked on in the focus time.',
    inputSchema: obj({ project: S.str('Project id or name (default: all active projects)') }),
    write: false,
    run: async (a, c) => {
      only(a, ['project']);
      const v = await load(c);
      const ref = str(a, 'project', { max: 200 });
      const list = ref ? [findProject(v.projects, ref)] : v.projects.filter(p => !p.archived);
      const today = todayIn(c.tz, c.now);
      const week = addDays(today, 7);
      return {
        today,
        focus: focusInfo((await loadDoc(c.db)).data, today, ref ? new Set(list.map(p => p.id)) : undefined),
        projects: list.map(p => {
          const open = v.items.filter(i => i.projectId === p.id && !isDone(i, p));
          const est = open.filter(i => i.estimate != null);
          return {
            id: p.id, name: p.name,
            weeklyTargetMinutes: p.weeklyMinutes ?? null,
            goalId: p.goalId ?? null,
            openTasks: open.length,
            estimatedOpenMinutes: est.reduce((s, i) => s + Number(i.estimate), 0),
            focusQueueMinutes: est.filter(i => !i.noSchedule).reduce((s, i) => s + Number(i.estimate), 0),
            // älterer Name (bis zur Fokuszeit), gleicher Wert
            schedulableMinutes: est.filter(i => !i.noSchedule).reduce((s, i) => s + Number(i.estimate), 0),
            tasksWithoutEstimate: open.filter(i => i.estimate == null).map(i => ({ id: i.id, title: i.title })).slice(0, 50),
            overdue: open.filter(i => i.due && String(i.due) < today).map(i => ({ id: i.id, title: i.title, due: i.due })),
            dueNext7Days: open.filter(i => i.due && String(i.due) >= today && String(i.due) <= week).map(i => ({ id: i.id, title: i.title, due: i.due, estimateMinutes: i.estimate ?? null })),
          };
        }),
      };
    },
  },
];

export function toolList() {
  return TOOLS.map(t => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write || t.name === 'update_task', openWorldHint: false },
  }));
}

export async function callTool(name: string, args: Args, c: ToolCtx): Promise<unknown> {
  const tool = TOOLS.find(t => t.name === name)!;
  if (tool.write && !c.scopes.includes('projects:write')) fail('This token is read-only (missing scope projects:write).');
  return tool.run(args, c);
}

export const hasTool = (name: unknown) => typeof name === 'string' && TOOLS.some(t => t.name === name);
