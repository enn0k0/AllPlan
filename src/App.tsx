import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { activeEvents, analyze, replan, titleOf } from './scheduler';
import { loadData, saveData } from './store';
import { addDays, fmtDay, minToHm, nowInfo, weekStartOf } from './time';
import { useSwipe } from './swipe';
import { Block, BlockStatus, Data } from './types';
import { CreateAt, Selection, WeekView } from './WeekView';
import { CalendarNav, CalView, DayView, defaultView } from './DayView';
import { CreateDialog } from './CreateDialog';
import { EventDialog } from './EventDialog';
import { EventsPanel, GoalsPanel, SettingsPanel, TasksPanel } from './Panels';
import { Assistant } from './Assistant';
import { AbsencesPanel } from './Absences';
import { useUndo } from './undo';
import { AccountPanel, SyncBadge, usePlannerSync } from './Account';

type Tab = 'assistant' | 'goals' | 'events' | 'tasks' | 'settings';
const TABS: [Tab, string][] = [['assistant', 'Assistent'], ['goals', 'Ziele'], ['events', 'Termine'], ['tasks', 'Aufgaben'], ['settings', '⚙']];

const notifySupport = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

export default function App() {
  const [data, setData] = useState<Data>(loadData);
  const [now, setNow] = useState(nowInfo);
  const [ws, setWs] = useState(() => weekStartOf(nowInfo().date));
  const [tab, setTab] = useState<Tab>('assistant');
  const [sel, setSel] = useState<Selection | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [notify, setNotify] = useState<string>(notifySupport);
  // Kalender-Bedienung: Ansicht, angezeigter Tag (Tagesansicht), Anlegen-Dialog
  const [view, setView] = useState<CalView>(defaultView);
  const [day, setDay] = useState(() => nowInfo().date);
  const [create, setCreate] = useState<CreateAt | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => saveData(data), [data]);

  const plan = useCallback((d: Data) => { const n = nowInfo(); return replan(d, [weekStartOf(n.date), ws], n); }, [ws]);
  // Nutzeränderungen laufen über `update` und landen im Rückgängig-Verlauf (der Timer unten nicht)
  const { update, undo, canUndo } = useUndo(dataRef, setData, plan);
  // Server-Sync: Serverstände werden ohne Rückgängig-Eintrag übernommen; ein Rückgängig ist eine normale Änderung
  const sync = usePlannerSync(data, dataRef, setData, plan);
  // Tagesansicht: nach links/rechts wischen wechselt den Tag
  const swipe = useSwipe(dir => { const d = addDays(day, dir); setDay(d); setWs(weekStartOf(d)); }, view === 'day');

  // Neu planen bei Wochenwechsel und regelmäßig (verpasste Blöcke erkennen); Erinnerungen prüfen
  const notified = useRef(new Set<string>());
  useEffect(() => {
    const tick = () => {
      const n = nowInfo();
      setNow(n);
      setData(d => plan(d));
      const d = dataRef.current;
      const items = [
        ...activeEvents(d, n.date).map(e => ({ key: `e${e.id}${n.date}`, title: e.title, start: e.start })),
        ...d.blocks.filter(b => b.date === n.date && b.status === 'planned').map(b => ({ key: `b${b.id}`, title: titleOf(d, b), start: b.start })),
      ];
      for (const it of items) {
        const diff = it.start - n.min;
        if (diff < 0 || diff > d.settings.remindMin || notified.current.has(it.key)) continue;
        notified.current.add(it.key);
        const msg = `${it.title} um ${minToHm(it.start)}`;
        setToast(msg);
        if (notifySupport() === 'granted') new Notification('AllPlan', { body: msg });
      }
    };
    tick();
    const h = setInterval(tick, 30_000);
    return () => clearInterval(h);
  }, [plan]);

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); }, [toast]);

  const issues = useMemo(() => analyze(data, ws, now), [data, ws, now]);
  const block = sel?.kind === 'block' ? data.blocks.find(b => b.id === sel.id) : undefined;
  const ev = sel?.kind === 'event' ? data.events.find(e => e.id === sel.id) : undefined;

  const setBlock = (b: Block, p: Partial<Block>) => {
    update(d => ({ ...d, blocks: d.blocks.map(x => (x.id === b.id ? { ...x, ...p } : x)) }));
    setSel(null);
  };
  const status = (s: BlockStatus) => ({ planned: 'geplant', done: 'erledigt', skipped: 'verschoben', missed: 'verpasst' })[s];

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>AllPlan</h1>
          <button className="undo" onClick={undo} disabled={!canUndo} title="Rückgängig (Strg+Z)" aria-label="Rückgängig">↶</button>
          <SyncBadge client={sync} onOpen={() => setTab('settings')} />
        </div>
        <CalendarNav view={view} setView={setView} day={day} setDay={setDay} ws={ws} setWs={setWs} today={now.date} />
      </header>

      <main className="layout">
        <section className="cal" {...swipe}>
          {view === 'week'
            ? <WeekView data={data} ws={ws} now={now} onSelect={setSel} update={update} onCreate={setCreate} />
            : <DayView data={data} ws={ws} day={day} now={now} onSelect={setSel} update={update} onCreate={setCreate} />}
        </section>
        <aside className="side">
          <nav className="tabs">
            {TABS.map(([k, l]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {l}{k === 'assistant' && issues.some(i => i.level === 'error') ? ' •' : ''}
              </button>
            ))}
          </nav>
          {tab === 'assistant' && (
            <Assistant data={data} ws={ws} now={now} issues={issues} update={update} notify={notify}
              onNotify={() => Notification.requestPermission().then(setNotify)} />
          )}
          {tab === 'goals' && <GoalsPanel data={data} update={update} />}
          {tab === 'events' && <>
            <EventsPanel data={data} update={update} today={now.date} />
            <AbsencesPanel data={data} update={update} today={now.date} />
          </>}
          {tab === 'tasks' && <TasksPanel data={data} update={update} />}
          {tab === 'settings' && <>
            <AccountPanel client={sync} />
            <SettingsPanel data={data} update={update} />
          </>}
        </aside>
      </main>

      {(block || ev) && (
        <div className="overlay" onClick={() => setSel(null)}>
          <div className="dialog" onClick={e => e.stopPropagation()}>
            {block && <>
              <h3>{titleOf(data, block)}</h3>
              <p className="muted">{fmtDay(block.date)} · {minToHm(block.start)}–{minToHm(block.end)} · {status(block.status)}{block.locked ? ' · fixiert' : ''}</p>
              <div className="row">
                {block.status !== 'done' && <button className="primary" onClick={() => setBlock(block, { status: 'done' })}>✓ Erledigt</button>}
                {block.status === 'planned' && <button onClick={() => setBlock(block, { status: 'skipped', locked: false })} title="Der Assistent sucht einen anderen Zeitpunkt">Verschieben</button>}
                {block.status === 'planned' && <button onClick={() => setBlock(block, { locked: !block.locked })}>{block.locked ? 'Lösen' : '📌 Fixieren'}</button>}
                {block.status !== 'planned' && block.status !== 'missed' && <button onClick={() => setBlock(block, { status: 'planned' })}>Zurücksetzen</button>}
                {block.status === 'skipped' && <button className="danger" onClick={() => { update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== block.id) })); setSel(null); }}>Entfernen</button>}
              </div>
              <p className="muted small">„Verschieben“ gibt den Zeitpunkt frei; der Assistent plant den Block an anderer Stelle neu. „Fixieren“ verhindert, dass er umgeplant wird.</p>
            </>}
            {ev && sel?.kind === 'event' && (
              <EventDialog key={`${ev.id}|${sel.date}`} data={data} ev={ev} date={sel.date} update={update}
                onClose={() => setSel(null)} onEdit={() => { setTab('events'); setSel(null); }} />
            )}
          </div>
        </div>
      )}

      {create && <CreateDialog at={create} data={data} update={update} onClose={() => setCreate(null)} />}

      {toast && <div className="toast" onClick={() => setToast(null)}>🔔 {toast}</div>}
    </div>
  );
}
