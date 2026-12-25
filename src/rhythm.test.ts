import { describe, expect, it } from 'vitest';
import { analyze, goalSig, planWeeks, replan, rhythmNeedsPick, rhythmSlots } from './scheduler';
import { adoptSlot, canAdopt, slotMismatch } from './rhythm';
import { applyAction, preview } from './reset';
import { relocations } from './relocate';
import { emptyData, normalize } from './store';
import { rescheduleBlock } from './blockMove';
import { Block, Data, Goal, MissedMode, RhythmSlot } from './types';
import { addDays, minToHm, Now, weekdayOf } from './time';

const WS = '2027-01-11'; // Montag
const W2 = addDays(WS, 7);
const day = (i: number, ws = WS) => addDays(ws, i);
const h = (hh: number, mm = 0) => hh * 60 + mm;
const at = (date: string, min = h(6)): Now => ({ date, min });
const ALL = [0, 1, 2, 3, 4, 5, 6];

const sport = (p: Partial<Goal> = {}): Goal => ({
  id: 'sport', title: 'Sport', kind: 'sessions', target: 2, sessionMinutes: 60, window: 'evening', days: ALL, color: '#e0663a',
  noConsecutive: true, rhythm: { on: true }, ...p,
});
const lesen = (p: Partial<Goal> = {}): Goal => ({
  id: 'lesen', title: 'Lesen', kind: 'hours', target: 3, sessionMinutes: 60, maxBlock: 90, window: 'any', days: ALL, color: '#2a9d6f', ...p,
});
const base = (p: Partial<Data> = {}, mode?: MissedMode): Data => ({
  ...emptyData(),
  events: [{ id: 'arbeit', title: 'Arbeit', start: h(9), end: h(17), weekdays: [0, 1, 2, 3, 4] }],
  goals: [sport(), lesen()],
  ...p,
  settings: { ...emptyData().settings, ...(mode ? { missedMode: mode } : {}) },
});
/** Plant wie die App (laufende Woche, am Wochenende auch die nächste; optional eine angezeigte Woche). */
const plan = (d: Data, now: Now, ws?: string) => replan(d, planWeeks(now, ws), now);
const goalOf = (d: Data, id = 'sport') => d.goals.find(g => g.id === id)!;
const blocksOf = (d: Data, ws: string, id = 'sport') =>
  d.blocks.filter(b => b.weekStart === ws && b.source.id === id && b.status !== 'skipped').sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
const asSlot = (b: Block) => `${weekdayOf(b.date)} ${minToHm(b.start)}–${minToHm(b.end)}`;
const slotText = (s: RhythmSlot) => `${s.weekday} ${minToHm(s.start)}–${minToHm(s.end)}`;
const slotsOf = (d: Data, id = 'sport') => rhythmSlots(goalOf(d, id))!.map(slotText).sort();
const withSlots = (g: Goal, slots: RhythmSlot[]): Goal => ({ ...g, rhythm: { on: true, slots, sig: goalSig(g) } });

