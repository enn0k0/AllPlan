import { useMemo, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from 'react';
import { absenceOn, activeEvents, blockTask, externalOn, titleOf, windowsOn } from './scheduler';
import { blockLocation } from './extras';
import { eventTitle, itemPlace, placeById } from './places';
import { reschedulable } from './blockMove';
import { goalGroups } from './goalgroup';
import type { MergeWhere } from './goalmerge';
import { minToHm, Now, weekdayOf, WEEKDAYS } from './time';
import { DayRange, isMultiDay, rangeSegment, segmentEdges } from './multiday';
import { displayColor } from './theme';
import { Block, Data, ExternalEvent, FixedEvent, TASK_COLOR } from './types';
import { EntryIcon, entryIcons, recurringExternal } from './entryIcon';
import { blockCalendarColor, eventCalendarColor, safeHex } from './appleCalendars';
import { externalRanges, occurrenceKey } from './spans';

export type Selection = { kind: 'block'; id: string } | { kind: 'event'; id: string; date: string } | { kind: 'external'; id: string };

export type Item = { key: string; start: number; end: number; lane: number; lanes: number } & (
  | { kind: 'event'; ev: FixedEvent }
  | { kind: 'block'; b: Block; /** äußerer Zielblock mit Aufgaben-Teilen („Block im Block“, siehe goalgroup.ts) */ group?: Block[] }
  | { kind: 'external'; x: ExternalEvent }
);

export type DragMode = 'move' | 'resize';

/** Vorschau während des Ziehens */
export interface Drag {
  key: string;
  kind: 'block' | 'event';
  id: string;
  mode: DragMode;
  /** wöchentlicher Termin: nach dem Loslassen wird gefragt „Nur dieser Termin“ / „Ganze Serie“ */
  series: boolean;
  title: string;
  color: string;
  from: { date: string; start: number; end: number; endDate?: string };
  date: string;
  start: number;
  end: number;
  /** Mehrtägiger Termin: letzter Tag (end gilt dort); Vorschau erscheint als Abschnitt je Tag */
  endDate?: string;
  /** Ganzer äußerer Zielblock („Block im Block“): ids aller Teile */
  group?: string[];
  /**
   * Über einem Block desselben Ziels: Zusammenlegen statt Verschieben (siehe goalmerge.ts). into = Teile des
   * Ziel-Blocks; ok = möglich (Vorschau zeigt den neuen Block), sonst text = Grund.
   */
  merge?: { into: string[]; where: MergeWhere; ok: boolean; text: string };
  /** Geplanten Block länger gezogen: verlängern wie „+30“ (extend.ts) statt einfach die Zeit zu setzen */
  extend?: boolean;
  /** Vorschau in Teilen (Verlängern über einen Termin hinweg: Teil davor, Fortsetzung danach, nachrückende Teile) */
  pieces?: { date: string; start: number; end: number }[];
}

export const H = 44; // Pixel pro Stunde

/** Bewegung (px), bis zu der eine Berührung noch als Antippen gilt */
const TAP_SLOP = 10;

/**
 * Antippen eines Eintrags öffnet sofort beim Loslassen des Fingers (pointerup) – ohne auf den von iOS nachgereichten
 * Klick zu warten (der kommt verzögert oder gar nicht, wenn iOS die Berührung als „Hover“ wertet oder sie wegen
 * des Halte-Timers fürs Ziehen beobachtet). Der nachgereichte Klick wird dann unterdrückt (touchend.preventDefault,
 * zusätzlich ignoriert). Maus und Tastatur öffnen weiter per Klick.
 */
function useTap() {
  const down = useRef<{ id: number; x: number; y: number; key: string } | null>(null);
  const handled = useRef<{ key: string; t: number } | null>(null);
  const recent = (key: string) => !!handled.current && handled.current.key === key && performance.now() - handled.current.t < 800;
  return (key: string, open: (anchor: DOMRect) => void) => ({
    onPointerDownCapture: (e: ReactPointerEvent) => {
      down.current = e.pointerType === 'mouse' ? null : { id: e.pointerId, x: e.clientX, y: e.clientY, key };
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const d = down.current;
      down.current = null;
      if (!d || d.id !== e.pointerId || d.key !== key || Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP) return;
      handled.current = { key, t: performance.now() };
      open(e.currentTarget.getBoundingClientRect());
    },
    onPointerCancel: () => { down.current = null; },
    onTouchEnd: (e: ReactTouchEvent) => { if (recent(key) && e.cancelable) e.preventDefault(); },
    onClick: (e: ReactMouseEvent<HTMLElement>) => {
      if (recent(key)) { handled.current = null; return; }
      open(e.currentTarget.getBoundingClientRect());
    },
  });
}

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

export const colorOf = (data: Data, b: Block) => {
  const c = b.source.type === 'goal' ? data.goals.find(g => g.id === b.source.id)?.color
    : b.source.type === 'project' ? safeHex(data.projectTasks?.find(t => t.id === b.source.id)?.color) : undefined;
  // Ziel-Farbe ggf. auf das aktive Farbprofil abgebildet (Einstellung „Eintragsfarben an Profil anpassen“)
  return c ? displayColor(data.settings, c) : TASK_COLOR;
};

/** Farbe eines Apple-Termins (Kalenderfarbe; nur echte Hex-Farben gelangen in CSS). */
export const externalColor = (_data: Data, x: ExternalEvent) => safeHex(x.color) ?? 'var(--event)';

/** Endgültige Farbe eines Eintrags – die einzige Stelle, an der Einträge ihre Farbe bekommen. */
export const itemColor = (data: Data, it: Item | { kind: 'event'; ev: FixedEvent } | { kind: 'block'; b: Block } | { kind: 'external'; x: ExternalEvent }) =>
  // Zugewiesener Apple-Kalender (Ziel/Aufgabe bzw. Termin) gibt die Farbe vor – wie in Apple Kalender
  it.kind === 'block' ? blockCalendarColor(data, it.b) ?? colorOf(data, it.b)
    : it.kind === 'external' ? externalColor(data, it.x)
    : eventCalendarColor(data, it.ev) ?? 'var(--event)';

interface Props {
  data: Data;
  date: string;
  ws: string;
  now: Now;
  lo: number;
  hi: number;
  drag: Drag | null;
  colRef: (el: HTMLDivElement | null) => void;
  onItemDown: (e: ReactPointerEvent, it: Item, date: string, mode: DragMode) => void;
  /** Antippen eines Eintrags; anchor = Rechteck des Eintrags (für das Popup daneben) */
  onItemClick: (s: Selection, anchor: DOMRect) => void;
  onEmptyClick: (date: string, clientY: number) => void;
  /** Drücken auf freier Fläche (Ziehen = Eintrag mit Länge anlegen) */
  onEmptyDown?: (e: ReactPointerEvent, date: string) => void;
  /** Vorschau beim Anlegen per Ziehen (endDate: über mehrere Tage aufgezogen) */
  creating?: DayRange | null;
}

/** „10:00–11:00“ bzw. mehrtägig „Mo 14:00 – Di 10:00“ */
const rangeText = (r: DayRange) =>
  r.endDate && r.endDate > r.date
    ? `${WEEKDAYS[weekdayOf(r.date)]} ${minToHm(r.start)} – ${WEEKDAYS[weekdayOf(r.endDate)]} ${minToHm(r.end)}`
    : `${minToHm(r.start)}–${minToHm(r.end)}`;

/** Eine Tagesspalte des Kalenders – gemeinsam genutzt von Wochen- und Tagesansicht. */
export function DayColumn({ data, date: d, ws, now, lo, hi, drag, colRef, onItemDown, onItemClick, onEmptyClick, onEmptyDown, creating }: Props) {
  const y = (m: number) => ((m - lo) / 60) * H;
  const highlightApple = !!data.settings.highlightApple;
  const recurring = useMemo(() => recurringExternal(data.external), [data.external]);
  const xr = useMemo(() => externalRanges(data.external), [data.external]);
  const tap = useTap();
  const iconsOf = (it: Item) => <EntryIcon icons={entryIcons(it, { highlightApple, recurringExternal: recurring })} />;
  const dayBlocks = data.blocks.filter(b => b.date === d && b.weekStart === ws);
  const groups = goalGroups(dayBlocks);
  const inGroup = new Set(groups.flat().map(b => b.id));
  const items: Item[] = [
    ...activeEvents(data, d, { external: false }).map(ev => ({ key: ev.id, kind: 'event' as const, ev, start: ev.start, end: ev.end, lane: 0, lanes: 1 })),
    // Apple-Termine: immer sichtbar (auch an Abwesenheitstagen), ganztägige stehen im Tageskopf
    ...externalOn(data, d, false).map(x => ({ key: `ext:${x.id}`, kind: 'external' as const, x, start: x.start, end: Math.max(x.end, x.start + 15), lane: 0, lanes: 1 })),
    ...dayBlocks.filter(b => !inGroup.has(b.id)).map(b => ({ key: b.id, kind: 'block' as const, b, start: b.start, end: b.end, lane: 0, lanes: 1 })),
    // Zielblock mit Aufgaben: ein äußerer Block, die Teile darin (siehe unten)
    ...groups.map(g => ({ key: `grp:${g[0].id}`, kind: 'block' as const, b: g[0], group: g, start: g[0].start, end: g[g.length - 1].end, lane: 0, lanes: 1 })),
  ];

  // Zeitfenster an Orten: farbiger Hintergrundstreifen mit Namen (blockieren nichts, liegen unter den Einträgen)
  const wins = windowsOn(data, d);

  // Vorschau beim Ziehen bzw. Aufziehen: Abschnitt an diesem Tag (mehrtägig: an jedem berührten Tag)
  const dragSeg = drag && rangeSegment(drag, d);
  const createSeg = creating && rangeSegment(creating, d);

  return (
    <div ref={colRef} className={'day' + (d < now.date ? ' past' : '') + (absenceOn(data, d) ? ' absent' : '')} data-date={d}
      onPointerDown={e => { if (e.target === e.currentTarget) onEmptyDown?.(e, d); }}
      onClick={e => { if (e.target === e.currentTarget) onEmptyClick(d, e.clientY); }}>
      {wins.map(w => {
        const p = placeById(data, w.placeId)!;
        const top = y(Math.max(w.start, lo)), bottom = y(Math.min(w.end, hi));
        if (bottom <= top) return null;
        // Ziehbar wie ein Termin: am Namen verschieben (auch über Tage), am unteren Rand die Länge ändern.
        // Die Fläche selbst bleibt durchlässig – Tippen ins Fenster legt dort einen Eintrag an.
        const it: Item = { key: `win:${w.id}`, kind: 'event', ev: w, start: w.start, end: w.end, lane: 0, lanes: 1 };
        const full = w.date ? data.events.find(x => x.id === w.id) ?? w : w;
        const edge = segmentEdges(full, d);
        const span = isMultiDay(full) ? rangeText({ date: full.date!, start: full.start, endDate: full.endDate, end: full.end }) : `${minToHm(w.start)}–${minToHm(w.end)}`;
        return (
          <div key={it.key} className={'place-window' + (edge.first ? '' : ' cont-before') + (edge.last ? '' : ' cont-after') + (drag?.key === it.key ? ' dragging' : '')}
            data-window={w.id} style={{ top, height: bottom - top, ['--c' as string]: safeHex(p.color) ?? 'var(--event)' }}
            title={`Zeitfenster ${p.name} ${span}`}>
            <button type="button" className="place-window-label" aria-label={`Zeitfenster ${p.name} ${span}`}
              onPointerDown={e => onItemDown(e, it, d, 'move')}
              {...tap(it.key, a => onItemClick({ kind: 'event', id: w.id, date: d }, a))}>
              {!edge.first && '… '}📍 {p.name}
            </button>
            {edge.last && <i className="rs place-window-rs" aria-hidden onPointerDown={e => { e.stopPropagation(); onItemDown(e, it, d, 'resize'); }} />}
          </div>
        );
      })}
      {layout(items).map(it => {
        const style: CSSProperties = {
          top: y(it.start), height: Math.max(16, y(it.end) - y(it.start) - 2),
          left: `${(it.lane / it.lanes) * 100}%`, width: `calc(${100 / it.lanes}% - 3px)`,
        };
        const time = `${minToHm(it.start)}–${minToHm(it.end)}`;
        const short = it.end - it.start < 45;
        // Ort nur, wenn genug Platz ist (ab 60 min)
        const loc = (l?: string) => (l && it.end - it.start >= 60 ? <span className="loc">📍 {l}</span> : null);
        const dragging = (drag?.key === it.key ? ' dragging' : '')
          + (it.kind === 'block' && drag?.merge && (it.group ?? [it.b]).some(x => drag.merge!.into.includes(x.id)) ? ' merge-target' : '');
        const handle = (
          <i className="rs" aria-hidden onPointerDown={e => { e.stopPropagation(); onItemDown(e, it, d, 'resize'); }} />
        );
        if (it.kind === 'external') {
          const x = it.x;
          // Mehrtägiger Apple-Termin (je Tag zerlegt): verbundene Abschnitte, Zeitraum des ganzen Termins
          const r = xr.get(occurrenceKey(x));
          const first = !r?.multi || r.date === d, last = !r?.multi || r.endDate === d;
          const span = r?.multi ? rangeText({ date: r.date, start: r.start, endDate: r.endDate, end: r.end }) : `${minToHm(x.start)}–${minToHm(x.end)}`;
          return (
            <button key={it.key} className={'item ext' + (highlightApple ? ' apple-hl' : '') + (first ? '' : ' cont-before') + (last ? '' : ' cont-after')}
              style={{ ...style, ['--c' as string]: itemColor(data, it) }}
              title={`${x.title} ${span} · aus Apple Kalender: ${x.calendar}${x.location ? ` · ${x.location}` : ''}`}
              {...tap(it.key, a => onItemClick({ kind: 'external', id: x.id }, a))}>
              <b>{iconsOf(it)}{first ? '' : '… '}{x.title}</b>{!short && <span>{span}</span>}{loc(x.location)}
            </button>
          );
        }
        if (it.kind === 'event') {
          // Mehrtägiger Termin: ein Abschnitt je Tag, verbunden über die Tagesgrenzen; Längen-Griff nur am letzten Tag
          // it.ev ist der Abschnitt dieses Tages; Beginn/Ende des ganzen Termins stehen im Original
          const full = it.ev.date ? data.events.find(x => x.id === it.ev.id) ?? it.ev : it.ev;
          const multi = isMultiDay(full);
          const edge = segmentEdges(full, d);
          const span = multi ? rangeText({ date: full.date!, start: full.start, endDate: full.endDate, end: full.end }) : time;
          return (
            <button key={it.key} className={'item event draggable' + (edge.first ? '' : ' cont-before') + (edge.last ? '' : ' cont-after') + dragging}
              style={{ ...style, ['--c' as string]: itemColor(data, it) }} title={`${it.ev.title} ${span}`}
              onPointerDown={e => onItemDown(e, it, d, 'move')}
              {...tap(it.key, a => onItemClick({ kind: 'event', id: it.ev.id, date: d }, a))}>
              <b>{iconsOf(it)}{!edge.first && '… '}{eventTitle(data, it.ev)}</b>{!short && <span>{span}</span>}{loc((x => x.place?.name ?? x.location)(itemPlace(data, it.ev)))}
              {edge.last && handle}
            </button>
          );
        }
        const b = it.b;
        if (it.group) {
          // „Block im Block“: äußerer Zielblock (Ziel, Farbe, ganze Dauer), innen die Aufgaben-Teile nach ihrer Zeit;
          // freie Zielzeit bleibt leer. Am Ziel-Streifen links wird der ganze Block verschoben.
          const g = it.group;
          const goal = data.goals.find(x => x.id === b.source.id);
          const all = g.every(x => reschedulable(x));
          const done = g.every(x => x.status === 'done');
          const tasks = g.map(x => blockTask(data, x)?.title).filter(Boolean);
          return (
            <div key={it.key} className={'item block goal-outer' + (done ? ' done' : '') + (g.some(x => x.locked) ? ' locked' : '') + dragging}
              style={{ ...style, ['--c' as string]: itemColor(data, { kind: 'block', b: { ...b, projectTask: undefined } }) }}
              data-goal-block={b.source.id} title={`🎯 ${goal?.title ?? ''} ${time}${tasks.length ? ` · ${tasks.join(', ')}` : ''}`}>
              <button type="button" className={'goal-outer-label' + (all ? ' draggable' : '')} aria-label={`Ziel ${goal?.title ?? ''} ${time}`}
                onPointerDown={all ? e => onItemDown(e, it, d, 'move') : undefined}
                {...tap(it.key, a => onItemClick({ kind: 'block', id: (g.find(x => !x.projectTask) ?? g[0]).id }, a))}>
                <span>{done ? '✓ ' : ''}{goal?.title}</span>
              </button>
              {g.map(x => {
                const pt = blockTask(data, x);
                const top = y(x.start) - y(it.start);
                const h = Math.max(10, y(x.end) - y(x.start) - 1);
                const part: Item = { key: x.id, kind: 'block', b: x, start: x.start, end: x.end, lane: 0, lanes: 1 };
                const mv = reschedulable(x);
                const t = `${minToHm(x.start)}–${minToHm(x.end)}`;
                const label = pt ? pt.title : `${goal?.title ?? ''} (frei)`;
                return (
                  <button key={x.id} type="button" className={'inner ' + x.status + (pt ? '' : ' free') + (mv ? ' draggable' : '') + (drag?.key === x.id ? ' dragging' : '')}
                    style={{ top, height: h }} data-block={x.id} title={`${label} ${t}`} aria-label={`${label} ${t}`}
                    onPointerDown={mv ? e => { e.stopPropagation(); onItemDown(e, part, d, 'move'); } : undefined}
                    {...tap(x.id, a => onItemClick({ kind: 'block', id: x.id }, a))}>
                    {pt && <b>{x.status === 'done' ? '✓ ' : ''}{x.locked ? '📌 ' : ''}{pt.title}</b>}
                    {pt && h >= 30 && <span>{t}</span>}
                    {mv && <i className="rs" aria-hidden onPointerDown={e => { e.stopPropagation(); onItemDown(e, part, d, 'resize'); }} />}
                  </button>
                );
              })}
            </div>
          );
        }
        const movable = reschedulable(b);
        // Zielblock, der an einer Projektaufgabe arbeitet: Titel der Aufgabe, Farbe des Ziels, kleines Ziel-Label
        const goalOf = blockTask(data, b) ? data.goals.find(g => g.id === b.source.id) : undefined;
        return (
          <button key={it.key} data-block={b.id} className={`item block ${b.status}` + (movable ? ' draggable' : '') + dragging} title={`${titleOf(data, b)}${goalOf ? ` · 🎯 ${goalOf.title}` : ''} ${time}`}
            style={{ ...style, ['--c' as string]: itemColor(data, it) }}
            onPointerDown={movable ? e => onItemDown(e, it, d, 'move') : undefined}
            {...tap(it.key, a => onItemClick({ kind: 'block', id: b.id }, a))}>
            <b>{iconsOf(it)}{b.status === 'done' && b.source.type === 'goal' ? '✓ ' : ''}{b.locked ? '📌 ' : ''}{titleOf(data, b)}</b>{goalOf && !short && <span className="goal-tag">🎯 {goalOf.title}</span>}{!short && <span>{time}</span>}{loc((x => x.place?.name ?? x.location)(blockLocation(data, b)))}
            {movable && handle}
          </button>
        );
      })}
      {drag?.pieces && drag.pieces.filter(p => p.date === d).map((p, i) => (
        <div key={`piece${i}`} className="item ghost piece" data-ghost-piece="" style={{ top: y(p.start), height: Math.max(16, y(p.end) - y(p.start) - 2), ['--c' as string]: drag.color }}>
          <b>{i === 0 ? drag.title : `… ${drag.title}`}</b><span className="ghost-time">{minToHm(p.start)}–{minToHm(p.end)}</span>
        </div>
      ))}
      {dragSeg && drag && !drag.pieces && (
        <div className={'item ghost' + (drag.kind === 'event' ? ' event' : '') + (drag.merge ? ' merge' + (drag.merge.ok ? '' : ' merge-bad') : '') + (drag.key.startsWith('win:') ? ' window' : '') + (dragSeg.first ? '' : ' cont-before') + (dragSeg.last ? '' : ' cont-after')}
          style={{ top: y(dragSeg.start), height: Math.max(16, y(dragSeg.end) - y(dragSeg.start) - 2), ['--c' as string]: drag.color }}>
          {drag.merge
            // Zusammenlegen: Vorschau des neuen Blocks bzw. Grund, warum es nicht geht
            ? <><b>{drag.merge.ok ? `⇲ ${drag.merge.text}` : drag.merge.text}</b>{drag.merge.ok && <span className="ghost-time">{drag.title} · {rangeText(drag)}</span>}</>
            : <><b>{drag.title}</b><span className="ghost-time">{rangeText(drag)}{drag.series ? ' · wöchentlich' : ''}</span></>}
        </div>
      )}
      {createSeg && creating && (
        <div className={'item ghost create' + (createSeg.first ? '' : ' cont-before') + (createSeg.last ? '' : ' cont-after')} aria-hidden
          style={{ top: y(createSeg.start), height: Math.max(16, y(createSeg.end) - y(createSeg.start) - 2) }}>
          <b>Neuer Eintrag</b>
          <span className="ghost-time">{rangeText(creating)}</span>
        </div>
      )}
      {d === now.date && now.min >= lo && now.min <= hi && <div className="nowline" style={{ top: y(now.min) }} />}
    </div>
  );
}
