import { MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Data } from './types';

export const MAX_UNDO = 50;

/** Hängt einen Stand an den Verlauf an und behält höchstens `max` Einträge. */
export function pushHistory<T>(h: T[], item: T, max = MAX_UNDO): T[] {
  return [...h, item].slice(-max);
}

/** Liegt der Fokus in einem Eingabefeld? Dann gehört Strg+Z dem Feld. */
export function isTypingTarget(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

/**
 * Rückgängig-Verlauf: `update` merkt sich den vorherigen Stand (nur Nutzeränderungen,
 * nicht das automatische Neuplanen), `undo` stellt ihn wieder her und plant neu.
 * Strg/Cmd+Z löst `undo` aus, außer in Eingabefeldern.
 */
export function useUndo(dataRef: MutableRefObject<Data>, setData: (d: Data) => void, plan: (d: Data) => Data) {
  const hist = useRef<Data[]>([]);
  const [size, setSize] = useState(0);

  const update = useCallback((fn: (d: Data) => Data) => {
    const prev = dataRef.current;
    const changed = fn(prev);
    if (changed === prev) return;
    const next = plan(changed);
    hist.current = pushHistory(hist.current, prev);
    setSize(hist.current.length);
    dataRef.current = next;
    setData(next);
  }, [dataRef, setData, plan]);

  const undo = useCallback(() => {
    const h = hist.current;
    if (!h.length) return;
    const next = plan(h[h.length - 1]);
    hist.current = h.slice(0, -1);
    setSize(hist.current.length);
    dataRef.current = next;
    setData(next);
  }, [dataRef, setData, plan]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  return { update, undo, canUndo: size > 0 };
}
