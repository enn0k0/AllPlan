/**
 * Minimaler OAuth-2.1-Autorisierungsserver für den MCP-Zugang (claude.ai „Custom Connector“, Claude Code u. a.).
 *
 *  - Metadaten: RFC 9728 (Protected Resource) und RFC 8414 (Authorization Server)
 *  - Dynamische Client-Registrierung (RFC 7591), begrenzt (Anzahl gesamt und je IP)
 *  - /oauth/authorize: serverseitig gerenderte Seite, fragt das APP_PASSWORD ab (gleiches Fehlversuch-Limit wie
 *    die App-Anmeldung), zeigt Client-Name und Ziel-Host; CSRF-Schutz per Double-Submit-Cookie + Origin-Prüfung
 *  - /oauth/token: nur authorization_code mit PKCE S256 und refresh_token (rotierend, mit Reuse-Detection: ein altes
 *    Refresh-Token oder ein zweites Einlösen eines Codes widerruft die Verbindung)
 *  - Tokens landen gehasht in api_tokens (kind = 'oauth') und sind in der Token-Liste widerrufbar.
 */
import type { Db } from './db';
import { base64url, failureCount, MAX_FAILURES_PER_HOUR, passwordMatches, rateLimitKey, recordFailure, sha256, tokenHash } from './auth';
import { ACCESS_PREFIX, activeTokenCount, MAX_ACTIVE_TOKENS, randomSecret, REFRESH_PREFIX, shortId, TokenRow } from './tokens';

export const OAUTH_SCOPES = ['projects:read', 'projects:write'] as const;
export const ACCESS_TTL = 3600_000;
export const REFRESH_TTL = 60 * 86_400_000;
export const CODE_TTL = 5 * 60_000;
export const MAX_CLIENTS = 50;
export const MAX_CLIENTS_PER_IP_HOUR = 10;
/** Unbenutzte Clients (ohne aktive Verbindung) werden nach 1 Tag gelöscht – bei vollem Kontingent schon nach 10 min. */
export const CLIENT_IDLE_TTL = 86_400_000;
export const CLIENT_IDLE_TTL_FULL = 10 * 60_000;
/** Eingelöste Codes bleiben so lange (als „benutzt“) stehen, damit ein zweites Einlösen erkannt wird. */
export const USED_CODE_KEEP = 3600_000;
export const MAX_FORM_BYTES = 8192;

export interface OAuthEnv { DB: Db; APP_PASSWORD?: string }

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

const oauthError = (error: string, description: string, status = 400, headers: Record<string, string> = {}) =>
  jsonRes({ error, error_description: description }, status, headers);

export const resourceUrl = (origin: string) => `${origin}/mcp`;

export function protectedResourceMetadata(origin: string) {
  return {
    resource: resourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'AllPlan',
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
  };
}

// ------------------------------------------------------------------------------------ Redirect-URIs

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
/**
 * Erlaubte Hostnamen: DNS-Namen (IDN bereits als Punycode) oder IPv6 in Klammern. Die WHATWG-URL lässt sonst Zeichen
 * wie `;`, `"`, `*` oder `,` im Host zu – der Ursprung landet in der CSP der Zustimmungsseite (form-action) und darf
 * dort keine weiteren Direktiven einschleusen.
 */
