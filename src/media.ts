import { useEffect, useState } from 'react';

/** Handy quer: niedriger Bildschirm im Querformat mit Touch (nicht ein flaches Desktop-Fenster). */
export const PHONE_LANDSCAPE = '(orientation: landscape) and (max-height: 500px) and (pointer: coarse)';

/** Breiter Bildschirm (Mac, Desktop, Tablet): ab 700 px – dieselbe Grenze wie defaultView() in DayView.tsx. */
export const WIDE = '(min-width: 700px)';

/** System im Dunkelmodus (Erscheinungsbild „Automatisch“). */
export const SYSTEM_DARK = '(prefers-color-scheme: dark)';

const match = (q: string) => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches;

/** true, solange die Media Query zutrifft (reagiert auf Drehen und Größenänderung). */
export function useMedia(query: string) {
  const [on, setOn] = useState(() => match(query));
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [query]);
  return on;
}
