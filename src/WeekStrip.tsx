import type { CSSProperties } from 'react';
import { DaySummary, WEEKDAY_LETTERS } from './calgrid';
import { weekDays } from './scheduler';
import { useSwipe } from './swipe';
import { parseISODate, weekStartOf, WEEKDAYS } from './time';

interface Props {
  day: string;
  today: string;
  summarize: (date: string) => DaySummary;
  onPick: (date: string) => void;
  /** Wischen auf der Leiste: Woche wechseln */
  onWeek: (dir: -1 | 1) => void;
}

/** Wochenleiste über der Tagesansicht: 7 Tage mit Wochentag, Datum und Punkten für Einträge. */
export function WeekStrip({ day, today, summarize, onPick, onWeek }: Props) {
  const swipe = useSwipe(onWeek, true);
  return (
    <div className="wstrip" role="tablist" aria-label="Tag der Woche wählen" {...swipe}>
      {weekDays(weekStartOf(day)).map((d, i) => {
        const s = summarize(d);
        const cls = 'wstrip-day' + (d === day ? ' sel' : '') + (d === today ? ' today' : '') + (s.absence ? ' absent' : '') + (i >= 5 ? ' we' : '');
        return (
          <button key={d} type="button" role="tab" aria-selected={d === day} className={cls}
            aria-label={`${WEEKDAYS[i]} ${parseISODate(d).getDate()}.${d === today ? ' (heute)' : ''}`} onClick={() => onPick(d)}>
            <span className="wl">{WEEKDAY_LETTERS[i]}</span>
            <b>{parseISODate(d).getDate()}</b>
            <span className="dots" aria-hidden>
              {s.colors.slice(0, 3).map(c => <i key={c} style={{ ['--c' as string]: c } as CSSProperties} />)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
