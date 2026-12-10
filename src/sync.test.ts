import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY, appleProgressText, appleSummaryText, docKey, normalizeServerUrl, StorageLike, SyncClient } from './sync';

/* ------------------------------------------------------------ Fake-Server (kein echtes Netz) */

interface Doc { version: number; updatedAt: string | null; data: Record<string, unknown> | null }

function fakeServer() {
  const s = {
    password: 'geheim',
    tokens: new Set<string>(),
    docs: new Map<string, Doc>(),
    online: true,
    calls: [] as { method: string; path: string; body?: unknown }[],
    apple: { configured: true, enabled: false, mode: 'auto', lastSync: null, lastError: null, calendars: [] as unknown[] },
    /** Simuliert einen Apple-Abgleich: Server ändert das Dokument selbst. */
    serverEdit(name: string, fn: (d: Record<string, unknown>) => Record<string, unknown>) {
      const d = s.docs.get(name)!;
      s.docs.set(name, { version: d.version + 1, updatedAt: 'now', data: fn(structuredClone(d.data!)) });
    },
    puts: () => s.calls.filter(c => c.method === 'PUT').length,
  };
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (!s.online) throw new TypeError('Failed to fetch');
    const u = new URL(String(url));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    s.calls.push({ method, path: u.pathname, body });
    if (u.pathname === '/api/login') {
      if (body?.password !== s.password) return res(401, { error: 'Falsches Passwort.' });
      const t = `tok${s.tokens.size + 1}`;
      s.tokens.add(t);
      return res(200, { token: t });
    }
    const auth = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
    if (!auth || !s.tokens.has(auth)) return res(401, { error: 'Nicht angemeldet.' });
    if (u.pathname === '/api/logout') { s.tokens.delete(auth); return res(200, { ok: true }); }
    const m = u.pathname.match(/^\/api\/docs\/(\w+)$/);
    if (m) {
      const cur = s.docs.get(m[1]) ?? { version: 0, updatedAt: null, data: null };
      if (method === 'GET') return res(200, cur);
      if (body.baseVersion !== cur.version) return res(409, { error: 'Versionskonflikt', version: cur.version, data: cur.data });
      const data = { ...body.data };
      if (cur.data?.external) data.external = cur.data.external; else delete data.external;
      s.docs.set(m[1], { version: cur.version + 1, updatedAt: 'now', data });
      return res(200, { version: cur.version + 1 });
    }
    if (u.pathname === '/api/apple/status') return res(200, s.apple);
    if (u.pathname === '/api/apple/settings') { Object.assign(s.apple, body); return res(200, s.apple); }
    if (u.pathname === '/api/apple/sync') {
      s.serverEdit('planner', d => ({ ...d, external: [{ id: 'ext1', title: 'Apple-Termin' }] }));
      return res(200, { ok: true, externalEvents: 1 });
    }
    return res(404, { error: 'Nicht gefunden.' });
  });
  return { s, fetchFn };
}

const memStorage = (): StorageLike & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: k => void map.delete(k) };
};

type D = Record<string, any>;
const block = (id: string, p: D = {}) => ({ id, date: '2026-12-09', start: 600, end: 660, status: 'planned', source: { type: 'goal', id: 'g1' }, ...p });
const sample = (): D => ({ version: 1, goals: [{ id: 'g1', title: 'Sport', target: 3 }], tasks: [], blocks: [block('b1'), block('b2', { date: '2026-12-10' })], settings: { buffer: 15 } });

/** Lokale „App“: hält den Stand; apply plant neu (hier: Blöcke umsortieren – inhaltlich gleich). */
function makeApp(initial: D) {
  const app = { data: initial, applies: 0 };
  const adapter = {
    get: () => app.data,
    apply: (d: D) => { app.applies++; app.data = { ...d, blocks: [...(d.blocks ?? [])].reverse() }; return app.data; },
    isEmpty: (d: D) => !d.goals?.length && !d.tasks?.length && !d.blocks?.length,
  };
  return { app, adapter };
}

