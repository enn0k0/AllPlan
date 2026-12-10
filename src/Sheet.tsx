import { ReactNode, useEffect, useRef } from 'react';
import { CloseIcon } from './icons';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Zusatz unter dem Titel (z. B. Reiter) */
  head?: ReactNode;
}

/**
 * Sheet für Einstellungen und Verwaltung: auf dem Handy bildschirmfüllend, am Desktop als Seitenleiste rechts.
 * Schließt über das X, Escape und Tippen auf den abgedunkelten Hintergrund.
 */
export function Sheet({ title, onClose, children, head }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Escape gehört zuerst einem Dialog, der über dem Sheet liegt
      if (e.key === 'Escape' && !document.querySelector('.overlay')) onClose();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);

  return (
    <div className="msheet-backdrop" onClick={onClose}>
      <div ref={panel} className="msheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={e => e.stopPropagation()}>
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
