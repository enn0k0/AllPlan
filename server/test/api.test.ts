import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, Env } from '../src/index';
import { createDb } from './helpers/fakeDb';
import { sampleData } from './helpers/data';
import { kvGet } from '../src/db';
import { K } from '../src/apple/sync';
import { FakeICloud, HOME_PATH, PASS, USER } from './helpers/fakeICloud';

const ORIGIN = 'https://beispiel.github.io';
const PLANNER = '/api/docs/planner';

function setup(opts: { icloud?: FakeICloud; env?: Partial<Env> } = {}) {
  const db = createDb();
  const icloud = opts.icloud ?? new FakeICloud();
  const env: Env = {
    DB: db,
    ALLOWED_ORIGINS: 'https://beispiel.github.io,http://localhost:5173,http://localhost:4173',
    TIMEZONE: 'Europe/Berlin',
    APP_PASSWORD: 'richtig',
    APPLE_ID: USER,
    APPLE_APP_PASSWORD: PASS,
    ...opts.env,
  };
  let now = Date.UTC(2026, 11, 9, 9);
  const app = createApp({ http: icloud.http, now: () => now });
  const call = (method: string, path: string, opts: { body?: unknown; token?: string; origin?: string | null; ip?: string } = {}) => {
    const headers: Record<string, string> = { 'CF-Connecting-IP': opts.ip ?? '1.1.1.1' };
    if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return app.fetch(new Request(`https://allplan-api.example.workers.dev${path}`, {
      method, headers, body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    }), env);
  };
  const loginToken = async () => ((await (await call('POST', '/api/login', { body: { password: 'richtig' } })).json()) as { token: string }).token;
  const getJson = async <T = Record<string, unknown>>(method: string, path: string, o: Parameters<typeof call>[2] = {}) =>
    (await (await call(method, path, o)).json()) as T;
  const cron = async (e: Env = env) => {
    const waits: Promise<unknown>[] = [];
    await app.scheduled({}, e, { waitUntil: p => waits.push(p) });
    await Promise.all(waits);
  };
  return { db, env, app, call, getJson, loginToken, icloud, cron, setNow: (t: number) => { now = t; } };
}

