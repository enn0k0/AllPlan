/**
 * Sync-Client für benannte Dokumente auf dem AllPlan-Server (`/api/docs/:name`).
 *
 * - Konto (Server-Adresse + Token) unter `allplan:account`, je Dokument der letzte mit dem Server abgestimmte
 *   Stand (`base`), dessen Version und ein dirty-Flag unter `allplan:sync:<name>` (alles in localStorage).
 * - Hochladen entprellt nach lokalen Änderungen; Abrufen beim Start, bei Rückkehr in den Vordergrund,
 *   regelmäßig und nach `online`. Bei 409 Drei-Wege-Zusammenführung und erneuter Versuch.
 * - Ob es etwas hochzuladen gibt, entscheidet ein inhaltlicher Vergleich mit `base` (`canonical`): Ein
 *   Neuplanen, das nichts ändert (oder nur die Reihenfolge), löst keinen Upload aus.
 * - Die Dokumente selbst werden nur über den Adapter gelesen und gesetzt – der Client kennt das Datenmodell nicht.
 */
import { canonical, mergeData, SERVER_OWNED_KEYS } from './merge';

export interface Account {
  serverUrl: string;
  token: string | null;
  /** Der Server hat das Token abgelehnt (401) – neu anmelden. */
  expired?: boolean;
}

export interface DocState<T = unknown> {
  version: number;
  base: T | null;
  dirty: boolean;
}

export interface DocAdapter<T = unknown> {
  /** Aktueller lokaler Stand. */
  get(): T;
  /** Neuen Stand übernehmen (die App plant dabei neu); gibt den tatsächlich gesetzten Stand zurück. */
  apply(d: T): T;
  /** Serverstand in die aktuelle Form bringen (z. B. Migration). */
  normalize?(d: unknown): T;
  merge?(base: T | null, local: T, remote: T): T;
  /** Gibt es lokal nichts Nennenswertes? Dann wird beim ersten Verbinden ohne Rückfrage der Serverstand übernommen. */
  isEmpty?(d: T): boolean;
}

export type SyncStatus = 'off' | 'synced' | 'syncing' | 'offline' | 'error';
export type FirstChoice = 'server' | 'local' | 'merge';

export interface PendingChoice {
  name: string;
  version: number;
  updatedAt: string | null;
}

export interface SyncState {
  serverUrl: string;
  loggedIn: boolean;
  expired: boolean;
  status: SyncStatus;
  message: string | null;
  lastSync: number | null;
  /** Dokumente, bei denen der Nutzer beim ersten Verbinden wählen muss. */
  pending: PendingChoice[];
}

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export const ACCOUNT_KEY = 'allplan:account';
export const docKey = (name: string) => `allplan:sync:${name}`;

// ------------------------------------------------------------------------------------------- Fehler

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly body?: unknown) {
    super(message);
  }
}
export class NetworkError extends Error {}

const NET_MSG = 'Server nicht erreichbar. Bitte Adresse und Internetverbindung prüfen.';

/** Verständliche Fehlermeldung für die Oberfläche. */
export function errorText(e: unknown): string {
  if (e instanceof NetworkError) return NET_MSG;
  if (e instanceof ApiError) {
    if (e.message) return e.message;
    return `Serverfehler (${e.status}).`;
  }
  return e instanceof Error && e.message ? e.message : 'Unbekannter Fehler.';
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Server-Adresse vereinheitlichen: https:// ergänzen, abschließende Schrägstriche und /api entfernen.
 * Unverschlüsseltes http:// nur für lokale Tests (localhost) – sonst gingen Passwort und Token im Klartext übers Netz.
 */
export function normalizeServerUrl(s: string): string {
  let t = s.trim();
  if (!t) throw new Error('Bitte die Server-Adresse eingeben.');
  if (!/^https?:\/\//i.test(t)) t = `https://${t}`;
  let u: URL;
  try { u = new URL(t); } catch { throw new Error('Die Server-Adresse ist ungültig.'); }
  if (u.username || u.password) throw new Error('Die Server-Adresse darf keine Zugangsdaten enthalten.');
  if (u.protocol === 'http:' && !LOCAL_HOSTS.has(u.hostname)) {
    throw new Error('Die Server-Adresse muss mit https:// beginnen (http:// nur für localhost).');
  }
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '').replace(/\/api$/, '');
}

const memoryStorage = (): StorageLike => {
  const m = new Map<string, string>();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: k => void m.delete(k) };
};

