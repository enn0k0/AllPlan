/**
 * Projekte/Aufgaben in D1: feldweises Zusammenführen, Grabsteine, Delta-Abgleich, Änderungsprotokoll.
 *
 * Ablauf einer Schreibanfrage (`applyOps`):
 *   1. betroffene Zeilen lesen (alle Projekte; Aufgaben nach Bedarf),
 *   2. jede Operation im Speicher anwenden und prüfen (eine ungültige Operation wird einzeln abgelehnt),
 *   3. Änderungsnummern reservieren (1 Schreibvorgang) und alles in EINER D1-Transaktion schreiben.
 *      Jede UPDATE-Anweisung prüft die gelesene Version; hat inzwischen jemand anderes geschrieben, scheitert die
 *      Transaktion (NOT NULL auf version) und alles wird mit frisch gelesenen Daten wiederholt (bis zu 3×).
 */
import type { Db, DbStatement } from '../db';
import {
  Column, defaultColumn, Entity, FIELDS, LIMITS, newRec, PENDING, Rec, ReminderSnapshot, sameValue, TABLE,
  toApi, toRow, fromRow, validateSet, ValidationError,
} from './model';

export type Source = 'app' | 'claude' | 'shortcut';

export interface WriteCtx {
  source: Source;
  /** Token-ID bei Zugriffen über API-Token/OAuth, sonst null */
  actor: string | null;
  now: number;
}

/** Serverseitige Zusatzfelder einer Aufgabe (nur intern, z. B. Erinnerungen-Abgleich). */
export interface ServerPatch {
  reminderId?: string | null;
  reminderList?: string | null;
  reminderSync?: ReminderSnapshot | null;
}

export interface Op {
  type: Entity;
  id: string;
  /** Version, auf der die Änderung des Clients beruht (0 = neu / unbekannt) */
  base: number;
  /** Zeitpunkt der Änderung beim Client (ms); fehlt er, gilt die Ankunftszeit */
  at?: number;
  set?: Record<string, unknown>;
  delete?: boolean;
  /**
   * Gelöschte Zeile wiederherstellen (Rückgängig in der App): mit `set` (alle Felder) wird ein Grabstein wieder zur
   * Zeile (gleiche ID); ist die Zeile nicht gelöscht bzw. unbekannt, wirkt die Operation wie ein normales `set`.
   */
  restore?: boolean;
  /** nur intern */
  server?: ServerPatch;
}

export type OpResult =
  | { type: Entity; id: string; ok: true; row: Record<string, unknown> | null }
  | { type: Entity; id: string; ok: false; error: string; row: Record<string, unknown> | null };

export interface ApplyResult {
  seq: number;
  results: OpResult[];
  /** geschriebene Datensätze (nach Schreiben, mit endgültiger Version) */
  written: { entity: Entity; rec: Rec }[];
}

class OpError extends Error {}

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

interface Write {
  entity: Entity;
  rec: Rec;
  /** gelesene Version (-1: Zeile gab es noch nicht) */
  expected: number;
  op: 'create' | 'update' | 'delete';
  fields: Record<string, [unknown, unknown]>;
}

/** Arbeitsstand einer Schreibanfrage. */
class Tx {
  projects = new Map<string, Rec>();
  items = new Map<string, Rec>();
  orig = new Map<string, number>();
  loadedProjectItems = new Set<string>();
  writes = new Map<string, Write>();
  bulk: { projectId: string; key: string }[] = [];

  constructor(readonly db: Db, readonly ctx: WriteCtx) {}

  async init(itemIds: string[]) {
    const { results } = await this.db.prepare('SELECT * FROM projects').all<Record<string, unknown>>();
    for (const r of results) {
      const rec = fromRow('project', r);
      this.projects.set(rec.id, rec);
      this.orig.set(`project:${rec.id}`, rec.version);
    }
    await this.loadItems(itemIds);
  }

  private addItemRows(rows: Record<string, unknown>[]) {
    for (const r of rows) {
      const rec = fromRow('item', r);
      if (this.items.has(rec.id)) continue; // im Speicher geänderte Fassung behalten
      this.items.set(rec.id, rec);
      this.orig.set(`item:${rec.id}`, rec.version);
    }
  }

