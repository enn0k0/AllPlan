/**
 * Kleine Gestensteuerung für Ziehen per Pointer Events (Maus, Touch, Stift).
 *
 * - Maus: Ziehen beginnt, sobald sich der Zeiger mehr als MOVE_PX bewegt hat. Ohne Bewegung bleibt es ein Klick.
 * - Touch/Stift: Ziehen beginnt erst nach HOLD_MS Gedrückthalten. Bewegt sich der Finger vorher, ist es Scrollen
 *   und die Geste wird verworfen, damit das normale Scrollen funktioniert.
 * - Während des Ziehens scrollt die Seite automatisch, wenn der Zeiger nahe am oberen/unteren Rand ist.
 */
import type { PointerEvent as ReactPointerEvent } from 'react';

export const MOVE_PX = 4;
export const HOLD_MS = 300;
const TOUCH_SLOP = 8;
const EDGE = 48;

export interface GestureHandlers {
  /** Ziehen beginnt (Schwelle überschritten bzw. lange gedrückt). */
  onStart: () => void;
  /** Zeiger bewegt sich während des Ziehens (auch beim automatischen Scrollen). */
  onMove: (x: number, y: number) => void;
  /** Ziehen endet: commit = true beim Loslassen, false bei Abbruch (Escape, pointercancel). */
  onEnd: (commit: boolean) => void;
}

export function startGesture(e: ReactPointerEvent, h: GestureHandlers) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const id = e.pointerId;
  const touch = e.pointerType !== 'mouse';
  const x0 = e.clientX, y0 = e.clientY;
  let x = x0, y = y0;
  let active = false;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const activate = () => {
    active = true;
    h.onStart();
    if (touch) navigator.vibrate?.(10);
    raf = requestAnimationFrame(autoScroll);
  };
  // Scrollt der Kalender in einem eigenen Bereich (ganzer Tag 0–24 Uhr), dann diesen, sonst die Seite.
  const box = scrollParent(e.currentTarget as Element);
  const autoScroll = () => {
    if (!active) return;
    const r = box?.getBoundingClientRect();
    const top = Math.max(0, r?.top ?? 0), bottom = Math.min(window.innerHeight, r?.bottom ?? window.innerHeight);
    const dy = y < top + EDGE ? -10 : y > bottom - EDGE ? 10 : 0;
    if (dy) {
      const before = box ? box.scrollTop : window.scrollY;
      if (box) box.scrollBy(0, dy);
      let moved = box ? box.scrollTop !== before : false;
      if (!moved) { const w = window.scrollY; window.scrollBy(0, dy); moved = window.scrollY !== w; }
      if (moved) h.onMove(x, y);
    }
    raf = requestAnimationFrame(autoScroll);
  };
  const cleanup = () => {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key);
    document.removeEventListener('touchmove', blockScroll);
    window.removeEventListener('contextmenu', noMenu);
    document.body.classList.remove('dragging');
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    x = ev.clientX; y = ev.clientY;
    const dist = Math.hypot(x - x0, y - y0);
    if (!active) {
      if (touch) { if (dist > TOUCH_SLOP) cleanup(); }
      else if (dist > MOVE_PX) { activate(); document.body.classList.add('dragging'); h.onMove(x, y); }
      return;
    }
    h.onMove(x, y);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    cleanup();
    if (active) h.onEnd(true);
  };
  const cancel = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    cleanup();
    if (active) h.onEnd(false);
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    cleanup();
    if (active) h.onEnd(false);
  };
  // Nach dem Gedrückthalten das Scrollen der Seite unterbinden (geht nur mit nicht-passivem touchmove).
  const blockScroll = (ev: TouchEvent) => { if (active) ev.preventDefault(); };
  const noMenu = (ev: Event) => ev.preventDefault();

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key);
  if (touch) {
    document.addEventListener('touchmove', blockScroll, { passive: false });
    window.addEventListener('contextmenu', noMenu);
    timer = setTimeout(() => { activate(); document.body.classList.add('dragging'); }, HOLD_MS);
  }
}

/** Nächster senkrecht scrollbarer Vorfahre (overflow-y auto/scroll), sonst null (= die Seite). */
export function scrollParent(el: Element | null): HTMLElement | null {
  for (let p = el?.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export const snap15 = (m: number) => Math.round(m / 15) * 15;
export const floor15 = (m: number) => Math.floor(m / 15) * 15;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
