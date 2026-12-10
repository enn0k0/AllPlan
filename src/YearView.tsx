import { memo } from 'react';
import type { CSSProperties } from 'react';
import { DaySummary, MONTHS, WEEKDAY_LETTERS, yearLayout } from './calgrid';
import { parseISODate } from './time';

interface Props {
  year: number;
  today: string;
  summarize: (date: string) => DaySummary;
  onPickMonth: (start: string) => void;
  onPickDay: (date: string) => void;
}

/** Jahresansicht: 12 kleine Monate; jeder Tag mit farbigen Punkten der Einträge, Abwesenheit getönt. */
export const YearView = memo(function YearView({ year, today, summarize, onPickMonth, onPickDay }: Props) {
  return (
    <div className="year">
      {yearLayout(year).map(({ month, start, weeks }) => {
        const ym = start.slice(0, 7);
        return (
          <section key={start} className={'ymonth' + (today.slice(0, 7) === ym ? ' current' : '')}>
            <button type="button" className="ytitle" onClick={() => onPickMonth(start)}>{MONTHS[month]}</button>
            <div className="ygrid">
              {WEEKDAY_LETTERS.map((w, i) => <span key={i} className="ywd">{w}</span>)}
              {weeks.flat().map(d => {
                if (d.slice(0, 7) !== ym) return <span key={d} className="yday out" />;
                const s = summarize(d);
                const cls = 'yday' + (d === today ? ' today' : '') + (s.absence ? ' absent' : '') + (d < today ? ' past' : '');
                return (
                  <button key={d} type="button" className={cls} onClick={() => onPickDay(d)}
                    title={s.entries.length ? s.entries.slice(0, 6).map(e => e.title).join(', ') + (s.entries.length > 6 ? ' …' : '') : undefined}
                    aria-label={`${parseISODate(d).getDate()}. ${MONTHS[month]}: ${s.entries.length} Einträge`}>
                    <span className="yn">{parseISODate(d).getDate()}</span>
                    <span className="dots" aria-hidden>
                      {s.colors.slice(0, 3).map(c => <i key={c} style={{ ['--c' as string]: c } as CSSProperties} />)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
});