  async loadItems(ids: string[]) {
    const need = [...new Set(ids)].filter(x => !this.items.has(x));
    for (const part of chunk(need, 90)) {
      const { results } = await this.db
        .prepare(`SELECT * FROM items WHERE id IN (${part.map(() => '?').join(',')})`)
        .bind(...part)
        .all<Record<string, unknown>>();
      this.addItemRows(results);
    }
  }

  async item(id: string): Promise<Rec | undefined> {
    if (!this.items.has(id)) await this.loadItems([id]);
    return this.items.get(id);
  }

  /** Nicht gelöschte Aufgaben eines Projekts (inkl. in dieser Anfrage geänderter). */
  async projectItems(projectId: string): Promise<Rec[]> {
    if (!this.loadedProjectItems.has(projectId)) {
      const { results } = await this.db
        .prepare('SELECT * FROM items WHERE project_id = ? AND deleted = 0')
        .bind(projectId)
        .all<Record<string, unknown>>();
      this.addItemRows(results);
      this.loadedProjectItems.add(projectId);
    }
    return [...this.items.values()].filter(i => i.projectId === projectId && !i.deleted);
  }

  map(entity: Entity) {
    return entity === 'project' ? this.projects : this.items;
  }

  /** Rückgängig-Journal: eine abgelehnte Operation hinterlässt nichts im Arbeitsstand. */
  private journal: (() => void)[] = [];
  mark = () => this.journal.length;
  rollback(mark: number) {
    while (this.journal.length > mark) this.journal.pop()!();
  }

  /** Datensatz im Arbeitsstand ersetzen (ohne ihn zu schreiben). */
  setRec(entity: Entity, rec: Rec) {
    const m = this.map(entity);
    const prev = m.get(rec.id);
    this.journal.push(() => { if (prev) m.set(rec.id, prev); else m.delete(rec.id); });
    m.set(rec.id, rec);
  }

  addBulk(b: { projectId: string; key: string }) {
    this.bulk.push(b);
    this.journal.push(() => { this.bulk.pop(); });
  }

  /** Datensatz im Arbeitsstand ersetzen und als zu schreiben vormerken. */
  put(entity: Entity, rec: Rec, kind: Write['op'], fields: Record<string, [unknown, unknown]>) {
    const key = `${entity}:${rec.id}`;
    rec.updatedAt = this.ctx.now;
    this.setRec(entity, rec);
    const prev = this.writes.get(key);
    this.journal.push(() => { if (prev) this.writes.set(key, prev); else this.writes.delete(key); });
    if (prev) {
      const merged = { ...prev.fields };
      for (const [k, [ov, nv]] of Object.entries(fields)) merged[k] = [k in merged ? merged[k][0] : ov, nv];
      this.writes.set(key, { ...prev, rec, fields: merged, op: kind === 'delete' && prev.op !== 'create' ? 'delete' : prev.op });
    } else {
      this.writes.set(key, { entity, rec, expected: this.orig.get(key) ?? -1, op: kind, fields: { ...fields } });
    }
  }
}

// --------------------------------------------------------------------------------- Zusammenführen

/**
 * Feldweises Zusammenführen: Ein Feld des Clients wird übernommen, wenn es sich auf dem Server seit `base` nicht
 * geändert hat. Hat es sich geändert (gleichzeitige Änderung), gewinnt die jüngere Änderung (Zeitpunkt `at` des
 * Clients gegen den gespeicherten Zeitpunkt des Feldes); bei Gleichstand bleibt der Serverwert.
 */
function mergeInto(rec: Rec, set: Record<string, unknown>, base: number, at: number, isNew: boolean): Record<string, [unknown, unknown]> {
  const changed: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(set)) {
    const old = rec[k];
    if (!isNew && sameValue(old, v)) continue;
    const m = rec.meta[k];
    const take = isNew || !m || m[0] === PENDING || m[0] <= base || at > m[1];
    if (!take) continue;
    rec[k] = v;
    rec.meta[k] = [PENDING, at];
    changed[k] = [isNew ? null : old ?? null, v];
  }
  return changed;
}

