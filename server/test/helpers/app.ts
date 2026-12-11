/** Gemeinsames Test-Setup für Projekte, Tokens, MCP, OAuth und Erinnerungen. */
import { createApp, Env } from '../../src/index';
import { createDb } from './fakeDb';

export const ORIGIN = 'https://beispiel.github.io';
export const BASE = 'https://allplan-api.example.workers.dev';
export const PASSWORD = 'richtig';

export interface CallOpts {
  body?: unknown;
  token?: string;
  origin?: string | null;
  ip?: string;
  headers?: Record<string, string>;
  /** Body bereits als Text (z. B. Formular) */
  raw?: string;
}

export function setupApp(envOver: Partial<Env> = {}) {
  const db = createDb();
  const env: Env = {
    DB: db,
    ALLOWED_ORIGINS: `${ORIGIN},http://localhost:5173`,
    TIMEZONE: 'Europe/Berlin',
    APP_PASSWORD: PASSWORD,
    ...envOver,
  };
  let now = Date.UTC(2026, 11, 10, 9);
  const app = createApp({ now: () => now });
  const call = (method: string, path: string, o: CallOpts = {}) => {
    const headers: Record<string, string> = { 'CF-Connecting-IP': o.ip ?? '1.1.1.1' };
    if (o.origin !== null && o.origin !== undefined) headers.Origin = o.origin;
    if (o.token) headers.Authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    Object.assign(headers, o.headers ?? {});
    const body = o.raw ?? (o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body));
    return app.fetch(new Request(`${BASE}${path}`, { method, headers, body }), env);
  };
  const j = async <T = Record<string, unknown>>(method: string, path: string, o: CallOpts = {}) => {
    const r = await call(method, path, o);
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: (text ? JSON.parse(text) : null) as T };
  };
  const session = async () => ((await j<{ token: string }>('POST', '/api/login', { body: { password: PASSWORD }, origin: ORIGIN })).body.token);
  const apiToken = async (scopes: string[], name = 'Test') => {
    const s = await session();
    const r = await j<{ token: string; id: string }>('POST', '/api/tokens', { token: s, body: { name, scopes }, origin: ORIGIN });
    if (r.status !== 201) throw new Error(`Token: ${r.status} ${JSON.stringify(r.body)}`);
    return { token: r.body.token, id: r.body.id, session: s };
  };
  const cron = async () => {
    const waits: Promise<unknown>[] = [];
    await app.scheduled({}, env, { waitUntil: p => waits.push(p) });
    await Promise.all(waits);
  };
  return { db, env, app, call, j, session, apiToken, cron, now: () => now, setNow: (t: number) => { now = t; }, advance: (ms: number) => { now += ms; } };
}

/** MCP-Aufruf (JSON-RPC) mit Bearer-Token. */
export function mcpClient(t: ReturnType<typeof setupApp>, token: string, version = '2025-06-18') {
  let id = 0;
  const raw = (body: unknown, headers: Record<string, string> = {}) =>
    t.j('POST', '/mcp', { token, body, headers: { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version, ...headers } });
  const rpc = async (method: string, params?: unknown) => {
    const r = await raw({ jsonrpc: '2.0', id: ++id, method, ...(params === undefined ? {} : { params }) });
    return r;
  };
  const tool = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
    const res = (r.body as { result?: { isError: boolean; content: { text: string }[]; structuredContent?: T }; error?: unknown });
    if (!res.result) throw new Error(`RPC-Fehler: ${JSON.stringify(res.error)}`);
    return { isError: res.result.isError, text: res.result.content[0].text, data: res.result.structuredContent as T };
  };
  return { raw, rpc, tool };
}
