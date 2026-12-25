import { useMemo, useState } from 'react';
import { isFocusBlock, titleOf } from './scheduler';
import { FocusRunner } from './FocusPanel';
import { sessionMinutes, sessionsIn, slotOf } from './focus';
import { blockLocation, resolveExtras, sourceOf } from './extras';
import { BlockExtrasForm } from './Details';
import { addDays, minToHm, nowInfo, weekdayOf } from './time';
import { reschedulable, rescheduleBlock } from './blockMove';
import { planExtend, planSplit, PlanResult, splitDefault, splitRange } from './extend';
import { Block, BlockStatus, CalendarExtras, Data, ExternalEvent, FocusRef } from './types';
import { assignedCalendar, safeHex } from './appleCalendars';
import { entryIcons, ENTRY_ICONS, recurringExternal } from './entryIcon';
import { appleCalendarLink, currentNav } from './appleLink';
import { itemColor } from './DayColumn';
import { AllDayRangeText, ExtrasRows, fmtLongDay, Meta, MetaIcons, MetaRow, PopupHead, RangeText, TimeEditor, TimeRow } from './PopupParts';
import { externalRange } from './spans';
import { Span } from './wheel';
import { adoptSlot, canAdopt, offSlot, slotLabel, slotOfBlock } from './rhythm';

type Update = (fn: (d: Data) => Data) => void;

const STATUS: Record<BlockStatus, string> = { planned: 'Geplant', done: 'Erledigt', skipped: 'Verschoben', missed: 'Verpasst' };
const FIELDS = ['location', 'notes', 'url', 'alarms'] as const;

/** Zeile „Apple-Kalender“ (nur wenn ein Kalender zugewiesen bzw. bekannt ist) */
export function CalendarRow({ name, color, suffix }: { name: string; color?: string; suffix?: string }) {
  return (
    <MetaRow icon={<i className="cal-dot pm-dot" aria-hidden />} label="Kalender" className="apple-cal-badge" style={{ ['--c' as string]: color ?? 'var(--event)' }}>
      <span className="pm-cal">Apple-Kalender „{name}“</span>
      {suffix && <span className="pm-sub">{suffix}</span>}
    </MetaRow>
  );
}

