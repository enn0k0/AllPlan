import { memo, PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { absenceOn, externalOn, titleOf, urlaubLabel, weekDays } from './scheduler';
import { clamp, scrollParent, snap15, startGesture } from './dnd';
import { DayColumn, Drag, DragMode, externalColor, H, Item, itemColor, Selection } from './DayColumn';
import { addDays, minToHm, Now, nowInfo, parseISODate, weekdayOf, weekStartOf, WEEKDAYS } from './time';
import { Data } from './types';
import { moveOccurrence, resetOccurrence } from './exceptions';
import { rescheduleBlock } from './blockMove';
import { groupOf, moveGroup } from './goalgroup';
import { mergeGoalBlocks, mergeTargetAt, planMerge } from './goalmerge';
import { EstimateChange, planExtendTo } from './extend';
import { dragRange, tapRange } from './gridCreate';
import { absMin, DayRange, dragRangeDays, fromAbs, isMultiDay, moveRange, resizeRangeEnd, withRange } from './multiday';
import { paneProps, reducedMotion } from './swipe';
import { panes } from './carousel';
import { EntryIcon, entryIcons } from './entryIcon';
import { TODAY_PAD } from './today';
import { allDayOn, allDayText, daySegment, DaySpan, moveDays, resizeDays, withDays } from './allday';
import { eventTitle, isWindow, windowColor } from './places';
import { externalRanges, occurrenceKey } from './spans';

export type { Selection } from './DayColumn';

/**
 * Angeklickte (oder aufgezogene) freie Stelle im Kalender; ohne `end` gilt die Standarddauer.
 * `endDate`: in der Wochenansicht über mehrere Tage aufgezogen (end gilt an diesem Tag).
 */
export interface CreateAt { date: string; start: number; end?: number; endDate?: string; allDay?: boolean }

/** Ziehen eines eigenen ganztägigen Termins in der Ganztagszeile (verschieben bzw. Ende ziehen). */
interface AllDayDrag extends DaySpan { id: string; mode: DragMode; from: DaySpan; title: string; color: string }

/** Bewegung (px), ab der ein lange gedrückter Finger als Ziehen gilt (vorher: Vorschau mit 1 Stunde) */
const CREATE_MOVE_PX = 8;

interface Props {
  data: Data;
  ws: string;
  now: Now;
  /** Eintrag angetippt; anchor = Rechteck des Eintrags (Popup daneben) */
  onSelect: (s: Selection, anchor?: DOMRect) => void;
  /** Ändert die Daten (und plant neu) – für Ziehen und Länge ändern */
  update: (fn: (d: Data) => Data) => void;
  /** Klick in eine freie Stelle bzw. Bereich aufgezogen */
  onCreate: (at: CreateAt) => void;
  /** Angezeigte Tage; Standard: die ganze Woche ab ws */
  days?: string[];
  /** Zeitraster so scrollen, dass `min` oben steht – bei jedem neuen `key` (z. B. „Heute“) */
  scrollTo?: GridScroll | null;
  /** gewählter Tag: ist er heute, wird die Heute-Markierung im Tageskopf hervorgehoben */
  focusDay?: string;
  /** Block per Ende-Ziehen verlängert: Schätzung einer Projektaufgabe ist gewachsen (siehe extend.ts) */
  onEstimate?: (e: EstimateChange) => void;
}

/** Rückmeldungen der Tagesspalten – über eine stabile Hülle, damit memoisierte Spalten nicht neu rendern */
interface ColumnHandlers {
  colRef: (date: string, el: HTMLDivElement | null) => void;
  onItemDown: (e: ReactPointerEvent, it: Item, date: string, mode: DragMode) => void;
  onItemClick: (s: Selection, anchor: DOMRect) => void;
  onEmptyDown: (e: ReactPointerEvent, date: string) => void;
  onEmptyClick: (date: string, clientY: number) => void;
}

interface ColumnsProps {
  data: Data;
  /** Tage dieser Seite, mit Komma verbunden (Zeichenkette statt Liste: bleibt beim Umschalten gleich → memo greift) */
  daysKey: string;
  ws: string;
  now: Now;
  lo: number;
  hi: number;
  drag: Drag | null;
  creating: DayRange | null;
  h: ColumnHandlers;
}

/** Tagesspalten einer Karussellseite (aktuelle Woche/Tag oder Nachbar). */
const Columns = memo(function Columns({ data, daysKey, ws, now, lo, hi, drag, creating, h }: ColumnsProps) {
  return <>{daysKey.split(',').map(d => (
    <DayColumn key={d} data={data} date={d} ws={ws} now={now} lo={lo} hi={hi} drag={drag} creating={creating}
      colRef={el => h.colRef(d, el)} onItemDown={h.onItemDown} onItemClick={h.onItemClick} onEmptyDown={h.onEmptyDown} onEmptyClick={h.onEmptyClick} />
  ))}</>;
});

/** Scroll-Anforderung für das Zeitraster */
export interface GridScroll { min: number; key: number }

/**
 * Scrollt das Zeitraster, in dem `el` liegt, so, dass die Minute `min` direkt unter dem (klebenden) Tageskopf steht.
 * `pad`: etwas Luft, damit die Stundenbeschriftung sichtbar bleibt; `extend`: bei späten Stunden unten Platz anhängen,
 * statt am Ende des Rasters stehen zu bleiben. Wiederverwendbar für alle Raster (Tag/Woche).
 */
export function scrollGridTo(el: Element | null, min: number, pad = 8, extend = true, smooth = false) {
  const grid = (el?.closest('.week') ?? el) as HTMLElement | null;
  const box = grid && scrollParent(grid);
  if (!grid || !box) return;
  const want = Math.max(0, (min / 60) * H - pad);
  // Späte Stunden: unten so viel Platz anhängen, dass die gewünschte Stunde trotzdem oben stehen kann
  grid.style.paddingBottom = '';
  const short = want - (box.scrollHeight - box.clientHeight);
  if (extend && short > 0) grid.style.paddingBottom = `${Math.ceil(short)}px`;
  if (smooth && !reducedMotion() && typeof box.scrollTo === 'function') box.scrollTo({ top: want, behavior: 'smooth' });
  else box.scrollTop = want;
}

/** Kalenderraster mit beliebig vielen Tagesspalten (Woche = 7, Tag = 1). */
export const WeekView = memo(WeekViewImpl);

function WeekViewImpl({ data, ws, now, onSelect, update, onCreate, days: daysProp, scrollTo, focusDay, onEstimate }: Props) {
  const days = daysProp ?? weekDays(ws);
  const st = data.settings;
  // Das Raster zeigt immer den ganzen Tag (0–24 Uhr); beim Öffnen steht der Tagesbeginn oben.
  // Stunden außerhalb des Planungsfensters (dayStart–dayEnd) sind leicht abgedunkelt.
  const lo = 0, hi = 24 * 60;
  const y = (m: number) => ((m - lo) / 60) * H;
  const hours = Array.from({ length: (hi - lo) / 60 }, (_, i) => lo / 60 + i);
  const root = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useLayoutEffect(() => {
    const first = !opened.current;
    opened.current = true;
    // Beim Öffnen der Ansicht steht der Tagesbeginn oben (nicht bei jedem Tageswechsel);
    // eine Scroll-Anforderung (z. B. „Heute“) gilt beim Öffnen und bei jeder neuen Anforderung.
    // „Heute“ in schon offener Ansicht: weich hinscrollen
    if (scrollTo) scrollGridTo(root.current, scrollTo.min, TODAY_PAD, true, !first);
    else if (first) scrollGridTo(root.current, Math.floor(st.dayStart / 60) * 60, 10, false);
  }, [scrollTo?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setDrag = (dr: Drag | null) => { dragRef.current = dr; setDragState(dr); };
  const cols = useRef(new Map<string, HTMLDivElement>());
  // Nach dem Ziehen den darauf folgenden Klick (gleiche Geste) ignorieren; jede neue Berührung setzt das zurück.
  const suppressUntil = useRef(0);
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(null), 3500); return () => clearTimeout(t); }, [hint]);
  // Wöchentlicher Termin losgelassen: nachfragen „Nur dieser Termin“ / „Ganze Serie“ (Escape = abbrechen)
  const [ask, setAsk] = useState<{ dr: Drag; x: number; y: number } | null>(null);
  const lastPt = useRef({ x: 0, y: 0 });
  useEffect(() => {
    if (!ask) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAsk(null); setDrag(null); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [ask]);

  const minuteAt = (date: string, clientY: number) => {
    const el = cols.current.get(date);
    return el ? lo + ((clientY - el.getBoundingClientRect().top) / H) * 60 : lo;
  };
  const colAt = (x: number, fallback: string) => {
    let best = fallback, dist = Infinity;
    // nur die Spalten der aktuellen Seite (die Nachbarseiten des Karussells liegen außerhalb)
    for (const date of days) {
      const el = cols.current.get(date);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const dd = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      if (dd < dist) { dist = dd; best = date; }
    }
    return best;
  };

  const unchanged = ({ date, start, end, endDate, from }: Drag) =>
    date === from.date && start === from.start && end === from.end && (endDate ?? date) === (from.endDate ?? from.date);
  /** scope: bei wöchentlichen Terminen nur dieses Vorkommen ('one') oder die ganze Serie ('series', nur Uhrzeit). */
  const commit = (dr: Drag, scope: 'one' | 'series' = 'series') => {
    const { date, start, end, from } = dr;
    if (dr.merge) {
      // Auf einen Block desselben Ziels gezogen: zusammenlegen (siehe goalmerge.ts)
      const m = dr.merge;
      const ids = dr.group ?? [dr.id];
      const r = m.ok ? mergeGoalBlocks(data, m.into, ids, m.where, nowInfo()) : { error: m.text };
      if ('error' in r) { setHint(r.error); return; }
      update(d => { const x = mergeGoalBlocks(d, m.into, ids, m.where, nowInfo()); return 'data' in x ? x.data : d; });
      return;
    }
    if (unchanged(dr)) return;
    if (dr.kind === 'block' && dr.extend) {
      // Länger gezogen: wie „+30“ – Hindernisse (Termine, fixierte Blöcke) werden ausgespart, Rest danach (extend.ts)
      const r = planExtendTo(data, dr.id, end, nowInfo());
      if (r && 'error' in r) { setHint(r.error); return; }
      if (r?.estimate) onEstimate?.(r.estimate);
      update(d => { const x = planExtendTo(d, dr.id, end, nowInfo()); return x && 'data' in x ? x.data : d; });
      if (r && (r.crossed || r.estimate || /rutsch|kürzer/.test(r.message))) setHint(r.message);
      return;
    }
    if (dr.kind === 'block' && dr.group) {
      update(d => moveGroup(d, dr.group!, { date, start }));
    } else if (dr.kind === 'block') {
      update(d => rescheduleBlock(d, dr.id, { date, start, end }, nowInfo()));
    } else if (!dr.series) {
      update(d => ({ ...d, events: d.events.map(e => (e.id === dr.id ? withRange(e, { date, start, end, endDate: dr.endDate }) : e)) }));
    } else if (scope === 'one') {
      update(d => moveOccurrence(d, dr.id, from.date, date, start, end));
    } else {
      // Ganze Serie: nur die Uhrzeit; eine Ausnahme am gezogenen Vorkommen entfällt
      update(d => resetOccurrence({ ...d, events: d.events.map(e => (e.id === dr.id ? { ...e, start, end } : e)) }, dr.id, from.date));
      setHint(`Wöchentlicher Termin: Uhrzeit für die ganze Serie geändert (${minToHm(start)}–${minToHm(end)}).`);
    }
  };
  const choose = (scope: 'one' | 'series' | null) => {
    if (ask && scope) commit(ask.dr, scope);
    setAsk(null);
    setDrag(null);
  };

  const onItemDown = (e: ReactPointerEvent, it: Item, date: string, mode: DragMode) => {
    if (it.kind === 'external') return; // Apple-Termine sind nicht ziehbar
    const series = it.kind === 'event' && !it.ev.date;
    // Einmaliger Termin: ganzer Zeitraum (auch mehrtägig), nicht nur der Abschnitt dieses Tages
    // (it.ev ist bei mehrtägigen Terminen nur der Abschnitt dieses Tages)
    const once = it.kind === 'event' && !!it.ev.date ? data.events.find(x => x.id === it.ev.id) ?? it.ev : null;
    const full: DayRange = once ? { date: once.date!, start: once.start, end: once.end, endDate: isMultiDay(once) ? once.endDate : undefined }
      : { date, start: it.start, end: it.end };
    const base: Drag = {
      key: it.key, kind: it.kind, id: it.kind === 'event' ? it.ev.id : it.b.id, mode, series,
      title: it.kind === 'event' ? eventTitle(data, it.ev) : it.group ? data.goals.find(g => g.id === it.b.source.id)?.title ?? '' : titleOf(data, it.b),
      group: it.kind === 'block' && it.group ? it.group.map(b => b.id) : undefined,
      color: it.kind === 'event' && isWindow(it.ev) ? windowColor(data, it.ev) : itemColor(data, it),
      from: { ...full }, ...full,
    };
    const grab = minuteAt(date, e.clientY) - it.start;
    // Ganzer Zielblock (nicht ein innerer Teil eines „Block im Block“): über einem Block desselben Ziels zusammenlegen
    const mergeIds = mode === 'move' && it.kind === 'block' && it.b.source.type === 'goal' && (it.group || !groupOf(data.blocks, it.b.id))
      ? (it.group ?? [it.b]).map(b => b.id) : null;
    const dur = it.end - it.start;
    // Über Tagesgrenzen: einmalige Termine in der Wochenansicht (bzw. schon mehrtägige auch in der Tagesansicht)
    const cross = !!once && (!single || isMultiDay(once));
    // Griffstelle relativ zum Beginn des ganzen Termins (fortlaufende Minuten)
    const grabAbs = absMin(full.date, { date, min: minuteAt(date, e.clientY) }) - full.start;
    startGesture(e, {
      onStart: () => setDrag(base),
      onMove: (x, yy) => {
        lastPt.current = { x, y: yy };
        if (cross) {
          const target = single ? date : colAt(x, date);
          const r = mode === 'resize'
            ? resizeRangeEnd(full, { date: target, min: clamp(snap15(minuteAt(target, yy)), 0, hi) })
            : moveRange(full, fromAbs(target, snap15(minuteAt(target, yy) - grabAbs)));
          setDrag({ ...base, ...r, endDate: r.endDate });
          return;
        }
        if (mode === 'resize') {
          const end = clamp(snap15(minuteAt(date, yy)), it.start + 15, hi);
          // Geplanten Block länger ziehen: über Termine hinweg in Teilen (Vorschau zeigt sie), siehe extend.ts
          if (it.kind === 'block' && !it.group && it.b.status === 'planned' && end > it.end) {
            const p = planExtendTo(data, it.b.id, end, nowInfo());
            setDrag({ ...base, end, extend: true, pieces: p && !('error' in p) && p.crossed ? p.pieces : undefined });
            return;
          }
          setDrag({ ...base, end });
          return;
        }
        const target = colAt(x, date);
        const t = mergeIds && mergeTargetAt(data, mergeIds, target, minuteAt(target, yy));
        if (t) {
          const p = planMerge(data, t.keepIds, mergeIds, t.where, nowInfo());
          const into = data.blocks.filter(b => t.keepIds.includes(b.id));
          setDrag('error' in p
            ? { ...base, date: target, start: Math.min(...into.map(b => b.start)), end: Math.max(...into.map(b => b.end)), merge: { into: t.keepIds, where: t.where, ok: false, text: p.error } }
            : { ...base, date: p.date, start: p.start, end: p.end, merge: { into: t.keepIds, where: t.where, ok: true, text: 'Zusammenlegen' } });
          return;
        }
        const start = clamp(snap15(minuteAt(target, yy) - grab), lo, Math.max(lo, hi - dur));
        setDrag({ ...base, date: target, start, end: start + dur });
      },
      onEnd: ok => {
        const dr = dragRef.current;
        suppressUntil.current = performance.now() + 500;
        if (ok && dr && dr.series && !unchanged(dr)) { setAsk({ dr, ...lastPt.current }); return; } // Vorschau bleibt stehen
        setDrag(null);
        if (ok && dr) commit(dr);
      },
    });
  };

  // Drücken und Ziehen auf freier Fläche: Eintrag mit Länge anlegen (Maus sofort, Touch nach langem Drücken)
  const [creating, setCreatingState] = useState<DayRange | null>(null);
  const creatingRef = useRef<DayRange | null>(null);
  const setCreating = (c: DayRange | null) => { creatingRef.current = c; setCreatingState(c); };
  const onEmptyDown = (e: ReactPointerEvent, date: string) => {
    const anchor = minuteAt(date, e.clientY);
    const x0 = e.clientX, y0 = e.clientY;
    // Maus: Ziehen beginnt erst mit Bewegung. Touch: nach dem langen Drücken zunächst 1 Stunde, bis der Finger zieht.
    let moved = e.pointerType === 'mouse';
    startGesture(e, {
      onStart: () => setCreating({ date, ...dragRange(anchor, anchor, moved) }),
      onMove: (x, yy) => {
        if (!moved && Math.hypot(x - x0, yy - y0) > CREATE_MOVE_PX) moved = true;
        // Wochenansicht: über mehrere Tage aufziehen (z. B. Mo 14:00 bis Di 10:00); Tagesansicht: nur dieser Tag
        const cur = single ? date : colAt(x, date);
        setCreating(!moved ? { date, ...dragRange(anchor, anchor, false) }
          : cur === date ? { date, ...dragRange(anchor, minuteAt(date, yy)) }
          : dragRangeDays({ date, min: anchor }, { date: cur, min: minuteAt(cur, yy) }));
      },
      onEnd: ok => {
        const c = creatingRef.current;
        suppressUntil.current = performance.now() + 500;
        setCreating(null);
        if (ok && c) onCreate(c.endDate ? { date: c.date, start: c.start, end: c.end, endDate: c.endDate } : { date: c.date, start: c.start, end: c.end });
      },
    });
  };

  // Ganztagszeile: eigene ganztägige Termine über Tage ziehen bzw. am Ende verlängern (wie in Apple Kalender)
  const [adrag, setADragState] = useState<AllDayDrag | null>(null);
  const adragRef = useRef<AllDayDrag | null>(null);
  const setADrag = (a: AllDayDrag | null) => { adragRef.current = a; setADragState(a); };
  const onAllDayDown = (e: ReactPointerEvent, id: string, grab: string, mode: DragMode) => {
    const ev = data.events.find(x => x.id === id);
    if (!ev?.date) return; // wöchentliche: nur per Popup
    const from: DaySpan = ev.endDate && ev.endDate > ev.date ? { date: ev.date, endDate: ev.endDate } : { date: ev.date };
    const base: AllDayDrag = { id, mode, from, ...from, title: ev.title, color: itemColor(data, { kind: 'event', ev }) };
    startGesture(e, {
      onStart: () => setADrag(base),
      onMove: x => {
        const to = colAt(x, grab);
        setADrag({ ...base, ...(mode === 'resize' ? resizeDays(from, to) : moveDays(from, grab, to)) });
      },
      onEnd: ok => {
        const a = adragRef.current;
        suppressUntil.current = performance.now() + 500;
        setADrag(null);
        if (!ok || !a || (a.date === a.from.date && (a.endDate ?? a.date) === (a.from.endDate ?? a.from.date))) return;
        update(d => ({ ...d, events: d.events.map(x => (x.id === a.id ? withDays(x, a) : x)) }));
      },
    });
  };

  const suppressed = () => performance.now() < suppressUntil.current;
  const single = days.length === 1;

  // Karussell: vorige und nächste Seite (Tag bzw. Woche) liegen links/rechts daneben und gleiten beim Wischen mit.
  // Zeitachse und senkrechtes Scrollen teilen sich alle drei Seiten, die Stunden stehen also immer auf einer Höhe.
  const daysKey = days.join(',');
  const pages = useMemo(() => {
    const n = days.length;
    const shift = (k: number) => days.map(d => addDays(d, k * n));
    return panes(days, shift(-1), shift(1)).map(p => ({ ...p, daysKey: p.key.join(','), ws: p.off ? weekStartOf(p.key[0]) : ws }));
  }, [daysKey, ws]); // eslint-disable-line react-hooks/exhaustive-deps
  const allDays = useMemo(() => pages.flatMap(p => p.key), [pages]);

  // Stabile Rückmeldungen (rufen immer die aktuellen Funktionen auf), damit unveränderte Seiten nicht neu rendern
  const latest = useRef<ColumnHandlers>(null!);
  latest.current = {
    colRef: (d, el) => { if (el) cols.current.set(d, el); else cols.current.delete(d); },
    onItemDown,
    onItemClick: (s, anchor) => {
      // Nach dem Ziehen nicht öffnen; lange gedrückt und ohne Bewegung losgelassen = Antippen
      const dr = dragRef.current;
      if (suppressed() || (dr && !unchanged(dr))) return;
      onSelect(s, anchor);
    },
    onEmptyDown,
    onEmptyClick: (date, clientY) => {
      if (suppressed()) return;
      onCreate({ date, ...tapRange(minuteAt(date, clientY)) });
    },
  };
  const h = useMemo<ColumnHandlers>(() => ({
    colRef: (d, el) => latest.current.colRef(d, el),
    onItemDown: (...a) => latest.current.onItemDown(...a),
    onItemClick: (...a) => latest.current.onItemClick(...a),
    onEmptyDown: (...a) => latest.current.onEmptyDown(...a),
    onEmptyClick: (...a) => latest.current.onEmptyClick(...a),
  }), []);

  // Mehrtägige ganztägige Apple-Termine (je Tag zerlegt): als verbundene Abschnitte wie eigene mehrtägige
  const xr = useMemo(() => externalRanges(data.external), [data.external]);
  const headCell = (d: string) => {
    const away = absenceOn(data, d);
    const ghost = adrag && daySegment(adrag, d);
    return (
      <div key={d} className={'dh' + (d === now.date ? ' today' + (d === focusDay ? ' focus' : '') : '') + (away ? ' absent' : '')}
        onClick={e => {
          // freie Stelle der Ganztagszeile: ganztägigen Termin anlegen (wie in Apple Kalender)
          if (e.target !== e.currentTarget || suppressed()) return;
          onCreate({ date: d, start: 0, end: 24 * 60, allDay: true });
        }}>
        {!single && <>{WEEKDAYS[weekdayOf(d)]} <b>{parseISODate(d).getDate()}</b></>}
        {away && <span className="abs" title={`${urlaubLabel(away)} – es wird nichts automatisch geplant`}>🏖 {away.title}</span>}
        {allDayOn(data, d).map(ev => {
          const full = (ev.date && data.events.find(x => x.id === ev.id)) || ev;
          const seg = full.date ? daySegment(full as DaySpan, d) : { first: true, last: true };
          const movable = !!full.date;
          return (
            <button key={'own:' + ev.id} type="button" data-allday={ev.id}
              className={'allday own' + (movable ? ' draggable' : '') + (seg && !seg.first ? ' cont-before' : '') + (seg && !seg.last ? ' cont-after' : '') + (adrag?.id === ev.id ? ' dragging' : '')}
              style={{ ['--c' as string]: itemColor(data, { kind: 'event', ev }) }}
              title={`${ev.title} · ${full.date ? allDayText(full as DaySpan) : 'ganztägig · wöchentlich'}`}
              onPointerDown={movable ? e => onAllDayDown(e, ev.id, d, 'move') : undefined}
              onClick={e => { if (!suppressed()) onSelect({ kind: 'event', id: ev.id, date: d }, e.currentTarget.getBoundingClientRect()); }}>
              <EntryIcon icons={entryIcons({ kind: 'event', ev })} />{seg && !seg.first ? '… ' : ''}{ev.title}
              {movable && seg?.last && <i className="rs-x" aria-hidden onPointerDown={e => { e.stopPropagation(); onAllDayDown(e, ev.id, d, 'resize'); }} />}
            </button>
          );
        })}
        {ghost && adrag && (
          <div className={'allday own ghost' + (ghost.first ? '' : ' cont-before') + (ghost.last ? '' : ' cont-after')} aria-hidden
            style={{ ['--c' as string]: adrag.color }}>{ghost.first ? adrag.title : '…'}</div>
        )}
        {externalOn(data, d, true).map(x => {
          const r = xr.get(occurrenceKey(x));
          const first = !r?.multi || r.date === d, last = !r?.multi || r.endDate === d;
          return (
            <button key={x.id} type="button" className={'allday' + (first ? '' : ' cont-before') + (last ? '' : ' cont-after')} style={{ ['--c' as string]: externalColor(data, x) }}
              title={`${x.title} · ${r?.multi ? allDayText({ date: r.date, endDate: r.endDate }) : 'ganztägig'} · aus Apple Kalender: ${x.calendar}`} onClick={e => onSelect({ kind: 'external', id: x.id }, e.currentTarget.getBoundingClientRect())}>
              {/* wie bei Einträgen mit Uhrzeit: „Apple-Termine hervorheben“ zeigt das 🍎 */}
              <EntryIcon icons={entryIcons({ kind: 'external', x }, { highlightApple: !!st.highlightApple })} />{first ? '' : '… '}{x.title}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div ref={root} className={'week full' + (single ? ' single' : '')} onPointerDownCapture={() => { suppressUntil.current = 0; }}
      style={{ ['--h' as string]: `${H}px`, ['--n' as string]: days.length, ['--plan-a' as string]: `${y(st.dayStart)}px`, ['--plan-b' as string]: `${y(st.dayEnd)}px` }}>
      {/* Tagesansicht: Datum steht schon in der Wochenleiste – hier nur eine schmale Ganztagszeile (Abwesenheit, Apple ganztägig) */}
      {(!single || allDays.some(d => absenceOn(data, d) || externalOn(data, d, true).length || allDayOn(data, d).length)) && <div className={'week-head' + (single ? ' allday-row' : '')}>
        <div />
        <div className="car-clip">
          <div className="car-track">
            {pages.map(p => <div key={p.daysKey} {...paneProps(p.off, 'wpane')}>{p.key.map(headCell)}</div>)}
          </div>
        </div>
      </div>}
      <div className="week-body" style={{ height: y(hi) }}>
        {/* Zeitachse bleibt beim Wischen stehen; nur die Tagesspalten gleiten */}
        <div className="times">
          {hours.map(h => <div key={h} className={h * 60 < st.dayStart || h * 60 >= st.dayEnd ? 'off' : undefined} style={{ top: y(h * 60) }}>{h}:00</div>)}
        </div>
        <div className="car-clip">
          <div className="car-track">
            {pages.map(p => (
              <div key={p.daysKey} {...paneProps(p.off, 'wpane')}>
                <Columns data={data} daysKey={p.daysKey} ws={p.ws} now={now} lo={lo} hi={hi}
                  drag={p.off ? null : drag} creating={p.off ? null : creating} h={h} />
              </div>
            ))}
          </div>
        </div>
      </div>
      {ask && (
        <div className="ask-backdrop" onClick={() => choose(null)}>
          <div className="ask" role="dialog" aria-label="Wöchentlichen Termin ändern" onClick={e => e.stopPropagation()}
            style={{ left: clamp(ask.x - 100, 8, window.innerWidth - 208), top: clamp(ask.y + 12, 8, window.innerHeight - 140) }}>
            <p>„{ask.dr.title}“ ändern:</p>
            <button className="primary" autoFocus onClick={() => choose('one')}>Nur dieser Termin</button>
            <button onClick={() => choose('series')} title="Nur die Uhrzeit der ganzen Serie ändert sich">Ganze Serie</button>
            <button className="link" onClick={() => choose(null)}>Abbrechen (Esc)</button>
          </div>
        </div>
      )}
      {hint && <div className="toast hint" role="status" onClick={() => setHint(null)}>{hint}</div>}
    </div>
  );
}

export const weekLabel = (ws: string) => {
  const a = parseISODate(ws), b = parseISODate(addDays(ws, 6));
  return `${a.getDate()}.${a.getMonth() + 1}. – ${b.getDate()}.${b.getMonth() + 1}.${b.getFullYear()}`;
};