const fail = (msg: string): never => { throw new OpError(msg); };

/** Grabstein wieder zur Zeile machen (siehe Op.restore): alle Felder kommen danach aus `set`. */
function revive(cur: Rec, at: number): Rec {
  const rec = structuredClone(cur);
  rec.deleted = false;
  rec.meta.deleted = [PENDING, at];
  return rec;
}

const sameList = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

async function applyProject(tx: Tx, op: Op, at: number): Promise<void> {
  const cur = tx.projects.get(op.id);
  if (op.delete) {
    if (!cur) fail('Projekt nicht gefunden.');
    if (cur!.deleted) return;
    const rec = structuredClone(cur!);
    rec.deleted = true;
    rec.meta.deleted = [PENDING, at];
    tx.put('project', rec, 'delete', { deleted: [false, true] });
    // Aufgaben des Projekts als Grabsteine: eine einzige Anweisung (siehe commit), im Speicher ebenso
    for (const it of [...tx.items.values()]) {
      if (it.projectId === op.id && !it.deleted) tx.setRec('item', { ...it, deleted: true });
    }
    tx.addBulk({ projectId: op.id, key: `project:${op.id}` });
    return;
  }
  const set = op.set ?? {};
  let rec: Rec;
  let changed: Record<string, [unknown, unknown]>;
  const isNew = !cur;
  if (isNew) {
    if (typeof set.name !== 'string') fail('name fehlt.');
    const active = [...tx.projects.values()].filter(p => !p.deleted).length;
    if (active >= LIMITS.projects) fail(`Höchstens ${LIMITS.projects} Projekte.`);
    rec = newRec('project', op.id, tx.ctx.now);
    for (const fd of FIELDS.project) rec.meta[fd.key] = [PENDING, at];
    changed = mergeInto(rec, set, op.base, at, true);
  } else if (cur!.deleted && op.restore) {
    if (typeof set.name !== 'string') fail('name fehlt.');
    const active = [...tx.projects.values()].filter(p => !p.deleted).length;
    if (active >= LIMITS.projects) fail(`Höchstens ${LIMITS.projects} Projekte.`);
    rec = revive(cur!, at);
    changed = mergeInto(rec, set, op.base, at, true);
  } else {
    if (cur!.deleted) fail('Projekt wurde gelöscht.');
    rec = structuredClone(cur!);
    changed = mergeInto(rec, set, op.base, at, false);
  }
  if (rec.remindersList && [...tx.projects.values()].some(p => p.id !== rec.id && !p.deleted && sameList(p.remindersList as string, rec.remindersList as string))) {
    fail('Diese Erinnerungsliste ist schon mit einem anderen Projekt verknüpft.');
  }
  const created = isNew || !!cur!.deleted;
  if (!created && !Object.keys(changed).length) return;
  tx.put('project', rec, created ? 'create' : 'update', changed);
  // Entfernte Spalten: Aufgaben dort in die Standardspalte
  if (!created && changed.columns) {
    const cols = rec.columns as Column[];
    const ids = new Set(cols.map(c => c.id));
    for (const it of await tx.projectItems(rec.id)) {
      if (ids.has(it.status as string)) continue;
      const next = structuredClone(it);
      const old = next.status;
      next.status = defaultColumn(cols);
      next.meta.status = [PENDING, at];
      tx.put('item', next, 'update', { status: [old, next.status] });
    }
  }
}

