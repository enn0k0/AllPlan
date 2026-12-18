import { memo, useRef } from 'react';
import type { CSSProperties } from 'react';
import { DaySummary, WEEKDAY_LETTERS } from './calgrid';
import { weekDays } from './scheduler';
import { CarouselPages, useCarousel } from './swipe';
import { addDays, parseISODate, weekStartOf, WEEKDAYS } from './time';

interface Props {
  day: string;
  today: string;
  summarize: (date: string) => DaySummary;
  onPick: (date: string) => void;
  /** Wischen auf der Leiste: Woche wechseln */
  onWeek: (dir: -1 | 1) => void;
}

/**
 * Wochenleiste über der Tagesansicht: 7 Tage mit Wochentag, Datum und Punkten für Einträge.
 * Als Karussell: vorige und nächste Woche hängen links/rechts direkt an und gleiten beim Wischen mit.
 */
export function WeekStrip({ day, today, summarize, onPick, onWeek }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const ws = weekStartOf(day);
  const prev = addDays(ws, -7), next = addDays(ws, 7);
  // Wochenwechsel per Wischen hier, Wischen in der Tagesansicht über den Wochenrand, Pfeile, „Heute“: die Leiste gleitet mit
  const swipe = useCarousel({ root: ref, onStep: onWeek, touch: true, wheel: true, navKey: ws, prevKey: prev, nextKey: next });
  return (
    <div ref={ref} className="wstrip-car" {...swipe}>
      <CarouselPages cur={ws} prev={prev} next={next}
        render={w => <StripWeek ws={w} sel={w === ws ? day : ''} today={today} summarize={summarize} onPick={onPick} />} />
    </div>
  );
}

const StripWeek = memo(function StripWeek({ ws, sel, today, summarize, onPick }: {
  ws: string; sel: string; today: string; summarize: (date: string) => DaySummary; onPick: (date: string) => void;
}) {
  return (
    <div className="wstrip" role="tablist" aria-label="Tag der Woche wählen">
      {weekDays(ws).map((d, i) => {
        const s = summarize(d);
        const cls = 'wstrip-day' + (d === sel ? ' sel' : '') + (d === today ? ' today' : '') + (s.absence ? ' absent' : '') + (s.paused ? ' paused' : '') + (i >= 5 ? ' we' : '');
        return (
          <button key={d} type="button" role="tab" aria-selected={d === sel} className={cls}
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
});
