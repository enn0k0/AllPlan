/** CalDAV-Client (iCloud) über eine austauschbare HTTP-Schnittstelle – Tests verwenden ein gefälschtes fetch. */
import { child, children, DavResponse, EtagEntry, escapeXml, getProp, NS, parseEtagList, parseMultistatus, textContent } from './xml';

export interface HttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;

/** Echte Netzwerkanbindung im Worker; Weiterleitungen werden selbst behandelt (Authorization bleibt erhalten). */
export const workerHttp: HttpFn = req =>
  fetch(req.url, { method: req.method, headers: req.headers, body: req.body, redirect: 'manual' });

export class CalDavError extends Error {
  constructor(message: string, readonly status: number, readonly url?: string) {
    super(message);
  }
}

/** Ausgeschöpftes Kontingent an Unteranfragen (Workers Free: 50 je Aufruf). */
export class BudgetError extends Error {}

export interface Calendar {
  url: string;
  name: string;
  color?: string;
  ctag?: string;
  components: string[];
  /**
   * false = AllPlan darf hier nicht schreiben (laut current-user-privilege-set nur lesend, oder abonniert).
   * Fehlt die Angabe (Server meldet keine Rechte), gilt der Kalender als beschreibbar; ein 403 beim Schreiben
   * führt dann zum Ausweichen auf „AllPlan“.
   */
  writable?: boolean;
}

export interface CalObject {
  href: string;
  url: string;
  etag?: string;
  data?: string;
  status: number;
}

export const ICLOUD_ROOT = 'https://caldav.icloud.com/';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** https und Host icloud.com bzw. *.icloud.com (auch mit Port, z. B. p42-caldav.icloud.com:443). */
export function isICloudUrl(u: URL): boolean {
  const h = u.hostname.toLowerCase();
  return u.protocol === 'https:' && (h === 'icloud.com' || h.endsWith('.icloud.com'));
}

export const isLoopbackUrl = (u: URL) => (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname.toLowerCase());

/**
 * Wohin die Apple-Zugangsdaten gehen dürfen: immer nur zu iCloud (https). Ist der Einstieg selbst ein lokaler
 * Test-Nachbau (Entwicklung, APPLE_CALDAV_URL), zusätzlich zu lokalen Adressen (localhost, 127.0.0.1, [::1]).
 */
export function credentialTarget(root: string): (url: string) => boolean {
  let local = false;
  try { local = isLoopbackUrl(new URL(root)); } catch { /* ungültig → nur iCloud */ }
  return url => {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    if (u.username || u.password) return false;
    return isICloudUrl(u) || (local && isLoopbackUrl(u));
  };
}

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

