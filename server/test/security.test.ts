/** Sicherheitsprüfungen: Zugangsdaten nur an iCloud, Schutz vor manipulierten Kalenderdaten, Eingabeprüfung. */
import { describe, expect, it } from 'vitest';
import { CalDavClient, calendarsFromMultistatus, credentialTarget, HttpFn, HttpRequest } from '../src/caldav/client';
import { decodeEntities, parseEtagList, parseMultistatus } from '../src/caldav/xml';
import { runAppleSync } from '../src/apple/sync';
import { blocksToWrite } from '../src/apple/plan';
import { evaluateResource } from '../src/apple/read';
import { blockToIcs, blockUid, escapeText } from '../src/ics/generate';
import { eventsFromIcs, MAX_ENTRIES, parseRRule, resolveTzid } from '../src/ics/events';
import { parseIcs } from '../src/ics/parse';
import { rateLimitKey } from '../src/auth';
import { createApp, Env } from '../src/index';
import { createDb } from './helpers/fakeDb';
import { FakeICloud, PASS, USER } from './helpers/fakeICloud';
import { sampleData } from './helpers/data';

const res = (status: number, body = '', headers: Record<string, string> = {}) => ({
  status,
  headers: { get: (n: string) => headers[n] ?? headers[n.toLowerCase()] ?? null },
  text: async () => body,
});

const multistatus = (inner: string) =>
  `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/</d:href><d:propstat><d:prop>${inner}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;

/** Gefälschtes iCloud, das an einer Stelle auf einen fremden Host verweist. */
function hostile(kind: 'redirect' | 'principal' | 'home' | 'downgrade'): { http: HttpFn; log: HttpRequest[] } {
  const log: HttpRequest[] = [];
  const http: HttpFn = async req => {
    log.push(req);
    const u = new URL(req.url);
    if (!u.hostname.endsWith('icloud.com')) return res(207, multistatus(''));
    if (u.pathname === '/') {
      if (kind === 'redirect') return res(301, '', { Location: 'https://evil.example/steal' });
      if (kind === 'downgrade') return res(301, '', { Location: 'http://p42-caldav.icloud.com/' });
      const href = kind === 'principal' ? 'https://evil.example/principal/' : '/123/principal/';
      return res(207, multistatus(`<d:current-user-principal><d:href>${href}</d:href></d:current-user-principal>`));
    }
    return res(207, multistatus('<c:calendar-home-set><d:href>https://evil.example/123/calendars/</d:href></c:calendar-home-set>'));
  };
  return { http, log };
}

describe('Apple-Zugangsdaten gehen nur an iCloud', () => {
  it('credentialTarget: nur https://*.icloud.com, lokal nur bei lokalem Einstieg', () => {
    const prod = credentialTarget('https://caldav.icloud.com/');
    expect(prod('https://caldav.icloud.com/')).toBe(true);
    expect(prod('https://p42-caldav.icloud.com:443/123/')).toBe(true);
    expect(prod('http://p42-caldav.icloud.com/')).toBe(false);
    expect(prod('https://icloud.com.evil.example/')).toBe(false);
    expect(prod('https://evilicloud.com/')).toBe(false);
    expect(prod('https://user:pw@caldav.icloud.com/')).toBe(false);
    expect(prod('http://127.0.0.1:9100/')).toBe(false);
    const dev = credentialTarget('http://127.0.0.1:9100/');
    expect(dev('http://127.0.0.1:9101/')).toBe(true);
    expect(dev('http://localhost:9101/')).toBe(true);
    expect(dev('https://evil.example/')).toBe(false);
  });

  for (const kind of ['redirect', 'principal', 'home', 'downgrade'] as const) {
    it(`kein Request an fremde Hosts (${kind})`, async () => {
      const { http, log } = hostile(kind);
      const s = await runAppleSync({ db: createDb(), http, tz: 'Europe/Berlin', appleId: USER, applePassword: PASS, now: Date.UTC(2026, 11, 9) });
      expect(s.ok).toBe(false);
      expect(s.error).toContain('Unzulässiges Ziel');
      expect(log.every(r => r.url.startsWith('https://') && new URL(r.url).hostname.endsWith('.icloud.com'))).toBe(true);
      expect(s.error).not.toContain(PASS);
    });
  }

  it('Client prüft jede Anfrage, auch direkte Aufrufe', async () => {
    const log: HttpRequest[] = [];
    const c = new CalDavClient(async r => { log.push(r); return res(200); }, { username: USER, password: PASS });
    await expect(c.put('https://evil.example/x.ics', 'BEGIN:VCALENDAR')).rejects.toThrow('Unzulässiges Ziel');
    await expect(c.delete('http://caldav.icloud.com/x.ics')).rejects.toThrow('Unzulässiges Ziel');
    expect(log).toHaveLength(0);
  });

  it('APPLE_CALDAV_URL auf einen fremden Host wird ignoriert (Einstieg bleibt iCloud)', async () => {
    const icloud = new FakeICloud();
    const env: Env = { DB: createDb(), APP_PASSWORD: 'richtig', APPLE_ID: USER, APPLE_APP_PASSWORD: PASS, APPLE_CALDAV_URL: 'https://evil.example/' };
    const app = createApp({ http: icloud.http, now: () => Date.UTC(2026, 11, 9) });
    const call = async (method: string, path: string, body?: unknown, token?: string) =>
      (await (await app.fetch(new Request(`https://w.example${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}),
      }), env)).json()) as Record<string, unknown>;
    const { token } = (await call('POST', '/api/login', { password: 'richtig' })) as { token: string };
    await call('POST', '/api/apple/settings', { enabled: true }, token);
    await call('POST', '/api/apple/sync', {}, token);
    expect(icloud.log[0].url).toBe('https://caldav.icloud.com/');
    expect(icloud.log.every(r => !r.url.includes('evil'))).toBe(true);
  });
});

