/**
 * Web Push: Abonnements (D1), Versand an Push-Dienste, Cron-Schritt.
 *
 * Sparsam für Workers Free (10 ms CPU je Aufruf, 100 000 D1-Schreibvorgänge am Tag):
 *  - ohne Abonnement oder ohne VAPID-Secrets: eine einzige Abfrage, sonst nichts
 *  - das Planer-Dokument wird nur gelesen und ausgewertet, wenn sich seine Version geändert hat (oder spätestens
 *    alle 6 h bzw. bei Tageswechsel); sonst reichen die zwischengespeicherten Kandidaten (kv „push:cache“)
 *  - je Lauf höchstens eine Nachricht je Gerät (fällige Mitteilungen werden zusammengefasst), VAPID-JWT je Push-Dienst
 *    einmal je Lauf signiert
 *  - geschrieben wird nur, wenn tatsächlich etwas gesendet wurde (Schlüssel in push_sent, Status des Geräts)
 */
import type { Db } from '../db';
import { kvGet, kvSet } from '../db';
import { loadDoc, PLANNER } from '../doc';
import { toDateMin, todayIn } from '../time';
import { audienceOf, b64urlDecode, encryptPayload, isP256Point, VapidKeys, vapidAuthorization, vapidJwt, vapidProblem } from './crypto';
import { buildCandidates, Candidate, combine, EARLY_MS, encodeMessage, inQuietHours, notifySettings, NotifySettings, PushMessage, REBUILD_MS, selectDue } from './plan';

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: Uint8Array }) => Promise<{ status: number; text(): Promise<string> }>;

export const pushFetch: FetchFn = (url, init) => fetch(url, { ...init, redirect: 'manual' });

export const MAX_SUBSCRIPTIONS = 10;
/** Höchstens so viele Geräte je Lauf (Workers Free: 50 Unteranfragen je Aufruf, der Rest gehört dem Apple-Abgleich). */
export const MAX_SENDS_PER_RUN = 10;
const SENT_KEEP_MS = 7 * 86400_000;

// ------------------------------------------------------------------------------------------- Abonnements

export interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string | null;
  user_agent: string | null;
  created_at: number;
  last_success: number | null;
  last_error: string | null;
  failures: number;
}

/** Bekannte Push-Dienste (Chrome/Edge/Android, Firefox, Windows, Safari/iOS). Nur dorthin sendet der Server. */
const PUSH_HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
];

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Prüft die Adresse eines Abonnements: https, ohne Zugangsdaten und Port, bekannter Push-Dienst (verhindert, dass
 * der Server Anfragen an beliebige Adressen schickt). `allowLoopback`: nur für lokale Tests (PUSH_ALLOW_LOOPBACK).
 */
export function endpointProblem(endpoint: unknown, allowLoopback = false): string | null {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1024) return 'endpoint fehlt oder ist zu lang.';
  let u: URL;
  try { u = new URL(endpoint); } catch { return 'endpoint ist keine gültige Adresse.'; }
  if (u.username || u.password) return 'endpoint darf keine Zugangsdaten enthalten.';
  if (allowLoopback && LOOPBACK.has(u.hostname) && (u.protocol === 'http:' || u.protocol === 'https:')) return null;
  if (u.protocol !== 'https:') return 'endpoint muss mit https:// beginnen.';
  if (u.port) return 'endpoint darf keinen Port enthalten.';
  if (!PUSH_HOSTS.some(r => r.test(u.hostname))) return `Unbekannter Push-Dienst: ${u.hostname}`;
  return null;
}

export interface SubscribeInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  label?: string;
  userAgent?: string;
}

/** Prüft die Schlüssel des Browsers (base64url; P-256-Punkt mit 65 Bytes, auth 16 Bytes). */
export function keysProblem(p256dh: unknown, auth: unknown): string | null {
  if (typeof p256dh !== 'string' || p256dh.length > 200 || typeof auth !== 'string' || auth.length > 100) return 'keys.p256dh und keys.auth fehlen.';
  try {
    if (!isP256Point(b64urlDecode(p256dh))) return 'keys.p256dh ist kein P-256-Schlüssel.';
    if (b64urlDecode(auth).length !== 16) return 'keys.auth muss 16 Bytes lang sein.';
  } catch {
    return 'keys sind kein gültiges base64url.';
  }
  return null;
}

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max) : '') || null;

