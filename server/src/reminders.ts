/**
 * Apple Erinnerungen ↔ AllPlan über einen Kurzbefehl (iOS Shortcuts): POST /api/reminders/sync.
 *
 * Grundsätze
 *  - Jede Liste in Erinnerungen gehört zu genau einem Projekt (projects.reminders_list). Unbekannte Liste → neues
 *    Projekt mit dem Namen der Liste (abschaltbar mit config.createProjects = false).
 *  - Zuordnung Erinnerung ↔ Aufgabe über die Erinnerungs-ID (items.reminder_id, eindeutig) – keine Duplikate.
 *  - Drei-Wege-Vergleich je Feld gegen den zuletzt abgeglichenen Stand (items.reminder_sync):
 *      nur eine Seite geändert → diese gewinnt; beide geändert → die jüngere Änderung (Erinnerung: `modified`,
 *      AllPlan: Zeitpunkt der Feldänderung); ohne `modified` gewinnt die Erinnerung.
 *    Erledigt: eine Änderung gewinnt gegen keine Änderung; beim ersten Verknüpfen gewinnt „erledigt“.
 *  - Antwort bewusst flach für Kurzbefehle: `complete`/`reopen` sind Wörterbücher {Erinnerungs-ID: "1"},
 *    `update` ist {Erinnerungs-ID: {title, due, notes, list, priority}}, `create` eine Liste.
 *  - Gelöschte Erinnerungen werden nicht erkannt (der Kurzbefehl schickt evtl. nur eine Auswahl); eine in AllPlan
 *    gelöschte Aufgabe wird in Erinnerungen als erledigt markiert (nie gelöscht).
 */
import type { Db } from './db';
import { applyOps, listProjects, Op } from './projects/store';
import {
  Column, DEFAULT_COLUMNS, defaultColumn, doneColumn, fromRow, isValidDate, LIMITS, newId, PENDING, Rec, ReminderSnapshot, sameValue,
} from './projects/model';
import { toDateMin, utcToWall, wallToUtc, pad } from './time';

export const MAX_REMINDERS = 500;
export const MAX_BODY = 512_000;
export const OFFER_RETRY_MS = 10 * 60_000;
export const MAX_OFFERS = 50;

export class SyncInputError extends Error {}
const bad = (m: string): never => { throw new SyncInputError(m); };

interface InReminder {
  id: string;
  title: string;
  list: string;
  /** undefined: Datum nicht lesbar → Feld wird nicht abgeglichen */
  due: { due: string | null; dueTime: number | null } | undefined;
  notes: string;
  priority: number;
  completed: boolean;
  modified: number | null;
}

// ------------------------------------------------------------------------------------- Umwandlungen

/** Apple-Priorität (0 keine, 1–4 hoch, 5 mittel, 6–9 niedrig) oder Text → 0..3. */
export function priorityFromApple(v: unknown): number {
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim()))) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0 || n > 9) return 0;
    return n <= 4 ? 3 : n === 5 ? 2 : 1;
  }
  if (typeof v !== 'string') return 0;
  const s = v.trim().toLowerCase();
  if (['high', 'hoch', '!!!'].includes(s)) return 3;
  if (['medium', 'mittel', '!!'].includes(s)) return 2;
  if (['low', 'niedrig', '!'].includes(s)) return 1;
  return 0;
}

export const priorityToApple = (p: number) => [0, 9, 5, 1][p] ?? 0;
const PRIORITY_TEXT = ['none', 'low', 'medium', 'high'];

function parseBool(v: unknown, key: string): boolean {
  if (typeof v === 'boolean') return v;
  if (v === undefined || v === null || v === '') return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', 'yes', 'ja', '1', 'wahr'].includes(s)) return true;
    if (['false', 'no', 'nein', '0', 'falsch'].includes(s)) return false;
  }
  return bad(`${key} muss true oder false sein.`);
}

