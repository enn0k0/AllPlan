/**
 * Apple-Kalender je Ziel/Aufgabe/Termin, feste Termine in Apple Kalender, Kalenderliste im Datendokument und
 * Schutz fremder Termine.
 */
import { describe, expect, it } from 'vitest';
import {
  buildDesired, diffWrite, eventKey, eventOccurrences, Mapping, resolveCalendar, reverse, WriteTargets,
} from '../src/apple/plan';
import { evaluateResource } from '../src/apple/read';
import { K, runAppleSync, SyncDeps } from '../src/apple/sync';
import { calendarsFromMultistatus, isAllPlanHref, samePath } from '../src/caldav/client';
import { parseMultistatus } from '../src/caldav/xml';
import { kvGet, kvSet } from '../src/db';
import { loadDoc, saveDoc } from '../src/doc';
import type { Data } from '../src/types';
import { sampleData } from './helpers/data';
import { createDb } from './helpers/fakeDb';
import { FakeICloud, HOME_PATH, PARTITION, PASS, USER } from './helpers/fakeICloud';

const TZ = 'Europe/Berlin';
const TODAY = '2026-12-09';
const NOW = Date.UTC(2026, 11, 9, 9);
const HOME = `${PARTITION}${HOME_PATH}home/`;
const WORK = `${PARTITION}${HOME_PATH}work/`;
const ALLPLAN = `${PARTITION}${HOME_PATH}allplan/`;
const cal = (url: string, name: string) => ({ url, name, components: ['VEVENT'] });
const TARGETS: WriteTargets = { allplanUrl: ALLPLAN, writable: [cal(HOME, 'Privat'), cal(WORK, 'Arbeit')] };