const defaultStorage = (): StorageLike => {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch { /* ignorieren */ }
  return memoryStorage();
};

// ------------------------------------------------------------------------------------------- Client

export interface SyncOptions {
  fetch?: typeof fetch;
  storage?: StorageLike;
  isOnline?: () => boolean;
  now?: () => number;
  debounceMs?: number;
  pollMs?: number;
  /** Wie oft bei 409 zusammengeführt und erneut gesendet wird. */
  maxRetries?: number;
}

interface Entry {
  adapter: DocAdapter;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface DocResponse {
  version: number;
  updatedAt: string | null;
  data: unknown;
}

export class SyncClient {
  private fetchFn: typeof fetch;
  private storage: StorageLike;
  private isOnline: () => boolean;
  private now: () => number;
  readonly debounceMs: number;
  readonly pollMs: number;
  private maxRetries: number;
  private docs = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private account: Account | null;
  private state: SyncState;
  /** Serverstände, die beim ersten Verbinden auf die Wahl des Nutzers warten. */
  private pendingData = new Map<string, DocResponse>();
  /** Weitere Abgleiche, die mit jedem syncNow mitlaufen (z. B. Projekte, siehe projects/store.ts). */
  private hooks = new Set<() => Promise<void> | void>();

  constructor(opts: SyncOptions = {}) {
    this.fetchFn = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.storage = opts.storage ?? defaultStorage();
    this.isOnline = opts.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.now = opts.now ?? Date.now;
    this.debounceMs = opts.debounceMs ?? 2000;
    this.pollMs = opts.pollMs ?? 60_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.account = this.readJson<Account>(ACCOUNT_KEY);
    this.state = {
      serverUrl: this.account?.serverUrl ?? '',
      loggedIn: !!this.account?.token,
      expired: !!this.account?.expired,
      status: this.account?.token ? 'synced' : this.account?.expired ? 'error' : 'off',
      message: this.account?.expired ? 'Sitzung abgelaufen – bitte neu anmelden.' : null,
      lastSync: null,
      pending: [],
    };
  }

  // ------------------------------------------------------------------ Speicher