describe('Fester Rhythmus', () => {
  it('erste Wahl: Plätze werden gespeichert, die Blöcke liegen genau dort', () => {
    const d = plan(base(), at(day(0)));
    const g = goalOf(d);
    expect(rhythmNeedsPick(g)).toBe(false);
    expect(g.rhythm!.sig).toBe(goalSig(g));
    expect(g.rhythm!.slots).toHaveLength(2);
    const bs = blocksOf(d, WS);
    expect(bs.map(asSlot).sort()).toEqual(slotsOf(d));
    expect(bs.every(b => b.slot && g.rhythm!.slots!.some(s => s.id === b.slot))).toBe(true);
    // abends (Tageszeit), nie an Folgetagen
    expect(bs.every(b => b.start >= h(17))).toBe(true);
    // Nicht-Rhythmus-Ziele bekommen keine Plätze
    expect(goalOf(d, 'lesen').rhythm).toBeUndefined();
    // normalize behält alles
    expect(normalize(d).goals).toEqual(d.goals);
  });

  it('die nächste Woche hat exakt dieselben Uhrzeiten (Samstag plant die nächste Woche mit)', () => {
    const d1 = plan(base(), at(day(0)));
    const d2 = plan(d1, at(day(5), h(8)));
    const next = blocksOf(d2, W2);
    expect(next.map(asSlot).sort()).toEqual(slotsOf(d1));
    // auch die übernächste Woche (angezeigt)
    const d3 = plan(d2, at(day(5), h(8)), addDays(WS, 14));
    expect(blocksOf(d3, addDays(WS, 14)).map(asSlot).sort()).toEqual(slotsOf(d1));
  });

  it('die Wahl richtet sich nach einer typischen Woche: einmalige Termine verschieben nur diese Woche', () => {
    const plain = plan(base(), at(day(0)));
    const slots = rhythmSlots(goalOf(plain))!;
    const s0 = slots[0];
    // einmaliger Termin genau auf dem ersten Platz in der ersten Woche
    const one = { id: 'x', title: 'Geburtstag', date: day(s0.weekday), start: s0.start - 30, end: s0.end + 30 };
    const d = plan(base({ events: [...base().events, one] }), at(day(0)));
    expect(slotsOf(d)).toEqual(slots.map(slotText).sort());
    const b = blocksOf(d, WS).find(x => x.slot === s0.id)!;
    expect(b.date).toBe(day(s0.weekday)); // selber Tag …
    expect(b.start).not.toBe(s0.start); // … andere Uhrzeit
  });

  it('Kollision: Block weicht auf die nächstgelegene freie Zeit am selben Tag aus (gleich lang)', () => {
    const d1 = withSlots(sport({ noConsecutive: undefined }), [{ id: 'di', weekday: 1, start: h(18), end: h(19) }, { id: 'do', weekday: 3, start: h(18), end: h(19) }]);
    const ev = { id: 'kurs', title: 'Kurs', date: day(1), start: h(18), end: h(19) };
    const d = plan(base({ goals: [d1], events: [...base().events, ev] }), at(day(0)));
    const di = blocksOf(d, WS).find(b => b.slot === 'di')!;
    expect(di.date).toBe(day(1));
    expect(di.end - di.start).toBe(60);
    // Puffer 15 min: 19:15–20:15 bzw. 16:45 wäre im Termin „Arbeit“ – also danach
    expect([di.start, di.end]).toEqual([h(19, 15), h(20, 15)]);
    expect(blocksOf(d, WS).find(b => b.slot === 'do')!.start).toBe(h(18));
    // Hinweis „verschoben“ wie bei anderen Blöcken
    const before = plan(base({ goals: [d1] }), at(day(0)));
    const after = plan({ ...before, events: [...before.events, ev] }, at(day(0)));
    expect(relocations(before, after, at(day(0))).map(i => i.text).join()).toContain('verschoben (Di 12.1. 18:00 → Di 12.1. 19:15)');
  });

  it('kein Platz am Tag: Block fällt diese Woche aus (kein anderer Tag), eine ruhige Zeile im Assistenten', () => {
    const g = withSlots(sport(), [{ id: 'di', weekday: 1, start: h(18), end: h(19) }, { id: 'do', weekday: 3, start: h(18), end: h(19) }]);
    const ev = { id: 'feier', title: 'Seminar', date: day(1), start: h(6), end: h(23) };
    const before = plan(base({ goals: [g] }), at(day(0)));
    const d = plan({ ...before, events: [...before.events, ev] }, at(day(0)));
    const bs = blocksOf(d, WS);
    expect(bs.map(b => b.slot)).toEqual(['do']);
    const texts = analyze(d, WS, at(day(0))).map(i => `${i.level} ${i.text}`);
    expect(texts).toContain('info Sport: Di-Platz fällt diese Woche aus (Termin).');
    expect(texts.join('\n')).not.toMatch(/passen diese Woche nicht mehr/);
    // keine Warnung „musste weichen“ (die ruhige Zeile reicht)
    expect(relocations(before, d, at(day(0)))).toEqual([]);
    // nächste Woche ist der Platz wieder da
    expect(blocksOf(plan(d, at(day(5))), W2).map(b => b.slot)).toEqual(['di', 'do']);
  });

  it('Urlaub und Pause: Platz fällt aus, ohne auf andere Tage zu wandern', () => {
    const g = withSlots(sport(), [{ id: 'di', weekday: 1, start: h(18), end: h(19) }, { id: 'do', weekday: 3, start: h(18), end: h(19) }]);
    const d = plan(base({ goals: [g], absences: [{ id: 'u', title: 'Urlaub', from: day(1), to: day(1) }], pauses: [{ id: `day:${day(3)}`, kind: 'day', date: day(3) }] }), at(day(0)));
    expect(blocksOf(d, WS)).toEqual([]);
    const texts = analyze(d, WS, at(day(0))).map(i => i.text);
    expect(texts).toContain('Sport: Di-Platz fällt diese Woche aus (Urlaub).');
    expect(texts.some(t => t.includes('Do-Platz'))).toBe(false); // Pause: bewusst frei
  });

  it('Verpasstes verfällt immer – auch bei „Nachholen“: kein Ersatz, keine Warnung, Statistik zählt es als nicht erledigt', () => {
    const g = withSlots(sport(), [{ id: 'mo', weekday: 0, start: h(18), end: h(19) }, { id: 'mi', weekday: 2, start: h(18), end: h(19) }]);
    for (const mode of ['catchup', 'gentle', undefined] as const) {
      const d1 = plan(base({ goals: [g] }, mode), at(day(0)));
      const d2 = plan(d1, at(day(1), h(8))); // Montag vorbei, nicht erledigt
      const bs = blocksOf(d2, WS);
      expect(bs.map(b => `${b.slot} ${b.status}`)).toEqual(['mo missed', 'mi planned']);
      const texts = analyze(d2, WS, at(day(1), h(8))).map(i => i.text);
      expect(texts.join('\n')).not.toMatch(/passen diese Woche nicht mehr/);
      expect(texts.find(t => t.startsWith('Verpasst: „Sport“'))).toMatch(/verfällt \(fester Rhythmus\)/);
      expect(plan(d2, at(day(1), h(8))).blocks).toEqual(d2.blocks); // stabil
    }
  });

  it('geänderte Einstellungen (Dauer, Umfang …) wählen die Plätze neu; Titel/Farbe nicht', () => {
    const d1 = plan(base(), at(day(0)));
    const old = goalOf(d1).rhythm!;
    const renamed = plan({ ...d1, goals: d1.goals.map(g => (g.id === 'sport' ? { ...g, title: 'Laufen', color: '#000' } : g)) }, at(day(0)));
    expect(goalOf(renamed).rhythm).toEqual(old);
    const changed = plan({ ...d1, goals: d1.goals.map(g => (g.id === 'sport' ? { ...g, sessionMinutes: 45, target: 3 } : g)) }, at(day(0)));
    const r = goalOf(changed).rhythm!;
    expect(r.sig).not.toBe(old.sig);
    expect(r.slots).toHaveLength(3);
    expect(r.slots!.every(s => s.end - s.start === 45)).toBe(true);
    expect(blocksOf(changed, WS).map(asSlot).sort()).toEqual(slotsOf(changed));
  });

  it('„Als festen Platz übernehmen“: der Platz bekommt die neue Zeit, der Block bleibt; ohne den Knopf gilt das Verschieben nur diese Woche', () => {
    const g = withSlots(sport(), [{ id: 'di', weekday: 1, start: h(18), end: h(19) }, { id: 'do', weekday: 3, start: h(18), end: h(19) }]);
    const d1 = plan(base({ goals: [g] }), at(day(0)));
    const di = blocksOf(d1, WS).find(b => b.slot === 'di')!;
    expect(canAdopt(d1, di)).toBe(false); // liegt auf seinem Platz
    // verschieben (wie Ziehen): Di 20:00–21:00
    const moved = plan(rescheduleBlock(d1, di.id, { date: day(1), start: h(20), end: h(21) }, at(day(0))), at(day(0)));
    const mb = moved.blocks.find(b => b.id === di.id)!;
    expect([mb.start, mb.locked, mb.slot]).toEqual([h(20), true, 'di']);
    expect(blocksOf(moved, WS).map(b => b.slot)).toEqual(['di', 'do']); // kein zusätzlicher Di-Block
    expect(canAdopt(moved, mb)).toBe(true);
    // ohne Übernehmen: nächste Woche wieder 18:00
    expect(blocksOf(plan(moved, at(day(5))), W2).find(b => b.slot === 'di')!.start).toBe(h(18));
    // übernehmen
    const adopted = plan(adoptSlot(moved, di.id), at(day(5)));
    expect(rhythmSlots(goalOf(adopted))!.find(s => s.id === 'di')).toEqual({ id: 'di', weekday: 1, start: h(20), end: h(21) });
    expect(rhythmNeedsPick(goalOf(adopted))).toBe(false);
    expect(adopted.blocks.find(b => b.id === di.id)!.start).toBe(h(20));
    expect(blocksOf(adopted, W2).find(b => b.slot === 'di')!.start).toBe(h(20));
    expect(canAdopt(adopted, adopted.blocks.find(b => b.id === di.id)!)).toBe(false);
    // auf einen anderen Wochentag gezogen und übernommen → Platz wandert auf Mittwoch
    const wed = plan(adoptSlot(plan(rescheduleBlock(d1, di.id, { date: day(2), start: h(19), end: h(20) }, at(day(0))), at(day(0))), di.id), at(day(5)));
    expect(rhythmSlots(goalOf(wed))!.map(slotText)).toEqual(['2 19:00–20:00', '3 18:00–19:00']);
    expect(blocksOf(wed, W2).map(asSlot)).toEqual(['2 19:00–20:00', '3 18:00–19:00']);
  });

  it('von Hand bearbeitete Plätze gelten – auch wenn ihre Zahl nicht zum Ziel passt (Hinweis im Formular)', () => {
    const slots: RhythmSlot[] = [
      { id: 'a', weekday: 0, start: h(7), end: h(8) }, { id: 'b', weekday: 2, start: h(20), end: h(21) }, { id: 'c', weekday: 5, start: h(10), end: h(11) },
    ];
    const g = withSlots(sport(), slots);
    const d = plan(base({ goals: [g] }), at(day(0), h(5)));
    expect(blocksOf(d, WS).map(asSlot)).toEqual(['0 07:00–08:00', '2 20:00–21:00', '5 10:00–11:00']);
    expect(slotMismatch(g, slots)).toBe('3 Plätze für 2× pro Woche');
    expect(slotMismatch(g, slots.slice(0, 2))).toBeNull();
    expect(slotMismatch(lesen(), [{ id: 'x', weekday: 0, start: h(18), end: h(20) }])).toBe('1 Platz mit zusammen 2 h für 3 h pro Woche');
    expect(analyze(d, WS, at(day(0), h(5))).map(i => i.text).join('\n')).not.toMatch(/Sport.*passen/);
  });

  it('„Woche neu planen“ behält die Plätze, „Ein Ziel neu planen“ wählt sie neu (Vorschau sagt es)', () => {
    const slots: RhythmSlot[] = [{ id: 'a', weekday: 1, start: h(21), end: h(22) }, { id: 'b', weekday: 4, start: h(21), end: h(22) }];
    const d = plan(base({ goals: [withSlots(sport(), slots), lesen()] }), at(day(0)));
    const now = at(day(0));
    const week = plan(applyAction(d, { type: 'week' }, WS, now), now);
    expect(rhythmSlots(goalOf(week))).toEqual(slots);
    expect(blocksOf(week, WS).map(asSlot)).toEqual(['1 21:00–22:00', '4 21:00–22:00']);
    expect(preview(d, { type: 'week' }, WS, now).note).toContain('festen Plätze');
    const one = plan(applyAction(d, { type: 'goal', goalId: 'sport' }, WS, now), now);
    const fresh = rhythmSlots(goalOf(one))!;
    expect(fresh).toHaveLength(2);
    expect(fresh).not.toEqual(slots);
    expect(blocksOf(one, WS).map(asSlot).sort()).toEqual(fresh.map(slotText).sort());
    expect(preview(d, { type: 'goal', goalId: 'sport' }, WS, now).note).toContain('Plätze werden neu gewählt');
    // ein anderes Ziel neu planen lässt die Plätze in Ruhe
    expect(rhythmSlots(goalOf(plan(applyAction(d, { type: 'goal', goalId: 'lesen' }, WS, now), now)))).toEqual(slots);
  });

  it('Rhythmus aus: Plätze und Verweise verschwinden, das Ziel wird wieder normal verteilt', () => {
    const d1 = plan(base(), at(day(0)));
    const off = plan({ ...d1, goals: d1.goals.map(g => (g.id === 'sport' ? { ...g, rhythm: undefined } : g)) }, at(day(0)));
    expect(blocksOf(off, WS)).toHaveLength(2);
    expect(blocksOf(off, WS).some(b => b.slot)).toBe(false);
  });

  it('Fokuszeit und Ziele „in der Fokuszeit“ haben keinen Rhythmus', () => {
    const focus: Goal = { id: 'f', title: 'Fokuszeit', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: ALL, color: '#000', focusTime: true, rhythm: { on: true } };
    const d = plan(base({ goals: [focus] }), at(day(0)));
    expect(goalOf(d, 'f').rhythm!.slots).toBeUndefined();
    expect(d.blocks.some(b => b.slot)).toBe(false);
  });

  it('normalize: ungültige Plätze fallen weg, fehlende ids werden ergänzt, „on“ ist Pflicht', () => {
    const raw = {
      goals: [
        { ...sport(), rhythm: { on: true, sig: 'x', slots: [{ weekday: 1, start: 600, end: 660 }, { id: 'z', weekday: 9, start: 1, end: 2 }, { weekday: 2, start: 700, end: 600 }, 'kaputt'], extra: 1 } },
        { ...sport({ id: 's2' }), rhythm: { on: false, slots: [] } },
        { ...sport({ id: 's3' }), rhythm: 'ja' },
      ],
    } as unknown as Data;
    const n = normalize(raw);
    expect(n.goals[0].rhythm).toEqual({ on: true, sig: 'x', slots: [{ id: '1-600', weekday: 1, start: 600, end: 660 }], extra: 1 });
    expect('rhythm' in n.goals[1]).toBe(false);
    expect('rhythm' in n.goals[2]).toBe(false);
  });

  it('stabil über eine durchlebte Woche: Rhythmus-Blöcke bewegen sich nie, auch nicht mit anderen Zielen', () => {
    let d = plan(base({ goals: [sport(), lesen(), sport({ id: 'med', title: 'Meditieren', kind: 'daily', sessionMinutes: 15, window: 'morning', noConsecutive: undefined })] }), at(day(0), h(6)));
    const slotsAt = (x: Data) => x.goals.map(g => JSON.stringify(g.rhythm));
    const first = slotsAt(d);
    const key = (b: Block) => `${b.id} ${b.date} ${b.start}-${b.end}`;
    const rh = (x: Data) => x.blocks.filter(b => b.slot && b.status === 'planned' && b.weekStart === WS);
    const start = rh(d).map(key).sort();
    for (let i = 0; i < 7; i++)
      for (let m = h(6); m <= h(23); m += 30) {
        const now = at(day(i), m);
        const before = d;
        d = plan(d, now);
        expect(slotsAt(d)).toEqual(first);
        // jeder noch geplante Rhythmus-Block liegt wie am Anfang
        for (const b of rh(d)) expect(start).toContain(key(b));
        expect(plan(d, now).blocks).toEqual(d.blocks);
        // nichts in der Vergangenheit verändert
        for (const b of before.blocks) if (b.date < now.date) expect(d.blocks.find(x => x.id === b.id)?.start).toBe(b.start);
      }
  });
});
