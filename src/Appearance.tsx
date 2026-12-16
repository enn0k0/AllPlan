import { useEffect, useRef, useState } from 'react';
import { Data, Settings, ThemeMode } from './types';
import { accentOf, contrast, DEFAULT_ACCENT, hexOr, onAccent, THEMES } from './theme';

type Update = (fn: (d: Data) => Data) => void;

/**
 * Native Farbauswahl. Der Wert wird erst beim Schließen des Wählers übernommen (Ereignis „change“), nicht bei jeder
 * Bewegung – sonst landete jede Zwischenfarbe im Rückgängig-Verlauf und im Sync.
 */
export function ColorInput({ value, onChange, label, className }: { value: string; onChange: (c: string) => void; label: string; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const commit = () => { const c = hexOr(el.value); if (c) cb.current(c); };
    el.addEventListener('change', commit);
    return () => el.removeEventListener('change', commit);
  }, []);
  return (
    <input ref={ref} type="color" className={'color-in' + (className ? ' ' + className : '')} value={v} aria-label={label} title={label}
      onChange={e => setV(e.target.value)} />
  );
}

/** Kontrast des Knopftextes auf der Akzentfarbe (WCAG AA: 4,5:1). */
function ContrastNote({ accent }: { accent: string }) {
  const fg = onAccent(accent);
  const r = contrast(accent, fg);
  return (
    <p className={'small prof-contrast' + (r < 4.5 ? ' low' : '')}>
      <span className="prof-btn-sample" style={{ background: accent, color: fg }}>Aa</span>
      Kontrast {r.toFixed(1).replace('.', ',')}:1 {r >= 4.5 ? '– gut lesbar' : '– zu schwach für kleinen Text, lieber dunkler wählen'}
    </p>
  );
}

/** Einstellungen → Darstellung: Erscheinungsbild (Hell/Dunkel/Automatisch) und eine Akzentfarbe. */
export function AppearanceSettings({ settings: s, update }: { settings: Settings; update: Update }) {
  const set = (p: Partial<Settings>) => update(d => ({ ...d, settings: { ...d.settings, ...p } }));
  const accent = accentOf(s);
  return (
    <>
      <div className="field"><span>Erscheinungsbild</span>
        <div className="seg wide theme-seg" role="radiogroup" aria-label="Erscheinungsbild">
          {THEMES.map(([k, l]) => (
            <button type="button" key={k} role="radio" aria-checked={(s.theme ?? 'auto') === k} className={(s.theme ?? 'auto') === k ? 'on' : ''}
              onClick={() => set({ theme: k as ThemeMode })}>{k === 'auto' ? <>{l}<span className="muted-on"> (System)</span></> : l}</button>
          ))}
        </div>
      </div>

      <div className="field"><span>Akzentfarbe</span>
        <div className="swatch-row">
          <ColorInput className="accent-swatch" value={accent} label="Akzentfarbe wählen (antippen)"
            onChange={c => set({ accent: c === DEFAULT_ACCENT ? undefined : c })} />
          <span className="muted small">Antippen, um eine eigene Farbe zu wählen</span>
          {s.accent && <button type="button" className="link" onClick={() => set({ accent: undefined })}>Standard</button>}
        </div>
        {contrast(accent, onAccent(accent)) < 4.5 && <ContrastNote accent={accent} />}
      </div>
    </>
  );
}
