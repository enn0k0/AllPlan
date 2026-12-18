import { memo } from 'react';
import type { CSSProperties } from 'react';
import { DayEntry, DaySummary, MONTH_SLOTS, monthGrid, monthStartOf, monthWeekLayout } from './calgrid';
import { fmtDay, minToHm, parseISODate, WEEKDAYS } from './time';
import { EntryIcon } from './entryIcon';
import { urlaubLabel } from './scheduler';

interface Props {
  /** irgendein Tag des Monats */
  month: string;
  today: string;
  summarize: (date: string) => DaySummary;
  onPickDay: (date: string) => void;
}

const entryTitle = (e: DayEntry) => {
  const when = e.span && e.span.last > e.span.first
    ? (e.allDay ? ` · ${fmtDay(e.span.first)} – ${fmtDay(e.span.last)}` : ` · ${fmtDay(e.span.first)} – ${fmtDay(e.span.last)}`)
    : e.allDay ? ' · ganztägig' : ` ${minToHm(e.start)}–${minToHm(e.end)}`;
  return `${e.title}${when}${e.kind === 'external' ? ' · Apple Kalender' : ''}`;
};

const cls = (e: DayEntry) => `mev k-${e.kind}` + (e.allDay ? ' allday' : '') + (e.status ? ` ${e.status}` : '');
const color = (e: DayEntry) => ({ ['--c' as string]: e.color }) as CSSProperties;

/**
 * Monatsansicht: Wochenraster (Montag zuerst). Jede Woche ist ein Raster aus 7 Spalten und MONTH_SLOTS Zeilen:
 * mehrtägige Einträge (Termine mit Uhrzeit oder ganztägig, auch zerlegte Apple-Termine) laufen als durchgehende
 * Balken über ihre Tage, eintägige füllen die übrigen Zeilen, der Rest steht als „+n“ (siehe monthWeekLayout).
 * Die Einträge lassen Klicks durch: Tippen auf einen Tag (auch auf einen Balken) öffnet diesen Tag.
 */
export const MonthView = memo(function MonthView({ month, today, summarize, onPickDay }: Props) {
  const m = monthStartOf(month).slice(0, 7);
  const out = (d: string) => d.slice(0, 7) !== m;
  return (
    <div className="month" role="grid" aria-label="Monat">
      <div className="month-head" role="row">
        {WEEKDAYS.map(w => <div key={w} role="columnheader">{w}</div>)}
      </div>
      {monthGrid(month).map(week => {
        const { bars, cells } = monthWeekLayout(week, summarize);
        const pos = (col: number, lane: number, span = 1): CSSProperties => ({ gridColumn: `${col + 1} / span ${span}`, gridRow: lane + 2 });
        return (
          <div key={week[0]} className="month-row" role="row" style={{ ['--slots' as string]: MONTH_SLOTS } as CSSProperties}>
            {cells.map(c => {
              const d = c.date;
              const s = summarize(d);
              const dcls = 'mday' + (out(d) ? ' out' : '') + (d === today ? ' today' : '') + (d < today ? ' past' : '') + (s.absence ? ' absent' : '') + (s.paused ? ' paused' : '');
              return (
                <button key={d} type="button" role="gridcell" className={dcls} style={{ gridColumn: c.col + 1 }} onClick={() => onPickDay(d)}
                  data-date={d} title={s.entries.length ? s.entries.map(entryTitle).join('\n') : undefined}
                  aria-label={`${parseISODate(d).getDate()}.${parseISODate(d).getMonth() + 1}.: ${c.total} Einträge${s.absence ? `, ${urlaubLabel(s.absence)}` : ''}`} />
              );
            })}
            {cells.map(c => {
              const s = summarize(c.date);
              const d = c.date;
              return (
                <span key={'h' + d} className={'mhead' + (out(d) ? ' out' : '') + (d === today ? ' today' : '')} style={{ gridColumn: c.col + 1, gridRow: 1 }} aria-hidden>
                  <span className="mnum">{parseISODate(d).getDate()}</span>
                  {s.absence && <span className="mabs" title={urlaubLabel(s.absence)}>🏖 {s.absence.title}</span>}
                  {s.windows?.length > 0 && (
                    <span className="mwins">
                      {s.windows.map(w => <i key={w.key} className="mwin" style={{ ['--c' as string]: w.color } as CSSProperties}
                        title={`Zeitfenster ${w.name} ${minToHm(w.start)}–${minToHm(w.end)}`} />)}
                    </span>
                  )}
                </span>
              );
            })}
            {bars.map(b => (
              <span key={b.key} className={cls(b.entry) + ' mbar' + (b.contBefore ? ' cont-before' : '') + (b.contAfter ? ' cont-after' : '')
                + (b.to < today ? ' past' : '') + (out(b.from) && out(b.to) ? ' out' : '')}
                data-from={b.from} data-to={b.to} style={{ ...color(b.entry), ...pos(b.col, b.lane, b.span) }} title={entryTitle(b.entry)} aria-hidden>
                <EntryIcon icons={b.entry.icons} />{b.contBefore ? '… ' : ''}{!b.entry.allDay && !b.contBefore && b.entry.span?.first === b.from ? `${minToHm(b.entry.start)} ` : ''}{b.entry.title}
              </span>
            ))}
            {cells.flatMap(c => [
              ...c.items.map(({ entry: e, lane }) => (
                <span key={e.key} className={cls(e) + (out(c.date) ? ' out' : '') + (c.date < today ? ' past' : '')} data-date={c.date}
                  style={{ ...color(e), ...pos(c.col, lane) }} title={entryTitle(e)} aria-hidden>
                  <EntryIcon icons={e.icons} />{e.title}
                </span>
              )),
              ...(c.more > 0 ? [<span key={'more' + c.date} className={'mmore' + (out(c.date) ? ' out' : '')} data-date={c.date} style={pos(c.col, c.moreLane)} aria-hidden>+{c.more}</span>] : []),
            ])}
          </div>
        );
      })}
    </div>
  );
});
