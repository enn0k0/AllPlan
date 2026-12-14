/**
 * Bereich „Projekte“: Projektliste, Projekt-Einstellungen (Spalten, Farbe, Wochenziel, Erinnerungsliste) und je
 * Projekt die Ansichten Board (Kanban mit Ziehen & Ablegen, auch per Finger: lange drücken), Liste (Tabelle mit
 * Sortieren/Filtern/Gruppieren) und Galerie. Aufgaben öffnen die Detailansicht (ItemDetail.tsx).
 */
import { PointerEvent as RPointerEvent, RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Data } from '../types';
import { addDays, fmtDay, fmtDuration, minToHm, nowInfo, weekStartOf } from '../time';
import { displayColor, paletteOf } from '../theme';
import { Sheet } from '../Sheet';
import { effectiveGoal, goalSchedulable, itemProgress, projectWeekMinutes, subtaskEstimate } from './adapter';
import { CommitInput, Field, ItemDetail, ProgressLine } from './ItemDetail';
import {
  allTags, bySort, Column, defaultColumn, doneColumn, filterItems, GroupKey, groupItems, isDone, Item, ItemFilter, moveColumn, moveTo,
  newColumnId, PRIORITY_LABEL, Project, SortKey, sortItems,
} from './model';
import { ProjectsSnapshot, ProjectStore } from './store';

type View = 'board' | 'table' | 'gallery';
const VIEWS: [View, string][] = [['board', 'Board'], ['table', 'Liste'], ['gallery', 'Galerie']];

const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* egal */ } };

const PRIO_ICON = ['', '↓', '•', '❗'];

/** Was der Bereich von außen öffnen soll (z. B. „Aufgabe öffnen“ im Kalender-Popup). */
export interface ProjectsTarget { projectId?: string; itemId?: string; seq: number }

export function ProjectsSheet({ store, snap, data, today, loggedIn, target, onClose }: {
  store: ProjectStore; snap: ProjectsSnapshot; data: Data; today: string; loggedIn: boolean; target?: ProjectsTarget | null; onClose: () => void;
}) {
  const [pid, setPid] = useState<string | null>(() => target?.projectId ?? lsGet('allplan:projects:open'));
  const [detail, setDetail] = useState<string | null>(target?.itemId ?? null);
  const [settings, setSettings] = useState(false);
  const [view, setViewState] = useState<View>(() => (lsGet('allplan:projects:view') as View) || 'board');
  const setView = (v: View) => { setViewState(v); lsSet('allplan:projects:view', v); };
  useEffect(() => {
    if (!target) return;
    if (target.projectId) setPid(target.projectId);
    setDetail(target.itemId ?? null);
  }, [target]);
  const project = snap.projects.find(p => p.id === pid);
  useEffect(() => { lsSet('allplan:projects:open', project ? project.id : ''); }, [project]);
  const open = (id: string | null) => { setPid(id); setSettings(false); };
  const item = detail ? snap.items.find(i => i.id === detail) : undefined;
  const closeDetail = useCallback(() => setDetail(null), []);

  const head = project ? (
    <div className="pj-head">
      <button className="linkish" onClick={() => open(null)} aria-label="Zurück zur Projektliste">‹ Projekte</button>
      <span className="pj-head-name"><i className="pj-dot" style={{ background: project.color ?? 'var(--task)' }} />{project.name}</span>
      {!settings && (
        <div className="seg pj-views" role="group" aria-label="Ansicht">
          {VIEWS.map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}
        </div>
      )}
      <button className={'icon-btn pj-gear' + (settings ? ' on' : '')} aria-pressed={settings} onClick={() => setSettings(v => !v)} title="Projekt bearbeiten" aria-label="Projekt bearbeiten">⚙︎</button>
    </div>
  ) : null;

  return (
    <Sheet title="Projekte" onClose={onClose} head={head} className="pj-sheet">
      <SyncLine snap={snap} loggedIn={loggedIn} onRetry={() => void store.sync(true)} />
      {!snap.loaded ? <p className="muted">Lade …</p>
        : !project ? <ProjectList store={store} snap={snap} data={data} onOpen={open} />
          : settings ? <ProjectSettings key={project.id} store={store} project={project} items={snap.items} data={data} onDeleted={() => open(null)} />
            : <ProjectView store={store} project={project} items={snap.items} data={data} today={today} view={view} onOpenItem={setDetail} />}
      {item && <ItemDetail key={item.id} store={store} items={snap.items} projects={snap.projects} item={item} data={data} loggedIn={loggedIn}
        onOpen={setDetail} onClose={closeDetail} />}
    </Sheet>
  );
}

