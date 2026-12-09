import { PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { absenceOn, activeEvents, titleOf, weekDays } from './scheduler';
import { clamp, floor15, snap15, startGesture } from './dnd';
import { colorOf, DayColumn, Drag, DragMode, H, Item, Selection } from './DayColumn';
import { addDays, minToHm, Now, parseISODate, weekdayOf, WEEKDAYS } from './time';
import { Data } from './types';

export type { Selection } from './DayColumn';

/** Angeklickte freie Stelle im Kalender */
export interface CreateAt { date: string; start: number }

interface Props {
  data: Data;
  ws: string;
  now: Now;
  onSelect: (s: Selection) => void;
  /** Ändert die Daten (und plant neu) – für Ziehen und Länge ändern */
  update: (fn: (d: Data) => Data) => void;
  /** Klick in eine freie Stelle */
  onCreate: (at: CreateAt) => void;
  /** Angezeigte Tage; Standard: die ganze Woche ab ws */
  days?: string[];
}

/** Kalenderraster mit beliebig vielen Tagesspalten (Woche = 7, Tag = 1). */
export function WeekView({ data, ws, now, onSelect, update, onCreate, days = weekDays(ws) }: Props) {
  const st = data.settings;
  let lo = Math.floor(st.dayStart / 60) * 60, hi = Math.ceil(st.dayEnd / 60) * 60;
  for (const d of days)
    for (const e of activeEvents(data, d)) { lo = Math.min(lo, Math.floor(e.start / 60) * 60); hi = Math.max(hi, Math.ceil(e.end / 60) * 60); }
  const y = (m: number) => ((m - lo) / 60) * H;
  const hours = Array.from({ length: (hi - lo) / 60 }, (_, i) => lo / 60 + i);

  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (dr: Drag | null) => { dragRef.current = dr; setDragState(dr); };
  const cols = useRef(new Map<string, HTMLDivElement>());
  // Nach dem Ziehen den darauf folgenden Klick (gleiche Geste) ignorieren; jede neue Berührung setzt das zurück.
  const suppressUntil = useRef(0);
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(null), 3500); return () => clearTimeout(t); }, [hint]);

  const minuteAt = (date: string, clientY: number) => {
    const el = cols.current.get(date);
    return el ? lo + ((clientY - el.getBoundingClientRect().top) / H) * 60 : lo;
  };
  const colAt = (x: number, fallback: string) => {
    let best = fallback, dist = Infinity;
    for (const [date, el] of cols.current) {
      const r = el.getBoundingClientRect();
      const dd = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (dd < dist) { dist = dd; best = date; }
    }
    return best;
  };

  const commit = (dr: Drag) => {
    const { date, start, end, from } = dr;
    if (date === from.date && start === from.start && end === from.end) return;
    if (dr.kind === 'block') {
      update(d => ({ ...d, blocks: d.blocks.map(b => (b.id === dr.id ? { ...b, date, start, end, locked: true } : b)) }));
    } else {
      update(d => ({ ...d, events: d.events.map(e => (e.id !== dr.id ? e : e.date ? { ...e, date, start, end } : { ...e, start, end })) }));
      if (dr.series) setHint(`Wöchentlicher Termin: Uhrzeit für die ganze Serie geändert (${minToHm(start)}–${minToHm(end)}).`);
    }
  };

  const onItemDown = (e: ReactPointerEvent, it: Item, date: string, mode: DragMode) => {
    const series = it.kind === 'event' && !it.ev.date;
    const base: Drag = {
      key: it.key, kind: it.kind, id: it.kind === 'event' ? it.ev.id : it.b.id, mode, series,
      title: it.kind === 'event' ? it.ev.title : titleOf(data, it.b),
      color: it.kind === 'event' ? 'var(--event)' : colorOf(data, it.b),
      from: { date, start: it.start, end: it.end }, date, start: it.start, end: it.end,
    };
    const grab = minuteAt(date, e.clientY) - it.start;
    const dur = it.end - it.start;
    startGesture(e, {
      onStart: () => setDrag(base),
      onMove: (x, yy) => {
        if (mode === 'resize') {
          const end = clamp(snap15(minuteAt(date, yy)), it.start + 15, hi);
          setDrag({ ...base, end });
          return;
        }
        const target = series ? date : colAt(x, date);
        const start = clamp(snap15(minuteAt(target, yy) - grab), lo, Math.max(lo, hi - dur));
        setDrag({ ...base, date: target, start, end: start + dur });
      },
      onEnd: ok => {
        const dr = dragRef.current;
        setDrag(null);
        suppressUntil.current = performance.now() + 500;
        if (ok && dr) commit(dr);
      },
    });
  };

  const suppressed = () => performance.now() < suppressUntil.current;
  const single = days.length === 1;

  return (
    <div className={'week' + (single ? ' single' : '')} onPointerDownCapture={() => { suppressUntil.current = 0; }} style={{ ['--h' as string]: `${H}px`, ['--n' as string]: days.length }}>
      <div className="week-head">
        <div />
        {days.map(d => {
          const away = absenceOn(data, d);
          return (
            <div key={d} className={'dh' + (d === now.date ? ' today' : '') + (away ? ' absent' : '')}>
              {WEEKDAYS[weekdayOf(d)]} <b>{parseISODate(d).getDate()}</b>
              {away && <span className="abs" title={away.title}>🏖 {away.title}</span>}
            </div>
          );
        })}
      </div>
      <div className="week-body" style={{ height: y(hi) }}>
        <div className="times">
          {hours.map(h => <div key={h} style={{ top: y(h * 60) }}>{h}:00</div>)}
        </div>
        {days.map(d => (
          <DayColumn key={d} data={data} date={d} ws={ws} now={now} lo={lo} hi={hi} drag={drag}
            colRef={el => { if (el) cols.current.set(d, el); else cols.current.delete(d); }}
            onItemDown={onItemDown}
            onItemClick={s => { if (!suppressed()) onSelect(s); }}
            onEmptyClick={(date, clientY) => {
              if (suppressed()) return;
              onCreate({ date, start: clamp(floor15(minuteAt(date, clientY)), 0, 24 * 60 - 15) });
            }} />
        ))}
      </div>
      {hint && <div className="toast hint" role="status" onClick={() => setHint(null)}>{hint}</div>}
    </div>
  );
}

export const weekLabel = (ws: string) => {
  const a = parseISODate(ws), b = parseISODate(addDays(ws, 6));
  return `${a.getDate()}.${a.getMonth() + 1}. – ${b.getDate()}.${b.getMonth() + 1}.${b.getFullYear()}`;
};
