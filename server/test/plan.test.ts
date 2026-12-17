import { describe, expect, it } from 'vitest';
import { applyPatches, blocksToWrite, buildDesired, diffWrite, Mapping, reverse } from '../src/apple/plan';
import { blockToIcs } from '../src/ics/generate';
import { samePath } from '../src/caldav/client';
import type { Block, Data } from '../src/types';
import { sampleData } from './helpers/data';

const TZ = 'Europe/Berlin';
const TODAY = '2026-12-09';

const blk = (id: string, date: string, start: number, end: number, status: Block['status'] = 'planned'): Block => ({
  id, weekStart: '2026-12-07', date, start, end, source: { type: 'goal', id: 'g1' }, status,
});

function dataWith(blocks: Block[]): Data {
  return { ...sampleData(), blocks };
}

const mapping = (blockId: string, hash = 'h', etag = '"1"'): Mapping => ({ blockId, href: `/cal/allplan-${blockId}.ics`, etag, hash, extras: [] });

describe('Auswahl der zu schreibenden Blöcke', () => {
  it('nur planned/done im Fenster heute −7 bis +28', () => {
    const d = dataWith([
      blk('a', '2026-12-02', 600, 660), // genau −7
      blk('b', '2026-12-01', 600, 660), // davor
      blk('c', '2027-01-06', 600, 660), // genau +28
      blk('d', '2027-01-07', 600, 660), // danach
      blk('e', '2026-12-10', 600, 660, 'skipped'),
      blk('f', '2026-12-10', 600, 660, 'missed'),
      blk('g', '2026-12-10', 600, 660, 'done'),
    ]);
    expect(blocksToWrite(d, TODAY).map(b => b.id)).toEqual(['a', 'c', 'g']);
  });
});

describe('Diff fürs Schreiben', () => {
  it('erkennt neu, geändert, unverändert, gelöscht und vergessen', async () => {
    const d = dataWith([
      blk('neu', '2026-12-10', 600, 660),
      blk('gleich', '2026-12-11', 600, 660),
      blk('anders', '2026-12-12', 600, 660),
      blk('alt', '2026-11-20', 600, 660), // vor dem Fenster → nur vergessen
      blk('skip', '2026-12-13', 600, 660, 'skipped'), // übersprungen → löschen
    ]);
    const desired = await buildDesired(d, TODAY, TZ, new Map());
    const hashOf = (id: string) => desired.find(x => x.key === id)!.hash;
    const maps = [mapping('gleich', hashOf('gleich')), mapping('anders', 'veraltet'), mapping('alt'), mapping('skip'), mapping('entfernt')];
    const plan = diffWrite(desired, maps, d, TODAY);
    expect(plan.create.map(x => x.key)).toEqual(['neu']);
    expect(plan.update.map(x => x.desired.key)).toEqual(['anders']);
    expect(plan.remove.map(m => m.blockId)).toEqual(['skip', 'entfernt']);
    expect(plan.forget.map(m => m.blockId)).toEqual(['alt']);
  });

  it('Hash hängt nicht von DTSTAMP ab, aber von Titel/Zeit/Zusatzfeldern', async () => {
    const d = dataWith([blk('x', '2026-12-10', 600, 660)]);
    const [a] = await buildDesired(d, TODAY, TZ, new Map(), 1);
    const [b] = await buildDesired(d, TODAY, TZ, new Map(), 999999999);
    expect(a.hash).toBe(b.hash);
    d.goals[0].title = 'Neu';
    const [c] = await buildDesired(d, TODAY, TZ, new Map());
    expect(c.hash).not.toBe(a.hash);
    d.blocks[0].notes = 'Notiz';
    const [e] = await buildDesired(d, TODAY, TZ, new Map());
    expect(e.hash).not.toBe(c.hash);
  });

  it('gleicher Fingerabdruck → kein ICS erzeugt, Hash aus der Zuordnung; Änderung → neu erzeugt', async () => {
    const d = dataWith([blk('x', '2026-12-10', 600, 660)]);
    const [first] = await buildDesired(d, TODAY, TZ, new Map());
    expect(first.ics).toContain('BEGIN:VEVENT');
    const m = { ...mapping('x', first.hash), input: first.input };
    const [same] = await buildDesired(d, TODAY, TZ, new Map([['x', m]]));
    expect(same).toMatchObject({ ics: '', hash: first.hash, input: first.input });
    expect(diffWrite([same], [m], d, TODAY).update).toEqual([]);
    // Titel der Quelle geändert → Fingerabdruck anders → neu erzeugt und Update
    d.goals[0].title = 'Neu';
    const [changed] = await buildDesired(d, TODAY, TZ, new Map([['x', m]]));
    expect(changed.input).not.toBe(first.input);
    expect(changed.ics).toContain('SUMMARY:Neu');
    expect(diffWrite([changed], [m], d, TODAY).update).toHaveLength(1);
    // Fremde Zeilen aus Apple ändern ebenfalls den Fingerabdruck
    const [withExtras] = await buildDesired(d, TODAY, TZ, new Map([['x', { ...m, extras: ['X-FOO:1'] }]]));
    expect(withExtras.input).not.toBe(changed.input);
  });
});

