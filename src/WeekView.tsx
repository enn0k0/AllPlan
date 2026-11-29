import { eventsOn, titleOf, weekDays } from './scheduler';
import { addDays, minToHm, Now, parseISODate, WEEKDAYS } from './time';
import { Block, Data, FixedEvent, TASK_COLOR } from './types';

export type Selection = { kind: 'block'; id: string } | { kind: 'event'; id: string; date: string };

type Item = { key: string; start: number; end: number; lane: number; lanes: number } & (
  | { kind: 'event'; ev: FixedEvent }
  | { kind: 'block'; b: Block }
);

/** Verteilt sich überlappende Einträge eines Tages nebeneinander. */
function layout(items: Item[]) {
  items.sort((a, b) => a.start - b.start || b.end - a.end);
  let cluster: Item[] = [], clusterEnd = -1;
  const flush = () => { const n = Math.max(...cluster.map(i => i.lane)) + 1; cluster.forEach(i => (i.lanes = n)); cluster = []; };
  for (const it of items) {
    if (cluster.length && it.start >= clusterEnd) flush();
    const laneEnds: number[] = [];
    cluster.forEach(c => (laneEnds[c.lane] = Math.max(laneEnds[c.lane] ?? -1, c.end)));
    let lane = laneEnds.findIndex(e => e <= it.start);
    if (lane < 0) lane = laneEnds.length;
    it.lane = lane;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return items;
}

const H = 44; // Pixel pro Stunde

export function WeekView({ data, ws, now, onSelect }: { data: Data; ws: string; now: Now; onSelect: (s: Selection) => void }) {
  const days = weekDays(ws);
  const st = data.settings;
  let lo = Math.floor(st.dayStart / 60) * 60, hi = Math.ceil(st.dayEnd / 60) * 60;
  for (const d of days)
    for (const e of eventsOn(d, data.events)) { lo = Math.min(lo, Math.floor(e.start / 60) * 60); hi = Math.max(hi, Math.ceil(e.end / 60) * 60); }
  const y = (m: number) => ((m - lo) / 60) * H;
  const hours = Array.from({ length: (hi - lo) / 60 }, (_, i) => lo / 60 + i);
  const colorOf = (b: Block) => (b.source.type === 'goal' ? data.goals.find(g => g.id === b.source.id)?.color : TASK_COLOR) ?? TASK_COLOR;

  return (
    <div className="week" style={{ ['--h' as string]: `${H}px` }}>
      <div className="week-head">
        <div />
        {days.map((d, i) => (
          <div key={d} className={'dh' + (d === now.date ? ' today' : '')}>
            {WEEKDAYS[i]} <b>{parseISODate(d).getDate()}</b>
          </div>
        ))}
      </div>
      <div className="week-body" style={{ height: y(hi) }}>
        <div className="times">
          {hours.map(h => <div key={h} style={{ top: y(h * 60) }}>{h}:00</div>)}
        </div>
        {days.map(d => {
          const items: Item[] = [
            ...eventsOn(d, data.events).map(ev => ({ key: ev.id, kind: 'event' as const, ev, start: ev.start, end: ev.end, lane: 0, lanes: 1 })),
            ...data.blocks.filter(b => b.date === d && b.weekStart === ws).map(b => ({ key: b.id, kind: 'block' as const, b, start: b.start, end: b.end, lane: 0, lanes: 1 })),
          ];
          return (
            <div key={d} className={'day' + (d < now.date ? ' past' : '')}>
              {layout(items).map(it => {
                const style = {
                  top: y(it.start), height: Math.max(16, y(it.end) - y(it.start) - 2),
                  left: `${(it.lane / it.lanes) * 100}%`, width: `calc(${100 / it.lanes}% - 3px)`,
                };
                const time = `${minToHm(it.start)}–${minToHm(it.end)}`;
                const short = it.end - it.start < 45;
                if (it.kind === 'event')
                  return (
                    <button key={it.key} className="item event" style={style} title={`${it.ev.title} ${time}`}
                      onClick={() => onSelect({ kind: 'event', id: it.ev.id, date: d })}>
                      <b>{it.ev.title}</b>{!short && <span>{time}</span>}
                    </button>
                  );
                const b = it.b;
                return (
                  <button key={it.key} className={`item block ${b.status}`} title={`${titleOf(data, b)} ${time}`}
                    style={{ ...style, ['--c' as string]: colorOf(b) }} onClick={() => onSelect({ kind: 'block', id: b.id })}>
                    <b>{b.status === 'done' ? '✓ ' : ''}{b.locked ? '📌 ' : ''}{titleOf(data, b)}</b>{!short && <span>{time}</span>}
                  </button>
                );
              })}
              {d === now.date && now.min >= lo && now.min <= hi && <div className="nowline" style={{ top: y(now.min) }} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const weekLabel = (ws: string) => {
  const a = parseISODate(ws), b = parseISODate(addDays(ws, 6));
  return `${a.getDate()}.${a.getMonth() + 1}. – ${b.getDate()}.${b.getMonth() + 1}.${b.getFullYear()}`;
};