export function icalUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export class CalDavClient {
  private readonly auth: string;
  requests = 0;

  /** Prüft vor jeder Anfrage (auch nach Weiterleitungen und bei URLs aus Server-Antworten) das Ziel. */
  private readonly allowed: (url: string) => boolean;

  constructor(
    private readonly http: HttpFn,
    creds: { username: string; password: string },
    private readonly budget = Infinity,
    root = ICLOUD_ROOT,
  ) {
    this.auth = `Basic ${b64(`${creds.username}:${creds.password}`)}`;
    this.allowed = credentialTarget(root);
  }

  get remaining() {
    return this.budget - this.requests;
  }

  /** Führt eine Anfrage aus und folgt Weiterleitungen (max. 5) mit gleicher Methode, Kopfzeilen und Inhalt. */
  async request(method: string, url: string, opts: { headers?: Record<string, string>; body?: string } = {}) {
    let current = url;
    for (let hop = 0; hop <= 5; hop++) {
      // Nie Zugangsdaten an fremde Hosts schicken – auch nicht, wenn iCloud (oder ein manipulierter Upstream)
      // per Weiterleitung, calendar-home-set oder href dorthin verweist.
      if (!this.allowed(current)) {
        throw new CalDavError(`Unzulässiges Ziel für den Kalenderzugriff (nur iCloud über https): ${safeOrigin(current)}`, 0, current);
      }
      if (this.requests >= this.budget) throw new BudgetError('Kontingent an Netzwerkanfragen für diesen Lauf erschöpft');
      this.requests++;
      const headers: Record<string, string> = { Authorization: this.auth, 'User-Agent': 'AllPlan/1.0', ...opts.headers };
      if (opts.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/xml; charset=utf-8';
      const res = await this.http({ method, url: current, headers, body: opts.body });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('Location');
        if (!loc) return { res, url: current };
        current = new URL(loc, current).toString();
        continue;
      }
      return { res, url: current };
    }
    throw new CalDavError('Zu viele Weiterleitungen', 0, url);
  }

  private async multistatusText(method: string, url: string, body: string, depth: '0' | '1') {
    const { res, url: finalUrl } = await this.request(method, url, { headers: { Depth: depth }, body });
    const text = await res.text();
    if (res.status !== 207) throw errorFor(res.status, method, finalUrl, text);
    return { text, url: finalUrl };
  }

  private async multistatus(method: string, url: string, body: string, depth: '0' | '1') {
    const { text, url: finalUrl } = await this.multistatusText(method, url, body, depth);
    return { responses: parseMultistatus(text), url: finalUrl };
  }

  /** current-user-principal → calendar-home-set. Liefert absolute URLs. */
  async discover(root = ICLOUD_ROOT): Promise<{ principal: string; home: string }> {
    const p1 = await this.multistatus(
      'PROPFIND', root,
      `${XML_HEAD}<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
      '0',
    );
    const cup = firstProp(p1.responses, NS.DAV, 'current-user-principal');
    const principalHref = textContent(child(cup, NS.DAV, 'href')).trim();
    if (!principalHref) throw new CalDavError('Kein current-user-principal gefunden', 0, root);
    const principal = new URL(principalHref, p1.url).toString();

    const p2 = await this.multistatus(
      'PROPFIND', principal,
      `${XML_HEAD}<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
      '0',
    );
    const hs = firstProp(p2.responses, NS.CALDAV, 'calendar-home-set');
    const homeHref = textContent(child(hs, NS.DAV, 'href')).trim();
    if (!homeHref) throw new CalDavError('Kein calendar-home-set gefunden', 0, principal);
    return { principal, home: new URL(homeHref, p2.url).toString() };
  }

  /** Kalender unter dem calendar-home-set. */
  async listCalendars(home: string): Promise<Calendar[]> {
    const { responses, url } = await this.multistatus(
      'PROPFIND', home,
      `${XML_HEAD}<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/">` +
        '<d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><cs:getctag/><ic:calendar-color/><d:current-user-privilege-set/></d:prop></d:propfind>',
      '1',
    );
    return calendarsFromMultistatus(responses, url);
  }

  private static queryBody(startMs: number, endMs: number, withData: boolean) {
    return (
      `${XML_HEAD}<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      `<d:prop><d:getetag/>${withData ? '<c:calendar-data/>' : ''}</d:prop>` +
      '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
      `<c:time-range start="${icalUtc(startMs)}" end="${icalUtc(endMs)}"/>` +
      '</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>'
    );
  }

  private static multigetBody(calUrl: string, hrefs: string[], withData: boolean) {
    return (
      `${XML_HEAD}<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">` +
      `<d:prop><d:getetag/>${withData ? '<c:calendar-data/>' : ''}</d:prop>` +
      hrefs.map(h => `<d:href>${escapeXml(new URL(h, calUrl).pathname)}</d:href>`).join('') +
      '</c:calendar-multiget>'
    );
  }

  /** REPORT calendar-query: alle VEVENTs, die das UTC-Intervall [startMs, endMs) berühren. */
  async calendarQuery(calUrl: string, startMs: number, endMs: number): Promise<CalObject[]> {
    const { responses, url } = await this.multistatus('REPORT', calUrl, CalDavClient.queryBody(startMs, endMs, true), '1');
    return objectsFromMultistatus(responses, url);
  }

  /**
   * Wie calendarQuery, aber nur href + ETag (ohne calendar-data). Die Antwort ist klein und wird mit dem
   * sparsamen Leser `parseEtagList` ausgewertet.
   */
  async listEtags(calUrl: string, startMs: number, endMs: number): Promise<EtagEntry[]> {
    const { text } = await this.multistatusText('REPORT', calUrl, CalDavClient.queryBody(startMs, endMs, false), '1');
    return parseEtagList(text);
  }

  /** REPORT calendar-multiget für bekannte Objekt-URLs (404 = gelöscht). */
  async multiget(calUrl: string, hrefs: string[]): Promise<CalObject[]> {
    if (!hrefs.length) return [];
    const { responses, url } = await this.multistatus('REPORT', calUrl, CalDavClient.multigetBody(calUrl, hrefs, true), '1');
    return objectsFromMultistatus(responses, url);
  }

  /** calendar-multiget nur mit ETags (404 = gelöscht) – billig, um Änderungen zu erkennen. */
  async multigetEtags(calUrl: string, hrefs: string[]): Promise<EtagEntry[]> {
    if (!hrefs.length) return [];
    const { text } = await this.multistatusText('REPORT', calUrl, CalDavClient.multigetBody(calUrl, hrefs, false), '1');
    return parseEtagList(text);
  }

  /** Legt einen Kalender an (MKCALENDAR). */
  /**
   * Legt einen Kalender an. Zuerst mit MKCALENDAR (RFC 4791). Die Workers-Laufzeit (workerd) lehnt diese Methode
   * aber schon im `fetch` ab („Invalid HTTP method string: MKCALENDAR“) – dann per erweitertem MKCOL (RFC 5689)
   * mit `resourcetype` calendar, was CalDAV-Server (auch Apples CalendarServer) ebenfalls verstehen.
   */
  async mkcalendar(url: string, name: string, color?: string): Promise<void> {
    const props =
      `<d:displayname>${escapeXml(name)}</d:displayname>` +
      (color ? `<ic:calendar-color>${escapeXml(color)}</ic:calendar-color>` : '') +
      '<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>';
    const ns = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ic="http://apple.com/ns/ical/"';
    let method = 'MKCALENDAR';
    let res: HttpResponse;
    try {
      ({ res } = await this.request(method, url, { body: `${XML_HEAD}<c:mkcalendar ${ns}><d:set><d:prop>${props}</d:prop></d:set></c:mkcalendar>` }));
    } catch (e) {
      if (!(e instanceof TypeError) || !/method/i.test(e.message)) throw e;
      method = 'MKCOL';
      ({ res } = await this.request(method, url, {
        body: `${XML_HEAD}<d:mkcol ${ns}><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>${props}</d:prop></d:set></d:mkcol>`,
      }));
    }
    const text = await res.text();
    if (res.status !== 201 && res.status !== 200) {
      const err = errorFor(res.status, method, url, text);
      if (res.status !== 401) {
        throw new CalDavError(`${err.message} – Kalender „${name}“ konnte nicht angelegt werden. Bitte in Apple Kalender (iCloud) einen Kalender „${name}“ anlegen; der Abgleich verwendet ihn dann.`, res.status, url);
      }
      throw err;
    }
  }

  /**
   * Schreibt ein Kalenderobjekt. Ohne etag: nur anlegen (If-None-Match: *), mit etag: nur ändern,
   * wenn unverändert (If-Match). Liefert Status und neuen ETag (falls vom Server gemeldet).
   */
  async put(url: string, ics: string, etag?: string): Promise<{ status: number; etag?: string }> {
    const headers: Record<string, string> = { 'Content-Type': 'text/calendar; charset=utf-8' };
    if (etag) headers['If-Match'] = etag;
    else headers['If-None-Match'] = '*';
    const { res } = await this.request('PUT', url, { headers, body: ics });
    const text = await res.text();
    if (res.status === 412) return { status: 412 };
    if (res.status < 200 || res.status >= 300) throw errorFor(res.status, 'PUT', url, text);
    return { status: res.status, etag: res.headers.get('ETag') ?? undefined };
  }

  async delete(url: string, etag?: string): Promise<number> {
    const headers: Record<string, string> = {};
    if (etag) headers['If-Match'] = etag;
    const { res } = await this.request('DELETE', url, { headers });
    const text = await res.text();
    if (res.status === 404 || res.status === 410 || res.status === 412) return res.status;
    if (res.status < 200 || res.status >= 300) throw errorFor(res.status, 'DELETE', url, text);
    return res.status;
  }
}

