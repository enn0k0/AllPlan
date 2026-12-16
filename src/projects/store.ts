/**
 * Projekte: Offline-Kopie + Delta-Abgleich mit dem Server (siehe server/CLIENT_CONTRACT.md, „Projekte“).
 *
 * Zustand (in IndexedDB, siehe kv.ts):
 *  - `projects`/`items`: letzter bekannter Serverstand je Zeile (ohne Grabsteine),
 *  - `pending`: lokale Änderungen je Zeile als `{ base, at, set | delete }` (mehrere Änderungen desselben Felds
 *    überschreiben sich; `base` bleibt die zuletzt vom Server bekannte Version, 0 = neu),
 *  - `cursor`: `next` der letzten Abfrage von `/api/projects/changes`.
 * Die Ansicht (`view()`) ist Serverstand + ausstehende Änderungen. Ohne Anmeldung bleibt alles lokal (die Änderungen
 * sammeln sich in `pending` und werden beim ersten Anmelden hochgeladen).
 *
 * Abgleich: erst `POST /api/projects/batch` (≤ 200 Operationen je Anfrage), dann `GET /api/projects/changes` bis
 * `more: false`; `reset: true` ersetzt den lokalen Serverstand vollständig. Fehler (Netz, 5xx, 429) → erneuter
 * Versuch mit exponentiell wachsender Wartezeit (2 s … 5 min, mit Zufallsanteil); keine engen Schleifen.
 */
import { ApiError, errorText, NetworkError } from '../sync';
import { defaultKV, KV } from './kv';
import { defaultColumn, Entity, Item, newItem, newProject, Project, WRITABLE } from './model';

/** Was der Store vom Sync-Client braucht (Server-Adresse und Sitzung kommen von dort). */
export interface ApiClient {
  readonly loggedIn: boolean;
  getState(): { serverUrl: string };
  request<R>(method: string, path: string, body?: unknown): Promise<R>;
}

export interface PendingOp {
  type: Entity;
  id: string;
  base: number;
  at: number;
  set?: Record<string, unknown>;
  delete?: true;
  /**
   * Rückgängig gemachtes Löschen: Der Server stellt eine gelöschte Zeile mit `set` wieder her (bzw. legt sie neu an
   * oder ändert sie, wenn sie nicht gelöscht ist). Grabsteine im Delta verwerfen eine solche Operation nicht.
   */
  restore?: true;
  /** Eindeutige Änderungsnummer (zum Erkennen von Änderungen während des Hochladens). */
  rev: number;
}

export interface Persisted {
  v: 1;
  /** Server, mit dem `projects`/`items`/`cursor` abgestimmt sind (null = nie angemeldet). */
  server: string | null;
  cursor: number;
  /** Mindestens einmal vollständig abgerufen (für `server`). */
  pulled: boolean;
  projects: Record<string, Project>;
  items: Record<string, Item>;
  pending: PendingOp[];
}

export type ProjectSyncStatus = 'local' | 'synced' | 'syncing' | 'offline' | 'error';

export interface ProjectsSnapshot {
  loaded: boolean;
  /** Serverstand mindestens einmal vollständig abgerufen bzw. nicht angemeldet (dann zählt nur der lokale Stand). */
  ready: boolean;
  projects: Project[];
  items: Item[];
  pending: number;
  status: ProjectSyncStatus;
  error: string | null;
}

export interface StoreOptions {
  kv?: KV;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  debounceMs?: number;
  /** Mindest-/Höchstwartezeit für erneute Versuche nach Fehlern (ms). */
  backoffMin?: number;
  backoffMax?: number;
}

const KEY = 'state';
const MAX_OPS = 200;
const MAX_BYTES = 400_000;
const PAGE = 500;

/**
 * Rückgängig-Schritt einer Nutzeränderung an Projekten (siehe ProjectStore.onUndoable/undo): der Stand jeder
 * betroffenen Zeile vorher (beschreibbare Felder; null = gab es noch nicht).
 */
