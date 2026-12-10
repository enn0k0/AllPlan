import { KeyboardEvent, PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fmtDuration, pad } from './time';
import { hourValues, indexAt, joinTime, minuteValues, scrollFor, Span, splitTime, withEnd, withStart } from './wheel';

/** Höhe eines Eintrags im Drehrad (muss zu --wheel-item in styles.css passen) */
const ITEM_H = 36;
/** Ruhezeit nach dem letzten scroll-Ereignis, bis der Wert übernommen wird (falls kein `scrollend`) */
const SETTLE_MS = 140;

interface ColumnProps {
  values: readonly number[];
  index: number;
  label: string;
  format: (v: number) => string;
  onPick: (i: number) => void;
}

/**
 * Eine Spalte des Drehrads wie in iOS: natürlicher Bildlauf mit Einrasten (scroll-snap) und Schwung, Mausrad,
 * Ziehen mit der Maus, Antippen eines Werts, Tastatur (Pfeile, Bild↑/↓, Pos1/Ende). Der Wert wird übernommen,
 * sobald das Rad steht.
 */
function WheelColumn({ values, index, label, format, onPick }: ColumnProps) {
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(index);
  const liveRef = useRef(index);
  const indexRef = useRef(index);
  indexRef.current = index;
  const pick = useRef(onPick);
  pick.current = onPick;
  const settle = useRef<ReturnType<typeof setTimeout>>();
  /** Rad wird gerade von uns (nicht vom Nutzer) gedreht */
  const programmatic = useRef(false);
  const finger = useRef(false);
  const mouse = useRef<{ id: number; y0: number; top0: number; moved: boolean } | null>(null);
  const mounted = useRef(false);

  const show = (i: number) => { if (i !== liveRef.current) { liveRef.current = i; setLive(i); } };

  // Neuer Wert von außen (oder nach Übernahme): Rad dorthin drehen – beim ersten Mal sofort
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const want = scrollFor(index, ITEM_H);
    show(index);
    if (Math.abs(el.scrollTop - want) < 1) return;
    if (!mounted.current || typeof el.scrollTo !== 'function') el.scrollTop = want;
    else if (!finger.current && !mouse.current) { programmatic.current = true; el.scrollTo({ top: want, behavior: 'smooth' }); }
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { mounted.current = true; return () => clearTimeout(settle.current); }, []);

  const done = () => {
    const el = box.current;
    if (!el || finger.current || mouse.current) return;
    const i = indexAt(el.scrollTop, ITEM_H, values.length);
    if (programmatic.current) { programmatic.current = false; if (i === indexRef.current) return; }
    if (i !== indexRef.current) pick.current(i);
    else if (Math.abs(el.scrollTop - scrollFor(i, ITEM_H)) > 1) el.scrollTo?.({ top: scrollFor(i, ITEM_H), behavior: 'smooth' });
  };
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    show(indexAt(el.scrollTop, ITEM_H, values.length));
    clearTimeout(settle.current);
    settle.current = setTimeout(done, SETTLE_MS);
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const end = () => { clearTimeout(settle.current); done(); };
    el.addEventListener('scrollend', end);
    return () => el.removeEventListener('scrollend', end);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (i: number) => {
    const j = Math.max(0, Math.min(values.length - 1, i));
    if (j !== index) pick.current(j);
  };
  const onKey = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.round(values.length / 4));
    const k: Record<string, number> = { ArrowUp: index - 1, ArrowDown: index + 1, PageUp: index - page, PageDown: index + page, Home: 0, End: values.length - 1 };
    if (!(e.key in k)) return;
    e.preventDefault();
    go(k[e.key]);
  };

  // Maus: Ziehen dreht das Rad, Klick auf einen Wert wählt ihn (Touch nutzt den normalen Bildlauf)
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !box.current) return;
    e.preventDefault();
    box.current.focus({ preventScroll: true });
    mouse.current = { id: e.pointerId, y0: e.clientY, top0: box.current.scrollTop, moved: false };
    box.current.setPointerCapture?.(e.pointerId);
    box.current.classList.add('grab');
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const m = mouse.current, el = box.current;
    if (!m || !el || m.id !== e.pointerId) return;
    if (Math.abs(e.clientY - m.y0) > 3) m.moved = true;
    el.scrollTop = m.top0 - (e.clientY - m.y0);
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    const m = mouse.current, el = box.current;
    if (!m || !el || m.id !== e.pointerId) return;
    mouse.current = null;
    el.classList.remove('grab');
    if (!m.moved) {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (t) { go(Number(t.dataset.i)); return; }
    }
    const i = indexAt(el.scrollTop, ITEM_H, values.length);
    el.scrollTo?.({ top: scrollFor(i, ITEM_H), behavior: 'smooth' });
    clearTimeout(settle.current);
    settle.current = setTimeout(done, SETTLE_MS * 2);
  };

  return (
    <div ref={box} className="wheel-col" role="spinbutton" tabIndex={0} aria-label={label}
      aria-valuenow={values[live]} aria-valuetext={format(values[live])} aria-valuemin={values[0]} aria-valuemax={values[values.length - 1]}
      onScroll={onScroll} onKeyDown={onKey}
      onTouchStart={() => { finger.current = true; programmatic.current = false; }}
      onTouchEnd={() => { finger.current = false; clearTimeout(settle.current); settle.current = setTimeout(done, SETTLE_MS); }}
      onTouchCancel={() => { finger.current = false; }}
      onWheel={() => { programmatic.current = false; }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      {values.map((v, i) => (
        <div key={v} data-i={i} className={'wheel-item' + (i === live ? ' on' : '')} aria-hidden>{format(v)}</div>
      ))}
    </div>
  );
}

const HOURS = hourValues();
const HOURS_END = hourValues(true);
const MINUTES = minuteValues();

/** Drehrad für eine Uhrzeit (Stunde : Minute in 5-min-Schritten). `allow24`: auch 24:00 (Ende eines Tages). */
export function TimeWheel({ value, onChange, label, allow24 = false }: { value: number; onChange: (min: number) => void; label: string; allow24?: boolean }) {
  const { h, m } = splitTime(value);
  const hours = allow24 ? HOURS_END : HOURS;
  return (
    <div className="twheel" role="group" aria-label={label}>
      <WheelColumn values={hours} index={Math.min(h, hours.length - 1)} label={`${label}: Stunde`} format={pad}
        onPick={i => onChange(joinTime(hours[i], m))} />
      <span className="twheel-colon" aria-hidden>:</span>
      <WheelColumn values={MINUTES} index={MINUTES.indexOf(m)} label={`${label}: Minute`} format={pad}
        onPick={i => onChange(joinTime(h, MINUTES[i]))} />
    </div>
  );
}

/** Zwei Drehräder Beginn/Ende; Ende bleibt nach dem Beginn (Beginn ändern behält die Dauer). */
export function TimeRangeWheel({ value, onChange }: { value: Span; onChange: (r: Span) => void }) {
  return (
    <div className="trange">
      <div className="trange-col">
        <span className="trange-label">Beginn</span>
        <TimeWheel label="Beginn" value={value.start} onChange={s => onChange(withStart(value, s))} />
      </div>
      <span className="trange-dash" aria-hidden>–</span>
      <div className="trange-col">
        <span className="trange-label">Ende</span>
        <TimeWheel label="Ende" allow24 value={value.end} onChange={e => onChange(withEnd(value, e))} />
      </div>
      <p className="trange-dur" aria-live="polite">Dauer {fmtDuration(value.end - value.start)}</p>
    </div>
  );
}
