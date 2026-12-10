/**
 * Reine Logik für das Anlegen im Kalenderraster und für die Eintrags-Popups (ohne DOM, testbar).
 */
import { clamp, floor15, snap15 } from './dnd';

const DAY = 24 * 60;
/** Standarddauer beim Antippen einer freien Stelle */
export const DEFAULT_MIN = 60;

export interface Range { start: number; end: number }

/** Antippen einer freien Stelle: Beginn auf 15 min abgerundet, 1 Stunde lang (am Tagesende gekürzt). */
export function tapRange(min: number, dur = DEFAULT_MIN): Range {
  const start = clamp(floor15(min), 0, DAY - 15);
  return { start, end: Math.min(DAY, start + dur) };
}

/**
 * Drücken und Ziehen auf freier Fläche: `anchor` = Minute beim Drücken, `cur` = aktuelle Minute.
 * Der Ankerpunkt wird wie beim Antippen abgerundet, das gezogene Ende auf 15 min gerundet; nach oben
 * gezogen ist das Ende der Ankerpunkt. Mindestens 15 min, immer innerhalb 0–24 Uhr.
 * `moved` = false (lange gedrückt, noch nicht gezogen): Vorschau mit der Standarddauer.
 */
export function dragRange(anchor: number, cur: number, moved = true): Range {
  const a = clamp(floor15(anchor), 0, DAY - 15);
  if (!moved) return tapRange(a);
  const c = clamp(snap15(cur), 0, DAY);
  let start = Math.min(a, c), end = Math.max(a, c);
  if (end - start < 15) { start = a; end = a + 15; }
  return { start, end };
}

/**
 * Tippen außerhalb eines Popups schließt es nur, wenn Drücken UND Loslassen auf dem Hintergrund lagen
 * (z. B. Text im Popup markieren und außerhalb loslassen schließt nicht). Der Hintergrund liegt über dem
 * Kalender und fängt die ganze Geste ab – ein Eintrag darunter wird so nie mitgeöffnet.
 */
export const closesOnBackdrop = (downOnBackdrop: boolean, clickOnBackdrop: boolean) => downOnBackdrop && clickOnBackdrop;

export interface Rect { left: number; top: number; right: number; bottom: number }

/**
 * Position eines Popovers neben dem angetippten Eintrag (Desktop): bevorzugt rechts, sonst links,
 * sonst darunter; immer ganz im Fenster (Rand `m`).
 */
export function popoverPos(a: Rect, w: number, h: number, vw: number, vh: number, m = 8, gap = 8) {
  let left: number;
  if (a.right + gap + w <= vw - m) left = a.right + gap;
  else if (a.left - gap - w >= m) left = a.left - gap - w;
  else left = a.left;
  const top = a.right + gap + w <= vw - m || a.left - gap - w >= m ? a.top : a.bottom + gap;
  return {
    left: clamp(left, m, Math.max(m, vw - m - w)),
    top: clamp(top, m, Math.max(m, vh - m - h)),
  };
}