async function applyItem(tx: Tx, op: Op, at: number): Promise<void> {
  const cur = await tx.item(op.id);
  if (op.delete) {
    if (!cur) fail('Aufgabe nicht gefunden.');
    if (cur!.deleted) return;
    const victims = [cur!, ...(await tx.projectItems(cur!.projectId as string)).filter(i => i.parentId === op.id)];
    for (const v of victims) {
      const rec = structuredClone(v);
      rec.deleted = true;
      rec.meta.deleted = [PENDING, at];
      tx.put('item', rec, 'delete', { deleted: [false, true] });
    }
    return;
  }
  const set = op.set ?? {};
  const isNew = !cur;
  let rec: Rec;
  let changed: Record<string, [unknown, unknown]>;
  if (isNew) {
    if (typeof set.projectId !== 'string') fail('projectId fehlt.');
    if (typeof set.title !== 'string') fail('title fehlt.');
    rec = newRec('item', op.id, tx.ctx.now);
    for (const fd of FIELDS.item) rec.meta[fd.key] = [PENDING, at];
    changed = mergeInto(rec, set, op.base, at, true);
  } else if (cur!.deleted && op.restore) {
    if (typeof set.projectId !== 'string') fail('projectId fehlt.');
    if (typeof set.title !== 'string') fail('title fehlt.');
    rec = revive(cur!, at);
    changed = mergeInto(rec, set, op.base, at, true);
  } else {
    if (cur!.deleted) fail('Aufgabe wurde gelöscht.');
    rec = structuredClone(cur!);
    changed = mergeInto(rec, set, op.base, at, false);
  }
  const created = isNew || !!cur!.deleted;
  // Serverseitige Felder (Erinnerungen)
  const srv = op.server ?? {};
  let serverChanged = false;
  for (const k of ['reminderId', 'reminderList', 'reminderSync'] as const) {
    if (!(k in srv) || sameValue(rec[k], srv[k])) continue;
    if (k !== 'reminderSync') changed[k] = [rec[k] ?? null, srv[k] ?? null];
    (rec as Record<string, unknown>)[k] = srv[k] ?? null;
    serverChanged = true;
  }
  if (!created && !Object.keys(changed).length && !serverChanged) return;

  // ---- Prüfen
  const project = tx.projects.get(rec.projectId as string);
  if (!project || project.deleted) fail('Projekt nicht gefunden.');
  const cols = project!.columns as Column[];
  const moved = created || 'projectId' in changed;
  if (moved && (await tx.projectItems(project!.id)).filter(i => i.id !== rec.id).length >= LIMITS.itemsPerProject) {
    fail(`Höchstens ${LIMITS.itemsPerProject} Aufgaben je Projekt.`);
  }
  if (!cols.some(c => c.id === rec.status)) {
    // Neu ohne Spalte oder in ein anderes Projekt verschoben, ohne passende Spalte → Standardspalte
    if (rec.status === '' || (moved && !('status' in set))) {
      const old = rec.status;
      rec.status = defaultColumn(cols);
      rec.meta.status = [PENDING, at];
      if (!created) changed.status = [old, rec.status];
    } else fail(`Unbekannte Spalte: ${String(rec.status)}`);
  }
  if (rec.parentId && (moved || 'parentId' in changed)) {
    if (rec.parentId === rec.id) fail('Eine Aufgabe kann nicht ihre eigene Unteraufgabe sein.');
    const parent = await tx.item(rec.parentId as string);
    if (!parent || parent.deleted) fail('Übergeordnete Aufgabe nicht gefunden.');
    if (parent!.parentId) fail('Unteraufgaben können keine eigenen Unteraufgaben haben (nur eine Ebene).');
    if (parent!.projectId !== rec.projectId) fail('Unteraufgabe und übergeordnete Aufgabe müssen im selben Projekt sein.');
    if (!created && (await tx.projectItems(cur!.projectId as string)).some(i => i.parentId === rec.id)) {
      fail('Eine Aufgabe mit Unteraufgaben kann nicht selbst Unteraufgabe werden.');
    }
  }
  if (rec.due === null && rec.dueTime !== null) {
    if (!created) changed.dueTime = [rec.dueTime, null];
    rec.dueTime = null;
    rec.meta.dueTime = [PENDING, at];
  }
  tx.put('item', rec, created ? 'create' : 'update', changed);

  // ---- Unteraufgaben ziehen beim Projektwechsel mit
  if (!created && 'projectId' in changed) {
    const oldProject = changed.projectId[0] as string;
    for (const child of (await tx.projectItems(oldProject)).filter(i => i.parentId === rec.id)) {
      const c = structuredClone(child);
      const fields: Record<string, [unknown, unknown]> = { projectId: [c.projectId, rec.projectId] };
      c.projectId = rec.projectId;
      c.meta.projectId = [PENDING, at];
      if (!cols.some(col => col.id === c.status)) {
        fields.status = [c.status, defaultColumn(cols)];
        c.status = defaultColumn(cols);
        c.meta.status = [PENDING, at];
      }
      tx.put('item', c, 'update', fields);
    }
  }
}

