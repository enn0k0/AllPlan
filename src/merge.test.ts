import { describe, expect, it } from 'vitest';
import { canonical, mergeData, stableStringify } from './merge';

const block = (id: string, p: Record<string, unknown> = {}) => ({
  id, weekStart: '2026-12-07', date: '2026-12-09', start: 600, end: 660, source: { type: 'goal', id: 'g1' }, status: 'planned', ...p,
});
const goal = (id: string, p: Record<string, unknown> = {}) => ({ id, title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, ...p });

type D = Record<string, any>;
const doc = (p: D = {}): D => ({
  version: 1, events: [], goals: [goal('g1')], tasks: [], blocks: [block('b1'), block('b2', { date: '2026-12-10' })], absences: [],
  settings: { dayStart: 420, dayEnd: 1320, buffer: 15 }, ...p,
});

describe('mergeData', () => {
  it('Block in Apple verschoben und gleichzeitig lokal ein Ziel geändert → beides bleibt', () => {
    const base = doc();
    const local = { ...base, goals: [goal('g1', { title: 'Laufen', target: 4 })] };
    const remote = { ...base, blocks: [block('b1', { start: 900, end: 960, locked: true }), base.blocks[1]] };
    const m = mergeData(base, local, remote) as typeof base;
    expect(m.goals[0]).toMatchObject({ title: 'Laufen', target: 4 });
    expect(m.blocks.find((b: D) => b.id === 'b1')).toMatchObject({ start: 900, end: 960, locked: true });
  });

  it('nur eine Seite geändert → diese gilt (in beide Richtungen)', () => {
    const base = doc();
    const local = { ...base, tasks: [{ id: 't1', title: 'Neu' }] };
    const remote = { ...base, events: [{ id: 'e1', title: 'Zahnarzt', start: 600, end: 660 }] };
    const m = mergeData(base, local, remote) as Record<string, unknown[]>;
    expect(m.tasks).toEqual([{ id: 't1', title: 'Neu' }]);
    expect(m.events).toEqual([{ id: 'e1', title: 'Zahnarzt', start: 600, end: 660 }]);
  });

  it('Löschen auf einer Seite gilt, wenn die andere den Eintrag nicht geändert hat', () => {
    const base = doc({ goals: [goal('g1'), goal('g2')] });
    const local = { ...base, goals: [goal('g1')] }; // g2 lokal gelöscht
    const remote = { ...base, blocks: [block('b1')] }; // b2 auf dem Server gelöscht
    const m = mergeData(base, local, remote) as ReturnType<typeof doc>;
    expect(m.goals.map((g: D) => g.id)).toEqual(['g1']);
    expect(m.blocks.map((b: D) => b.id)).toEqual(['b1']);
  });

  it('gelöscht auf einer, geändert auf der anderen Seite → der geänderte Eintrag bleibt', () => {
    const base = doc();
    const local = { ...base, blocks: [base.blocks[1]] }; // b1 lokal entfernt (z. B. neu geplant)
    const remote = { ...base, blocks: [block('b1', { start: 900, end: 960, locked: true }), base.blocks[1]] };
    const m = mergeData(base, local, remote) as ReturnType<typeof doc>;
    expect(m.blocks.find((b: D) => b.id === 'b1')).toMatchObject({ start: 900, locked: true });

    const local2 = { ...base, goals: [goal('g1', { title: 'Lokal' })] };
    const remote2 = { ...base, goals: [] };
    expect((mergeData(base, local2, remote2)).goals).toEqual([goal('g1', { title: 'Lokal' })]);
  });

  it('beidseitig gelöscht → weg; beidseitig neu → beide bleiben', () => {
    const base = doc();
    const local = { ...base, blocks: [base.blocks[1], block('l1')] };
    const remote = { ...base, blocks: [base.blocks[1], block('r1')] };
    const m = mergeData(base, local, remote) as ReturnType<typeof doc>;
    expect(m.blocks.map((b: D) => b.id).sort()).toEqual(['b2', 'l1', 'r1']);
  });

  it('Blöcke: Konflikt bei Zeit/Status/locked/Details → Server gewinnt, andere Felder lokal, getrennte Felder beide', () => {
    const base = doc({ blocks: [block('b1', { notes: 'alt', extra: 'x' })] });
    const local = { ...base, blocks: [block('b1', { start: 720, end: 780, status: 'done', notes: 'lokal', extra: 'lokal', location: 'Büro' })] };
    const remote = { ...base, blocks: [block('b1', { start: 900, end: 960, status: 'skipped', locked: true, notes: 'apple', extra: 'remote', alarms: [10] })] };
    const b = (mergeData(base, local, remote)).blocks[0];
    expect(b).toMatchObject({ start: 900, end: 960, status: 'skipped', locked: true, notes: 'apple', extra: 'lokal', location: 'Büro', alarms: [10] });
  });

  it('Blöcke: entferntes Detailfeld auf dem Server gewinnt im Konflikt', () => {
    const base = doc({ blocks: [block('b1', { location: 'A' })] });
    const local = { ...base, blocks: [block('b1', { location: 'B' })] };
    const remote = { ...base, blocks: [block('b1')] };
    expect((mergeData(base, local, remote)).blocks[0]).not.toHaveProperty('location');
  });

  it('andere Arten: Konflikt im selben Feld → lokal; verschiedene Felder → beide', () => {
    const base = doc();
    const local = { ...base, goals: [goal('g1', { title: 'Lokal', target: 5 })] };
    const remote = { ...base, goals: [goal('g1', { title: 'Server', sessionMinutes: 45 })] };
    expect((mergeData(base, local, remote)).goals[0]).toMatchObject({ title: 'Lokal', target: 5, sessionMinutes: 45 });
  });

  it('erkennt beliebige id-Arrays generisch (z. B. absences, neue Felder)', () => {
    const base = { ...doc(), history: [{ id: 'h1', v: 1 }] };
    const local = { ...base, history: [...base.history, { id: 'h2', v: 2 }] };
    const remote = { ...base, history: [{ id: 'h1', v: 9 }] };
    expect((mergeData(base, local, remote)).history).toEqual([{ id: 'h1', v: 9 }, { id: 'h2', v: 2 }]);
  });

  it('external kommt immer vom Server', () => {
    const base = doc({ external: [{ id: 'x1' }] });
    const local = { ...base, external: [{ id: 'x1' }, { id: 'lokal' }] };
    const remote = { ...base, external: [{ id: 'x2' }] };
    expect((mergeData(base, local, remote)).external).toEqual([{ id: 'x2' }]);
    expect(mergeData(base, local, doc())).not.toHaveProperty('external');
  });

  it('settings feldweise, bei Konflikt lokal', () => {
    const base = doc();
    const local = { ...base, settings: { ...base.settings, buffer: 5, dayStart: 480 } };
    const remote = { ...base, settings: { ...base.settings, buffer: 30, dayEnd: 1380, defaultAlarms: [10] } };
    expect((mergeData(base, local, remote)).settings).toEqual({ dayStart: 480, dayEnd: 1380, buffer: 5, defaultAlarms: [10] });
  });

  it('andere Felder: lokal, außer nur der Server hat geändert', () => {
    const base = { ...doc(), note: 'a', flag: 1 };
    const m = mergeData(base, { ...base, note: 'lokal' }, { ...base, note: 'server', flag: 2, neu: true }) as Record<string, unknown>;
    expect(m).toMatchObject({ note: 'lokal', flag: 2, neu: true });
  });

  it('ohne Basis (erstes Zusammenführen): alles von beiden Seiten, Konflikte nach den Regeln', () => {
    const local = doc({ goals: [goal('g1', { title: 'Lokal' }), goal('g3')] });
    const remote = doc({ goals: [goal('g1', { title: 'Server' }), goal('g2')], external: [{ id: 'x' }] });
    const m = mergeData(null, local, remote) as ReturnType<typeof doc> & { external: unknown };
    expect(m.goals.map((g: D) => [g.id, g.title])).toEqual([['g1', 'Lokal'], ['g3', 'Sport'], ['g2', 'Sport']]);
    expect(m.external).toEqual([{ id: 'x' }]);
  });

  it('unveränderte Seiten ergeben genau den Ausgangsstand', () => {
    const base = doc();
    expect(stableStringify(mergeData(base, base, base))).toBe(stableStringify(base));
  });
});

describe('canonical', () => {
  it('ignoriert Reihenfolge in id-Arrays, Schlüsselreihenfolge und external', () => {
    const a = doc({ external: [{ id: '1' }] });
    const b = { ...doc(), blocks: [...doc().blocks].reverse(), settings: { buffer: 15, dayEnd: 1320, dayStart: 420 } };
    expect(canonical(a)).toBe(canonical(b));
    expect(canonical(a)).not.toBe(canonical(doc({ goals: [] })));
  });
});
