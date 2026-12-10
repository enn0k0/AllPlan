import { ComponentProps } from 'react';
import { addDays, fmtDay, parseISODate, weekStartOf } from './time';
import { WeekView, weekLabel } from './WeekView';
import { addMonths, monthLabel } from './calgrid';

export type CalView = 'day' | 'week' | 'month' | 'year';
const VIEWS: [CalView, string, string][] = [['day', 'Tag', 'T'], ['week', 'Woche', 'W'], ['month', 'Monat', 'M'], ['year', 'Jahr', 'J']];
const PREV: Record<CalView, string> = { day: 'Vorheriger Tag', week: 'Vorige Woche', month: 'Voriger Monat', year: 'Voriges Jahr' };
const NEXT: Record<CalView, string> = { day: 'Nächster Tag', week: 'Nächste Woche', month: 'Nächster Monat', year: 'Nächstes Jahr' };

/** Unter 700 px Breite startet die App in der Tagesansicht. */
export const defaultView = (): CalView => (typeof window !== 'undefined' && window.innerWidth < 700 ? 'day' : 'week');

/** Tagesansicht: dieselbe Rasterkomponente wie die Woche, nur mit einer Spalte. */
export function DayView({ day, ...rest }: Omit<ComponentProps<typeof WeekView>, 'days'> & { day: string }) {
  return <WeekView {...rest} days={[day]} />;
}

interface NavProps {
  view: CalView;
  setView: (v: CalView) => void;
  day: string;
  setDay: (d: string) => void;
  ws: string;
  setWs: (ws: string) => void;
  today: string;
}

/** Vor/Zurück je Ansicht: Tag, Woche, Monat oder Jahr. Liefert den neuen angezeigten Tag. */
export function stepDay(view: CalView, day: string, dir: -1 | 1) {
  if (view === 'day') return addDays(day, dir);
  if (view === 'week') return addDays(day, 7 * dir);
  return addMonths(day, view === 'month' ? dir : 12 * dir);
}

/**
 * Umschalter „Tag | Woche | Monat | Jahr“ plus Vor/Zurück/Heute. Hält Tag und Woche (ws) synchron.
 * `view` ist die tatsächlich angezeigte Ansicht (Handy quer: Woche statt Tag).
 */
export function CalendarNav({ view, setView, day, setDay, ws, setWs, today }: NavProps) {
  const goDay = (d: string) => { setDay(d); setWs(weekStartOf(d)); };
  const step = (dir: -1 | 1) => {
    if (view === 'week') { setWs(addDays(ws, 7 * dir)); setDay(addDays(day, 7 * dir)); }
    else goDay(stepDay(view, day, dir));
  };
  const switchTo = (v: CalView) => {
    // Beim Wechsel in die Tagesansicht einen Tag der angezeigten Woche zeigen (bevorzugt heute).
    if (v === 'day' && view === 'week' && weekStartOf(day) !== ws) setDay(weekStartOf(today) === ws ? today : ws);
    if (v !== 'week' && weekStartOf(day) !== ws) setWs(weekStartOf(day));
    setView(v);
  };
  const longDay = (d: string) => `${fmtDay(d)}${parseISODate(d).getFullYear()}`;
  const label = view === 'day' ? longDay(day) : view === 'week' ? weekLabel(ws) : view === 'month' ? monthLabel(day) : day.slice(0, 4);

  return (
    <div className="nav">
      <div className="seg views" role="group" aria-label="Ansicht">
        {VIEWS.map(([v, l, short]) => (
          <button key={v} className={view === v ? 'on' : ''} aria-pressed={view === v} aria-label={l} title={l} onClick={() => switchTo(v)}>
            <span className="vl">{l}</span><span className="vs" aria-hidden>{short}</span>
          </button>
        ))}
      </div>
      <button onClick={() => step(-1)} aria-label={PREV[view]}>‹</button>
      <button onClick={() => goDay(today)}>Heute</button>
      <button onClick={() => step(1)} aria-label={NEXT[view]}>›</button>
      <span className="wk">{label}</span>
    </div>
  );
}
