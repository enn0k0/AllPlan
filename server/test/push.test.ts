import { describe, expect, it } from 'vitest';
import { createApp, Env } from '../src/index';
import { createDb } from './helpers/fakeDb';
import { sampleData } from './helpers/data';
import { saveDoc } from '../src/doc';
import { kvSet } from '../src/db';
import type { Data } from '../src/types';
import { b64urlDecode, b64urlEncode, decryptPayload, verifyVapidJwt } from '../src/push/crypto';
import { buildCandidates, combine, encodeMessage, inQuietHours, inText, notifySettings, pausedOn, selectDue, weeklyText } from '../src/push/plan';
import { endpointProblem, FetchFn } from '../src/push/send';
import { blockToIcs, eventToIcs, effectiveExtras } from '../src/ics/generate';
import { reverse } from '../src/apple/plan';

const TZ = 'Europe/Berlin';
const MIN = 60_000;
/** 11.12.2026 (Freitag), Uhrzeit in Berlin (UTC+1). */
const berlin = (h: number, m = 0, day = 11) => Date.UTC(2026, 11, day, h - 1, m);

async function vapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  return { VAPID_PUBLIC_KEY: b64urlEncode(pub), VAPID_PRIVATE_KEY: jwk.d!, VAPID_SUBJECT: 'mailto:admin@example.org' };
}

/** Schlüsselpaar eines „Browsers“ (p256dh/auth) zum Entschlüsseln der Nachrichten. */
async function browserKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { publicKey: pub, privateKey: b64urlDecode(jwk.d!), auth, p256dh: b64urlEncode(pub), authB64: b64urlEncode(auth) };
}

/** Nachgebauter Push-Dienst: merkt sich Anfragen, Status je Endpunkt einstellbar. */
function fakePushService() {
  const reqs: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }> = [];
  const status = new Map<string, number>();
  const fetch: FetchFn = async (url, init) => {
    reqs.push({ url, headers: init.headers, body: init.body });
    return { status: status.get(url) ?? 201, text: async () => '' };
  };
  return { reqs, status, fetch };
}

function data(over: Partial<Data> = {}, notify?: Record<string, unknown>): Data {
  const d = sampleData();
  d.blocks = [
    { id: 'b1', weekStart: '2026-12-07', date: '2026-12-11', start: 18 * 60, end: 19 * 60, source: { type: 'goal', id: 'g1' }, status: 'planned' },
    { id: 'b2', weekStart: '2026-12-07', date: '2026-12-11', start: 9 * 60, end: 10 * 60, source: { type: 'task', id: 't1' }, status: 'planned' },
  ];
  d.events = [{ id: 'e1', title: 'Arbeit', start: 13 * 60, end: 17 * 60, weekdays: [0, 1, 2, 3, 4] }];
  d.settings = { defaultAlarms: [10], ...(notify ? { notify } : {}) };
  return { ...d, ...over };
}