/** Nur Schema und Host – für Fehlermeldungen (kein Pfad, keine Zugangsdaten). */
function safeOrigin(url: string): string {
  try { return new URL(url).origin; } catch { return '(ungültige Adresse)'; }
}

function firstProp(rs: DavResponse[], ns: string, local: string) {
  for (const r of rs) {
    const p = getProp(r, ns, local);
    if (p) return p;
  }
  return undefined;
}

export function errorFor(status: number, method: string, url: string, body = ''): CalDavError {
  if (status === 401) return new CalDavError('iCloud hat die Anmeldung abgelehnt (401). Apple-ID oder app-spezifisches Passwort prüfen.', 401, url);
  if (status === 403) return new CalDavError(`iCloud verweigert den Zugriff (403) bei ${method}.`, 403, url);
  const snippet = body.replace(/\s+/g, ' ').slice(0, 200);
  return new CalDavError(`${method} ${new URL(url).pathname} fehlgeschlagen: HTTP ${status}${snippet ? ` – ${snippet}` : ''}`, status, url);
}

/** Kalender aus einer PROPFIND-Antwort (Depth 1) herausfiltern. */
export function calendarsFromMultistatus(responses: DavResponse[], baseUrl: string): Calendar[] {
  const out: Calendar[] = [];
  for (const r of responses) {
    const rt = getProp(r, NS.DAV, 'resourcetype');
    if (!child(rt, NS.CALDAV, 'calendar')) continue;
    const compSet = getProp(r, NS.CALDAV, 'supported-calendar-component-set');
    const components = children(compSet, NS.CALDAV, 'comp').map(c => (c.attrs.name ?? '').toUpperCase()).filter(Boolean);
    const url = new URL(r.href, baseUrl).toString();
    const name = textContent(getProp(r, NS.DAV, 'displayname')).trim() || decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    const cal: Calendar = { url, name, components: components.length ? components : ['VEVENT'] };
    const color = textContent(getProp(r, NS.APPLE, 'calendar-color')).trim();
    // Nur echte Hex-Farben übernehmen – der Wert landet in der App in CSS (z. B. kein url(…) zum Nachladen).
    const hex = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(color) ? color.slice(0, 7) : undefined;
    if (hex) cal.color = hex;
    const ctag = textContent(getProp(r, NS.CS, 'getctag')).trim();
    if (ctag) cal.ctag = ctag;
    const w = writableFrom(r);
    if (w !== undefined) cal.writable = w;
    out.push(cal);
  }
  return out;
}

