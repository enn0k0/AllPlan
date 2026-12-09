import { describe, expect, it } from 'vitest';
import { K, runAppleSync, SyncDeps } from '../src/apple/sync';
import { kvGet, kvSet } from '../src/db';
import { loadDoc, saveDoc } from '../src/doc';
import type { Block, Data } from '../src/types';
import { createDb } from './helpers/fakeDb';
import { FakeICloud, HOME_PATH, PARTITION, PASS, USER } from './helpers/fakeICloud';
import { sampleData } from './helpers/data';

const NOW = Date.UTC(2026, 11, 9, 9); // Mi 9.12.2026, 10:00 in Berlin

function setup(budget?: number) {
  const db = createDb();
  const icloud = new FakeICloud();
  const deps: SyncDeps = { db, http: icloud.http, tz: 'Europe/Berlin', appleId: USER, applePassword: PASS, now: NOW, budget };
  const sync = (extra: Partial<SyncDeps> = {}) => runAppleSync({ ...deps, ...extra });
  const doc = async () => (await loadDoc(db)) as { version: number; data: Data };
  const write = async (mut: (d: Data) => void) => {
    const cur = await doc();
    mut(cur.data);
    const r = await saveDoc(db, cur.version, cur.data);
    if (!r.ok) throw new Error('Konflikt');
  };
  const allplan = () => icloud.findCalendar('AllPlan')!;
  return { db, icloud, sync, doc, write, allplan };
}

