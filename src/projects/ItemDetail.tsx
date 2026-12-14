/**
 * Detailansicht einer Projektaufgabe (über dem Projekte-Sheet): alle Felder, Fortschritt aus dem Kalender,
 * Unteraufgaben, Checkliste, Notizen (Markdown-Vorschau), Orte, Verlauf.
 */
import { KeyboardEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { Data } from '../types';
import { fmtDay, fmtDuration, hmToMin, minToHm } from '../time';
import { PlacePrefsField } from '../PlacesUI';
import { CloseIcon } from '../icons';
import { effectiveGoal, goalSchedulable, itemProgress, plannedViaSubtasks, schedulable, subtaskEstimate } from './adapter';
import { Markdown } from './markdown';
import { bySort, defaultColumn, doneColumn, isDone, Item, PRIORITY_LABEL, Project } from './model';
import { LogEntry, ProjectStore } from './store';

const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2, 12));

export const Field = ({ label, children, className }: { label: string; children: ReactNode; className?: string }) => (
  <label className={'field' + (className ? ` ${className}` : '')}><span>{label}</span>{children}</label>
);

/** Text, der erst beim Verlassen (oder Enter) gespeichert wird – damit nicht jede Taste eine Änderung erzeugt. */
export function CommitInput({ value, onCommit, multiline, ...rest }: {
  value: string; onCommit: (v: string) => void; multiline?: boolean; placeholder?: string; 'aria-label'?: string; className?: string; rows?: number; maxLength?: number; autoFocus?: boolean;
}) {
  const [v, setV] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(value); }, [value]);
  const commit = () => { focused.current = false; if (v !== value) onCommit(v); };
  // Schließen ohne Verlassen des Felds (Escape, „Fertig“): Eingabe trotzdem übernehmen
  const latest = useRef({ v, value, onCommit });
  latest.current = { v, value, onCommit };
  useEffect(() => () => { const l = latest.current; if (focused.current && l.v !== l.value) l.onCommit(l.v); }, []);
  const common = { ...rest, value: v, onFocus: () => { focused.current = true; }, onBlur: commit };
  if (multiline) return <textarea {...common} onChange={e => setV(e.target.value)} />;
  return <input {...common} onChange={e => setV(e.target.value)} onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

/** Fortschrittsbalken + Text (erledigt / geplant / Rest). */
export function ProgressLine({ item, items, data, project, onDone }: { item: Item; items: Item[]; data: Data; project?: Project; onDone?: () => void }) {
  const p = itemProgress(item, items, data);
  if (!p.estimate) {
    if (isDone(project, item)) return null;
    if (goalSchedulable(item, project, items, new Set(data.goals.map(g => g.id))))
      return <p className="pj-hint">⏱ Ohne Schätzung: nimmt die Zeit des Ziels, bis die Aufgabe erledigt ist{p.done ? ` (bisher ${fmtDuration(p.done)})` : ''}.</p>;
    return <p className="pj-hint">⏱ Dauer schätzen, um einzuplanen.</p>;
  }
  const pct = (m: number) => `${Math.min(100, (m / p.estimate) * 100)}%`;
  const done = isDone(project, item);
  return (
    <div className="pj-progress">
      <div className="bar" aria-hidden>
        <div style={{ width: pct(p.done), background: 'var(--pc, var(--accent))' }} />
        <div style={{ width: pct(p.planned), background: 'var(--pc, var(--accent))', opacity: 0.35 }} />
      </div>
      <span className="muted small">
        {fmtDuration(p.done)} von {fmtDuration(p.estimate)} erledigt
        {p.planned ? ` · ${fmtDuration(p.planned)} geplant` : ''}
        {!done && p.unplanned && !item.noSchedule ? ` · ${fmtDuration(p.unplanned)} noch nicht im Kalender` : ''}
      </span>
      {p.complete && !done && onDone && (
        <div className="pj-suggest">Die eingeplante Zeit ist erledigt. <button className="primary" onClick={onDone}>✓ Als „Erledigt“ markieren</button></div>
      )}
    </div>
  );
}

