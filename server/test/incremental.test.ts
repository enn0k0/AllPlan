/**
 * Inkrementeller Abgleich der gelesenen Kalender: Rechenbudget, nur Geändertes holen, Löschen, Overrides,
 * Horizont-Nachrechnen, sparsame Rückrichtung – gegen das nachgebaute iCloud.
 */
import { describe, expect, it } from 'vitest';
import { K, runAppleSync, SyncDeps, SyncSummary } from '../src/apple/sync';
import { readWindow } from '../src/apple/plan';
import { evaluateResource, HORIZON_FUTURE_DAYS } from '../src/apple/read';
import { parseEtagList } from '../src/caldav/xml';
import type { Calendar } from '../src/caldav/client';
import { kvGet, kvSet } from '../src/db';
import { loadDoc, saveDoc } from '../src/doc';
import { eventsFromIcs } from '../src/ics/events';
import { addDays, todayIn } from '../src/time';
import type { Data, ExternalEvent } from '../src/types';
import { sampleData } from './helpers/data';
import { createDb } from './helpers/fakeDb';
import { FakeICloud, HOME_PATH, PASS, USER } from './helpers/fakeICloud';

const NOW = Date.UTC(2026, 11, 9, 9); // Mi 9.12.2026, 10:00 in Berlin
const DAY = 86_400_000;
const TZ = 'Europe/Berlin';
const PRIVAT = `${HOME_PATH}home/`;

