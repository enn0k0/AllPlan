/** OAuth 2.1 für den MCP-Zugang (claude.ai Custom Connector): Metadaten, DCR, Zustimmung, Token, Refresh. */
import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { BASE, mcpClient, ORIGIN, PASSWORD, setupApp } from './helpers/app';

type Json = Record<string, unknown>;
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pkce() {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

async function setup() {
  const t = setupApp();
  const register = (body: Json, ip = '2.2.2.2') => t.j<Json>('POST', '/oauth/register', { body, ip });
  const reg = await register({ redirect_uris: [REDIRECT], client_name: 'Claude', token_endpoint_auth_method: 'none' });
  const clientId = reg.body.client_id as string;
  const authzParams = (p: { challenge: string }, extra: Record<string, string> = {}) => ({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256',
    state: 'st-123', scope: 'projects:read projects:write', resource: `${BASE}/mcp`, ...extra,
  });
  const getPage = (params: Record<string, string>) => t.call('GET', `/oauth/authorize?${form(params)}`);
  /** Zustimmungsseite laden und Formular mit Passwort absenden. */
  const consent = async (p: { challenge: string }, opts: { password?: string; decision?: string; origin?: string | null; csrf?: string; ip?: string; extra?: Record<string, string> } = {}) => {
    const page = await getPage(authzParams(p, opts.extra));
    const html = await page.text();
    const cookie = (page.headers.get('Set-Cookie') ?? '').split(';')[0];
    const csrf = opts.csrf ?? /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
    return t.call('POST', '/oauth/authorize', {
      origin: opts.origin === undefined ? BASE : opts.origin, ip: opts.ip ?? '3.3.3.3',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      raw: form({ ...authzParams(p, opts.extra), csrf, password: opts.password ?? PASSWORD, decision: opts.decision ?? 'allow' }),
    });
  };
  const tokenReq = (params: Record<string, string>, headers: Record<string, string> = {}) =>
    t.j<Json>('POST', '/oauth/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, raw: form(params) });
  const fullFlow = async () => {
    const p = pkce();
    const res = await consent(p);
    const loc = new URL(res.headers.get('Location')!);
    const code = loc.searchParams.get('code')!;
    const tok = await tokenReq({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: clientId, redirect_uri: REDIRECT, resource: `${BASE}/mcp` });
    return tok.body as { access_token: string; refresh_token: string; expires_in: number; scope: string };
  };
  return { t, reg, register, clientId, authzParams, getPage, consent, tokenReq, fullFlow };
}

describe('OAuth: Metadaten', () => {
  it('Protected Resource (RFC 9728) und Authorization Server (RFC 8414), CORS *', async () => {
    const { t } = await setup();
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const r = await t.j<Json>('GET', path, { origin: 'https://claude.ai' });
      expect(r.status).toBe(200);
      expect(r.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(r.body).toMatchObject({ resource: `${BASE}/mcp`, authorization_servers: [BASE] });
    }
    const as = await t.j<Json>('GET', '/.well-known/oauth-authorization-server');
    expect(as.body).toMatchObject({
      issuer: BASE, authorization_endpoint: `${BASE}/oauth/authorize`, token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`, code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
    });
    expect((await t.call('OPTIONS', '/oauth/token', { origin: 'https://claude.ai' })).headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});

describe('OAuth: dynamische Registrierung', () => {
  it('nur https oder Loopback, exakt gespeichert, begrenzt', async () => {
    const { reg, register } = await setup();
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' });
    expect(reg.body).not.toHaveProperty('client_secret');
    const badUris = ['http://evil.example/cb', 'javascript:alert(1)', 'https://claude.ai/cb#frag', 'https://user:pw@claude.ai/cb', 'ftp://x/cb', 'notaurl', `https://x/${'a'.repeat(600)}`];
    for (const u of badUris) expect((await register({ redirect_uris: [u] })).body.error).toBe('invalid_redirect_uri');
    expect((await register({ redirect_uris: [] })).status).toBe(400);
    expect((await register({ redirect_uris: Array(6).fill(REDIRECT) })).status).toBe(400);
    expect((await register({ redirect_uris: [REDIRECT], grant_types: ['client_credentials'] })).body.error).toBe('invalid_client_metadata');
    expect((await register({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'private_key_jwt' })).status).toBe(400);
    expect((await register({ redirect_uris: ['http://127.0.0.1:33418/callback'] })).status).toBe(201);
    expect((await register({ redirect_uris: ['http://localhost:9000/cb'] })).status).toBe(201);
    // Zeichen, die WHATWG-URL im Host zulässt, die aber in der CSP (form-action) Direktiven einschleusen könnten
    for (const u of ['https://a;sandbox/cb', 'https://x%3Bscript-src/cb', 'https://a"b.example/cb', 'https://a*b/cb', 'https://a,b/cb']) {
      expect((await register({ redirect_uris: [u] })).body.error).toBe('invalid_redirect_uri');
    }
    expect((await register({ redirect_uris: ['https://bücher.example/cb'] })).status).toBe(201);
    // je IP höchstens 10 pro Stunde
    for (let i = 0; i < 8; i++) expect((await register({ redirect_uris: [REDIRECT] }, '9.9.9.9')).status).toBe(201);
    expect((await register({ redirect_uris: [REDIRECT] }, '9.9.9.9')).status).toBe(201);
    expect((await register({ redirect_uris: [REDIRECT] }, '9.9.9.9')).status).toBe(201);
    expect((await register({ redirect_uris: [REDIRECT] }, '9.9.9.9')).status).toBe(429);
  });

  it('Gesamtzahl begrenzt; alte unbenutzte Clients werden aufgeräumt', async () => {
    const { t, register } = await setup();
    for (let i = 0; i < 48; i++) await register({ redirect_uris: [REDIRECT] }, `10.0.${i}.1`);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.1')).status).toBe(201);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.2')).status).toBe(429);
    // Kontingent voll: unbenutzte Clients werden schon nach 10 min freigegeben (kein tagelanges Blockieren per Spam)
    t.advance(11 * 60_000);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.3')).status).toBe(201);
    t.advance(2 * 86_400_000);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.4')).status).toBe(201);
  });

  it('volles Kontingent: Clients mit aktiver Verbindung oder offenem Code bleiben', async () => {
    const { t, register, fullFlow, clientId } = await setup();
    await fullFlow(); // clientId hat eine aktive Verbindung
    const pending = (await register({ redirect_uris: [REDIRECT] }, '10.9.0.1')).body.client_id as string;
    for (let i = 0; i < 48; i++) await register({ redirect_uris: [REDIRECT] }, `10.0.${i}.1`);
    t.advance(11 * 60_000);
    // `pending` hat jetzt einen offenen (noch nicht eingelösten) Code
    const p = pkce();
    const q = { response_type: 'code', client_id: pending, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256' };
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await t.call('GET', `/oauth/authorize?${form(q)}`)).text())![1];
    const post = await t.call('POST', '/oauth/authorize', {
      origin: BASE, ip: '3.3.3.3', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `ap_oauth_csrf=${csrf}` },
      raw: form({ ...q, csrf, password: PASSWORD, decision: 'allow' }),
    });
    expect(post.status).toBe(302);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.1')).status).toBe(201);
    const ids = () => (t.db.raw.prepare('SELECT client_id FROM oauth_clients').all() as { client_id: string }[]).map(r => r.client_id);
    expect(ids()).toEqual(expect.arrayContaining([clientId, pending]));
    expect(ids().length).toBe(3);
    // Code abgelaufen → beim nächsten vollen Kontingent freigegeben; die aktive Verbindung bleibt
    for (let i = 0; i < 47; i++) await register({ redirect_uris: [REDIRECT] }, `10.2.${i}.1`);
    t.advance(11 * 60_000);
    expect((await register({ redirect_uris: [REDIRECT] }, '10.1.0.2')).status).toBe(201);
    expect(ids()).toContain(clientId);
    expect(ids()).not.toContain(pending);
  });
});

