import { useState } from 'react';
import { titleOf } from './scheduler';
import { resolveExtras, sourceOf } from './extras';
import { BlockExtrasForm, ExtrasView } from './Details';
import { fmtDay, minToHm } from './time';
import { Block, BlockStatus, CalendarExtras, Data, ExternalEvent } from './types';
import { CalendarBadge } from './appleCalendars';

type Update = (fn: (d: Data) => Data) => void;

const STATUS: Record<BlockStatus, string> = { planned: 'geplant', done: 'erledigt', skipped: 'verschoben', missed: 'verpasst' };
const FIELDS = ['location', 'notes', 'url', 'alarms'] as const;

/** Inhalt des Dialogs beim Klick auf einen geplanten Block: Status ändern, fixieren, Block-Felder („nur dieser Termin“). */
export function BlockDialog({ data, block, update, onClose }: { data: Data; block: Block; update: Update; onClose: () => void }) {
  const [draft, setDraft] = useState<CalendarExtras>(() => Object.fromEntries(FIELDS.map(f => [f, block[f]])));
  const dirty = FIELDS.some(f => JSON.stringify(draft[f]) !== JSON.stringify(block[f]));
  const src = sourceOf(data, block);
  const inherited: CalendarExtras = { location: src?.location, notes: src?.notes, url: src?.url, alarms: src?.alarms ?? data.settings.defaultAlarms };

  const set = (p: Partial<Block>) => {
    const extras = Object.fromEntries(FIELDS.map(f => [f, draft[f]]));
    update(d => ({ ...d, blocks: d.blocks.map(x => (x.id === block.id ? { ...x, ...extras, ...p } : x)) }));
    onClose();
  };
  const eff = resolveExtras(data, { ...block, ...draft });

  return (
    <>
      <h3>{titleOf(data, block)}</h3>
      <p className="muted">{fmtDay(block.date)} · {minToHm(block.start)}–{minToHm(block.end)} · {STATUS[block.status]}{block.locked ? ' · fixiert' : ''}</p>
      <CalendarBadge data={data} id={src?.appleCalendar} />
      <ExtrasView x={eff} />
      <div className="row">
        {block.status !== 'done' && <button className="primary" onClick={() => set({ status: 'done' })}>✓ Erledigt</button>}
        {block.status === 'planned' && <button onClick={() => set({ status: 'skipped', locked: false })} title="Der Assistent sucht einen anderen Zeitpunkt">Verschieben</button>}
        {block.status === 'planned' && <button onClick={() => set({ locked: !block.locked })}>{block.locked ? 'Lösen' : '📌 Fixieren'}</button>}
        {block.status !== 'planned' && block.status !== 'missed' && <button onClick={() => set({ status: 'planned' })}>Zurücksetzen</button>}
        {block.status === 'skipped' && <button className="danger" onClick={() => { update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== block.id) })); onClose(); }}>Entfernen</button>}
      </div>
      <p className="muted small">„Verschieben“ gibt den Zeitpunkt frei; der Assistent plant den Block an anderer Stelle neu. „Fixieren“ verhindert, dass er umgeplant wird.</p>
      <BlockExtrasForm value={draft} inherited={inherited} onChange={p => setDraft(x => ({ ...x, ...p }))} />
      {dirty && <div className="row"><button className="primary" onClick={() => set({})}>Details speichern</button><button onClick={onClose}>Verwerfen</button></div>}
    </>
  );
}

/** Nur lesbarer Dialog für einen Termin aus Apple Kalender. */
export function ExternalDialog({ ev, onClose }: { ev: ExternalEvent; onClose: () => void }) {
  return (
    <div className="ext-dialog" style={{ ['--c' as string]: ev.color ?? 'var(--event)' }}>
      <h3><i className="cal-dot" /> {ev.title}</h3>
      <p className="muted">{fmtDay(ev.date)} · {ev.allDay ? 'ganztägig' : `${minToHm(ev.start)}–${minToHm(ev.end)}`} · Kalender „{ev.calendar}“</p>
      <ExtrasView x={ev} />
      <p className="muted small ext-hint">🍎 Aus Apple Kalender – nur lesbar. In Apple Kalender bearbeiten.</p>
      <div className="row"><button onClick={onClose}>Schließen</button></div>
    </div>
  );
}
