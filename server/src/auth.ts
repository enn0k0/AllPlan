/** Anmeldung für genau einen Nutzer: Passwortvergleich, Sitzungen, Rate-Limit. */
import type { Db } from './db';

export const SESSION_DAYS = 90;
export const MAX_FAILURES_PER_HOUR = 10;
const HOUR = 3600_000;

const enc = new TextEncoder();

export async function sha256(input: string | Uint8Array): Promise<Uint8Array> {
  const data = typeof input === 'string' ? enc.encode(input) : input;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

export function base64url(b: Uint8Array): string {
  let bin = '';
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Zeitkonstanter Vergleich: beide Seiten erst hashen, dann gleich lange Byte-Folgen vollständig vergleichen. */
export async function passwordMatches(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function newToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return base64url(b);
}

export const tokenHash = async (token: string) => toHex(await sha256(token));

export async function createSession(db: Db, now = Date.now()): Promise<string> {
  const token = newToken();
  await db
    .prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)')
    .bind(await tokenHash(token), now, now + SESSION_DAYS * 24 * HOUR)
    .run();
  // abgelaufene Sitzungen nebenbei aufräumen
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
  return token;
}

export async function verifySession(db: Db, token: string, now = Date.now()): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const row = await db
    .prepare('SELECT expires_at FROM sessions WHERE token_hash = ?')
    .bind(await tokenHash(token))
    .first<{ expires_at: number }>();
  return !!row && row.expires_at > now;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await tokenHash(token)).run();
}

export async function failureCount(db: Db, ip: string, now = Date.now()): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND at > ?')
    .bind(ip, now - HOUR)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function recordFailure(db: Db, ip: string, now = Date.now()): Promise<void> {
  await db.batch([
    db.prepare('INSERT INTO login_failures (ip, at) VALUES (?, ?)').bind(ip, now),
    db.prepare('DELETE FROM login_failures WHERE at <= ?').bind(now - HOUR),
  ]);
}

/**
 * Schlüssel für das Rate-Limit. IPv4: die Adresse. IPv6: nur das /64-Präfix – ein Anschluss bekommt meist ein
 * ganzes /64 (2^64 Adressen); je Adresse zu zählen, ließe sich durch Adresswechsel beliebig umgehen.
 */
export function rateLimitKey(ip: string | null | undefined): string {
  const a = (ip ?? '').trim().toLowerCase();
  if (!a) return 'unbekannt';
  if (!a.includes(':')) return a;
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(a)) return a.slice(7); // IPv4 in IPv6-Schreibweise
  const [head, tail = ''] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = a.includes('::') && tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return a;
  return `${groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export type LoginResult = { ok: true; token: string } | { ok: false; status: 401 | 429 | 500; error: string };

export async function login(db: Db, expected: string | undefined, password: unknown, ip: string, now = Date.now()): Promise<LoginResult> {
  if (!expected) return { ok: false, status: 500, error: 'APP_PASSWORD ist auf dem Server nicht gesetzt.' };
  if ((await failureCount(db, ip, now)) >= MAX_FAILURES_PER_HOUR) {
    return { ok: false, status: 429, error: 'Zu viele Fehlversuche. Bitte in einer Stunde erneut versuchen.' };
  }
  if (typeof password !== 'string' || !(await passwordMatches(password, expected))) {
    await recordFailure(db, ip, now);
    return { ok: false, status: 401, error: 'Falsches Passwort.' };
  }
  return { ok: true, token: await createSession(db, now) };
}

export function bearer(req: Request): string | null {
  const h = req.headers.get('Authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : null;
}
