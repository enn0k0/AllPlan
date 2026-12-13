import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { CloseIcon } from './icons';
import { reducedMotion } from './swipe';

/** Dauer der Schließen-Animation (ms; passend zu .msheet.closing in styles.css) */
const CLOSE_MS = 180;

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Zusatz unter dem Titel (z. B. Reiter) */
  head?: ReactNode;
  /** Zusätzliche Klasse am Sheet (z. B. breiter für Projekte) */
  className?: string;
}

/**
 * Sheet für Einstellungen und Verwaltung: auf dem Handy bildschirmfüllend, am Desktop als Seitenleiste rechts.
 * Schließt über das X, Escape und Tippen auf den abgedunkelten Hintergrund.
 */
export function Sheet({ title, onClose: close, children, head, className }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  // Schließen: erst hinausgleiten (Handy nach unten, Desktop nach rechts), dann wirklich schließen
  const [closing, setClosing] = useState(false);
  const onClose = useCallback(() => {
    if (reducedMotion()) { close(); return; }
    setClosing(true);
  }, [close]);
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(close, CLOSE_MS);
    return () => clearTimeout(t);
  }, [closing, close]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Escape gehört zuerst einem Dialog, der über dem Sheet liegt (er setzt ggf. defaultPrevented)
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.overlay')) onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);

  return (
    <div className={'msheet-backdrop' + (closing ? ' closing' : '')} onClick={onClose}>
      <div ref={panel} className={'msheet' + (className ? ` ${className}` : '')} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={e => e.stopPropagation()}>
        <div className="msheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen" title="Schließen (Esc)"><CloseIcon /></button>
        </div>
        {head}
        <div className="msheet-body">{children}</div>
      </div>
    </div>
  );
}
