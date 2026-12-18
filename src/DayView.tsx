import { ComponentProps, ReactNode, useMemo } from 'react';
import { addDays, fmtDay, parseISODate, weekStartOf } from './time';
import { WeekView, weekLabel } from './WeekView';
import { addMonths, monthLabel } from './calgrid';
import { ChevronLeft, ChevronRight } from './icons';

export type CalView = 'day' | 'week' | 'month' | 'year';
const VIEWS: [CalView, string, string][] = [['day', 'Tag', 'T'], ['week', 'Woche', 'W'], ['month', 'Monat', 'M'], ['year', 'Jahr', 'J']];
const PREV: Record<CalView, string> = { day: 'Vorheriger Tag', week: 'Vorige Woche', month: 'Voriger Monat', year: 'Voriges Jahr' };
const NEXT: Record<CalView, string> = { day: 'Nächster Tag', week: 'Nächste Woche', month: 'Nächster Monat', year: 'Nächstes Jahr' };

/** Unter 700 px Breite startet die App in der Tagesansicht. */
export const defaultView = (): CalView => (typeof window !== 'undefined' && window.innerWidth < 700 ? 'day' : 'week');

/** Tagesansicht: dieselbe Rasterkomponente wie die Woche, nur mit einer Spalte. */
export function DayView({ day, ...rest }: Omit<ComponentProps<typeof WeekView>, 'days'> & { day: string }) {
  // Gleiche Tagesliste je Tag, damit das (memoisierte) Raster beim Öffnen eines Popups nicht neu rendert
  const days = useMemo(() => [day], [day]);
  return <WeekView {...rest} days={days} />;
}

interface NavProps {
  view: CalView;
  setView: (v: CalView) => void;
  day: string;
  setDay: (d: string) => void;
  ws: string;
  setWs: (ws: string) => void;
  today: string;
  /** „Heute“: springt zu heute (breit und Handy quer: Woche, Handy hochkant: Tag) und scrollt zur aktuellen Stunde */
  onToday: () => void;
  /** Kalender steht schon im „Heute“-Zustand: Knopf zurückhaltend (bleibt antippbar, bewirkt dann nichts) */
  atToday?: boolean;
  /** Handy quer: „Tag“ nicht anbieten (dort wird immer die Woche gezeigt) */
  noDay?: boolean;
  /** Weitere Knöpfe hinter den Pfeilen (Wochenansicht: Menü „Neu planen…“) */
  extra?: ReactNode;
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
export function CalendarNav({ view, setView, day, setDay, ws, setWs, today, onToday, atToday, noDay, extra }: NavProps) {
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
  // Kurzform für schmale Bildschirme (Tag: ohne Jahr, Woche: „7.–13.12.“)
  const shortWeek = () => {
    const a = parseISODate(ws), b = parseISODate(addDays(ws, 6));
    return a.getMonth() === b.getMonth() ? `${a.getDate()}.–${b.getDate()}.${b.getMonth() + 1}.` : `${a.getDate()}.${a.getMonth() + 1}.–${b.getDate()}.${b.getMonth() + 1}.`;
  };
  const short = view === 'day' ? fmtDay(day) : view === 'week' ? shortWeek() : label;

  return (
    <div className="nav">
      <div className="seg views" role="group" aria-label="Ansicht">
        {VIEWS.filter(([v]) => !(noDay && v === 'day')).map(([v, l, short]) => (
          <button key={v} className={view === v ? 'on' : ''} aria-pressed={view === v} aria-label={l} title={l} onClick={() => switchTo(v)}>
            <span className="vl">{l}</span><span className="vs" aria-hidden>{short}</span>
          </button>
        ))}
      </div>
      <button className="step" onClick={() => step(-1)} aria-label={PREV[view]} title={PREV[view]}><ChevronLeft /></button>
      <button className={'today-btn' + (atToday ? ' at' : '')} onClick={onToday} aria-current={atToday ? 'date' : undefined}
        title={atToday ? 'Heute wird schon angezeigt' : 'Zu heute und zur aktuellen Stunde'}>Heute</button>
      <button className="step" onClick={() => step(1)} aria-label={NEXT[view]} title={NEXT[view]}><ChevronRight /></button>
      {extra}
      <span className="wk" title={label}><span className="wk-long">{label}</span><span className="wk-short" aria-hidden>{short}</span></span>
    </div>
  );
}
