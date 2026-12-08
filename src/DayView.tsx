import { ComponentProps } from 'react';
import { addDays, fmtDay, parseISODate, weekStartOf } from './time';
import { WeekView, weekLabel } from './WeekView';

export type CalView = 'week' | 'day';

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

/** Umschalter „Woche | Tag“ plus Vor/Zurück/Heute. Hält Tag und Woche (ws) synchron. */
export function CalendarNav({ view, setView, day, setDay, ws, setWs, today }: NavProps) {
  const goDay = (d: string) => { setDay(d); setWs(weekStartOf(d)); };
  const step = (dir: -1 | 1) => {
    if (view === 'day') goDay(addDays(day, dir));
    else { setWs(addDays(ws, 7 * dir)); setDay(addDays(day, 7 * dir)); }
  };
  const switchTo = (v: CalView) => {
    // Beim Wechsel in die Tagesansicht einen Tag der angezeigten Woche zeigen (bevorzugt heute).
    if (v === 'day' && weekStartOf(day) !== ws) setDay(weekStartOf(today) === ws ? today : ws);
    setView(v);
  };
  const longDay = (d: string) => `${fmtDay(d)}${parseISODate(d).getFullYear()}`;

  return (
    <div className="nav">
      <div className="seg" role="group" aria-label="Ansicht">
        <button className={view === 'week' ? 'on' : ''} aria-pressed={view === 'week'} onClick={() => switchTo('week')}>Woche</button>
        <button className={view === 'day' ? 'on' : ''} aria-pressed={view === 'day'} onClick={() => switchTo('day')}>Tag</button>
      </div>
      <button onClick={() => step(-1)} aria-label={view === 'day' ? 'Vorheriger Tag' : 'Vorige Woche'}>‹</button>
      <button onClick={() => goDay(today)}>Heute</button>
      <button onClick={() => step(1)} aria-label={view === 'day' ? 'Nächster Tag' : 'Nächste Woche'}>›</button>
      <span className="wk">{view === 'day' ? longDay(day) : weekLabel(ws)}</span>
    </div>
  );
}