const SOURCE: Record<string, string> = { app: 'App', claude: 'Claude', shortcut: 'Kurzbefehl' };
const FIELD_LABEL: Record<string, string> = {
  title: 'Titel', status: 'Status', priority: 'Priorität', due: 'Fällig', dueTime: 'Uhrzeit', estimate: 'Dauer', noSchedule: 'nicht einplanen',
  tags: 'Tags', goalId: 'Ziel', notes: 'Notizen', checklist: 'Checkliste', places: 'Orte', sort: 'Reihenfolge', projectId: 'Projekt', parentId: 'Übergeordnet',
};
const short = (v: unknown) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 40 ? `${s.slice(0, 40)}…` : s; };

function History({ store, id }: { store: ProjectStore; id: string }) {
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => store.log(id).then(r => setEntries(r.entries ?? []), e => setErr(e instanceof Error ? e.message : 'Fehler'));
  if (!entries) return <div className="row"><button onClick={load}>Verlauf laden</button>{err && <span className="err">{err}</span>}</div>;
  if (!entries.length) return <p className="muted small">Keine Einträge (der Server bewahrt 90 Tage auf).</p>;
  return (
    <ul className="pj-log">
      {entries.map(e => (
        <li key={e.seq}>
          <span className="muted small">{new Date(e.at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · {SOURCE[e.source] ?? e.source}</span>
          <span>{e.diff.op === 'create' ? 'angelegt' : e.diff.op === 'delete' ? 'gelöscht'
            : Object.entries(e.diff.fields ?? {}).map(([k, [a, b]]) => `${FIELD_LABEL[k] ?? k}: ${short(a)} → ${short(b)}`).join(' · ')}</span>
        </li>
      ))}
    </ul>
  );
}

export function ItemDetail({ store, items, projects, item, data, loggedIn, onOpen, onClose }: {
  store: ProjectStore; items: Item[]; projects: Project[]; item: Item; data: Data; loggedIn: boolean;
  onOpen: (id: string) => void; onClose: () => void;
}) {
  const project = projects.find(p => p.id === item.projectId);
  const set = (p: Partial<Item>) => store.updateItem(item.id, p);
  const subs = useMemo(() => items.filter(i => i.parentId === item.id).sort(bySort), [items, item.id]);
  const parent = item.parentId ? items.find(i => i.id === item.parentId) : undefined;
  const [editNotes, setEditNotes] = useState(!item.notes);
  const [tag, setTag] = useState('');
  const [check, setCheck] = useState('');
  const [sub, setSub] = useState('');
  const done = isDone(project, item);
  const doneCol = project ? doneColumn(project.columns) : null;
  const setDone = (v: boolean) => project && set({ status: v ? doneCol! : defaultColumn(project.columns) });
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // preventDefault: das Projekte-Sheet darunter schließt dann nicht mit (siehe Sheet.tsx)
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', key);
    panel.current?.focus({ preventScroll: true });
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  // eigene Blöcke und Zielblöcke, die an der Aufgabe (bzw. ihren Unteraufgaben) arbeiten
  const taskOf = (b: Data['blocks'][number]) => (b.source.type === 'project' ? b.source.id : b.source.type === 'goal' ? b.projectTask : undefined);
  const upcoming = data.blocks
    .filter(b => { const id = taskOf(b); return !!id && (id === item.id || subs.some(s => s.id === id)) && b.status === 'planned'; })
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start).slice(0, 5);
  const goalOf = (id: string | null | undefined) => (id ? data.goals.find(g => g.id === id) : undefined);
  const goal = goalOf(effectiveGoal(item, items, project));
  // „wie Projekt“ (null) zeigt, was geerbt würde
  const inherited = goalOf(effectiveGoal({ ...item, goalId: null }, items, project));
  const addTag = () => {
    const t = tag.trim().replace(/,$/, '');
    if (t && !item.tags.includes(t) && item.tags.length < 20) set({ tags: [...item.tags, t.slice(0, 40)] });
    setTag('');
  };
  const reason = !project ? '' : project.archived ? 'Projekt ist archiviert.' : item.noSchedule ? '„nicht einplanen“ ist an.'
    : plannedViaSubtasks(item, items) ? `Wird über die Unteraufgaben eingeplant (zusammen ${fmtDuration(subtaskEstimate(item, items))}).` : '';

  return (
    <div className="overlay pj-detail-overlay" onClick={onClose}>
      <div ref={panel} className="dialog pj-detail" role="dialog" aria-modal="true" aria-label={`Aufgabe ${item.title}`} tabIndex={-1}
        onClick={e => e.stopPropagation()} style={{ ['--pc' as string]: project?.color ?? 'var(--accent)' }}>
        <div className="pj-detail-head">
          <input type="checkbox" className="pj-check" checked={done} onChange={e => setDone(e.target.checked)} aria-label="Erledigt" />
          <CommitInput className="pj-title-input" value={item.title} aria-label="Titel" maxLength={500} onCommit={v => v.trim() && set({ title: v.trim() })} />
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen" title="Schließen (Esc)"><CloseIcon /></button>
        </div>
        <p className="muted small pj-crumb">
          <i className="pj-dot" style={{ background: project?.color ?? 'var(--task)' }} />{project?.name ?? '?'}
          {parent && <> · <button className="linkish" onClick={() => onOpen(parent.id)}>↑ {parent.title}</button></>}
          {item.reminder && <> · 🔔 Apple Erinnerungen{item.reminder.list ? ` („${item.reminder.list}“)` : ''}</>}
        </p>

        <div className="grid2">
          <Field label="Status">
            <select value={item.status} onChange={e => set({ status: e.target.value })}>
              {project?.columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Priorität">
            <select value={item.priority} onChange={e => set({ priority: Number(e.target.value) })}>
              {PRIORITY_LABEL.map((l, i) => <option key={i} value={i}>{l}</option>)}
            </select>
          </Field>
          <Field label="Fällig">
            <input type="date" value={item.due ?? ''} onChange={e => set({ due: e.target.value || null })} />
          </Field>
          <Field label="Uhrzeit (optional)">
            <input type="time" value={item.dueTime === null ? '' : minToHm(item.dueTime)} disabled={!item.due}
              onChange={e => set({ dueTime: e.target.value ? hmToMin(e.target.value) : null })} />
          </Field>
          <Field label="Dauer (Minuten)">
            <input type="number" min={0} step={15} inputMode="numeric" value={item.estimate ?? ''} placeholder="z. B. 90"
              onChange={e => { const n = Math.round(Number(e.target.value)); set({ estimate: e.target.value === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(n, 100_000) }); }} />
          </Field>
          <Field label="Ziel">
            <select value={item.goalId == null ? '~' : item.goalId} aria-label="Ziel"
              onChange={e => set({ goalId: e.target.value === '~' ? null : e.target.value })}>
              <option value="~">{parent ? 'wie Hauptaufgabe' : 'wie Projekt'}{inherited ? ` (${inherited.title})` : ' (kein Ziel)'}</option>
              <option value="">kein Ziel</option>
              {data.goals.map(g => <option key={g.id} value={g.id}>🎯 {g.title}</option>)}
              {item.goalId && !goalOf(item.goalId) && <option value={item.goalId}>(unbekanntes Ziel)</option>}
            </select>
          </Field>
          <Field label="Projekt">
            <select value={item.projectId} onChange={e => set({ projectId: e.target.value })} disabled={!!item.parentId}>
              {projects.filter(p => !p.archived || p.id === item.projectId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        </div>
        <label className="abs-check"><input type="checkbox" checked={item.noSchedule} onChange={e => set({ noSchedule: e.target.checked })} />nicht einplanen</label>
        {goal && !done && !reason
          ? <p className="muted small">🎯 Nutzt die Zeit des Ziels „{goal.title}“ (früheste Fälligkeit zuerst){item.due ? `; reicht sie bis ${fmtDay(item.due)} nicht, wird der Rest zusätzlich eingeplant` : ''}.</p>
          : item.estimate ? <p className="muted small">{schedulable(item, project, items) ? '📅 Wird automatisch im Kalender eingeplant' + (item.due ? ` (bis ${fmtDay(item.due)}).` : '.') : reason}</p> : null}
        <ProgressLine item={item} items={items} data={data} project={project} onDone={() => setDone(true)} />
        {upcoming.length > 0 && (
          <ul className="pj-blocks">
            {upcoming.map(b => <li key={b.id}>📅 {fmtDay(b.date)} {minToHm(b.start)}–{minToHm(b.end)}{taskOf(b) !== item.id ? ` · ${items.find(i => i.id === taskOf(b))?.title ?? ''}` : ''}{b.source.type === 'goal' ? ` · 🎯 ${goalOf(b.source.id)?.title ?? ''}` : ''}</li>)}
          </ul>
        )}

        <h3>Tags</h3>
        <div className="pj-tags">
          {item.tags.map(t => <span key={t} className="pj-tag">{t}<button aria-label={`Tag ${t} entfernen`} onClick={() => set({ tags: item.tags.filter(x => x !== t) })}>×</button></span>)}
          <input className="pj-tag-input" value={tag} placeholder="Tag hinzufügen" aria-label="Tag hinzufügen" onChange={e => setTag(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } }} onBlur={addTag} />
        </div>

        <h3>Notizen <button className="linkish small" onClick={() => setEditNotes(v => !v)}>{editNotes ? 'Vorschau' : 'Bearbeiten'}</button></h3>
        {editNotes
          ? <CommitInput multiline rows={6} className="pj-notes" value={item.notes} aria-label="Notizen (Markdown)" placeholder="Markdown: **fett**, *kursiv*, - Liste, [Link](https://…)" onCommit={notes => set({ notes })} />
          : item.notes ? <div onDoubleClick={() => setEditNotes(true)}><Markdown text={item.notes} className="pj-md" /></div> : <p className="muted small">Keine Notizen.</p>}

        <h3>Checkliste{item.checklist.length ? ` (${item.checklist.filter(c => c.done).length}/${item.checklist.length})` : ''}</h3>
        <ul className="pj-checklist">
          {item.checklist.map(c => (
            <li key={c.id}>
              <input type="checkbox" checked={c.done} aria-label={c.text} onChange={e => set({ checklist: item.checklist.map(x => (x.id === c.id ? { ...x, done: e.target.checked } : x)) })} />
              <CommitInput value={c.text} aria-label="Eintrag" onCommit={v => v.trim() ? set({ checklist: item.checklist.map(x => (x.id === c.id ? { ...x, text: v.trim().slice(0, 300) } : x)) }) : set({ checklist: item.checklist.filter(x => x.id !== c.id) })} />
              <button className="icon-x" aria-label="Eintrag löschen" onClick={() => set({ checklist: item.checklist.filter(x => x.id !== c.id) })}>×</button>
            </li>
          ))}
        </ul>
        <form className="pj-add" onSubmit={e => { e.preventDefault(); if (check.trim()) set({ checklist: [...item.checklist, { id: uid(), text: check.trim().slice(0, 300), done: false }] }); setCheck(''); }}>
          <input value={check} onChange={e => setCheck(e.target.value)} placeholder="Neuer Eintrag" aria-label="Neuer Checklisten-Eintrag" />
          <button type="submit">+</button>
        </form>

        {!item.parentId && <>
          <h3>Unteraufgaben{subs.length ? ` · ${fmtDuration(subtaskEstimate(item, items))} geschätzt` : ''}</h3>
          <ul className="pj-subs">
            {subs.map(s => (
              <li key={s.id}>
                <input type="checkbox" checked={isDone(project, s)} aria-label={`${s.title} erledigt`}
                  onChange={e => project && store.updateItem(s.id, { status: e.target.checked ? doneCol! : defaultColumn(project.columns) })} />
                <button className="linkish" onClick={() => onOpen(s.id)}>{s.title}</button>
                <span className="muted small">{s.estimate ? fmtDuration(s.estimate) : 'ohne Dauer'}</span>
              </li>
            ))}
          </ul>
          <form className="pj-add" onSubmit={e => { e.preventDefault(); if (sub.trim()) store.createItem({ projectId: item.projectId, parentId: item.id, title: sub.trim().slice(0, 500) }); setSub(''); }}>
            <input value={sub} onChange={e => setSub(e.target.value)} placeholder="Neue Unteraufgabe" aria-label="Neue Unteraufgabe" />
            <button type="submit">+</button>
          </form>
        </>}

        {(data.places ?? []).length > 0 && <>
          <h3>Orte</h3>
          <PlacePrefsField places={data.places ?? []}
            value={{ preferredPlaces: item.places.preferred, excludedPlaces: item.places.excluded }}
            onChange={p => set({ places: { preferred: p.preferredPlaces ?? [], excluded: p.excludedPlaces ?? [] } })} />
        </>}

        {loggedIn && item.version > 0 && <><h3>Verlauf</h3><History store={store} id={item.id} /></>}

        <div className="row pj-detail-actions">
          <button className="danger" onClick={() => { if (confirm(`„${item.title}“${subs.length ? ' und ihre Unteraufgaben' : ''} löschen?`)) { store.deleteItem(item.id); onClose(); } }}>Löschen</button>
          <button className="primary" onClick={onClose}>Fertig</button>
        </div>
      </div>
    </div>
  );
}