const VEV = (uid: string, lines: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

describe('Apple-Abgleich (gegen nachgebautes iCloud)', () => {
  it('ohne Datendokument: Kalender werden entdeckt, AllPlan angelegt, sonst nichts', async () => {
    const { sync, icloud, db } = setup();
    const s = await sync();
    expect(s.ok).toBe(true);
    expect(s.skipped).toBe(true);
    expect(s.message).toContain('Datendokument');
    expect(icloud.findCalendar('AllPlan')).toBeDefined();
    expect(await kvGet(db, K.home)).toBe(`${PARTITION}${HOME_PATH}`);
    // Weiterleitung von caldav.icloud.com auf die Partition – Authorization blieb erhalten (sonst 401)
    expect(icloud.log.some(r => r.url.startsWith('https://caldav.icloud.com/123456789/principal/'))).toBe(true);
  });

  it('vollständiger Ablauf: schreiben, lesen, unverändert, ändern, löschen, Rückrichtung', async () => {
    const { sync, icloud, db, doc, write, allplan } = setup();
    await saveDoc(db, 0, sampleData());

    // Termine im Kalender „Privat“
    icloud.setObject(`${HOME_PATH}home/`, 'zahnarzt.ics', VEV('zahn', [
      'SUMMARY:Zahnarzt', 'DTSTART;TZID=Europe/Berlin:20261211T080000', 'DTEND;TZID=Europe/Berlin:20261211T090000',
      'LOCATION:Praxis', 'BEGIN:VALARM', 'TRIGGER:-PT1H', 'ACTION:DISPLAY', 'END:VALARM',
    ]));
    icloud.setObject(`${HOME_PATH}home/`, 'alt.ics', VEV('alt', ['SUMMARY:Alt', 'DTSTART:20250101T080000Z', 'DTEND:20250101T090000Z']));
    await sync(); // erster Lauf: Kalenderliste bekannt
    await kvSet(db, K.read, [`${PARTITION}${HOME_PATH}home/`]);

    icloud.log = [];
    const s1 = await sync();
    expect(s1).toMatchObject({ ok: true, created: 0, calendarsRead: 1, externalEvents: 1, externalChanged: true });
    let d = await doc();
    expect(d.data.external).toEqual([expect.objectContaining({
      uid: 'zahn', title: 'Zahnarzt', calendar: 'Privat', date: '2026-12-11', start: 480, end: 540, allDay: false, location: 'Praxis', alarms: [60], color: '#1BADF8',
    })]);
    const [, cal] = allplan();
    expect(cal.objects.size).toBe(2);
    const b1 = cal.objects.get('allplan-b1.ics')!;
    expect(b1.data).toContain('SUMMARY:Sport\\, Laufen\\; draußen');
    expect(b1.data).toContain('LOCATION:Stadtpark');

    // Zweiter Lauf ohne Änderungen: keine PUTs, kein neuer Versionsstand. „AllPlan“ und „Privat“ haben denselben
    // ctag wie zuvor (s1 hat nichts geschrieben) → gar kein REPORT, nur die Kalenderliste.
    const v = d.version;
    icloud.log = [];
    const s2 = await sync();
    expect(s2).toMatchObject({ ok: true, created: 0, updated: 0, deleted: 0, externalChanged: false, parsed: 0 });
    expect(icloud.count('PUT')).toBe(0);
    expect(icloud.count('REPORT')).toBe(0);
    expect(icloud.log.map(r => r.method)).toEqual(['PROPFIND']);
    expect((await doc()).version).toBe(v);

    // Client ändert einen Block → PUT mit If-Match
    await write(x => { x.blocks[0].start = 17 * 60; x.blocks[0].end = 18 * 60; });
    icloud.log = [];
    const s3 = await sync();
    expect(s3.updated).toBe(1);
    const put = icloud.log.find(r => r.method === 'PUT')!;
    expect(put.headers['If-Match']).toBe(b1.etag);
    expect(cal.objects.get('allplan-b1.ics')!.data).toContain('DTSTART;TZID=Europe/Berlin:20261210T170000');

    // Client entfernt einen Block → DELETE
    await write(x => { x.blocks = x.blocks.filter(b => b.id !== 'b2'); });
    const s4 = await sync();
    expect(s4.deleted).toBe(1);
    expect(cal.objects.has('allplan-b2.ics')).toBe(false);

    // Nutzer verschiebt in Apple Kalender und ergänzt Ort, Notiz, Erinnerung und eine fremde Eigenschaft
    const old = cal.objects.get('allplan-b1.ics')!.data;
    const edited = old
      .replace('DTSTART;TZID=Europe/Berlin:20261210T170000', 'DTSTART;TZID=Europe/Berlin:20261212T073000')
      .replace('DTEND;TZID=Europe/Berlin:20261210T180000', 'DTEND;TZID=Europe/Berlin:20261212T083000')
      .replace('LOCATION:Stadtpark', 'LOCATION:Schwimmbad\r\nDESCRIPTION:Badekappe\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC')
      .replace('TRIGGER:-PT10M', 'TRIGGER:-PT30M');
    icloud.setObject(allplan()[0], 'allplan-b1.ics', edited);
    const etagAfterEdit = cal.objects.get('allplan-b1.ics')!.etag;
    const vBefore = (await doc()).version;
    icloud.log = [];
    const s5 = await sync();
    expect(s5).toMatchObject({ ok: true, movedFromApple: 1, extrasFromApple: 1, updated: 0 });
    expect(icloud.count('PUT')).toBe(0); // nichts überschrieben
    expect(cal.objects.get('allplan-b1.ics')!.etag).toBe(etagAfterEdit);
    d = await doc();
    expect(d.version).toBe(vBefore + 1);
    const blk = d.data.blocks.find(b => b.id === 'b1') as Block;
    expect(blk).toMatchObject({ date: '2026-12-12', start: 450, end: 510, weekStart: '2026-12-07', locked: true, location: 'Schwimmbad', notes: 'Badekappe', alarms: [30] });

    // Danach ändert der Client den Block erneut → PUT behält fremde Eigenschaft und die übernommenen Felder
    await write(x => { const b = x.blocks.find(y => y.id === 'b1')!; b.start = 8 * 60; b.end = 9 * 60; });
    const s6 = await sync();
    expect(s6.updated).toBe(1);
    const now = cal.objects.get('allplan-b1.ics')!.data;
    expect(now).toContain('X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC');
    expect(now).toContain('LOCATION:Schwimmbad');
    expect(now).toContain('DESCRIPTION:Badekappe');
    expect(now).toContain('TRIGGER:-PT30M');
    expect(now).toContain('DTSTART;TZID=Europe/Berlin:20261212T080000');

    // Nutzer löscht in Apple Kalender → Block übersprungen, kein erneutes Anlegen
    icloud.deleteObject(allplan()[0], 'allplan-b1.ics');
    const s7 = await sync();
    expect(s7).toMatchObject({ deletedInApple: 1, created: 0 });
    expect((await doc()).data.blocks.find(b => b.id === 'b1')!.status).toBe('skipped');
    expect(cal.objects.has('allplan-b1.ics')).toBe(false);

    // Termin in „Privat“ gelöscht → external leer, Version steigt
    icloud.deleteObject(`${HOME_PATH}home/`, 'zahnarzt.ics');
    const s8 = await sync();
    expect(s8.externalChanged).toBe(true);
    expect((await doc()).data.external).toEqual([]);
  });

  it('401 von iCloud: Fehler im Status, kein Absturz', async () => {
    const { sync, db } = setup();
    const s = await sync({ applePassword: 'falsch' });
    expect(s.ok).toBe(false);
    expect(s.error).toContain('401');
    const st = await kvGet<{ lastError: string }>(db, K.status);
    expect(st!.lastError).toContain('401');
    // Sperre wieder freigegeben
    expect(await kvGet(db, K.lock)).toBeUndefined();
  });

  it('fehlende Zugangsdaten → Fehlermeldung', async () => {
    const { sync } = setup();
    const s = await sync({ appleId: undefined });
    expect(s.ok).toBe(false);
    expect(s.error).toContain('APPLE_ID');
  });

  it('Anfragekontingent: Rest folgt im nächsten Lauf', async () => {
    const { sync, db, allplan } = setup(8);
    const d = sampleData();
    for (let i = 0; i < 10; i++) {
      d.blocks.push({ id: `x${i}`, weekStart: '2026-12-07', date: '2026-12-15', start: 600 + i, end: 660 + i, source: { type: 'goal', id: 'g1' }, status: 'planned' });
    }
    await saveDoc(db, 0, d);
    const s1 = await sync();
    expect(s1.ok).toBe(true);
    expect(s1.pending).toBeGreaterThan(0);
    expect(s1.warnings.join(' ')).toContain('kontingent');
    let total = s1.created;
    for (let i = 0; i < 5 && total < 12; i++) total += (await sync()).created;
    expect(total).toBe(12);
    expect(allplan()[1].objects.size).toBe(12);
  });

  it('gleichzeitiger Lauf wird übersprungen', async () => {
    const { sync, db } = setup();
    await kvSet(db, K.lock, NOW - 1000);
    expect(await sync()).toMatchObject({ ok: true, skipped: true, message: 'Ein Abgleich läuft bereits.' });
    await kvSet(db, K.lock, NOW - 10 * 60_000); // alte Sperre verfällt
    expect((await sync()).message).not.toBe('Ein Abgleich läuft bereits.');
  });

  it('Workers-Laufzeit kennt MKCALENDAR nicht → Kalender „AllPlan“ per erweitertem MKCOL', async () => {
    const { sync, icloud, db } = setup();
    icloud.mkcalendarUnsupported = true;
    await saveDoc(db, 0, sampleData());
    const s = await sync();
    expect(s.ok, s.error).toBe(true);
    expect(s.created).toBe(2);
    expect(icloud.count('MKCOL')).toBe(1);
    expect(icloud.findCalendar('AllPlan')![1].objects.size).toBe(2);
  });

  it('kann der Server keinen Kalender anlegen: verständliche Meldung, Kalender selbst anlegen', async () => {
    const { sync, icloud } = setup();
    icloud.mkcalendarUnsupported = true;
    icloud.mkcolStatus = 403;
    const s = await sync();
    expect(s.ok).toBe(false);
    expect(s.error).toContain('„AllPlan“ anlegen');
    // Danach legt der Nutzer ihn selbst an → wird gefunden
    icloud.calendars.set(`${HOME_PATH}selbst/`, { name: 'AllPlan', comps: ['VEVENT'], ctag: 1, objects: new Map() });
    expect((await sync()).ok).toBe(true);
  });

  it('vorhandener Kalender „AllPlan“ wird wiederverwendet; verschwundenes home-set wird neu entdeckt', async () => {
    const { sync, icloud, db } = setup();
    icloud.calendars.set(`${HOME_PATH}vorhanden/`, { name: 'AllPlan', comps: ['VEVENT'], ctag: 1, objects: new Map() });
    await kvSet(db, K.home, `${PARTITION}/alt/calendars/`);
    const s = await sync();
    expect(s.ok).toBe(true);
    expect(icloud.count('MKCALENDAR')).toBe(0);
    expect(await kvGet(db, K.allplan)).toBe(`${PARTITION}${HOME_PATH}vorhanden/`);
  });
});