export const newId = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
};

/** Legt ein Abonnement an oder aktualisiert es (gleicher endpoint → gleiche id). */
export async function upsertSubscription(db: Db, s: SubscribeInput, now: number): Promise<{ id: string; created: boolean } | { error: string }> {
  const existing = await db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').bind(s.endpoint).first<{ id: string }>();
  const label = clean(s.label, 60);
  const ua = clean(s.userAgent, 200);
  if (existing) {
    await db.prepare('UPDATE push_subscriptions SET p256dh = ?, auth = ?, label = COALESCE(?, label), user_agent = ?, failures = 0, last_error = NULL WHERE id = ?')
      .bind(s.p256dh, s.auth, label, ua, existing.id).run();
    return { id: existing.id, created: false };
  }
  const n = await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>();
  if (Number(n?.n ?? 0) >= MAX_SUBSCRIPTIONS) return { error: `Höchstens ${MAX_SUBSCRIPTIONS} Geräte – bitte erst ein altes Gerät entfernen.` };
  const id = newId();
  await db.prepare('INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, user_agent, created_at, failures) VALUES (?, ?, ?, ?, ?, ?, ?, 0)')
    .bind(id, s.endpoint, s.p256dh, s.auth, label, ua, now).run();
  return { id, created: true };
}

export async function deleteSubscription(db: Db, by: { id?: string; endpoint?: string }): Promise<number> {
  const r = by.id
    ? await db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(by.id).run()
    : await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(by.endpoint ?? '').run();
  return r.meta.changes ?? 0;
}

export async function listSubscriptions(db: Db): Promise<SubscriptionRow[]> {
  return (await db.prepare('SELECT * FROM push_subscriptions ORDER BY created_at').all<SubscriptionRow>()).results;
}

/** Für die App: ohne Schlüssel, endpoint nur als Host. */
export const publicSubscription = (r: SubscriptionRow) => {
  let host = '';
  try { host = new URL(r.endpoint).hostname; } catch { /* egal */ }
  return {
    id: r.id, label: r.label, userAgent: r.user_agent, host, createdAt: r.created_at,
    lastSuccess: r.last_success, lastError: r.last_error,
  };
};

// ------------------------------------------------------------------------------------------- Versand

export function vapidFromEnv(env: { VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }): VapidKeys | null {
  const k = { publicKey: env.VAPID_PUBLIC_KEY?.trim() ?? '', privateKey: env.VAPID_PRIVATE_KEY?.trim() ?? '', subject: env.VAPID_SUBJECT?.trim() ?? '' };
  return vapidProblem(k) ? null : k;
}

export type SendOutcome = 'ok' | 'gone' | 'failed';

export interface SendResult {
  id: string;
  outcome: SendOutcome;
  status: number;
}

export interface Sender {
  send(sub: SubscriptionRow, msg: PushMessage, opts?: { ttl?: number; urgency?: 'high' | 'normal' | 'low' }): Promise<SendResult>;
  /** Zahl der Netzwerkanfragen bisher. */
  readonly requests: number;
}