// --------------------------------------------------------------------------------------- Schreiben

export async function currentSeq(db: Db): Promise<number> {
  const row = await db.prepare("SELECT value FROM counters WHERE name = 'seq'").first<{ value: number }>();
  return Number(row?.value ?? 0);
}

/**
 * Versionen werden IN der Transaktion vergeben: Die erste Anweisung erhöht counters.seq um n, jede Zeile bekommt
 * `(SELECT value …) - Abstand`. So sieht ein gleichzeitiger Delta-Leser nie eine Änderungsnummer, deren Zeilen
 * noch nicht geschrieben sind. Platzhalter PENDING (-1) in meta / reminder_sync werden per replace() ersetzt.
 */
const versionExpr = (back: number) => `((SELECT value FROM counters WHERE name = 'seq') - ${back})`;

function rowStatement(db: Db, w: Write, back: number): DbStatement {
  const table = TABLE[w.entity];
  const row = toRow(w.entity, w.rec);
  const v = versionExpr(back);
  const expr: Record<string, string> = {
    version: v,
    meta: `replace(?, '[${PENDING},', '[' || ${v} || ',')`,
    reminder_sync: `replace(?, '"seq":${PENDING}', '"seq":' || ${v})`,
  };
  const cols = Object.keys(row);
  const valueOf = (c: string) => expr[c] ?? '?';
  const args = (list: string[]) => list.filter(c => c !== 'version').map(c => row[c]);
  if (w.expected < 0) {
    return db
      .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(valueOf).join(', ')})`)
      .bind(...args(cols));
  }
  // Versionsprüfung: passt die gelesene Version nicht mehr, wird version NULL → NOT NULL scheitert → Rollback
  const sets = cols.filter(c => c !== 'id' && c !== 'version');
  return db
    .prepare(`UPDATE ${table} SET ${sets.map(c => `${c} = ${valueOf(c)}`).join(', ')}, version = CASE WHEN version = ? THEN ${v} ELSE NULL END WHERE id = ?`)
    .bind(...args(sets), w.expected, w.rec.id);
}

/** Felder für das Protokoll kürzen (lange Notizen nicht doppelt und dreifach speichern). */
const logValue = (v: unknown) => (typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 2000)}…` : v);