const HOST_RE = /^(?:(?=[a-z0-9.-]{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])$/;

/** Erlaubt: https (ohne Fragment, ohne Zugangsdaten) oder http nur an Loopback-Adressen. */
export function isAllowedRedirectUri(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > 500) return false;
  let u: URL;
  try { u = new URL(s); } catch { return false; }
  if (u.hash || s.includes('#') || u.username || u.password) return false;
  if (!HOST_RE.test(u.hostname)) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

interface ClientRow {
  client_id: string;
  name: string;
  redirect_uris: string;
  auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  secret_hash: string | null;
  created_at: number;
}

const getClient = (db: Db, id: string) =>
  id.length <= 100 ? db.prepare('SELECT * FROM oauth_clients WHERE client_id = ?').bind(id).first<ClientRow>() : Promise.resolve(null);

// ------------------------------------------------------------------------------------ Registrierung

export async function register(db: Db, body: unknown, ip: string, now: number): Promise<Response> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return oauthError('invalid_client_metadata', 'Body must be a JSON object.');
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5) return oauthError('invalid_redirect_uri', 'redirect_uris must contain 1–5 URIs.');
  if (!uris.every(isAllowedRedirectUri)) return oauthError('invalid_redirect_uri', 'Only https URIs or http loopback URIs (127.0.0.1, localhost, [::1]) are allowed.');
  const method = b.token_endpoint_auth_method ?? 'none';
  if (method !== 'none' && method !== 'client_secret_post' && method !== 'client_secret_basic') {
    return oauthError('invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
  }
  if (b.grant_types !== undefined && (!Array.isArray(b.grant_types) || !b.grant_types.every(g => g === 'authorization_code' || g === 'refresh_token'))) {
    return oauthError('invalid_client_metadata', 'Unsupported grant_types.');
  }
  if (b.response_types !== undefined && (!Array.isArray(b.response_types) || !b.response_types.every(r => r === 'code'))) {
    return oauthError('invalid_client_metadata', 'Unsupported response_types.');
  }
  const rawName = typeof b.client_name === 'string' ? b.client_name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
  const name = (rawName || 'MCP-Client').slice(0, 80);

  // Aufräumen: Clients ohne aktive Verbindung und ohne offenen Code, älter als `idle`
  const purgeIdle = (idle: number) => db
    .prepare(`DELETE FROM oauth_clients WHERE created_at < ? AND client_id NOT IN
      (SELECT client_id FROM api_tokens WHERE client_id IS NOT NULL AND revoked_at IS NULL)
      AND client_id NOT IN (SELECT client_id FROM oauth_codes WHERE used_at IS NULL AND expires_at > ?)`)
    .bind(now - idle, now)
    .run();
  await purgeIdle(CLIENT_IDLE_TTL);
  const countQuery = () => db
    .prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN ip = ? AND created_at > ? THEN 1 ELSE 0 END) AS mine FROM oauth_clients')
    .bind(ip, now - 3600_000)
    .first<{ total: number; mine: number | null }>();
  let counts = await countQuery();
  if (Number(counts?.mine ?? 0) >= MAX_CLIENTS_PER_IP_HOUR) return oauthError('invalid_client_metadata', 'Too many registrations, try again later.', 429, { 'Retry-After': '3600' });
  if (Number(counts?.total ?? 0) >= MAX_CLIENTS) {
    // Kontingent voll (z. B. Registrierungs-Spam über viele Adressen): unbenutzte Clients schon nach 10 min freigeben,
    // damit eine echte Verbindung nicht einen Tag lang blockiert ist. Die Schreiblast bleibt durch MAX_CLIENTS je
    // 10 min begrenzt.
    await purgeIdle(CLIENT_IDLE_TTL_FULL);
    counts = await countQuery();
    if (Number(counts?.total ?? 0) >= MAX_CLIENTS) return oauthError('invalid_client_metadata', 'Too many registered clients, try again later.', 429, { 'Retry-After': '600' });
  }

  const clientId = shortId('mcp_');
  let secret: string | undefined;
  if (method !== 'none') secret = randomSecret('aps_');
  await db
    .prepare('INSERT INTO oauth_clients (client_id, name, redirect_uris, auth_method, secret_hash, created_at, ip) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(clientId, name, JSON.stringify(uris), method, secret ? await tokenHash(secret) : null, now, ip)
    .run();
  return jsonRes({
    client_id: clientId,
    client_name: name,
    redirect_uris: uris,
    token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    client_id_issued_at: Math.floor(now / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  }, 201);
}

// ------------------------------------------------------------------------------------ Autorisierung

interface AuthzParams {
  client: ClientRow;
  redirectUri: string;
  state: string | null;
  challenge: string;
  scopes: string[];
  resource: string | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function htmlPage(title: string, body: string, status: number, opts: { formAction?: string; cookie?: string } = {}): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    // Kein Skript, keine fremden Ressourcen; Formular nur an uns selbst (und die Weiterleitung danach)
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${opts.formAction ? ` ${opts.formAction}` : ''}; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  };
  if (opts.cookie) headers['Set-Cookie'] = opts.cookie;
  const doc = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.45 -apple-system,system-ui,sans-serif;background:#f4f4f6;color:#1c1c1e;margin:0;padding:24px}
main{max-width:440px;margin:0 auto;background:#fff;border-radius:14px;padding:24px;box-shadow:0 1px 4px rgba(0,0,0,.08)}
h1{font-size:20px;margin:0 0 12px}code{background:#eee;padding:1px 4px;border-radius:4px;word-break:break-all}
label{display:block;margin:16px 0 6px;font-weight:600}input[type=password]{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border:1px solid #bbb;border-radius:8px}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;font-size:16px;padding:11px;border-radius:8px;border:0;cursor:pointer}
.ok{background:#0a84ff;color:#fff}.no{background:#e5e5ea}.err{color:#c00;font-weight:600}.hint{color:#555;font-size:14px}
@media (prefers-color-scheme:dark){body{background:#000;color:#eee}main{background:#1c1c1e}code{background:#333}.no{background:#3a3a3c;color:#eee}input[type=password]{background:#2c2c2e;color:#eee;border-color:#555}.hint{color:#aaa}}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(doc, { status, headers });
}

const errorPage = (msg: string, status = 400, back?: string) =>
  htmlPage('AllPlan – Fehler', `<h1>AllPlan</h1><p class="err">${esc(msg)}</p>${back
    ? `<p class="hint"><a href="${esc(back)}" rel="noreferrer">Zurück zu / back to <code>${esc(new URL(back).host)}</code></a></p>`
    : ''}`, status);

/** Liest einen Formular-Body höchstens `max` Bytes weit (auch ohne/mit falschem Content-Length). */
async function readForm(req: Request, max = MAX_FORM_BYTES): Promise<URLSearchParams | null> {
  if (Number(req.headers.get('Content-Length') ?? '0') > max) return null;
  if (!req.body) return new URLSearchParams();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new URLSearchParams(new TextDecoder().decode(buf));
}

function withParams(uri: string, params: Record<string, string | null>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

const redirectTo = (uri: string, params: Record<string, string | null>) =>
  new Response(null, { status: 302, headers: { Location: withParams(uri, params), 'Referrer-Policy': 'no-referrer' } });

const sameResource = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/**
 * Prüft die Parameter. Fehler werden NIE automatisch weitergeleitet, sondern als Seite gezeigt: Jeder kann per DCR
 * einen Client mit beliebiger https-Redirect-URI registrieren – eine automatische Fehler-Weiterleitung wäre damit
 * eine offene Weiterleitung über unsere Domain (RFC 9700 §4.11.2). Bei Fehlern nach geprüfter Redirect-URI zeigt die
 * Seite einen Link zurück (mit `error`), den der Nutzer selbst anklickt.
 */
async function parseAuthz(db: Db, p: URLSearchParams, origin: string): Promise<{ ok: true; v: AuthzParams } | { ok: false; res: Response }> {
  const clientId = p.get('client_id') ?? '';
  const client = clientId ? await getClient(db, clientId) : null;
  if (!client) return { ok: false, res: errorPage('Unbekannter Client (client_id). / Unknown client.') };
  const redirectUri = p.get('redirect_uri') ?? '';
  const registered = JSON.parse(client.redirect_uris) as string[];
  // Exakter Vergleich mit einer registrierten URI
  if (!redirectUri || !registered.includes(redirectUri)) return { ok: false, res: errorPage('redirect_uri passt nicht zur Registrierung. / redirect_uri mismatch.') };
  const state = p.get('state');
  const back = (error: string, desc: string) => {
    const loc = withParams(redirectUri, { error, error_description: desc, state: state && state.length <= 500 ? state : null, iss: origin });
    return { ok: false as const, res: errorPage(`${error}: ${desc}`, 400, loc) };
  };
  if (p.get('response_type') !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
  const challenge = p.get('code_challenge') ?? '';
  if (p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return back('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
  }
  const scopeParam = (p.get('scope') ?? '').trim();
  const scopes = scopeParam ? [...new Set(scopeParam.split(/\s+/))] : [...OAUTH_SCOPES];
  if (!scopes.every(s => (OAUTH_SCOPES as readonly string[]).includes(s))) return back('invalid_scope', `Allowed scopes: ${OAUTH_SCOPES.join(' ')}`);
  const resource = p.get('resource');
  if (resource && !sameResource(resource, resourceUrl(origin)) && !sameResource(resource, origin)) {
    return back('invalid_target', 'Unknown resource.');
  }
  if (state && state.length > 500) return back('invalid_request', 'state too long.');
  return { ok: true, v: { client, redirectUri, state, challenge, scopes, resource } };
}

const SCOPE_TEXT: Record<string, string> = {
  'projects:read': 'Projekte und Aufgaben lesen / read projects and tasks',
  'projects:write': 'Aufgaben anlegen und ändern / create and change tasks',
};

function consentPage(v: AuthzParams, csrf: string, opts: { error?: string; secure: boolean; status?: number }): Response {
  const host = new URL(v.redirectUri).host;
  const hidden: Record<string, string> = {
    response_type: 'code', client_id: v.client.client_id, redirect_uri: v.redirectUri, code_challenge: v.challenge,
    code_challenge_method: 'S256', scope: v.scopes.join(' '), csrf,
  };
  if (v.state != null) hidden.state = v.state;
  if (v.resource) hidden.resource = v.resource;
  const body = `<h1>AllPlan: Zugriff erlauben? <span class="hint">/ Allow access?</span></h1>
<p><b>${esc(v.client.name)}</b> möchte auf deine AllPlan-Projekte zugreifen. / wants to access your AllPlan projects.</p>
<p class="hint">Weiterleitung an / redirects to: <code>${esc(host)}</code></p>
<ul>${v.scopes.map(s => `<li>${esc(SCOPE_TEXT[s] ?? s)}</li>`).join('')}</ul>
<p class="hint">Nur erlauben, wenn du diese Verbindung gerade selbst angelegt hast. Widerrufen jederzeit in der App unter Einstellungen → Tokens. / Only allow if you just set up this connection yourself. You can revoke it any time in the app.</p>
${opts.error ? `<p class="err">${esc(opts.error)}</p>` : ''}
<form method="post" action="/oauth/authorize">
${Object.entries(hidden).map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`).join('\n')}
<label for="pw">AllPlan-Passwort / password</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autofocus>
<div class="row"><button class="no" name="decision" value="deny">Ablehnen / Deny</button>
<button class="ok" name="decision" value="allow">Erlauben / Allow</button></div>
</form>`;
  const cookie = `ap_oauth_csrf=${csrf}; Path=/oauth; HttpOnly; SameSite=Strict; Max-Age=1800${opts.secure ? '; Secure' : ''}`;
  return htmlPage('AllPlan – Zugriff erlauben', body, opts.status ?? 200, { formAction: new URL(v.redirectUri).origin, cookie });
}

const cookieValue = (req: Request, name: string) => {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
};

const newCsrf = () => randomSecret('');

export async function authorizeGet(_req: Request, env: OAuthEnv, url: URL): Promise<Response> {
  if (!env.APP_PASSWORD) return errorPage('APP_PASSWORD ist auf dem Server nicht gesetzt.', 500);
  const r = await parseAuthz(env.DB, url.searchParams, url.origin);
  if (!r.ok) return r.res;
  return consentPage(r.v, newCsrf(), { secure: url.protocol === 'https:' });
}

async function constantEq(a: string, b: string) {
  return a.length > 0 && (await passwordMatches(a, b));
}

export async function authorizePost(req: Request, env: OAuthEnv, url: URL, now: number): Promise<Response> {
  if (!env.APP_PASSWORD) return errorPage('APP_PASSWORD ist auf dem Server nicht gesetzt.', 500);
  // Formular nur von unserer eigenen Seite
  const origin = req.headers.get('Origin');
  if (origin && origin !== url.origin) return errorPage('Ursprung nicht erlaubt. / Origin not allowed.', 403);
  const ct = req.headers.get('Content-Type') ?? '';
  if (!ct.startsWith('application/x-www-form-urlencoded')) return errorPage('Ungültige Anfrage.', 415);
  const form = await readForm(req);
  if (!form) return errorPage('Anfrage zu groß.', 413);
  const r = await parseAuthz(env.DB, form, url.origin);
  if (!r.ok) return r.res;
  const v = r.v;
  const secure = url.protocol === 'https:';
  const csrfCookie = cookieValue(req, 'ap_oauth_csrf') ?? '';
  const csrfField = form.get('csrf') ?? '';
  if (!(await constantEq(csrfField, csrfCookie))) {
    return consentPage(v, newCsrf(), { secure, error: 'Sitzung abgelaufen – bitte erneut versuchen. / Session expired, please try again.', status: 403 });
  }
  if (form.get('decision') !== 'allow') {
    return redirectTo(v.redirectUri, { error: 'access_denied', error_description: 'The user denied access.', state: v.state, iss: url.origin });
  }
  const ip = rateLimitKey(req.headers.get('CF-Connecting-IP'));
  if ((await failureCount(env.DB, ip, now)) >= MAX_FAILURES_PER_HOUR) {
    return consentPage(v, newCsrf(), { secure, error: 'Zu viele Fehlversuche. Bitte in einer Stunde erneut versuchen. / Too many attempts.', status: 429 });
  }
  const pw = form.get('password') ?? '';
  if (!(await passwordMatches(pw, env.APP_PASSWORD))) {
    await recordFailure(env.DB, ip, now);
    return consentPage(v, newCsrf(), { secure, error: 'Falsches Passwort. / Wrong password.', status: 401 });
  }
  if ((await activeTokenCount(env.DB, now)) >= MAX_ACTIVE_TOKENS) {
    return redirectTo(v.redirectUri, { error: 'access_denied', error_description: 'Too many active tokens; revoke some in the app.', state: v.state, iss: url.origin });
  }
  const code = randomSecret('apc_');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(now - USED_CODE_KEEP),
    env.DB
      .prepare('INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, challenge, scopes, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(await tokenHash(code), v.client.client_id, v.redirectUri, v.challenge, JSON.stringify(v.scopes), v.resource, now + CODE_TTL),
  ]);
  return redirectTo(v.redirectUri, { code, state: v.state, iss: url.origin });
}

// ------------------------------------------------------------------------------------------ Token

/** Client-Authentifizierung am Token-Endpunkt (öffentliche Clients: nur client_id). */
async function authenticateClient(db: Db, req: Request, form: URLSearchParams): Promise<ClientRow | null> {
  let id = form.get('client_id') ?? '';
  let secret = form.get('client_secret');
  const basic = /^Basic\s+(\S+)$/i.exec(req.headers.get('Authorization') ?? '');
  if (basic) {
    try {
      const [u, ...p] = atob(basic[1]).split(':');
      id = decodeURIComponent(u);
      secret = decodeURIComponent(p.join(':'));
    } catch { return null; }
  }
  if (!id) return null;
  const client = await getClient(db, id);
  if (!client) return null;
  if (client.auth_method === 'none') return client;
  if (!secret || !client.secret_hash) return null;
  return (await constantEq(await tokenHash(secret), client.secret_hash)) ? client : null;
}

async function issueTokens(db: Db, client: ClientRow, scopes: string[], now: number, appPassword: string | undefined, codeHash: string) {
  const access = randomSecret(ACCESS_PREFIX, appPassword);
  const refresh = randomSecret(REFRESH_PREFIX, appPassword);
  const id = shortId('tok_');
  await db.batch([
    db.prepare(`INSERT INTO api_tokens (id, name, kind, token_hash, prefix, scopes, client_id, refresh_hash, access_expires_at, refresh_expires_at, created_at)
      VALUES (?, ?, 'oauth', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, client.name, await tokenHash(access), access.slice(0, 8), JSON.stringify(scopes), client.client_id,
      await tokenHash(refresh), now + ACCESS_TTL, now + REFRESH_TTL, now),
    // Für die Erkennung eines zweiten Einlösens: welche Verbindung aus diesem Code entstand
    db.prepare('UPDATE oauth_codes SET token_id = ? WHERE code_hash = ?').bind(id, codeHash),
  ]);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: scopes.join(' ') };
}

const verifierOk = (v: string) => /^[A-Za-z0-9._~-]{43,128}$/.test(v);

/** Widerruft eine OAuth-Verbindung (bei erkanntem Missbrauch: Code doppelt eingelöst, altes Refresh-Token erneut benutzt). */
const revokeGrant = (db: Db, id: string, now: number) =>
  db.prepare("UPDATE api_tokens SET revoked_at = ?, refresh_hash = NULL WHERE id = ? AND kind = 'oauth' AND revoked_at IS NULL").bind(now, id).run();

export async function token(req: Request, env: OAuthEnv, url: URL, now: number): Promise<Response> {
  const ct = req.headers.get('Content-Type') ?? '';
  if (!ct.startsWith('application/x-www-form-urlencoded')) return oauthError('invalid_request', 'Use application/x-www-form-urlencoded.');
  const form = await readForm(req);
  if (!form) return oauthError('invalid_request', 'Request too large.', 413);
  const client = await authenticateClient(env.DB, req, form);
  if (!client) return oauthError('invalid_client', 'Client authentication failed.', 401);
  const grant = form.get('grant_type');

  if (grant === 'authorization_code') {
    const code = form.get('code') ?? '';
    const verifier = form.get('code_verifier') ?? '';
    if (!code || code.length > 200 || !verifierOk(verifier)) return oauthError('invalid_request', 'code and a valid code_verifier are required.');
    // Einmalig: Code beim Einlösen als benutzt markieren (auch wenn danach etwas nicht passt)
    const codeHash = await tokenHash(code);
    const row = await env.DB
      .prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING client_id, redirect_uri, challenge, scopes, resource, expires_at')
      .bind(now, codeHash)
      .first<{ client_id: string; redirect_uri: string; challenge: string; scopes: string; resource: string | null; expires_at: number }>();
    if (!row) {
      // Zweites Einlösen: der Code ist abgefangen worden (oder der Client wiederholt) → ausgestellte Tokens widerrufen
      const used = await env.DB.prepare('SELECT token_id FROM oauth_codes WHERE code_hash = ? AND used_at IS NOT NULL').bind(codeHash).first<{ token_id: string | null }>();
      if (used?.token_id) await revokeGrant(env.DB, used.token_id, now);
      return oauthError('invalid_grant', 'Invalid or expired code.');
    }
    if (row.expires_at <= now) return oauthError('invalid_grant', 'Invalid or expired code.');
    if (row.client_id !== client.client_id) return oauthError('invalid_grant', 'Code was issued to another client.');
    if ((form.get('redirect_uri') ?? '') !== row.redirect_uri) return oauthError('invalid_grant', 'redirect_uri mismatch.');
    const resource = form.get('resource');
    if (resource && !sameResource(resource, resourceUrl(url.origin)) && !sameResource(resource, url.origin)) return oauthError('invalid_target', 'Unknown resource.');
    const expected = base64url(await sha256(verifier));
    if (!(await constantEq(expected, row.challenge))) return oauthError('invalid_grant', 'PKCE verification failed.');
    return jsonRes(await issueTokens(env.DB, client, JSON.parse(row.scopes) as string[], now, env.APP_PASSWORD, codeHash));
  }

  if (grant === 'refresh_token') {
    const refresh = form.get('refresh_token') ?? '';
    if (!refresh.startsWith(REFRESH_PREFIX) || refresh.length > 200) return oauthError('invalid_grant', 'Invalid refresh token.');
    const hash = await tokenHash(refresh);
    const row = await env.DB.prepare('SELECT * FROM api_tokens WHERE refresh_hash = ?').bind(hash).first<TokenRow>();
    if (!row) {
      // Reuse-Detection: ein bereits rotiertes Refresh-Token taucht wieder auf → gestohlen (oder Client-Fehler).
      // Die ganze Verbindung wird widerrufen; der echte Client muss sich neu verbinden (OAuth 2.1 §4.3.1).
      const stale = await env.DB
        .prepare("SELECT id FROM api_tokens WHERE prev_refresh_hash = ? AND kind = 'oauth' AND revoked_at IS NULL")
        .bind(hash)
        .first<{ id: string }>();
      if (stale) await revokeGrant(env.DB, stale.id, now);
      return oauthError('invalid_grant', 'Invalid or expired refresh token.');
    }
    if (row.revoked_at != null || (row.refresh_expires_at ?? 0) <= now) return oauthError('invalid_grant', 'Invalid or expired refresh token.');
    if (row.client_id !== client.client_id) return oauthError('invalid_grant', 'Refresh token was issued to another client.');
    let scopes = JSON.parse(row.scopes) as string[];
    const req2 = (form.get('scope') ?? '').trim();
    if (req2) {
      const want = [...new Set(req2.split(/\s+/))];
      if (!want.every(s => scopes.includes(s))) return oauthError('invalid_scope', 'Scope exceeds the original grant.');
      scopes = want;
    }
    const access = randomSecret(ACCESS_PREFIX, env.APP_PASSWORD);
    const nextRefresh = randomSecret(REFRESH_PREFIX, env.APP_PASSWORD);
    // Rotation: nur wenn das alte Refresh-Token noch aktuell ist (gleichzeitige Nutzung → nur einer gewinnt)
    const r = await env.DB
      .prepare(`UPDATE api_tokens SET token_hash = ?, prefix = ?, refresh_hash = ?, prev_refresh_hash = ?, scopes = ?, access_expires_at = ?, refresh_expires_at = ?
        WHERE id = ? AND refresh_hash = ? AND revoked_at IS NULL`)
      .bind(await tokenHash(access), access.slice(0, 8), await tokenHash(nextRefresh), hash, JSON.stringify(scopes), now + ACCESS_TTL, now + REFRESH_TTL, row.id, hash)
      .run();
    if ((r.meta.changes ?? 0) !== 1) {
      // gleichzeitig zweimal benutzt: wie Wiederverwendung behandeln
      await revokeGrant(env.DB, row.id, now);
      return oauthError('invalid_grant', 'Refresh token already used.');
    }
    return jsonRes({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: nextRefresh, scope: scopes.join(' ') });
  }

  return oauthError('unsupported_grant_type', 'Supported: authorization_code, refresh_token.');
}

/** RFC 7009: Widerruf durch den Client selbst. Antwortet immer 200 (außer bei Client-Fehlern). */
export async function revoke(req: Request, env: OAuthEnv, now: number): Promise<Response> {
  const ct = req.headers.get('Content-Type') ?? '';
  if (!ct.startsWith('application/x-www-form-urlencoded')) return oauthError('invalid_request', 'Use application/x-www-form-urlencoded.');
  const form = await readForm(req);
  if (!form) return oauthError('invalid_request', 'Request too large.', 413);
  const client = await authenticateClient(env.DB, req, form);
  if (!client) return oauthError('invalid_client', 'Client authentication failed.', 401);
  const t = form.get('token') ?? '';
  if (t && t.length <= 200) {
    const h = await tokenHash(t);
    await env.DB
      .prepare('UPDATE api_tokens SET revoked_at = ?, refresh_hash = NULL WHERE (token_hash = ? OR refresh_hash = ?) AND client_id = ? AND revoked_at IS NULL')
      .bind(now, h, h, client.client_id)
      .run();
  }
  return new Response(null, { status: 200 });
}

/** Aufräumen (Cron): abgelaufene Codes, lange abgelaufene/widerrufene OAuth-Verbindungen. */
export async function purgeOAuth(db: Db, now: number): Promise<void> {
  const month = 30 * 86_400_000;
  await db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(now - USED_CODE_KEEP).run();
  await db
    .prepare("DELETE FROM api_tokens WHERE kind = 'oauth' AND ((revoked_at IS NOT NULL AND revoked_at < ?) OR refresh_expires_at < ?)")
    .bind(now - month, now - month)
    .run();
}
