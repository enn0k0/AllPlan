/**
 * Apple-Kalender je Ziel, Aufgabe und festem Termin: Auswahlfeld für die Dialoge und Farbsuche für die Anzeige.
 * Die Liste (`data.appleCalendars`) schreibt der Server beim Apple-Abgleich ins Planer-Dokument; so kennen alle
 * Geräte dieselben Kalender und Farben. Ohne Zuweisung schreibt der Server in den Kalender „AllPlan“.
 */
import { AppleCalendarInfo, Block, Data, FixedEvent } from './types';

/** Nur echte Hex-Farben gelangen in CSS (Daten kommen vom Server bzw. aus Apple). */
export const safeHex = (c: unknown): string | undefined => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : undefined);

/** Kalender, die man zuweisen kann (ohne „AllPlan“ selbst, nur wohlgeformte Einträge). */
export function assignableCalendars(data: Pick<Data, 'appleCalendars'>): AppleCalendarInfo[] {
  return (Array.isArray(data.appleCalendars) ? data.appleCalendars : []).filter(
    c => !!c && typeof c.id === 'string' && typeof c.name === 'string' && !c.allplan,
  );
}

/** Zugewiesener, (noch) bekannter Kalender – sonst undefined (dann gilt „AllPlan“). */
export function assignedCalendar(data: Pick<Data, 'appleCalendars'>, id: string | undefined): AppleCalendarInfo | undefined {
  return id ? assignableCalendars(data).find(c => c.id === id) : undefined;
}

/** Farbe des zugewiesenen Apple-Kalenders, falls vorhanden. */
export const calendarColor = (data: Pick<Data, 'appleCalendars'>, id: string | undefined) => safeHex(assignedCalendar(data, id)?.color);

/** Farbe eines Blocks aus dem Kalender seines Ziels bzw. seiner Aufgabe (undefined = übliche Farbe). */
export function blockCalendarColor(data: Data, b: Block): string | undefined {
  const src = b.source.type === 'goal' ? data.goals.find(g => g.id === b.source.id) : data.tasks.find(t => t.id === b.source.id);
  return calendarColor(data, src?.appleCalendar);
}

/** Farbe eines festen Termins aus seinem Kalender (undefined = übliche Terminfarbe). */
export const eventCalendarColor = (data: Data, ev: FixedEvent) => calendarColor(data, ev.appleCalendar);

/**
 * Auswahl „Apple-Kalender“ für Ziel-, Aufgaben- und Termin-Dialoge. `calendars` undefined → Feld wird nicht
 * gezeigt (nicht angemeldet oder Liste noch unbekannt); der gespeicherte Wert bleibt dann unverändert.
 */
export function AppleCalendarField({ calendars, value, onChange }: {
  calendars: AppleCalendarInfo[] | undefined;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
}) {
  if (!calendars) return null;
  const known = calendars.some(c => c.id === value);
  const cur = calendars.find(c => c.id === value);
  return (
    <label className="field apple-cal-field">
      <span>Apple-Kalender</span>
      <span className="apple-cal-row">
        <i className="cal-dot" style={{ ['--c' as string]: safeHex(cur?.color) ?? 'var(--line)' }} aria-hidden />
        <select value={value && known ? value : value ? '__gone' : ''} onChange={e => onChange(e.target.value === '' ? undefined : e.target.value === '__gone' ? value : e.target.value)}>
          <option value="">AllPlan (Standard)</option>
          {/* Farbpunkt je Kalender (Optionen lassen sich nur einfärben, nicht mit Elementen gestalten) */}
          {calendars.map(c => <option key={c.id} value={c.id} style={{ color: safeHex(c.color) }}>● {c.name}</option>)}
          {value && !known && <option value="__gone">(nicht mehr verfügbar – „AllPlan“ wird verwendet)</option>}
        </select>
      </span>
    </label>
  );
}

/** Nur lesende Anzeige des zugewiesenen Kalenders (Dialoge von Blöcken und Terminen). */
export function CalendarBadge({ data, id }: { data: Data; id: string | undefined }) {
  const c = assignedCalendar(data, id);
  if (!c) return null;
  return (
    <p className="muted small apple-cal-badge" style={{ ['--c' as string]: safeHex(c.color) ?? 'var(--event)' }}>
      <i className="cal-dot" aria-hidden /> Apple-Kalender „{c.name}“
    </p>
  );
}
