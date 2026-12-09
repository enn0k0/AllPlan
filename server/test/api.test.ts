import { describe, expect, it } from 'vitest';
import { createApp, Env } from '../src/index';
import { createDb } from './helpers/fakeDb';
import { sampleData } from './helpers/data';
import { kvSet } from '../src/db';
import { FakeICloud, PASS, USER } from './helpers/fakeICloud';

const ORIGIN = 'https://enn0k0.github.io';

function setup() {
  const db = createDb();
  const icloud = new FakeICloud();
  const env: Env = {
    DB: db,
    ALLOWED_ORIGINS: 'https://enn0k0.github.io,http://localhost:5173,http://localhost:4173',
    TIMEZONE: 'Europe/Berlin',
    APP_PASSWORD: 'richtig',
    APPLE_ID: USER,
    APPLE_APP_PASSWORD: PASS,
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
  return { db, env, app, call, loginToken, icloud, setNow: (t: number) => { now = t; } };
}

describe('CORS', () => {
  it('Preflight nur für erlaubte Ursprünge', async () => {
    const { call } = setup();
    const ok = await call('OPTIONS', '/api/data');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    const local = await call('OPTIONS', '/api/data', { origin: 'http://localhost:5173' });
    expect(local.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    const bad = await call('OPTIONS', '/api/data', { origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const badPost = await call('POST', '/api/login', { origin: 'https://evil.example', body: { password: 'richtig' } });
    expect(badPost.status).toBe(403);
  });
});

describe('Login/Logout', () => {
  it('Login, geschützte Route, Logout', async () => {
    const { call } = setup();
    expect((await call('GET', '/api/data')).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { password: 'falsch' } })).status).toBe(401);
    const res = await call('POST', '/api/login', { body: { password: 'richtig' } });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    expect((await call('GET', '/api/data', { token })).status).toBe(200);
    expect((await call('POST', '/api/logout', { token })).status).toBe(200);
    expect((await call('GET', '/api/data', { token })).status).toBe(401);
  });

  it('Rate-Limit per HTTP: 11. Versuch → 429', async () => {
    const { call } = setup();
    for (let i = 0; i < 10; i++) expect((await call('POST', '/api/login', { body: { password: 'x' }, ip: '9.9.9.9' })).status).toBe(401);
    expect((await call('POST', '/api/login', { body: { password: 'richtig' }, ip: '9.9.9.9' })).status).toBe(429);
  });

  it('ungültiges JSON → 400, unbekannte Route → 404, falsche Methode → 405', async () => {
    const { call } = setup();
    expect((await call('POST', '/api/login', { body: '{kaputt' })).status).toBe(400);
    expect((await call('GET', '/api/gibtsnicht')).status).toBe(404);
    expect((await call('DELETE', '/api/login')).status).toBe(405);
  });
});

describe('Sync-Versionierung', () => {
  it('leeres Dokument, erstes Speichern, Konflikt, Fortschreiben', async () => {
    const { call, loginToken } = setup();
    const token = await loginToken();
    const empty = (await (await call('GET', '/api/data', { token })).json()) as Record<string, unknown>;
    expect(empty).toEqual({ version: 0, updatedAt: null, data: null });

    const d = sampleData();
    const r1 = await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: d } });
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { version: number }).version).toBe(1);

    // zweites Gerät mit veraltetem Stand
    const conflict = await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: { ...d, tasks: [] } } });
    expect(conflict.status).toBe(409);
    const cj = (await conflict.json()) as { version: number; data: { tasks: unknown[] } };
    expect(cj.version).toBe(1);
    expect(cj.data.tasks).toHaveLength(1);

    const r2 = await call('PUT', '/api/data', { token, body: { baseVersion: 1, data: { ...d, tasks: [] } } });
    expect(((await r2.json()) as { version: number }).version).toBe(2);
    const got = (await (await call('GET', '/api/data', { token })).json()) as { version: number; updatedAt: string; data: { tasks: unknown[] } };
    expect(got.version).toBe(2);
    expect(got.data.tasks).toEqual([]);
    expect(got.updatedAt).toBe('2026-12-09T09:00:00.000Z');
  });

  it('data.external gehört dem Server und wird beim PUT nicht überschrieben', async () => {
    const { call, loginToken, db } = setup();
    const token = await loginToken();
    const d = sampleData();
    await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: { ...d, external: [{ fake: true }] } } });
    let got = (await (await call('GET', '/api/data', { token })).json()) as { data: { external?: unknown } };
    expect(got.data.external).toBeUndefined();
    db.raw.prepare("UPDATE data_doc SET json = json_set(json, '$.external', json('[{\"id\":\"srv\"}]'))").run();
    await call('PUT', '/api/data', { token, body: { baseVersion: 1, data: { ...d, external: [] } } });
    got = (await (await call('GET', '/api/data', { token })).json()) as { data: { external?: unknown } };
    expect(got.data.external).toEqual([{ id: 'srv' }]);
  });

  it('Validierung und Größenlimit', async () => {
    const { call, loginToken } = setup();
    const token = await loginToken();
    expect((await call('PUT', '/api/data', { token, body: { data: sampleData() } })).status).toBe(400);
    expect((await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: [] } })).status).toBe(400);
    const big = { ...sampleData(), notes: 'x'.repeat(1_100_000) };
    expect((await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: big } })).status).toBe(413);
  });
});