/** Inhalt des Popups beim Antippen eines geplanten Blocks: Status, Zeit (Drehräder), fixieren, Block-Felder („nur dieser Termin“). */
export function BlockDialog({ data, block, update, onClose, onOpenItem, onFocusDone, onMessage }: {
  data: Data; block: Block; update: Update; onClose: () => void;
  /** Kurze Rückmeldung nach Verlängern/Teilen (z. B. „+30 Min. – geht nach „Lunch“ um 13:30 weiter“) */
  onMessage?: (text: string) => void;
  /** Projektaufgabe im Bereich „Projekte“ öffnen (alte, erledigte Blöcke von Projektaufgaben) */
  onOpenItem?: (projectId: string, itemId: string) => void;
  /** Fokuszeit: Punkt erledigt (Projektaufgabe im Projektmanager abhaken, siehe FocusRunner) */
  onFocusDone?: (ref: FocusRef) => void;
}) {
  const [draft, setDraft] = useState<CalendarExtras>(() => Object.fromEntries(FIELDS.map(f => [f, block[f]])));
  const dirty = FIELDS.some(f => JSON.stringify(draft[f]) !== JSON.stringify(block[f]));
  const src = sourceOf(data, block);
  // geerbter Ort: Zeitfenster bzw. Ort der Quelle (ohne Block-Überschreibung)
  const inherited: CalendarExtras = { location: blockLocation(data, { ...block, location: undefined }).location, notes: src?.notes, url: src?.url, alarms: src?.alarms ?? data.settings.defaultAlarms };
  const movable = reschedulable(block);
  const planned = block.status === 'planned';
  const [editing, setEditing] = useState(false);
  const [span, setSpan] = useState<Span>({ start: block.start, end: block.end });
  const [date, setDate] = useState(block.date);
  const timeChanged = date !== block.date || span.start !== block.start || span.end !== block.end;
  const focus = isFocusBlock(data, block);
  const done = focus ? sessionsIn(data, block.date, block.start, block.end).filter(s => s.end != null) : [];
  // Verlängern („+15“ …) und Teilen (siehe extend.ts)
  const [extMsg, setExtMsg] = useState<string | null>(null);
  const run = (fn: (d: Data) => PlanResult) => {
    const r = fn(data);
    if ('error' in r) { setExtMsg(r.error); return; }
    update(d => { const x = fn(d); return 'error' in x ? d : x.data; });
    onMessage?.(r.message);
    onClose();
  };
  const extend = (m: number) => run(d => planExtend(d, block.id, m, nowInfo()));
  const range = splitRange(data, block.id) ?? { start: block.start, end: block.end };
  const splitTimes: number[] = [];
  for (let m = Math.ceil((range.start + 15) / 15) * 15; m <= range.end - 15; m += 15) splitTimes.push(m);
  const [splitting, setSplitting] = useState(false);
  const [splitAt, setSplitAt] = useState(() => splitDefault(range));
  const [pause, setPause] = useState(0);

  /** at: neue Zeit (fixiert; ein verpasster Block wird in der Zukunft wieder „geplant“, siehe rescheduleBlock). */
  const set = (p: Partial<Block>, at?: { date: string; start: number; end: number }) => {
    const extras = Object.fromEntries(FIELDS.map(f => [f, draft[f]]));
    update(d0 => {
      const d = at ? rescheduleBlock(d0, block.id, at, nowInfo()) : d0;
      return { ...d, blocks: d.blocks.map(x => (x.id === block.id ? { ...x, ...extras, ...p } : x)) };
    });
    onClose();
  };
  const eff = resolveExtras(data, { ...block, ...draft });
  // Verknüpfter Ort: Name (und Adresse) anzeigen
  const at = blockLocation(data, { ...block, ...draft });
  if (at.place) eff.location = at.place.address?.trim() ? `${at.place.name} · ${at.place.address.trim()}` : at.place.name;
  const cal = assignedCalendar(data, src?.appleCalendar);
  const color = itemColor(data, { kind: 'block', b: block });
  // alte (erledigte) Blöcke von Projektaufgaben bleiben lesbar
  const proj = block.source.type === 'project' ? data.projectTasks?.find(t => t.id === block.source.id) : undefined;
  // „Fester Rhythmus“: Platz des Blocks (Zeile „Rhythmus“, Knopf „Als festen Platz übernehmen“)
  const rhythm = slotOfBlock(data, block);
  const adoptable = canAdopt(data, block);
  const kind = focus ? (block.extra ? 'Fokuszeit (zusätzlich)' : 'Fokuszeit')
    : block.source.type === 'goal' ? 'Einheit eines Ziels' : block.source.type === 'project' ? `Projektaufgabe${proj ? ` · ${proj.project}` : ''}` : 'Aufgabe';

  return (
    <div className="pop-body">
      <PopupHead color={color} icons={entryIcons({ kind: 'block', b: block })} title={titleOf(data, block)} />
      <Meta>
        <MetaRow icon={MetaIcons.date} label="Datum">{fmtLongDay(block.date)}</MetaRow>
        <TimeRow span={{ start: block.start, end: block.end }} editable={movable} open={editing} onToggle={() => setEditing(v => !v)} />
        <MetaRow icon={MetaIcons.status} label="Status">
          <span className={'pm-status s-' + block.status}>{STATUS[block.status]}</span>
          <span className="pm-sub">{kind}{block.locked ? ' · 📌 fixiert' : ''}</span>
        </MetaRow>
        {rhythm && (
          <MetaRow icon={MetaIcons.repeat} label="Rhythmus" className="pm-rhythm">
            <span>Fester Platz {slotLabel(rhythm.slot)}</span>
            {offSlot(block, rhythm.slot) && <span className="pm-sub">{block.locked ? 'diese Woche verschoben' : 'diese Woche ausgewichen (Termin)'}</span>}
          </MetaRow>
        )}
        {cal && <CalendarRow name={cal.name} color={safeHex(cal.color)} />}
        <ExtrasRows x={eff} />
        {done.length > 0 && (
          <MetaRow icon={MetaIcons.status} label="Erledigt">
            <ul className="focus-done-list">{done.map(s => <li key={s.id}>{s.done ? '✓ ' : ''}{s.title} · {sessionMinutes(s)} Min.</li>)}</ul>
          </MetaRow>
        )}
      </Meta>
      {focus && planned && !editing && <FocusRunner data={data} update={update} slot={slotOf(data, { blockId: block.id, date: block.date })} onDone={onFocusDone} />}
      {editing && movable && (
        // Datum nur innerhalb der Woche des Blocks (wie beim Ziehen)
        <TimeEditor date={date} onDate={setDate} minDate={block.weekStart} maxDate={addDays(block.weekStart, 6)} span={span} onSpan={setSpan}>
          <div className="pop-actions">
            <button className="primary" disabled={!timeChanged} onClick={() => set({}, { date, start: span.start, end: span.end })}>Zeit übernehmen</button>
            <button onClick={() => { setEditing(false); setSpan({ start: block.start, end: block.end }); setDate(block.date); }}>Abbrechen</button>
          </div>
          <p className="pop-hint">Der Block wird an der neuen Zeit fixiert.{rhythm ? ' Fester Rhythmus: gilt nur diese Woche – danach „Als festen Platz übernehmen“, damit es jede Woche gilt.' : ''}</p>
        </TimeEditor>
      )}
      {!editing && (
        <div className="pop-actions">
          {/* Fokusblöcke: Status ergibt sich aus den Sitzungen darin */}
          {!focus && block.status !== 'done' && <button className="primary" onClick={() => set({ status: 'done' })}>✓ Erledigt</button>}
          {planned && (rhythm
            ? <button onClick={() => set({ status: 'skipped', locked: false })} title="Fester Rhythmus: Der Platz bleibt diese Woche frei, nächste Woche ist er wieder da">Auslassen</button>
            : <button onClick={() => set({ status: 'skipped', locked: false })} title="Gibt den Zeitpunkt frei; der Assistent plant den Block an anderer Stelle neu">Verschieben</button>)}
          {adoptable && <button onClick={() => { update(d => adoptSlot(d, block.id)); onMessage?.(`Fester Platz jetzt ${slotLabel({ weekday: weekdayOf(block.date), start: block.start, end: block.end })} – ab nächster Woche.`); onClose(); }}
            title="Diese Zeit wird ab jetzt jede Woche der feste Platz">↻ Als festen Platz übernehmen</button>}
          {planned && <button onClick={() => set({ locked: !block.locked })} title="Fixierte Blöcke werden nicht umgeplant">{block.locked ? 'Lösen' : '📌 Fixieren'}</button>}
          {block.status !== 'planned' && block.status !== 'missed' && !focus && <button onClick={() => set({ status: 'planned' })}>Zurücksetzen</button>}
          {block.status === 'skipped' && <button className="danger" onClick={() => { update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== block.id) })); onClose(); }}>Entfernen</button>}
          {proj && onOpenItem && <button onClick={() => { onOpenItem(proj.projectId, proj.id); onClose(); }}>▤ Aufgabe öffnen</button>}
        </div>
      )}
      {planned && !editing && !splitting && (
        <div className="pop-extend" role="group" aria-label="Block verlängern">
          <span className="pop-extend-label">Länger</span>
          <button type="button" onClick={() => extend(15)} aria-label="Um 15 Minuten verlängern">+15</button>
          <button type="button" onClick={() => extend(30)} aria-label="Um 30 Minuten verlängern">+30</button>
          <button type="button" onClick={() => extend(60)} aria-label="Um 60 Minuten verlängern">+60 Min.</button>
          <select aria-label="Um weitere Minuten verlängern" value="" onChange={e => { if (e.target.value) extend(Number(e.target.value)); }}>
            <option value="">Weitere …</option>
            {[45, 90, 120, 180].map(m => <option key={m} value={m}>+{m} Min.</option>)}
          </select>
          {splitTimes.length > 0 && <button type="button" className="split-btn" onClick={() => { setSplitting(true); setExtMsg(null); }}
            title="Block in zwei Teile teilen (optional mit Pause dazwischen)">✂︎ Teilen</button>}
        </div>
      )}
      {planned && splitting && (
        <div className="pop-split">
          <label>Teilen um <select value={splitAt} onChange={e => setSplitAt(Number(e.target.value))}>
            {splitTimes.map(m => <option key={m} value={m}>{minToHm(m)}</option>)}
          </select></label>
          <label>Pause dazwischen <select value={pause} onChange={e => setPause(Number(e.target.value))}>
            {[0, 15, 30, 45, 60, 90, 120].map(m => <option key={m} value={m}>{m ? `${m} Min.` : 'keine'}</option>)}
          </select></label>
          <div className="pop-actions">
            <button className="primary" onClick={() => run(d => planSplit(d, block.id, splitAt, pause, nowInfo()))}>{pause ? 'Pause einfügen' : 'Teilen'}</button>
            <button onClick={() => { setSplitting(false); setExtMsg(null); }}>Abbrechen</button>
          </div>
          <p className="pop-hint">Beide Teile werden fixiert und lassen sich einzeln verschieben. Mit Pause rückt der zweite Teil nach hinten; Termine werden übersprungen.</p>
        </div>
      )}
      {extMsg && !editing && <p className="pop-hint merge-msg" role="status">{extMsg}</p>}
      <BlockExtrasForm value={draft} inherited={inherited} onChange={p => setDraft(x => ({ ...x, ...p }))} />
      {dirty && <div className="pop-actions"><button className="primary" onClick={() => set({})}>Details speichern</button><button onClick={onClose}>Verwerfen</button></div>}
      {planned && !editing && (rhythm
        ? <p className="pop-hint">Fester Rhythmus: jede Woche derselbe Platz. Verschieben gilt nur diese Woche{adoptable ? ' – oder „Als festen Platz übernehmen“' : ''}; „Auslassen“ lässt den Platz diese Woche frei, Verpasstes verfällt.</p>
        : <p className="pop-hint">„Verschieben“ gibt den Zeitpunkt frei, der Assistent plant neu. „Fixieren“ verhindert das Umplanen.</p>)}
    </div>
  );
}

