/**
 * Nachgebauter iCloud-CalDAV-Server als echter HTTP-Server – NUR für lokale Ende-zu-Ende-Tests.
 *
 * Startet den Test-Nachbau (test/helpers/fakeICloud.ts) auf zwei Ports:
 *   - Einstieg (wie caldav.icloud.com):      http://127.0.0.1:<PORT>/       → APPLE_CALDAV_URL in .dev.vars
 *   - Partition (wie p42-caldav.icloud.com): http://127.0.0.1:<PORT+1>/
 * Zugangsdaten: APPLE_ID = nutzer@icloud.com, APPLE_APP_PASSWORD = abcd-efgh-ijkl-mnop.
 *
 * Steuerung für Testskripte (ohne Anmeldung, nur auf dem Einstiegs-Port):
 *   GET  /__fake/calendars                        → [{ path, name, comps, objects: [{ name, etag, data }] }]
 *   PUT  /__fake/object?cal=<Name>&name=<datei>   Body = ICS  → Termin anlegen/ändern (wie der Nutzer in Apple Kalender)
 *   DELETE /__fake/object?cal=<Name>&name=<datei>             → Termin löschen
 *   GET  /__fake/log                              → Liste der CalDAV-Anfragen (Methode + URL)
 *
 * Start: `npm run e2e:icloud` (Port per FAKE_ICLOUD_PORT, Standard 8790).
 */
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { FakeICloud } from '../helpers/fakeICloud';

const PORT = Number(process.env.FAKE_ICLOUD_PORT ?? 8790);
const HOST = '127.0.0.1';
const main = `http://${HOST}:${PORT}`;
const partition = `http://${HOST}:${PORT + 1}`;
const icloud = new FakeICloud({ main, partition, partitionAbs: partition });

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

async function control(req: IncomingMessage, res: ServerResponse, url: URL, body: string) {
  if (url.pathname === '/__fake/calendars' && req.method === 'GET') {
    return send(res, 200, [...icloud.calendars.entries()].map(([path, c]) => ({
      path, name: c.name, comps: c.comps, ctag: c.ctag,
      objects: [...c.objects.entries()].map(([name, o]) => ({ name, etag: o.etag, data: o.data })),
    })));
  }
  if (url.pathname === '/__fake/log' && req.method === 'GET') {
    return send(res, 200, icloud.log.map(r => ({ method: r.method, url: r.url })));
  }
  if (url.pathname === '/__fake/object') {
    const cal = icloud.findCalendar(url.searchParams.get('cal') ?? '');
    const name = url.searchParams.get('name') ?? '';
    if (!cal || !name) return send(res, 404, { error: 'Kalender oder Name fehlt' });
    if (req.method === 'PUT') { icloud.setObject(cal[0], name, body); return send(res, 200, { ok: true }); }
    if (req.method === 'DELETE') { icloud.deleteObject(cal[0], name); return send(res, 200, { ok: true }); }
  }
  return send(res, 404, { error: 'unbekannt' });
}

function handler(origin: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const body = await readBody(req);
      const url = new URL(req.url ?? '/', origin);
      if (url.pathname.startsWith('/__fake/')) return await control(req, res, url, body);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      // Der Nachbau erwartet die Schreibweise des Worker-Clients (Authorization, If-Match, If-None-Match …)
      const canon = (n: string) => n.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('-');
      const h: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) h[canon(k)] = v;
      const r = await icloud.http({ method: req.method ?? 'GET', url: url.toString(), headers: h, body: body || undefined });
      const out: Record<string, string> = {};
      for (const n of ['Location', 'ETag', 'WWW-Authenticate']) {
        const v = r.headers.get(n);
        if (v) out[n] = v;
      }
      const text = await r.text();
      if (text) out['Content-Type'] = 'application/xml; charset=utf-8';
      res.writeHead(r.status, out);
      res.end(text);
    } catch (e) {
      console.error(e);
      send(res, 500, { error: String(e) });
    }
  };
}

createServer(handler(main)).listen(PORT, HOST, () => console.log(`Fake-iCloud Einstieg:  ${main}/`));
createServer(handler(partition)).listen(PORT + 1, HOST, () => console.log(`Fake-iCloud Partition: ${partition}/`));
