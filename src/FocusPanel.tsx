/**
 * Oberfläche der Fokuszeit (siehe focus.ts):
 *  - FocusRunner: „Jetzt“ – laufende Einheit (Timer, Erledigt, Stopp) bzw. Vorschlag + „Andere wählen“ + „Wie lange?“
 *    + Start. Im Popup eines Fokusblocks bzw. einer festen Fokuszeit und oben in der Fokus-Ansicht.
 *  - FocusSheet: Fokus-Ansicht (Kopfzeile ◎): Jetzt, Fokus-Liste (Reihenfolge ziehen, „nach oben“), Einstellungen
 *    (Stunden pro Woche, feste Fokuszeiten, Projekte).
 */
import { PointerEvent as ReactPointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  defaultDuration, DURATIONS, focusEvents, focusGoal, focusQueue, focusSlotAt, FocusSlot, moveInQueue, nextFocusSlot, placeOrder, QueueItem,
  queueCandidates, refKey, runningSession, sessionMinutes, setFocusHours, setOrder, startSession, stopSession,
} from './focus';
import { Data, FixedEvent, FocusRef, TimeWindow, WINDOW_LABEL } from './types';
import { fmtDay, fmtDuration, hmToMin, minToHm, Now, nowInfo, uid, WEEKDAYS } from './time';
import { startGesture } from './dnd';
import { placeById } from './places';
import { displayColor } from './theme';

type Update = (fn: (d: Data) => Data) => void;

/** Neu zeichnen, solange etwas läuft (Timer). */
function useTicker(ms: number) {
  const [, set] = useState(0);
  useEffect(() => { const h = setInterval(() => set(x => x + 1), ms); return () => clearInterval(h); }, [ms]);
}

const dot = (c?: string) => <i className="fq-dot" style={{ background: c ?? 'var(--task)' }} aria-hidden />;

/** Kurzinfo eines Punkts: wofür, Rest, Frist. */
function ItemMeta({ it, now }: { it: QueueItem; now: Now }) {
  const rest = it.ref.type === 'goal' ? `noch ${fmtDuration(it.remaining)} diese Woche`
    : it.estimate > 0 ? (it.remaining > 0 ? `noch ${fmtDuration(it.remaining)}` : 'Schätzung erreicht') : 'ohne Schätzung';
  return (
    <span className="fq-meta muted">
      {it.ownerName} · {rest}{it.deadline ? ` · fällig ${it.deadline === now.date ? 'heute' : fmtDay(it.deadline)}` : ''}
      {it.risk && <b className="fq-risk" title={it.risk.overdue ? 'überfällig' : `bis zur Frist fehlen ${fmtDuration(it.risk.missing)} Fokuszeit`}> Frist!</b>}
    </span>
  );
}

/**
 * „Jetzt“ in der Fokuszeit. slot: die Fokuszeit, in der gearbeitet wird (Ort, Ende); fehlt = gerade laufende bzw. ohne.
 * onDone: Punkt erledigt (Projektaufgaben: Spalte „Erledigt“ im Projektmanager, siehe App.tsx).
 */