function setup(initial: D = sample(), storage = memStorage()) {
  const srv = fakeServer();
  let online = true;
  const client = new SyncClient({ fetch: srv.fetchFn as unknown as typeof fetch, storage, isOnline: () => online, debounceMs: 2000 });
  const { app, adapter } = makeApp(initial);
  client.register('planner', adapter);
  const change = (fn: (d: D) => D) => { app.data = fn(app.data); client.localChanged('planner'); };
  const setOnline = (v: boolean) => { online = v; srv.s.online = v; };
  return { srv: srv.s, fetchFn: srv.fetchFn, client, app, storage, change, setOnline };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('SyncClient', () => {
  it('normalisiert die Server-Adresse', () => {
    expect(normalizeServerUrl(' allplan.example.workers.dev/ ')).toBe('https://allplan.example.workers.dev');
    expect(normalizeServerUrl('http://localhost:8787/api/')).toBe('http://localhost:8787');
    expect(() => normalizeServerUrl('')).toThrow(/Server-Adresse/);
    expect(() => normalizeServerUrl('http://')).toThrow(/ungültig/);
    expect(normalizeServerUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    // kein Klartext-Passwort über das Netz und keine Zugangsdaten in der Adresse
    expect(() => normalizeServerUrl('http://allplan.example.workers.dev')).toThrow(/https/);
    expect(() => normalizeServerUrl('https://a:b@allplan.example.workers.dev')).toThrow(/Zugangsdaten/);
  });

  it('Login mit falschem Passwort zeigt die Meldung des Servers und speichert nichts', async () => {
    const t = setup();
    await expect(t.client.login('https://api.test', 'falsch')).rejects.toThrow('Falsches Passwort.');
    expect(t.client.getState().loggedIn).toBe(false);
    expect(t.storage.map.has(ACCOUNT_KEY)).toBe(false);
  });

  it('Login bei nicht erreichbarem Server: verständliche Meldung', async () => {
    const t = setup();
    t.srv.online = false;
    await expect(t.client.login('https://api.test', 'geheim')).rejects.toThrow(/Server nicht erreichbar/);
  });

  it('erstes Verbinden mit leerem Server lädt die lokalen Daten hoch', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    expect(t.srv.docs.get('planner')!.version).toBe(1);
    expect(t.srv.docs.get('planner')!.data!.goals).toEqual(sample().goals);
    expect(JSON.parse(t.storage.map.get(ACCOUNT_KEY)!)).toMatchObject({ serverUrl: 'https://api.test', token: 'tok1' });
    expect(JSON.parse(t.storage.map.get(docKey('planner'))!)).toMatchObject({ version: 1, dirty: false });
    expect(t.client.getState().status).toBe('synced');
  });

  it('erstes Verbinden: lokal leer → Serverstand ohne Rückfrage', async () => {
    const t = setup({ version: 1, goals: [], tasks: [], blocks: [], settings: {} });
    t.srv.docs.set('planner', { version: 4, updatedAt: 'x', data: sample() });
    await t.client.login('https://api.test', 'geheim');
    expect(t.app.data.goals).toEqual(sample().goals);
    expect(t.srv.puts()).toBe(0); // reines Umsortieren beim Neuplanen löst keinen Upload aus
    expect(t.client.getState().pending).toEqual([]);
  });

  it('erstes Verbinden: beide haben Daten → Rückfrage; die drei Antworten', async () => {
    for (const choice of ['server', 'local', 'merge'] as const) {
      const t = setup({ ...sample(), goals: [{ id: 'g9', title: 'Lokal' }] });
      t.srv.docs.set('planner', { version: 4, updatedAt: 'x', data: { ...sample(), external: [{ id: 'e1' }] } });
      await t.client.login('https://api.test', 'geheim');
      expect(t.client.getState().pending.map(p => p.name)).toEqual(['planner']);
      expect(t.client.getState().status).toBe('error');
      await t.client.resolveFirst('planner', choice);
      const ids = t.app.data.goals.map((g: D) => g.id).sort();
      expect(ids).toEqual(choice === 'server' ? ['g1'] : choice === 'local' ? ['g9'] : ['g1', 'g9']);
      expect(t.app.data.external).toEqual([{ id: 'e1' }]);
      expect((t.srv.docs.get('planner')!.data!.goals as D[]).map(g => g.id).sort()).toEqual(ids);
      expect(t.client.getState()).toMatchObject({ status: 'synced', pending: [] });
    }
  });

  it('lädt lokale Änderungen entprellt hoch – nicht bei reinem Neuplanen', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    const before = t.srv.puts();
    // Neuplanen ohne inhaltliche Änderung (nur Reihenfolge) → kein Upload
    t.change(d => ({ ...d, blocks: [...d.blocks].reverse() }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.srv.puts()).toBe(before);
    // Drei schnelle Änderungen → ein Upload nach ~2 s
    t.change(d => ({ ...d, goals: [{ ...d.goals[0], title: 'A' }] }));
    t.change(d => ({ ...d, goals: [{ ...d.goals[0], title: 'B' }] }));
    await vi.advanceTimersByTimeAsync(1000);
    t.change(d => ({ ...d, goals: [{ ...d.goals[0], title: 'C' }] }));
    expect(t.client.getState().status).toBe('syncing');
    await vi.advanceTimersByTimeAsync(1999);
    expect(t.srv.puts()).toBe(before);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.srv.puts()).toBe(before + 1);
    expect((t.srv.docs.get('planner')!.data!.goals as D[])[0].title).toBe('C');
    expect(t.client.getState().status).toBe('synced');
  });

  it('Rückgängig ist eine normale lokale Änderung; zurück auf den Serverstand → kein Upload', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    const before = t.srv.puts();
    const orig = t.app.data;
    t.change(d => ({ ...d, goals: [] }));
    t.change(() => orig); // Undo vor dem Hochladen
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.srv.puts()).toBe(before);
    t.change(d => ({ ...d, goals: [] }));
    await vi.advanceTimersByTimeAsync(2100);
    t.change(() => orig); // Undo nach dem Hochladen → wird ebenfalls synchronisiert
    await vi.advanceTimersByTimeAsync(2100);
    expect(t.srv.puts()).toBe(before + 2);
    expect(t.srv.docs.get('planner')!.data!.goals).toEqual(sample().goals);
  });

  it('ruft neue Serverstände ab und übernimmt sie (ohne Upload-Schleife)', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    t.srv.serverEdit('planner', d => ({ ...d, blocks: [block('b1', { start: 900, end: 960, locked: true }), (d.blocks as D[])[1]], external: [{ id: 'x' }] }));
    const puts = t.srv.puts();
    await t.client.syncNow();
    expect(t.app.data.blocks.find((b: D) => b.id === 'b1')).toMatchObject({ start: 900, locked: true });
    expect(t.app.data.external).toEqual([{ id: 'x' }]);
    await t.client.syncNow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.srv.puts()).toBe(puts);
    // gleiche Version → nichts übernehmen
    const applies = t.app.applies;
    await t.client.syncNow();
    expect(t.app.applies).toBe(applies);
  });

  it('Neuplanen nach dem Abrufen, das den Stand ändert, wird genau einmal hochgeladen', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    // App „plant“ beim Übernehmen einen zusätzlichen Block ein (idempotent)
    const adapterApply = (d: D) => ({ ...d, blocks: d.blocks.some((b: D) => b.id === 'neu') ? d.blocks : [...d.blocks, block('neu')] });
    t.client.register('planner', { get: () => t.app.data, apply: (d: D) => (t.app.data = adapterApply(d)) });
    t.srv.serverEdit('planner', d => ({ ...d, settings: { buffer: 30 } }));
    const puts = t.srv.puts();
    await t.client.syncNow();
    expect(t.srv.puts()).toBe(puts + 1);
    await t.client.syncNow();
    await t.client.syncNow();
    expect(t.srv.puts()).toBe(puts + 1);
    expect((t.srv.docs.get('planner')!.data!.blocks as D[]).map(b => b.id)).toContain('neu');
  });

  it('409: führt zusammen (Apple-Verschiebung + lokale Zieländerung) und sendet erneut', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    // Server (Apple) verschiebt b1, gleichzeitig ändert der Nutzer lokal das Ziel
    t.srv.serverEdit('planner', d => ({ ...d, blocks: [block('b1', { start: 900, end: 960, locked: true }), (d.blocks as D[])[1]] }));
    t.change(d => ({ ...d, goals: [{ ...d.goals[0], title: 'Laufen' }] }));
    await vi.advanceTimersByTimeAsync(2100);
    const statuses = await Promise.all(t.fetchFn.mock.results.map(r => (r.value as Promise<Response>).then(x => x.status, () => 0)));
    expect(statuses).toContain(409);
    const srvDoc = t.srv.docs.get('planner')!;
    expect(srvDoc.version).toBe(3);
    expect((srvDoc.data!.goals as D[])[0].title).toBe('Laufen');
    expect((srvDoc.data!.blocks as D[]).find(b => b.id === 'b1')).toMatchObject({ start: 900, locked: true });
    expect(t.app.data.blocks.find((b: D) => b.id === 'b1')).toMatchObject({ start: 900, locked: true });
    expect(t.app.data.goals[0].title).toBe('Laufen');
    expect(t.client.getState().status).toBe('synced');
  });

  it('offline: Änderungen bleiben lokal (dirty) und gehen raus, sobald wieder Netz da ist', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    const puts = t.srv.puts();
    t.setOnline(false);
    t.change(d => ({ ...d, tasks: [{ id: 't1', title: 'Offline' }] }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.client.getState().status).toBe('offline');
    expect(JSON.parse(t.storage.map.get(docKey('planner'))!).dirty).toBe(true);
    await t.client.syncNow();
    expect(t.client.getState().status).toBe('offline');

    // Netz fällt erst während der Anfrage weg (navigator.onLine meldet noch online)
    t.srv.online = false;
    await t.client.syncNow();
    expect(t.client.getState().status).toBe('offline');

    t.setOnline(true);
    await t.client.syncNow(); // wie nach dem `online`-Ereignis
    expect(t.srv.puts()).toBe(puts + 1);
    expect(t.srv.docs.get('planner')!.data!.tasks).toEqual([{ id: 't1', title: 'Offline' }]);
    expect(JSON.parse(t.storage.map.get(docKey('planner'))!).dirty).toBe(false);
    expect(t.client.getState().status).toBe('synced');
  });

  it('dirty überlebt einen Neustart der App', async () => {
    const storage = memStorage();
    const t = setup(sample(), storage);
    await t.client.login('https://api.test', 'geheim');
    t.setOnline(false);
    t.change(d => ({ ...d, tasks: [{ id: 't1', title: 'Offline' }] }));
    // neuer Client mit demselben Speicher und demselben Server
    const { app, adapter } = makeApp(t.app.data);
    const c2 = new SyncClient({ fetch: t.fetchFn as unknown as typeof fetch, storage, isOnline: () => true });
    c2.register('planner', adapter);
    t.srv.online = true;
    expect(c2.getState().loggedIn).toBe(true);
    await c2.syncNow();
    expect(t.srv.docs.get('planner')!.data!.tasks).toEqual(app.data.tasks);
  });

  it('401: Token verwerfen, neu anmelden lassen', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    t.srv.tokens.clear(); // Sitzung serverseitig abgelaufen
    await t.client.syncNow();
    expect(t.client.getState()).toMatchObject({ loggedIn: false, expired: true, status: 'error', serverUrl: 'https://api.test' });
    expect(t.client.getState().message).toMatch(/neu anmelden/);
    expect(JSON.parse(t.storage.map.get(ACCOUNT_KEY)!).token).toBeNull();
    // Änderungen danach werden nicht hochgeladen, bleiben aber lokal
    t.change(d => ({ ...d, tasks: [{ id: 't2', title: 'x' }] }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.srv.calls.at(-1)!.method).toBe('GET');
    // erneut anmelden → lokale Änderungen werden zusammengeführt und hochgeladen
    await t.client.login('https://api.test', 'geheim');
    expect(t.client.getState()).toMatchObject({ loggedIn: true, expired: false, status: 'synced' });
    expect(t.srv.docs.get('planner')!.data!.tasks).toEqual([{ id: 't2', title: 'x' }]);
  });

  it('Abmelden löscht Token und Abgleichsstand, lokale Daten bleiben', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    await t.client.logout();
    expect(t.srv.tokens.size).toBe(0);
    expect(t.client.getState()).toMatchObject({ loggedIn: false, status: 'off', serverUrl: 'https://api.test' });
    expect(t.storage.map.has(docKey('planner'))).toBe(false);
    expect(t.app.data.goals).toEqual(sample().goals);
  });

  it('Apple: Einstellungen und Abgleich, danach sofort neu abrufen', async () => {
    const t = setup();
    await t.client.login('https://api.test', 'geheim');
    await t.client.appleSettings({ enabled: true, mode: 'manual', read: ['cal1'] });
    expect(await t.client.appleStatus()).toMatchObject({ enabled: true, mode: 'manual' });
    const r = await t.client.appleSync();
    expect(r.ok).toBe(true);
    expect(t.app.data.external).toEqual([{ id: 'ext1', title: 'Apple-Termin' }]);
  });
});