export interface ProjectUndo {
  rows: { type: Entity; id: string; before: Record<string, unknown> | null }[];
  /** Betroffene Zeilen und Felder (zum Zusammenfassen schneller Folgeänderungen, z. B. Tippen in einem Zahlenfeld). */
  key: string;
  at: number;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const empty = (): Persisted => ({ v: 1, server: null, cursor: 0, pulled: false, projects: {}, items: {}, pending: [] });

/** Nur die beschreibbaren Felder einer Zeile (für Neuanlage/Import). */
export function writableOf(type: Entity, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of WRITABLE[type]) if (row[k] !== undefined) out[k] = row[k];
  return out;
}

/** Wartezeit vor dem n-ten erneuten Versuch (n ≥ 1): min · 2^(n−1), höchstens max, ±25 % Zufall. */
export function backoffDelay(n: number, min: number, max: number, random: () => number): number {
  const base = Math.min(max, min * 2 ** Math.max(0, n - 1));
  return Math.round(base * (0.75 + 0.5 * random()));
}

interface BatchResult { type: Entity; id: string; ok: boolean; error?: string; row?: Record<string, unknown> | null }
interface ChangesPage { next: number; more: boolean; reset: boolean; projects: Record<string, unknown>[]; items: Record<string, unknown>[] }

export class ProjectStore {
  private kv: KV;
  private now: () => number;
  private random: () => number;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (h: unknown) => void;
  private debounceMs: number;
  private backoffMin: number;
  private backoffMax: number;

  private st: Persisted = empty();
  private loaded = false;
  private loading: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private snap: ProjectsSnapshot | null = null;
  private status: ProjectSyncStatus = 'local';
  private error: string | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: unknown = null;
  private saveTimer: unknown = null;
  // Start je Sitzung neu, aber nie kleiner als gespeicherte Nummern (Zeitstempel)
  private revSeq = Date.now();
  /** Gerade hochgeladene Zeilen (`typ:id`). */
  private inflight = new Set<string>();
  /** Fehlversuche in Folge (für die Wartezeit). */
  failures = 0;
  /** Frühester Zeitpunkt des nächsten automatischen Versuchs (ms). */
  retryAt = 0;
  /** Meldet jede Nutzeränderung als Rückgängig-Schritt (App: gemeinsamer Verlauf mit dem Planer, siehe undo.ts). */
  onUndoable: ((u: ProjectUndo) => void) | null = null;
  private tracking = false;

  constructor(private client: ApiClient, opts: StoreOptions = {}) {
    this.kv = opts.kv ?? defaultKV();
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.debounceMs = opts.debounceMs ?? 1500;
    this.backoffMin = opts.backoffMin ?? 2000;
    this.backoffMax = opts.backoffMax ?? 300_000;
  }

  // ------------------------------------------------------------------ Laden / Speichern

  load(): Promise<void> {
    return (this.loading ??= (async () => {
      try {
        const s = await this.kv.get<Persisted>(KEY);
        if (s && s.v === 1) this.st = { ...empty(), ...s };
      } catch { /* leer beginnen */ }
      this.loaded = true;
      this.changed(false);
    })());
  }

  private persist() {
    if (this.saveTimer) this.clearTimer(this.saveTimer);
    this.saveTimer = this.setTimer(() => { this.saveTimer = null; void this.flush(); }, 200);
  }

  /** Sofort speichern (z. B. in Tests oder vor dem Schließen). */
  async flush() {
    if (this.saveTimer) { this.clearTimer(this.saveTimer); this.saveTimer = null; }
    try { await this.kv.set(KEY, this.st); } catch { /* bleibt im Speicher */ }
  }

  /** Rohzustand (Tests, Diagnose). */
  get state(): Persisted { return this.st; }