describe('Apple-Routen', () => {
  it('Status vor dem ersten Abgleich, Sync, Kalenderauswahl, Status danach', async () => {
    const { call, loginToken, db } = setup();
    const token = await loginToken();
    const s0 = (await (await call('GET', '/api/apple/status', { token })).json()) as Record<string, unknown>;
    expect(s0).toMatchObject({ configured: true, connected: false, lastSync: null, calendars: [], progress: null });

    await call('PUT', '/api/data', { token, body: { baseVersion: 0, data: sampleData() } });
    const sum = (await (await call('POST', '/api/apple/sync', { token })).json()) as Record<string, unknown>;
    expect(sum).toMatchObject({ ok: true, created: 2 });

    const s1 = (await (await call('GET', '/api/apple/status', { token })).json()) as {
      connected: boolean; calendars: Array<{ id: string; name: string; isAllPlan: boolean; read: boolean; components: string[] }>;
    };
    expect(s1.connected).toBe(true);
    expect(s1.calendars.map(c => c.name).sort()).toEqual(['AllPlan', 'Arbeit', 'Erinnerungen', 'Privat']);
    expect(s1.calendars.find(c => c.name === 'AllPlan')!.isAllPlan).toBe(true);

    const privat = s1.calendars.find(c => c.name === 'Privat')!.id;
    const allplan = s1.calendars.find(c => c.name === 'AllPlan')!.id;
    const sel = await call('POST', '/api/apple/calendars', { token, body: { read: [privat, allplan] } });
    expect(await sel.json()).toEqual({ read: [privat] }); // AllPlan-Kalender wird nie gelesen
    expect((await call('POST', '/api/apple/calendars', { token, body: { read: ['https://x/unbekannt/'] } })).status).toBe(400);
    expect((await call('POST', '/api/apple/calendars', { token, body: { read: 'x' } })).status).toBe(400);

    await kvSet(db, 'dummy', 1);
    const s2 = (await (await call('GET', '/api/apple/status', { token })).json()) as { calendars: Array<{ name: string; read: boolean }> };
    expect(s2.calendars.find(c => c.name === 'Privat')!.read).toBe(true);
  });

  it('Cron-Handler läuft ohne Absturz und schreibt den Fehler in den Status', async () => {
    const { app, env, call, loginToken } = setup();
    const token = await loginToken();
    const waits: Promise<unknown>[] = [];
    await app.scheduled({}, { ...env, APPLE_APP_PASSWORD: 'falsch' }, { waitUntil: p => waits.push(p) });
    await Promise.all(waits);
    const s = (await (await call('GET', '/api/apple/status', { token })).json()) as { connected: boolean; lastError: string };
    expect(s.connected).toBe(false);
    expect(s.lastError).toContain('401');
  });
});