/**
 * Fälligkeit aus Kurzbefehle-Text: '' → keine; YYYY-MM-DD → ganztägig; ISO 8601 mit Zeitzone (Z/+01:00) →
 * Wanduhrzeit in der Server-Zeitzone; ohne Zone → Wanduhrzeit. 00:00 gilt als ganztägig.
 */
export function parseDue(v: unknown, tz: string): InReminder['due'] {
  if (v === undefined || v === null) return { due: null, dueTime: null };
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s) return { due: null, dueTime: null };
  if (isValidDate(s)) return { due: s, dueTime: null };
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (!m || !isValidDate(m[1]) || Number(m[2]) > 23 || Number(m[3]) > 59) return undefined;
  let date = m[1];
  let min = Number(m[2]) * 60 + Number(m[3]);
  if (m[5]) {
    const zone = m[5].toUpperCase() === 'Z' ? 'Z' : m[5].length === 5 ? `${m[5].slice(0, 3)}:${m[5].slice(3)}` : m[5];
    const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}${zone}`);
    if (!Number.isFinite(ms)) return undefined;
    ({ date, min } = toDateMin(ms, tz));
  }
  return { due: date, dueTime: min === 0 ? null : min };
}

/** AllPlan-Fälligkeit → Text für Kurzbefehle: '' | YYYY-MM-DD | YYYY-MM-DDTHH:MM:00+01:00. */
export function formatDue(due: string | null, dueTime: number | null, tz: string): string {
  if (!due) return '';
  if (dueTime == null) return due;
  const [y, mo, d] = due.split('-').map(Number);
  const utc = wallToUtc({ y, m: mo, d, h: Math.floor(dueTime / 60), mi: dueTime % 60, s: 0 }, tz);
  const w = utcToWall(utc, tz);
  const off = Math.round((Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - utc) / 60_000);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${pad(w.y, 4)}-${pad(w.m)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

const cleanText = (v: unknown, max: number, key: string): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') return bad(`${key} muss Text sein.`);
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return s.length > max ? s.slice(0, max) : s;
};

function truncateBytes(s: string, max: number) {
  const enc = new TextEncoder();
  if (enc.encode(s).byteLength <= max) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (enc.encode(s.slice(0, mid)).byteLength <= max) lo = mid; else hi = mid - 1; }
  return s.slice(0, lo);
}

export interface SyncInput {
  reminders: InReminder[];
  created: { itemId: string; reminderId: string }[];
  createProjects: boolean;
}

/**
 * Kurzbefehle-Eigenheiten: Eine Variable mit genau einem Wörterbuch wird als Objekt statt Liste geschickt, eine
 * leere Variable als "" oder gar nicht. Beides wird hier zu einer Liste.
 */
function asList(v: unknown, key: string): unknown[] {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') return [v];
  return bad(`${key} muss eine Liste sein.`);
}

export function parseSyncInput(body: unknown, tz: string): SyncInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('Body muss ein JSON-Objekt sein.');
  const b = body as Record<string, unknown>;
  const raw = asList(b.reminders, 'reminders');
  if ((raw as unknown[]).length > MAX_REMINDERS) bad(`Höchstens ${MAX_REMINDERS} Erinnerungen je Aufruf.`);
  const byId = new Map<string, InReminder>();
  (raw as unknown[]).forEach((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) bad(`reminders[${i}] muss ein Objekt sein.`);
    const o = r as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    if (!id || id.length > 300) bad(`reminders[${i}].id fehlt oder ist zu lang.`);
    const list = cleanText(o.list, LIMITS.listName, `reminders[${i}].list`).trim();
    if (!list) bad(`reminders[${i}].list fehlt.`);
    const title = cleanText(o.title, LIMITS.title, `reminders[${i}].title`).trim() || '(ohne Titel)';
    const modified = typeof o.modified === 'string' && o.modified.trim() ? Date.parse(o.modified.trim()) : NaN;
    byId.set(id, {
      id, list, title,
      due: parseDue(o.due, tz),
      notes: truncateBytes(cleanText(o.notes, LIMITS.notesBytes, `reminders[${i}].notes`), LIMITS.notesBytes),
      priority: priorityFromApple(o.priority),
      completed: parseBool(o.completed, `reminders[${i}].completed`),
      modified: Number.isFinite(modified) ? modified : null,
    });
  });
  const rawCreated = asList(b.created, 'created');
  if (rawCreated.length > MAX_REMINDERS) bad(`Höchstens ${MAX_REMINDERS} Einträge in created.`);
  const created = (rawCreated as unknown[]).map((c, i) => {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const itemId = typeof o.itemId === 'string' ? o.itemId.trim() : '';
    const reminderId = typeof o.reminderId === 'string' ? o.reminderId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(itemId) || !reminderId || reminderId.length > 300) bad(`created[${i}] braucht itemId und reminderId.`);
    return { itemId, reminderId };
  });
  const cfg = b.config;
  if (cfg !== undefined && (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg))) bad('config muss ein Objekt sein.');
  const createProjects = (cfg as Record<string, unknown> | undefined)?.createProjects;
  return { reminders: [...byId.values()], created, createProjects: createProjects === undefined ? true : parseBool(createProjects, 'config.createProjects') };
}

// ------------------------------------------------------------------------------------------- Abgleich

export interface SyncResponse {
  ok: true;
  complete: Record<string, string>;
  reopen: Record<string, string>;
  update: Record<string, { title: string; due: string; notes: string; list: string; priority: number; priorityText: string }>;
  create: { itemId: string; title: string; list: string; due: string; notes: string; priority: number; priorityText: string }[];
  counts: { received: number; imported: number; changedInAllPlan: number; linked: number; offered: number; projectsCreated: number };
  /** Anzahl der Änderungen, die der Kurzbefehl an vorhandenen Erinnerungen machen muss (complete + reopen + update) */
  editCount: number;
  /** Anzahl der anzulegenden Erinnerungen (= create.length) */
  createCount: number;
  warnings: string[];
  summary: string;
}

const sameList = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

const metaSeq = (it: Rec, ...keys: string[]) => Math.max(0, ...keys.map(k => it.meta[k]?.[0] ?? 0));
const metaAt = (it: Rec, ...keys: string[]) => Math.max(0, ...keys.map(k => it.meta[k]?.[1] ?? 0));

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function itemsWhere(db: Db, col: 'id' | 'reminder_id', values: string[]): Promise<Rec[]> {
  const out: Rec[] = [];
  for (const part of chunk([...new Set(values)], 90)) {
    if (!part.length) continue;
    const { results } = await db.prepare(`SELECT * FROM items WHERE ${col} IN (${part.map(() => '?').join(',')})`).bind(...part).all<Record<string, unknown>>();
    out.push(...results.map(r => fromRow('item', r)));
  }
  return out;
}

export async function syncReminders(db: Db, input: SyncInput, opts: { now: number; tz: string; tokenId: string }): Promise<SyncResponse> {
  const { now, tz } = opts;
  const res: SyncResponse = {
    ok: true, complete: {}, reopen: {}, update: {}, create: [],
    counts: { received: input.reminders.length, imported: 0, changedInAllPlan: 0, linked: 0, offered: 0, projectsCreated: 0 },
    warnings: [], summary: '', editCount: 0, createCount: 0,
  };
  const projects = await listProjects(db);
  const linkedItems = await itemsWhere(db, 'reminder_id', [...input.reminders.map(r => r.id), ...input.created.map(c => c.reminderId)]);
  const createdItems = await itemsWhere(db, 'id', input.created.map(c => c.itemId));
  const byReminder = new Map<string, Rec>(linkedItems.map(i => [i.reminderId as string, i]));
  const items = new Map<string, Rec>([...linkedItems, ...createdItems].map(i => [i.id, i]));

  const projectOps: Op[] = [];
  const itemOps = new Map<string, Op>();
  const opFor = (it: Rec): Op => {
    let op = itemOps.get(it.id);
    if (!op) { op = { type: 'item', id: it.id, base: it.version, set: {}, server: {} }; itemOps.set(it.id, op); }
    return op;
  };
  const projectById = (id: unknown) => projects.find(p => p.id === id && !p.deleted);

  let maxSort = Math.max(0, ...projects.map(p => Number(p.sort)));
  const projectFor = (list: string): Rec | null => {
    const p = projects.find(x => !x.deleted && sameList(x.remindersList as string, list));
    if (p) return p;
    if (!input.createProjects) return null;
    const rec = { id: newId(), name: list.slice(0, LIMITS.name), remindersList: list, columns: DEFAULT_COLUMNS, deleted: false, sort: ++maxSort } as unknown as Rec;
    projects.push(rec);
    projectOps.push({ type: 'project', id: rec.id, base: 0, set: { name: rec.name, remindersList: list, sort: rec.sort } });
    res.counts.projectsCreated++;
    return rec;
  };

  // ---- A) Rückmeldung angelegter Erinnerungen: Aufgabe ↔ Erinnerung verknüpfen
  for (const c of input.created) {
    const it = items.get(c.itemId);
    if (!it || it.deleted) { res.warnings.push(`created: Aufgabe ${c.itemId} nicht gefunden.`); continue; }
    if (it.reminderId === c.reminderId) continue;
    if (it.reminderId || byReminder.has(c.reminderId)) { res.warnings.push(`created: ${c.itemId} ist schon verknüpft.`); continue; }
    const p = projectById(it.projectId);
    const snap: ReminderSnapshot = it.reminderSync
      ? { ...it.reminderSync }
      : { title: String(it.title), due: it.due as string | null, dueTime: it.dueTime as number | null, notes: String(it.notes), priority: Number(it.priority), completed: false, list: String(p?.remindersList ?? ''), seq: it.version };
    delete snap.offeredAt;
    it.reminderId = c.reminderId;
    it.reminderList = snap.list || (p?.remindersList as string | null) || null;
    it.reminderSync = snap;
    Object.assign(opFor(it).server!, { reminderId: c.reminderId, reminderList: it.reminderList, reminderSync: snap });
    byReminder.set(c.reminderId, it);
    res.counts.linked++;
  }

  // Angebotene, aber nicht bestätigte Aufgaben (für das Erkennen von Doppeln)
  const linkedProjects = projects.filter(p => !p.deleted && p.remindersList);
  const unlinked = linkedProjects.length
    ? (await (async () => {
      const out: Rec[] = [];
      for (const part of chunk(linkedProjects.map(p => p.id), 90)) {
        const { results } = await db
          .prepare(`SELECT * FROM items WHERE deleted = 0 AND reminder_id IS NULL AND parent_id IS NULL AND project_id IN (${part.map(() => '?').join(',')}) ORDER BY sort`)
          .bind(...part).all<Record<string, unknown>>();
        out.push(...results.map(r => fromRow('item', r)));
      }
      return out;
    })()).filter(i => !items.has(i.id) || !items.get(i.id)!.reminderId)
    : [];
  const claimed = new Set<string>();

  // ---- B) Erinnerungen abgleichen
  for (const r of input.reminders) {
    let it = byReminder.get(r.id);
    if (!it) {
      if (r.completed) continue; // erledigte, nie verknüpfte Erinnerungen nicht importieren
      const p = projectFor(r.list);
      if (!p) continue;
      // Doppel vermeiden: von AllPlan angebotene Aufgabe gleichen Titels, deren Rückmeldung fehlte
      const offered = unlinked.find(i => i.projectId === p.id && i.reminderSync?.offeredAt && !claimed.has(i.id) && i.title === r.title);
      if (offered) {
        claimed.add(offered.id);
        const snap = { ...offered.reminderSync! };
        delete snap.offeredAt;
        offered.reminderId = r.id;
        offered.reminderSync = snap;
        Object.assign(opFor(offered).server!, { reminderId: r.id, reminderList: r.list, reminderSync: snap });
        items.set(offered.id, offered);
        it = offered;
        res.counts.linked++;
      } else {
        const id = newId();
        const cols = p.columns as Column[];
        const set: Record<string, unknown> = { projectId: p.id, title: r.title, notes: r.notes, priority: r.priority, status: defaultColumn(cols) };
        if (r.due) { set.due = r.due.due; set.dueTime = r.due.due ? r.due.dueTime : null; }
        const snap: ReminderSnapshot = {
          title: r.title, due: r.due?.due ?? null, dueTime: r.due?.due ? r.due.dueTime : null, notes: r.notes, priority: r.priority,
          completed: false, list: r.list, seq: PENDING,
        };
        itemOps.set(id, { type: 'item', id, base: 0, set, server: { reminderId: r.id, reminderList: r.list, reminderSync: snap } });
        res.counts.imported++;
        continue;
      }
    }
    if (it.deleted) {
      if (!r.completed) res.complete[r.id] = '1';
      continue;
    }
    const p = projectById(it.projectId);
    if (!p) continue;
    reconcile(it, p, r);
  }

  function reconcile(it: Rec, p: Rec, r: InReminder) {
    const op = opFor(it);
    const set = op.set!;
    const snap = it.reminderSync ?? null;
    let pushToReminder = false;
    let appChanged = false;
    const final: Omit<ReminderSnapshot, 'seq'> = {
      title: String(it.title), due: (it.due as string | null) ?? null, dueTime: (it.dueTime as number | null) ?? null,
      notes: String(it.notes), priority: Number(it.priority), completed: false, list: r.list,
    };
    const decide = (rv: unknown, av: unknown, sv: unknown, keys: string[]): 'reminder' | 'app' | 'same' => {
      if (sameValue(rv, av)) return 'same';
      const rCh = snap ? !sameValue(rv, sv) : true;
      const aCh = snap ? metaSeq(it, ...keys) > snap.seq : false;
      if (rCh && !aCh) return 'reminder';
      if (aCh && !rCh) return 'app';
      if (!rCh && !aCh) return 'app'; // veralteter Stand in Erinnerungen → AllPlan-Wert nachtragen
      return (r.modified ?? Infinity) >= metaAt(it, ...keys) ? 'reminder' : 'app';
    };
    for (const [k, rv] of [['title', r.title], ['notes', r.notes], ['priority', r.priority]] as const) {
      const w = decide(rv, it[k], snap?.[k], [k]);
      if (w === 'reminder') { set[k] = rv; (final as unknown as Record<string, unknown>)[k] = rv; }
      else if (w === 'app') { pushToReminder = true; appChanged = true; }
    }
    if (r.due) {
      const rv = { due: r.due.due, dueTime: r.due.due ? r.due.dueTime : null };
      const w = decide(rv, { due: it.due ?? null, dueTime: it.dueTime ?? null }, snap ? { due: snap.due, dueTime: snap.dueTime } : undefined, ['due', 'dueTime']);
      if (w === 'reminder') { set.due = rv.due; set.dueTime = rv.dueTime; final.due = rv.due; final.dueTime = rv.dueTime; }
      else if (w === 'app') { pushToReminder = true; appChanged = true; }
    }
    // Erledigt
    const cols = p.columns as Column[];
    const doneCol = doneColumn(cols);
    const aDone = it.status === doneCol;
    let finalDone = aDone;
    if (r.completed !== aDone) {
      const rCh = snap ? r.completed !== snap.completed : r.completed; // ohne Stand: „erledigt“ gewinnt
      const aCh = snap ? aDone !== snap.completed : aDone;
      if (rCh && !aCh) {
        finalDone = r.completed;
        if (r.completed && doneCol) set.status = doneCol;
        else if (!r.completed) set.status = defaultColumn(cols);
      } else {
        if (aDone) res.complete[r.id] = '1'; else res.reopen[r.id] = '1';
        appChanged = true;
      }
    }
    final.completed = finalDone;
    // Liste ↔ Projekt
    if (!sameList(r.list, p.remindersList as string)) {
      if (snap && !sameList(r.list, snap.list)) {
        // in Erinnerungen in eine andere Liste verschoben → Aufgabe ins passende Projekt
        const np = projectFor(r.list);
        if (np && np.id !== p.id) {
          const ncols = np.columns as Column[];
          set.projectId = np.id;
          set.status = finalDone ? doneColumn(ncols) : (set.status && ncols.some(c => c.id === set.status) ? set.status : defaultColumn(ncols));
          if (it.parentId) set.parentId = null;
        }
      } else if (p.remindersList) {
        // in AllPlan in ein anderes verknüpftes Projekt verschoben → Liste der Erinnerung ändern
        final.list = String(p.remindersList);
        pushToReminder = true;
        appChanged = true;
      }
    }
    if (pushToReminder) {
      res.update[r.id] = {
        title: final.title, due: formatDue(final.due, final.dueTime, tz), notes: final.notes, list: final.list,
        priority: priorityToApple(final.priority), priorityText: PRIORITY_TEXT[final.priority] ?? 'none',
      };
    }
    if (appChanged) res.counts.changedInAllPlan++;
    if (!Object.keys(set).length) delete op.set;
    const nextSnap: ReminderSnapshot = { ...final, seq: PENDING };
    const snapChanged = !snap || !sameValue({ ...snap, seq: 0 }, { ...nextSnap, seq: 0 }) || appChanged;
    if (op.set || snapChanged || !sameList(it.reminderList as string, final.list)) {
      Object.assign(op.server!, { reminderSync: nextSnap, reminderList: final.list });
    }
  }

  // ---- C) In AllPlan neu angelegte Aufgaben in verknüpften Projekten → in Erinnerungen anlegen
  for (const it of unlinked) {
    if (res.create.length >= MAX_OFFERS) break;
    if (claimed.has(it.id) || itemOps.has(it.id)) continue;
    const p = projectById(it.projectId);
    if (!p || it.status === doneColumn(p.columns as Column[])) continue;
    const offeredAt = it.reminderSync?.offeredAt;
    if (offeredAt && offeredAt > now - OFFER_RETRY_MS) continue;
    const list = String(p.remindersList);
    res.create.push({
      itemId: it.id, title: String(it.title), list, due: formatDue(it.due as string | null, it.dueTime as number | null, tz),
      notes: String(it.notes), priority: priorityToApple(Number(it.priority)), priorityText: PRIORITY_TEXT[Number(it.priority)] ?? 'none',
    });
    const snap: ReminderSnapshot = {
      title: String(it.title), due: (it.due as string | null) ?? null, dueTime: (it.dueTime as number | null) ?? null, notes: String(it.notes),
      priority: Number(it.priority), completed: false, list, seq: PENDING, offeredAt: now,
    };
    itemOps.set(it.id, { type: 'item', id: it.id, base: it.version, server: { reminderSync: snap } });
  }

  // ---- Schreiben (eine Transaktion)
  const ops = [...projectOps, ...[...itemOps.values()].filter(o => o.set || Object.keys(o.server ?? {}).length)];
  if (ops.length) {
    const r = await applyOps(db, ops, { source: 'shortcut', actor: opts.tokenId, now });
    r.results.forEach((x, i) => {
      if (x.ok) return;
      res.warnings.push(`${x.type} ${x.id}: ${x.error}`);
      if (ops[i].type === 'item') {
        const k = res.create.findIndex(c => c.itemId === x.id);
        if (k >= 0) res.create.splice(k, 1);
      }
    });
  }
  res.counts.offered = res.create.length;
  res.editCount = Object.keys(res.complete).length + Object.keys(res.reopen).length + Object.keys(res.update).length;
  res.createCount = res.create.length;
  const c = res.counts;
  res.summary = `${c.received} Erinnerungen · ${c.imported} neu in AllPlan · ${Object.keys(res.update).length} zu ändern · ${Object.keys(res.complete).length} abzuhaken · ${res.create.length} anzulegen`;
  return res;
}
