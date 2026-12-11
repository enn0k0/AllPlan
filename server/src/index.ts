/** AllPlan-API auf Cloudflare Workers + D1. */
import type { Db } from './db';
import { kvGet, kvSet, kvDelete } from './db';
import { bearer, deleteSession, login, rateLimitKey, verifySession } from './auth';
import { DOC_NAME_RE, isDataShape, isPlainObject, loadDoc, MAX_DOC_BYTES, PLANNER, saveDoc } from './doc';
import { HttpFn, ICLOUD_ROOT, isICloudUrl, isLoopbackUrl, samePath, workerHttp } from './caldav/client';
import type { Calendar } from './caldav/client';
import { AppleSettings, DEFAULT_BUDGET, K, loadAppleSettings, runAppleSync, StoredStatus, SyncSummary } from './apple/sync';
import { DEFAULT_PARSE_BUDGET } from './apple/read';
import { isValidTimeZone } from './time';
import { SERVER_OWNED_KEYS } from './types';
import { pushRoutes } from './push/api';
import { FetchFn, pushFetch, runPush, vapidFromEnv } from './push/send';

export interface Env {
  DB: Db;
  ALLOWED_ORIGINS?: string;
  TIMEZONE?: string;
  APP_PASSWORD?: string;
  APPLE_ID?: string;
  APPLE_APP_PASSWORD?: string;
  /** Optional: Unteranfragen je Lauf (Workers Free: höchstens 50). */
  SUBREQUEST_BUDGET?: string;
  /** Optional: Rechenbudget je Lauf für das Auswerten gelesener Termine (Gewichtseinheiten). */
  PARSE_BUDGET?: string;
  /**
   * NUR für die Entwicklung: Einstieg für die CalDAV-Discovery statt https://caldav.icloud.com/ (z. B. ein lokal
   * gestarteter Nachbau, siehe server/test/e2e/). In Produktion nicht setzen.
   */
  APPLE_CALDAV_URL?: string;
  /** Web Push (Secrets): öffentlicher/privater VAPID-Schlüssel (base64url) und Kontakt („mailto:…“). */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** NUR für lokale Tests: Push-Adressen auf localhost erlauben (siehe push/api.ts). In Produktion nicht setzen. */
  PUSH_ALLOW_LOOPBACK?: string;
}

interface Ctx {
  req: Request;
  env: Env;
  url: URL;
  token?: string;
  /** Platzhalter aus dem Pfad, z. B. `name` bei `/api/docs/:name`. */
  params: Record<string, string>;
}

type Handler = (c: Ctx) => Promise<Response>;

