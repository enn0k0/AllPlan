import { describe, expect, it } from 'vitest';
import { commitDistance, neighbourDir, panes, settle, snapMs, targetOffset, WheelSwipe, wheelPx } from './carousel';

describe('Karussell: Seiten und Einrasten', () => {
  it('drei Seiten, aktuelle zuerst, Nachbarn links/rechts', () => {
    expect(panes('b', 'a', 'c')).toEqual([{ key: 'b', off: 0 }, { key: 'a', off: -1 }, { key: 'c', off: 1 }]);
  });
  it('nach dem Wechsel bleibt die Nachbarseite dieselbe (gleicher Schlüssel = gleicher DOM-Knoten)', () => {
    const before = panes('2026-12-10', '2026-12-09', '2026-12-11');
    const after = panes('2026-12-11', '2026-12-10', '2026-12-12');
    // zwei der drei Seiten bleiben erhalten, nur ihr Versatz wechselt
    const kept = after.filter(p => before.some(q => q.key === p.key));
    expect(kept.map(p => [p.key, p.off])).toEqual([['2026-12-11', 0], ['2026-12-10', -1]]);
  });
  it('Loslassen: weit genug → wechseln, zu kurz → zurückfedern', () => {
    expect(commitDistance(393)).toBeCloseTo(86.46);
    expect(commitDistance(1000)).toBe(90);
    expect(settle(-100, 0, 393)).toBe(1);   // nach links gezogen → nächster Tag
    expect(settle(100, 0, 393)).toBe(-1);
    expect(settle(-50, 0, 393)).toBe(0);
    expect(settle(0, 0, 393)).toBe(0);
  });
  it('Loslassen: kurzer, schneller Schnipser in Zugrichtung wechselt', () => {
    expect(settle(-40, -0.8, 393)).toBe(1);
    expect(settle(40, 0.8, 393)).toBe(-1);
    // Schnipser entgegen der Zugrichtung (Finger kehrt um) → zurück
    expect(settle(-40, 0.8, 393)).toBe(0);
    // zu kurz für einen Schnipser
    expect(settle(-20, -2, 393)).toBe(0);
  });
  it('Zielverschiebung und Animationsdauer', () => {
    expect(targetOffset(1, 393)).toBe(-393);
    expect(targetOffset(-1, 393)).toBe(393);
    expect(snapMs(-393, -393, 393)).toBe(0);
    expect(snapMs(0, -393, 393)).toBe(280);
    expect(snapMs(-350, -393, 393)).toBe(120);
    // schneller Finger → kürzer
    expect(snapMs(-100, -393, 393, 2)).toBe(147);
  });
  it('Wechsel per Knopf: Nachbar oder Sprung', () => {
    const before = { prev: '2026-12-09', next: '2026-12-11' };
    expect(neighbourDir('2026-12-11', before)).toBe(1);
    expect(neighbourDir('2026-12-09', before)).toBe(-1);
    expect(neighbourDir('2026-12-20', before)).toBe(0);
  });
});

describe('Trackpad-Wischen (Wheel)', () => {
  const W = 1000; // Schwelle 110 px
  /** spielt eine Geste ab: Liste von [deltaX, deltaY], alle 16 ms */
  const play = (g: WheelSwipe, events: [number, number][], t0 = 0) => events.map(([dx, dy], i) => g.push(dx, dy, t0 + i * 16, W));

  it('Schwelle je nach Breite', () => {
    expect(WheelSwipe.threshold(1000)).toBe(110);
    expect(WheelSwipe.threshold(390)).toBe(78);
    expect(WheelSwipe.threshold(100)).toBe(40);
  });
  it('waagerechte Geste folgt und wechselt genau einmal, Nachlauf wird geschluckt', () => {
    const g = new WheelSwipe();
    const gesture: [number, number][] = [...Array(12).fill([20, 1]), ...Array.from({ length: 30 }, (_, i) => [Math.max(1, 20 * 0.9 ** i), 0] as [number, number])];
    const acts = play(g, gesture);
    const commits = acts.filter(a => a.type === 'commit');
    expect(commits).toEqual([{ type: 'commit', dir: 1, offset: -120 }]);
    // vorher folgt die Seite der Geste (nach links)
    const moves = acts.filter(a => a.type === 'move');
    expect(moves[0]).toEqual({ type: 'move', offset: -20 });
    expect(moves.every(a => a.type === 'move' && a.offset < 0 && a.offset > -110)).toBe(true);
    // danach: nur noch schlucken (inkl. Schwung-Nachlauf)
    const after = acts.slice(acts.indexOf(commits[0]) + 1);
    expect(after.length).toBeGreaterThan(20);
    expect(after.every(a => a.type === 'swallow')).toBe(true);
  });
  it('nach einer Pause beginnt eine neue Geste (zweiter Wechsel)', () => {
    const g = new WheelSwipe();
    const a1 = play(g, Array(10).fill([-30, 0]), 0);
    const a2 = play(g, Array(10).fill([-30, 0]), 10 * 16 + 400);
    expect(a1.filter(a => a.type === 'commit')).toEqual([{ type: 'commit', dir: -1, offset: 120 }]);
    expect(a2.filter(a => a.type === 'commit')).toHaveLength(1);
  });
  it('senkrechtes Scrollen bleibt Scrollen – die ganze Geste, auch wenn sie waagerecht abdriftet', () => {
    const g = new WheelSwipe();
    const acts = play(g, [[1, 30], [2, 30], [5, 20], [40, 5], [40, 0], [40, 0], [40, 0]]);
    expect(acts.every(a => a.type === 'pass')).toBe(true);
  });
  it('einzelne Pixel entscheiden noch nichts', () => {
    const g = new WheelSwipe();
    expect(g.push(0, 1, 0, W)).toEqual({ type: 'pass' });
    expect(g.phase).toBe('idle');
    expect(g.push(5, 0, 16, W)).toEqual({ type: 'move', offset: -5 });
  });
  it('waagerecht scrollbarer Bereich darunter: nicht unsere Geste', () => {
    const g = new WheelSwipe();
    const acts = Array.from({ length: 10 }, (_, i) => g.push(30, 0, i * 16, W, () => true));
    expect(acts.every(a => a.type === 'pass')).toBe(true);
  });
  it('zu kurze Geste: Ende liefert die Verschiebung zum Zurückfedern', () => {
    const g = new WheelSwipe();
    play(g, [[10, 0], [10, 0], [10, 0]]);
    expect(g.end()).toBe(-30);
    expect(g.phase).toBe('idle');
    // nach einem Wechsel gibt es nichts zurückzufedern
    play(g, Array(10).fill([30, 0]), 1000);
    expect(g.end()).toBeNull();
  });
  it('hin und zurück in einer Geste: Seite folgt, kein Wechsel', () => {
    const g = new WheelSwipe();
    const acts = play(g, [[30, 0], [30, 0], [-30, 0], [-30, 0], [-20, 0]]);
    expect(acts.some(a => a.type === 'commit')).toBe(false);
    expect(acts.at(-1)).toEqual({ type: 'move', offset: 20 });
  });
  it('Deltas in Zeilen/Seiten werden in Pixel umgerechnet', () => {
    expect(wheelPx(3, 0, 800)).toBe(3);
    expect(wheelPx(3, 1, 800)).toBe(48);
    expect(wheelPx(1, 2, 800)).toBe(800);
  });
});