/** Rechte, die das Anlegen/Ändern von Terminen erlauben (RFC 3744). */
const WRITE_PRIVILEGES = new Set(['all', 'write', 'write-content']);

/**
 * Darf AllPlan in diesen Kalender schreiben? false bei abonnierten Kalendern und wenn current-user-privilege-set
 * kein Schreibrecht enthält (z. B. nur lesend geteilt); undefined, wenn der Server keine Rechte meldet.
 */
export function writableFrom(r: DavResponse): boolean | undefined {
  const rt = getProp(r, NS.DAV, 'resourcetype');
  if (child(rt, NS.CS, 'subscribed')) return false;
  const ps = getProp(r, NS.DAV, 'current-user-privilege-set');
  if (!ps) return undefined;
  const names = children(ps, NS.DAV, 'privilege').flatMap(p => p.children.filter(c => c.ns === NS.DAV).map(c => c.local));
  return names.some(n => WRITE_PRIVILEGES.has(n));
}

/** Präfix von UID und Dateiname aller Objekte, die AllPlan selbst anlegt. */
export const ALLPLAN_PREFIX = 'allplan-';

/**
 * Gehört das Kalenderobjekt (laut Dateiname) AllPlan? Nur solche Objekte ändert oder löscht der Server –
 * zusätzlich zur gespeicherten Zuordnung. Fremde Termine in Kalendern des Nutzers bleiben unberührt.
 */
export function isAllPlanHref(href: string): boolean {
  let p: string;
  try { p = new URL(href, 'https://x.invalid/').pathname; } catch { return false; }
  let name = p.slice(p.lastIndexOf('/') + 1);
  try { name = decodeURIComponent(name); } catch { return false; }
  return name.startsWith(ALLPLAN_PREFIX) && name.endsWith('.ics') && !name.includes('/');
}

export function objectsFromMultistatus(responses: DavResponse[], baseUrl: string): CalObject[] {
  return responses.map(r => {
    const etag = textContent(getProp(r, NS.DAV, 'getetag')).trim() || undefined;
    const dataEl = getProp(r, NS.CALDAV, 'calendar-data');
    const data = dataEl ? textContent(dataEl) : undefined;
    return { href: r.href, url: new URL(r.href, baseUrl).toString(), etag, data, status: r.status };
  });
}

/** Vergleicht zwei Ressourcen-URLs unabhängig von Host-Varianten und Prozent-Kodierung des Pfads. */
export function samePath(a: string, b: string): boolean {
  const norm = (u: string) => {
    const p = new URL(u, 'https://x.invalid/').pathname;
    try { return decodeURIComponent(p); } catch { return p; }
  };
  return norm(a) === norm(b);
}