interface Route {
  method: string;
  path: string;
  auth: boolean;
  handler: Handler;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

const fail = (status: number, error: string) => json({ error }, status);

export const timezone = (env: Env) => (env.TIMEZONE && isValidTimeZone(env.TIMEZONE) ? env.TIMEZONE : 'Europe/Berlin');

const budget = (env: Env) => {
  const n = parseInt(env.SUBREQUEST_BUDGET ?? '', 10);
  return Number.isFinite(n) && n > 3 ? n : DEFAULT_BUDGET;
};

const caldavRoot = (env: Env) => {
  const u = env.APPLE_CALDAV_URL?.trim();
  if (!u) return ICLOUD_ROOT;
  try {
    const url = new URL(u);
    // Sicherheitsnetz: Die Apple-Zugangsdaten dürfen nur an iCloud (https) oder an einen lokalen Test-Nachbau gehen.
    // Der CalDAV-Client prüft das zusätzlich bei jeder einzelnen Anfrage (auch nach Weiterleitungen).
    if (url.username || url.password) return ICLOUD_ROOT;
    return isLoopbackUrl(url) || isICloudUrl(url) ? url.toString() : ICLOUD_ROOT;
  } catch {
    return ICLOUD_ROOT;
  }
};

const appleConfigured = (env: Env) => !!(env.APPLE_ID && env.APPLE_APP_PASSWORD);

/** Pfad gegen ein Muster mit `:platzhalter` prüfen. */
function matchPath(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      let v: string;
      try { v = decodeURIComponent(b[i]); } catch { return null; }
      if (!v) return null;
      params[a[i].slice(1)] = v;
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

const parseBudget = (env: Env) => {
  const n = parseInt(env.PARSE_BUDGET ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_PARSE_BUDGET;
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * Liest einen JSON-Body mit Größenlimit. Gelesen wird stückweise, damit auch ein Body ohne (oder mit falschem)
 * Content-Length nicht vollständig in den Speicher geladen wird.
 */
async function readJson(req: Request, limit = 16_384): Promise<unknown> {
  const len = Number(req.headers.get('Content-Length') ?? '0');
  if (len > limit) throw new HttpError(413, 'Anfrage zu groß.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, 'Anfrage zu groß.');
      }
      chunks.push(value);
    }
  }
  const buf = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new HttpError(400, 'Ungültiges JSON.');
  }
}

// ------------------------------------------------------------------------------------------- Routen

export function createApp(opts: { http?: HttpFn; now?: () => number; push?: FetchFn } = {}) {
  const http = opts.http ?? workerHttp;
  const now = opts.now ?? (() => Date.now());
  const pushHttp = opts.push ?? pushFetch;

  const syncDeps = (env: Env) => ({
    db: env.DB, http, tz: timezone(env), appleId: env.APPLE_ID, applePassword: env.APPLE_APP_PASSWORD,
    budget: budget(env), parseBudget: parseBudget(env), now: now(), root: caldavRoot(env),
  });

  const docName = (c: Ctx) => {
    const name = c.params.name ?? '';
    if (!DOC_NAME_RE.test(name)) throw new HttpError(400, 'Ungültiger Dokumentname.');
    return name;
  };

  const SYNC_OFF = 'Apple-Abgleich ist ausgeschaltet.';

  const routes: Route[] = [
    {
      method: 'POST', path: '/api/login', auth: false,
      handler: async ({ req, env }) => {
        const body = (await readJson(req)) as { password?: unknown } | null;
        // CF-Connecting-IP setzt Cloudflare selbst (vom Client nicht fälschbar); IPv6 je /64 zusammengefasst.
        const ip = rateLimitKey(req.headers.get('CF-Connecting-IP'));
        const r = await login(env.DB, env.APP_PASSWORD, body?.password, ip, now());
        return r.ok ? json({ token: r.token }) : fail(r.status, r.error);
      },
    },
    {
      method: 'POST', path: '/api/logout', auth: true,
      handler: async ({ env, token }) => {
        await deleteSession(env.DB, token!);
        return json({ ok: true });
      },
    },
    {
      method: 'GET', path: '/api/docs/:name', auth: true,
      handler: async c => {
        const d = await loadDoc(c.env.DB, docName(c));
        return json({ version: d.version, updatedAt: d.updatedAt, data: d.data });
      },
    },
    {
      method: 'PUT', path: '/api/docs/:name', auth: true,
      handler: async c => {
        const { req, env } = c;
        const name = docName(c);
        const body = (await readJson(req, MAX_DOC_BYTES)) as { baseVersion?: unknown; data?: unknown } | null;
        const base = body?.baseVersion;
        if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) return fail(400, 'baseVersion fehlt oder ist ungültig.');
        const valid = name === PLANNER ? isDataShape(body?.data) : isPlainObject(body?.data);
        if (!valid) return fail(400, 'data fehlt oder hat das falsche Format.');
        const cur = await loadDoc(env.DB, name);
        if (cur.version !== base) return json({ error: 'Versionskonflikt', version: cur.version, data: cur.data }, 409);
        const data = { ...(body!.data as Record<string, unknown>) };
        if (name === PLANNER) {
          // data.external und data.appleCalendars gehören dem Server: immer die Server-Fassung behalten
          for (const k of SERVER_OWNED_KEYS) {
            if (cur.data?.[k]) data[k] = cur.data[k];
            else delete data[k];
          }
        }
        const r = await saveDoc(env.DB, base, data, new Date(now()), name);
        if (!r.ok) return json({ error: 'Versionskonflikt', version: r.current.version, data: r.current.data }, 409);
        return json({ version: r.version, updatedAt: r.updatedAt });
      },
    },
    {
      method: 'GET', path: '/api/apple/status', auth: true,
      handler: async ({ env }) => {
        const [status, calendars, read, allplan, settings] = await Promise.all([
          kvGet<StoredStatus>(env.DB, K.status),
          kvGet<Calendar[]>(env.DB, K.calendars),
          kvGet<string[]>(env.DB, K.read),
          kvGet<string>(env.DB, K.allplan),
          loadAppleSettings(env.DB),
        ]);
        const sel = read ?? [];
        return json({
          configured: appleConfigured(env),
          enabled: settings.enabled,
          mode: settings.mode,
          lastSync: status?.lastSync ?? null,
          lastError: status?.lastError ?? null,
          // Solange der erste (oder ein großer) Abgleich auf mehrere Läufe verteilt wird: { done, total }
          progress: status?.progress ?? null,
          // Nur Kalender mit Terminen, nie der eigene Kalender „AllPlan“
          calendars: (calendars ?? [])
            .filter(c => c.components.includes('VEVENT') && !(allplan && samePath(c.url, allplan)))
            .map(c => ({
              id: c.url,
              name: c.name,
              ...(c.color ? { color: c.color } : {}),
              read: sel.some(s => samePath(s, c.url)),
              // Darf AllPlan dort Termine anlegen (Zuweisung an Ziele/Aufgaben/Termine)?
              writable: c.writable !== false,
            })),
        });
      },
    },
    {
      method: 'POST', path: '/api/apple/settings', auth: true,
      handler: async ({ req, env }) => {
        const body = (await readJson(req)) as { enabled?: unknown; mode?: unknown; read?: unknown } | null;
        if (!isPlainObject(body)) return fail(400, 'Einstellungen müssen ein Objekt sein.');
        const { enabled, mode, read } = body;
        if (enabled !== undefined && typeof enabled !== 'boolean') return fail(400, 'enabled muss true oder false sein.');
        if (mode !== undefined && mode !== 'auto' && mode !== 'manual') return fail(400, "mode muss 'auto' oder 'manual' sein.");
        let sel: string[] | undefined;
        if (read !== undefined) {
          if (!Array.isArray(read) || read.length > 100 || !read.every(x => typeof x === 'string' && x.length < 1000)) {
            return fail(400, 'read muss eine Liste von Kalender-IDs sein.');
          }
          const known = (await kvGet<Calendar[]>(env.DB, K.calendars)) ?? [];
          const allplan = await kvGet<string>(env.DB, K.allplan);
          sel = [...new Set(read as string[])];
          if (known.length) {
            const unknown = sel.filter(s => !known.some(c => samePath(c.url, s)));
            if (unknown.length) return fail(400, `Unbekannte Kalender: ${unknown.join(', ')}`);
            sel = sel.map(s => known.find(c => samePath(c.url, s))!.url);
          }
          if (allplan) sel = sel.filter(s => !samePath(s, allplan));
        }
        const cur = await loadAppleSettings(env.DB);
        const next: AppleSettings = {
          enabled: typeof enabled === 'boolean' ? enabled : cur.enabled,
          mode: mode === 'auto' || mode === 'manual' ? mode : cur.mode,
        };
        await kvSet(env.DB, K.settings, next);
        if (sel) {
          const prev = (await kvGet<string[]>(env.DB, K.read)) ?? [];
          await kvSet(env.DB, K.read, sel);
          // Andere Auswahl → Lesecache neu aufbauen
          if (prev.length !== sel.length || prev.some((p, i) => !samePath(p, sel![i]))) await kvDelete(env.DB, K.readCache);
        }
        return json({ ...next, read: sel ?? (await kvGet<string[]>(env.DB, K.read)) ?? [] });
      },
    },
    {
      method: 'POST', path: '/api/apple/sync', auth: true,
      handler: async ({ env }) => {
        if (!(await loadAppleSettings(env.DB)).enabled) {
          const off: Partial<SyncSummary> = { ok: false, skipped: true, error: SYNC_OFF };
          return json(off);
        }
        return json(await runAppleSync(syncDeps(env)));
      },
    },
    // Web Push: /api/push/key (öffentlich), subscriptions, subscribe, unsubscribe, test
    ...pushRoutes({ readJson, now, fetch: () => pushHttp }),
  ];

