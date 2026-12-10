import { RefObject, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

/** Dauer der Schiebe-Animationen (ms): Hinausschieben nach dem Loslassen bzw. Hereinschieben des neuen Inhalts */
export const SLIDE_OUT_MS = 150;
export const SLIDE_IN_MS = 250;
const EASE_OUT = 'cubic-bezier(.22,.61,.36,1)';

/** Bewegung reduzieren (Systemeinstellung): dann keine Animationen, der Inhalt wechselt sofort. */
export const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const canAnimate = (el: HTMLElement | null): el is HTMLElement => !!el && typeof el.animate === 'function' && !reducedMotion();

/** Laufende Animationen und eine gesetzte Verschiebung entfernen. */
function reset(el: HTMLElement) {
  el.getAnimations?.().forEach(a => a.cancel());
  el.style.transform = '';
  el.style.transition = '';
}

/** Elemente, die gerade per Wischen hinausgeschoben wurden: der neue Inhalt kommt dann von ganz außen herein. */
const swipedOut = new WeakSet<HTMLElement>();

/**
 * Horizontales Wischen erkennen, ohne mit dem Ziehen von Blöcken zu kollidieren:
 * Ein Wisch muss sich sofort bewegen (innerhalb von 250 ms). Das Ziehen startet dagegen
 * erst nach 300 ms ruhigem Halten und wird so nie als Wisch gewertet.
 *
 * Mit `pane` folgt dieses Element dem Finger (transform, GPU) und wird nach dem Loslassen hinausgeschoben
 * (dann erst `onSwipe`) oder federt zurück, wenn der Wisch zu kurz war. Das Hereinschieben des neuen Inhalts
 * übernimmt `useSlideIn`. Das Element sollte `touch-action: pan-y` haben, damit nur senkrecht nativ gescrollt wird.
 */
export function useSwipe(onSwipe: (dir: -1 | 1) => void, enabled: boolean, pane?: RefObject<HTMLElement>) {
  const s = useRef<{ x: number; y: number; t: number; axis: 'x' | 'none' | null; dx: number; lastX: number; lastT: number; v: number } | null>(null);
  if (!enabled) return {};
  const el = () => (canAnimate(pane?.current ?? null) ? pane!.current : null);
  const snapBack = () => {
    const p = pane?.current;
    if (!p || !p.style.transform) return;
    if (!canAnimate(p)) { reset(p); return; }
    const from = p.style.transform;
    p.style.transform = '';
    p.animate([{ transform: from }, { transform: 'translateX(0)' }], { duration: 200, easing: EASE_OUT });
  };
  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) { s.current = null; snapBack(); return; }
      const t = e.touches[0];
      const now = performance.now();
      s.current = { x: t.clientX, y: t.clientY, t: now, axis: null, dx: 0, lastX: t.clientX, lastT: now, v: 0 };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const c = s.current; if (!c || c.axis === 'none') return;
      if (e.touches.length !== 1) { s.current = null; snapBack(); return; }
      const t = e.touches[0];
      const dx = t.clientX - c.x, dy = t.clientY - c.y;
      if (!c.axis) {
        if (Math.hypot(dx, dy) <= 10) return;
        // Nur schnelle, überwiegend waagerechte Bewegungen sind ein Wisch (sonst Scrollen oder Ziehen)
        c.axis = performance.now() - c.t < 250 && Math.abs(dx) > 1.2 * Math.abs(dy) ? 'x' : 'none';
        if (c.axis === 'none') return;
        const p = el();
        if (p) { p.getAnimations().forEach(a => a.cancel()); }
      }
      const now = performance.now();
      if (now > c.lastT) c.v = (t.clientX - c.lastX) / (now - c.lastT);
      c.lastX = t.clientX; c.lastT = now; c.dx = dx;
      const p = el();
      if (p) p.style.transform = `translateX(${dx}px)`;
    },
    onTouchEnd: () => {
      const c = s.current; s.current = null;
      if (!c || c.axis !== 'x') return;
      const p = el();
      const w = p?.getBoundingClientRect().width || window.innerWidth;
      // weit genug gezogen oder kurz und schnell geschnippt (in Zugrichtung)
      const flick = Math.abs(c.v) > 0.45 && Math.sign(c.v) === Math.sign(c.dx) && Math.abs(c.dx) > 30;
      if (!(Math.abs(c.dx) > Math.min(90, w * 0.22) || flick)) { snapBack(); return; }
      const dir: -1 | 1 = c.dx < 0 ? 1 : -1;
      if (!p) { if (pane?.current) reset(pane.current); onSwipe(dir); return; }
      const from = p.style.transform;
      p.style.transform = '';
      const a = p.animate([{ transform: from }, { transform: `translateX(${-dir * w}px)` }], { duration: SLIDE_OUT_MS, easing: EASE_OUT, fill: 'forwards' });
      a.onfinish = () => {
        swipedOut.add(p);
        // sofort rendern, damit useSlideIn den neuen Inhalt noch in diesem Frame hereinschiebt
        flushSync(() => onSwipe(dir));
        // Kein neuer Inhalt (useSlideIn lief nicht)? Dann wieder herholen statt leer stehen zu lassen.
        requestAnimationFrame(() => { if (swipedOut.has(p)) { swipedOut.delete(p); reset(p); } });
      };
    },
    onTouchCancel: () => { s.current = null; snapBack(); },
  };
}

/**
 * Neuen Inhalt hereinschieben, wenn sich `key` ändert. `order` bestimmt die Richtung (größer = von rechts),
 * `group` wechselt (z. B. andere Ansicht) = kurz einblenden statt schieben. Nach einem Wisch kommt der Inhalt
 * von ganz außen, sonst (Knopf, Tippen) nur ein Stück mit Einblenden. `full`: immer von ganz außen.
 */
export function useSlideIn(ref: RefObject<HTMLElement>, key: string, order: string, group = '', full = false) {
  const prev = useRef({ key, order, group });
  useLayoutEffect(() => {
    const p = prev.current;
    prev.current = { key, order, group };
    const el = ref.current;
    if (!el || p.key === key) return;
    const swiped = swipedOut.delete(el);
    reset(el);
    if (!canAnimate(el)) return;
    if (p.group !== group) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
      return;
    }
    const dir = order > p.order ? 1 : -1;
    const w = el.getBoundingClientRect().width || window.innerWidth;
    if (swiped || full) {
      el.animate([{ transform: `translateX(${dir * w}px)` }, { transform: 'translateX(0)' }], { duration: SLIDE_IN_MS, easing: EASE_OUT });
    } else {
      el.animate([{ transform: `translateX(${dir * Math.min(120, w * 0.3)}px)`, opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }],
        { duration: SLIDE_IN_MS, easing: EASE_OUT });
    }
  }, [ref, key, order, group, full]);
}
