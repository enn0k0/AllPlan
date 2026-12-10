/**
 * Nachbau des iCloud-CalDAV-Verhaltens für Tests:
 * - caldav.icloud.com beantwortet current-user-principal, leitet die Principal-Anfrage per 301 auf pXX-caldav weiter
 * - calendar-home-set als absolute URL mit :443
 * - Antworten im Stil von iCloud (Standard-Namespace ohne Präfix, Namespaces an einzelnen Elementen)
 * - MKCALENDAR, REPORT (calendar-query / calendar-multiget), PUT mit If-Match/If-None-Match, DELETE
 *
 * Mit `opts` lassen sich Einstieg und Partition auf andere Adressen legen (z. B. http://127.0.0.1:…), damit der
 * Nachbau auch als echter HTTP-Server für den Ende-zu-Ende-Test laufen kann (server/test/e2e/fakeICloudServer.ts).
 */
import type { HttpFn, HttpRequest, HttpResponse } from '../../src/caldav/client';
import { children, NS, parseXml, textContent } from '../../src/caldav/xml';

export const USER = 'nutzer@icloud.com';
export const PASS = 'abcd-efgh-ijkl-mnop';
export const PARTITION = 'https://p42-caldav.icloud.com';
export const HOME_PATH = '/123456789/calendars/';

export interface FakeICloudOptions {
  /** Einstieg (Origin) für current-user-principal, Standard https://caldav.icloud.com */
  main?: string;
  /** Origin der Partition, Standard https://p42-caldav.icloud.com */
  partition?: string;
  /** Wie die Partition in Weiterleitung und calendar-home-set erscheint, Standard „<partition>:443“ wie bei iCloud */
  partitionAbs?: string;
}

interface Obj { etag: string; data: string }
/** readOnly: nur Leserechte (current-user-privilege-set ohne write); forbid: meldet Schreibrecht, lehnt PUT/DELETE aber mit 403 ab. */
interface Cal { name: string; color?: string; comps: string[]; ctag: number; objects: Map<string, Obj>; readOnly?: boolean; forbid?: boolean }

const headers = (h: Record<string, string> = {}) => {
  const m = new Map(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (n: string) => m.get(n.toLowerCase()) ?? null };
};