describe('Kalender bestimmen', () => {
  it('zugewiesener beschreibbarer Kalender, sonst „AllPlan“ (null)', () => {
    expect(resolveCalendar(HOME, TARGETS)).toBe(HOME);
    // Host-Variante (:443) und Prozent-Kodierung egal → kanonische URL
    expect(resolveCalendar(`${PARTITION}:443${HOME_PATH}home/`, TARGETS)).toBe(HOME);
    expect(resolveCalendar(undefined, TARGETS)).toBeNull();
    expect(resolveCalendar(ALLPLAN, TARGETS)).toBeNull();
    expect(resolveCalendar(`${PARTITION}${HOME_PATH}weg/`, TARGETS)).toBeNull(); // gelöscht oder nur lesend
    expect(resolveCalendar(42, TARGETS)).toBeNull();
    expect(resolveCalendar(HOME, undefined)).toBeNull();
  });

  it('Schreibrechte aus current-user-privilege-set; abonnierte Kalender nie', () => {
    const xml = (href: string, priv: string, rt = '<c:calendar/>') =>
      `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:displayname>x</d:displayname>` +
      `<d:resourcetype><d:collection/>${rt}</d:resourcetype>${priv}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    const body = '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">' +
      xml('/a/', '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>') +
      xml('/b/', '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>') +
      xml('/c/', '') +
      xml('/d/', '<d:current-user-privilege-set><d:privilege><d:all/></d:privilege></d:current-user-privilege-set>') +
      xml('/e/', '', '<c:calendar/><cs:subscribed/>') +
      '</d:multistatus>';
    const cals = calendarsFromMultistatus(parseMultistatus(body), 'https://p.icloud.com/');
    expect(cals.map(c => [c.url.slice(-3), c.writable])).toEqual([['/a/', true], ['/b/', false], ['/c/', undefined], ['/d/', true], ['/e/', false]]);
  });
});

describe('Feste Termine', () => {
  const d = (): Data => ({
    ...sampleData(),
    blocks: [],
    events: [
      { id: 'once', title: 'Zahnarzt', start: 600, end: 660, date: '2026-12-11', location: 'Praxis' },
      { id: 'late', title: 'Später', start: 600, end: 660, date: '2027-02-01' },
      // Mo + Mi, 9.12. (Mi) abgesagt, 14.12. (Mo) verschoben
      { id: 'wk', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 2], skipDates: ['2026-12-09'], overrides: { '2026-12-14': { start: 600, end: 900 } } },
      { id: 'bad\nid', title: 'X', start: 0, end: 60, date: '2026-12-10' },
      { id: 'neg', title: 'X', start: 600, end: 500, date: '2026-12-10' },
    ],
  });

  it('Vorkommen im Schreibfenster mit Ausnahmen; ungültige Termine werden ignoriert', () => {
    const occ = eventOccurrences(d(), TODAY);
    const wk = occ.filter(o => o.event.id === 'wk');
    // Fenster 2.12.–6.1.: Mo/Mi = 2.,7.,9.,14.,16.,21.,23.,28.,30.12., 4.1., 6.1. → ohne 9.12. = 10
    expect(wk.map(o => o.date)).toEqual(['2026-12-02', '2026-12-07', '2026-12-14', '2026-12-16', '2026-12-21', '2026-12-23', '2026-12-28', '2026-12-30', '2027-01-04', '2027-01-06']);
    expect(wk.find(o => o.date === '2026-12-14')).toMatchObject({ start: 600, end: 900 });
    expect(wk.find(o => o.date === '2026-12-16')).toMatchObject({ start: 540, end: 1020 });
    expect(occ.filter(o => o.event.id !== 'wk').map(o => o.event.id)).toEqual(['once']);
  });

  it('ICS mit stabiler UID je Termin und Tag, Ort und Standard-Erinnerung', async () => {
    const desired = await buildDesired(d(), TODAY, TZ, new Map(), NOW, TARGETS);
    const once = desired.find(x => x.key === eventKey('once', '2026-12-11'))!;
    expect(once.uid).toBe('allplan-ev-once-20261211');
    expect(once.calendar).toBeNull();
    expect(once.ics).toContain('UID:allplan-ev-once-20261211');
    expect(once.ics).toContain('SUMMARY:Zahnarzt');
    expect(once.ics).toContain('LOCATION:Praxis');
    expect(once.ics).toContain('X-ALLPLAN-EVENT:once');
    expect(once.ics).toContain('TRIGGER:-PT5M'); // settings.defaultAlarms
    expect(once.ics).toContain('DTSTART;TZID=Europe/Berlin:20261211T100000');
  });

  it('Zuweisung an Termin → Zielkalender; geändert → verschieben', async () => {
    const data = d();
    data.events[0].appleCalendar = HOME;
    const desired = await buildDesired(data, TODAY, TZ, new Map(), NOW, TARGETS);
    const k = eventKey('once', '2026-12-11');
    const once = desired.find(x => x.key === k)!;
    expect(once.calendar).toBe(HOME);
    const m: Mapping = { blockId: k, href: `${HOME}allplan-ev-once-20261211.ics`, etag: '"1"', hash: once.hash, extras: [], input: once.input, calendar: HOME };
    data.events[0].appleCalendar = WORK;
    const moved = await buildDesired(data, TODAY, TZ, new Map([[k, m]]), NOW, TARGETS);
    const plan = diffWrite(moved.filter(x => x.key === k), [m], data, TODAY);
    expect(plan.move).toHaveLength(1);
    expect(plan.move[0].desired.calendar).toBe(WORK);
    expect(plan.move[0].desired.ics).toContain('BEGIN:VEVENT'); // ICS für das Anlegen im neuen Kalender
    expect(plan.update).toEqual([]);
  });

  it('Rückrichtung: geändert → neuer ETag, Hash verworfen (wird überschrieben); gelöscht → Zuordnung weg, Block-Patches nie', () => {
    const data = d();
    const m1: Mapping = { blockId: eventKey('once', '2026-12-11'), href: '/c/allplan-ev-once-20261211.ics', etag: '"1"', hash: 'h', input: 'i', extras: [] };
    const m2: Mapping = { blockId: eventKey('wk', '2026-12-14'), href: '/c/allplan-ev-wk-20261214.ics', etag: '"1"', hash: 'h', input: 'i', extras: [] };
    const r = reverse(data, [m1, m2], [{ href: m1.href, status: 200, etag: '"2"' }], TZ, samePath);
    expect(r.updated).toEqual([{ ...m1, etag: '"2"', hash: '', input: null }]);
    expect(r.removed).toEqual([m2]);
    expect(r.patches.size).toBe(0);
    expect(r.deleted).toBe(0);
  });
});

describe('Blöcke: Zielkalender, Verschieben, Ausweichen', () => {
  it('Block folgt dem Kalender seines Ziels; Zuweisung entfernt → zurück nach „AllPlan“', async () => {
    const data = sampleData();
    data.goals[0].appleCalendar = HOME;
    let [b1] = await buildDesired(data, TODAY, TZ, new Map(), NOW, TARGETS);
    expect(b1).toMatchObject({ key: 'b1', calendar: HOME, uid: 'allplan-b1' });
    const m: Mapping = { blockId: 'b1', href: `${HOME}allplan-b1.ics`, etag: '"1"', hash: b1.hash, input: b1.input, extras: [], calendar: HOME };
    // unverändert → nichts
    [b1] = await buildDesired(data, TODAY, TZ, new Map([['b1', m]]), NOW, TARGETS);
    const same = diffWrite([b1], [m], data, TODAY);
    expect([same.create, same.update, same.move, same.remove]).toEqual([[], [], [], []]);
    // Zuweisung entfernt
    delete data.goals[0].appleCalendar;
    const mx = { ...m, extras: ['X-FOO:1'] };
    [b1] = await buildDesired(data, TODAY, TZ, new Map([['b1', mx]]), NOW, TARGETS);
    expect(b1.calendar).toBeNull();
    expect(b1.ics).toContain('X-FOO:1'); // fremde Zeilen ziehen mit um
    expect(diffWrite([b1], [mx], data, TODAY).move).toHaveLength(1);
  });

  it('Kalender nicht mehr beschreibbar oder gelöscht → „AllPlan“', async () => {
    const data = sampleData();
    data.goals[0].appleCalendar = HOME;
    const [b1] = await buildDesired(data, TODAY, TZ, new Map(), NOW, { allplanUrl: ALLPLAN, writable: [cal(WORK, 'Arbeit')] });
    expect(b1.calendar).toBeNull();
  });

  it('nie fremde Objekte löschen oder ändern: Zuordnungen ohne AllPlan-Dateinamen werden nur vergessen', async () => {
    const data = sampleData();
    const desired = await buildDesired(data, TODAY, TZ, new Map(), NOW, TARGETS);
    const foreign: Mapping = { blockId: 'b1', href: `${HOME}F00D-1234.ics`, etag: '"1"', hash: 'x', extras: [], calendar: HOME };
    const gone: Mapping = { blockId: 'weg', href: `${HOME}geburtstag.ics`, etag: '"1"', hash: 'x', extras: [], calendar: HOME };
    const own: Mapping = { blockId: 'weg2', href: `${HOME}allplan-weg2.ics`, etag: '"1"', hash: 'x', extras: [], calendar: HOME };
    const plan = diffWrite(desired, [foreign, gone, own], data, TODAY);
    expect(plan.forget.map(m => m.blockId).sort()).toEqual(['b1', 'weg']);
    expect(plan.remove.map(m => m.href)).toEqual([own.href]);
    expect(plan.update).toEqual([]);
    expect(plan.move).toEqual([]);
    expect(plan.create.map(d => d.key).sort()).toEqual(['b1', 'b2']);
    expect(plan.create.find(d => d.key === 'b1')!.ics).toContain('BEGIN:VEVENT');
  });

  it('AllPlan-Dateinamen erkennen', () => {
    expect(isAllPlanHref(`${HOME}allplan-b1.ics`)).toBe(true);
    expect(isAllPlanHref('/x/allplan-ev-abc-20261211.ics')).toBe(true);
    expect(isAllPlanHref('/x/allplan%2Db1.ics')).toBe(true);
    expect(isAllPlanHref('/x/F00D.ics')).toBe(false);
    expect(isAllPlanHref('/allplan-x/F00D.ics')).toBe(false);
    expect(isAllPlanHref('/x/allplan-b1.ics/')).toBe(false);
    expect(isAllPlanHref('/x/allplan-%2Fevil.ics')).toBe(false);
  });

  it('Lesen: Termine mit AllPlan-UID ergeben keine fremden Termine', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:allplan-b1', 'DTSTART:20261210T100000Z', 'DTEND:20261210T110000Z', 'SUMMARY:Sport', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const ev = evaluateResource(ics, TZ, '2026-12-02', '2027-04-08');
    expect(ev.occ).toEqual([]);
    expect(ev.uid).toBe('allplan-b1');
    expect(evaluateResource(ics.replace('allplan-b1', 'fremd'), TZ, '2026-12-02', '2027-04-08').occ).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------- gegen nachgebautes iCloud

function setup() {
  const db = createDb();
  const icloud = new FakeICloud();
  const deps: SyncDeps = { db, http: icloud.http, tz: TZ, appleId: USER, applePassword: PASS, now: NOW };
  const sync = () => runAppleSync(deps);
  const doc = async () => (await loadDoc(db)) as { version: number; data: Data };
  const write = async (mut: (d: Data) => void) => {
    const cur = await doc();
    mut(cur.data);
    const r = await saveDoc(db, cur.version, cur.data);
    if (!r.ok) throw new Error('Konflikt');
  };
  const objs = (path: string) => [...icloud.calendars.get(path)!.objects.keys()].sort();
  const allplan = () => icloud.findCalendar('AllPlan')!;
  return { db, icloud, sync, doc, write, objs, allplan };
}

const FOREIGN = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:geburtstag', 'SUMMARY:Geburtstag Oma',
  'DTSTART;TZID=Europe/Berlin:20261210T180000', 'DTEND;TZID=Europe/Berlin:20261210T190000', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

describe('Apple-Kalender je Ziel/Aufgabe/Termin (gegen nachgebautes iCloud)', () => {
  it('Zuweisung, Kalenderliste mit Farben, kein Doppel beim Lesen, Verschieben, fremde Termine unberührt', async () => {
    const { sync, db, icloud, doc, write, objs, allplan } = setup();
    icloud.calendars.set(`${HOME_PATH}shared/`, { name: 'Geteilt', color: '#00FF00', comps: ['VEVENT'], ctag: 1, objects: new Map(), readOnly: true });
    icloud.setObject(`${HOME_PATH}home/`, 'geburtstag.ics', FOREIGN);
    const foreignBefore = icloud.calendars.get(`${HOME_PATH}home/`)!.objects.get('geburtstag.ics')!;
    const data = sampleData();
    data.goals[0].appleCalendar = HOME;
    await saveDoc(db, 0, data);

    const s1 = await sync();
    expect(s1.ok, s1.error).toBe(true);
    expect(s1.created).toBe(2);
    expect(objs(`${HOME_PATH}home/`)).toEqual(['allplan-b1.ics', 'geburtstag.ics']);
    expect(objs(allplan()[0])).toEqual(['allplan-b2.ics']);
    // Kalenderliste: „AllPlan“ zuerst, nur beschreibbare, nur Hex-Farben (ohne Alpha)
    const cals = (await doc()).data.appleCalendars!;
    expect(cals[0]).toMatchObject({ name: 'AllPlan', allplan: true });
    expect(cals.slice(1)).toEqual([
      { id: HOME, name: 'Privat', color: '#1BADF8' },
      { id: WORK, name: 'Arbeit', color: '#FF2968' },
    ]);

    // „Privat“ wird gelesen → nur der fremde Termin, nicht der eigene Block
    await kvSet(db, K.read, [HOME]);
    const s2 = await sync();
    expect(s2.ok, s2.error).toBe(true);
    const ext = (await doc()).data.external!;
    expect(ext.map(e => e.uid)).toEqual(['geburtstag']);

    // Zuweisung ändern → im alten Kalender gelöscht, im neuen angelegt
    await write(d => { d.goals[0].appleCalendar = WORK; });
    const s3 = await sync();
    expect(s3).toMatchObject({ ok: true, moved: 1, created: 0, deleted: 0 });
    expect(objs(`${HOME_PATH}home/`)).toEqual(['geburtstag.ics']);
    expect(objs(`${HOME_PATH}work/`)).toEqual(['allplan-b1.ics']);
    expect((await db.prepare("SELECT calendar FROM apple_blocks WHERE block_id = 'b1'").first<{ calendar: string }>())!.calendar).toBe(WORK);

    // Nur lesend geteilter Kalender → „AllPlan“
    await write(d => { d.goals[0].appleCalendar = `${PARTITION}${HOME_PATH}shared/`; });
    const s4 = await sync();
    expect(s4).toMatchObject({ ok: true, moved: 1 });
    expect(objs(allplan()[0])).toEqual(['allplan-b1.ics', 'allplan-b2.ics']);
    expect(icloud.log.filter(r => r.url.includes('/shared/') && r.method !== 'REPORT' && r.method !== 'PROPFIND')).toEqual([]);

    // Block in Apple (im Nutzerkalender) verschieben → Rückrichtung wie im Kalender „AllPlan“
    await write(d => { d.goals[0].appleCalendar = HOME; });
    await sync();
    const homeCal = icloud.calendars.get(`${HOME_PATH}home/`)!;
    const moved = homeCal.objects.get('allplan-b1.ics')!.data
      .replace('DTSTART;TZID=Europe/Berlin:20261210T180000', 'DTSTART;TZID=Europe/Berlin:20261212T070000')
      .replace('DTEND;TZID=Europe/Berlin:20261210T190000', 'DTEND;TZID=Europe/Berlin:20261212T080000');
    icloud.setObject(`${HOME_PATH}home/`, 'allplan-b1.ics', moved);
    const s5 = await sync();
    expect(s5.movedFromApple).toBe(1);
    expect((await doc()).data.blocks.find(b => b.id === 'b1')).toMatchObject({ date: '2026-12-12', start: 420, locked: true });

    // Block entfernt → nur das eigene Objekt wird gelöscht
    await write(d => { d.blocks = d.blocks.filter(b => b.id !== 'b1'); });
    const s6 = await sync();
    expect(s6.deleted).toBe(1);
    expect(objs(`${HOME_PATH}home/`)).toEqual(['geburtstag.ics']);
    // Der fremde Termin wurde nie verändert oder gelöscht
    expect(homeCal.objects.get('geburtstag.ics')).toEqual(foreignBefore);
    expect(icloud.log.filter(r => (r.method === 'PUT' || r.method === 'DELETE') && r.url.includes('geburtstag'))).toEqual([]);
  });

  it('403 beim Schreiben → Ausweichen auf „AllPlan“ im selben Lauf, Meldung, Kalender nicht mehr in der Liste', async () => {
    const { sync, db, icloud, doc, objs, allplan } = setup();
    icloud.calendars.get(`${HOME_PATH}home/`)!.forbid = true;
    const data = sampleData();
    data.goals[0].appleCalendar = HOME;
    await saveDoc(db, 0, data);
    const s = await sync();
    expect(s.ok, s.error).toBe(true);
    expect(s.created).toBe(2);
    expect(s.warnings.join(' ')).toContain('„Privat“ ist nicht beschreibbar (403)');
    expect(objs(allplan()[0])).toEqual(['allplan-b1.ics', 'allplan-b2.ics']);
    expect(Object.keys((await kvGet<Record<string, number>>(db, K.denied))!)).toEqual([HOME]);
    // Nächster Lauf: kein erneuter Versuch, „Privat“ nicht mehr zuweisbar
    icloud.log = [];
    const s2 = await sync();
    expect(s2.warnings).toEqual([]);
    expect(icloud.count('PUT')).toBe(0);
    expect((await doc()).data.appleCalendars!.map(c => c.name)).toEqual(['AllPlan', 'Arbeit']);
  });

  it('feste Termine: anlegen, ändern, Ausnahme, Zuweisung, Apple-Änderung wird überschrieben, löschen', async () => {
    const { sync, db, icloud, write, objs, allplan } = setup();
    const data = sampleData();
    data.blocks = [];
    data.events = [
      { id: 'zahn', title: 'Zahnarzt', start: 600, end: 660, date: '2026-12-11', appleCalendar: HOME },
      { id: 'kurs', title: 'Kurs', start: 1080, end: 1140, weekdays: [3] }, // donnerstags: 3.,10.,17.,24.,31.12.
    ];
    await saveDoc(db, 0, data);
    const s1 = await sync();
    expect(s1.ok, s1.error).toBe(true);
    expect(s1.created).toBe(6);
    expect(objs(`${HOME_PATH}home/`)).toEqual(['allplan-ev-zahn-20261211.ics']);
    expect(objs(allplan()[0])).toEqual(['20261203', '20261210', '20261217', '20261224', '20261231'].map(d => `allplan-ev-kurs-${d}.ics`));

    // Unverändert → nichts
    icloud.log = [];
    expect((await sync())).toMatchObject({ created: 0, updated: 0, deleted: 0 });
    expect(icloud.count('PUT')).toBe(0);

    // Ein Vorkommen absagen, eines verschieben, Titel ändern
    await write(d => {
      const k = d.events.find(e => e.id === 'kurs')!;
      k.skipDates = ['2026-12-17'];
      k.overrides = { '2026-12-24': { start: 600, end: 660 } };
    });
    const s2 = await sync();
    expect(s2).toMatchObject({ deleted: 1, updated: 1 });
    expect(objs(allplan()[0])).not.toContain('allplan-ev-kurs-20261217.ics');
    expect(allplan()[1].objects.get('allplan-ev-kurs-20261224.ics')!.data).toContain('DTSTART;TZID=Europe/Berlin:20261224T100000');

    // Änderung in Apple wird beim nächsten Abgleich mit der AllPlan-Fassung überschrieben (nur AllPlan → Apple)
    const path = `${HOME_PATH}home/`;
    const o = icloud.calendars.get(path)!.objects.get('allplan-ev-zahn-20261211.ics')!;
    icloud.setObject(path, 'allplan-ev-zahn-20261211.ics', o.data.replace('T100000', 'T150000').replace('T110000', 'T160000'));
    const s3 = await sync();
    expect(s3).toMatchObject({ ok: true, updated: 1, movedFromApple: 0 });
    expect(icloud.calendars.get(path)!.objects.get('allplan-ev-zahn-20261211.ics')!.data).toContain('DTSTART;TZID=Europe/Berlin:20261211T100000');

    // Zuweisung an die Serie → alle Vorkommen ziehen um
    await write(d => { d.events.find(e => e.id === 'kurs')!.appleCalendar = WORK; });
    const s4 = await sync();
    expect(s4.moved).toBe(4);
    expect(objs(`${HOME_PATH}work/`)).toHaveLength(4);
    expect(objs(allplan()[0])).toEqual([]);

    // Termin gelöscht → Vorkommen in Apple weg
    await write(d => { d.events = d.events.filter(e => e.id !== 'zahn'); });
    expect((await sync()).deleted).toBe(1);
    expect(objs(path)).toEqual([]);
  });

  it('Kalender in Apple gelöscht → Einträge landen wieder in „AllPlan“, kein Fehler', async () => {
    const { sync, db, icloud, objs, allplan } = setup();
    const data = sampleData();
    data.goals[0].appleCalendar = WORK;
    await saveDoc(db, 0, data);
    await sync();
    expect(objs(`${HOME_PATH}work/`)).toEqual(['allplan-b1.ics']);
    icloud.calendars.delete(`${HOME_PATH}work/`);
    const s = await sync();
    expect(s.ok, s.error).toBe(true);
    expect(s.created).toBe(1);
    expect(objs(allplan()[0])).toEqual(['allplan-b1.ics', 'allplan-b2.ics']);
  });

  it('bestehende Zuordnungen (vor Migration 0004) gelten als „AllPlan“ und bleiben unverändert', async () => {
    const { sync, db, icloud } = setup();
    await saveDoc(db, 0, sampleData());
    await sync();
    db.raw.prepare('UPDATE apple_blocks SET calendar = NULL').run();
    icloud.log = [];
    const s = await sync();
    expect(s).toMatchObject({ ok: true, created: 0, updated: 0, deleted: 0, moved: 0 });
    expect(icloud.count('PUT') + icloud.count('DELETE')).toBe(0);
  });
});

describe('Mehrtägige feste Termine (endDate)', () => {
  const ev = (p: Record<string, unknown>) => ({ id: 'trip', title: 'Reise', start: 840, end: 600, date: '2026-12-14', endDate: '2026-12-15', ...p });
  const data = (...events: Array<Record<string, unknown>>): Data => ({ ...sampleData(), blocks: [], events: events as Data['events'] });

  it('ein Kalenderobjekt mit DTSTART am Beginn- und DTEND am Endtag', async () => {
    const occ = eventOccurrences(data(ev({})), TODAY);
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ date: '2026-12-14', start: 840, end: 600, endDate: '2026-12-15' });
    const desired = await buildDesired(data(ev({})), TODAY, TZ, new Map(), NOW, TARGETS);
    const x = desired.find(d => d.key === eventKey('trip', '2026-12-14'))!;
    expect(x.uid).toBe('allplan-ev-trip-20261214');
    expect(x.ics).toContain('DTSTART;TZID=Europe/Berlin:20261214T140000');
    expect(x.ics).toContain('DTEND;TZID=Europe/Berlin:20261215T100000');
  });

  it('Termin, der vor dem Fenster beginnt und hineinreicht, wird geschrieben', () => {
    const occ = eventOccurrences(data(ev({ date: '2026-11-20', endDate: '2026-12-05' })), TODAY);
    expect(occ.map(o => o.date)).toEqual(['2026-11-20']);
    expect(eventOccurrences(data(ev({ date: '2026-11-20', endDate: '2026-12-01' })), TODAY)).toEqual([]);
  });

  it('eintägig (endDate fehlt, gleich oder früher) wie bisher; ungültige werden ignoriert', () => {
    // endDate ≤ date: eintägig, dann muss end > start sein
    expect(eventOccurrences(data(ev({ endDate: '2026-12-14' })), TODAY)).toEqual([]);
    expect(eventOccurrences(data(ev({ endDate: '2026-12-13', end: 900 })), TODAY)[0]).not.toHaveProperty('endDate');
    expect(eventOccurrences(data(ev({ endDate: '2026-12-15x' })), TODAY)).toEqual([]);
    expect(eventOccurrences(data(ev({ endDate: '2028-12-15' })), TODAY)).toEqual([]); // länger als ein Jahr
    expect(eventOccurrences(data(ev({ start: 1440 })), TODAY)).toEqual([]);
  });

  it('Fingerabdruck eintägiger Termine bleibt unverändert (kein Neuschreiben nach dem Update)', async () => {
    const one = { id: 'o', title: 'Arzt', start: 600, end: 660, date: '2026-12-11' };
    const a = await buildDesired(data(one), TODAY, TZ, new Map(), NOW, TARGETS);
    const b = await buildDesired(data({ ...one, endDate: '2026-12-11' }), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(b[0].input).toBe(a[0].input);
    const c = await buildDesired(data({ ...one, endDate: '2026-12-12' }), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(c[0].input).not.toBe(a[0].input);
  });
});

describe('Ganztägige feste Termine (allDay)', () => {
  const data = (...events: Array<Record<string, unknown>>): Data => ({ ...sampleData(), blocks: [], events: events as Data['events'] });
  const ad = (p: Record<string, unknown> = {}) => ({ id: 'fei', title: 'Feiertag', allDay: true, start: 0, end: 1440, date: '2026-12-11', ...p });

  it('VALUE=DATE mit exklusivem Ende, „frei“ (TRANSP), ohne Standard-Erinnerung', async () => {
    const [one] = await buildDesired(data(ad()), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(one.key).toBe(eventKey('fei', '2026-12-11'));
    expect(one.ics).toContain('DTSTART;VALUE=DATE:20261211');
    expect(one.ics).toContain('DTEND;VALUE=DATE:20261212');
    expect(one.ics).toContain('TRANSP:TRANSPARENT');
    expect(one.ics).not.toContain('TZID=Europe/Berlin:2026');
    expect(one.ics).not.toContain('VALARM'); // settings.defaultAlarms gilt nicht für Ganztägiges
    // eigene Erinnerung bleibt (Minuten vor 0:00)
    const [own] = await buildDesired(data(ad({ alarms: [720] })), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(own.ics).toContain('TRIGGER:-PT720M');
  });

  it('mehrtägig: DTEND = Tag nach dem letzten Tag; wöchentlich: je Vorkommen ein ganzer Tag', async () => {
    const [m] = await buildDesired(data(ad({ endDate: '2026-12-13' })), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(m.ics).toContain('DTSTART;VALUE=DATE:20261211');
    expect(m.ics).toContain('DTEND;VALUE=DATE:20261214');
    const occ = eventOccurrences(data({ id: 'w', title: 'Homeoffice', allDay: true, start: 0, end: 1440, weekdays: [4], overrides: { '2026-12-11': { start: 600, end: 660 } } }), TODAY);
    expect(occ.length).toBeGreaterThan(3);
    expect(occ.every(o => o.allDay && o.start === 0 && o.end === 1440)).toBe(true); // Uhrzeit-Ausnahmen zählen nicht
  });

  it('Rückleseprüfung: geschriebenes Objekt wird als ganztägig (1 bzw. 3 Tage) gelesen', async () => {
    const [m] = await buildDesired(data(ad({ endDate: '2026-12-13' })), TODAY, TZ, new Map(), NOW, TARGETS);
    const ev = evaluateResource(m.ics.replace('UID:allplan-ev-fei-20261211', 'UID:kopie'), TZ, '2026-12-02', '2027-04-08');
    expect(ev.occ.map(o => [o.date, o.allDay, o.start, o.end])).toEqual([
      ['2026-12-11', true, 0, 1440], ['2026-12-12', true, 0, 1440], ['2026-12-13', true, 0, 1440],
    ]);
  });

  it('Fingerabdrücke bestehender (nicht ganztägiger) Termine bleiben gleich', async () => {
    const one = { id: 'o', title: 'Arzt', start: 600, end: 660, date: '2026-12-11' };
    const a = await buildDesired(data(one), TODAY, TZ, new Map(), NOW, TARGETS);
    const b = await buildDesired(data({ ...one, allDay: false }), TODAY, TZ, new Map(), NOW, TARGETS);
    expect(b[0].input).toBe(a[0].input);
    expect(b[0].hash).toBe(a[0].hash);
    // allDay an einem Zeitfenster zählt nicht
    expect(eventOccurrences(data({ ...one, kind: 'window', allDay: true, placeId: 'x' }), TODAY)).toEqual([]);
  });

  it('gegen nachgebautes iCloud: in Apple verschoben/verlängert → Tage in AllPlan übernommen, keine Doppel', async () => {
    const { sync, db, icloud, objs, allplan, doc } = setup();
    await saveDoc(db, 0, data(ad()));
    expect((await sync()).ok).toBe(true);
    const [path, c] = allplan();
    expect(objs(path)).toEqual(['allplan-ev-fei-20261211.ics']);
    const o = c.objects.get('allplan-ev-fei-20261211.ics')!;
    // In Apple um zwei Tage verschoben und auf 2 Tage verlängert
    icloud.setObject(path, 'allplan-ev-fei-20261211.ics', o.data.replace('VALUE=DATE:20261211', 'VALUE=DATE:20261213').replace('VALUE=DATE:20261212', 'VALUE=DATE:20261215'));
    const s = await sync();
    expect(s.ok, s.error).toBe(true);
    expect(s.movedFromApple).toBe(1);
    const ev = (await doc()).data.events.find(e => e.id === 'fei')!;
    expect([ev.date, ev.endDate]).toEqual(['2026-12-13', '2026-12-14']);
    // altes Objekt weg, neues am neuen Beginntag
    expect(objs(path)).toEqual(['allplan-ev-fei-20261213.ics']);
    expect(c.objects.get('allplan-ev-fei-20261213.ics')!.data).toContain('DTEND;VALUE=DATE:20261215');
    // nur verlängert (gleicher Beginntag) → gleicher Schlüssel, endDate übernommen
    const o2 = c.objects.get('allplan-ev-fei-20261213.ics')!;
    icloud.setObject(path, 'allplan-ev-fei-20261213.ics', o2.data.replace('VALUE=DATE:20261215', 'VALUE=DATE:20261214'));
    expect((await sync()).movedFromApple).toBe(1);
    const ev2 = (await doc()).data.events.find(e => e.id === 'fei')!;
    expect([ev2.date, ev2.endDate]).toEqual(['2026-12-13', undefined]);
    // in Apple zu einem Termin mit Uhrzeit gemacht → AllPlan-Fassung wird wiederhergestellt
    const o3 = c.objects.get('allplan-ev-fei-20261213.ics')!;
    icloud.setObject(path, 'allplan-ev-fei-20261213.ics', o3.data.replace('DTSTART;VALUE=DATE:20261213', 'DTSTART;TZID=Europe/Berlin:20261213T100000').replace('DTEND;VALUE=DATE:20261214', 'DTEND;TZID=Europe/Berlin:20261213T110000'));
    const s3 = await sync();
    expect(s3).toMatchObject({ ok: true, movedFromApple: 0, updated: 1 });
    expect(c.objects.get('allplan-ev-fei-20261213.ics')!.data).toContain('DTSTART;VALUE=DATE:20261213');
  });
});