/** Sender mit VAPID-JWT-Zwischenspeicher je Push-Dienst (ein Signiervorgang je Dienst und Lauf). */
export function createSender(keys: VapidKeys, fetchFn: FetchFn, now: number): Sender {
  const jwts = new Map<string, Promise<string>>();
  let requests = 0;
  return {
    get requests() { return requests; },
    async send(sub, msg, opts = {}) {
      try {
        const aud = audienceOf(sub.endpoint);
        let jwt = jwts.get(aud);
        if (!jwt) { jwt = vapidJwt(keys, aud, now); jwts.set(aud, jwt); }
        const body = await encryptPayload({ p256dh: sub.p256dh, auth: sub.auth }, encodeMessage(msg));
        requests++;
        const res = await fetchFn(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: vapidAuthorization(await jwt, keys.publicKey),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(Math.max(60, Math.min(opts.ttl ?? 3600, 86400))),
            Urgency: opts.urgency ?? 'normal',
          },
          body,
        });
        const outcome: SendOutcome = res.status >= 200 && res.status < 300 ? 'ok' : res.status === 404 || res.status === 410 ? 'gone' : 'failed';
        return { id: sub.id, outcome, status: res.status };
      } catch {
        return { id: sub.id, outcome: 'failed', status: 0 };
      }
    },
  };
}

/** Ergebnis eines Versands festhalten: 404/410 → Abonnement löschen; sonst Status (ein Schreibvorgang je Gerät). */
export async function recordResults(db: Db, results: SendResult[], now: number): Promise<void> {
  const stmts = results.map(r =>
    r.outcome === 'gone'
      ? db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(r.id)
      : r.outcome === 'ok'
        ? db.prepare('UPDATE push_subscriptions SET last_success = ?, last_error = NULL, failures = 0 WHERE id = ?').bind(now, r.id)
        : db.prepare('UPDATE push_subscriptions SET last_error = ?, failures = failures + 1 WHERE id = ?')
          .bind(r.status ? `Push-Dienst antwortete mit ${r.status}` : 'Push-Dienst nicht erreichbar', r.id),
  );
  if (stmts.length) await db.batch(stmts);
}

// ------------------------------------------------------------------------------------------- Cron

export const CACHE_KEY = 'push:cache';

interface CacheEntry {
  version: number;
  /** Apple-Abgleich aktiv beim Erstellen (bestimmt, ob Erinnerungen per Push kommen). */
  apple?: boolean;
  today: string;
  built: number;
  settings: NotifySettings;
  cands: Candidate[];
}

export interface PushRunDeps {
  db: Db;
  tz: string;
  now: number;
  keys: VapidKeys | null;
  fetch: FetchFn;
  /**
   * Apple-Abgleich eingerichtet und eingeschaltet: Erinnerungen kommen dann über Apple Kalender (VALARM), nicht
   * per Push (siehe reminderChannel). Fehlt = nein.
   */
  appleActive?: boolean;
}

export interface PushRunSummary {
  skipped?: string;
  devices: number;
  due: number;
  sent: number;
  removed: number;
  /** Netzwerkanfragen (für das Budget des Apple-Abgleichs im selben Lauf). */
  requests: number;
  rebuilt: boolean;
}

/** Kandidaten aus dem Zwischenspeicher oder neu aus dem Planer-Dokument. */
async function candidates(db: Db, tz: string, now: number, apple: boolean): Promise<{ entry: CacheEntry | null; rebuilt: boolean }> {
  const row = await db.prepare('SELECT version FROM docs WHERE name = ?').bind(PLANNER).first<{ version: number }>();
  if (!row) return { entry: null, rebuilt: false };
  const version = Number(row.version);
  const today = todayIn(tz, now);
  const cached = await kvGet<CacheEntry>(db, CACHE_KEY);
  if (cached && cached.version === version && cached.today === today && !!cached.apple === apple && now - cached.built < REBUILD_MS && now >= cached.built) {
    return { entry: cached, rebuilt: false };
  }
  const doc = await loadDoc(db, PLANNER);
  if (!doc.data) return { entry: null, rebuilt: false };
  const entry: CacheEntry = {
    version: doc.version, today, built: now, apple,
    settings: notifySettings(doc.data.settings, apple), cands: buildCandidates(doc.data, tz, now, apple),
  };
  await kvSet(db, CACHE_KEY, entry);
  return { entry, rebuilt: true };
}