function SyncLine({ snap, loggedIn, onRetry }: { snap: ProjectsSnapshot; loggedIn: boolean; onRetry: () => void }) {
  if (!loggedIn) return null;
  if (snap.error) return <p className="pj-sync err">⚠ {snap.error} <button className="linkish" onClick={onRetry}>Erneut versuchen</button></p>;
  if (snap.status === 'offline') return <p className="pj-sync muted small">⏸ Offline – {snap.pending ? `${snap.pending} Änderung(en) werden später übertragen` : 'Änderungen werden später übertragen'}.</p>;
  if (!snap.ready) return <p className="pj-sync muted small">⟳ Projekte werden abgerufen …</p>;
  return null;
}

// ------------------------------------------------------------------ Projektliste

function weekInfo(p: Project, items: Item[], data: Data, today: string) {
  if (!p.weeklyMinutes) return null;
  const ids = new Set(items.filter(i => i.projectId === p.id).map(i => i.id));
  const w = projectWeekMinutes(data, weekStartOf(today), ids);
  return { ...w, target: p.weeklyMinutes };
}

function WeekBar({ w, color }: { w: { done: number; planned: number; target: number }; color: string }) {
  const pct = (m: number) => `${Math.min(100, (m / w.target) * 100)}%`;
  return (
    <div className="pj-week" title="Wochenziel des Projekts (erledigte und geplante Zeit dieser Woche)">
      <span className="muted small">Woche: {fmtDuration(w.done)} / {fmtDuration(w.target)}{w.planned ? ` · ${fmtDuration(w.planned)} geplant` : ''}</span>
      <div className="bar"><div style={{ width: pct(w.done), background: color }} /><div style={{ width: pct(w.planned), background: color, opacity: 0.35 }} /></div>
    </div>
  );
}

function ProjectList({ store, snap, data, onOpen }: { store: ProjectStore; snap: ProjectsSnapshot; data: Data; onOpen: (id: string) => void }) {
  const [name, setName] = useState('');
  const [archived, setArchived] = useState(false);
  const palette = paletteOf(data.settings);
  const list = snap.projects.filter(p => p.archived === archived).sort(bySort);
  const today = nowInfo().date;
  const add = () => {
    const n = name.trim();
    if (!n) return;
    const id = store.createProject({ name: n.slice(0, 200), color: palette[snap.projects.length % palette.length] ?? null });
    setName('');
    onOpen(id);
  };
  return (
    <div className="panel pj-list">
      <form className="pj-add" onSubmit={e => { e.preventDefault(); add(); }}>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Neues Projekt, z. B. Umzug" aria-label="Name des neuen Projekts" />
        <button className="primary" type="submit">Anlegen</button>
      </form>
      {!list.length && !archived && (
        <div className="card">
          <p><b>Projekte</b> sammeln Aufgaben wie in Trello oder Notion (Board, Liste, Galerie). Aufgaben mit <i>Dauer</i> plant
            der Assistent automatisch in deinen Kalender – bis zur Fälligkeit, in Blöcken wie Aufgaben.</p>
        </div>
      )}
      <ul className="list pj-projects">
        {list.map(p => {
          const its = snap.items.filter(i => i.projectId === p.id && !i.parentId);
          const open = its.filter(i => !isDone(p, i));
          const est = open.reduce((s, i) => s + itemProgress(i, snap.items, data).unplanned + itemProgress(i, snap.items, data).planned, 0);
          const w = weekInfo(p, snap.items, data, today);
          return (
            <li key={p.id} onClick={() => onOpen(p.id)} className="pj-project-row" style={{ ['--pc' as string]: p.color ?? 'var(--task)' }}>
              <i style={{ background: p.color ?? 'var(--task)' }} />
              <div className="pj-project-main">
                <span className="pj-project-name">{p.name}</span>
                {w && <WeekBar w={w} color={p.color ?? 'var(--accent)'} />}
              </div>
              <span className="muted">{open.length} offen{est ? ` · ${fmtDuration(est)} übrig` : ''}</span>
            </li>
          );
        })}
      </ul>
      <label className="abs-check"><input type="checkbox" checked={archived} onChange={e => setArchived(e.target.checked)} />Archivierte Projekte zeigen</label>
    </div>
  );
}