  // ----------------------------------------------------------------------------------------- CORS

  function corsHeaders(req: Request, env: Env): Record<string, string> {
    const origin = req.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (!origin || !allowed.includes(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  }

  function withHeaders(res: Response, extra: Record<string, string>): Response {
    const r = new Response(res.body, res);
    for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
    r.headers.set('Cache-Control', 'no-store');
    return r;
  }

  async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: origin && !cors['Access-Control-Allow-Origin'] ? 403 : 204, headers: cors });
    }
    // Browser-Anfragen von fremden Ursprüngen gar nicht erst bearbeiten
    if (origin && !cors['Access-Control-Allow-Origin']) return withHeaders(fail(403, 'Ursprung nicht erlaubt.'), {});

    let res: Response;
    try {
      const path = url.pathname.replace(/\/+$/, '') || '/';
      const matches = routes.map(r => ({ r, params: matchPath(r.path, path) })).filter(m => m.params);
      const hit = matches.find(m => m.r.method === req.method);
      if (!matches.length) res = fail(404, 'Nicht gefunden.');
      else if (!hit) res = fail(405, 'Methode nicht erlaubt.');
      else {
        const route = hit.r;
        const ctx: Ctx = { req, env, url, params: hit.params! };
        if (route.auth) {
          const token = bearer(req);
          if (!token || !(await verifySession(env.DB, token, now()))) res = fail(401, 'Nicht angemeldet.');
          else {
            ctx.token = token;
            res = await route.handler(ctx);
          }
        } else res = await route.handler(ctx);
      }
    } catch (e) {
      if (e instanceof HttpError) res = fail(e.status, e.message);
      else {
        console.error(e);
        res = fail(500, 'Interner Fehler.');
      }
    }
    return withHeaders(res, cors);
  }

  return {
    fetch: (req: Request, env: Env) => handle(req, env),
    /**
     * Cron: sendet fällige Push-Mitteilungen (wenn eingerichtet und Geräte angemeldet) und gleicht danach mit Apple
     * ab – nur, wenn Apple eingerichtet, eingeschaltet und auf „automatisch“ gestellt ist.
     */
    scheduled: async (_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) => {
      ctx.waitUntil((async () => {
        // Zuerst Web Push (zeitkritisch, wenige Anfragen); deren Unteranfragen gehen vom Budget des Apple-Abgleichs ab
        let used = 0;
        try {
          const r = await runPush({ db: env.DB, tz: timezone(env), now: now(), keys: vapidFromEnv(env), fetch: pushHttp });
          used = r.requests;
        } catch (e) {
          console.error('Push', e);
        }
        if (!appleConfigured(env)) return;
        const s = await loadAppleSettings(env.DB);
        if (!s.enabled || s.mode !== 'auto') return;
        const deps = syncDeps(env);
        await runAppleSync({ ...deps, budget: Math.max(4, deps.budget - used) });
      })());
    },
  };
}

const app = createApp();

export default {
  fetch: (req: Request, env: Env) => app.fetch(req, env),
  scheduled: (event: ScheduledController, env: Env, ctx: ExecutionContext) => app.scheduled(event, env, ctx),
} satisfies ExportedHandler<Env>;