/** Ein Cron-Lauf: fällige Mitteilungen ermitteln, je Gerät eine Nachricht senden, Gesendetes merken. */
export async function runPush(d: PushRunDeps): Promise<PushRunSummary> {
  const sum: PushRunSummary = { devices: 0, due: 0, sent: 0, removed: 0, requests: 0, rebuilt: false };
  if (!d.keys) return { ...sum, skipped: 'VAPID nicht eingerichtet' };
  const subs = (await d.db.prepare('SELECT * FROM push_subscriptions ORDER BY last_success DESC LIMIT ?').bind(MAX_SENDS_PER_RUN).all<SubscriptionRow>()).results;
  sum.devices = subs.length;
  if (!subs.length) return { ...sum, skipped: 'keine Geräte' };

  const { entry, rebuilt } = await candidates(d.db, d.tz, d.now, !!d.appleActive);
  sum.rebuilt = rebuilt;
  if (!entry) return { ...sum, skipped: 'keine Daten' };
  const quiet = inQuietHours(entry.settings, toDateMin(d.now, d.tz).min);
  // Zuerst ohne DB-Abfrage grob filtern; nur für die Übrigen nachsehen, ob schon gesendet
  const maybe = entry.cands.filter(c => c.at - EARLY_MS <= d.now && d.now < c.until);
  if (!maybe.length) return sum;
  const keys = maybe.map(c => c.key);
  const sent = new Set<string>();
  // D1 erlaubt höchstens 100 gebundene Werte je Abfrage
  for (let i = 0; i < keys.length; i += 90) {
    const part = keys.slice(i, i + 90);
    const rows = (await d.db.prepare(`SELECT key FROM push_sent WHERE key IN (${part.map(() => '?').join(',')})`).bind(...part).all<{ key: string }>()).results;
    for (const r of rows) sent.add(r.key);
  }
  const { due, alsoMark } = selectDue(maybe, d.now, sent, quiet);
  sum.due = due.length;
  const msg = combine(due, d.now);
  if (!msg) return sum;

  const sender = createSender(d.keys, d.fetch, d.now);
  const urgent = due.some(c => c.kind === 'reminder');
  const ttl = Math.max(60, Math.round((Math.min(...due.map(c => c.until)) - d.now) / 1000));
  const results = await Promise.all(subs.map(s => sender.send(s, msg, { ttl, urgency: urgent ? 'high' : 'normal' })));
  sum.requests = sender.requests;
  sum.sent = results.filter(r => r.outcome === 'ok').length;
  sum.removed = results.filter(r => r.outcome === 'gone').length;
  await recordResults(d.db, results, d.now);

  // Als gesendet merken, wenn mindestens ein Gerät sie bekommen hat oder kein Gerät mehr erreichbar ist (sonst im
  // nächsten Lauf erneut versuchen, solange sie noch aktuell sind).
  if (sum.sent > 0 || results.every(r => r.outcome === 'gone')) {
    const mark = [...due.map(c => c.key), ...alsoMark];
    await d.db.batch([
      ...mark.map(k => d.db.prepare('INSERT OR IGNORE INTO push_sent (key, at) VALUES (?, ?)').bind(k, d.now)),
      d.db.prepare('DELETE FROM push_sent WHERE at < ?').bind(d.now - SENT_KEEP_MS),
    ]);
  }
  return sum;
}

/** Testnachricht an ein Gerät oder alle. */
export async function sendTest(db: Db, keys: VapidKeys, fetchFn: FetchFn, now: number, id?: string): Promise<SendResult[]> {
  const subs = id
    ? (await db.prepare('SELECT * FROM push_subscriptions WHERE id = ?').bind(id).all<SubscriptionRow>()).results
    : (await db.prepare('SELECT * FROM push_subscriptions ORDER BY created_at LIMIT ?').bind(MAX_SENDS_PER_RUN).all<SubscriptionRow>()).results;
  const sender = createSender(keys, fetchFn, now);
  const msg: PushMessage = { title: 'AllPlan', body: 'Testnachricht – Mitteilungen funktionieren.', tag: 'test', kind: 'test' };
  const results = await Promise.all(subs.map(s => sender.send(s, msg, { ttl: 300, urgency: 'high' })));
  await recordResults(db, results, now);
  return results;
}