// ------------------------------------------------------------------ Projekt-Einstellungen

function ProjectSettings({ store, project, items, data, onDeleted }: { store: ProjectStore; project: Project; items: Item[]; data: Data; onDeleted: () => void }) {
  const set = (p: Partial<Project>) => store.updateProject(project.id, p);
  const palette = paletteOf(data.settings);
  const colors = project.color && !palette.includes(project.color) ? [project.color, ...palette] : palette;
  const cols = project.columns;
  const [newCol, setNewCol] = useState('');
  const setCols = (c: Column[]) => set({ columns: c });
  const count = (id: string) => items.filter(i => i.projectId === project.id && i.status === id).length;
  return (
    <div className="panel form pj-settings">
      <Field label="Name"><CommitInput value={project.name} maxLength={200} aria-label="Name" onCommit={v => v.trim() && set({ name: v.trim() })} /></Field>
      <Field label="Farbe">
        <div className="colors">{colors.map(c => (
          <button type="button" key={c} style={{ background: c }} className={c === project.color ? 'on' : ''} aria-label={`Farbe ${c}`} aria-pressed={c === project.color} onClick={() => set({ color: c })} />
        ))}</div>
      </Field>
      <div className="grid2">
        <Field label="Wochenziel (Stunden, optional)">
          <input type="number" min={0} max={168} step={0.5} value={project.weeklyMinutes ? project.weeklyMinutes / 60 : ''} placeholder="z. B. 5"
            onChange={e => { const h = Number(e.target.value); set({ weeklyMinutes: e.target.value === '' || !(h > 0) ? null : Math.min(10_080, Math.round(h * 60)) }); }} />
        </Field>
        <Field label="Erinnerungsliste">
          <CommitInput value={project.remindersList ?? ''} placeholder="Liste in Apple Erinnerungen" aria-label="Erinnerungsliste" maxLength={200}
            onCommit={v => set({ remindersList: v.trim() || null })} />
        </Field>
      </div>
      <Field label="Standard-Ziel">
        <select value={project.goalId ?? ''} onChange={e => set({ goalId: e.target.value || null })} aria-label="Standard-Ziel">
          <option value="">kein Ziel</option>
          {data.goals.map(g => <option key={g.id} value={g.id}>🎯 {g.title}</option>)}
          {project.goalId && !data.goals.some(g => g.id === project.goalId) && <option value={project.goalId}>(unbekanntes Ziel)</option>}
        </select>
      </Field>
      <p className="muted small">Standard-Ziel: Aufgaben ohne eigenes Ziel nutzen die Zeit dieses Wochenziels – der Planer füllt dessen Blöcke
        mit den offenen Aufgaben (früheste Fälligkeit zuerst) statt sie extra einzuplanen.</p>
      <p className="muted small">Wochenziel: zeigt, wie viel Zeit diese Woche in Blöcken dieses Projekts erledigt bzw. geplant ist.
        Erinnerungsliste: Name der Liste in Apple Erinnerungen, die der Kurzbefehl mit diesem Projekt abgleicht
        (Anleitung: <code>docs/shortcuts.md</code>, Token unter Einstellungen → Zugriffs-Tokens).</p>

      <h3>Spalten</h3>
      <ul className="pj-cols">
        {cols.map((c, i) => (
          <li key={c.id}>
            <CommitInput value={c.name} aria-label={`Spalte ${c.name}`} maxLength={60} onCommit={v => v.trim() && setCols(cols.map(x => (x.id === c.id ? { ...x, name: v.trim() } : x)))} />
            <label className="pj-done-radio" title="Spalte für erledigte Aufgaben (genau eine)">
              <input type="radio" name="pj-done-col" checked={c.done} onChange={() => setCols(cols.map(x => ({ ...x, done: x.id === c.id })))} />erledigt
            </label>
            <button type="button" aria-label="Nach oben" disabled={i === 0} onClick={() => setCols(moveColumn(cols, i, i - 1))}>↑</button>
            <button type="button" aria-label="Nach unten" disabled={i === cols.length - 1} onClick={() => setCols(moveColumn(cols, i, i + 1))}>↓</button>
            <button type="button" className="danger" aria-label={`Spalte ${c.name} löschen`} disabled={c.done || cols.length <= 1}
              title={c.done ? 'Die Erledigt-Spalte kann nicht gelöscht werden (erst eine andere als „erledigt“ wählen)' : undefined}
              onClick={() => {
                const n = count(c.id);
                if (n && !confirm(`Spalte „${c.name}“ löschen? ${n} Aufgabe(n) kommen in die Standardspalte.`)) return;
                setCols(cols.filter(x => x.id !== c.id));
              }}>×</button>
          </li>
        ))}
      </ul>
      {cols.length < 20 && (
        <form className="pj-add" onSubmit={e => { e.preventDefault(); const n = newCol.trim().slice(0, 60); if (n) setCols([...cols.filter(x => !x.done), { id: newColumnId(cols, n), name: n, done: false }, ...cols.filter(x => x.done)]); setNewCol(''); }}>
          <input value={newCol} onChange={e => setNewCol(e.target.value)} placeholder="Neue Spalte" aria-label="Neue Spalte" />
          <button type="submit">+</button>
        </form>
      )}

      <h3>Projekt</h3>
      <div className="row">
        <button onClick={() => set({ archived: !project.archived })}>{project.archived ? 'Wiederherstellen' : 'Archivieren'}</button>
        <button className="danger" onClick={() => { if (confirm(`Projekt „${project.name}“ mit allen Aufgaben löschen?`)) { store.deleteProject(project.id); onDeleted(); } }}>Projekt löschen</button>
      </div>
      <p className="muted small">Archivierte Projekte werden nicht mehr eingeplant.</p>
    </div>
  );
}