async function commit(tx: Tx): Promise<{ seq: number; written: { entity: Entity; rec: Rec }[] }> {
  const writes = [...tx.writes.values()];
  if (!writes.length) return { seq: await currentSeq(tx.db), written: [] };
  const n = writes.length;
  const stmts: DbStatement[] = [tx.db.prepare("UPDATE counters SET value = value + ? WHERE name = 'seq'").bind(n)];
  const logs: { back: number; args: (string | number | null)[] }[] = [];
  const backOf = new Map<string, number>();
  writes.forEach((w, i) => {
    const back = n - 1 - i;
    backOf.set(`${w.entity}:${w.rec.id}`, back);
    stmts.push(rowStatement(tx.db, w, back));
    const fields: Record<string, [unknown, unknown]> = {};
    for (const [k, [a, b]] of Object.entries(w.fields)) fields[k] = [logValue(a), logValue(b)];
    logs.push({ back, args: [w.entity, w.rec.id, tx.ctx.source, tx.ctx.actor, tx.ctx.now, JSON.stringify({ op: w.op, fields })] });
  });
  for (const b of tx.bulk) {
    stmts.push(tx.db
      .prepare(`UPDATE items SET deleted = 1, version = ${versionExpr(backOf.get(b.key)!)}, updated_at = ? WHERE project_id = ? AND deleted = 0`)
      .bind(tx.ctx.now, b.projectId));
  }
  for (const part of chunk(logs, 14)) {
    stmts.push(tx.db
      .prepare(`INSERT INTO changes (seq, entity, entity_id, source, actor, at, diff) VALUES ${part.map(l => `(${versionExpr(l.back)}, ?, ?, ?, ?, ?, ?)`).join(', ')}`)
      .bind(...part.flatMap(l => l.args)));
  }
  await tx.db.batch(stmts);
  // Geschriebene Zeilen mit ihren endgültigen Versionen neu lesen
  const written: { entity: Entity; rec: Rec }[] = [];
  for (const entity of ['project', 'item'] as Entity[]) {
    const ids = writes.filter(w => w.entity === entity).map(w => w.rec.id);
    for (const part of chunk(ids, 90)) {
      const { results } = await tx.db
        .prepare(`SELECT * FROM ${TABLE[entity]} WHERE id IN (${part.map(() => '?').join(',')})`)
        .bind(...part)
        .all<Record<string, unknown>>();
      for (const r of results) {
        const rec = fromRow(entity, r);
        tx.map(entity).set(rec.id, rec);
        written.push({ entity, rec });
      }
    }
  }
  return { seq: Math.max(0, ...written.map(w => w.rec.version)), written };
}

/** Wendet Operationen an (jede einzeln geprüft) und schreibt alles in einer Transaktion. */
export async function applyOps(db: Db, ops: Op[], ctx: WriteCtx): Promise<ApplyResult> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const tx = new Tx(db, ctx);
    await tx.init(ops.filter(o => o.type === 'item').map(o => o.id));
    const outcome: ({ ok: true } | { ok: false; error: string })[] = [];
    for (const op of ops) {
      const at = typeof op.at === 'number' && Number.isFinite(op.at) && op.at > 0 ? Math.min(op.at, ctx.now) : ctx.now;
      const mark = tx.mark();
      try {
        if (op.type === 'project') await applyProject(tx, op, at);
        else await applyItem(tx, op, at);
        outcome.push({ ok: true });
      } catch (e) {
        if (!(e instanceof OpError) && !(e instanceof ValidationError)) throw e;
        tx.rollback(mark);
        outcome.push({ ok: false, error: e.message });
      }
    }
    try {
      const { seq, written } = await commit(tx);
      const results: OpResult[] = ops.map((op, i) => {
        const rec = tx.map(op.type).get(op.id);
        const row = rec ? toApi(op.type, rec) : null;
        const o = outcome[i];
        return o.ok ? { type: op.type, id: op.id, ok: true, row } : { type: op.type, id: op.id, ok: false, error: o.error, row };
      });
      return { seq, results, written };
    } catch (e) {
      lastError = e; // gleichzeitige Änderung (Versionsprüfung) → neu lesen und wiederholen
    }
  }
  throw lastError;
}

