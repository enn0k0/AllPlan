/**
 * API-Tokens (für Kurzbefehle, Claude Code, andere MCP-Clients) und OAuth-Verbindungen (claude.ai).
 *
 * Gespeichert wird nur der SHA-256-Hash. Die Prüfung sucht den Hash per eindeutigem Index – ein Vergleich von
 * Geheimnissen im Klartext findet nicht statt (kein Zeitseitenkanal über den Tokeninhalt).
 */
import type { Db } from './db';
import { base64url, tokenHash } from './auth';

export const SCOPES = ['projects:read', 'projects:write', 'reminders'] as const;
export type Scope = (typeof SCOPES)[number];

export const API_PREFIX = 'ap_';
export const ACCESS_PREFIX = 'apo_';
export const REFRESH_PREFIX = 'apr_';
export const MAX_ACTIVE_TOKENS = 50;

export interface TokenInfo {
  id: string;
  name: string;
  kind: 'api' | 'oauth';
  scopes: Scope[];
  prefix: string;
  clientId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
}

export interface TokenRow {
  id: string;
  name: string;
  kind: 'api' | 'oauth';
  token_hash: string;
  prefix: string;
  scopes: string;
  client_id: string | null;
  refresh_hash: string | null;
  access_expires_at: number | null;
  refresh_expires_at: number | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export function randomSecret(prefix: string, appPassword?: string): string {
  for (;;) {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    const t = prefix + base64url(b);
    // praktisch unmöglich, aber ausdrücklich: ein Token ist nie das App-Passwort
    if (t !== appPassword) return t;
  }
}

export const shortId = (prefix: string) => {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return prefix + base64url(b);
};

export function parseScopes(v: unknown): Scope[] | null {
  if (!Array.isArray(v) || !v.length || v.length > SCOPES.length) return null;
  const out: Scope[] = [];
  for (const s of v) {
    if (typeof s !== 'string' || !(SCOPES as readonly string[]).includes(s)) return null;
    if (!out.includes(s as Scope)) out.push(s as Scope);
  }
  return out;
}

const iso = (n: number | null) => (n == null ? null : new Date(Number(n)).toISOString());

export function toInfo(r: TokenRow): TokenInfo {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    scopes: JSON.parse(r.scopes) as Scope[],
    prefix: r.prefix,
    clientId: r.client_id,
    createdAt: iso(r.created_at)!,
    lastUsedAt: iso(r.last_used_at),
    revokedAt: iso(r.revoked_at),
    expiresAt: r.kind === 'oauth' ? iso(r.refresh_expires_at) : null,
  };
}

export async function activeTokenCount(db: Db, now: number): Promise<number> {
  const r = await db
    .prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL AND (refresh_expires_at IS NULL OR refresh_expires_at > ?)')
    .bind(now)
    .first<{ n: number }>();
  return Number(r?.n ?? 0);
}