describe('Push: Einstellungen und Auswahl', () => {
  it('liest settings.notify mit Standardwerten und prüft Werte', () => {
    expect(notifySettings(undefined)).toEqual({ channel: 'push', missed: true, briefing: false, briefingAt: 420, weekly: false });
    expect(notifySettings(undefined, true).channel).toBe('apple');
    // früheres „Erinnerungen über“ (notify.channel) wird ignoriert: der Kanal folgt dem Apple-Abgleich
    expect(notifySettings({ notify: { channel: 'apple', missed: false, briefing: true, briefingAt: 390, weekly: true, quietFrom: 1320, quietTo: 420 } }))
      .toEqual({ channel: 'push', missed: false, briefing: true, briefingAt: 390, weekly: true, quietFrom: 1320, quietTo: 420 });
    expect(notifySettings({ notify: { channel: 'push' } }, true).channel).toBe('apple');
    expect(notifySettings({ notify: { channel: 'x', briefingAt: 5000, quietFrom: 60, quietTo: 60 } })).toEqual(notifySettings(undefined));
  });

  it('Ruhezeit auch über Mitternacht', () => {
    const s = notifySettings({ notify: { quietFrom: 22 * 60, quietTo: 7 * 60 } });
    expect(inQuietHours(s, 23 * 60)).toBe(true);
    expect(inQuietHours(s, 6 * 60 + 59)).toBe(true);
    expect(inQuietHours(s, 7 * 60)).toBe(false);
    expect(inQuietHours(notifySettings({ notify: { quietFrom: 12 * 60, quietTo: 13 * 60 } }), 12 * 60 + 30)).toBe(true);
    expect(inQuietHours(notifySettings({}), 0)).toBe(false);
  });

  it('Erinnerungen per Push nur ohne aktiven Apple-Abgleich; Alarme von Block, Quelle oder Standard', () => {
    const now = berlin(8);
    expect(buildCandidates(data(), TZ, now, true).filter(c => c.kind === 'reminder')).toEqual([]);
    const c = buildCandidates(data(), TZ, now).filter(c => c.kind === 'reminder' && c.date === '2026-12-11');
    // b2 (Aufgabe, Standard 10 min), e1 (Termin, Standard 10 min), b1 (Ziel g1 mit alarms [10])
    expect(c.map(x => x.key)).toEqual(['r:b:b2:2026-12-11:540:10', 'r:e:e1:2026-12-11:780:10', 'r:b:b1:2026-12-11:1080:10']);
    expect(c[0].at).toBe(berlin(8, 50));
  });

  it('ganztägige Termine: keine Standard-Erinnerung, im Briefing gesondert („Ganztägig: …“)', () => {
    const d = data({}, { channel: 'push', briefing: true, briefingAt: 7 * 60 });
    d.events.push({ id: 'fei', title: 'Feiertag', allDay: true, start: 0, end: 1440, date: '2026-12-11' });
    const now = berlin(6, 55);
    const cands = buildCandidates(d, TZ, now);
    expect(cands.some(c => c.key.startsWith('r:e:fei:'))).toBe(false);
    const b = cands.find(c => c.kind === 'briefing' && c.date === '2026-12-11')!;
    expect(b.body).toContain('Ganztägig: Feiertag.');
    expect(b.body).toContain('Zuerst: '); // nicht „Feiertag um 0:00“
    expect(b.body).not.toContain('um 0:00');
    // eigene Erinnerung am ganztägigen Termin: Text „ganztägig“
    d.events[1].alarms = [0];
    const r = buildCandidates(d, TZ, berlin(0, 0)).find(c => c.key.startsWith('r:e:fei:2026-12-11'));
    expect(r?.body).toBe('ganztägig');
  });

  it('wählt fällige Mitteilungen: Zeitfenster, schon gesendet, Ruhezeit, nächste Erinnerung je Eintrag', () => {
    const d = data({}, { briefing: true, briefingAt: 7 * 60 });
    d.blocks[1].alarms = [60, 10];
    const now = berlin(8, 50);
    const cands = buildCandidates(d, TZ, now);
    const { due, alsoMark } = selectDue(cands, now, new Set(), false);
    // Briefing (7:00, noch bis 9:00 aktuell) und für b2 nur die 10-min-Erinnerung
    expect(due.map(c => c.key)).toEqual(['b:2026-12-11', 'r:b:b2:2026-12-11:540:10']);
    expect(alsoMark).toEqual(['r:b:b2:2026-12-11:540:60']);
    expect(selectDue(cands, now, new Set(['b:2026-12-11', 'r:b:b2:2026-12-11:540:10']), false).due).toEqual([]);
    // Ruhezeit: Briefing kommt trotzdem, Erinnerung nicht
    expect(selectDue(cands, now, new Set(), true).due.map(c => c.kind)).toEqual(['briefing']);
    // bis 7½ min vor dem Zeitpunkt, nach Beginn + 5 min nicht mehr
    expect(selectDue(cands, berlin(8, 43), new Set(), false).due.some(c => c.key === 'r:b:b2:2026-12-11:540:10')).toBe(true);
    expect(selectDue(cands, berlin(8, 42), new Set(), false).due.some(c => c.key === 'r:b:b2:2026-12-11:540:10')).toBe(false);
    expect(selectDue(cands, berlin(9, 6), new Set(), false).due.some(c => c.kind === 'reminder')).toBe(false);
  });

  it('verpasste Blöcke: nach dem Ende, wenn nicht erledigt; erledigte nicht', () => {
    const d = data({});
    d.blocks[1].status = 'done';
    const now = berlin(19, 5);
    const due = selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due;
    expect(due.map(c => [c.key, c.title])).toEqual([['m:b1:2026-12-11:1140', 'Block verpasst – neu planen?']]);
    expect(due[0].body).toContain('Sport, Laufen; draußen (18:00–19:00)');
    // als „missed“ markiert (App) zählt genauso; ausgeschaltet → nichts
    d.blocks[0].status = 'missed';
    expect(selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due).toHaveLength(1);
    d.settings.notify = { missed: false };
    expect(selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due).toHaveLength(0);
  });

  it('„Verpasstes: Verfällt“ (settings.missedMode drop): Mitteilung ohne „neu planen?“; andere Werte wie bisher', () => {
    const d = data({});
    d.blocks[1].status = 'done';
    const now = berlin(19, 5);
    const due = () => selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due;
    d.settings.missedMode = 'drop';
    expect(due().map(c => [c.key, c.title])).toEqual([['m:b1:2026-12-11:1140', 'Sport, Laufen; draußen 18:00 verpasst']]);
    expect(due()[0].body).toBe('Nicht als erledigt markiert – wird nicht nachgeholt, die Woche plant ohne.');
    for (const m of ['gentle', 'catchup', 'quatsch', undefined]) {
      d.settings.missedMode = m;
      expect(due().map(c => c.title)).toEqual(['Block verpasst – neu planen?']);
    }
  });

  it('„Fester Rhythmus“ am Ziel (goal.rhythm.on): Verpasstes verfällt immer – Mitteilung ohne „neu planen?“', () => {
    const d = data({});
    d.blocks[1].status = 'done';
    const now = berlin(19, 5);
    const due = () => selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due;
    expect(due().map(c => c.title)).toEqual(['Block verpasst – neu planen?']);
    (d.goals[0] as Record<string, unknown>).rhythm = { on: true, slots: [{ id: 'a', weekday: 4, start: 1080, end: 1140 }] };
    expect(due().map(c => c.title)).toEqual(['Sport, Laufen; draußen 18:00 verpasst']);
    // ungültig bzw. aus → wie bisher
    for (const r of [{ on: false }, 'ja', null]) {
      (d.goals[0] as Record<string, unknown>).rhythm = r;
      expect(due().map(c => c.title)).toEqual(['Block verpasst – neu planen?']);
    }
  });

  it('Briefing-Text und Wochenbilanz', () => {
    const d = data({}, { briefing: true, briefingAt: 6 * 60 + 30, weekly: true });
    d.tasks[0].deadline = '2026-12-12';
    d.goals[0] = { ...d.goals[0], kind: 'sessions', target: 3, days: [0, 1, 2, 3, 4, 5, 6] };
    const b = buildCandidates(d, TZ, berlin(6)).find(c => c.key === 'b:2026-12-11')!;
    expect(b.title).toBe('Guten Morgen');
    expect(b.body).toBe('Heute: 1 Termin, 2 Blöcke. Zuerst: Steuer um 09:00. 1 Deadline bis 14.12.');
    expect(b.at).toBe(berlin(6, 30));
    d.blocks[0].status = 'done';
    expect(weeklyText(d, '2026-12-07')).toEqual({ title: 'Wochenbilanz – noch offen', body: 'Sport, Laufen; draußen 1/3' });
    // Sonntag 18:00
    const w = buildCandidates(d, TZ, Date.UTC(2026, 11, 13, 16, 50)).find(c => c.kind === 'weekly')!;
    expect(w.key).toBe('w:2026-12-07');
    expect(w.at).toBe(Date.UTC(2026, 11, 13, 17));
  });

  it('Pause („Nur leeren“ in der App): kein „verpasst“, Briefing nennt die Pause, pausierte Woche ohne Wochenbilanz', () => {
    const d = data({ pauses: [{ id: 'day:2026-12-11', kind: 'day', date: '2026-12-11' }] }, { briefing: true, weekly: true });
    expect(pausedOn(d, '2026-12-11')).toBe('day');
    expect(pausedOn(d, '2026-12-10')).toBeUndefined();
    d.blocks[0].status = 'missed';
    const now = berlin(19, 5);
    expect(selectDue(buildCandidates(d, TZ, now, true), now, new Set(), false).due.filter(c => c.kind === 'missed')).toEqual([]);
    expect(buildCandidates(d, TZ, berlin(6)).find(c => c.kind === 'briefing')!.body).toContain('Pause – heute wird nichts automatisch geplant.');
    const w = data({ pauses: [{ id: 'week:2026-12-07', kind: 'week', date: '2026-12-07' }] }, { weekly: true });
    expect(pausedOn(w, '2026-12-13')).toBe('week');
    expect(weeklyText(w, '2026-12-07')).toBeNull();
    expect(buildCandidates(w, TZ, Date.UTC(2026, 11, 13, 16, 50)).some(c => c.kind === 'weekly')).toBe(false);
    // ungültige Einträge stören nicht
    expect(pausedOn(data({ pauses: [null, 'x', { kind: 'day' }] as unknown as Data['pauses'] }), '2026-12-11')).toBeUndefined();
  });

  it('Urlaub: wöchentliche Termine ohne Erinnerung', () => {
    const d = data({ absences: [{ id: 'a', title: 'Urlaub', from: '2026-12-11', to: '2026-12-11' }] }, { channel: 'push' });
    expect(buildCandidates(d, TZ, berlin(8)).some(c => c.key.startsWith('r:e:e1:2026-12-11'))).toBe(false);
  });

  it('fasst mehrere Mitteilungen zusammen und kürzt lange Texte', () => {
    const now = berlin(17, 55);
    const d = data({}, { channel: 'push' });
    d.blocks.push({ id: 'b3', weekStart: '2026-12-07', date: '2026-12-11', start: 18 * 60, end: 18 * 60 + 30, source: { type: 'task', id: 't1' }, status: 'planned' });
    const { due } = selectDue(buildCandidates(d, TZ, now), now, new Set(), false);
    const m = combine(due, now)!;
    expect(m.title).toBe('AllPlan – 2 Mitteilungen');
    expect(m.body.split('\n')).toHaveLength(2);
    expect(m.count).toBe(2);
    expect(combine([], now)).toBeNull();
    const one = combine([due[0]], now)!;
    expect(one.body).toBe('um 18:00 (in 5 min)');
    expect(one.block).toBe(due[0].ref!.id);
    expect(encodeMessage({ ...one, body: 'x'.repeat(10_000) }).length).toBeLessThanOrEqual(3000);
    expect(inText(now + 90 * MIN, now)).toBe('in 1 h 30 min');
    expect(inText(now - MIN, now)).toBe('jetzt');
  });
});

