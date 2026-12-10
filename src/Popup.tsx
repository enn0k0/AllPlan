import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { closesOnBackdrop, popoverPos, Rect } from './gridCreate';

interface Props {
  onClose: () => void;
  /** Rechteck des angetippten Eintrags: auf breiten Bildschirmen erscheint das Popup daneben */
  anchor?: Rect | null;
  label: string;
  className?: string;
  /** Mittig statt als Blatt am unteren Rand (Handy) – z. B. Anlegen mit Tastatur */
  center?: boolean;
  children: ReactNode;
}

const WIDE = '(min-width: 700px)';

/**
 * Gemeinsames Popup für alle Eintrags-Dialoge: kleines X oben rechts, Escape und Tippen außerhalb schließen.
 * Der Hintergrund liegt über dem ganzen Kalender und fängt die komplette Geste (pointerdown/-up/click) ab:
 * Ein Tipp außerhalb schließt nur – er öffnet weder einen anderen Eintrag noch den Anlegen-Dialog.
 * Handy: Karte als Blatt am unteren Rand; Desktop: neben dem Eintrag (ohne Anker mittig).
 */
export function Popup({ onClose, anchor, label, className = '', center = false, children }: Props) {
  const card = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const wide = typeof window !== 'undefined' && !!window.matchMedia?.(WIDE).matches;
  const anchored = !!anchor && wide;

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  useLayoutEffect(() => {
    const el = card.current;
    if (!anchored || !el || !anchor) { setPos(null); return; }
    // Neu ausrichten, wenn der Inhalt wächst (z. B. „Details“ aufgeklappt)
    const place = () => setPos(popoverPos(anchor, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight));
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchored, anchor?.left, anchor?.top]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={'overlay popup-backdrop' + (anchored ? ' anchored' : '') + (center ? '' : ' sheet')}
      onPointerDown={e => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={e => {
        const outside = closesOnBackdrop(downOnBackdrop.current, e.target === e.currentTarget);
        downOnBackdrop.current = false;
        if (outside) onClose();
      }}>
      <div ref={card} role="dialog" aria-modal="true" aria-label={label} className={'dialog popup ' + className}
        style={anchored ? { position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : 'hidden' } : undefined}>
        <button type="button" className="popup-x" aria-label="Schließen" title="Schließen (Esc)" onClick={onClose}>×</button>
        {children}
      </div>
    </div>
  );
}