describe('CORS', () => {
  it('Preflight nur für erlaubte Ursprünge', async () => {
    const { call } = setup();
    const ok = await call('OPTIONS', PLANNER);
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    expect(ok.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
    const local = await call('OPTIONS', PLANNER, { origin: 'http://localhost:5173' });
    expect(local.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    const bad = await call('OPTIONS', PLANNER, { origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const badPost = await call('POST', '/api/login', { origin: 'https://evil.example', body: { password: 'richtig' } });
    expect(badPost.status).toBe(403);
  });
});

describe('Login/Logout', () => {
  it('Login, geschützte Route, Logout', async () => {
    const { call } = setup();
    expect((await call('GET', PLANNER)).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { password: 'falsch' } })).status).toBe(401);
    const res = await call('POST', '/api/login', { body: { password: 'richtig' } });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    expect((await call('GET', PLANNER, { token })).status).toBe(200);
    expect((await call('POST', '/api/logout', { token })).status).toBe(200);
    expect((await call('GET', PLANNER, { token })).status).toBe(401);
  });

  it('Rate-Limit per HTTP: 11. Versuch → 429', async () => {
    const { call } = setup();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/login', { body: { password: 'x' }, ip: '9.9.9.9' })).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { password: 'richtig' }, ip: '9.9.9.9' })).status).toBe(429);
  });

  it('ungültiges JSON → 400, unbekannte Route → 404, falsche Methode → 405', async () => {
    const { call, loginToken } = setup();
    expect((await call('POST', '/api/login', { body: '{kaputt' })).status).toBe(400);
    expect((await call('GET', '/api/gibtsnicht')).status).toBe(404);
    expect((await call('DELETE', '/api/login')).status).toBe(405);
    expect((await call('DELETE', PLANNER)).status).toBe(405);
    // /api/data wurde durch /api/docs/:name ersetzt
    expect((await call('GET', '/api/data', { token: await loginToken() })).status).toBe(404);
  });
});

describe('Benannte Dokumente', () => {
  it('leeres Dokument, erstes Speichern, Konflikt, Fortschreiben', async () => {
    const { call, getJson, loginToken } = setup();
    const token = await loginToken();
    expect(await getJson('GET', PLANNER, { token })).toEqual({ version: 0, updatedAt: null, data: null });

    const d = sampleData();
    const r1 = await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: d } });
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { version: number }).version).toBe(1);

    // zweites Gerät mit veraltetem Stand
    const conflict = await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: { ...d, tasks: [] } } });
    expect(conflict.status).toBe(409);
    const cj = (await conflict.json()) as { error: string; version: number; data: { tasks: unknown[] } };
    expect(cj.error).toBe('Versionskonflikt');
    expect(cj.version).toBe(1);
    expect(cj.data.tasks).toHaveLength(1);

    const r2 = await call('PUT', PLANNER, { token, body: { baseVersion: 1, data: { ...d, tasks: [] } } });
    expect(((await r2.json()) as { version: number }).version).toBe(2);
    const got = await getJson<{ version: number; updatedAt: string; data: { tasks: unknown[] } }>('GET', PLANNER, { token });
    expect(got.version).toBe(2);
    expect(got.data.tasks).toEqual([]);
    expect(got.updatedAt).toBe('2026-12-09T09:00:00.000Z');
  });

  it('Dokumente sind unabhängig voneinander versioniert', async () => {
    const { call, getJson, loginToken } = setup();
    const token = await loginToken();
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    await call('PUT', PLANNER, { token, body: { baseVersion: 1, data: sampleData() } });
    expect(await getJson('GET', '/api/docs/rewards', { token })).toEqual({ version: 0, updatedAt: null, data: null });
    const r = await call('PUT', '/api/docs/rewards', { token, body: { baseVersion: 0, data: { points: 3, external: ['bleibt'] } } });
    expect(await r.json()).toMatchObject({ version: 1 });
    // Andere Dokumente: beliebiges Objekt, auch `external` gehört hier dem Client
    expect((await getJson<{ data: unknown }>('GET', '/api/docs/rewards', { token })).data).toEqual({ points: 3, external: ['bleibt'] });
    expect((await getJson<{ version: number }>('GET', PLANNER, { token })).version).toBe(2);
    expect((await call('PUT', '/api/docs/finance', { token, body: { baseVersion: 0, data: [1] } })).status).toBe(400);
    expect((await call('PUT', '/api/docs/finance', { token, body: { baseVersion: 0, data: { events: 'x' } } })).status).toBe(200);
  });

  it('ungültige Namen → 400', async () => {
    const { call, loginToken } = setup();
    const token = await loginToken();
    for (const n of ['Planner', '1abc', '-x', 'a_b', 'a'.repeat(33), '%C3%A4']) {
      expect((await call('GET', `/api/docs/${n}`, { token })).status, n).toBe(400);
    }
    expect((await call('GET', `/api/docs/${'a'.repeat(32)}`, { token })).status).toBe(200);
    expect((await call('GET', '/api/docs/a-1', { token })).status).toBe(200);
    expect((await call('GET', '/api/docs', { token })).status).toBe(404);
    expect((await call('GET', '/api/docs/a/b', { token })).status).toBe(404);
  });

  it('data.external gehört beim Planer dem Server und wird beim PUT nicht überschrieben', async () => {
    const { call, getJson, loginToken, db } = setup();
    const token = await loginToken();
    const d = sampleData();
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: { ...d, external: [{ fake: true }] } } });
    let got = await getJson<{ data: { external?: unknown } }>('GET', PLANNER, { token });
    expect(got.data.external).toBeUndefined();
    db.raw.prepare("UPDATE docs SET json = json_set(json, '$.external', json('[{\"id\":\"srv\"}]')) WHERE name = 'planner'").run();
    await call('PUT', PLANNER, { token, body: { baseVersion: 1, data: { ...d, external: [] } } });
    got = await getJson<{ data: { external?: unknown } }>('GET', PLANNER, { token });
    expect(got.data.external).toEqual([{ id: 'srv' }]);
  });

  it('data.appleCalendars gehört ebenfalls dem Server (Kalenderliste mit Farben)', async () => {
    const { call, getJson, loginToken, db } = setup();
    const token = await loginToken();
    const d = sampleData();
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: { ...d, appleCalendars: [{ id: 'x', name: 'Fake', color: 'url(x)' }] } } });
    let got = await getJson<{ data: { appleCalendars?: unknown } }>('GET', PLANNER, { token });
    expect(got.data.appleCalendars).toBeUndefined();
    db.raw.prepare("UPDATE docs SET json = json_set(json, '$.appleCalendars', json('[{\"id\":\"srv\",\"name\":\"Privat\"}]')) WHERE name = 'planner'").run();
    await call('PUT', PLANNER, { token, body: { baseVersion: 1, data: { ...d, appleCalendars: [] } } });
    got = await getJson<{ data: { appleCalendars?: unknown } }>('GET', PLANNER, { token });
    expect(got.data.appleCalendars).toEqual([{ id: 'srv', name: 'Privat' }]);
  });

  it('Validierung und Größenlimit', async () => {
    const { call, loginToken } = setup();
    const token = await loginToken();
    expect((await call('PUT', PLANNER, { token, body: { data: sampleData() } })).status).toBe(400);
    expect((await call('PUT', PLANNER, { token, body: { baseVersion: -1, data: sampleData() } })).status).toBe(400);
    expect((await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: [] } })).status).toBe(400);
    expect((await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: { blocks: {} } } })).status).toBe(400);
    const big = { ...sampleData(), notes: 'x'.repeat(1_100_000) };
    expect((await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: big } })).status).toBe(413);
    expect((await call('PUT', '/api/docs/rewards', { token, body: { baseVersion: 0, data: { x: 'x'.repeat(1_100_000) } } })).status).toBe(413);
  });
});