/** Nur lesbares Popup für einen Termin aus Apple Kalender. */
export function ExternalDialog({ ev, data, onClose }: { ev: ExternalEvent; data?: Data; onClose: () => void }) {
  const recurring = useMemo(() => recurringExternal(data?.external), [data?.external]);
  const icons = [...entryIcons({ kind: 'external', x: ev }, { recurringExternal: recurring }), ENTRY_ICONS.apple];
  const color = safeHex(ev.color) ?? 'var(--event)';
  // Mehrtägig (vom Server je Tag zerlegt): ganzer Zeitraum statt nur des angetippten Tagesteils
  const r = externalRange(data?.external, ev);
  const range = { date: r.date, start: r.start, end: r.end, endDate: r.multi ? r.endDate : undefined };
  const link = appleCalendarLink({ date: r.date, start: r.start, allDay: r.allDay }, currentNav());
  return (
    <div className="pop-body ext-dialog">
      <PopupHead color={color} icons={icons} title={ev.title} />
      <Meta>
        <MetaRow icon={MetaIcons.date} label="Datum">{fmtLongDay(r.date)}</MetaRow>
        <MetaRow icon={MetaIcons.time} label="Zeit">{r.allDay ? <AllDayRangeText r={range} /> : <RangeText r={range} />}</MetaRow>
        {recurring.has(ev.uid) && <MetaRow icon={MetaIcons.repeat} label="Wiederholung">Wiederkehrend</MetaRow>}
        <CalendarRow name={ev.calendar} color={color} suffix="nur lesbar" />
        <ExtrasRows x={ev} />
      </Meta>
      <div className="pop-actions">
        {/* Kalender-App (calshow:) auf Apple-Geräten, sonst iCloud Kalender im Browser – siehe appleLink.ts */}
        <a className="button apple-open" href={link.href} {...(link.app ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>{link.label}</a>
        <button onClick={onClose}>Schließen</button>
      </div>
      <p className="pop-hint">Aus Apple Kalender – Änderungen bitte in Apple Kalender vornehmen.</p>
    </div>
  );
}
