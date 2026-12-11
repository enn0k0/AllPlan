import { memo } from 'react';
import type { CSSProperties } from 'react';
import { DayEntry, DaySummary, monthGrid, monthStartOf } from './calgrid';
import { minToHm, parseISODate, WEEKDAYS } from './time';
import { EntryIcon } from './entryIcon';
import { urlaubLabel } from './scheduler';

interface Props {
  /** irgendein Tag des Monats */
  month: string;
  today: string;
  summarize: (date: string) => DaySummary;
  onPickDay: (date: string) => void;
}

/** Höchstens so viele Einträge je Tag; der Rest als „+n“. */
const MAX = 4;

const entryTitle = (e: DayEntry) =>
  `${e.title}${e.allDay ? ' · ganztägig' : ` ${minToHm(e.start)}–${minToHm(e.end)}`}${e.kind === 'external' ? ' · Apple Kalender' : ''}`;

/** Monatsansicht: Wochenraster (Montag zuerst), jeder Tag mit kurzen farbigen Einträgen. Tippen öffnet den Tag. */
export const MonthView = memo(function MonthView({ month, today, summarize, onPickDay }: Props) {
  const m = monthStartOf(month).slice(0, 7);
  return (
    <div className="month" role="grid" aria-label="Monat">
      <div className="month-head" role="row">
        {WEEKDAYS.map(w => <div key={w} role="columnheader">{w}</div>)}
      </div>
      {monthGrid(month).map(week => (
        <div key={week[0]} className="month-row" role="row">
          {week.map(d => {
            const s = summarize(d);
            const shown = s.entries.slice(0, MAX);
            const more = s.entries.length - shown.length;
            const cls = 'mday' + (d.slice(0, 7) !== m ? ' out' : '') + (d === today ? ' today' : '') + (d < today ? ' past' : '')
              + (s.absence ? ' absent' : '');
            return (
              <button key={d} type="button" role="gridcell" className={cls} onClick={() => onPickDay(d)}
                aria-label={`${parseISODate(d).getDate()}.${parseISODate(d).getMonth() + 1}.: ${s.entries.length} Einträge${s.absence ? `, ${urlaubLabel(s.absence)}` : ''}`}>
                <span className="mnum">{parseISODate(d).getDate()}</span>
                {s.absence && <span className="mabs" title={urlaubLabel(s.absence)}>🏖 {s.absence.title}</span>}
                {s.windows?.length > 0 && (
                  <span className="mwins" aria-hidden>
                    {s.windows.map(w => <i key={w.key} className="mwin" style={{ ['--c' as string]: w.color } as CSSProperties}
                      title={`Zeitfenster ${w.name} ${minToHm(w.start)}–${minToHm(w.end)}`} />)}
                  </span>
                )}
                <span className="mlist">
                  {shown.map(e => (
                    <span key={e.key} className={`mev k-${e.kind}` + (e.allDay ? ' allday' : '') + (e.status ? ` ${e.status}` : '')}
                      style={{ ['--c' as string]: e.color } as CSSProperties} title={entryTitle(e)}>
                      <EntryIcon icons={e.icons} />{e.title}
                    </span>
                  ))}
                  {more > 0 && <span className="mmore">+{more}</span>}
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
});
