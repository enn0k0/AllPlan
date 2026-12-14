/**
 * Bausteine für die Eintrags-Popups (BlockDialog, EventDialog, ExternalDialog): Kopf mit Farbe, Typ-Symbol und Titel,
 * Angaben-Liste (Symbol | Wert) und Zeit-Bearbeitung mit Drehrädern. Einheitliches Aussehen für alle Eintragsarten.
 */
import { CSSProperties, ReactNode } from 'react';
import { EntryIcon, EntryIconInfo } from './entryIcon';
import { alarmsText } from './extras';
import { safeUrl } from './Details';
import { addDays, fmtDuration, minToHm, parseISODate } from './time';
import { CalendarExtras } from './types';
import { TimeRangeWheel, TimeWheel } from './TimeWheel';
import { DayRange, rangeMinutes, withEndDate, withStartDate } from './multiday';
import { Span } from './wheel';
import { ChevronLeft, ChevronRight } from './icons';

function Ic({ children }: { children: ReactNode }) {
  return (
    <svg className="pm-ic" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">{children}</svg>
  );
}
export const MetaIcons = {
  date: <Ic><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4" /></Ic>,
  time: <Ic><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Ic>,
  repeat: <Ic><path d="M17 2.5 20.5 6 17 9.5" /><path d="M3.5 11V10a4 4 0 0 1 4-4h13" /><path d="M7 21.5 3.5 18 7 14.5" /><path d="M20.5 13v1a4 4 0 0 1-4 4h-13" /></Ic>,
  status: <Ic><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.2 2.4 2.3 4.6-4.8" /></Ic>,
  place: <Ic><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></Ic>,
  alarm: <Ic><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15Z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></Ic>,
  notes: <Ic><path d="M5 4.5h14M5 9.5h14M5 14.5h14M5 19.5h9" /></Ic>,
  link: <Ic><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></Ic>,
  edit: <Ic><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z" /><path d="m13.5 6.5 4 4" /></Ic>,
};

/** Kopf: Farbbalken in der Farbe des Eintrags, Typ-Symbol und Titel (das X setzt Popup daneben). */
export function PopupHead({ color, icons, title }: { color: string; icons: readonly EntryIconInfo[]; title: ReactNode }) {
  return (
    <div className="pop-head" style={{ ['--c' as string]: color }}>
      <i className="pop-bar" aria-hidden />
      <h3>{icons.length > 0 && <span className="pop-icons"><EntryIcon icons={icons} /></span>}<span className="pop-title">{title}</span></h3>
    </div>
  );
}

/** Eine Zeile der Angaben: Symbol (mit Vorlesetext) und Wert. */
export function MetaRow({ icon, label, children, className = '', style }: { icon: ReactNode; label: string; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div className={'pm-row ' + className} style={style}>
      <dt title={label}>{icon}<span className="sr-only">{label}</span></dt>
      <dd>{children}</dd>
    </div>
  );
}

export const Meta = ({ children }: { children: ReactNode }) => <dl className="pop-meta">{children}</dl>;

/** Datum lang, z. B. „Mittwoch, 11. Dezember“ */
export const fmtLongDay = (s: string) =>
  parseISODate(s).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });

/** Zeitspanne mit Dauer: „10:00 – 11:30“ · „1 h 30 min“ */
export function TimeText({ start, end }: Span) {
  return <><span className="pm-time">{minToHm(start)} – {minToHm(end)}</span><span className="pm-sub">{fmtDuration(end - start)}</span></>;
}

/** Ort, Erinnerung, Notiz, Link als Angaben-Zeilen. */
export function ExtrasRows({ x }: { x: CalendarExtras }) {
  const url = x.url && safeUrl(x.url);
  return (
    <>
      {x.location && <MetaRow icon={MetaIcons.place} label="Ort">{x.location}</MetaRow>}
      {!!x.alarms?.length && <MetaRow icon={MetaIcons.alarm} label="Erinnerung">{alarmsText(x.alarms)} vorher</MetaRow>}
      {x.notes && <MetaRow icon={MetaIcons.notes} label="Notiz" className="pm-notes">{x.notes}</MetaRow>}
      {x.url && <MetaRow icon={MetaIcons.link} label="Link">{url ? <a href={url} target="_blank" rel="noopener noreferrer">{x.url}</a> : x.url}</MetaRow>}
    </>
  );
}

/** Tag vor/zurück; das Datum selbst ist zusätzlich ein Datumsfeld (springt weiter weg). */
export function DateStepper({ value, onChange, min, max }: { value: string; onChange: (d: string) => void; min?: string; max?: string }) {
  return (
    <div className="dstep" role="group" aria-label="Datum">
      <button type="button" className="dstep-btn" aria-label="Einen Tag früher" disabled={!!min && value <= min} onClick={() => onChange(addDays(value, -1))}><ChevronLeft /></button>
      <label className="dstep-day">
        <span>{fmtLongDay(value)}</span>
        <input type="date" aria-label="Datum wählen" value={value} min={min} max={max}
          onClick={e => { try { e.currentTarget.showPicker?.(); } catch { /* nicht überall erlaubt */ } }} onChange={e => e.target.value && onChange(e.target.value)} />
      </label>
      <button type="button" className="dstep-btn" aria-label="Einen Tag später" disabled={!!max && value >= max} onClick={() => onChange(addDays(value, 1))}><ChevronRight /></button>
    </div>
  );
}