describe('OAuth: Zustimmungsseite', () => {
  it('zeigt Client-Namen escaped, Ziel-Host, setzt CSRF-Cookie und strenge Kopfzeilen', async () => {
    const { t, register } = await setup();
    const evil = await register({ redirect_uris: [REDIRECT], client_name: '<img src=x onerror=alert(1)>' });
    const p = pkce();
    const r = await t.call('GET', `/oauth/authorize?${form({ response_type: 'code', client_id: evil.body.client_id as string, redirect_uri: REDIRECT, code_challenge: p.challenge, code_challenge_method: 'S256', state: '"><script>' })}`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('"><script>');
    expect(html).toContain('claude.ai');
    expect(r.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(r.headers.get('Content-Security-Policy')).toContain('form-action \'self\' https://claude.ai');
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
    expect(r.headers.get('Set-Cookie')).toMatch(/ap_oauth_csrf=[^;]+; Path=\/oauth; HttpOnly; SameSite=Strict; Max-Age=1800; Secure/);
  });

  it('Client- oder Redirect-Fehler: Fehlerseite, KEINE Weiterleitung', async () => {
    const { getPage, authzParams, clientId } = await setup();
    const p = pkce();
    for (const extra of <Record<string, string>[]>[{ client_id: 'mcp_unknown' }, { redirect_uri: 'https://evil.example/cb' }, { redirect_uri: `${REDIRECT}/x` }, { redirect_uri: `${REDIRECT}?a=1` }, { client_id: '' }]) {
      const r = await getPage(authzParams(p, extra));
      expect(r.status).toBe(400);
      expect(r.headers.get('Location')).toBeNull();
    }
    void clientId;
  });

  it('andere Fehler: Fehlerseite mit Link zurück (keine automatische Weiterleitung → keine offene Weiterleitung per DCR)', async () => {
    const { getPage, authzParams } = await setup();
    const p = pkce();
    const cases: [Record<string, string>, string][] = [
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'zu-kurz' }, 'invalid_request'],
      [{ scope: 'projects:read reminders' }, 'invalid_scope'],
      [{ resource: 'https://evil.example/mcp' }, 'invalid_target'],
    ];
    for (const [extra, error] of cases) {
      const r = await getPage(authzParams(p, extra));
      expect(r.status).toBe(400);
      expect(r.headers.get('Location')).toBeNull();
      const html = await r.text();
      const href = /<a href="([^"]+)"/.exec(html)![1].replace(/&amp;/g, '&');
      const loc = new URL(href);
      expect(loc.origin + loc.pathname).toBe(REDIRECT);
      expect(loc.searchParams.get('error')).toBe(error);
      expect(loc.searchParams.get('state')).toBe('st-123');
      expect(loc.searchParams.get('iss')).toBe(BASE);
    }
  });

  it('Formular: CSRF, Ursprung, falsches Passwort, Sperre nach 10 Fehlversuchen (gemeinsam mit App-Login), Ablehnen', async () => {
    const { t, consent } = await setup();
    const p = pkce();
    expect((await consent(p, { csrf: 'falsch' })).status).toBe(403);
    expect((await consent(p, { origin: 'https://evil.example' })).status).toBe(403);
    const deny = await consent(p, { decision: 'deny' });
    expect(new URL(deny.headers.get('Location')!).searchParams.get('error')).toBe('access_denied');
    const wrong = await consent(p, { password: 'falsch' });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('Falsches Passwort');
    for (let i = 0; i < 9; i++) await consent(p, { password: 'falsch' });
    const locked = await consent(p);
    expect(locked.status).toBe(429);
    // App-Login von derselben IP ebenfalls gesperrt
    expect((await t.j('POST', '/api/login', { body: { password: PASSWORD }, origin: ORIGIN, ip: '3.3.3.3' })).status).toBe(429);
    // ohne Formular-Content-Type
    expect((await t.call('POST', '/oauth/authorize', { body: { password: PASSWORD } })).status).toBe(415);
  });
});