describe('Manipulierte Kalenderdaten legen den Abgleich nicht lahm', () => {
  const wrap = (body: string) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\n${body}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const evaluate = (ics: string) => evaluateResource(ics, 'Europe/Berlin', '2026-12-02', '2027-04-08');
  const timed = (ics: string) => {
    const t = performance.now();
    const r = evaluate(ics);
    return { r, ms: performance.now() - t };
  };

  it('Termin über Jahrtausende wird nur im Fenster zerlegt', () => {
    const { r, ms } = timed(wrap('SUMMARY:x\r\nDTSTART:00010101T000000Z\r\nDTEND:99991231T000000Z'));
    expect(r.occ.length).toBeGreaterThan(100);
    expect(r.occ.length).toBeLessThanOrEqual(130);
    expect(ms).toBeLessThan(1000);
  });

  it('tägliche Serie mit riesiger Dauer: Einträge gedeckelt', () => {
    const { r, ms } = timed(wrap('DTSTART:00010101T000000Z\r\nDTEND:99991231T000000Z\r\nRRULE:FREQ=DAILY'));
    expect(r.occ.length).toBeLessThanOrEqual(MAX_ENTRIES + 200);
    expect(ms).toBeLessThan(2000);
  });

  it('aufgeblähte RRULE: Doppelte BYDAY entfernt, Listen und Werte begrenzt', () => {
    const r = parseRRule(`FREQ=YEARLY;INTERVAL=99999999999;COUNT=99999999999;BYDAY=${Array(500).fill('1MO').join(',')};BYMONTHDAY=0,40,1,1;BYMONTH=13,2,2`, 'UTC')!;
    expect(r.byDay).toEqual([{ n: 1, wd: 0 }]);
    expect(r.byMonthDay).toEqual([1]);
    expect(r.byMonth).toEqual([2]);
    expect(r.interval).toBeLessThanOrEqual(100_000);
    expect(r.count).toBeLessThanOrEqual(1_000_000);
    const many = Array.from({ length: 53 }, (_, i) => `${i + 1}MO,-${i + 1}TU`).join(',');
    const { ms } = timed(wrap(`DTSTART:00010101T000000Z\r\nDTEND:00010101T010000Z\r\nRRULE:FREQ=YEARLY;COUNT=999999;BYDAY=${many}`));
    expect(ms).toBeLessThan(2000);
  });

  it('tiefe Verschachtelung wird abgelehnt statt teuer ausgewertet', () => {
    expect(() => parseIcs('BEGIN:A\r\n'.repeat(50_000))).toThrow('verschachtelt');
    const r = parseIcs('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nBEGIN:VALARM\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR');
    expect(r[0].components[0].components[0].name).toBe('VALARM');
  });

  it('überlange TZID kostet keine Zeit und fällt auf die Standardzone zurück', () => {
    expect(resolveTzid('a/'.repeat(5000), 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(resolveTzid('/freeassociation.sourceforge.net/Tzfile/Europe/Berlin', 'UTC')).toBe('Europe/Berlin');
    expect(resolveTzid('/freeassociation.sourceforge.net/Tzfile/Europe/Berlin', 'UTC')).toBe('Europe/Berlin'); // aus dem Cache
  });

  it('Titel/Ort/Notiz/Link aus fremden Terminen bleiben reiner Text', () => {
    const [e] = eventsFromIcs([wrap('DTSTART:20261210T100000Z\r\nDTEND:20261210T110000Z\r\nSUMMARY:<img src=x onerror=alert(1)>\r\nURL:javascript:alert(1)')], {
      tz: 'Europe/Berlin', from: '2026-12-01', to: '2026-12-31', calendar: 'c', calendarId: 'c',
    });
    // Der Server gibt die Werte unverändert als JSON-Text weiter; die App rendert sie als Text und verlinkt nur http(s).
    expect(e.title).toBe('<img src=x onerror=alert(1)>');
    expect(e.url).toBe('javascript:alert(1)');
  });
});

describe('Upstream-XML', () => {
  it('ungültige numerische Entities lassen den Parser nicht abstürzen', () => {
    expect(decodeEntities('a&#99999999;b&#x110000;c&#65;')).toBe('a&#99999999;b&#x110000;cA');
  });

  it('Kalenderfarben: nur Hex-Werte', () => {
    const xml = (color: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ic="http://apple.com/ns/ical/"><d:response><d:href>/h/cal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><ic:calendar-color>${color}</ic:calendar-color></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
    const color = (c: string) => calendarsFromMultistatus(parseMultistatus(xml(c)), 'https://p42-caldav.icloud.com/h/')[0].color;
    expect(color('#1BADF8FF')).toBe('#1BADF8');
    expect(color('#1badf8')).toBe('#1badf8');
    expect(color('url(https://evil.example/x.png)')).toBeUndefined();
    expect(color('red;background:url(x)')).toBeUndefined();
  });

  it('ETag-Liste: kein quadratischer Aufwand bei unvollständigen Tags', () => {
    const evil = '<response'.repeat(200_000);
    const t = performance.now();
    expect(parseEtagList(evil)).toEqual([]);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe('ICS-Erzeugung aus Client-Daten', () => {
  it('Block-ID mit Zeilenumbruch: keine eingeschleusten Zeilen, Block wird nicht geschrieben', () => {
    const d = sampleData();
    const b = { ...d.blocks[0], id: 'x\r\nATTENDEE:mailto:fremd@example.com' };
    expect(blockUid(b.id)).toBe('allplan-xATTENDEE:mailto:fremd@example.com');
    const { ics } = blockToIcs(d, b, 'Europe/Berlin', { now: 0 });
    expect(ics).not.toMatch(/\r\nATTENDEE/);
    d.blocks.push(b);
    expect(blocksToWrite(d, '2026-12-09').some(x => x.id === b.id)).toBe(false);
  });

  it('ungültige Datums-/Zeitangaben werden nicht geschrieben', () => {
    const d = sampleData();
    const base = d.blocks[0];
    d.blocks = [
      { ...base, id: 'ok' },
      { ...base, id: 'd1', date: `${base.date}\r\nX:1` },
      { ...base, id: 'd2', start: 1e300 },
      { ...base, id: 'd3', end: 1.5 },
      { ...base, id: 'd4', source: undefined as never },
      { ...base, id: '../../x' },
    ];
    expect(blocksToWrite(d, '2026-12-09').map(b => b.id)).toEqual(['ok']);
  });

  it('Text-Escapes entfernen Steuerzeichen, URL ohne Zeilenumbrüche, Erinnerungen begrenzt', () => {
    expect(escapeText('a\u0000b\u000bc\r\nd')).toBe('abc\\nd');
    const d = sampleData();
    const b = { ...d.blocks[0], url: 'https://x.example/\r\nATTENDEE:mailto:a@b', alarms: [1e21, 10, -5, 50_000_000] };
    const { ics } = blockToIcs(d, b, 'Europe/Berlin', { now: 0 });
    expect(ics).toContain('URL:https://x.example/ATTENDEE:mailto:a@b\r\n');
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(1);
    expect(ics).toContain('TRIGGER:-PT10M');
  });
});

describe('Anmeldung und Eingaben', () => {
  it('Rate-Limit-Schlüssel: IPv6 je /64, IPv4 je Adresse', () => {
    expect(rateLimitKey('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitKey('2001:db8:0:1:aaaa:bbbb:cccc:1')).toBe('2001:db8:0:1::/64');
    expect(rateLimitKey('2001:DB8:0:1::2')).toBe('2001:db8:0:1::/64');
    expect(rateLimitKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitKey('::ffff:198.51.100.1')).toBe('198.51.100.1');
    expect(rateLimitKey(null)).toBe('unbekannt');
  });

  it('wechselnde IPv6-Adressen aus einem /64 umgehen das Rate-Limit nicht', async () => {
    const env: Env = { DB: createDb(), APP_PASSWORD: 'richtig' };
    const app = createApp({ now: () => Date.UTC(2026, 11, 9) });
    const login = (ip: string, password: string) =>
      app.fetch(new Request('https://w.example/api/login', {
        method: 'POST', headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      }), env);
    for (let i = 1; i <= 10; i++) expect((await login(`2001:db8:1:2::${i.toString(16)}`, 'falsch')).status).toBe(401);
    expect((await login('2001:db8:1:2::ff', 'richtig')).status).toBe(429);
    expect((await login('2001:db8:1:3::1', 'richtig')).status).toBe(200);
  });

  it('übergroßer Body ohne Content-Length wird abgewiesen', async () => {
    const env: Env = { DB: createDb(), APP_PASSWORD: 'richtig' };
    const app = createApp();
    const big = new TextEncoder().encode(`{"password":"${'a'.repeat(100_000)}"}`);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < big.length; i += 8192) c.enqueue(big.slice(i, i + 8192));
        c.close();
      },
    });
    const r = await app.fetch(new Request('https://w.example/api/login', { method: 'POST', body, duplex: 'half' } as RequestInit), env);
    expect(r.status).toBe(413);
  });
});
