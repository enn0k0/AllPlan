import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { formatDuration, parseDuration, type DurationUnit } from './duration';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  unit: DurationUnit;
  /** Wert in der Einheit des Feldes (Minuten bzw. Stunden); null/undefined = leer. */
  value: number | null | undefined;
  /** Neuer Wert in der Einheit des Feldes; null = Feld geleert. Kommt bei jeder lesbaren Eingabe. */
  onValue: (v: number | null) => void;
};

/**
 * Textfeld für Dauern: versteht „90“, „1,5“, „1.5“, „1:30“, „1h30“, „45 min“ … (siehe duration.ts).
 * Während getippt wird bleibt der Text stehen; lesbare Eingaben werden sofort übernommen, beim Verlassen wird der
 * Text auf den übernommenen Wert gesetzt (Unlesbares springt also zurück).
 */
export function DurationInput({ unit, value, onValue, onBlur, onFocus, onKeyDown, ...rest }: Props) {
  const toMin = (v: number | null | undefined) => (v == null ? null : unit === 'h' ? v * 60 : v);
  const shown = formatDuration(toMin(value), unit);
  const [text, setText] = useState(shown);
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setText(shown); }, [shown]);
  return (
    <input {...rest} type="text" inputMode="text" autoComplete="off" autoCorrect="off" spellCheck={false}
      value={text}
      title={rest.title ?? (unit === 'min' ? 'z. B. 90, 1,5 oder 1:30' : 'z. B. 6, 1,5 oder 1:30')}
      onFocus={e => { editing.current = true; onFocus?.(e); }}
      onChange={e => {
        const t = e.target.value;
        setText(t);
        if (!t.trim()) { onValue(null); return; }
        const m = parseDuration(t, unit);
        if (m != null) onValue(unit === 'h' ? m / 60 : m);
      }}
      onBlur={e => { editing.current = false; setText(shown); onBlur?.(e); }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); onKeyDown?.(e); }} />
  );
}