describe('OAuth: Token-Endpunkt', () => {
  it('kompletter Ablauf: Code + PKCE → Tokens → MCP; Token in der Liste, widerrufbar', async () => {
    const { t, fullFlow, tokenReq, clientId } = await setup();
    const tok = await fullFlow();
    expect(tok.access_token).toMatch(/^apo_/);
    expect(tok.refresh_token).toMatch(/^apr_/);
    expect(tok).toMatchObject({ expires_in: 3600, scope: 'projects:read projects:write' });
    const mcp = mcpClient(t, tok.access_token);
    expect((await mcp.rpc('tools/list')).status).toBe(200);
    const s = await t.session();
    const list = (await t.j<{ tokens: Json[] }>('GET', '/api/tokens', { token: s, origin: ORIGIN })).body.tokens;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'oauth', name: 'Claude', scopes: ['projects:read', 'projects:write'] });
    await t.j('POST', `/api/tokens/${list[0].id}/revoke`, { token: s, origin: ORIGIN });
    expect((await mcp.rpc('ping')).status).toBe(401);
    // Refresh nach Widerruf ebenfalls ungültig
    expect((await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
  });

  it('Code: einmalig, PKCE geprüft, redirect_uri exakt, Client passend, Ablauf 5 min', async () => {
    const { t, consent, tokenReq, clientId, register } = await setup();
    const codeFor = async (p = pkce()) => ({ p, code: new URL((await consent(p)).headers.get('Location')!).searchParams.get('code')! });
    const ex = (code: string, verifier: string, extra: Record<string, string> = {}) =>
      tokenReq({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT, ...extra });

    const a = await codeFor();
    expect((await ex(a.code, pkce().verifier)).body.error).toBe('invalid_grant'); // falscher Verifier
    expect((await ex(a.code, a.p.verifier)).body.error).toBe('invalid_grant'); // Code nach Fehlversuch verbraucht

    const b = await codeFor();
    expect((await ex(b.code, b.p.verifier)).status).toBe(200);
    expect((await ex(b.code, b.p.verifier)).body.error).toBe('invalid_grant'); // zweite Einlösung

    const c = await codeFor();
    expect((await ex(c.code, c.p.verifier, { redirect_uri: 'https://claude.ai/other' })).body.error).toBe('invalid_grant');

    const d = await codeFor();
    const other = await register({ redirect_uris: [REDIRECT] });
    expect((await ex(d.code, d.p.verifier, { client_id: other.body.client_id as string })).body.error).toBe('invalid_grant');

    const e = await codeFor();
    t.advance(6 * 60_000);
    expect((await ex(e.code, e.p.verifier)).body.error).toBe('invalid_grant');

    const f = await codeFor();
    expect((await ex(f.code, 'kurz')).body.error).toBe('invalid_request');
    expect((await ex(f.code, f.p.verifier, { resource: 'https://evil.example' })).body.error).toBe('invalid_target');
    expect((await tokenReq({ grant_type: 'password', client_id: clientId })).body.error).toBe('unsupported_grant_type');
    expect((await tokenReq({ grant_type: 'authorization_code', client_id: 'mcp_nope' })).status).toBe(401);
    expect((await t.j('POST', '/oauth/token', { body: { grant_type: 'authorization_code' } })).status).toBe(400);
  });

  it('Refresh: rotiert, altes Refresh-Token ungültig, Access-Token läuft nach 1 h ab', async () => {
    const { t, fullFlow, tokenReq, clientId } = await setup();
    const tok = await fullFlow();
    t.advance(3600_000 + 1);
    const mcp = mcpClient(t, tok.access_token);
    const exp = await mcp.rpc('ping');
    expect(exp.status).toBe(401);
    expect(exp.headers.get('WWW-Authenticate')).toContain('invalid_token');
    const r = await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: clientId });
    expect(r.status).toBe(200);
    const next = r.body as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(tok.refresh_token);
    expect((await mcpClient(t, next.access_token).rpc('ping')).status).toBe(200);
    expect((await tokenReq({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId, scope: 'projects:read reminders' })).body.error).toBe('invalid_scope');
    // Verringern des Scopes erlaubt
    const ro = await tokenReq({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId, scope: 'projects:read' });
    expect(ro.body.scope).toBe('projects:read');
    // gleiche Zeile (Zähler bleiben), keine neuen Token-Zeilen
    expect(t.db.raw.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 1 });
  });

  it('Refresh-Token-Wiederverwendung: altes Token erneut benutzt → ganze Verbindung widerrufen', async () => {
    const { t, fullFlow, tokenReq, clientId } = await setup();
    const tok = await fullFlow();
    const r = await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: clientId });
    const next = r.body as { access_token: string; refresh_token: string };
    // Angreifer (oder fehlerhafter Client) benutzt das alte Refresh-Token
    expect((await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
    // → auch das neue Paar ist jetzt ungültig
    expect((await mcpClient(t, next.access_token).rpc('ping')).status).toBe(401);
    expect((await tokenReq({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
    expect(t.db.raw.prepare('SELECT revoked_at IS NOT NULL AS r FROM api_tokens').get()).toEqual({ r: 1 });
  });

  it('Code doppelt eingelöst → mit dem Code ausgestellte Tokens widerrufen', async () => {
    const { t, consent, tokenReq, clientId } = await setup();
    const p = pkce();
    const code = new URL((await consent(p)).headers.get('Location')!).searchParams.get('code')!;
    const ex = () => tokenReq({ grant_type: 'authorization_code', code, code_verifier: p.verifier, client_id: clientId, redirect_uri: REDIRECT });
    const first = await ex();
    expect(first.status).toBe(200);
    const access = (first.body as { access_token: string }).access_token;
    expect((await mcpClient(t, access).rpc('ping')).status).toBe(200);
    expect((await ex()).body.error).toBe('invalid_grant');
    expect((await mcpClient(t, access).rpc('ping')).status).toBe(401);
  });

  it('Token-/Revoke-Endpunkt: Body ohne Content-Length wird nach 8 KB abgebrochen', async () => {
    const { t } = await setup();
    const big = 'a='.padEnd(20_000, 'x');
    const stream = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    for (const path of ['/oauth/token', '/oauth/revoke']) {
      const r = await t.app.fetch(new Request(`${BASE}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: stream(), duplex: 'half',
      } as RequestInit), t.env);
      expect(r.status).toBe(413);
    }
  });

  it('vertraulicher Client (client_secret_post/basic) braucht das Secret', async () => {
    const t0 = await setup();
    const reg = await t0.register({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' });
    const secret = reg.body.client_secret as string;
    expect(secret).toMatch(/^aps_/);
    const id = reg.body.client_id as string;
    expect((await t0.tokenReq({ grant_type: 'refresh_token', refresh_token: 'apr_x', client_id: id })).status).toBe(401);
    const basic = `Basic ${btoa(`${id}:${secret}`)}`;
    expect((await t0.tokenReq({ grant_type: 'refresh_token', refresh_token: 'apr_x' }, { Authorization: basic })).body.error).toBe('invalid_grant');
    const wrong = `Basic ${btoa(`${id}:falsch`)}`;
    expect((await t0.tokenReq({ grant_type: 'refresh_token', refresh_token: 'apr_x' }, { Authorization: wrong })).status).toBe(401);
  });

  it('Revocation-Endpunkt (RFC 7009)', async () => {
    const { t, fullFlow, clientId } = await setup();
    const tok = await fullFlow();
    const r = await t.call('POST', '/oauth/revoke', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, raw: form({ token: tok.refresh_token, client_id: clientId }) });
    expect(r.status).toBe(200);
    expect((await mcpClient(t, tok.access_token).rpc('ping')).status).toBe(401);
  });

  it('OAuth-Token hat nie den Scope reminders', async () => {
    const { t, fullFlow } = await setup();
    const tok = await fullFlow();
    expect((await t.j('POST', '/api/reminders/sync', { token: tok.access_token, body: { reminders: [] } })).status).toBe(403);
  });
});