const resp = (status: number, body = '', h: Record<string, string> = {}): HttpResponse => ({
  status,
  headers: headers(h),
  text: async () => body,
});

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class FakeICloud {
  calendars = new Map<string, Cal>(); // Pfad → Kalender
  log: HttpRequest[] = [];
  password = PASS;
  /** Ausgelieferte Objekte mit calendar-data (Name je Auslieferung) – zeigt, was wirklich geholt wurde. */
  served: string[] = [];
  /** Anzahl calendar-query-REPORTs. */
  queries = 0;
  /** true: MKCALENDAR wirft wie in workerd einen TypeError (der echte HTTP-Server bekommt die Methode nie). */
  mkcalendarUnsupported = false;
  /** Antwort auf (erweitertes) MKCOL, z. B. 403, um einen Server ohne RFC 5689 nachzustellen. */
  mkcolStatus = 201;
  private etagCounter = 1;
  readonly mainHost: string;
  readonly partitionHost: string;
  readonly partitionAbs: string;

  constructor(opts: FakeICloudOptions = {}) {
    this.mainHost = new URL(opts.main ?? 'https://caldav.icloud.com').host;
    const partition = opts.partition ?? PARTITION;
    this.partitionHost = new URL(partition).host;
    this.partitionAbs = opts.partitionAbs ?? `${partition}:443`;
    this.calendars.set(`${HOME_PATH}home/`, { name: 'Privat', color: '#1BADF8FF', comps: ['VEVENT'], ctag: 1, objects: new Map() });
    this.calendars.set(`${HOME_PATH}work/`, { name: 'Arbeit', color: '#FF2968FF', comps: ['VEVENT'], ctag: 1, objects: new Map() });
    this.calendars.set(`${HOME_PATH}tasks/`, { name: 'Erinnerungen', comps: ['VTODO'], ctag: 1, objects: new Map() });
  }

  nextEtag() {
    return `"e${this.etagCounter++}"`;
  }

  /** Objekt direkt (wie vom Nutzer in Apple Kalender) anlegen/ändern. */
  setObject(calPath: string, name: string, data: string) {
    const cal = this.calendars.get(calPath)!;
    cal.objects.set(name, { etag: this.nextEtag(), data });
    cal.ctag++;
  }

  deleteObject(calPath: string, name: string) {
    const cal = this.calendars.get(calPath)!;
    cal.objects.delete(name);
    cal.ctag++;
  }

  findCalendar(name: string): [string, Cal] | undefined {
    return [...this.calendars.entries()].find(([, c]) => c.name === name);
  }

  count(method: string) {
    return this.log.filter(r => r.method === method).length;
  }

  http: HttpFn = async req => {
    this.log.push(req);
    const expected = `Basic ${Buffer.from(`${USER}:${this.password}`).toString('base64')}`;
    const url = new URL(req.url);
    if (req.headers.Authorization !== expected) {
      return resp(401, 'Unauthorized', { 'WWW-Authenticate': 'Basic realm="Apple"' });
    }
    // Hauptadresse: nur Principal-Discovery, Rest wird auf die Partition umgeleitet
    if (url.host === this.mainHost) {
      if (req.method === 'PROPFIND' && url.pathname === '/') {
        return resp(207,
          '<?xml version="1.0" encoding="UTF-8"?>\n<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop>' +
          '<current-user-principal><href>/123456789/principal/</href></current-user-principal>' +
          '</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>');
      }
      return resp(301, '', { Location: `${this.partitionAbs}${url.pathname}` });
    }
    if (url.host !== this.partitionHost) return resp(404);
    const path = url.pathname;

    if (req.method === 'PROPFIND' && path === '/123456789/principal/') {
      return resp(207,
        '<?xml version="1.0" encoding="UTF-8"?>\n<multistatus xmlns="DAV:"><response><href>/123456789/principal/</href>' +
        `<propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${this.partitionAbs}/123456789/calendars/</href></calendar-home-set></prop>` +
        '<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>');
    }

    if (req.method === 'PROPFIND' && path === HOME_PATH) {
      let body = '<?xml version="1.0" encoding="UTF-8"?>\n<multistatus xmlns="DAV:">';
      body += `<response><href>${HOME_PATH}</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat>` +
        '<propstat><prop><displayname/><getctag xmlns="http://calendarserver.org/ns/"/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response>';
      body += `<response><href>${HOME_PATH}inbox/</href><propstat><prop><resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
      for (const [p, c] of this.calendars) {
        body += `<response><href>${p}</href><propstat><prop>` +
          `<displayname>${xmlEsc(c.name)}</displayname>` +
          '<resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>' +
          `<supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav">${c.comps.map(x => `<comp name="${x}"/>`).join('')}</supported-calendar-component-set>` +
          `<getctag xmlns="http://calendarserver.org/ns/">HwoQEgwAA${c.ctag}</getctag>` +
          (c.color ? `<calendar-color xmlns="http://apple.com/ns/ical/" symbolic-color="custom">${c.color}</calendar-color>` : '') +
          `<current-user-privilege-set><privilege><read/></privilege>${c.readOnly ? '' : '<privilege><write/></privilege>'}</current-user-privilege-set>` +
          '</prop><status>HTTP/1.1 200 OK</status></propstat></response>';
      }
      body += '</multistatus>';
      return resp(207, body);
    }

    // Wie workerd (Cloudflare Workers): fetch kennt die Methode MKCALENDAR nicht und wirft sofort
    if (req.method === 'MKCALENDAR' && this.mkcalendarUnsupported) throw new TypeError('Invalid HTTP method string: MKCALENDAR');
    // Erweitertes MKCOL (RFC 5689) mit resourcetype calendar
    if (req.method === 'MKCOL') {
      if (this.calendars.has(path)) return resp(405);
      if (this.mkcolStatus !== 201) return resp(this.mkcolStatus);
      const body = req.body ?? '';
      if (!/<[a-z]+:calendar\/>/.test(body) || !/<[a-z]+:collection\/>/.test(body)) return resp(403);
      const name = /<d:displayname>([^<]*)<\/d:displayname>/.exec(body)?.[1] ?? 'Neu';
      this.calendars.set(path, { name, comps: ['VEVENT'], ctag: 1, objects: new Map() });
      return resp(201);
    }
    if (req.method === 'MKCALENDAR') {
      if (this.calendars.has(path)) return resp(405);
      const doc = parseXml(req.body ?? '');
      const name = textContent(doc).includes('AllPlan') ? 'AllPlan' : 'Neu';
      this.calendars.set(path, { name, comps: ['VEVENT'], ctag: 1, objects: new Map() });
      return resp(201);
    }

    const calPath = [...this.calendars.keys()].find(p => path.startsWith(p));
    if (!calPath) return resp(404);
    const cal = this.calendars.get(calPath)!;
    const objName = decodeURIComponent(path.slice(calPath.length));

    if (req.method === 'REPORT') {
      const doc = parseXml(req.body ?? '');
      let items: Array<[string, Obj | undefined]>;
      if (doc.local === 'calendar-multiget') {
        items = children(doc, NS.DAV, 'href').map(h => {
          const p = textContent(h).trim();
          return [p, cal.objects.get(decodeURIComponent(p.slice(calPath.length)))];
        });
      } else {
        // time-range grob wie ein Server: Einzeltermine nach Datum filtern (±1 Tag), Serien immer liefern
        const tr = /time-range start="(\d{8})T\d{6}Z" end="(\d{8})T\d{6}Z"/.exec(req.body ?? '');
        const inRange = (o: Obj) => {
          if (!tr || /^RRULE:/m.test(o.data)) return true;
          const ev = o.data.slice(Math.max(0, o.data.indexOf('BEGIN:VEVENT')));
          const ds = /^DTSTART[^:\r\n]*:(\d{8})/m.exec(ev)?.[1];
          const de = /^DTEND[^:\r\n]*:(\d{8})/m.exec(ev)?.[1] ?? ds;
          if (!ds || !de) return true;
          return ds <= tr[2] && de >= tr[1];
        };
        this.queries++;
        items = [...cal.objects.entries()].filter(([, o]) => inRange(o)).map(([n, o]) => [`${calPath}${encodeURIComponent(n)}`, o]);
      }
      // Präfix-Variante wie bei manchen iCloud-Antworten: d: für DAV, cal: für CalDAV
      // calendar-data nur, wenn angefordert (sonst nur ETags, wie bei iCloud)
      const withData = (req.body ?? '').includes('calendar-data');
      let body = '<?xml version="1.0" encoding="UTF-8"?>\n<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">';
      for (const [href, o] of items) {
        if (!o) { body += `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`; continue; }
        if (withData) this.served.push(decodeURIComponent(href.slice(calPath.length)));
        // ETags wie bei iCloud XML-maskiert ("…" → &quot;…&quot;)
        body += `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${xmlEsc(o.etag).replace(/"/g, '&quot;')}</d:getetag>` +
          (withData ? `<cal:calendar-data><![CDATA[${o.data}]]></cal:calendar-data>` : '') +
          '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
      }
      body += '</d:multistatus>';
      return resp(207, body);
    }

    if ((req.method === 'PUT' || req.method === 'DELETE') && (cal.readOnly || cal.forbid)) return resp(403);
    if (req.method === 'PUT') {
      const cur = cal.objects.get(objName);
      const ifMatch = req.headers['If-Match'];
      const ifNone = req.headers['If-None-Match'];
      if (ifNone === '*' && cur) return resp(412);
      if (ifMatch && (!cur || (ifMatch !== '*' && ifMatch !== cur.etag))) return resp(412);
      const etag = this.nextEtag();
      cal.objects.set(objName, { etag, data: req.body ?? '' });
      cal.ctag++;
      return resp(cur ? 204 : 201, '', { ETag: etag });
    }

    if (req.method === 'DELETE') {
      const cur = cal.objects.get(objName);
      if (!cur) return resp(404);
      if (req.headers['If-Match'] && req.headers['If-Match'] !== cur.etag) return resp(412);
      cal.objects.delete(objName);
      cal.ctag++;
      return resp(204);
    }
    return resp(405);
  };
}