// ------------------------------------------------------------------ Projektansicht

function ProjectView({ store, project, items, data, today, view, onOpenItem }: {
  store: ProjectStore; project: Project; items: Item[]; data: Data; today: string; view: View; onOpenItem: (id: string) => void;
}) {
  const mine = useMemo(() => items.filter(i => i.projectId === project.id), [items, project.id]);
  const w = weekInfo(project, items, data, today);
  return (
    <div className="pj-view" style={{ ['--pc' as string]: project.color ?? 'var(--accent)' }}>
      {w && <WeekBar w={w} color={project.color ?? 'var(--accent)'} />}
      {view === 'board' && <Board store={store} project={project} items={mine} all={items} data={data} onOpenItem={onOpenItem} />}
      {view === 'table' && <Table store={store} project={project} items={mine} all={items} data={data} today={today} onOpenItem={onOpenItem} />}
      {view === 'gallery' && <Gallery project={project} items={mine} all={items} data={data} onOpenItem={onOpenItem} />}
    </div>
  );
}

/** Ziel der Aufgabe (eigenes, von der Hauptaufgabe oder Standard-Ziel des Projekts) als kleiner Chip in Zielfarbe. */
export function GoalChip({ it, all, data, project }: { it: Item; all: Item[]; data: Data; project: Project | undefined }) {
  const id = effectiveGoal(it, all, project);
  const g = id ? data.goals.find(x => x.id === id) : undefined;
  if (!g) return null;
  return (
    <span className="pj-goal" style={{ ['--gc' as string]: displayColor(data.settings, g.color) }}
      title={`Nutzt die Zeit des Ziels „${g.title}“${it.goalId == null ? ' (geerbt)' : ''}`}>🎯 {g.title}</span>
  );
}