/** Legt ein API-Token an; der Klartext wird nur hier zurückgegeben. */
export async function createApiToken(db: Db, name: string, scopes: Scope[], now: number, appPassword?: string): Promise<{ token: string; info: TokenInfo }> {
  const token = randomSecret(API_PREFIX, appPassword);
  const row: TokenRow = {
    id: shortId('tok_'), name, kind: 'api', token_hash: await tokenHash(token), prefix: token.slice(0, 7),
    scopes: JSON.stringify(scopes), client_id: null, refresh_hash: null, access_expires_at: null, refresh_expires_at: null,
    created_at: now, last_used_at: null, revoked_at: null,
  };
  await db
    .prepare('INSERT INTO api_tokens (id, name, kind, token_hash, prefix, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(row.id, row.name, row.kind, row.token_hash, row.prefix, row.scopes, row.created_at)
    .run();
  return { token, info: toInfo(row) };
}

export async function listTokens(db: Db): Promise<TokenInfo[]> {
  const { results } = await db.prepare('SELECT * FROM api_tokens ORDER BY created_at DESC').all<TokenRow>();
  return results.map(toInfo);
}

/** Widerruft ein Token (sofort wirksam, auch für das Refresh-Token einer OAuth-Verbindung). */
export async function revokeToken(db: Db, id: string, now: number): Promise<boolean> {
  const r = await db
    .prepare('UPDATE api_tokens SET revoked_at = ?, refresh_hash = NULL WHERE id = ? AND revoked_at IS NULL')
    .bind(now, id)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

/** Endgültig löschen (nur bereits widerrufene Tokens; hält die Liste kurz). */
export async function deleteToken(db: Db, id: string): Promise<boolean> {
  const r = await db.prepare('DELETE FROM api_tokens WHERE id = ? AND revoked_at IS NOT NULL').bind(id).run();
  return (r.meta.changes ?? 0) === 1;
}

export interface Principal {
  tokenId: string;
  kind: 'api' | 'oauth';
  scopes: Scope[];
}

export type AuthFailure = { ok: false; status: 401 | 403 | 429; error: string; retryAfter?: number; invalidToken?: boolean };
export type AuthOk = { ok: true; principal: Principal };

export interface RateLimit { perMinute: number; perDay: number }

export const LIMIT_MCP: RateLimit = { perMinute: 60, perDay: 2000 };
export const LIMIT_REMINDERS: RateLimit = { perMinute: 30, perDay: 1000 };

/**
 * Prüft ein Bearer-Token: vorhanden, nicht widerrufen, nicht abgelaufen, Scope passt, Rate-Limit.
 * Zählt die Anfrage (1 Schreibvorgang) erst, wenn das Token gültig ist und den Scope hat.
 */
export async function authenticateToken(db: Db, token: string | null, need: Scope, limit: RateLimit, now: number): Promise<AuthOk | AuthFailure> {
  if (!token || token.length > 200 || !(token.startsWith(API_PREFIX) || token.startsWith(ACCESS_PREFIX))) {
    return { ok: false, status: 401, error: 'Token fehlt oder ist ungültig.', invalidToken: !!token };
  }
  const row = await db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').bind(await tokenHash(token)).first<TokenRow>();
  if (!row || row.revoked_at != null) return { ok: false, status: 401, error: 'Token ungültig oder widerrufen.', invalidToken: true };
  if (row.access_expires_at != null && row.access_expires_at <= now) return { ok: false, status: 401, error: 'Token abgelaufen.', invalidToken: true };
  const scopes = JSON.parse(row.scopes) as Scope[];
  if (!scopes.includes(need)) return { ok: false, status: 403, error: `Dem Token fehlt die Berechtigung „${need}“.` };
  const minute = Math.floor(now / 60_000);
  const day = Math.floor(now / 86_400_000);
  // Ein Schreibvorgang: beide Zähler (Minute/Tag) + last_used_at. SET-Ausdrücke sehen die alten Werte.
  const c = await db
    .prepare(`UPDATE api_tokens SET
        min_count = CASE WHEN min_window = ? THEN min_count + 1 ELSE 1 END, min_window = ?,
        day_count = CASE WHEN day_window = ? THEN day_count + 1 ELSE 1 END, day_window = ?,
        last_used_at = ?
      WHERE id = ? RETURNING min_count, day_count`)
    .bind(minute, minute, day, day, now, row.id)
    .first<{ min_count: number; day_count: number }>();
  if (c && Number(c.day_count) > limit.perDay) {
    return { ok: false, status: 429, error: 'Tageslimit für dieses Token erreicht.', retryAfter: Math.ceil(((day + 1) * 86_400_000 - now) / 1000) };
  }
  if (c && Number(c.min_count) > limit.perMinute) {
    return { ok: false, status: 429, error: 'Zu viele Anfragen. Bitte kurz warten.', retryAfter: Math.max(1, Math.ceil(((minute + 1) * 60_000 - now) / 1000)) };
  }
  return { ok: true, principal: { tokenId: row.id, kind: row.kind, scopes } };
}
