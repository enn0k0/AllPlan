import { createElement, ReactNode, RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Dir, navAnim, neighbourDir, panes, settle, snapMs, targetOffset, WheelSwipe, wheelPx } from './carousel';

/** Dauer des Hereinschiebens nach Knopf/Tippen (ms) */
export const SLIDE_IN_MS = 250;
const EASE_OUT = 'cubic-bezier(.22,.61,.36,1)';

/** Bewegung reduzieren (Systemeinstellung): dann keine Animationen, der Inhalt wechselt sofort. */
export const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Seiten eines Karussells: aktuelle Seite plus vorige/nächste direkt links/rechts daneben (CSS: .car-*).
 * Alle drei liegen in derselben Gitterzelle (gleiche Höhe), die Nachbarn sind per transform um eine Breite
 * versetzt und `inert`. `render` sollte memoisierte Komponenten liefern: nach dem Einrasten bleiben die
 * DOM-Knoten (gleicher key) erhalten, nur der Versatz wechselt.
 */
export function CarouselPages({ cur, prev, next, render, fill }: {
  cur: string; prev: string; next: string; render: (key: string) => ReactNode; fill?: boolean;
}) {
  return createElement('div', { className: 'car-clip' + (fill ? ' fill' : '') },
    createElement('div', { className: 'car-track' }, panes(cur, prev, next).map(p =>
      createElement('div', { key: p.key, ...paneProps(p.off) }, render(p.key)))));
}

/** Attribute einer Karussellseite (auch für eigene Seitenaufbauten wie im Zeitraster). */
export const paneProps = (off: -1 | 0 | 1, className = '') => ({
  className: 'car-pane' + (className ? ` ${className}` : ''),
  'data-off': off,
  ...(off ? { 'aria-hidden': true, inert: '' } : {}),
});

interface CarouselOpts {
  /** Gestenbereich; enthält die Schienen (.car-track), die gemeinsam verschoben werden */
  root: RefObject<HTMLElement>;
  /** Seite wechseln (wird nach dem Einrasten synchron gerendert) */
  onStep: (dir: Dir) => void;
  /** Wischen mit dem Finger */
  touch: boolean;
  /** Trackpad (waagerechtes Wheel) */
  wheel: boolean;
  /** aktuelle Seite und ihre Nachbarn – erkennt Wechsel per Knopf (Nachbar = ganz hereinschieben) */
  navKey: string;
  prevKey: string;
  nextKey: string;
  /** anderer Wert (z. B. Ansicht gewechselt) = einblenden statt schieben */
  group?: string;
}

interface Touch { x: number; y: number; t: number; axis: 'x' | 'none' | null; dx: number; base: number; lastX: number; lastT: number; v: number }

/**
 * Wisch-Karussell: Finger (touch) und Trackpad (wheel) verschieben die Schienen per transform (nur GPU, kein
 * Rendern während der Geste). Nach dem Loslassen rastet die Nachbarseite ein; erst dann wird `onStep` synchron
 * gerendert und die Schiene im selben Frame wieder auf 0 gesetzt – die Nachbarseite ist jetzt die aktuelle,
 * also ohne Sprung und ohne leeres Bild.
 *
 * Fingerwisch vs. Ziehen von Blöcken: ein Wisch muss sich sofort bewegen (innerhalb von 250 ms); das Ziehen
 * startet erst nach 300 ms ruhigem Halten (dnd.ts) und wird so nie als Wisch gewertet. Der Gestenbereich
 * sollte `touch-action: pan-y` haben, damit nur senkrecht nativ gescrollt wird.
 */
