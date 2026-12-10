import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyze, replan } from './scheduler';
import { loadData, saveData } from './store';
import { addDays, minToHm, nowInfo, weekStartOf } from './time';
import { useSwipe } from './swipe';
import { Data } from './types';
import { archiveOld } from './archive';
import { dueReminders } from './extras';
import { BlockDialog, ExternalDialog } from './BlockDialog';
import { CreateAt, Selection, WeekView } from './WeekView';
import { CalendarNav, CalView, DayView, defaultView, stepDay } from './DayView';
import { MonthView } from './MonthView';
import { YearView } from './YearView';
import { WeekStrip } from './WeekStrip';
import { makeSummarizer, monthStartOf } from './calgrid';
import { PHONE_LANDSCAPE, useMedia } from './media';
import { CreateDialog } from './CreateDialog';
import { EventDialog } from './EventDialog';
import { EventsPanel, GoalsPanel, SettingsPanel, TasksPanel } from './Panels';
import { Assistant } from './Assistant';
import { AbsencesPanel } from './Absences';
import { useUndo } from './undo';
import { AccountPanel, SyncBadge, usePlannerSync, useSyncState } from './Account';
import { assignableCalendars } from './appleCalendars';
import { Popup } from './Popup';

type Tab = 'assistant' | 'goals' | 'events' | 'tasks' | 'settings';
const TABS: [Tab, string][] = [['assistant', 'Assistent'], ['goals', 'Ziele'], ['events', 'Termine'], ['tasks', 'Aufgaben'], ['settings', '⚙']];

const notifySupport = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

