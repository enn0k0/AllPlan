import { CSSProperties, useEffect, useRef, useState } from 'react';
import { uid } from './time';
import { ColorProfile, Data, Settings, ThemeMode } from './types';
import {
  ACCENT_SWATCHES, accentOf, activeProfile, allProfiles, contrast, hexOr, isBuiltin, onAccent, paletteOf, THEMES,
} from './theme';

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

/** Vorschau eines Profils: Akzentpunkt und Palette. */
function Chips({ p, accent }: { p: Pick<ColorProfile, 'palette' | 'tint'>; accent: string }) {
  return (
    <span className="prof-chips" aria-hidden>
      <i className="prof-accent" style={{ background: accent }} />
      {p.palette.slice(0, 12).map((c, i) => <i key={i} style={{ background: c }} />)}
    </span>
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

const MAX_PALETTE = 12;

function ProfileEditor({ draft, isNew, onSave, onCancel }: {
  draft: ColorProfile; isNew: boolean; onSave: (p: ColorProfile) => void; onCancel: () => void;
}) {
  const [p, setP] = useState(draft);
  const set = (x: Partial<ColorProfile>) => setP(cur => ({ ...cur, ...x }));
  const setColor = (i: number, c: string) => setP(cur => ({ ...cur, palette: cur.palette.map((x, j) => (j === i ? c : x)) }));
  return (
    <form className="prof-edit" onSubmit={e => { e.preventDefault(); onSave({ ...p, name: p.name.trim() || 'Eigenes Profil' }); }}>
      <h4>{isNew ? 'Neues Farbprofil' : 'Farbprofil bearbeiten'}</h4>
      <label className="field"><span>Name</span>
        <input value={p.name} maxLength={40} onChange={e => set({ name: e.target.value })} placeholder="z. B. Meine Farben" autoFocus={isNew} />
      </label>
      <div className="field"><span>Akzentfarbe</span>
        <div className="swatch-row">
          <ColorInput value={p.accent} onChange={accent => set({ accent })} label="Akzentfarbe wählen" />
          {ACCENT_SWATCHES.map(c => (
            <button type="button" key={c} className={'swatch' + (c === p.accent ? ' on' : '')} style={{ background: c }}
              aria-label={`Akzentfarbe ${c}`} aria-pressed={c === p.accent} onClick={() => set({ accent: c })} />
          ))}
        </div>
        <ContrastNote accent={p.accent} />
      </div>
      <div className="field"><span>Eintragsfarben (für neue Ziele)</span>
        <div className="swatch-row">
          {p.palette.map((c, i) => <ColorInput key={i} className="dot" value={c} onChange={c2 => setColor(i, c2)} label={`Eintragsfarbe ${i + 1}`} />)}
        </div>
        <div className="row prof-pal-btns">
          {p.palette.length < MAX_PALETTE && <button type="button" onClick={() => set({ palette: [...p.palette, p.palette[p.palette.length - 1] ?? p.accent] })}>+ Farbe</button>}
          {p.palette.length > 1 && <button type="button" onClick={() => set({ palette: p.palette.slice(0, -1) })}>− Letzte</button>}
        </div>
      </div>
      <label className="abs-check">
        <input type="checkbox" checked={!!p.tint} onChange={e => set({ tint: e.target.checked ? p.accent : undefined })} />Hintergrund leicht tönen
      </label>
      {p.tint && <div className="swatch-row prof-tint"><ColorInput value={p.tint} onChange={tint => set({ tint })} label="Tönung" />
        <span className="muted small">Farbton für Hintergrund und Flächen (hell und dunkel)</span></div>}
      <div className="row">
        <button className="primary" type="submit">Speichern</button>
        <button type="button" onClick={onCancel}>Abbrechen</button>
      </div>
    </form>
  );
}

/** Einstellungen → Darstellung: Erscheinungsbild, Farbprofile, Akzentfarbe. */
export function AppearanceSettings({ settings: s, update }: { settings: Settings; update: Update }) {
  const set = (p: Partial<Settings>) => update(d => ({ ...d, settings: { ...d.settings, ...p } }));
  const profiles = allProfiles(s);
  const active = activeProfile(s);
  const accent = accentOf(s);
  const builtin = isBuiltin(active.id);
  const [edit, setEdit] = useState<{ p: ColorProfile; isNew: boolean } | null>(null);

  const choose = (id: string) => {
    // Profil wählen: dessen Akzentfarbe gilt wieder (eigene Akzentfarbe entfällt)
    update(d => { const { accent: _a, ...rest } = d.settings; return { ...d, settings: { ...rest, colorProfile: id } }; });
  };
  const copyOf = (name: string): ColorProfile => ({
    id: 'c-' + uid().replace(/[^\w-]/g, '').slice(0, 30),
    name, accent, palette: [...paletteOf(s)], ...(active.tint ? { tint: active.tint } : {}),
  });
  const saveProfile = (p: ColorProfile) => {
    update(d => {
      const list = d.settings.customProfiles ?? [];
      const customProfiles = list.some(x => x.id === p.id) ? list.map(x => (x.id === p.id ? p : x)) : [...list, p];
      const { accent: _a, ...rest } = d.settings;
      return { ...d, settings: { ...rest, customProfiles, colorProfile: p.id } };
    });
    setEdit(null);
  };
  const remove = () => {
    if (builtin || !confirm(`Farbprofil „${active.name}“ löschen?`)) return;
    update(d => ({
      ...d, settings: { ...d.settings, customProfiles: (d.settings.customProfiles ?? []).filter(x => x.id !== active.id), colorProfile: 'ozean' },
    }));
    setEdit(null);
  };
  // Akzentfarbe: bei eigenem Profil dort ändern, bei eingebautem als eigene Akzentfarbe darüberlegen
  const setAccent = (c: string) => {
    if (builtin) { set({ accent: c === active.accent ? undefined : c }); return; }
    update(d => ({
      ...d, settings: { ...d.settings, customProfiles: (d.settings.customProfiles ?? []).map(x => (x.id === active.id ? { ...x, accent: c } : x)) },
    }));
  };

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

      <div className="field"><span>Farbprofil</span>
        <ul className="profiles" role="radiogroup" aria-label="Farbprofil">
          {profiles.map(p => {
            const on = p.id === active.id;
            return (
              <li key={p.id}>
                <button type="button" role="radio" aria-checked={on} className={'prof' + (on ? ' on' : '')} onClick={() => choose(p.id)}
                  style={{ ['--pa' as string]: on ? accent : p.accent } as CSSProperties}>
                  <span className="prof-radio" aria-hidden />
                  <span className="prof-name">{p.name}{!isBuiltin(p.id) && <span className="muted small"> · eigenes</span>}</span>
                  <Chips p={p} accent={on ? accent : p.accent} />
                </button>
              </li>
            );
          })}
        </ul>
        {!edit && (
          <div className="row prof-actions">
            {builtin
              ? <button type="button" onClick={() => setEdit({ p: copyOf(`${active.name} (eigenes)`), isNew: true })}>+ Eigenes Profil daraus</button>
              : <>
                <button type="button" onClick={() => setEdit({ p: { ...active, accent }, isNew: false })}>Bearbeiten</button>
                <button type="button" onClick={() => setEdit({ p: copyOf(`${active.name} (Kopie)`), isNew: true })}>Duplizieren</button>
                <button type="button" className="danger" onClick={remove}>Löschen</button>
              </>}
          </div>
        )}
        {edit && <ProfileEditor key={edit.p.id} draft={edit.p} isNew={edit.isNew} onSave={saveProfile} onCancel={() => setEdit(null)} />}
      </div>

      {!edit && <div className="field"><span>Akzentfarbe</span>
        <div className="swatch-row">
          <ColorInput value={accent} onChange={setAccent} label="Eigene Akzentfarbe wählen" />
          {ACCENT_SWATCHES.map(c => (
            <button type="button" key={c} className={'swatch' + (c === accent ? ' on' : '')} style={{ background: c }}
              aria-label={`Akzentfarbe ${c}`} aria-pressed={c === accent} onClick={() => setAccent(c)} />
          ))}
        </div>
        {builtin && s.accent && <div className="row prof-reset"><button type="button" onClick={() => set({ accent: undefined })}>Farbe des Profils „{active.name}“</button></div>}
        {contrast(accent, onAccent(accent)) < 4.5 && <ContrastNote accent={accent} />}
      </div>}

      <label className="abs-check">
        <input type="checkbox" checked={!!s.remapColors} onChange={e => set({ remapColors: e.target.checked })} />Eintragsfarben an Profil anpassen
      </label>
      <p className="muted small">An: Ziele, deren Farbe aus einer Profil-Palette stammt, erscheinen in der passenden Farbe des aktiven
        Profils (gespeichert bleibt die Originalfarbe). Aus: jedes Ziel behält seine Farbe. Neue Ziele bekommen immer Farben des
        aktiven Profils; Apple-Kalenderfarben bleiben unverändert.</p>
    </>
  );
}