  private readJson<T>(k: string): T | null {
    try {
      const raw = this.storage.getItem(k);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch { return null; }
  }
  private writeJson(k: string, v: unknown) {
    try { this.storage.setItem(k, JSON.stringify(v)); } catch { /* voll oder gesperrt: nur im Speicher */ }
  }
  private remove(k: string) {
    try { this.storage.removeItem(k); } catch { /* ignorieren */ }
  }

  getDocState(name: string): DocState | null {
    return this.readJson<DocState>(docKey(name));
  }
  private setDocState(name: string, s: DocState) {
    this.writeJson(docKey(name), s);
  }

  // ------------------------------------------------------------------ Zustand

  getState = (): SyncState => this.state;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  private set(p: Partial<SyncState>) {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l();
  }

  private setAccount(a: Account | null) {
    this.account = a;
    if (a) this.writeJson(ACCOUNT_KEY, a);
    else this.remove(ACCOUNT_KEY);
    this.set({ serverUrl: a?.serverUrl ?? '', loggedIn: !!a?.token, expired: !!a?.expired });
  }

  get loggedIn() { return !!this.account?.token; }

  // ------------------------------------------------------------------ HTTP

  async request<R>(method: string, path: string, body?: unknown, serverUrl?: string): Promise<R> {
    const base = serverUrl ?? this.account?.serverUrl;
    if (!base) throw new Error('Keine Server-Adresse eingetragen.');
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (!serverUrl && this.account?.token) headers.Authorization = `Bearer ${this.account.token}`;
    let res: Response;
    try {
      res = await this.fetchFn(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new NetworkError(NET_MSG);
    }
    let json: unknown = null;
    try { json = await res.json(); } catch { /* kein JSON */ }
    if (!res.ok) {
      const msg = (json as { error?: unknown } | null)?.error;
      const err = new ApiError(res.status, typeof msg === 'string' ? msg : '', json);
      if (res.status === 401 && !serverUrl) this.sessionLost();
      throw err;
    }
    return json as R;
  }

  /** 401 auf einer geschützten Route: Token verwerfen, neu anmelden lassen. */
  private sessionLost() {
    if (!this.account) return;
    for (const e of this.docs.values()) if (e.timer) { clearTimeout(e.timer); e.timer = null; }
    this.setAccount({ serverUrl: this.account.serverUrl, token: null, expired: true });
    this.set({ status: 'error', message: 'Sitzung abgelaufen – bitte neu anmelden.', pending: [] });
  }

  // ------------------------------------------------------------------ Konto

  register<T>(name: string, adapter: DocAdapter<T>) {
    this.docs.set(name, { adapter: adapter as DocAdapter, timer: null });
  }

  /** Anmelden und danach jedes Dokument zum ersten Mal abgleichen. */
  async login(serverUrl: string, password: string): Promise<void> {
    const url = normalizeServerUrl(serverUrl);
    if (!password) throw new Error('Bitte das Passwort eingeben.');
    const r = await this.request<{ token?: string }>('POST', '/api/login', { password }, url);
    if (!r?.token) throw new Error('Der Server hat kein Token geschickt.');
    // Anderer Server als zuvor: alte Abgleichsstände verwerfen
    if (this.account?.serverUrl && this.account.serverUrl !== url) for (const name of this.docs.keys()) this.remove(docKey(name));
    this.setAccount({ serverUrl: url, token: r.token });
    this.set({ status: 'synced', message: null });
    await this.syncNow();
  }

  /** Abmelden: Sitzung beenden, Token und Abgleichsstände löschen. Lokale Daten bleiben. */
  async logout(): Promise<void> {
    if (this.account?.token) {
      try { await this.request('POST', '/api/logout', {}); } catch { /* egal – lokal trotzdem abmelden */ }
    }
    for (const [name, e] of this.docs) {
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
      this.remove(docKey(name));
    }
    this.pendingData.clear();
    const url = this.account?.serverUrl;
    this.setAccount(url ? { serverUrl: url, token: null } : null);
    this.set({ status: 'off', message: null, pending: [] });
  }

  // ------------------------------------------------------------------ Abgleich

  /** Führt Abgleichsschritte nacheinander aus (nie zwei Anfragen eines Dokuments gleichzeitig). */
  private enqueue<R>(fn: () => Promise<R>): Promise<R> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private adapter(name: string) {
    const e = this.docs.get(name);
    if (!e) throw new Error(`Unbekanntes Dokument: ${name}`);
    return e.adapter;
  }

  private norm(name: string, d: unknown) {
    const a = this.adapter(name);
    return a.normalize ? a.normalize(d) : d;
  }

  private isDirty(name: string, st: DocState) {
    return canonical(this.adapter(name).get()) !== canonical(st.base);
  }

  /** Nach jeder lokalen Änderung aufrufen: merkt sich, ob es etwas hochzuladen gibt, und lädt entprellt hoch. */
  localChanged(name: string) {
    const e = this.docs.get(name);
    if (!e || !this.loggedIn) return;
    const st = this.getDocState(name);
    if (!st) return; // noch nicht verbunden (erstes Verbinden steht aus)
    const dirty = this.isDirty(name, st);
    if (dirty !== st.dirty) this.setDocState(name, { ...st, dirty });
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    if (!dirty) {
      if (this.state.status === 'syncing' || this.state.status === 'offline') this.refreshStatus();
      return;
    }
    if (!this.isOnline()) { this.set({ status: 'offline', message: null }); return; }
    this.set({ status: 'syncing', message: null });
    e.timer = setTimeout(() => {
      e.timer = null;
      void this.push(name).catch(() => undefined);
    }, this.debounceMs);
  }

  private refreshStatus() {
    if (!this.loggedIn) return;
    const anyDirty = [...this.docs.keys()].some(n => this.getDocState(n)?.dirty);
    if (anyDirty && !this.isOnline()) this.set({ status: 'offline', message: null });
    else if (!anyDirty) this.set({ status: 'synced', message: null });
  }

  /** Wie `run`, aber Fehler landen im Status statt beim Aufrufer. */
  private async guarded(fn: () => Promise<void>): Promise<void> {
    if (!this.loggedIn) return;
    if (!this.isOnline()) {
      const anyDirty = [...this.docs.keys()].some(n => this.getDocState(n)?.dirty);
      this.set({ status: anyDirty ? 'offline' : this.state.status === 'error' ? 'error' : 'offline', message: null });
      return;
    }
    this.set({ status: 'syncing' });
    try {
      await fn();
      if (this.loggedIn) {
        this.set({ status: this.state.pending.length ? 'error' : 'synced', lastSync: this.now(),
          message: this.state.pending.length ? 'Bitte auswählen, wie die Daten zusammengeführt werden sollen.' : null });
      }
    } catch (e) {
      if (e instanceof NetworkError) this.set({ status: 'offline', message: null });
      else if (this.loggedIn || !(e instanceof ApiError && e.status === 401)) this.set({ status: 'error', message: errorText(e) });
      throw e;
    }
  }

  /** Zusätzlichen Abgleich anhängen, der bei jedem syncNow (Start, Vordergrund, online, regelmäßig) mitläuft. */
  addSyncHook(fn: () => Promise<void> | void) {
    this.hooks.add(fn);
    return () => { this.hooks.delete(fn); };
  }

  /** Alles abgleichen: Ungespeichertes hochladen, sonst neuen Serverstand abrufen. */
  syncNow(): Promise<void> {
    const docs = this.enqueue(() => this.guarded(async () => {
      for (const name of this.docs.keys()) {
        if (!this.loggedIn) return;
        await this.syncDoc(name);
      }
    })).catch(() => undefined);
    // Zusatz-Abgleiche laufen unabhängig (eigene Fehlerbehandlung, eigener Status)
    if (this.loggedIn) for (const h of this.hooks) { try { void Promise.resolve(h()).catch(() => undefined); } catch { /* ignorieren */ } }
    return docs;
  }

  /** Nur hochladen (entprellter Aufruf). */
  push(name: string): Promise<void> {
    return this.enqueue(() => this.guarded(async () => {
      const st = this.getDocState(name);
      if (!st) await this.firstConnect(name);
      else await this.upload(name, st);
    }));
  }

  /** Nur ein Dokument abrufen (z. B. nach dem Apple-Abgleich). */
  pull(name: string): Promise<void> {
    return this.enqueue(() => this.guarded(() => this.syncDoc(name)));
  }

  private async syncDoc(name: string) {
    const st = this.getDocState(name);
    if (!st) return this.firstConnect(name);
    if (st.dirty || this.isDirty(name, st)) {
      // Erst hochladen; ein 409 führt dabei ohnehin den neuesten Serverstand zusammen
      return this.upload(name, { ...st, dirty: true });
    }
    const res = await this.request<DocResponse>('GET', `/api/docs/${encodeURIComponent(name)}`);
    if (res.version === st.version && res.data !== null) return;
    await this.integrate(name, st, res);
  }

  /** Serverstand übernehmen bzw. mit lokalen Änderungen zusammenführen; danach ggf. hochladen. */
  private async integrate(name: string, st: DocState, res: DocResponse) {
    const a = this.adapter(name);
    if (res.data === null || res.data === undefined) {
      // Server hat (wieder) keine Daten: lokalen Stand hochladen
      const next = { version: res.version, base: null, dirty: true };
      this.setDocState(name, next);
      return this.upload(name, next);
    }
    const remote = this.norm(name, res.data);
    const local = a.get();
    const dirty = canonical(local) !== canonical(st.base);
    const merged = dirty ? (a.merge ?? mergeData)(st.base, local, remote) : remote;
    const applied = a.apply(merged);
    const next: DocState = { version: res.version, base: remote, dirty: canonical(applied) !== canonical(remote) };
    this.setDocState(name, next);
    // Auch das Neuplanen nach dem Übernehmen kann den Stand ändern – dann einmal hochladen (idempotent)
    if (next.dirty) await this.upload(name, next);
  }

  private async upload(name: string, st: DocState, attempt = 0): Promise<void> {
    const a = this.adapter(name);
    const local = a.get();
    if (canonical(local) === canonical(st.base)) {
      if (st.dirty) this.setDocState(name, { ...st, dirty: false });
      return;
    }
    if (!st.dirty) this.setDocState(name, { ...st, dirty: true });
    try {
      const r = await this.request<{ version: number }>('PUT', `/api/docs/${encodeURIComponent(name)}`, { baseVersion: st.version, data: local });
      const cur = a.get();
      const next: DocState = { version: r.version, base: local, dirty: canonical(cur) !== canonical(local) };
      this.setDocState(name, next);
      // Während des Hochladens weiter geändert? Dann entprellt erneut
      if (next.dirty) this.localChanged(name);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      if (attempt >= this.maxRetries) throw new Error('Versionskonflikt – bitte später erneut synchronisieren.');
      const body = (e.body ?? {}) as Partial<DocResponse>;
      let res: DocResponse;
      if (typeof body.version === 'number' && 'data' in body) res = { version: body.version, updatedAt: null, data: body.data ?? null };
      else res = await this.request<DocResponse>('GET', `/api/docs/${encodeURIComponent(name)}`);
      const remote = res.data == null ? null : this.norm(name, res.data);
      const merged = remote === null ? a.get() : (a.merge ?? mergeData)(st.base, a.get(), remote);
      a.apply(merged);
      const next: DocState = { version: res.version, base: remote, dirty: true };
      this.setDocState(name, next);
      return this.upload(name, next, attempt + 1);
    }
  }

  // ------------------------------------------------------------------ Erstes Verbinden

  private async firstConnect(name: string) {
    const a = this.adapter(name);
    const res = await this.request<DocResponse>('GET', `/api/docs/${encodeURIComponent(name)}`);
    if (res.data === null || res.data === undefined) {
      // Server leer: lokale Daten hochladen
      const st = { version: res.version, base: null, dirty: true };
      this.setDocState(name, st);
      return this.upload(name, st);
    }
    const remote = this.norm(name, res.data);
    const local = a.get();
    if ((a.isEmpty && a.isEmpty(local)) || canonical(local) === canonical(remote)) {
      const applied = a.apply(remote);
      const st = { version: res.version, base: remote, dirty: canonical(applied) !== canonical(remote) };
      this.setDocState(name, st);
      if (st.dirty) await this.upload(name, st);
      return;
    }
    // Beide Seiten haben Daten: den Nutzer fragen
    this.pendingData.set(name, res);
    if (!this.state.pending.some(p => p.name === name)) {
      this.set({ pending: [...this.state.pending, { name, version: res.version, updatedAt: res.updatedAt }] });
    }
  }

  /** Antwort auf die Frage beim ersten Verbinden. */
  resolveFirst(name: string, choice: FirstChoice): Promise<void> {
    return this.enqueue(() => this.guarded(async () => {
      const res = this.pendingData.get(name);
      if (!res) return;
      const a = this.adapter(name);
      const remote = this.norm(name, res.data);
      this.pendingData.delete(name);
      this.set({ pending: this.state.pending.filter(p => p.name !== name) });
      if (choice === 'server') {
        const applied = a.apply(remote);
        const st = { version: res.version, base: remote, dirty: canonical(applied) !== canonical(remote) };
        this.setDocState(name, st);
        if (st.dirty) await this.upload(name, st);
        return;
      }
      let next: unknown;
      if (choice === 'merge') next = (a.merge ?? mergeData)(null, a.get(), remote);
      else {
        // Lokal überschreibt den Server – außer den Teilen, die dem Server gehören (z. B. external)
        next = mergeServerOwned(a.get(), remote);
      }
      a.apply(next);
      const st = { version: res.version, base: remote, dirty: true };
      this.setDocState(name, st);
      await this.upload(name, st);
    }));
  }

  // ------------------------------------------------------------------ Lebenszyklus

  /** Abrufen beim Start, bei Rückkehr in den Vordergrund, regelmäßig und nach `online`. Gibt `stop` zurück. */
  start(win: Window = window): () => void {
    const doc = win.document;
    const visible = () => !doc || doc.visibilityState !== 'hidden';
    const onVis = () => { if (visible()) void this.syncNow(); };
    const onOnline = () => void this.syncNow();
    const onOffline = () => { if (this.loggedIn) this.set({ status: 'offline', message: null }); };
    doc?.addEventListener('visibilitychange', onVis);
    win.addEventListener('online', onOnline);
    win.addEventListener('offline', onOffline);
    const h = setInterval(() => { if (visible()) void this.syncNow(); }, this.pollMs);
    void this.syncNow();
    return () => {
      doc?.removeEventListener('visibilitychange', onVis);
      win.removeEventListener('online', onOnline);
      win.removeEventListener('offline', onOffline);
      clearInterval(h);
      for (const e of this.docs.values()) if (e.timer) { clearTimeout(e.timer); e.timer = null; }
    };
  }

  // ------------------------------------------------------------------ Zugriffs-Tokens

  listTokens() {
    return this.request<TokenList>('GET', '/api/tokens');
  }
  createToken(name: string, scopes: TokenScope[]) {
    return this.request<TokenInfo & { token: string }>('POST', '/api/tokens', { name, scopes });
  }
  revokeToken(id: string) {
    return this.request<{ ok: boolean }>('POST', `/api/tokens/${encodeURIComponent(id)}/revoke`, {});
  }
  deleteToken(id: string) {
    return this.request<{ ok: boolean }>('POST', `/api/tokens/${encodeURIComponent(id)}/delete`, {});
  }

  // ------------------------------------------------------------------ Apple Kalender

  appleStatus() {
    return this.request<AppleStatus>('GET', '/api/apple/status');
  }

  appleSettings(p: { enabled?: boolean; mode?: AppleMode; read?: string[] }) {
    return this.request<unknown>('POST', '/api/apple/settings', p);
  }

  /** Abgleich mit Apple auslösen und danach sofort die Dokumente neu abrufen. */
  async appleSync(): Promise<AppleSummary> {
    const r = await this.request<AppleSummary>('POST', '/api/apple/sync', {});
    await this.syncNow();
    return r;
  }
}

/** Lokaler Stand, aber die vom Server verwalteten Schlüssel (z. B. `external`) vom Server. */
function mergeServerOwned(local: unknown, remote: unknown): unknown {
  if (typeof local !== 'object' || local === null || typeof remote !== 'object' || remote === null) return local;
  const out = { ...(local as Record<string, unknown>) };
  const r = remote as Record<string, unknown>;
  for (const k of SERVER_OWNED_KEYS) {
    if (k in r) out[k] = r[k];
    else delete out[k];
  }
  return out;
}

// ------------------------------------------------------------------------------------------- Apple-Typen

export type AppleMode = 'auto' | 'manual';

export interface AppleCalendar {
  id: string;
  name: string;
  color?: string | null;
  read: boolean;
  /** (optional, heutiger Server) */
  components?: string[];
  isAllPlan?: boolean;
}

export interface AppleStatus {
  configured: boolean;
  enabled: boolean;
  mode: AppleMode;
  lastSync: string | null;
  lastError: string | null;
  progress?: { done: number; total: number } | null;
  calendars: AppleCalendar[];
}

export interface AppleSummary {
  ok?: boolean;
  error?: string;
  /** true, wenn der Lauf nichts getan hat (Grund in `message` bzw. bei `ok: false` in `error`). */
  skipped?: boolean | string;
  message?: string;
  progress?: { done: number; total: number } | null;
  created?: number;
  updated?: number;
  deleted?: number;
  movedFromApple?: number;
  deletedInApple?: number;
  externalEvents?: number;
  pending?: number;
  [k: string]: unknown;
}

/** Fortschritt eines auf mehrere Läufe verteilten Abgleichs als Text, z. B. „läuft noch 220 von 340“. */
export function appleProgressText(p: AppleStatus['progress']): string | null {
  if (!p || typeof p !== 'object') return null;
  const total = Number((p as { total?: unknown }).total);
  const rem = (p as { remaining?: unknown }).remaining;
  const remaining = typeof rem === 'number' ? rem : total - Number((p as { done?: unknown }).done ?? 0);
  if (!Number.isFinite(total) || !Number.isFinite(remaining) || total <= 0) return 'läuft …';
  return `läuft noch ${remaining} von ${total}`;
}

/** Ergebnis von `POST /api/apple/sync` als kurzer Text für die Oberfläche. */
export function appleSummaryText(r: AppleSummary): { err: boolean; text: string } {
  if (r.ok === false) return { err: true, text: r.error || 'Abgleich fehlgeschlagen.' };
  if (r.skipped) {
    const why = typeof r.skipped === 'string' ? r.skipped : r.message || r.error;
    return { err: false, text: why || 'Abgleich übersprungen.' };
  }
  const parts: string[] = [];
  const n = (k: keyof AppleSummary, label: string) => { const v = r[k]; if (typeof v === 'number' && v > 0) parts.push(`${v} ${label}`); };
  n('created', 'neu'); n('updated', 'geändert'); n('deleted', 'entfernt'); n('moved', 'in anderen Kalender verschoben'); n('movedFromApple', 'in Apple verschoben'); n('externalEvents', 'Termine gelesen');
  const prog = appleProgressText(r.progress);
  const more = (typeof r.pending === 'number' && r.pending > 0) || prog ? ' Der Rest folgt beim nächsten Abgleich.' : '';
  // Kalender, die das Schreiben abgelehnt haben (403): Hinweis aus der Zusammenfassung des Servers anzeigen
  const denied = Array.isArray(r.warnings) ? (r.warnings as unknown[]).filter((w): w is string => typeof w === 'string' && w.includes('(403)')) : [];
  return { err: false, text: `Abgleich fertig${parts.length ? `: ${parts.join(', ')}` : ''}.${more}${denied.length ? ` ${[...new Set(denied)].join(' ')}` : ''}` };
}

// ------------------------------------------------------------------------------------------- Tokens

export type TokenScope = 'projects:read' | 'projects:write' | 'reminders';

export interface TokenInfo {
  id: string;
  name: string;
  kind: 'api' | 'oauth';
  scopes: TokenScope[];
  prefix: string;
  clientId?: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
}

export interface TokenList {
  tokens: TokenInfo[];
  scopes?: string[];
  mcpUrl?: string;
  remindersUrl?: string;
}
