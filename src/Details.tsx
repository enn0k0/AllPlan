import { ReactNode } from 'react';
import { ALARM_OPTIONS, alarmLabel, alarmsText } from './extras';
import { CalendarExtras, Place } from './types';
import { PlaceField } from './PlacesUI';
import type { SuggestIndex } from './suggest';

/**
 * Mehrfachauswahl für Erinnerungen. undefined = nicht gesetzt (Beschriftung `unsetLabel`, z. B. „Standard“),
 * [] = ausdrücklich keine, sonst die gewählten Minuten vor Beginn.
 */
export function AlarmPicker({ value, onChange, unsetLabel }: { value: number[] | undefined; onChange: (v: number[] | undefined) => void; unsetLabel?: string }) {
  const toggle = (m: number) => {
    const cur = value ?? [];
    onChange(cur.includes(m) ? cur.filter(x => x !== m) : [...cur, m].sort((a, b) => a - b));
  };
  return (
    <div className="days alarms" role="group" aria-label="Erinnerungen">
      {unsetLabel && <button type="button" className={value === undefined ? 'on' : ''} aria-pressed={value === undefined} onClick={() => onChange(undefined)}>{unsetLabel}</button>}
      <button type="button" className={value?.length === 0 ? 'on' : ''} aria-pressed={value?.length === 0} onClick={() => onChange([])}>keine</button>
      {ALARM_OPTIONS.map(m => (
        <button type="button" key={m} className={value?.includes(m) ? 'on' : ''} aria-pressed={!!value?.includes(m)} onClick={() => toggle(m)}>{alarmLabel(m)}</button>
      ))}
    </div>
  );
}

const F = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field"><span>{label}</span>{children}</label>
);

/** Kurzfassung für die Kopfzeile des eingeklappten Abschnitts. */
function summary(x: CalendarExtras, places?: Place[]) {
  const parts: string[] = [];
  const p = x.placeId ? places?.find(y => y.id === x.placeId) : undefined;
  if (p) parts.push(`📍 ${p.name}`);
  else if (x.location?.trim()) parts.push(`📍 ${x.location.trim()}`);
  if (x.notes?.trim()) parts.push('Notiz');
  if (x.url?.trim()) parts.push('Link');
  if (x.alarms !== undefined) parts.push(`🔔 ${alarmsText(x.alarms)}`);
  return parts.join(' · ');
}

/**
 * Einklappbarer Abschnitt „Details“ (Ort, Notiz, Link, Erinnerungen) für Termine, Ziele und Aufgaben.
 * Leere Texte werden beim Speichern entfernt (cleanExtras); Erinnerungen „Standard“ = settings.defaultAlarms.
 */
export function DetailsSection({ value, onChange, apple = true, places, suggest }: {
  value: CalendarExtras; onChange: (p: CalendarExtras) => void; apple?: boolean;
  /** Ortsvorschläge beim Tippen (Orte und früher verwendete Ortsangaben), siehe suggest.ts */
  suggest?: SuggestIndex;
  /** Orte zur Auswahl (Ort-Chips statt nur freiem Text) */
  places?: Place[];
}) {
  const s = summary(value, places);
  return (
    <details className="extras">
      <summary>Details{s && <span className="muted small"> · {s}</span>}</summary>
      {places
        ? <PlaceField places={places} value={value} onChange={onChange} suggest={suggest} />
        : <F label="Ort"><input value={value.location ?? ''} onChange={e => onChange({ location: e.target.value })} placeholder="z. B. Fitnessstudio" /></F>}
      <F label="Notiz"><textarea rows={3} value={value.notes ?? ''} onChange={e => onChange({ notes: e.target.value })} /></F>
      <F label="Link"><input type="url" inputMode="url" value={value.url ?? ''} onChange={e => onChange({ url: e.target.value })} placeholder="https://…" /></F>
      <F label="Erinnerungen (vorher)"><AlarmPicker value={value.alarms} onChange={alarms => onChange({ alarms })} unsetLabel="Standard" /></F>
      <p className="muted small">„Standard“ nutzt die Standard-Erinnerung aus den Einstellungen.{apple && ' Ort, Notiz, Link und Erinnerungen werden mit den geplanten Blöcken auch nach Apple Kalender übertragen.'}</p>
    </details>
  );
}

/**
 * Block-Felder („nur dieser Termin“): überschreiben die Werte des Ziels bzw. der Aufgabe. Ein leeres Feld heißt
 * ausdrücklich „nichts“; „↺“ entfernt die Überschreibung wieder (dann gilt die Quelle).
 */
export function BlockExtrasForm({ value, inherited, onChange }: { value: CalendarExtras; inherited: CalendarExtras; onChange: (p: CalendarExtras) => void }) {
  const reset = (f: keyof CalendarExtras) =>
    value[f] !== undefined && <button type="button" className="link reset" title="Wert des Ziels bzw. der Aufgabe verwenden" onClick={() => onChange({ [f]: undefined })}>↺</button>;
  const text = (f: 'location' | 'notes' | 'url', label: string, multi = false) => {
    const props = {
      value: value[f] ?? '',
      placeholder: value[f] === undefined ? inherited[f] ?? '' : '',
      onChange: (e: { target: { value: string } }) => onChange({ [f]: e.target.value }),
    };
    return (
      <F label={`${label}${value[f] === '' ? ' (ausdrücklich leer)' : ''}`}>
        <span className="with-reset">{multi ? <textarea rows={2} {...props} /> : <input type={f === 'url' ? 'url' : 'text'} {...props} />}{reset(f)}</span>
      </F>
    );
  };
  return (
    <details className="extras" open={['location', 'notes', 'url', 'alarms'].some(f => value[f as keyof CalendarExtras] !== undefined)}>
      <summary>Details <span className="muted small">– nur dieser Termin</span></summary>
      {text('location', 'Ort')}
      {text('notes', 'Notiz', true)}
      {text('url', 'Link')}
      <F label={`Erinnerungen${value.alarms === undefined ? ` (wie Ziel/Aufgabe: ${alarmsText(inherited.alarms)})` : ''}`}>
        <AlarmPicker value={value.alarms} onChange={alarms => onChange({ alarms })} unsetLabel="wie Ziel/Aufgabe" />
      </F>
      <p className="muted small">Gilt nur für diesen Termin; Ziel bzw. Aufgabe bleiben unverändert. Leer lassen heißt „nichts“, ↺ übernimmt wieder den Wert des Ziels bzw. der Aufgabe.</p>
    </details>
  );
}

/** Nur http(s)-Links werden klickbar (Daten können aus Apple Kalender stammen). */
export const safeUrl = (u: string) => (/^https?:\/\//i.test(u.trim()) ? u.trim() : undefined);

/** Nur lesbare Anzeige von Ort, Notiz und Link. */
export function ExtrasView({ x }: { x: CalendarExtras }) {
  if (!x.location && !x.notes && !x.url && !x.alarms?.length) return null;
  return (
    <dl className="extras-view">
      {x.location && <><dt>Ort</dt><dd>{x.location}</dd></>}
      {x.notes && <><dt>Notiz</dt><dd className="notes">{x.notes}</dd></>}
      {x.url && <><dt>Link</dt><dd>{safeUrl(x.url) ? <a href={safeUrl(x.url)} target="_blank" rel="noopener noreferrer">{x.url}</a> : x.url}</dd></>}
      {!!x.alarms?.length && <><dt>Erinnerung</dt><dd>{alarmsText(x.alarms)}</dd></>}
    </dl>
  );
}