describe('Apple-Texte', () => {
  it('Zusammenfassung: Fehler, übersprungen (boolean + Grund), Erfolg, Fortschritt', () => {
    expect(appleSummaryText({ ok: false, skipped: true, error: 'Apple-Abgleich ist ausgeschaltet.' }))
      .toEqual({ err: true, text: 'Apple-Abgleich ist ausgeschaltet.' });
    expect(appleSummaryText({ ok: true, skipped: true, message: 'Ein Abgleich läuft bereits.' }))
      .toEqual({ err: false, text: 'Ein Abgleich läuft bereits.' });
    expect(appleSummaryText({ ok: true, skipped: true }).text).toBe('Abgleich übersprungen.');
    expect(appleSummaryText({ ok: true, created: 2, externalEvents: 3, pending: 0 }).text).toBe('Abgleich fertig: 2 neu, 3 Termine gelesen.');
    expect(appleSummaryText({ ok: true, progress: { done: 5, total: 20 } }).text).toContain('Rest folgt');
  });
  it('Zusammenfassung: Kalenderwechsel und abgelehnte Kalender (403)', () => {
    const w = 'Kalender „Privat“ ist nicht beschreibbar (403) – AllPlan verwendet stattdessen „AllPlan“.';
    expect(appleSummaryText({ ok: true, moved: 2, warnings: [w, w, 'Block x: später erneut.'] }).text)
      .toBe(`Abgleich fertig: 2 in anderen Kalender verschoben. ${w}`);
  });
  it('Fortschritt', () => {
    expect(appleProgressText(null)).toBeNull();
    expect(appleProgressText({ done: 120, total: 340 })).toBe('läuft noch 220 von 340');
  });
});