/** Kurzinfo einer Karte: Fälligkeit, Dauer/Fortschritt, Ziel, Unteraufgaben, Checkliste, Tags. */
function CardMeta({ it, all, data, project }: { it: Item; all: Item[]; data: Data; project: Project }) {
  const subs = all.filter(s => s.parentId === it.id);
  const pr = itemProgress(it, all, data);
  const done = isDone(project, it);
  const overdue = !done && it.due && it.due < nowInfo().date;
  // ohne Schätzung, aber mit Ziel: nimmt Zielzeit, bis sie erledigt ist (kein „Dauer schätzen“ nötig)
  const viaGoal = !pr.estimate && goalSchedulable(it, project, all, new Set(data.goals.map(g => g.id)));
  return (
    <span className="pj-meta">
      {it.due && <span className={overdue ? 'pj-overdue' : ''}>📅 {fmtDay(it.due)}{it.dueTime !== null ? ` ${minToHm(it.dueTime)}` : ''}</span>}
      {pr.estimate > 0 ? <span title="erledigt / geschätzt">⏱ {fmtDuration(pr.done)}/{fmtDuration(pr.estimate)}</span>
        : viaGoal ? (pr.done > 0 ? <span title="erledigt (ohne Schätzung)">⏱ {fmtDuration(pr.done)}</span> : null)
        : !done && !it.noSchedule ? <span className="pj-noest" title="Dauer schätzen, um einzuplanen">⏱ ?</span> : null}
      <GoalChip it={it} all={all} data={data} project={project} />
      {it.noSchedule && <span title="nicht einplanen">⊘</span>}
      {subs.length > 0 && <span>↳ {subs.filter(s => isDone(project, s)).length}/{subs.length}{subtaskEstimate(it, all) ? ` · ${fmtDuration(subtaskEstimate(it, all))}` : ''}</span>}
      {it.checklist.length > 0 && <span>☑ {it.checklist.filter(c => c.done).length}/{it.checklist.length}</span>}
      {it.tags.map(t => <span key={t} className="pj-tag">{t}</span>)}
      {pr.complete && !done && <span className="pj-ready" title="Alle eingeplante Zeit erledigt">✓ Zeit erledigt</span>}
    </span>
  );
}

// ------------------------------------------------------------------ Board (Kanban)

interface Drag { id: string; x: number; y: number; dx: number; dy: number; w: number; over: { status: string; index: number } | null }

/**
 * Ziehen & Ablegen mit Pointer Events. Maus/Stift: ab 5 px Bewegung. Finger: lange drücken (350 ms) – vorher
 * scrollt die Seite wie gewohnt; während des Ziehens wird das Scrollen per touchmove.preventDefault unterbunden.
 */
function useBoardDrag(root: RefObject<HTMLDivElement | null>, onDrop: (id: string, status: string, index: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  dragRef.current = drag;

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const tm = (e: TouchEvent) => { if (dragRef.current) e.preventDefault(); };
    el.addEventListener('touchmove', tm, { passive: false });
    return () => el.removeEventListener('touchmove', tm);
  }, [root]);

  const overAt = (x: number, y: number, id: string): Drag['over'] => {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-col]');
    if (!hit || !root.current?.contains(hit)) return dragRef.current?.over ?? null;
    const cards = [...hit.querySelectorAll<HTMLElement>('[data-card]')].filter(c => c.dataset.card !== id);
    const index = cards.filter(c => { const r = c.getBoundingClientRect(); return r.top + r.height / 2 < y; }).length;
    return { status: hit.dataset.col!, index };
  };

  const autoScroll = (x: number, y: number) => {
    const sc = root.current?.querySelector<HTMLElement>('.pj-board');
    if (sc) {
      const r = sc.getBoundingClientRect();
      if (x < r.left + 40) sc.scrollLeft -= 14; else if (x > r.right - 40) sc.scrollLeft += 14;
    }
    const body = root.current?.closest<HTMLElement>('.msheet-body');
    if (body) {
      const r = body.getBoundingClientRect();
      if (y < r.top + 40) body.scrollTop -= 14; else if (y > r.bottom - 40) body.scrollTop += 14;
    }
  };

  const onPointerDown = (e: RPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('input,button,a,select,textarea')) return;
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, touch = e.pointerType === 'touch';
    let started = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = (x: number, y: number) => {
      started = true;
      suppressClick.current = true;
      if (touch && 'vibrate' in navigator) try { navigator.vibrate(10); } catch { /* egal */ }
      setDrag({ id, x, y, dx: sx - rect.left, dy: sy - rect.top, w: rect.width, over: overAt(x, y, id) });
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (!started) {
        if (touch) { if (dist > 8) cleanup(); return; } // Finger bewegt: normales Scrollen
        if (dist > 5) start(ev.clientX, ev.clientY);
        return;
      }
      ev.preventDefault();
      autoScroll(ev.clientX, ev.clientY);
      setDrag(d => d && { ...d, x: ev.clientX, y: ev.clientY, over: overAt(ev.clientX, ev.clientY, id) });
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const d = dragRef.current;
      cleanup();
      if (started && d?.over && ev.type === 'pointerup') onDrop(id, d.over.status, d.over.index);
      setDrag(null);
      setTimeout(() => { suppressClick.current = false; }, 0);
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    if (touch) timer = setTimeout(() => start(sx, sy), 350);
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return { drag, onPointerDown, suppressClick };
}

