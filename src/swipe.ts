import { useRef } from 'react';

/**
 * Horizontales Wischen erkennen, ohne mit dem Ziehen von Blöcken zu kollidieren:
 * Ein Wisch muss sich sofort bewegen (innerhalb von 250 ms). Das Ziehen startet dagegen
 * erst nach 300 ms ruhigem Halten und wird so nie als Wisch gewertet.
 */
export function useSwipe(onSwipe: (dir: -1 | 1) => void, enabled: boolean) {
  const s = useRef<{ x: number; y: number; t: number; quick: boolean } | null>(null);
  if (!enabled) return {};
  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) { s.current = null; return; }
      const t = e.touches[0];
      s.current = { x: t.clientX, y: t.clientY, t: Date.now(), quick: false };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const c = s.current; if (!c) return;
      const t = e.touches[0];
      if (!c.quick && Math.hypot(t.clientX - c.x, t.clientY - c.y) > 10) {
        if (Date.now() - c.t < 250) c.quick = true; else s.current = null;
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const c = s.current; s.current = null;
      if (!c?.quick) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - c.x, dy = t.clientY - c.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1);
    },
  };
}