export function useCarousel(o: CarouselOpts) {
  const opts = useRef(o);
  opts.current = o;
  const st = useRef({
    touch: null as Touch | null,
    wheel: new WheelSwipe(),
    idle: 0 as ReturnType<typeof setTimeout> | 0,
    anims: [] as Animation[],
    /** laufender Seitenwechsel: sofort abschließen (neue Geste während der Animation) */
    complete: null as (() => void) | null,
    /** Seitenwechsel kommt vom eigenen Wisch: Wechsel-Animation in useLayoutEffect auslassen */
    own: false,
  });

  const tracks = () => Array.from(opts.current.root.current?.querySelectorAll<HTMLElement>('.car-track') ?? []);
  const width = (ts = tracks()) => ts[0]?.offsetWidth || opts.current.root.current?.clientWidth || window.innerWidth;
  const setOffset = (px: number, ts = tracks()) => {
    const v = px ? `translate3d(${px}px,0,0)` : '';
    for (const t of ts) t.style.transform = v;
  };
  const stopAnims = () => {
    const s = st.current;
    s.anims.forEach(a => a.cancel());
    s.anims = [];
  };
  /** aktuelle Verschiebung (auch mitten in einer Animation) */
  const currentOffset = (ts = tracks()) => {
    const t = ts[0];
    if (!t || typeof DOMMatrixReadOnly === 'undefined') return 0;
    const m = getComputedStyle(t).transform;
    return m && m !== 'none' ? new DOMMatrixReadOnly(m).m41 : 0;
  };
  /** Schienen von `from` nach `to` bewegen; danach `done` (bei reduzierter Bewegung sofort). */
  const animate = (from: number, to: number, ms: number, done?: () => void) => {
    stopAnims();
    const ts = tracks();
    setOffset(to, ts);
    if (!ms || reducedMotion() || !ts.length || typeof ts[0].animate !== 'function') { done?.(); return; }
    const s = st.current;
    s.anims = ts.map(t => t.animate([{ transform: `translate3d(${from}px,0,0)` }, { transform: `translate3d(${to}px,0,0)` }],
      { duration: ms, easing: EASE_OUT }));
    if (done) s.anims[0].onfinish = done;
  };
  const snapBack = (from: number) => animate(from, 0, snapMs(from, 0, width()));
  /** Seitenwechsel: Nachbarseite einrasten lassen, dann umschalten und Schiene zurücksetzen (alles im selben Frame). */
  const commit = (dir: Dir, from: number, v = 0) => {
    const s = st.current;
    s.complete?.();
    const w = width();
    const to = targetOffset(dir, w);
    const complete = () => {
      if (s.complete !== complete) return;
      s.complete = null;
      s.own = true;
      try { flushSync(() => opts.current.onStep(dir)); } finally { s.own = false; }
      stopAnims();
      setOffset(0);
    };
    s.complete = complete;
    animate(from, to, snapMs(from, to, w, v), complete);
  };

  // Wechsel per Knopf, Tippen, „Heute“ oder einer anderen Ansicht: Nachbarseite ganz hereinschieben, sonst einblenden
  const last = useRef({ navKey: o.navKey, prev: o.prevKey, next: o.nextKey, group: o.group });
  useLayoutEffect(() => {
    const p = last.current;
    last.current = { navKey: o.navKey, prev: o.prevKey, next: o.nextKey, group: o.group };
    // gleicher Stand (z. B. „Heute“ auf heute): keine Animation, laufende Bewegungen nicht stören
    const kind = navAnim(p, o.navKey, o.group);
    if (kind === 'none') return;
    const s = st.current;
    if (s.own) return;
    s.complete = null;
    stopAnims();
    const ts = tracks();
    setOffset(0, ts);
    const root = o.root.current;
    if (!root || reducedMotion() || typeof root.animate !== 'function') return;
    if (kind === 'fade') {
      root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
      return;
    }
    const dir = kind === 'slide' ? neighbourDir(o.navKey, p) : 0;
    const w = width(ts);
    if (dir) { animate(dir * w, 0, SLIDE_IN_MS); return; }
    // weiter Sprung: nur ein Stück in Richtung der Zeit schieben und einblenden
    const d = o.navKey > p.navKey ? 1 : -1;
    s.anims = ts.map(t => t.animate([{ transform: `translate3d(${d * Math.min(120, w * 0.3)}px,0,0)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: SLIDE_IN_MS, easing: EASE_OUT }));
  }, [o.navKey, o.group]); // eslint-disable-line react-hooks/exhaustive-deps

  // Trackpad: waagerechtes Wischen (nicht-passiver Listener, damit der Browser nicht zusätzlich scrollt/zurückblättert)
  useEffect(() => {
    const root = o.root.current;
    if (!o.wheel || !root) return;
    const s = st.current;
    const blocked = (target: EventTarget | null) => () => {
      // Ein waagerecht scrollbarer Bereich (z. B. zu breite Woche) bekommt das Wischen selbst
      for (let el = target instanceof Element ? target : null; el; el = el === root ? null : el.parentElement) {
        const ox = getComputedStyle(el).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 1) return true;
      }
      return false;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // Zoomen (Pinch)
      const w = width();
      const a = s.wheel.push(wheelPx(e.deltaX, e.deltaMode, w), wheelPx(e.deltaY, e.deltaMode, w), e.timeStamp, w, blocked(e.target));
      clearTimeout(s.idle);
      s.idle = setTimeout(() => { const back = s.wheel.end(); if (back !== null) snapBack(currentOffset()); }, s.wheel.idleMs + 20);
      if (a.type === 'pass') return;
      e.preventDefault();
      if (a.type === 'move') {
        if (s.complete) return;
        stopAnims();
        setOffset(a.offset);
      } else if (a.type === 'commit') commit(a.dir, a.offset);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => { root.removeEventListener('wheel', onWheel); clearTimeout(s.idle); s.wheel.reset(); };
  }, [o.wheel, o.root]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!o.touch) return {};
  const s = st.current;
  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) { if (s.touch?.axis === 'x') snapBack(currentOffset()); s.touch = null; return; }
      // neue Berührung während des Einrastens: Wechsel sofort abschließen
      s.complete?.();
      const t = e.touches[0];
      const now = performance.now();
      s.touch = { x: t.clientX, y: t.clientY, t: now, axis: null, dx: 0, base: 0, lastX: t.clientX, lastT: now, v: 0 };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const c = s.touch; if (!c || c.axis === 'none') return;
      if (e.touches.length !== 1) { s.touch = null; snapBack(currentOffset()); return; }
      const t = e.touches[0];
      const dx = t.clientX - c.x, dy = t.clientY - c.y;
      if (!c.axis) {
        if (Math.hypot(dx, dy) <= 10) return;
        // Nur schnelle, überwiegend waagerechte Bewegungen sind ein Wisch (sonst Scrollen oder Ziehen)
        c.axis = performance.now() - c.t < 250 && Math.abs(dx) > 1.2 * Math.abs(dy) ? 'x' : 'none';
        if (c.axis === 'none') return;
        // ein zurückfedernder Inhalt wird dort aufgefangen, wo er gerade ist
        c.base = currentOffset();
        stopAnims();
      }
      const now = performance.now();
      if (now > c.lastT) c.v = (t.clientX - c.lastX) / (now - c.lastT);
      c.lastX = t.clientX; c.lastT = now; c.dx = dx;
      const w = width();
      setOffset(Math.max(-w, Math.min(w, c.base + dx)));
    },
    onTouchEnd: () => {
      const c = s.touch; s.touch = null;
      if (!c || c.axis !== 'x') return;
      const off = currentOffset();
      const dir = settle(off, c.v, width());
      if (dir) commit(dir, off, c.v); else snapBack(off);
    },
    onTouchCancel: () => {
      const c = s.touch; s.touch = null;
      if (c?.axis === 'x') snapBack(currentOffset());
    },
  };
}
