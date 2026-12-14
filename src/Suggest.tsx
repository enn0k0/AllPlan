/**
 * Eingabefeld mit Vorschlagsliste (wie „Vorschläge“ in Apple Kalender), Logik in suggest.ts.
 * Die Liste steht im Fluss direkt unter dem Feld (nicht schwebend): so wird sie in Popups und auf dem iPhone über
 * der Tastatur nie abgeschnitten, sondern schiebt den Rest nach unten. Tastatur: ↑/↓ wählen, Enter übernimmt,
 * Esc schließt nur die Liste (nicht das Popup). Antippen übernimmt, ohne dass das Feld den Fokus verliert.
 * Nach dem Übernehmen bleibt die Liste zu, bis wieder getippt wird.
 */
import { InputHTMLAttributes, KeyboardEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Suggestion } from './suggest';

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list'>;

interface Props extends InputProps {
  label?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  /** Vorschläge zum aktuellen Text (vom Aufrufer berechnet, z. B. suggestTitles). */
  suggestions: (q: string) => Suggestion[];
  onPick: (s: Suggestion) => void;
  /** Überschrift der Liste (Standard „Vorschläge“). */
  heading?: string;
}

const KIND_LABEL: Record<Suggestion['kind'], string> = {
  event: 'Termin', external: 'Apple', window: 'Zeitfenster', task: 'Aufgabe', goal: 'Ziel', project: 'Projekt', place: 'Ort',
};

export function SuggestField({ label, value, onChange, suggestions, onPick, heading = 'Vorschläge', className, ...rest }: Props) {
  const [active, setActive] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hi, setHi] = useState(-1);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(blurTimer.current), []);
  const list = active && focused ? suggestions(value) : [];
  const open = list.length > 0;
  const cur = hi < list.length ? hi : -1;

  const pick = (s: Suggestion) => {
    setActive(false);
    setHi(-1);
    onPick(s);
    input.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((cur + 1) % list.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(cur <= 0 ? list.length - 1 : cur - 1); }
    else if (e.key === 'Enter' && cur >= 0) { e.preventDefault(); pick(list[cur]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setActive(false); setHi(-1); }
  };

  const field = (
    <input
      {...rest}
      ref={input}
      value={value}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls={open ? `${id}-list` : undefined}
      aria-activedescendant={cur >= 0 ? `${id}-o${cur}` : undefined}
      autoComplete="off"
      autoCorrect="off"
      onChange={e => { onChange(e.target.value); setActive(true); setHi(-1); }}
      onKeyDown={onKeyDown}
      onFocus={() => { clearTimeout(blurTimer.current); setFocused(true); }}
      // Kurz warten: ein Tipp auf einen Vorschlag soll noch ankommen
      onBlur={() => { blurTimer.current = setTimeout(() => setFocused(false), 150); }}
    />
  );
  return (
    <div className={'suggest' + (className ? ` ${className}` : '')}>
      {label ? <label className="field"><span>{label}</span>{field}</label> : field}
      {open && <div id={`${id}-list`} role="listbox" aria-label={heading} className="suggest-list">
        <div className="suggest-head" aria-hidden>{heading}</div>
        {list.map((s, i) => (
          <div key={s.key} id={`${id}-o${i}`} role="option" aria-selected={i === cur} className={'suggest-opt' + (i === cur ? ' on' : '')}
            style={{ ['--c' as string]: s.color }}
            // Fokus im Feld lassen (Tastatur auf dem iPhone bleibt offen)
            onMouseDown={e => e.preventDefault()}
            onPointerDown={e => { if (e.pointerType === 'mouse') e.preventDefault(); }}
            onMouseEnter={() => setHi(i)}
            onClick={() => pick(s)}>
            <i className="suggest-dot" aria-hidden />
            <span className="suggest-text">
              <b>{s.title}</b>
              <span className="suggest-hint">{s.hint || KIND_LABEL[s.kind]}</span>
            </span>
            {s.kind === 'external' && <span className="suggest-tag" title="aus Apple Kalender">Apple</span>}
          </div>
        ))}
      </div>}
    </div>
  );
}