  // ------------------------------------------------------------------ Ansicht

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };

  getSnapshot = (): ProjectsSnapshot => (this.snap ??= this.buildSnapshot());

  /** Ansicht neu berechnen (z. B. nach An-/Abmelden). */
  refresh() { this.changed(false); }

  private changed(save = true) {
    this.snap = null;
    if (save) this.persist();
    for (const l of this.listeners) l();
  }

  private bound() {
    const url = this.client.getState().serverUrl;
    return !!url && this.st.server === url;
  }

  private buildSnapshot(): ProjectsSnapshot {
    const { projects, items } = this.view();
    const ready = this.loaded && (!this.client.loggedIn || (this.bound() && this.st.pulled));
    return { loaded: this.loaded, ready, projects, items, pending: this.st.pending.length, status: this.client.loggedIn ? this.status : 'local', error: this.error };
  }

  /** Serverstand + ausstehende Änderungen; gelöschte Projekte nehmen ihre Aufgaben mit, gelöschte Aufgaben ihre Unteraufgaben. */
  view(): { projects: Project[]; items: Item[] } {
    const P = new Map<string, Project>(Object.entries(this.st.projects).map(([k, v]) => [k, v]));
    const I = new Map<string, Item>(Object.entries(this.st.items).map(([k, v]) => [k, v]));
    for (const op of this.st.pending) {
      const M = (op.type === 'project' ? P : I) as Map<string, Project | Item>;
      if (op.delete) { M.delete(op.id); continue; }
      const cur = M.get(op.id);
      if (cur) M.set(op.id, { ...cur, ...op.set } as Project | Item);
      else if (op.type === 'project') P.set(op.id, newProject(op.id, op.set as Partial<Project>));
      else if (op.set && typeof op.set.projectId === 'string' && typeof op.set.title === 'string') {
        I.set(op.id, newItem(op.id, op.set as Partial<Item> & { projectId: string; title: string }));
      }
    }
    const items = [...I.values()].filter(it => P.has(it.projectId) && (!it.parentId || I.has(it.parentId)));
    return { projects: [...P.values()], items };
  }

  project(id: string) { return this.getSnapshot().projects.find(p => p.id === id); }
  item(id: string) { return this.getSnapshot().items.find(i => i.id === id); }

  // ------------------------------------------------------------------ Lokale Änderungen

  private queue(type: Entity, id: string, change: { set?: Record<string, unknown>; delete?: true; restore?: true }) {
    const list = this.st.pending;
    const i = list.findIndex(o => o.type === type && o.id === id);
    const server = (type === 'project' ? this.st.projects : this.st.items)[id];
    const at = this.now();
    if (change.delete) {
      const known = !!server || (i >= 0 && list[i].base > 0) || this.inflight.has(`${type}:${id}`);
      if (i >= 0) list.splice(i, 1);
      // Nie hochgeladen: einfach vergessen (samt abhängiger Neuanlagen)
      if (known) list.push({ type, id, base: server?.version ?? 0, at, delete: true, rev: this.revSeq++ });
      return;
    }
    if (i >= 0) {
      const op = list[i];
      if (op.delete && !change.restore) return;
      // Löschen rückgängig: statt des (noch nicht gesendeten) Löschens die Zeile wiederherstellen
      if (op.delete) list[i] = { type, id, base: op.base, at, set: { ...change.set }, restore: true, rev: this.revSeq++ };
      else list[i] = { ...op, at, set: { ...op.set, ...change.set }, rev: this.revSeq++ };
    } else {
      const op: PendingOp = { type, id, base: server?.version ?? 0, at, set: { ...change.set }, rev: this.revSeq++ };
      if (change.restore) op.restore = true;
      list.push(op);
    }
  }

  private edited() {
    this.error = null;
    this.changed();
    this.schedule(this.debounceMs);
  }

  private newId() {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  createProject(p: Partial<Project> & { name: string }): string {
    return this.track(() => this.createProjectRaw(p));
  }

  private createProjectRaw(p: Partial<Project> & { name: string }): string {
    const id = p.id ?? this.newId();
    const sort = p.sort ?? Math.max(0, ...this.view().projects.map(x => x.sort)) + 1;
    this.queue('project', id, { set: writableOf('project', newProject(id, { ...p, sort }) as unknown as Record<string, unknown>) });
    this.edited();
    return id;
  }

  updateProject(id: string, patch: Partial<Project>) {
    return this.track(() => this.updateProjectRaw(id, patch));
  }

  private updateProjectRaw(id: string, patch: Partial<Project>) {
    const set = writableOf('project', patch as Record<string, unknown>);
    if (!Object.keys(set).length) return;
    this.queue('project', id, { set });
    this.edited();
  }

  deleteProject(id: string) {
    return this.track(() => this.deleteProjectRaw(id));
  }

  private deleteProjectRaw(id: string) {
    // Ausstehende Änderungen an seinen Aufgaben sind hinfällig (der Server löscht sie mit)
    const items = new Set(this.view().items.filter(i => i.projectId === id).map(i => i.id));
    this.st.pending = this.st.pending.filter(o => !(o.type === 'item' && items.has(o.id)));
    this.queue('project', id, { delete: true });
    this.edited();
  }

  createItem(p: Partial<Item> & { projectId: string; title: string }): string {
    return this.track(() => this.createItemRaw(p));
  }

  private createItemRaw(p: Partial<Item> & { projectId: string; title: string }): string {
    const id = p.id ?? this.newId();
    const proj = this.view().projects.find(x => x.id === p.projectId);
    const status = p.status ?? (proj ? defaultColumn(proj.columns) : 'todo');
    const sibs = this.view().items.filter(i => i.projectId === p.projectId && i.status === status && i.parentId === (p.parentId ?? null));
    const sort = p.sort ?? Math.max(0, ...sibs.map(x => x.sort)) + 1;
    this.queue('item', id, { set: writableOf('item', newItem(id, { ...p, status, sort }) as unknown as Record<string, unknown>) });
    this.edited();
    return id;
  }

  updateItem(id: string, patch: Partial<Item>) {
    return this.track(() => this.updateItemRaw(id, patch));
  }

  private updateItemRaw(id: string, patch: Partial<Item>) {
    const set = writableOf('item', patch as Record<string, unknown>);
    if (!Object.keys(set).length) return;
    const { items, projects } = this.view();
    const cur = items.find(i => i.id === id);
    if (cur && typeof set.projectId === 'string' && set.projectId !== cur.projectId) {
      // Projektwechsel: Spalte muss zum neuen Projekt passen; Unteraufgaben ziehen mit (wie der Server)
      const np = projects.find(p => p.id === set.projectId);
      if (np && set.status === undefined && !np.columns.some(c => c.id === cur.status)) set.status = defaultColumn(np.columns);
      for (const ch of items.filter(i => i.parentId === id)) {
        const s: Record<string, unknown> = { projectId: set.projectId };
        if (np && !np.columns.some(c => c.id === ch.status)) s.status = defaultColumn(np.columns);
        this.queue('item', ch.id, { set: s });
      }
    }
    if (set.due === null) set.dueTime = null;
    this.queue('item', id, { set });
    this.edited();
  }

  deleteItem(id: string) {
    return this.track(() => this.deleteItemRaw(id));
  }

  private deleteItemRaw(id: string) {
    const subs = new Set(this.view().items.filter(i => i.parentId === id).map(i => i.id));
    this.st.pending = this.st.pending.filter(o => !(o.type === 'item' && subs.has(o.id)));
    this.queue('item', id, { delete: true });
    this.edited();
  }

  // ------------------------------------------------------------------ Rückgängig

  private writableView() {
    const { projects, items } = this.view();
    const m = new Map<string, Record<string, unknown>>();
    for (const p of projects) m.set(`project:${p.id}`, writableOf('project', p as unknown as Record<string, unknown>));
    for (const i of items) m.set(`item:${i.id}`, writableOf('item', i as unknown as Record<string, unknown>));
    return m;
  }

  /** Führt eine Nutzeränderung aus und meldet ihren Rückgängig-Schritt (Stand der geänderten Zeilen vorher). */
  private track<T>(fn: () => T): T {
    if (this.tracking || !this.onUndoable) return fn();
    this.tracking = true;
    let before: Map<string, Record<string, unknown>>;
    let r: T;
    try {
      before = this.writableView();
      r = fn();
    } finally { this.tracking = false; }
    const after = this.writableView();
    const rows: ProjectUndo['rows'] = [];
    const keys: string[] = [];
    for (const k of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(k), b = after.get(k);
      if (a && b) {
        const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(f => !sameJson(a[f], b[f]));
        if (!fields.length) continue;
        keys.push(`${k}:${fields.sort().join(',')}`);
      } else keys.push(`${k}:${a ? 'delete' : 'create'}`);
      const [type, id] = k.split(/:(.*)/s) as [Entity, string];
      rows.push({ type, id, before: a ?? null });
    }
    if (rows.length) this.onUndoable!({ rows, key: keys.sort().join('|'), at: this.now() });
    return r;
  }

  /**
   * Macht einen Rückgängig-Schritt rückgängig – als normale Änderungen in der Warteschlange (Server wie gewohnt):
   * neu angelegte Zeilen werden gelöscht, gelöschte wiederhergestellt (`restore`, gleiche ID; erst Projekte, dann
   * Aufgaben, dann Unteraufgaben), geänderte Felder auf den alten Wert gesetzt. Wird selbst nicht gemeldet.
   */
  undo(u: ProjectUndo) {
    const cur = this.writableView();
    const rank = (r: ProjectUndo['rows'][number]) => (r.type === 'project' ? 0 : r.before?.parentId ? 2 : 1);
    // Wiederherstellen und Ändern: Eltern zuerst
    for (const r of [...u.rows].filter(x => x.before).sort((a, b) => rank(a) - rank(b))) {
      const now = cur.get(`${r.type}:${r.id}`);
      const before = r.before!;
      if (!now) { this.queue(r.type, r.id, { set: { ...before }, restore: true }); continue; }
      const set: Record<string, unknown> = {};
      for (const f of new Set([...Object.keys(before), ...Object.keys(now)])) if (!sameJson(before[f], now[f])) set[f] = before[f] ?? null;
      if (Object.keys(set).length) this.queue(r.type, r.id, { set });
    }
    // Neu Angelegtes löschen: Kinder zuerst (gelöschte Projekte nehmen ihre Aufgaben ohnehin mit)
    const gone = u.rows.filter(x => !x.before && cur.has(`${x.type}:${x.id}`));
    for (const r of gone.filter(x => x.type === 'item')) {
      const subs = new Set(this.view().items.filter(i => i.parentId === r.id).map(i => i.id));
      this.st.pending = this.st.pending.filter(o => !(o.type === 'item' && subs.has(o.id)));
      this.queue('item', r.id, { delete: true });
    }
    for (const r of gone.filter(x => x.type === 'project')) {
      const items = new Set(this.view().items.filter(i => i.projectId === r.id).map(i => i.id));
      this.st.pending = this.st.pending.filter(o => !(o.type === 'item' && items.has(o.id)));
      this.queue('project', r.id, { delete: true });
    }
    this.edited();
  }

  /**
   * Import (Backup): alle Zeilen als Operationen mit `base: 0` (bestehende Zeilen werden feldweise überschrieben).
   * Reihenfolge: Projekte, Hauptaufgaben, Unteraufgaben.
   */
  importRows(projects: unknown[], items: unknown[]): { projects: number; items: number } {
    const isRow = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && !(x as { deleted?: unknown }).deleted;
    const ps = projects.filter(isRow), is = items.filter(isRow);
    const order = [...is.filter(i => !i.parentId), ...is.filter(i => !!i.parentId)];
    for (const p of ps) this.importOne('project', p);
    for (const i of order) this.importOne('item', i);
    this.edited();
    return { projects: ps.length, items: is.length };
  }

  private importOne(type: Entity, row: Record<string, unknown>) {
    const id = String(row.id);
    const set = writableOf(type, row);
    const list = this.st.pending;
    const i = list.findIndex(o => o.type === type && o.id === id);
    if (i >= 0) list.splice(i, 1);
    list.push({ type, id, base: 0, at: this.now(), set, rev: this.revSeq++ });
  }

  /** Alles für ein Backup (aktuelle Ansicht inkl. ausstehender Änderungen). */
  exportRows() {
    const { projects, items } = this.view();
    return { projects, items };
  }

  // ------------------------------------------------------------------ Abgleich

  private schedule(ms: number) {
    if (!this.client.loggedIn) return;
    if (this.timer) this.clearTimer(this.timer);
    const wait = Math.max(ms, this.retryAt - this.now());
    this.timer = this.setTimer(() => { this.timer = null; void this.sync(); }, Math.max(0, wait));
  }

  /** Stoppt geplante Versuche (Abmelden, Tests). */
  stop() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
  }

  private setStatus(s: ProjectSyncStatus, error: string | null = null) {
    this.status = s;
    this.error = error;
    this.changed(false);
  }

  /**
   * Abgleich jetzt (Hochladen, dann Abrufen). Läuft schon einer, folgt genau ein weiterer danach.
   * `force` = vom Nutzer bzw. Lebenszyklus ausgelöst (Start, Vordergrund, online): ignoriert die Wartezeit.
   */
  sync(force = false): Promise<void> {
    if (!this.client.loggedIn) return Promise.resolve();
    if (!force && this.retryAt > this.now()) { this.schedule(0); return Promise.resolve(); }
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      await this.load();
      this.setStatus('syncing');
      try {
        this.bind();
        await this.push();
        await this.pull();
        this.failures = 0;
        this.retryAt = 0;
        this.setStatus('synced', this.error);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) { this.setStatus('error', 'Sitzung abgelaufen – bitte neu anmelden.'); return; }
        this.failures++;
        const delay = backoffDelay(this.failures, this.backoffMin, this.backoffMax, this.random);
        this.retryAt = this.now() + delay;
        this.setStatus(e instanceof NetworkError ? 'offline' : 'error', e instanceof NetworkError ? null : errorText(e));
        this.schedule(delay);
      } finally {
        this.changed();
        this.running = null;
        if (this.again) { this.again = false; if (this.st.pending.length) this.schedule(0); }
      }
    })();
    return this.running;
  }

  /** Mit dem angemeldeten Server verbinden; bei einem anderen Server als zuvor alles als neu hochladen. */
  private bind() {
    const url = this.client.getState().serverUrl;
    if (this.st.server === url) return;
    if (this.st.server !== null) {
      const { projects, items } = this.view();
      const at = this.now();
      const parentsFirst = [...items.filter(i => !i.parentId), ...items.filter(i => !!i.parentId)];
      this.st.pending = [
        ...projects.map((p): PendingOp => ({ type: 'project', id: p.id, base: 0, at, set: writableOf('project', p as unknown as Record<string, unknown>), rev: this.revSeq++ })),
        ...parentsFirst.map((i): PendingOp => ({ type: 'item', id: i.id, base: 0, at, set: writableOf('item', i as unknown as Record<string, unknown>), rev: this.revSeq++ })),
      ];
    }
    this.st = { ...this.st, server: url, cursor: 0, pulled: false, projects: {}, items: {} };
  }

  private applyRow(type: Entity, row: Record<string, unknown> | null | undefined, id: string) {
    const M = (type === 'project' ? this.st.projects : this.st.items) as Record<string, Project | Item>;
    if (!row || row.deleted) { delete M[id]; return; }
    const cur = M[id];
    if (cur && typeof row.version === 'number' && row.version < cur.version) return;
    M[id] = row as unknown as Project | Item;
  }

  private async push() {
    let guard = 0;
    while (this.st.pending.length && guard++ < 50) {
      // Paket: ≤ 200 Operationen und ≤ ~400 KB
      const chunk: PendingOp[] = [];
      let bytes = 0;
      for (const op of this.st.pending) {
        const size = JSON.stringify(op.set ?? {}).length + 120;
        if (chunk.length >= MAX_OPS || (chunk.length && bytes + size > MAX_BYTES)) break;
        chunk.push({ ...op });
        bytes += size;
      }
      const ops = chunk.map(o => (o.delete ? { type: o.type, id: o.id, base: o.base, at: o.at, delete: true }
        : { type: o.type, id: o.id, base: o.base, at: o.at, set: o.set, ...(o.restore ? { restore: true } : {}) }));
      let res: { seq: number; results: BatchResult[] };
      for (const o of chunk) this.inflight.add(`${o.type}:${o.id}`);
      try {
        res = await this.client.request('POST', '/api/projects/batch', { ops });
      } catch (e) {
        this.inflight.clear();
        // 400 = kaputte Struktur einer Operation (ops[i]: …): diese verwerfen, Rest erneut versuchen
        const m = e instanceof ApiError && e.status === 400 ? /^ops\[(\d+)\]/.exec(e.message) : null;
        if (!m) throw e;
        const bad = chunk[Number(m[1])];
        this.error = `Änderung verworfen: ${(e as ApiError).message}`;
        this.st.pending = this.st.pending.filter(o => !(bad && o.type === bad.type && o.id === bad.id));
        continue;
      }
      this.inflight.clear();
      const errors: string[] = [];
      for (const r of res.results ?? []) {
        const sent = chunk.find(o => o.type === r.type && o.id === r.id);
        const k = this.st.pending.findIndex(o => o.type === r.type && o.id === r.id);
        this.applyRow(r.type, r.row, r.id);
        if (!sent || k < 0) continue;
        const op = this.st.pending[k];
        if (!r.ok) {
          // Regelverstoß: Serverstand übernehmen, eigene Änderung verwerfen
          errors.push(r.error ?? 'Änderung abgelehnt.');
          this.st.pending.splice(k, 1);
        } else if (op.rev === sent.rev) this.st.pending.splice(k, 1);
        else if (!op.delete || op.base === 0) this.st.pending[k] = { ...op, base: typeof r.row?.version === 'number' ? r.row.version : op.base };
      }
      // Ohne Ergebnis gebliebene Operationen nicht endlos wiederholen
      for (const o of chunk) if (!(res.results ?? []).some(r => r.type === o.type && r.id === o.id)) {
        this.st.pending = this.st.pending.filter(p => !(p.type === o.type && p.id === o.id && p.rev === o.rev));
      }
      if (errors.length) this.error = errors.slice(0, 3).join(' · ');
      this.changed();
    }
  }

  private async pull() {
    let since = this.st.cursor;
    let reset: { projects: Record<string, Project>; items: Record<string, Item> } | null = null;
    for (let guard = 0; guard < 1000; guard++) {
      const page = await this.client.request<ChangesPage>('GET', `/api/projects/changes?since=${since}&limit=${PAGE}`);
      if (page.reset && !reset) reset = { projects: {}, items: {} };
      if (reset) {
        for (const p of page.projects ?? []) if (!p.deleted) reset.projects[String(p.id)] = p as unknown as Project;
        for (const i of page.items ?? []) if (!i.deleted) reset.items[String(i.id)] = i as unknown as Item;
      } else {
        for (const p of page.projects ?? []) this.applyRow('project', p, String(p.id));
        for (const i of page.items ?? []) this.applyRow('item', i, String(i.id));
      }
      // Grabsteine: ausstehende Änderungen an gelöschten Zeilen verwerfen
      const gone = new Set([...(page.projects ?? []), ...(page.items ?? [])].filter(r => r.deleted).map(r => String(r.id)));
      // (außer Wiederherstellungen: die gelten gerade dem Grabstein)
      if (gone.size) this.st.pending = this.st.pending.filter(o => o.restore || !gone.has(o.id));
      since = typeof page.next === 'number' ? page.next : since;
      if (!page.more) break;
    }
    if (reset) { this.st.projects = reset.projects; this.st.items = reset.items; }
    this.st.cursor = since;
    this.st.pulled = true;
  }

  // ------------------------------------------------------------------ Verlauf

  log(id?: string, before?: number) {
    const q = new URLSearchParams({ limit: '50' });
    if (id) q.set('id', id);
    if (before) q.set('before', String(before));
    return this.client.request<{ entries: LogEntry[] }>('GET', `/api/projects/log?${q}`);
  }
}

export interface LogEntry {
  seq: number;
  entity: Entity;
  id: string;
  source: 'app' | 'claude' | 'shortcut' | string;
  actor?: string | null;
  at: string;
  diff: { op: 'create' | 'update' | 'delete'; fields?: Record<string, [unknown, unknown]> };
}