const compact = (date: string) => date.replace(/-/g, '');
const VCAL = (...vevents: string[][]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//DE',
    // VTIMEZONE wie bei iCloud – wird beim Speichern weggekürzt
    'BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'END:STANDARD', 'END:VTIMEZONE',
    ...vevents.flatMap(v => ['BEGIN:VEVENT', ...v, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');

/** Einzeltermin `offset` Tage nach heute (9.12.2026), Stunde h, 1 h lang. */
function single(uid: string, offset: number, h = 9, title = `Termin ${uid}`): string {
  const d = compact(addDays('2026-12-09', offset));
  const hh = String(h).padStart(2, '0');
  const he = String(h + 1).padStart(2, '0');
  return VCAL([`UID:${uid}`, `SUMMARY:${title}`, `DTSTART;TZID=Europe/Berlin:${d}T${hh}0000`, `DTEND;TZID=Europe/Berlin:${d}T${he}0000`,
    'LOCATION:Büro', 'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC', 'BEGIN:VALARM', 'TRIGGER:-PT15M', 'ACTION:DISPLAY', 'DESCRIPTION:x', 'END:VALARM']);
}

function series(uid: string, rule = 'FREQ=WEEKLY;BYDAY=TU', start = '20260106T070000', title = `Serie ${uid}`, extra: string[][] = []): string {
  const end = start.slice(0, 9) + String(+start.slice(9, 11) + 1).padStart(2, '0') + start.slice(11);
  return VCAL([`UID:${uid}`, `SUMMARY:${title}`, `DTSTART;TZID=Europe/Berlin:${start}`, `DTEND;TZID=Europe/Berlin:${end}`, `RRULE:${rule}`], ...extra);
}

function setup(opts: { parseBudget?: number; budget?: number } = {}) {
  const db = createDb();
  const icloud = new FakeICloud();
  let now = NOW;
  const deps = (): SyncDeps => ({
    db, http: icloud.http, tz: TZ, appleId: USER, applePassword: PASS, now, budget: opts.budget, parseBudget: opts.parseBudget,
  });
  const sync = () => runAppleSync(deps());
  const doc = async () => (await loadDoc(db)) as { version: number; data: Data };
  const external = async () => (await doc()).data.external ?? [];
  const setNow = (ms: number) => { now = ms; };
  /** Erwartung: alle Objekte von „Privat“ auf einmal (wie früher) ausgewertet, im Lesefenster. */
  const reference = async (): Promise<ExternalEvent[]> => {
    const cals = (await kvGet<Calendar[]>(db, K.calendars))!;
    const cal = cals.find(c => c.name === 'Privat')!;
    const win = readWindow(todayIn(TZ, now));
    const texts = [...icloud.calendars.get(PRIVAT)!.objects.values()].map(o => o.data);
    return eventsFromIcs(texts, { tz: TZ, from: win.from, to: win.to, calendar: cal.name, calendarId: cal.url, color: cal.color });
  };
  const start = async (data: Data = { ...sampleData(), blocks: [] }) => {
    await saveDoc(db, 0, data);
    await sync(); // Kalenderliste bekannt, „AllPlan“ angelegt
    const cals = (await kvGet<Calendar[]>(db, K.calendars))!;
    await kvSet(db, K.read, [cals.find(c => c.name === 'Privat')!.url]);
  };
  /** Läuft, bis der Lesecache vollständig ist; liefert alle Zusammenfassungen. */
  const untilComplete = async (max = 60) => {
    const runs: SyncSummary[] = [];
    for (let i = 0; i < max; i++) {
      const s = await sync();
      expect(s.ok, s.error).toBe(true);
      runs.push(s);
      if (!s.progress) return runs;
    }
    throw new Error('Abgleich wurde nicht fertig');
  };
  return { db, icloud, sync, doc, external, reference, start, untilComplete, setNow };
}

const byId = (ev: ExternalEvent[]) => [...ev].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

describe('Inkrementeller Abgleich', () => {
  it('erster Abgleich verteilt sich auf mehrere Läufe und ist danach vollständig', async () => {
    const { icloud, start, untilComplete, external, reference, db } = setup({ parseBudget: 30 });
    for (let i = 0; i < 80; i++) icloud.setObject(PRIVAT, `s${i}.ics`, single(`s${i}`, (i % 56) - 5, 8 + (i % 8)));
    for (let i = 0; i < 6; i++) icloud.setObject(PRIVAT, `r${i}.ics`, series(`r${i}`, i % 2 ? 'FREQ=WEEKLY;BYDAY=MO,WE' : 'FREQ=WEEKLY;BYDAY=TU'));
    await start();

    const runs = await untilComplete();
    expect(runs.length).toBeGreaterThan(3);
    expect(runs[0].progress).toEqual({ done: expect.any(Number), total: 86 });
    expect(runs[0].progress!.done).toBeLessThan(86);
    // Fortschritt wird über Läufe hinweg im Status gespeichert und am Ende gelöscht
    const st = await kvGet<{ progress: unknown }>(db, K.status);
    expect(st!.progress).toBeNull();
    expect(runs[0].readTotal).toBe(86);
    // Kein Lauf überschreitet das Budget um mehr als eine Ressource (größte Serie: 2 × wöchentlich ≈ 37)
    for (const r of runs) expect(r.parseWork).toBeLessThanOrEqual(30 + 40);
    // Jede Ressource wurde genau einmal ausgewertet und genau einmal geholt
    expect(runs.reduce((n, r) => n + r.parsed, 0)).toBe(86);
    expect(new Set(icloud.served).size).toBe(86);
    // Zwischenstände waren schon teilweise sichtbar, am Ende ist alles da
    expect(runs[0].externalEvents).toBeGreaterThan(0);
    expect(runs[0].externalEvents).toBeLessThan(runs[runs.length - 1].externalEvents);
    expect(byId(await external())).toEqual(byId(await reference()));
  });

  it('Fortschritt bleibt über einen fehlgeschlagenen Lauf hinweg im Status erhalten', async () => {
    const { icloud, start, sync, db } = setup({ parseBudget: 10 });
    for (let i = 0; i < 40; i++) icloud.setObject(PRIVAT, `s${i}.ics`, single(`s${i}`, i % 20));
    await start();
    const s1 = await sync();
    expect(s1.progress).toEqual({ done: expect.any(Number), total: 40 });
    expect((await kvGet<{ progress: unknown }>(db, K.status))!.progress).toEqual(s1.progress);
    icloud.password = 'anders'; // iCloud lehnt ab → Lauf scheitert vor dem Lesen
    expect((await sync()).ok).toBe(false);
    const st = (await kvGet<{ progress: unknown; lastError: string }>(db, K.status))!;
    expect(st.lastError).toContain('401');
    expect(st.progress).toEqual(s1.progress);
  });

  it('danach: nur geänderte Termine werden geholt und ausgewertet; Gelöschtes verschwindet; Neues kommt dazu', async () => {
    const { icloud, start, untilComplete, sync, external, reference, doc } = setup();
    for (let i = 0; i < 40; i++) icloud.setObject(PRIVAT, `s${i}.ics`, single(`s${i}`, i % 50));
    for (let i = 0; i < 4; i++) icloud.setObject(PRIVAT, `r${i}.ics`, series(`r${i}`));
    await start();
    await untilComplete();

    // unverändert: nichts geholt, nichts ausgewertet, keine neue Version
    const v0 = (await doc()).version;
    icloud.served = [];
    icloud.queries = 0;
    let s = await sync();
    expect(s).toMatchObject({ ok: true, parsed: 0, externalChanged: false });
    expect(icloud.queries).toBe(0);
    expect(icloud.served).toEqual([]);
    expect((await doc()).version).toBe(v0);

    // ein Termin geändert → genau dieser wird geholt und ausgewertet
    icloud.setObject(PRIVAT, 's7.ics', single('s7', 7, 15, 'Verschoben'));
    icloud.served = [];
    s = await sync();
    expect(s).toMatchObject({ ok: true, parsed: 1, externalChanged: true });
    expect(icloud.served).toEqual(['s7.ics']);
    expect((await external()).find(e => e.uid === 's7')).toMatchObject({ title: 'Verschoben', start: 900, end: 960, location: 'Büro', alarms: [15] });
    expect(byId(await external())).toEqual(byId(await reference()));

    // eine Serie geändert → nur diese
    icloud.setObject(PRIVAT, 'r2.ics', series('r2', 'FREQ=WEEKLY;BYDAY=TU;COUNT=50', '20260106T070000', 'Kürzer'));
    icloud.served = [];
    s = await sync();
    expect(s.parsed).toBe(1);
    expect(icloud.served).toEqual(['r2.ics']);
    expect(byId(await external())).toEqual(byId(await reference()));

    // gelöscht → verschwindet ohne Download
    icloud.deleteObject(PRIVAT, 's3.ics');
    icloud.served = [];
    s = await sync();
    expect(s).toMatchObject({ parsed: 0, externalChanged: true });
    expect(icloud.served).toEqual([]);
    expect((await external()).some(e => e.uid === 's3')).toBe(false);
    expect(byId(await external())).toEqual(byId(await reference()));

    // neu → nur dieser
    icloud.setObject(PRIVAT, 'neu.ics', single('neu', 2, 11));
    icloud.served = [];
    s = await sync();
    expect(s.parsed).toBe(1);
    expect(icloud.served).toEqual(['neu.ics']);
    expect(byId(await external())).toEqual(byId(await reference()));
  });

  it('Overrides (gleiche UID in einer Ressource) bleiben korrekt, auch nach Änderung eines Overrides', async () => {
    const { icloud, start, untilComplete, sync, external, reference } = setup();
    const withOverrides = (movedTo: string) => series('weekly', 'FREQ=WEEKLY;BYDAY=TH', '20261001T100000', 'Jour fixe', [
      // 17.12. verschoben
      ['UID:weekly', 'RECURRENCE-ID;TZID=Europe/Berlin:20261217T100000', 'SUMMARY:Jour fixe (verschoben)',
        `DTSTART;TZID=Europe/Berlin:${movedTo}`, `DTEND;TZID=Europe/Berlin:${movedTo.slice(0, 9)}${String(+movedTo.slice(9, 11) + 1).padStart(2, '0')}0000`],
      // 24.12. abgesagt
      ['UID:weekly', 'RECURRENCE-ID;TZID=Europe/Berlin:20261224T100000', 'STATUS:CANCELLED', 'SUMMARY:Jour fixe',
        'DTSTART;TZID=Europe/Berlin:20261224T100000', 'DTEND;TZID=Europe/Berlin:20261224T110000'],
    ]);
    icloud.setObject(PRIVAT, 'weekly.ics', withOverrides('20261218T140000'));
    icloud.setObject(PRIVAT, 'other.ics', single('other', 1));
    await start();
    await untilComplete();

    let ev = (await external()).filter(e => e.uid === 'weekly');
    expect(ev.find(e => e.date === '2026-12-17')).toBeUndefined();
    expect(ev.find(e => e.date === '2026-12-18')).toMatchObject({ title: 'Jour fixe (verschoben)', start: 840 });
    expect(ev.find(e => e.date === '2026-12-24')).toBeUndefined();
    expect(ev.find(e => e.date === '2026-12-31')).toMatchObject({ title: 'Jour fixe', start: 600 });
    expect(byId(await external())).toEqual(byId(await reference()));

    // Override erneut verschoben → nur diese Ressource
    icloud.setObject(PRIVAT, 'weekly.ics', withOverrides('20261216T080000'));
    icloud.served = [];
    const s = await sync();
    expect(s.parsed).toBe(1);
    expect(icloud.served).toEqual(['weekly.ics']);
    ev = (await external()).filter(e => e.uid === 'weekly');
    expect(ev.find(e => e.date === '2026-12-18')).toBeUndefined();
    expect(ev.find(e => e.date === '2026-12-16')).toMatchObject({ title: 'Jour fixe (verschoben)', start: 480 });
    expect(byId(await external())).toEqual(byId(await reference()));
  });

  it('Horizont: Serien werden ohne Download nachgerechnet, neu ins Fenster rückende Termine geholt', async () => {
    const { icloud, start, untilComplete, sync, external, reference, setNow, db } = setup();
    icloud.setObject(PRIVAT, 'weekly.ics', series('weekly', 'FREQ=WEEKLY;BYDAY=WE'));
    icloud.setObject(PRIVAT, 'bald.ics', single('bald', 3));
    icloud.setObject(PRIVAT, 'spaeter.ics', single('spaeter', 100));
    icloud.setObject(PRIVAT, 'fern.ics', single('fern', HORIZON_FUTURE_DAYS + 5)); // außerhalb der ersten Liste
    await start();
    await untilComplete();
    expect(icloud.served.sort()).toEqual(['bald.ics', 'spaeter.ics', 'weekly.ics']);
    const stored = await db.prepare("SELECT ics, open FROM ext_objects WHERE href LIKE '%weekly.ics'").first<{ ics: string; open: number }>();
    expect(stored!.open).toBe(1);
    expect(stored!.ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=WE');
    expect(stored!.ics).not.toContain('VTIMEZONE'); // gekürzt
    const single0 = await db.prepare("SELECT ics, open FROM ext_objects WHERE href LIKE '%bald.ics'").first<{ ics: string | null; open: number }>();
    expect(single0).toEqual({ ics: null, open: 0 }); // Einzeltermine brauchen keine ICS

    // Ein Tag später: Fenster bleibt im gelisteten Bereich → keine Anfrage, keine Auswertung
    setNow(NOW + DAY);
    icloud.served = [];
    icloud.queries = 0;
    let s = await sync();
    expect(s).toMatchObject({ ok: true, parsed: 0 });
    expect(icloud.queries).toBe(0);
    expect(byId(await external())).toEqual(byId(await reference()));

    // 70 Tage später: Fenster (bis heute + 56) läuft über das Horizont-Ende (Auswertung + 120) hinaus
    setNow(NOW + 70 * DAY);
    icloud.served = [];
    s = await sync();
    expect(s.ok).toBe(true);
    expect(icloud.served).toEqual(['fern.ics']); // die Serie wird aus der gespeicherten ICS nachgerechnet
    expect(s.parsed).toBe(2); // Serie + neuer Termin; Einzeltermine werden nicht nachgerechnet
    const today = todayIn(TZ, NOW + 70 * DAY);
    const win = readWindow(today);
    const weekly = (await external()).filter(e => e.uid === 'weekly');
    expect(weekly.at(-1)!.date > addDays(win.to, -7)).toBe(true); // Vorkommen bis ans Fensterende
    expect((await external()).some(e => e.uid === 'fern')).toBe(true);
    expect((await external()).some(e => e.uid === 'bald')).toBe(false); // aus dem Fenster gefallen
    expect(byId(await external())).toEqual(byId(await reference()));
  });

  it('Rückrichtung holt nur geänderte AllPlan-Termine vollständig', async () => {
    const { icloud, sync, db } = setup();
    const d = sampleData();
    for (let i = 0; i < 20; i++) {
      d.blocks.push({ id: `x${i}`, weekStart: '2026-12-07', date: '2026-12-15', start: 600 + i, end: 660 + i, source: { type: 'goal', id: 'g1' }, status: 'planned' });
    }
    await saveDoc(db, 0, d);
    expect((await sync()).created).toBe(22);
    await sync(); // prüft per ETag-Liste, schreibt nichts → merkt sich den ctag
    const allplan = icloud.findCalendar('AllPlan')!;

    // unverändert → gar keine Anfrage an „AllPlan“
    icloud.log = [];
    await sync();
    expect(icloud.count('REPORT')).toBe(0);

    // ein Termin in Apple Kalender verschoben → ETag-Liste + genau ein Objekt mit Daten
    const obj = allplan[1].objects.get('allplan-x5.ics')!;
    icloud.setObject(allplan[0], 'allplan-x5.ics', obj.data.replace('DTSTART;TZID=Europe/Berlin:20261215T', 'DTSTART;TZID=Europe/Berlin:20261216T')
      .replace('DTEND;TZID=Europe/Berlin:20261215T', 'DTEND;TZID=Europe/Berlin:20261216T'));
    icloud.served = [];
    icloud.log = [];
    const s = await sync();
    expect(s).toMatchObject({ ok: true, movedFromApple: 1, updated: 0 });
    expect(icloud.count('REPORT')).toBe(2);
    expect(icloud.served).toEqual(['allplan-x5.ics']);
  });

  it('Auswertung: Gewicht, offene Serien, Einzeltermin über das Horizont-Ende', () => {
    const one = evaluateResource(single('a', 2), TZ, '2026-12-02', '2027-04-08');
    expect(one).toMatchObject({ uid: 'a', weight: 1, open: false, ics: null });
    expect(one.occ).toHaveLength(1);
    expect(one.occ[0]).not.toHaveProperty('calendar');
    const weekly = evaluateResource(series('w'), TZ, '2026-12-02', '2027-04-08');
    expect(weekly.open).toBe(true);
    expect(weekly.weight).toBe(weekly.occ.length);
    expect(weekly.weight).toBeGreaterThan(15);
    const long = evaluateResource(VCAL(['UID:lang', 'SUMMARY:Lang', 'DTSTART;VALUE=DATE:20270401', 'DTEND;VALUE=DATE:20270420']), TZ, '2026-12-02', '2027-04-08');
    expect(long.open).toBe(true); // reicht über das Horizont-Ende
    expect(long.ics).toContain('DTEND;VALUE=DATE:20270420');
  });

  it('gekürzte ICS behält die Ganztags-Kennzeichnung (Outlook-Art) fürs Nachrechnen', () => {
    const ev = evaluateResource(VCAL(['UID:ms', 'SUMMARY:Homeoffice', 'DTSTART;TZID=Europe/Berlin:20261204T000000',
      'DTEND;TZID=Europe/Berlin:20261205T000000', 'RRULE:FREQ=WEEKLY', 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE']), TZ, '2026-12-02', '2027-04-08');
    expect(ev.occ.every(o => o.allDay && o.start === 0 && o.end === 1440)).toBe(true);
    expect(ev.ics).toContain('X-MICROSOFT-CDO-ALLDAYEVENT:TRUE');
    const again = evaluateResource(ev.ics!, TZ, '2027-04-01', '2027-08-01');
    expect(again.occ.length).toBeGreaterThan(10);
    expect(again.occ.every(o => o.allDay)).toBe(true);
  });

  it('sparsamer ETag-Leser: Präfixe, Standard-Namespace, &quot;, 404, <getetag/> in 404-propstat', () => {
    const xml = '<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>/c/a.ics</href><propstat><prop><getetag>&quot;1&quot;</getetag></prop>' +
      '<status>HTTP/1.1 200 OK</status></propstat></response>' +
      '<D:response xmlns:D="DAV:"><D:href>/c/b%20c.ics</D:href><D:propstat><D:prop><D:getetag/></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat></D:response>' +
      '<response><href>/c/gone.ics</href><status>HTTP/1.1 404 Not Found</status></response>' +
      '<responsedescription>egal</responsedescription></multistatus>';
    expect(parseEtagList(xml)).toEqual([
      { href: '/c/a.ics', etag: '"1"', status: 200 },
      { href: '/c/b%20c.ics', status: 404 },
      { href: '/c/gone.ics', status: 404 },
    ]);
  });
});

describe('Benchmark (realistischer Kalender: 300 Einzeltermine + 40 Serien)', () => {
  it('eingeschwungen werden nur wenige Termine ausgewertet', async () => {
    const { icloud, start, untilComplete, sync, external, reference } = setup();
    const rules = ['FREQ=WEEKLY;BYDAY=MO', 'FREQ=WEEKLY;BYDAY=TU,TH', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', 'FREQ=MONTHLY;BYDAY=1WE', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', 'FREQ=YEARLY'];
    for (let i = 0; i < 300; i++) icloud.setObject(PRIVAT, `s${i}.ics`, single(`s${i}`, (i % 120) - 7, 7 + (i % 12)));
    for (let i = 0; i < 40; i++) {
      const extra = i % 5 === 0
        ? [[`UID:r${i}`, 'RECURRENCE-ID;TZID=Europe/Berlin:20261215T080000', 'SUMMARY:verschoben', 'DTSTART;TZID=Europe/Berlin:20261215T120000', 'DTEND;TZID=Europe/Berlin:20261215T130000']]
        : [];
      icloud.setObject(PRIVAT, `r${i}.ics`, series(`r${i}`, rules[i % rules.length], '20260105T080000', `Serie ${i}`, extra));
    }
    // Vergleich: alles auf einmal auswerten (bisheriges Verfahren bei jeder Änderung)
    const texts = [...icloud.calendars.get(PRIVAT)!.objects.values()].map(o => o.data);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) eventsFromIcs(texts, { tz: TZ, from: '2026-12-02', to: '2027-02-03', calendar: 'P', calendarId: 'p' });
    const fullMs = (performance.now() - t0) / 5;

    await start();
    const t1 = performance.now();
    const runs = await untilComplete();
    const firstMs = (performance.now() - t1) / runs.length;
    expect(byId(await external())).toEqual(byId(await reference()));

    // eingeschwungen: zwei Termine geändert
    const steady: number[] = [];
    let parsed = 0;
    for (let k = 0; k < 5; k++) {
      icloud.setObject(PRIVAT, `s${k * 7}.ics`, single(`s${k * 7}`, k, 10, `geändert ${k}`));
      icloud.setObject(PRIVAT, `r${k}.ics`, series(`r${k}`, rules[k % rules.length], '20260105T090000', `Serie ${k} neu`));
      const t = performance.now();
      const s = await sync();
      steady.push(performance.now() - t);
      expect(s.ok).toBe(true);
      expect(s.parsed).toBe(2);
      parsed += s.parsed;
    }
    const t2 = performance.now();
    const idle = await sync();
    const idleMs = performance.now() - t2;
    expect(idle.parsed).toBe(0);
    expect(byId(await external())).toEqual(byId(await reference()));

    const fmt = (n: number) => n.toFixed(1);
    const lines = [
      '',
      '── Benchmark (Node, Wanduhr inkl. Fake-iCloud und SQLite; nur Richtwerte) ──',
      `Kalender: 300 Einzeltermine + 40 Serien = 340 Ressourcen, ${(await external()).length} Einträge im Lesefenster`,
      `bisher: alles auswerten bei jeder Änderung              ${fmt(fullMs)} ms (nur eventsFromIcs)`,
      `erster Abgleich: ${runs.length} Läufe, Gewicht je Lauf ${runs.map(r => r.parseWork).join('/')}`,
      `                 Ø ${fmt(firstMs)} ms je Lauf (ganzer Lauf)`,
      `eingeschwungen: 2 geänderte Termine je Lauf → ${parsed / 5} ausgewertet, ${steady.map(fmt).join(' / ')} ms je Lauf`,
      `unverändert:    ${idle.parsed} ausgewertet, ${fmt(idleMs)} ms`,
      '',
    ];
    process.stdout.write(lines.join('\n') + '\n');
  });
});
