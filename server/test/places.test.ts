import { describe, expect, it } from 'vitest';
import { buildDesired, diffWrite, eventKey, eventOccurrences, Mapping, windowToApple } from '../src/apple/plan';
import { blockToIcs, effectiveExtras, eventExtras, eventToIcs } from '../src/ics/generate';
import type { Block, Data, Place, Source } from '../src/types';
import { sampleData } from './helpers/data';

const TZ = 'Europe/Berlin';
const TODAY = '2026-12-09'; // Mittwoch

const CO: Place = { id: 'co', name: 'Coworking', color: '#2a9d6f', address: 'Hauptstr. 1, Berlin' };
const UNI: Place = { id: 'uni', name: 'Uni' };
const win = (p: Partial<Source> = {}): Source => ({ id: 'w1', kind: 'window', title: 'alt', placeId: 'co', start: 540, end: 1020, weekdays: [1, 3], ...p });
const ev = (p: Partial<Source> = {}): Source => ({ id: 'e1', title: 'Arzt', date: '2026-12-10', start: 600, end: 660, ...p });

function data(p: Partial<Data> = {}, settings: Data['settings'] = {}): Data {
  const d = sampleData();
  return { ...d, places: [CO, UNI], ...p, settings: { ...d.settings, ...settings } };
}

describe('Zeitfenster an Orten nach Apple', () => {
  it('Standard: nicht übertragen; Einstellung an: ja; frühere Einstellung je Ort wird ignoriert', () => {
    expect(eventOccurrences(data({ events: [win()] }), TODAY)).toEqual([]);
    const on = eventOccurrences(data({ events: [win()] }, { appleWindows: true }), TODAY);
    expect(on.length).toBeGreaterThan(0);
    expect(on.every(o => o.event.id === 'w1')).toBe(true);
    expect(eventOccurrences(data({ events: [win()], places: [{ ...CO, appleWindows: 'off' }] }, { appleWindows: true }), TODAY).length).toBe(on.length);
    expect(eventOccurrences(data({ events: [win()], places: [{ ...CO, appleWindows: 'on' }] }), TODAY)).toEqual([]);
    // Ort gelöscht → nie
    expect(windowToApple(data({ places: [] }, { appleWindows: true }), win())).toBe(false);
    // normale Termine bleiben unberührt
    expect(eventOccurrences(data({ events: [ev()] }), TODAY).map(o => o.event.id)).toEqual(['e1']);
  });

  it('übertragenes Fenster: Titel = Ort, LOCATION = Adresse, TRANSP:TRANSPARENT', () => {
    const d = data({ events: [win()] }, { appleWindows: true });
    const [o] = eventOccurrences(d, TODAY);
    const { ics } = eventToIcs(d, o.event, o, TZ, { now: 0 });
    expect(ics).toContain('SUMMARY:Coworking\r\n');
    expect(ics).toContain('TRANSP:TRANSPARENT\r\n');
    expect(ics).toContain('LOCATION:Hauptstr. 1\\, Berlin\r\n');
    // normale Termine ohne TRANSP
    expect(eventToIcs(d, ev(), { date: '2026-12-10', start: 600, end: 660 }, TZ).ics).not.toContain('TRANSP');
  });

  it('Ausschalten löscht bereits übertragene Fenster in Apple', async () => {
    const onData = data({ events: [win()] }, { appleWindows: true });
    const desired = await buildDesired(onData, TODAY, TZ, new Map());
    const maps: Mapping[] = desired.map(x => ({ blockId: x.key, href: `/cal/${x.uid}.ics`, etag: '"1"', hash: x.hash, extras: [] }));
    expect(maps.some(m => m.blockId === eventKey('w1', '2026-12-10'))).toBe(true);
    const offData = data({ events: [win()] });
    const plan = diffWrite(await buildDesired(offData, TODAY, TZ, new Map()), maps, offData, TODAY);
    expect(plan.remove.map(m => m.blockId)).toContain(eventKey('w1', '2026-12-10'));
  });
});

describe('Orte als LOCATION', () => {
  const blk = (p: Partial<Block> = {}): Block => ({
    id: 'b1', weekStart: '2026-12-07', date: '2026-12-10', start: 600, end: 660, source: { type: 'goal', id: 'g1' }, status: 'planned', ...p,
  });

  it('Block im Zeitfenster: Adresse des Orts (bzw. Name); ausdrücklicher Block-Ort gewinnt', () => {
    const d = data();
    expect(effectiveExtras(d, blk()).location).toBe('Stadtpark'); // freier Text der Quelle
    expect(effectiveExtras(d, blk({ placeId: 'co' })).location).toBe('Hauptstr. 1, Berlin');
    expect(effectiveExtras(d, blk({ placeId: 'uni' })).location).toBe('Uni');
    expect(effectiveExtras(d, blk({ placeId: 'co', location: 'Bibliothek' })).location).toBe('Bibliothek');
    expect(effectiveExtras(d, blk({ placeId: 'co', location: '' })).location).toBeUndefined();
    expect(effectiveExtras(d, blk({ placeId: 'unbekannt' })).location).toBe('Stadtpark');
    expect(blockToIcs(d, blk({ placeId: 'co' }), TZ, { now: 0 }).ics).toContain('LOCATION:Hauptstr. 1\\, Berlin');
  });

  it('verknüpfter Ort an Ziel/Termin hat Vorrang vor freiem Text', () => {
    const d = data();
    d.goals[0].placeId = 'uni';
    expect(effectiveExtras(d, blk()).location).toBe('Uni');
    expect(eventExtras(d, ev({ placeId: 'co', location: 'alt' })).location).toBe('Hauptstr. 1, Berlin');
    expect(eventExtras(d, ev({ location: ' frei ' })).location).toBe('frei');
  });
});