/** Prüft rohe Operationen aus einer Anfrage (REST). Wirft ValidationError mit Index. */
export function parseOps(input: unknown): Op[] {
  if (!input || typeof input !== 'object' || !Array.isArray((input as { ops?: unknown }).ops)) {
    throw new ValidationError('ops muss eine Liste sein.');
  }
  const raw = (input as { ops: unknown[] }).ops;
  if (raw.length > LIMITS.opsPerBatch) throw new ValidationError(`Höchstens ${LIMITS.opsPerBatch} Operationen je Anfrage.`);
  return raw.map((o, i) => {
    try {
      if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ValidationError('Operation muss ein Objekt sein.');
      const r = o as Record<string, unknown>;
      const allowed = ['type', 'id', 'base', 'at', 'set', 'delete', 'restore'];
      const extra = Object.keys(r).find(k => !allowed.includes(k));
      if (extra) throw new ValidationError(`Unbekanntes Feld ${extra.slice(0, 40)}.`);
      if (r.type !== 'project' && r.type !== 'item') throw new ValidationError("type muss 'project' oder 'item' sein.");
      if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) throw new ValidationError('id ist ungültig.');
      const base = r.base ?? 0;
      if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) throw new ValidationError('base muss eine ganze Zahl ≥ 0 sein.');
      if (r.at !== undefined && (typeof r.at !== 'number' || !Number.isFinite(r.at))) throw new ValidationError('at muss ein Zeitpunkt in ms sein.');
      if (r.delete !== undefined && r.delete !== true) throw new ValidationError('delete muss true sein.');
      if (r.delete && r.set !== undefined) throw new ValidationError('delete und set schließen sich aus.');
      if (r.restore !== undefined && r.restore !== true) throw new ValidationError('restore muss true sein.');
      if (r.restore && r.delete) throw new ValidationError('delete und restore schließen sich aus.');
      if (!r.delete && r.set === undefined) throw new ValidationError('set fehlt.');
      const op: Op = { type: r.type, id: r.id, base };
      if (typeof r.at === 'number') op.at = r.at;
      if (r.delete) op.delete = true;
      else op.set = validateSet(r.type, r.set);
      if (r.restore) op.restore = true;
      return op;
    } catch (e) {
      if (e instanceof ValidationError) throw new ValidationError(`ops[${i}]: ${e.message}`);
      throw e;
    }
  });
}

// ------------------------------------------------------------------------------------------- Lesen

export async function listProjects(db: Db, opts: { includeDeleted?: boolean } = {}): Promise<Rec[]> {
  const { results } = await db
    .prepare(`SELECT * FROM projects ${opts.includeDeleted ? '' : 'WHERE deleted = 0'} ORDER BY sort, name`)
    .all<Record<string, unknown>>();
  return results.map(r => fromRow('project', r));
}

export async function getProject(db: Db, id: string): Promise<Rec | null> {
  const r = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return r ? fromRow('project', r) : null;
}

export async function getItem(db: Db, id: string): Promise<Rec | null> {
  const r = await db.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return r ? fromRow('item', r) : null;
}

export async function listItems(db: Db, opts: { projectId?: string } = {}): Promise<Rec[]> {
  const stmt = opts.projectId
    ? db.prepare('SELECT * FROM items WHERE deleted = 0 AND project_id = ? ORDER BY sort').bind(opts.projectId)
    : db.prepare('SELECT * FROM items WHERE deleted = 0 ORDER BY project_id, sort');
  const { results } = await stmt.all<Record<string, unknown>>();
  return results.map(r => fromRow('item', r));
}

export interface Delta {
  /** Cursor für die nächste Anfrage (`since`) */
  next: number;
  /** true: es gibt weitere Änderungen – sofort mit since = next erneut fragen */
  more: boolean;
  /** true: since war zu alt (Grabsteine schon entfernt) – lokalen Stand vollständig ersetzen */
  reset: boolean;
  projects: Record<string, unknown>[];
  items: Record<string, unknown>[];
}

export const DELTA_LIMIT = 500;