export default function App() {
  const [data, setData] = useState<Data>(loadData);
  const [now, setNow] = useState(nowInfo);
  const [ws, setWs] = useState(() => weekStartOf(nowInfo().date));
  const [tab, setTab] = useState<Tab>('assistant');
  const [sel, setSel] = useState<Selection | null>(null);
  // Rechteck des angetippten Eintrags (Popup daneben auf breiten Bildschirmen)
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const select = useCallback((s: Selection, a?: DOMRect) => { setSel(s); setAnchor(a ?? null); }, []);
  const [toast, setToast] = useState<string | null>(null);
  const [notify, setNotify] = useState<string>(notifySupport);
  // Kalender-Bedienung: Ansicht, angezeigter Tag (Tagesansicht), Anlegen-Dialog
  const [view, setView] = useState<CalView>(defaultView);
  const [day, setDay] = useState(() => nowInfo().date);
  const [create, setCreate] = useState<CreateAt | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => saveData(data), [data]);

  const plan = useCallback((d: Data) => { const n = nowInfo(); return replan(archiveOld(d, n.date), [weekStartOf(n.date), ws], n); }, [ws]);
  // Nutzeränderungen laufen über `update` und landen im Rückgängig-Verlauf (der Timer unten nicht)
  const { update, undo, canUndo } = useUndo(dataRef, setData, plan);
  // Server-Sync: Serverstände werden ohne Rückgängig-Eintrag übernommen; ein Rückgängig ist eine normale Änderung
  const sync = usePlannerSync(data, dataRef, setData, plan);
  // Handy quer: Wochenansicht statt Tagesansicht (zurück im Hochformat wieder derselbe Tag)
  const landscape = useMedia(PHONE_LANDSCAPE);
  const shown: CalView = landscape && view === 'day' ? 'week' : view;
  const goDay = useCallback((d: string) => { setDay(d); setWs(weekStartOf(d)); }, []);
  const openDay = useCallback((d: string) => { goDay(d); setView('day'); }, [goDay]);
  const openMonth = useCallback((d: string) => { goDay(d); setView('month'); }, [goDay]);
  // Wischen: Tag, Monat, Jahr – und die Woche, wenn sie ganz auf den Bildschirm passt (Handy quer)
  const swipe = useSwipe(dir => goDay(stepDay(shown, day, dir)), shown !== 'week' || landscape);
  // Einträge je Tag für Wochenleiste, Monat und Jahr (einmal je Datenstand, je Tag zwischengespeichert)
  const summarize = useMemo(() => makeSummarizer(data), [data]);
  // Höhe der Kopfzeile, damit der Kalender genau in den Bildschirm passt und selbst scrollt
  const topRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = topRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Auswahl „Apple-Kalender“ in den Dialogen: nur angemeldet und wenn der Server die Kalenderliste geliefert hat
  const loggedIn = useSyncState(sync).loggedIn;
  const appleCals = loggedIn && Array.isArray(data.appleCalendars) ? assignableCalendars(data) : undefined;

  // Neu planen bei Wochenwechsel und regelmäßig (verpasste Blöcke erkennen); Erinnerungen prüfen
  const notified = useRef(new Set<string>());
  useEffect(() => {
    const tick = () => {
      const n = nowInfo();
      setNow(n);
      setData(d => plan(d));
      const d = dataRef.current;
      // Erinnerungen: alarms von Block/Quelle/Termin, sonst settings.defaultAlarms bzw. remindMin
      for (const it of dueReminders(d, n, notified.current)) {
        const msg = `${it.title} ${it.date === n.date ? '' : 'morgen '}um ${minToHm(it.start)}`;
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
  const ext = sel?.kind === 'external' ? data.external?.find(e => e.id === sel.id) : undefined;

  return (
    <div className="app">
      <header className="top" ref={topRef}>
        <div className="brand">
          <h1>AllPlan</h1>
          <button className="undo" onClick={undo} disabled={!canUndo} title="Rückgängig (Strg+Z)" aria-label="Rückgängig">↶</button>
          <SyncBadge client={sync} onOpen={() => setTab('settings')} />
        </div>
        <CalendarNav view={shown} setView={setView} day={day} setDay={setDay} ws={ws} setWs={setWs} today={now.date} />
      </header>

      <main className="layout">
        <section className={`cal v-${shown}`}>
          {shown === 'day' && (
            <WeekStrip day={day} today={now.date} summarize={summarize} onPick={goDay} onWeek={dir => goDay(addDays(day, 7 * dir))} />
          )}
          <div className="cal-scroll" {...swipe}>
            {shown === 'week' && <WeekView data={data} ws={ws} now={now} onSelect={select} update={update} onCreate={setCreate} />}
            {shown === 'day' && <DayView data={data} ws={ws} day={day} now={now} onSelect={select} update={update} onCreate={setCreate} />}
            {shown === 'month' && <MonthView month={monthStartOf(day)} today={now.date} summarize={summarize} onPickDay={openDay} />}
            {shown === 'year' && (
              <YearView year={Number(day.slice(0, 4))} today={now.date} summarize={summarize} onPickMonth={openMonth} onPickDay={openDay} />
            )}
          </div>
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
          {tab === 'goals' && <GoalsPanel data={data} update={update} appleCals={appleCals} />}
          {tab === 'events' && <>
            <EventsPanel data={data} update={update} today={now.date} appleCals={appleCals} />
            <AbsencesPanel data={data} update={update} today={now.date} />
          </>}
          {tab === 'tasks' && <TasksPanel data={data} update={update} appleCals={appleCals} />}
          {tab === 'settings' && <>
            <AccountPanel client={sync} />
            <SettingsPanel data={data} update={update} />
          </>}
        </aside>
      </main>

      {(block || ev || ext) && (
        <Popup onClose={() => setSel(null)} anchor={anchor} label={block ? 'Block' : ext ? 'Apple-Termin' : 'Termin'}>
            {block && <BlockDialog key={block.id} data={data} block={block} update={update} onClose={() => setSel(null)} />}
            {ext && <ExternalDialog ev={ext} onClose={() => setSel(null)} />}
            {ev && sel?.kind === 'event' && (
              <EventDialog key={`${ev.id}|${sel.date}`} data={data} ev={ev} date={sel.date} update={update}
                onClose={() => setSel(null)} onEdit={() => { setTab('events'); setSel(null); }} />
            )}
        </Popup>
      )}

      {create && <CreateDialog at={create} data={data} update={update} appleCals={appleCals} onClose={() => setCreate(null)} />}

      {toast && <div className="toast" onClick={() => setToast(null)}>🔔 {toast}</div>}
    </div>
  );
}