describe('Migration 0003', () => {
  it('übernimmt den bisherigen Datenstand als „planner“', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
    const sql = new DatabaseSync(':memory:');
    sql.exec(readFileSync(join(dir, '0001_init.sql'), 'utf8'));
    sql.exec(readFileSync(join(dir, '0002_incremental_read.sql'), 'utf8'));
    sql.prepare('INSERT INTO data_doc (id, version, updated_at, json) VALUES (1, 7, ?, ?)').run('2026-12-01T00:00:00.000Z', '{"goals":[]}');
    sql.exec(readFileSync(join(dir, '0003_named_docs.sql'), 'utf8'));
    expect({ ...sql.prepare('SELECT name, version, updated_at, json FROM docs').get() }).toEqual({
      name: 'planner', version: 7, updated_at: '2026-12-01T00:00:00.000Z', json: '{"goals":[]}',
    });
    expect(sql.prepare("SELECT name FROM sqlite_master WHERE name = 'data_doc'").get()).toBeUndefined();
  });
});

type Status = {
  configured: boolean; enabled: boolean; mode: string; lastSync: string | null; lastError: string | null;
  progress: { done: number; total: number } | null;
  calendars: Array<{ id: string; name: string; color?: string; read: boolean }>;
};

describe('Apple-Routen', () => {
  it('Status vor dem ersten Abgleich: Standard ausgeschaltet, automatisch', async () => {
    const { getJson, loginToken } = setup();
    const token = await loginToken();
    expect(await getJson('GET', '/api/apple/status', { token })).toEqual({
      configured: true, enabled: false, mode: 'auto', lastSync: null, lastError: null, progress: null, calendars: [],
    });
  });

  it('configured = false ohne Apple-Secrets', async () => {
    const { getJson, loginToken } = setup({ env: { APPLE_ID: undefined, APPLE_APP_PASSWORD: undefined } });
    const token = await loginToken();
    expect((await getJson<Status>('GET', '/api/apple/status', { token })).configured).toBe(false);
  });

  it('ausgeschaltet: POST /api/apple/sync tut nichts', async () => {
    const { call, getJson, loginToken, icloud } = setup();
    const token = await loginToken();
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    expect(await getJson('POST', '/api/apple/sync', { token, body: {} })).toEqual({ ok: false, skipped: true, error: 'Apple-Abgleich ist ausgeschaltet.' });
    expect(icloud.log).toHaveLength(0);
    expect((await getJson<Status>('GET', '/api/apple/status', { token })).lastSync).toBeNull();
  });

  it('Einstellungen, Sync, Kalenderauswahl, Status danach', async () => {
    const { call, getJson, loginToken } = setup();
    const token = await loginToken();
    expect(await getJson('POST', '/api/apple/settings', { token, body: { enabled: true, mode: 'manual' } }))
      .toEqual({ enabled: true, mode: 'manual', read: [] });
    // Teilweise Änderungen behalten den Rest
    expect(await getJson('POST', '/api/apple/settings', { token, body: {} })).toEqual({ enabled: true, mode: 'manual', read: [] });
    expect((await call('POST', '/api/apple/settings', { token, body: { enabled: 'ja' } })).status).toBe(400);
    expect((await call('POST', '/api/apple/settings', { token, body: { mode: 'stündlich' } })).status).toBe(400);
    expect((await call('POST', '/api/apple/settings', { token, body: [] })).status).toBe(400);

    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    const sum = await getJson('POST', '/api/apple/sync', { token, body: {} });
    expect(sum).toMatchObject({ ok: true, created: 2, updated: 0, deleted: 0, movedFromApple: 0, externalEvents: 0, pending: 0 });

    const s1 = await getJson<Status>('GET', '/api/apple/status', { token });
    expect(s1).toMatchObject({ configured: true, enabled: true, mode: 'manual', lastError: null, progress: null });
    expect(s1.lastSync).toBe('2026-12-09T09:00:00.000Z');
    // Weder „AllPlan“ noch Kalender ohne VEVENT („Erinnerungen“)
    expect(s1.calendars.map(c => c.name).sort()).toEqual(['Arbeit', 'Privat']);
    expect(s1.calendars.find(c => c.name === 'Privat')).toEqual({ id: expect.stringContaining('/home/'), name: 'Privat', color: '#1BADF8', read: false, writable: true });

    const privat = s1.calendars.find(c => c.name === 'Privat')!.id;
    const sel = await getJson('POST', '/api/apple/settings', { token, body: { read: [privat] } });
    expect(sel).toEqual({ enabled: true, mode: 'manual', read: [privat] });
    expect((await call('POST', '/api/apple/settings', { token, body: { read: ['https://x/unbekannt/'] } })).status).toBe(400);
    expect((await call('POST', '/api/apple/settings', { token, body: { read: 'x' } })).status).toBe(400);

    const s2 = await getJson<Status>('GET', '/api/apple/status', { token });
    expect(s2.calendars.find(c => c.name === 'Privat')!.read).toBe(true);
    expect(s2.calendars.find(c => c.name === 'Arbeit')!.read).toBe(false);
  });

  it('der Kalender „AllPlan“ wird nie gelesen', async () => {
    const { call, getJson, loginToken, db } = setup();
    const token = await loginToken();
    await getJson('POST', '/api/apple/settings', { token, body: { enabled: true } });
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    await call('POST', '/api/apple/sync', { token, body: {} });
    const allplan = (await kvGet<string>(db, K.allplan))!;
    expect(await getJson('POST', '/api/apple/settings', { token, body: { read: [allplan] } })).toMatchObject({ read: [] });
  });

  it('Fortschritt erscheint als { done, total } im Status', async () => {
    const { call, getJson, loginToken, icloud, env } = setup();
    env.PARSE_BUDGET = '5';
    const token = await loginToken();
    const VEV = (i: number) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:e${i}`, 'SUMMARY:T',
      `DTSTART:202612${String(10 + (i % 15)).padStart(2, '0')}T080000Z`, `DTEND:202612${String(10 + (i % 15)).padStart(2, '0')}T090000Z`,
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    for (let i = 0; i < 20; i++) icloud.setObject(`${HOME_PATH}home/`, `e${i}.ics`, VEV(i));
    await getJson('POST', '/api/apple/settings', { token, body: { enabled: true } });
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    await call('POST', '/api/apple/sync', { token, body: {} });
    const privat = (await getJson<Status>('GET', '/api/apple/status', { token })).calendars.find(c => c.name === 'Privat')!.id;
    await getJson('POST', '/api/apple/settings', { token, body: { read: [privat] } });
    const s = await getJson<{ progress?: unknown; externalEvents: number }>('POST', '/api/apple/sync', { token, body: {} });
    expect(s.progress).toEqual({ done: 5, total: 20 });
    expect((await getJson<Status>('GET', '/api/apple/status', { token })).progress).toEqual({ done: 5, total: 20 });
    for (let i = 0; i < 5; i++) await call('POST', '/api/apple/sync', { token, body: {} });
    expect((await getJson<Status>('GET', '/api/apple/status', { token })).progress).toBeNull();
  });

  it('Cron gleicht nur ab, wenn eingeschaltet und automatisch', async () => {
    const { call, getJson, loginToken, cron, icloud } = setup();
    const token = await loginToken();
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    await cron(); // Standard: ausgeschaltet
    expect(icloud.log).toHaveLength(0);
    await getJson('POST', '/api/apple/settings', { token, body: { enabled: true, mode: 'manual' } });
    await cron();
    expect(icloud.log).toHaveLength(0);
    await getJson('POST', '/api/apple/settings', { token, body: { mode: 'auto' } });
    await cron();
    expect(icloud.log.length).toBeGreaterThan(0);
    expect(icloud.findCalendar('AllPlan')![1].objects.size).toBe(2);
    // Manuell abgleichen geht auch im Modus „auto“
    expect(await getJson('POST', '/api/apple/sync', { token, body: {} })).toMatchObject({ ok: true });
  });

  it('Cron-Handler läuft ohne Absturz und schreibt den Fehler in den Status', async () => {
    const { env, getJson, loginToken, cron } = setup();
    const token = await loginToken();
    await getJson('POST', '/api/apple/settings', { token, body: { enabled: true } });
    await cron({ ...env, APPLE_APP_PASSWORD: 'falsch' });
    const s = await getJson<Status>('GET', '/api/apple/status', { token });
    expect(s.lastError).toContain('401');
  });

  it('APPLE_CALDAV_URL lenkt die Discovery auf einen anderen Server (nur Entwicklung)', async () => {
    const icloud = new FakeICloud({ main: 'http://127.0.0.1:9100', partition: 'http://127.0.0.1:9101', partitionAbs: 'http://127.0.0.1:9101' });
    const { call, getJson, loginToken } = setup({ icloud, env: { APPLE_CALDAV_URL: 'http://127.0.0.1:9100/' } });
    const token = await loginToken();
    await getJson('POST', '/api/apple/settings', { token, body: { enabled: true } });
    await call('PUT', PLANNER, { token, body: { baseVersion: 0, data: sampleData() } });
    expect(await getJson('POST', '/api/apple/sync', { token, body: {} })).toMatchObject({ ok: true, created: 2 });
    expect(icloud.log[0].url).toBe('http://127.0.0.1:9100/');
    expect(icloud.log.every(r => r.url.startsWith('http://127.0.0.1:910'))).toBe(true);
  });
});