describe('Rückrichtung', () => {
  const remoteFor = (d: Data, b: Block, etag: string, edit: (ics: string) => string = s => s) => ({
    href: `/cal/allplan-${b.id}.ics`, status: 200, etag, data: edit(blockToIcs(d, b, TZ).ics),
  });

  it('gleicher ETag → nichts zu tun', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]);
    const r = reverse(d, [mapping('a')], [remoteFor(d, d.blocks[0], '"1"')], TZ, samePath);
    expect(r.patches.size).toBe(0);
    expect(r.updated).toEqual([]);
  });

  it('in Apple verschoben → neue Zeit, locked, weekStart neu', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]);
    const moved = remoteFor(d, d.blocks[0], '"2"', s => s
      .replace('DTSTART;TZID=Europe/Berlin:20261210T100000', 'DTSTART;TZID=Europe/Berlin:20261214T163000')
      .replace('DTEND;TZID=Europe/Berlin:20261210T110000', 'DTEND;TZID=Europe/Berlin:20261214T174500'));
    const r = reverse(d, [mapping('a')], [moved], TZ, samePath);
    expect(r.moved).toBe(1);
    expect(r.patches.get('a')).toEqual({ date: '2026-12-14', start: 990, end: 1065, weekStart: '2026-12-14', locked: true });
    expect(r.updated[0].etag).toBe('"2"');
    expect(applyPatches(d, r.patches)).toBe(true);
    expect(d.blocks[0]).toMatchObject({ date: '2026-12-14', start: 990, end: 1065, locked: true });
    expect(applyPatches(d, r.patches)).toBe(false);
  });

  it('in UTC zurückgeschrieben (anderer Client) → korrekt umgerechnet', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]);
    const moved = remoteFor(d, d.blocks[0], '"2"', s => s
      .replace('DTSTART;TZID=Europe/Berlin:20261210T100000', 'DTSTART:20261210T100000Z')
      .replace('DTEND;TZID=Europe/Berlin:20261210T110000', 'DTEND:20261210T110000Z'));
    const r = reverse(d, [mapping('a')], [moved], TZ, samePath);
    expect(r.patches.get('a')).toMatchObject({ start: 660, end: 720 });
  });

  it('ETag geändert, Zeit gleich → nur ETag merken, Block unverändert', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]);
    const r = reverse(d, [mapping('a')], [remoteFor(d, d.blocks[0], '"9"')], TZ, samePath);
    expect(r.patches.size).toBe(0);
    expect(r.updated).toHaveLength(1);
    expect(r.updated[0].etag).toBe('"9"');
  });

  it('in Apple gelöscht (404 oder fehlt) → Block übersprungen, Zuordnung entfernt', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660), blk('b', '2026-12-11', 600, 660)]);
    const r = reverse(d, [mapping('a'), mapping('b')], [{ href: '/cal/allplan-a.ics', status: 404 }], TZ, samePath);
    expect(r.deleted).toBe(2);
    expect(r.patches.get('a')).toEqual({ status: 'skipped' });
    expect(r.patches.get('b')).toEqual({ status: 'skipped' });
    expect(r.removed.map(m => m.blockId)).toEqual(['a', 'b']);
  });

  it('Ort, Notiz, URL und Erinnerungen aus Apple werden Block-Felder; Fremdes wird gemerkt', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]); // Ziel hat location Stadtpark, alarms [10]
    const edited = remoteFor(d, d.blocks[0], '"3"', s => s
      .replace('LOCATION:Stadtpark', 'LOCATION:Fitnessstudio\\, Halle 2')
      .replace('X-ALLPLAN-BLOCK:a', 'X-ALLPLAN-BLOCK:a\r\nDESCRIPTION:Handtuch!\r\nURL:https://gym.example/\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC')
      .replace('TRIGGER:-PT10M', 'TRIGGER:-PT1H'));
    const r = reverse(d, [mapping('a')], [edited], TZ, samePath);
    expect(r.moved).toBe(0);
    expect(r.extrasTaken).toBe(1);
    expect(r.patches.get('a')).toEqual({ location: 'Fitnessstudio, Halle 2', notes: 'Handtuch!', url: 'https://gym.example/', alarms: [60] });
    expect(r.updated[0].extras).toEqual(['X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC']);
  });

  it('Fokusblock: der vom Server geschriebene Fokus-Abschnitt wird nicht als Notiz übernommen', () => {
    const d = dataWith([{ ...blk('f', '2026-12-10', 600, 720), source: { type: 'goal', id: 'focus-time' } }]);
    d.goals.push({ id: 'focus-time', title: 'Fokuszeit', focusTime: true });
    d.focusSessions = [{ id: 's', date: '2026-12-10', start: 600, end: 650, title: 'Kapitel 2', done: true }];
    const same = remoteFor(d, d.blocks[0], '"5"');
    expect(same.data).toContain('DESCRIPTION:In der Fokuszeit:\\n✓ Kapitel 2 (50 min)');
    expect(reverse(d, [mapping('f')], [same], TZ, samePath).patches.size).toBe(0);
    // eigene Notiz in Apple davor: wird übernommen (ohne den Abschnitt)
    const edited = remoteFor(d, d.blocks[0], '"6"', s => s.replace('DESCRIPTION:', 'DESCRIPTION:Laptop\\n\\n'));
    expect(reverse(d, [mapping('f')], [edited], TZ, samePath).patches.get('f')).toEqual({ notes: 'Laptop' });
  });

  it('Ort in Apple entfernt → leere Zeichenkette (überschreibt den Ort des Ziels)', () => {
    const d = dataWith([blk('a', '2026-12-10', 600, 660)]);
    const edited = remoteFor(d, d.blocks[0], '"4"', s => s.replace('LOCATION:Stadtpark\r\n', ''));
    const r = reverse(d, [mapping('a')], [edited], TZ, samePath);
    expect(r.patches.get('a')).toEqual({ location: '' });
  });
});