describe('Push: Abonnement-Adressen', () => {
  it('nur https und bekannte Push-Dienste', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/QH', 'https://wns2-par02p.notify.windows.com/w/?token=1']) expect(endpointProblem(ok)).toBeNull();
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x',
      'https://u:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'nix', 'https://x/' + 'a'.repeat(1100)]) expect(endpointProblem(bad)).not.toBeNull();
    expect(endpointProblem('http://127.0.0.1:8792/push/1')).not.toBeNull();
    expect(endpointProblem('http://127.0.0.1:8792/push/1', true)).toBeNull();
  });
});

describe('Push: Apple Kalender bekommt die Erinnerungen immer als VALARM', () => {
  it('auch bei früherem „nur Push“; Rückweg ohne Änderung', () => {
    const d = data({}, { channel: 'push' });
    expect(blockToIcs(d, d.blocks[0], TZ).ics).toContain('TRIGGER:-PT10M');
    expect(eventToIcs(d, d.events[0], { date: '2026-12-11', start: 780, end: 1020 }, TZ).ics).toContain('VALARM');
    expect(effectiveExtras(d, d.blocks[0]).alarms).toEqual([10]);
    const { ics } = blockToIcs(d, d.blocks[0], TZ);
    const m = { blockId: 'b1', href: '/cal/allplan-b1.ics', etag: '"1"', hash: 'h', extras: [] };
    const r = reverse(d, [m], [{ href: m.href, status: 200, etag: '"2"', data: ics }], TZ, (a, b) => a === b);
    expect(r.patches.size).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------- API + Cron

async function setup(opts: { vapid?: boolean; apple?: boolean } = {}) {
  const db = createDb();
  const vapid = opts.vapid === false ? {} : await vapidKeys();
  const env: Env = { DB: db, ALLOWED_ORIGINS: 'https://beispiel.github.io', TIMEZONE: TZ, APP_PASSWORD: 'richtig', ...vapid };
  if (opts.apple) {
    // Apple-Abgleich eingerichtet und eingeschaltet (manuell, damit der Cron nicht abgleicht)
    Object.assign(env, { APPLE_ID: 'a@example.org', APPLE_APP_PASSWORD: 'x' });
    await kvSet(db, 'apple_settings', { enabled: true, mode: 'manual' });
  }
  let now = berlin(8);
  const push = fakePushService();
  const app = createApp({ now: () => now, push: push.fetch });
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const headers: Record<string, string> = { Origin: 'https://beispiel.github.io', 'CF-Connecting-IP': '1.1.1.1', 'User-Agent': 'Mozilla/5.0 (iPhone) Test' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.fetch(new Request(`https://api.example.workers.dev${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  const token = (await call('POST', '/api/login', { password: 'richtig' })).json.token as string;
  const cron = async () => {
    const waits: Promise<unknown>[] = [];
    await app.scheduled({}, env, { waitUntil: p => waits.push(p) });
    await Promise.all(waits);
  };
  return { db, env, push, call, token, cron, setNow: (t: number) => { now = t; } };
}

describe('Push: API', () => {
  it('öffentlicher Schlüssel ohne Anmeldung; ohne Secrets „nicht eingerichtet“', async () => {
    const s = await setup();
    const k = await s.call('GET', '/api/push/key');
    expect(k.status).toBe(200);
    expect(k.json).toEqual({ configured: true, publicKey: s.env.VAPID_PUBLIC_KEY });
    expect(JSON.stringify(k.json)).not.toContain(s.env.VAPID_PRIVATE_KEY!);
    const n = await setup({ vapid: false });
    expect((await n.call('GET', '/api/push/key')).json).toEqual({ configured: false, publicKey: null });
    const b = await browserKeys();
    const sub = { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: b.p256dh, auth: b.authB64 } } };
    expect((await n.call('POST', '/api/push/subscribe', sub, n.token)).status).toBe(503);
    expect((await n.call('POST', '/api/push/test', {}, n.token)).json.configured).toBe(false);
    expect((await n.call('GET', '/api/push/subscriptions', undefined, n.token)).json).toEqual({ configured: false, subscriptions: [] });
  });

  it('anmelden, auflisten, testen, widerrufen – nur mit Anmeldung', async () => {
    const s = await setup();
    const b = await browserKeys();
    const endpoint = 'https://fcm.googleapis.com/fcm/send/geraet-1';
    const sub = { subscription: { endpoint, keys: { p256dh: b.p256dh, auth: b.authB64 } }, label: 'iPhone' };
    expect((await s.call('POST', '/api/push/subscribe', sub)).status).toBe(401);
    expect((await s.call('GET', '/api/push/subscriptions')).status).toBe(401);
    const r = await s.call('POST', '/api/push/subscribe', sub, s.token);
    expect(r.status).toBe(201);
    const id = r.json.id;
    // gleiches Gerät erneut → gleiche id
    expect((await s.call('POST', '/api/push/subscribe', sub, s.token)).json).toEqual({ id, created: false });
    const list = (await s.call('GET', '/api/push/subscriptions', undefined, s.token)).json;
    expect(list.subscriptions).toEqual([{ id, label: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone) Test', host: 'fcm.googleapis.com', createdAt: berlin(8), lastSuccess: null, lastError: null }]);
    expect(JSON.stringify(list)).not.toContain(b.authB64);

    const t = await s.call('POST', '/api/push/test', { id }, s.token);
    expect(t.json.sent).toBe(1);
    expect(s.push.reqs).toHaveLength(1);
    const req = s.push.reqs[0];
    expect(req.url).toBe(endpoint);
    expect(req.headers['Content-Encoding']).toBe('aes128gcm');
    expect(req.headers.Urgency).toBe('high');
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(req.headers.Authorization)!;
    expect(m[2]).toBe(s.env.VAPID_PUBLIC_KEY);
    expect(await verifyVapidJwt(m[1], m[2])).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'mailto:admin@example.org' });
    const msg = JSON.parse(new TextDecoder().decode(await decryptPayload(req.body, b)));
    expect(msg).toMatchObject({ title: 'AllPlan', kind: 'test' });
    expect((await s.call('GET', '/api/push/subscriptions', undefined, s.token)).json.subscriptions[0].lastSuccess).toBe(berlin(8));

    expect((await s.call('POST', '/api/push/unsubscribe', { id }, s.token)).json).toEqual({ ok: true, removed: 1 });
    expect((await s.call('GET', '/api/push/subscriptions', undefined, s.token)).json.subscriptions).toEqual([]);
    expect((await s.call('POST', '/api/push/test', { id }, s.token)).status).toBe(404);
  });

  it('prüft Eingaben (Push-Dienst, Schlüssel, Größe, Anzahl)', async () => {
    const s = await setup();
    const b = await browserKeys();
    const keys = { p256dh: b.p256dh, auth: b.authB64 };
    const sub = (endpoint: string, k: object = keys) => ({ subscription: { endpoint, keys: k } });
    expect((await s.call('POST', '/api/push/subscribe', sub('https://evil.example/x'), s.token)).status).toBe(400);
    expect((await s.call('POST', '/api/push/subscribe', sub('http://127.0.0.1:9/x'), s.token)).status).toBe(400);
    expect((await s.call('POST', '/api/push/subscribe', sub('https://fcm.googleapis.com/x', { p256dh: 'abc', auth: b.authB64 }), s.token)).status).toBe(400);
    expect((await s.call('POST', '/api/push/subscribe', sub('https://fcm.googleapis.com/x', { p256dh: b.p256dh, auth: 'AAAA' }), s.token)).status).toBe(400);
    expect((await s.call('POST', '/api/push/subscribe', { ...sub('https://fcm.googleapis.com/x'), label: 'x'.repeat(5000) }, s.token)).status).toBe(413);
    expect((await s.call('POST', '/api/push/unsubscribe', { id: '../x' }, s.token)).status).toBe(400);
    for (let i = 0; i < 10; i++) expect((await s.call('POST', '/api/push/subscribe', sub(`https://fcm.googleapis.com/fcm/send/${i}`), s.token)).status).toBe(201);
    expect((await s.call('POST', '/api/push/subscribe', sub('https://fcm.googleapis.com/fcm/send/11'), s.token)).status).toBe(409);
  });
});

describe('Push: Cron', () => {
  async function withDevice(d: Data, apple = false) {
    const s = await setup({ apple });
    await saveDoc(s.db, 0, d);
    const b = await browserKeys();
    const endpoint = 'https://web.push.apple.com/geraet';
    await s.call('POST', '/api/push/subscribe', { subscription: { endpoint, keys: { p256dh: b.p256dh, auth: b.authB64 } } }, s.token);
    const messages = async () => Promise.all(s.push.reqs.map(async r => JSON.parse(new TextDecoder().decode(await decryptPayload(r.body, b)))));
    return { ...s, endpoint, messages };
  }

  it('sendet eine Erinnerung genau einmal', async () => {
    const s = await withDevice(data({}, { channel: 'push' }));
    s.setNow(berlin(8, 45));
    await s.cron();
    expect(await s.messages()).toEqual([{ title: 'Steuer', body: 'um 09:00 (in 15 min)', tag: 'reminder:b2', kind: 'reminder', date: '2026-12-11', block: 'b2' }]);
    await s.cron();
    s.setNow(berlin(9));
    await s.cron();
    expect(s.push.reqs).toHaveLength(1);
    expect(s.db.raw.prepare('SELECT key FROM push_sent').all().map(r => r.key)).toEqual(['r:b:b2:2026-12-11:540:10']);
  });

  it('nichts ohne Gerät, ohne Secrets, in der Ruhezeit oder mit aktivem Apple-Abgleich', async () => {
    const s = await withDevice(data({}, { missed: false }), true);
    s.setNow(berlin(8, 45));
    await s.cron();
    expect(s.push.reqs).toHaveLength(0);
    const q = await withDevice(data({}, { channel: 'push', quietFrom: 8 * 60, quietTo: 9 * 60 }));
    q.setNow(berlin(8, 45));
    await q.cron();
    expect(q.push.reqs).toHaveLength(0);
    const n = await setup({ vapid: false });
    await saveDoc(n.db, 0, data({}, { channel: 'push' }));
    n.setNow(berlin(8, 45));
    await n.cron();
    expect(n.push.reqs).toHaveLength(0);
  });

  it('entfernt Geräte bei 404/410 und versucht es bei 5xx erneut', async () => {
    const s = await withDevice(data({}, { channel: 'push' }));
    s.push.status.set(s.endpoint, 503);
    s.setNow(berlin(8, 45));
    await s.cron();
    expect(s.db.raw.prepare('SELECT COUNT(*) AS n FROM push_sent').get()!.n).toBe(0);
    const row = s.db.raw.prepare('SELECT failures, last_error FROM push_subscriptions').get()!;
    expect(row).toEqual({ failures: 1, last_error: 'Push-Dienst antwortete mit 503' });
    s.push.status.set(s.endpoint, 410);
    s.setNow(berlin(8, 50));
    await s.cron();
    expect(s.push.reqs).toHaveLength(2);
    expect(s.db.raw.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()!.n).toBe(0);
  });

  it('liest das Dokument nur bei neuer Version neu ein', async () => {
    const s = await withDevice(data({}, { channel: 'push' }));
    s.setNow(berlin(6));
    await s.cron();
    const cache1 = s.db.raw.prepare("SELECT value FROM kv WHERE key = 'push:cache'").get()!.value as string;
    s.setNow(berlin(6, 15));
    await s.cron();
    expect(s.db.raw.prepare("SELECT value FROM kv WHERE key = 'push:cache'").get()!.value).toBe(cache1);
    // Block erledigt (neue Version) → neu berechnet, keine Erinnerung mehr
    const d = data({}, { channel: 'push' });
    d.blocks[1].status = 'done';
    await saveDoc(s.db, 1, d);
    s.setNow(berlin(8, 50));
    await s.cron();
    expect(JSON.parse(s.db.raw.prepare("SELECT value FROM kv WHERE key = 'push:cache'").get()!.value as string).version).toBe(2);
    expect(s.push.reqs).toHaveLength(0);
  });
});