/** Zeit-Bearbeitung im Popup: optional Datum, dann Beginn/Ende als Drehräder. */
export function TimeEditor({ date, onDate, minDate, maxDate, span, onSpan, children, noTime }: {
  date?: string; onDate?: (d: string) => void; minDate?: string; maxDate?: string;
  span: Span; onSpan: (r: Span) => void; children?: ReactNode;
  /** ganztägig: nur das Datum */
  noTime?: boolean;
}) {
  return (
    <div className="pop-edit">
      {date && onDate && <DateStepper value={date} onChange={onDate} min={minDate} max={maxDate} />}
      {!noTime && <TimeRangeWheel value={span} onChange={onSpan} />}
      {children}
    </div>
  );
}

/** Zeile „Zeit“, die beim Antippen die Drehräder öffnet (nur bei bearbeitbaren Einträgen). */
export function TimeRow({ span, editable, open, onToggle, extra, text }: {
  span: Span; editable: boolean; open: boolean; onToggle: () => void; extra?: ReactNode;
  /** statt „Beginn – Ende“ (z. B. RangeText bei mehrtägigen Terminen) */
  text?: ReactNode;
}) {
  const shown = text ?? <TimeText {...span} />;
  return (
    <MetaRow icon={MetaIcons.time} label="Zeit">
      {editable ? (
        <button type="button" className={'pm-timebtn' + (open ? ' on' : '')} aria-expanded={open} onClick={onToggle}
          title="Uhrzeit ändern">
          {shown}{MetaIcons.edit}
        </button>
      ) : shown}
      {extra}
    </MetaRow>
  );
}

/**
 * Zeitraum eines festen Termins bearbeiten: Beginn-Datum, „Endet am“ (mehrtägig möglich) und Uhrzeiten.
 * Eintägig: die gewohnten gekoppelten Drehräder (Ende bleibt nach dem Beginn). Mehrtägig: Beginn und Ende
 * unabhängig, das Ende gilt am Endtag. Beginn-Datum ändern verschiebt den ganzen Termin (Dauer bleibt).
 */
export function RangeEditor({ value, onChange, children, endDateLabel = 'Endet am', allDay }: {
  value: DayRange; onChange: (r: DayRange) => void; children?: ReactNode; endDateLabel?: string;
  /** ganztägig: nur erster und letzter Tag (keine Uhrzeiten) */
  allDay?: boolean;
}) {
  const last = value.endDate && value.endDate > value.date ? value.endDate : value.date;
  const multi = last > value.date;
  return (
    <div className="pop-edit range-edit">
      <DateStepper value={value.date} onChange={d => onChange(withStartDate(value, d))} />
      <div className="range-end-date">
        <span className="trange-label">{endDateLabel}</span>
        <DateStepper value={last} min={value.date} onChange={d => onChange(withEndDate(value, d))} />
      </div>
      {allDay ? null : multi ? (
        <div className="trange">
          <div className="trange-col">
            <span className="trange-label">Beginn</span>
            <TimeWheel label="Beginn" value={value.start} onChange={start => onChange({ ...value, start: Math.min(start, 24 * 60 - 5) })} />
          </div>
          <span className="trange-dash" aria-hidden>–</span>
          <div className="trange-col">
            <span className="trange-label">Ende</span>
            <TimeWheel label="Ende" allow24 value={value.end} onChange={end => onChange({ ...value, end })} />
          </div>
          <p className="trange-dur" aria-live="polite">Dauer {fmtDuration(rangeMinutes(value))}</p>
        </div>
      ) : (
        <TimeRangeWheel value={value} onChange={sp => onChange({ date: value.date, start: sp.start, end: sp.end })} />
      )}
      {children}
    </div>
  );
}

/** Kontrollkästchen „Ganztägig“ (wie in Apple Kalender) – Anlegen, Popup und Termin-Formular. */
export function AllDayToggle({ value, onChange }: { value: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="allday-toggle">
      <input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} />
      <span>Ganztägig</span>
    </label>
  );
}

/** „ganztägig“ bzw. „ganztägig · bis Mittwoch, 16. Dezember“ */
export function AllDayRangeText({ r }: { r: DayRange }) {
  const multi = !!r.endDate && r.endDate > r.date;
  return <><span className="pm-time">ganztägig</span>{multi && <span className="pm-sub">bis {fmtLongDay(r.endDate!)}</span>}</>;
}

/** „Mo, 14.12. 14:00 – Di, 15.12. 10:00“ bzw. eintägig wie TimeText. */
export function RangeText({ r }: { r: DayRange }) {
  if (!(r.endDate && r.endDate > r.date)) return <TimeText start={r.start} end={r.end} />;
  return <><span className="pm-time">{minToHm(r.start)} – {fmtLongDay(r.endDate)}, {minToHm(r.end)}</span><span className="pm-sub">{fmtDuration(rangeMinutes(r))}</span></>;
}