function Board({ store, project, items, all, data, onOpenItem }: { store: ProjectStore; project: Project; items: Item[]; all: Item[]; data: Data; onOpenItem: (id: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const top = items.filter(i => !i.parentId);
  const drop = (id: string, status: string, index: number) => {
    for (const [k, patch] of Object.entries(moveTo(top, id, status, index))) store.updateItem(k, patch);
  };
  const { drag, onPointerDown, suppressClick } = useBoardDrag(root, drop);
  const [adding, setAdding] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const dragged = drag ? top.find(i => i.id === drag.id) : undefined;
  return (
    <div ref={root} className={'pj-board-wrap' + (drag ? ' dragging' : '')}>
      <div className="pj-board">
        {project.columns.map(c => {
          const cards = top.filter(i => i.status === c.id).sort(bySort);
          const shown = drag ? cards.filter(i => i.id !== drag.id) : cards;
          const ph = drag?.over?.status === c.id ? drag.over.index : -1;
          return (
            <section key={c.id} className={'pj-col' + (c.done ? ' done' : '') + (ph >= 0 ? ' over' : '')} data-col={c.id} aria-label={`Spalte ${c.name}`}>
              <h4>{c.name} <span className="muted">{cards.length}</span></h4>
              <ul>
                {shown.map((it, i) => (
                  <li key={it.id} className="pj-slot">
                    {ph === i && <div className="pj-ph" style={{ height: 44 }} />}
                    <div className={'pj-card' + (isDone(project, it) ? ' is-done' : '')} data-card={it.id} role="button" tabIndex={0}
                      onPointerDown={e => onPointerDown(e, it.id)} onContextMenu={e => e.preventDefault()}
                      onClick={() => { if (!suppressClick.current) onOpenItem(it.id); }}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenItem(it.id); } }}>
                      <span className="pj-card-title">{PRIO_ICON[it.priority] && <b className={`pj-prio p${it.priority}`} aria-label={`Priorität ${PRIORITY_LABEL[it.priority]}`}>{PRIO_ICON[it.priority]} </b>}{it.title}</span>
                      <CardMeta it={it} all={all} data={data} project={project} />
                    </div>
                  </li>
                ))}
                {ph >= shown.length && <li className="pj-slot"><div className="pj-ph" style={{ height: 44 }} /></li>}
              </ul>
              {adding === c.id ? (
                <form className="pj-add" onSubmit={e => { e.preventDefault(); if (title.trim()) store.createItem({ projectId: project.id, title: title.trim().slice(0, 500), status: c.id }); setTitle(''); }}>
                  <input autoFocus value={title} onChange={e => setTitle(e.target.value)} placeholder="Titel der Karte" aria-label={`Neue Karte in ${c.name}`}
                    onBlur={() => { if (!title.trim()) setAdding(null); }} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setAdding(null); } }} />
                  <button type="submit">+</button>
                </form>
              ) : <button className="pj-add-card" onClick={() => { setAdding(c.id); setTitle(''); }}>+ Karte</button>}
            </section>
          );
        })}
      </div>
      {drag && dragged && (
        <div className="pj-card pj-ghost" style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.w }} aria-hidden>
          <span className="pj-card-title">{dragged.title}</span>
        </div>
      )}
      <p className="muted small pj-board-hint">Karten ziehen zum Verschieben (am Handy: lange drücken). Antippen öffnet die Details.</p>
    </div>
  );
}