/** Änderungen seit `since` (Grabsteine inklusive; bei since = 0 ohne Grabsteine). */
export async function delta(db: Db, since: number, limit = DELTA_LIMIT): Promise<Delta> {
  const purged = Number((await db.prepare("SELECT value FROM counters WHERE name = 'purged'").first<{ value: number }>())?.value ?? 0);
  const reset = since > 0 && since < purged;
  if (reset) since = 0;
  const seq = await currentSeq(db);
  const where = since === 0 ? 'version > ? AND deleted = 0' : 'version > ?';
  const get = async (entity: Entity, extra = '', args: unknown[] = [since]) =>
    (await db.prepare(`SELECT * FROM ${TABLE[entity]} WHERE ${extra || where} ORDER BY version LIMIT ${limit + 1}`).bind(...args).all<Record<string, unknown>>())
      .results.map(r => ({ entity, rec: fromRow(entity, r) }));
  const [ps, is] = await Promise.all([get('project'), get('item')]);
  let all = [...ps, ...is].sort((a, b) => a.rec.version - b.rec.version);
  let next = seq;
  let more = false;
  if (ps.length > limit || is.length > limit || all.length > limit) {
    more = true;
    // Seite bis zur Grenze; Zeilen mit derselben Version (z. B. Grabsteine eines gelöschten Projekts) nie trennen
    const cutoff = all[limit - 1].rec.version;
    all = all.filter(x => x.rec.version < cutoff);
    const group = [
      ...(await get('project', since === 0 ? 'version = ? AND deleted = 0' : 'version = ?', [cutoff])),
      ...(await get('item', since === 0 ? 'version = ? AND deleted = 0' : 'version = ?', [cutoff])),
    ];
    if (group.length > limit) {
      const { results } = await db.prepare(`SELECT * FROM items WHERE version = ?${since === 0 ? ' AND deleted = 0' : ''}`).bind(cutoff).all<Record<string, unknown>>();
      group.splice(0, group.length, ...group.filter(g => g.entity === 'project'), ...results.map(r => ({ entity: 'item' as Entity, rec: fromRow('item', r) })));
    }
    all.push(...group);
    next = cutoff;
    const later = await db
      .prepare(`SELECT EXISTS (SELECT 1 FROM projects WHERE version > ?${since === 0 ? ' AND deleted = 0' : ''})
        OR EXISTS (SELECT 1 FROM items WHERE version > ?${since === 0 ? ' AND deleted = 0' : ''}) AS more`)
      .bind(cutoff, cutoff)
      .first<{ more: number }>();
    more = Number(later?.more ?? 0) === 1;
  }
  return {
    next, more, reset,
    projects: all.filter(x => x.entity === 'project').map(x => toApi('project', x.rec)),
    items: all.filter(x => x.entity === 'item').map(x => toApi('item', x.rec)),
  };
}

export interface LogEntry {
  seq: number;
  entity: Entity;
  id: string;
  source: Source;
  actor: string | null;
  at: string;
  diff: unknown;
}

export async function readLog(db: Db, opts: { before?: number; limit?: number; id?: string } = {}): Promise<LogEntry[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const conds: string[] = [];
  const args: unknown[] = [];
  if (opts.before) { conds.push('seq < ?'); args.push(opts.before); }
  if (opts.id) { conds.push('entity_id = ?'); args.push(opts.id); }
  const { results } = await db
    .prepare(`SELECT * FROM changes ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ${limit}`)
    .bind(...args)
    .all<{ seq: number; entity: Entity; entity_id: string; source: Source; actor: string | null; at: number; diff: string }>();
  return results.map(r => ({
    seq: Number(r.seq), entity: r.entity, id: r.entity_id, source: r.source, actor: r.actor,
    at: new Date(Number(r.at)).toISOString(), diff: JSON.parse(r.diff),
  }));
}

export const LOG_DAYS = 90;
export const TOMBSTONE_DAYS = 180;

/** Aufräumen (Cron): altes Protokoll, alte Grabsteine. Kostet nur Schreibvorgänge, wenn es etwas zu löschen gibt. */
export async function purgeOld(db: Db, now: number): Promise<void> {
  const day = 86_400_000;
  await db.prepare('DELETE FROM changes WHERE at < ?').bind(now - LOG_DAYS * day).run();
  const cut = now - TOMBSTONE_DAYS * day;
  const old = await db
    .prepare('SELECT MAX(version) AS v FROM (SELECT version FROM projects WHERE deleted = 1 AND updated_at < ? UNION ALL SELECT version FROM items WHERE deleted = 1 AND updated_at < ?)')
    .bind(cut, cut)
    .first<{ v: number | null }>();
  if (old?.v == null) return;
  await db.batch([
    db.prepare("UPDATE counters SET value = MAX(value, ?) WHERE name = 'purged'").bind(Number(old.v)),
    db.prepare('DELETE FROM items WHERE deleted = 1 AND updated_at < ?').bind(cut),
    db.prepare('DELETE FROM projects WHERE deleted = 1 AND updated_at < ?').bind(cut),
  ]);
}