export function FocusRunner({ data, update, slot, onDone }: { data: Data; update: Update; slot?: FocusSlot; onDone?: (ref: FocusRef) => void }) {
  useTicker(15_000);
  const now = nowInfo();
  const cur = slot ?? focusSlotAt(data, now);
  const inSlot = !!cur && cur.date === now.date && cur.start <= now.min && now.min < cur.end;
  const rest = inSlot ? cur!.end - now.min : undefined;
  const running = runningSession(data);
  const [picked, setPicked] = useState<QueueItem | null>(null);
  const [picking, setPicking] = useState(false);
  const [skip, setSkip] = useState<string[]>([]);
  const queue = useMemo(() => placeOrder(focusQueue(data, now).items, cur?.placeId), [data, now.date, now.min, cur?.placeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestion = picked ?? queue.find(i => !skip.includes(i.key));
  const [dur, setDur] = useState<number | 'end' | null>(null);
  const minutes = dur === 'end' ? rest ?? 60 : dur ?? defaultDuration(suggestion, rest);
  const finish = (ref: FocusRef) => onDone?.(ref);

  if (running) {
    const m = sessionMinutes(running, now);
    return (
      <div className="focus-run card" role="region" aria-label="Laufende Fokus-Einheit">
        <p className="fr-title"><span className="fr-live" aria-hidden>▶</span> <b>{running.title}</b></p>
        <p className="muted small">seit {minToHm(running.start)} · {fmtDuration(m)}{running.plan ? ` von ${fmtDuration(running.plan)}` : ''}</p>
        <div className="bar"><div style={{ width: `${Math.min(100, (m / (running.plan || 60)) * 100)}%`, background: 'var(--accent)' }} /></div>
        <div className="pop-actions">
          <button className="primary" onClick={() => { update(d => stopSession(d, nowInfo(), true)); finish(running.ref); setPicked(null); setDur(null); }}>✓ Erledigt</button>
          <button onClick={() => update(d => stopSession(d, nowInfo()))}>■ Stopp</button>
          <button onClick={() => update(d => ({ ...d, focusSessions: (d.focusSessions ?? []).map(s => (s.id === running.id ? { ...s, plan: (s.plan ?? 60) + 15 } : s)) }))}>+15 Min.</button>
        </div>
        <p className="pop-hint">„Erledigt“ hakt den Punkt ab, dann kommt direkt der nächste. „Stopp“ speichert die Zeit, ohne abzuhaken.</p>
      </div>
    );
  }

  const candidates = picking ? queueCandidates(data, now, { all: true }) : [];
  const groups = new Map<string, QueueItem[]>();
  for (const c of candidates) groups.set(c.ownerName.split(' · ')[0], [...(groups.get(c.ownerName.split(' · ')[0]) ?? []), c]);

  return (
    <div className="focus-run card" role="region" aria-label="Fokus: jetzt">
      {suggestion ? (
        <>
          <p className="muted small">{picked ? 'Gewählt' : 'Vorschlag'}{cur?.placeId && placeById(data, cur.placeId) ? ` · 📍 ${placeById(data, cur.placeId)!.name}` : ''}</p>
          <p className="fr-title">{dot(suggestion.color)}<b>{suggestion.title}</b></p>
          <ItemMeta it={suggestion} now={now} />
        </>
      ) : <p className="muted">Die Fokus-Liste ist leer.</p>}
      <div className="pop-actions">
        <button type="button" onClick={() => setPicking(v => !v)} aria-expanded={picking}>{picking ? 'Auswahl schließen' : 'Andere wählen'}</button>
        {suggestion && !picked && queue.length > 1 && <button type="button" onClick={() => setSkip(s => [...s, suggestion.key])}>Überspringen</button>}
      </div>
      {picking && (
        <div className="fr-pick" role="listbox" aria-label="Punkt wählen">
          {[...groups.entries()].map(([name, list]) => (
            <div key={name}>
              <p className="fr-group">{name}</p>
              {list.map(c => (
                <button key={c.key} type="button" role="option" aria-selected={suggestion?.key === c.key} className="fr-opt"
                  onClick={() => { setPicked(c); setPicking(false); setDur(null); }}>
                  {dot(c.color)}{c.title}{c.ref.type === 'goal' ? ' (am Ziel arbeiten)' : ''}
                </button>
              ))}
            </div>
          ))}
          {!candidates.length && <p className="muted small">Nichts zur Auswahl.</p>}
        </div>
      )}
      {suggestion && (
        <>
          <div className="seg wide fr-dur" role="radiogroup" aria-label="Wie lange?">
            {DURATIONS.map(m => (
              <button key={m} type="button" role="radio" aria-checked={minutes === m && dur !== 'end'} className={minutes === m && dur !== 'end' ? 'on' : ''} onClick={() => setDur(m)}>{m}</button>
            ))}
            {rest !== undefined && <button type="button" role="radio" aria-checked={dur === 'end'} className={dur === 'end' ? 'on' : ''} onClick={() => setDur('end')}>bis {minToHm(cur!.end)}</button>}
          </div>
          <button className="primary fr-start" onClick={() => {
            const n = nowInfo();
            update(d => startSession(d, suggestion.ref, n, minutes, inSlot ? { blockId: cur!.blockId, eventId: cur!.eventId } : {}));
            setPicked(null); setDur(null); setSkip([]);
          }}>▶ Start · {fmtDuration(minutes)}</button>
        </>
      )}
    </div>
  );
}

/** Fokus-Liste mit Ziehen (Maus sofort, Finger nach langem Drücken) und „nach oben“ bei Fristen in Gefahr. */
function Queue({ data, update, now }: { data: Data; update: Update; now: Now }) {
  const { items, manual } = focusQueue(data, now);
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{ key: string; to: number } | null>(null);
  const target = (y: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('li[data-key]') ?? [])];
    let i = 0;
    for (const r of rows) { const b = r.getBoundingClientRect(); if (y > b.top + b.height / 2) i++; }
    return i;
  };
  const down = (e: ReactPointerEvent, key: string, from: number) => {
    if ((e.target as HTMLElement).closest('button')) return;
    let to = from;
    startGesture(e, {
      onStart: () => setDrag({ key, to: from }),
      onMove: (_x, y) => { const t = target(y); to = t > from ? t - 1 : t; setDrag({ key, to }); },
      onEnd: ok => { setDrag(null); if (ok && to !== from) update(d => moveInQueue(d, nowInfo(), key, to)); },
    });
  };
  if (!items.length) return <p className="muted">Keine offenen Punkte. Projektaufgaben, Aufgaben und Ziele „in der Fokuszeit“ erscheinen hier.</p>;
  return (
    <>
      <p className="muted small">{manual ? 'Eigene Reihenfolge.' : 'Vorschlag: Fristen zuerst, dann was diese Woche zu kurz kam, dann Priorität.'} Zum Umordnen ziehen (am iPhone lange drücken).</p>
      {manual && <button type="button" onClick={() => update(d => setOrder(d, []))}>Vorschlag übernehmen</button>}
      <ol className="focus-queue" ref={list}>
        {items.map((it, i) => (
          <li key={it.key} data-key={it.key} className={(drag?.key === it.key ? 'dragging' : '') + (drag && drag.key !== it.key && drag.to === i ? ' drop-here' : '')}
            onPointerDown={e => down(e, it.key, i)}>
            <span className="fq-handle" aria-hidden>⋮⋮</span>
            {dot(it.color)}
            <span className="fq-text"><span className="fq-title">{it.title}</span><ItemMeta it={it} now={now} /></span>
            {i > 0 && it.risk && <button type="button" className="fq-up" onClick={() => update(d => moveInQueue(d, nowInfo(), it.key, 0))}>nach oben</button>}
            <span className="fq-btns">
              <button type="button" aria-label={`${it.title} nach oben`} disabled={i === 0} onClick={() => update(d => moveInQueue(d, nowInfo(), it.key, i - 1))}>▲</button>
              <button type="button" aria-label={`${it.title} nach unten`} disabled={i === items.length - 1} onClick={() => update(d => moveInQueue(d, nowInfo(), it.key, i + 1))}>▼</button>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;

/** Einstellungen der Fokuszeit: Stunden pro Woche, feste Fokuszeiten, Projekte. */
function FocusSettings({ data, update, projects, today }: { data: Data; update: Update; projects: { id: string; name: string; color?: string | null }[]; today: string }) {
  const g = focusGoal(data);
  const fixed = focusEvents(data);
  const places = data.places ?? [];
  const blank = (): FixedEvent => ({ id: uid(), kind: 'focus', title: 'Fokuszeit', start: 9 * 60, end: 12 * 60, weekdays: [0, 1, 2, 3, 4] });
  const [ev, setEv] = useState<FixedEvent>(blank);
  const excluded = new Set(data.focus?.excludedProjects ?? []);
  const setG = (p: Partial<NonNullable<typeof g>>) => update(d => setFocusHours(d, p.target ?? focusGoal(d)?.target ?? 0, p));
  return (
    <div className="form focus-settings">
      <h3>Fokuszeit pro Woche</h3>
      <div className="grid2">
        <Field label="Stunden pro Woche"><input type="number" min={0} step={0.5} value={g?.target ?? 0} aria-label="Fokuszeit Stunden pro Woche"
          onChange={e => setG({ target: Math.max(0, Number(e.target.value) || 0) })} /></Field>
        {g && <Field label="Tageszeit"><select value={g.window} onChange={e => setG({ window: e.target.value as TimeWindow })}>
          {Object.entries(WINDOW_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>}
        {g && <Field label="Mindestblock (min)"><input type="number" min={15} step={15} value={g.sessionMinutes} onChange={e => setG({ sessionMinutes: Math.max(15, Number(e.target.value) || 15) })} /></Field>}
        {g && <Field label="Maximalblock (min)"><input type="number" min={15} step={15} value={g.maxBlock ?? ''} onChange={e => setG({ maxBlock: e.target.value ? Math.max(15, Number(e.target.value)) : undefined })} /></Field>}
      </div>
      {g && <Field label="Tage"><div className="days">{WEEKDAYS.map((w, i) => (
        <button type="button" key={w} className={g.days.includes(i) ? 'on' : ''}
          onClick={() => setG({ days: g.days.includes(i) ? g.days.filter(x => x !== i) : [...g.days, i].sort() })}>{w}</button>
      ))}</div></Field>}
      <p className="muted small">Der Planer legt Fokusblöcke in deine freie Zeit; feste Fokuszeiten zählen mit.</p>

      <h3>Feste Fokuszeiten</h3>
      {fixed.length > 0 && <ul className="list">{fixed.map(x => (
        <li key={x.id} onClick={() => setEv(x)} className={x.id === ev.id ? 'sel' : ''}>
          <i style={{ background: 'var(--accent)' }} />
          <span>{x.date ? fmtDay(x.date) : (x.weekdays ?? []).map(w => WEEKDAYS[w]).join(' ')} {minToHm(x.start)}–{minToHm(x.end)}</span>
          <span className="muted">{x.placeId && placeById(data, x.placeId) ? `📍 ${placeById(data, x.placeId)!.name}` : ''}</span>
        </li>
      ))}</ul>}
      <div className="grid2">
        <Field label="Wiederholung"><select value={ev.date ? 'o' : 'w'} onChange={e => setEv(e.target.value === 'w' ? { ...ev, date: undefined, weekdays: ev.weekdays ?? [0, 1, 2, 3, 4] } : { ...ev, date: today, weekdays: undefined })}>
          <option value="w">wöchentlich</option><option value="o">einmalig</option></select></Field>
        {ev.date && <Field label="Datum"><input type="date" value={ev.date} onChange={e => e.target.value && setEv({ ...ev, date: e.target.value })} /></Field>}
        <Field label="Von"><input type="time" value={minToHm(ev.start)} onChange={e => e.target.value && setEv({ ...ev, start: hmToMin(e.target.value) })} /></Field>
        <Field label="Bis"><input type="time" value={minToHm(ev.end)} onChange={e => e.target.value && setEv({ ...ev, end: hmToMin(e.target.value) })} /></Field>
      </div>
      {!ev.date && <Field label="Tage"><div className="days">{WEEKDAYS.map((w, i) => (
        <button type="button" key={w} className={ev.weekdays?.includes(i) ? 'on' : ''}
          onClick={() => setEv({ ...ev, weekdays: ev.weekdays?.includes(i) ? ev.weekdays.filter(x => x !== i) : [...(ev.weekdays ?? []), i].sort() })}>{w}</button>
      ))}</div></Field>}
      {places.length > 0 && <Field label="Ort (optional)"><select value={ev.placeId ?? ''} onChange={e => setEv({ ...ev, placeId: e.target.value || undefined })}>
        <option value="">kein Ort</option>{places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      <div className="row">
        <button type="button" className="primary" disabled={ev.end <= ev.start || (!ev.date && !ev.weekdays?.length)}
          onClick={() => { update(d => ({ ...d, events: d.events.some(x => x.id === ev.id) ? d.events.map(x => (x.id === ev.id ? ev : x)) : [...d.events, ev] })); setEv(blank()); }}>
          {fixed.some(x => x.id === ev.id) ? 'Speichern' : 'Feste Fokuszeit hinzufügen'}</button>
        {fixed.some(x => x.id === ev.id) && <>
          <button type="button" onClick={() => setEv(blank())}>Abbrechen</button>
          <button type="button" className="danger" onClick={() => { update(d => ({ ...d, events: d.events.filter(x => x.id !== ev.id) })); setEv(blank()); }}>Löschen</button>
        </>}
      </div>

      {projects.length > 0 && <>
        <h3>Projekte in der Fokuszeit</h3>
        {projects.map(p => (
          <label key={p.id} className="abs-check">
            <input type="checkbox" checked={!excluded.has(p.id)} onChange={e => update(d => {
              const ex = new Set(d.focus?.excludedProjects ?? []);
              if (e.target.checked) ex.delete(p.id); else ex.add(p.id);
              return { ...d, focus: { ...d.focus, excludedProjects: [...ex] } };
            })} />{dot(p.color ? displayColor(data.settings, p.color) : undefined)}{p.name}
          </label>
        ))}
        <p className="muted small">Einzelne Aufgaben: „nicht in Fokuszeit“ in der Aufgabe. Ziele: „Aufgaben in der Fokuszeit erledigen“ im Ziel.</p>
      </>}
    </div>
  );
}

/** Inhalt der Fokus-Ansicht (Sheet). */
export function FocusSheet({ data, update, onDone, projects }: {
  data: Data; update: Update; onDone?: (ref: FocusRef) => void; projects: { id: string; name: string; color?: string | null }[];
}) {
  useTicker(30_000);
  const now = nowInfo();
  const slot = focusSlotAt(data, now);
  const next = slot ? undefined : nextFocusSlot(data, now);
  const [tab, setTab] = useState<'list' | 'settings'>('list');
  return (
    <div className="panel focus-panel">
      <p className="focus-status">
        {slot ? <>◎ Fokuszeit bis <b>{minToHm(slot.end)}</b></>
          : next ? <>Nächste Fokuszeit: <b>{next.date === now.date ? 'heute' : fmtDay(next.date)} {minToHm(next.start)}–{minToHm(next.end)}</b></>
            : <>Noch keine Fokuszeit geplant – unten unter „Einstellungen“ einrichten.</>}
      </p>
      <FocusRunner data={data} update={update} slot={slot} onDone={onDone} />
      <nav className="tabs" aria-label="Fokus">
        <button className={tab === 'list' ? 'on' : ''} aria-pressed={tab === 'list'} onClick={() => setTab('list')}>Fokus-Liste</button>
        <button className={tab === 'settings' ? 'on' : ''} aria-pressed={tab === 'settings'} onClick={() => setTab('settings')}>Einstellungen</button>
      </nav>
      {tab === 'list' ? <Queue data={data} update={update} now={now} /> : <FocusSettings data={data} update={update} projects={projects} today={now.date} />}
    </div>
  );
}

/** Kurz: refKey für Tests/Anzeige. */
export { refKey };