// ------------------------------------------------------------------ Liste (Tabelle)

function Table({ store, project, items, all, data, today, onOpenItem }: {
  store: ProjectStore; project: Project; items: Item[]; all: Item[]; data: Data; today: string; onOpenItem: (id: string) => void;
}) {
  const [f, setF] = useState<ItemFilter>({});
  const [sort, setSort] = useState<SortKey>('manual');
  const [desc, setDesc] = useState(false);
  const [group, setGroup] = useState<GroupKey>('status');
  const [title, setTitle] = useState('');
  const tags = allTags(items);
  const list = sortItems(filterItems(items, f, today, addDays(weekStartOf(today), 6)), sort, project.columns, desc);
  const groups = groupItems(list, group, project.columns);
  const doneCol = doneColumn(project.columns)!;
  const colName = (s: string) => project.columns.find(c => c.id === s)?.name ?? s;
  return (
    <div className="pj-table-wrap">
      <form className="pj-add" onSubmit={e => { e.preventDefault(); if (title.trim()) store.createItem({ projectId: project.id, title: title.trim().slice(0, 500) }); setTitle(''); }}>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Neue Aufgabe" aria-label="Neue Aufgabe" />
        <button type="submit">+</button>
      </form>
      <div className="pj-filters">
        <input type="search" value={f.text ?? ''} onChange={e => setF({ ...f, text: e.target.value })} placeholder="Suchen" aria-label="Suchen" />
        <select value={f.status ?? ''} onChange={e => setF({ ...f, status: e.target.value || undefined })} aria-label="Status">
          <option value="">Alle Spalten</option>{project.columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={f.tag ?? ''} onChange={e => setF({ ...f, tag: e.target.value || undefined })} aria-label="Tag">
          <option value="">Alle Tags</option>{tags.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select value={f.due ?? ''} onChange={e => setF({ ...f, due: e.target.value as ItemFilter['due'] })} aria-label="Fälligkeit">
          <option value="">Jede Fälligkeit</option><option value="overdue">überfällig</option><option value="week">bis Ende der Woche</option>
          <option value="set">mit Fälligkeit</option><option value="none">ohne Fälligkeit</option>
        </select>
        <select value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Sortieren">
          <option value="manual">Reihenfolge</option><option value="title">Titel</option><option value="due">Fälligkeit</option>
          <option value="priority">Priorität</option><option value="status">Status</option><option value="estimate">Dauer</option><option value="updated">Zuletzt geändert</option>
        </select>
        <button type="button" onClick={() => setDesc(v => !v)} aria-label={desc ? 'absteigend' : 'aufsteigend'} title="Richtung">{desc ? '↓' : '↑'}</button>
        <select value={group} onChange={e => setGroup(e.target.value as GroupKey)} aria-label="Gruppieren">
          <option value="status">nach Status</option><option value="priority">nach Priorität</option><option value="none">ohne Gruppen</option>
        </select>
      </div>
      {groups.map(g => (
        <div key={g.key} className="pj-group">
          {g.label && <h3>{g.label} <span className="muted">{g.items.length}</span></h3>}
          <ul className="pj-rows">
            {g.items.map(it => {
              const done = isDone(project, it);
              const pr = itemProgress(it, all, data);
              return (
                <li key={it.id} className={'pj-row' + (done ? ' is-done' : '') + (it.parentId ? ' sub' : '')} onClick={() => onOpenItem(it.id)}>
                  <input type="checkbox" checked={done} aria-label={`${it.title} erledigt`} onClick={e => e.stopPropagation()}
                    onChange={e => store.updateItem(it.id, { status: e.target.checked ? doneCol : defaultColumn(project.columns) })} />
                  <span className="pj-row-title">{it.parentId ? '↳ ' : ''}{PRIO_ICON[it.priority] ? `${PRIO_ICON[it.priority]} ` : ''}{it.title}</span>
                  <span className="pj-row-status muted">{colName(it.status)}</span>
                  <span className={'pj-row-due' + (!done && it.due && it.due < today ? ' pj-overdue' : '')}>{it.due ? fmtDay(it.due) : ''}</span>
                  <span className="pj-row-est muted">{pr.estimate ? `${fmtDuration(pr.done)}/${fmtDuration(pr.estimate)}` : done || it.noSchedule ? '' : effectiveGoal(it, all, project) ? (pr.done ? fmtDuration(pr.done) : '') : '⏱ ?'}</span>
                  <span className="pj-row-goal"><GoalChip it={it} all={all} data={data} project={project} /></span>
                  <span className="pj-row-tags">{it.tags.map(t => <span key={t} className="pj-tag">{t}</span>)}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {!list.length && <p className="muted">Keine Aufgaben{Object.values(f).some(Boolean) ? ' für diesen Filter' : ''}.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Galerie

function Gallery({ project, items, all, data, onOpenItem }: { project: Project; items: Item[]; all: Item[]; data: Data; onOpenItem: (id: string) => void }) {
  const cols = project.columns;
  const list = items.filter(i => !i.parentId).sort((a, b) => cols.findIndex(c => c.id === a.status) - cols.findIndex(c => c.id === b.status) || bySort(a, b));
  return (
    <div className="pj-gallery">
      {list.map(it => (
        <button key={it.id} className={'pj-gcard' + (isDone(project, it) ? ' is-done' : '')} onClick={() => onOpenItem(it.id)}>
          <span className="pj-gcard-status muted small">{cols.find(c => c.id === it.status)?.name}</span>
          <b>{it.title}</b>
          {it.notes && <span className="pj-gcard-notes">{it.notes.replace(/[#*_`>[\]()~-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}</span>}
          <CardMeta it={it} all={all} data={data} project={project} />
          <ProgressLine item={it} items={all} data={data} project={project} />
        </button>
      ))}
      {!list.length && <p className="muted">Noch keine Aufgaben.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Assistent

/**
 * Hinweise im Assistenten: Projektaufgaben, deren geschätzte Zeit komplett erledigt ist (→ „Erledigt“ vorschlagen),
 * und offene Aufgaben ohne Dauer (werden nicht eingeplant).
 */
export function ProjectSuggestions({ store, snap, data, onOpen }: { store: ProjectStore; snap: ProjectsSnapshot; data: Data; onOpen: (t: { projectId?: string; itemId?: string }) => void }) {
  if (!snap.loaded) return null;
  const P = new Map(snap.projects.map(p => [p.id, p]));
  const live = snap.items.filter(i => { const p = P.get(i.projectId); return p && !p.archived && !isDone(p, i); });
  const complete = live.filter(i => itemProgress(i, snap.items, data).complete);
  const noEst = live.filter(i => !i.noSchedule && !i.estimate && !(snap.items.some(s => s.parentId === i.id)));
  if (!complete.length && !noEst.length) return null;
  return (
    <>
      <h3>Projekte</h3>
      <ul className="issues pj-suggestions">
        {complete.slice(0, 5).map(i => {
          const p = P.get(i.projectId)!;
          return (
            <li key={i.id} className="info">
              <span>✓ „{p.name}: {i.title}“ – die geschätzte Zeit ist erledigt. Fertig?</span>
              <span className="row">
                <button className="primary" onClick={() => store.updateItem(i.id, { status: doneColumn(p.columns)! })}>Erledigt</button>
                <button onClick={() => onOpen({ projectId: p.id, itemId: i.id })}>Öffnen</button>
              </span>
            </li>
          );
        })}
        {noEst.length > 0 && (
          <li className="info">
            <span>⏱ {noEst.length === 1 ? `„${noEst[0].title}“ hat` : `${noEst.length} Projektaufgaben haben`} keine Dauer – Dauer schätzen, um einzuplanen.</span>
            <span className="row"><button onClick={() => onOpen(noEst.length === 1 ? { projectId: noEst[0].projectId, itemId: noEst[0].id } : {})}>Projekte öffnen</button></span>
          </li>
        )}
      </ul>
    </>
  );
}
