/** HTTP-Routen für Web Push (/api/push/…); eingebunden in src/index.ts. */
import type { Db } from '../db';
import { deleteSubscription, endpointProblem, FetchFn, keysProblem, listSubscriptions, publicSubscription, sendTest, upsertSubscription, vapidFromEnv } from './send';

export interface PushEnv {
  DB: Db;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** NUR für lokale Tests: Push-Adressen auf localhost/127.0.0.1 (auch http) erlauben. In Produktion nicht setzen. */
  PUSH_ALLOW_LOOPBACK?: string;
}

export interface PushRoute {
  method: string;
  path: string;
  auth: boolean;
  handler: (c: { req: Request; env: PushEnv }) => Promise<Response>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

export const NOT_CONFIGURED = 'Server nicht eingerichtet: VAPID-Schlüssel fehlen (siehe server/README.md).';

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const ID_RE = /^[0-9a-f]{24}$/;

export function pushRoutes(deps: { readJson: (req: Request, limit?: number) => Promise<unknown>; now: () => number; fetch: () => FetchFn }): PushRoute[] {
  return [
    {
      // Öffentlich: nur der öffentliche VAPID-Schlüssel (für pushManager.subscribe), nie der private
      method: 'GET', path: '/api/push/key', auth: false,
      handler: async ({ env }) => {
        const k = vapidFromEnv(env);
        return json({ configured: !!k, publicKey: k?.publicKey ?? null });
      },
    },
    {
      method: 'GET', path: '/api/push/subscriptions', auth: true,
      handler: async ({ env }) => json({ configured: !!vapidFromEnv(env), subscriptions: (await listSubscriptions(env.DB)).map(publicSubscription) }),
    },
    {
      method: 'POST', path: '/api/push/subscribe', auth: true,
      handler: async ({ req, env }) => {
        if (!vapidFromEnv(env)) return json({ error: NOT_CONFIGURED, configured: false }, 503);
        const body = await deps.readJson(req, 4096);
        const sub = isObj(body) && isObj(body.subscription) ? body.subscription : null;
        const keys = sub && isObj(sub.keys) ? sub.keys : null;
        if (!sub || !keys) return json({ error: 'subscription mit endpoint und keys fehlt.' }, 400);
        const bad = endpointProblem(sub.endpoint, env.PUSH_ALLOW_LOOPBACK === '1') ?? keysProblem(keys.p256dh, keys.auth);
        if (bad) return json({ error: bad }, 400);
        const r = await upsertSubscription(env.DB, {
          endpoint: sub.endpoint as string, p256dh: keys.p256dh as string, auth: keys.auth as string,
          label: (body as Record<string, unknown>).label as string | undefined, userAgent: req.headers.get('User-Agent') ?? undefined,
        }, deps.now());
        if ('error' in r) return json({ error: r.error }, 409);
        return json({ id: r.id, created: r.created }, r.created ? 201 : 200);
      },
    },
    {
      method: 'POST', path: '/api/push/unsubscribe', auth: true,
      handler: async ({ req, env }) => {
        const body = await deps.readJson(req, 2048);
        if (!isObj(body)) return json({ error: 'id oder endpoint fehlt.' }, 400);
        const { id, endpoint } = body;
        if (typeof id === 'string' && ID_RE.test(id)) return json({ ok: true, removed: await deleteSubscription(env.DB, { id }) });
        if (typeof endpoint === 'string' && endpoint.length <= 1024) return json({ ok: true, removed: await deleteSubscription(env.DB, { endpoint }) });
        return json({ error: 'id oder endpoint fehlt.' }, 400);
      },
    },
    {
      method: 'POST', path: '/api/push/test', auth: true,
      handler: async ({ req, env }) => {
        const keys = vapidFromEnv(env);
        if (!keys) return json({ error: NOT_CONFIGURED, configured: false }, 503);
        const body = await deps.readJson(req, 1024);
        const id = isObj(body) && typeof body.id === 'string' ? body.id : undefined;
        if (id !== undefined && !ID_RE.test(id)) return json({ error: 'Ungültige id.' }, 400);
        const results = await sendTest(env.DB, keys, deps.fetch(), deps.now(), id);
        if (id && !results.length) return json({ error: 'Gerät nicht gefunden.' }, 404);
        return json({ sent: results.filter(r => r.outcome === 'ok').length, results });
      },
    },
  ];
}
