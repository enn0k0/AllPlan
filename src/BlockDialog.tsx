import { useMemo, useState } from 'react';
import { blockTask, titleOf } from './scheduler';
import { blockLocation, resolveExtras, sourceOf } from './extras';
import { BlockExtrasForm } from './Details';
import { addDays, minToHm, nowInfo } from './time';
import { reschedulable, rescheduleBlock } from './blockMove';
import { mergeWithNeighbour, neighbourUnit } from './goalmerge';
import { EstimateChange, planExtend, planSplit, PlanResult, splitDefault, splitRange } from './extend';
import { Block, BlockStatus, CalendarExtras, Data, ExternalEvent } from './types';
import { assignedCalendar, safeHex } from './appleCalendars';
import { entryIcons, ENTRY_ICONS, recurringExternal } from './entryIcon';
import { appleCalendarLink, currentNav } from './appleLink';
import { itemColor } from './DayColumn';
import { AllDayRangeText, ExtrasRows, fmtLongDay, Meta, MetaIcons, MetaRow, PopupHead, RangeText, TimeEditor, TimeRow } from './PopupParts';
import { externalRange } from './spans';
import { Span } from './wheel';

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
export function BlockDialog({ data, block, update, onClose, onOpenItem, onTaskDone, onMessage, onEstimate }: {
  data: Data; block: Block; update: Update; onClose: () => void;
  /** Kurze Rückmeldung nach Verlängern/Teilen (z. B. „+30 Min. – geht nach „Lunch“ um 13:30 weiter“) */
  onMessage?: (text: string) => void;
  /** Schätzung einer Aufgabe ist gewachsen (Projektaufgaben: im Projektmanager übernehmen) */
  onEstimate?: (e: EstimateChange) => void;
  /** Projektaufgabe im Bereich „Projekte“ öffnen (nur bei Blöcken von Projektaufgaben) */
  onOpenItem?: (projectId: string, itemId: string) => void;
  /** Projektaufgabe als erledigt markieren (Spalte „Erledigt“ im Projektmanager) – innere Blöcke eines Zielblocks */
  onTaskDone?: (itemId: string) => void;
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
  // Zielblöcke zusammenlegen (nur Stunden-Ziele): mit dem nächsten bzw. vorherigen Block desselben Ziels in der Woche
  const next = block.status !== 'skipped' ? neighbourUnit(data, block.id, 1) : undefined;
  const prev = block.status !== 'skipped' ? neighbourUnit(data, block.id, -1) : undefined;
  const [mergeMsg, setMergeMsg] = useState<string | null>(null);
  const merge = (dir: 1 | -1) => {
    const r = mergeWithNeighbour(data, block.id, dir, nowInfo());
    if ('error' in r) { setMergeMsg(r.error); return; }
    update(d => { const x = mergeWithNeighbour(d, block.id, dir, nowInfo()); return 'data' in x ? x.data : d; });
    onClose();
  };
  // Verlängern („+15“ …) und Teilen (siehe extend.ts)
  const [extMsg, setExtMsg] = useState<string | null>(null);
  const run = (fn: (d: Data) => PlanResult) => {
    const r = fn(data);
    if ('error' in r) { setExtMsg(r.error); return; }
    if (r.estimate) onEstimate?.(r.estimate);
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
  const when = (u: Block[]) => `${u[0].date === block.date ? '' : `${fmtLongDay(u[0].date)} `}${minToHm(u[0].start)}–${minToHm(u[u.length - 1].end)}`;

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
  // Projektaufgabe: eigener Block oder Zielblock, der an ihr arbeitet (dann Aufgabe · Ziel · Projekt)
  const inGoal = blockTask(data, block);
  const proj = block.source.type === 'project' ? data.projectTasks?.find(t => t.id === block.source.id) : inGoal;
  const goalTitle = block.source.type === 'goal' ? data.goals.find(g => g.id === block.source.id)?.title ?? '?' : '';
  const kind = inGoal ? `Aufgabe · Ziel „${goalTitle}“ · Projekt ${inGoal.project}`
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
        {cal && <CalendarRow name={cal.name} color={safeHex(cal.color)} />}
        <ExtrasRows x={eff} />
      </Meta>
      {editing && movable && (
        // Datum nur innerhalb der Woche des Blocks (wie beim Ziehen)
        <TimeEditor date={date} onDate={setDate} minDate={block.weekStart} maxDate={addDays(block.weekStart, 6)} span={span} onSpan={setSpan}>
          <div className="pop-actions">
            <button className="primary" disabled={!timeChanged} onClick={() => set({}, { date, start: span.start, end: span.end })}>Zeit übernehmen</button>
            <button onClick={() => { setEditing(false); setSpan({ start: block.start, end: block.end }); setDate(block.date); }}>Abbrechen</button>
          </div>
          <p className="pop-hint">Der Block wird an der neuen Zeit fixiert.</p>
        </TimeEditor>
      )}
      {!editing && (
        <div className="pop-actions">
          {inGoal ? (
            // Innerer Block eines Zielblocks: Teil erledigt (zählt für Aufgabe und Ziel) bzw. ganze Aufgabe erledigt
            <>
              {(block.status === 'planned' || block.status === 'done') && (
                <label className="pop-check"><input type="checkbox" checked={block.status === 'done'}
                  onChange={e => set({ status: e.target.checked ? 'done' : 'planned' })} /> Dieser Teil erledigt</label>
              )}
              {onTaskDone && !inGoal.done && (
                <label className="pop-check"><input type="checkbox" checked={false}
                  onChange={() => { onTaskDone(inGoal.id); onClose(); }} /> Aufgabe erledigt</label>
              )}
            </>
          ) : block.status !== 'done' && <button className="primary" onClick={() => set({ status: 'done' })}>✓ Erledigt</button>}
          {planned && <button onClick={() => set({ status: 'skipped', locked: false })} title="Gibt den Zeitpunkt frei; der Assistent plant den Block an anderer Stelle neu">Verschieben</button>}
          {planned && <button onClick={() => set({ locked: !block.locked })} title="Fixierte Blöcke werden nicht umgeplant">{block.locked ? 'Lösen' : '📌 Fixieren'}</button>}
          {block.status !== 'planned' && block.status !== 'missed' && !(inGoal && block.status === 'done') && <button onClick={() => set({ status: 'planned' })}>Zurücksetzen</button>}
          {block.status === 'skipped' && <button className="danger" onClick={() => { update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== block.id) })); onClose(); }}>Entfernen</button>}
          {proj && onOpenItem && <button onClick={() => { onOpenItem(proj.projectId, proj.id); onClose(); }}>▤ Aufgabe öffnen</button>}
          {next && <button onClick={() => merge(1)} title={`Die Zeit des nächsten Blocks (${when(next)}) kommt hinten an diesen Block`}>Mit nächstem Block zusammenlegen</button>}
          {prev && <button onClick={() => merge(-1)} title={`Die Zeit des vorherigen Blocks (${when(prev)}) kommt vorn an diesen Block`}>Mit vorherigem Block zusammenlegen</button>}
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
      {mergeMsg && !editing && <p className="pop-hint merge-msg" role="status">{mergeMsg}</p>}
      <BlockExtrasForm value={draft} inherited={inherited} onChange={p => setDraft(x => ({ ...x, ...p }))} />
      {dirty && <div className="pop-actions"><button className="primary" onClick={() => set({})}>Details speichern</button><button onClick={onClose}>Verwerfen</button></div>}
      {planned && !editing && <p className="pop-hint">„Verschieben“ gibt den Zeitpunkt frei, der Assistent plant neu. „Fixieren“ verhindert das Umplanen.</p>}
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
