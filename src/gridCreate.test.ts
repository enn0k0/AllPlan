import { describe, expect, it } from 'vitest';
import { closesOnBackdrop, dragRange, popoverPos, tapRange } from './gridCreate';

describe('Anlegen im Raster', () => {
  it('Antippen: Beginn auf 15 min abgerundet, 1 Stunde lang', () => {
    expect(tapRange(8 * 60)).toEqual({ start: 480, end: 540 });
    expect(tapRange(8 * 60 + 13)).toEqual({ start: 480, end: 540 });
    expect(tapRange(8 * 60 + 16)).toEqual({ start: 495, end: 555 });
  });
  it('Antippen am Tagesrand: innerhalb 0–24 Uhr', () => {
    expect(tapRange(-20)).toEqual({ start: 0, end: 60 });
    expect(tapRange(23 * 60 + 40)).toEqual({ start: 1410, end: 1440 });
    expect(tapRange(24 * 60 + 5)).toEqual({ start: 1425, end: 1440 });
  });
  it('Ziehen nach unten: 8:00 → 10:00', () => {
    expect(dragRange(480, 600)).toEqual({ start: 480, end: 600 });
    expect(dragRange(483, 598)).toEqual({ start: 480, end: 600 });
    expect(dragRange(483, 607)).toEqual({ start: 480, end: 600 });
    expect(dragRange(483, 608)).toEqual({ start: 480, end: 615 });
  });
  it('Ziehen nach oben: Beginn ist der untere Wert', () => {
    expect(dragRange(600, 480)).toEqual({ start: 480, end: 600 });
    expect(dragRange(605, 476)).toEqual({ start: 480, end: 600 });
  });
  it('mindestens 15 Minuten', () => {
    expect(dragRange(480, 480)).toEqual({ start: 480, end: 495 });
    expect(dragRange(484, 486)).toEqual({ start: 480, end: 495 });
  });
  it('wird auf 0–24 Uhr begrenzt', () => {
    expect(dragRange(60, -100)).toEqual({ start: 0, end: 60 });
    expect(dragRange(22 * 60, 26 * 60)).toEqual({ start: 1320, end: 1440 });
    expect(dragRange(24 * 60, 24 * 60)).toEqual({ start: 1425, end: 1440 });
  });
  it('lange gedrückt, noch nicht gezogen: Vorschau mit 1 Stunde', () => {
    expect(dragRange(487, 490, false)).toEqual({ start: 480, end: 540 });
  });
});

describe('Popup', () => {
  it('Tipp außerhalb schließt nur, wenn Drücken und Loslassen auf dem Hintergrund lagen', () => {
    expect(closesOnBackdrop(true, true)).toBe(true);
    expect(closesOnBackdrop(false, true)).toBe(false); // im Popup gedrückt, außerhalb losgelassen
    expect(closesOnBackdrop(true, false)).toBe(false);
  });
  it('Popover neben dem Eintrag, sonst links, immer im Fenster', () => {
    const a = { left: 100, top: 200, right: 200, bottom: 260 };
    expect(popoverPos(a, 300, 200, 1200, 800)).toEqual({ left: 208, top: 200 });
    const b = { left: 900, top: 200, right: 1000, bottom: 260 };
    expect(popoverPos(b, 300, 200, 1200, 800)).toEqual({ left: 592, top: 200 });
    // unten am Fenster: nach oben verschoben
    expect(popoverPos({ ...a, top: 700, bottom: 760 }, 300, 200, 1200, 800).top).toBe(592);
    // zu schmal für beide Seiten: darunter
    expect(popoverPos({ left: 50, top: 100, right: 350, bottom: 150 }, 300, 200, 400, 800)).toEqual({ left: 50, top: 158 });
  });
});
