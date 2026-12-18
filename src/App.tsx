import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { analyze, Issue, planWeeks, replan } from './scheduler';
import { autoEnd, focusIssues, runningSession } from './focus';
import { FocusSheet } from './FocusPanel';
import { MOVE_HINT_MS, relocations } from './relocate';
import { loadData, saveData } from './store';
import { addDays, minToHm, nowInfo, weekStartOf } from './time';
import { CarouselPages, useCarousel } from './swipe';
import { Data, FocusRef, Pause } from './types';
import { archiveOld } from './archive';
import { dueReminders } from './extras';
import { BlockDialog, ExternalDialog } from './BlockDialog';
import { CreateAt, GridScroll, Selection, WeekView } from './WeekView';
import { CalendarNav, CalView, DayView, defaultView, stepDay } from './DayView';
import { MonthView } from './MonthView';
import { YearView } from './YearView';
import { WeekStrip } from './WeekStrip';
import { addMonths, makeSummarizer, monthStartOf } from './calgrid';
import { PHONE_LANDSCAPE, SYSTEM_DARK, useMedia, WIDE } from './media';
import { applyTheme } from './theme';
import { CreateDialog } from './CreateDialog';
import { EventDialog } from './EventDialog';
import { EventsPanel, GoalsPanel, SettingsPanel, TasksPanel } from './Panels';
import { Assistant } from './Assistant';
import { AbsencesPanel } from './Absences';
import { PlacesPanel } from './PlacesUI';
import { useUndo } from './undo';
import { AccountPanel, SyncBadge, useAppleActive, usePlannerSync, useSyncState } from './Account';
import { assignableCalendars } from './appleCalendars';
import { Sheet } from './Sheet';
import { FocusIcon, GearIcon, ManageIcon, PlusIcon, ProjectsIcon, ReplanIcon, UndoIcon } from './icons';
import { ReplanMenu } from './ReplanMenu';
import type { ReplanAction } from './reset';
import { useProjects } from './projects/useProjects';
import { ProjectsSheet, ProjectSuggestions, ProjectsTarget } from './projects/ProjectsUI';
import { TokensPanel } from './projects/TokensPanel';
import { syncMirror } from './projects/adapter';
import type { ProjectStore } from './projects/store';
import { doneColumn } from './projects/model';
import { isAtToday, nextFullHour, todayTarget } from './today';
import { H } from './DayColumn';
import { Popup } from './Popup';
import { NotificationsPanel } from './Notifications';
import { DeepLink, parseDeepLink, reminderChannel, stripDeepLink } from './notify';
import { readLocalPush, refreshSubscription } from './push';

/** Reiter im Sheet „Verwalten“ (Symbol mit Liste in der Kopfzeile) */
type Tab = 'assistant' | 'goals' | 'tasks' | 'events' | 'places' | 'absences';
const TABS: [Tab, string][] = [['assistant', 'Assistent'], ['goals', 'Ziele'], ['tasks', 'Aufgaben'], ['events', 'Termine'], ['places', 'Orte'], ['absences', 'Urlaub']];
/** Geöffnetes Sheet: Verwalten (mit Reiter) oder Einstellungen */
type Open = { kind: 'manage'; tab: Tab; editEvent?: string } | { kind: 'settings' } | { kind: 'projects' } | { kind: 'focus' } | null;

const notifySupport = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

export default function App() {
  const [data, setData] = useState<Data>(loadData);
  const [now, setNow] = useState(nowInfo);
  const [ws, setWs] = useState(() => weekStartOf(nowInfo().date));
  const [sheet, setSheet] = useState<Open>(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  // Zuletzt genutzter Reiter; bei Hinweisen öffnet das Symbol den Assistenten
  const lastTab = useRef<Tab>('assistant');
  const openManage = (tab: Tab, editEvent?: string) => { lastTab.current = tab; setSheet({ kind: 'manage', tab, editEvent }); };
  const [sel, setSel] = useState<Selection | null>(null);
  // Rechteck des angetippten Eintrags (Popup daneben auf breiten Bildschirmen)
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const select = useCallback((s: Selection, a?: DOMRect) => { setSel(s); setAnchor(a ?? null); }, []);
  const [toast, setToast] = useState<string | null>(null);
  // Menü „Neu planen…“ (Wochenansicht) bzw. „Pause aufheben“ vom Tageskopf; anchor = Knopf/„Pause“
  const [replanMenu, setReplanMenu] = useState<{ anchor: DOMRect | null; initial?: ReplanAction } | null>(null);
  const onPause = useCallback((p: Pause, a: DOMRect) => setReplanMenu({ anchor: a, initial: { type: 'release', id: p.id } }), []);
  const [notify, setNotify] = useState<string>(notifySupport);
  // Kalender-Bedienung: Ansicht, angezeigter Tag (Tagesansicht), Anlegen-Dialog
  const [view, setView] = useState<CalView>(defaultView);
  const [day, setDay] = useState(() => nowInfo().date);
  const [create, setCreate] = useState<CreateAt | null>(null);
  // Scroll-Anforderung an das Zeitraster („Heute“: aktuelle volle Stunde oben); normale Navigation löscht sie
  const [scrollReq, setScrollReq] = useState<GridScroll | null>(null);
  const scrollSeq = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => saveData(data), [data]);

  // Erscheinungsbild und Farbprofil sofort anwenden (vor dem Zeichnen; auch beim Wechsel des System-Modus)
  const systemDark = useMedia(SYSTEM_DARK);
  const st = data.settings;
  useLayoutEffect(() => applyTheme(st, systemDark), [st, systemDark]);

  const plan = useCallback((d: Data) => { const n = nowInfo(); return replan(archiveOld(d, n.date), planWeeks(n, ws), n); }, [ws]);
  // Nutzeränderungen laufen über `update` und landen im Rückgängig-Verlauf (der Timer unten nicht)
  // Projekte sind Teil desselben Verlaufs (Rückgängig = inverse Änderungen an den Server, siehe ProjectStore.undo)
  const projectsRef = useRef<ProjectStore | null>(null);
  const { update, undo, recordProjects, canUndo } = useUndo(dataRef, setData, plan, projectsRef);
  // Server-Sync: Serverstände werden ohne Rückgängig-Eintrag übernommen; ein Rückgängig ist eine normale Änderung
  const sync = usePlannerSync(data, dataRef, setData, plan);
  // Projekte (eigener Delta-Abgleich, Offline-Kopie in IndexedDB) und ihr Spiegel im Planer (data.projectTasks):
  // einplanbare Projektaufgaben werden wie Aufgaben eingeplant (siehe projects/adapter.ts). Erst wenn der
  // Projektstand vollständig ist (ready), sonst gingen Blöcke noch unbekannter Aufgaben verloren.
  const { store: projects, snap: psnap } = useProjects(sync);
  projectsRef.current = projects;
  useEffect(() => {
    projects.onUndoable = recordProjects;
    return () => { projects.onUndoable = null; };
  }, [projects, recordProjects]);
  useEffect(() => {
    if (!psnap.ready) return;
    setData(d => {
      const m = syncMirror(d, psnap.projects, psnap.items);
      return m === d ? d : plan(m);
    });
  }, [psnap, data.blocks, data.goals, plan]);
  // Fokuszeit: Punkt erledigt – eine Projektaufgabe kommt im Projektmanager in die Spalte „Erledigt“ (den Planer
  // aktualisiert stopSession/finishRef selbst, siehe focus.ts)
  const focusDone = useCallback((r: FocusRef) => {
    if (r.type !== 'project') return;
    const it = psnap.items.find(x => x.id === r.id);
    const col = doneColumn(psnap.projects.find(p => p.id === it?.projectId)?.columns ?? []);
    if (it && col && it.status !== col) projects.updateItem(r.id, { status: col });
  }, [psnap, projects]);
  const [pTarget, setPTarget] = useState<ProjectsTarget | null>(null);
  const pSeq = useRef(0);
  const openProjects = useCallback((t: { projectId?: string; itemId?: string } = {}) => {
    setPTarget({ ...t, seq: ++pSeq.current });
    setSheet({ kind: 'projects' });
  }, []);
  // Handy quer: Wochenansicht statt Tagesansicht (zurück im Hochformat wieder derselbe Tag)
  const landscape = useMedia(PHONE_LANDSCAPE);
  const shown: CalView = landscape && view === 'day' ? 'week' : view;
  const goDay = useCallback((d: string) => { setDay(d); setWs(weekStartOf(d)); setScrollReq(null); }, []);
  const openDay = useCallback((d: string) => { goDay(d); setView('day'); }, [goDay]);
  const changeView = useCallback((v: CalView) => { setScrollReq(null); setView(v); }, []);
  // „Heute“: breit (Mac) Woche, Handy hochkant Tag, Handy quer Woche; aktuelle volle Stunde oben – auch erneut in derselben Ansicht
  const wide = useMedia(WIDE);
  const calRef = useRef<HTMLDivElement>(null);
  // Sichtbarer Zustand inkl. Scrollposition des Zeitrasters (nur Tag/Woche haben eins)
  const calState = (n = now) => {
    const box = calRef.current;
    const grid = shown === 'day' || shown === 'week';
    return { t: todayTarget(n, landscape, wide), cur: { shown, day, ws, scrollTop: grid && box ? box.scrollTop : null } };
  };
  const goToday = () => {
    const n = nowInfo();
    const { t, cur } = calState(n);
    // Schon im „Heute“-Zustand: nichts Sichtbares tun (kein Scrollen, kein Hereinschieben, kein Neuzeichnen).
    // Unsichtbares (gespeicherte Ansicht/Tag hinter der Woche im Querformat) still angleichen.
    if (isAtToday(t, cur, H)) {
      if (view !== t.view) setView(t.view);
      if (day !== t.day) setDay(t.day);
      return;
    }
    setNow(n);
    setDay(t.day); setWs(t.ws); setView(t.view);
    setScrollReq({ min: t.scrollMin, key: ++scrollSeq.current });
  };
  // „Heute“-Knopf zurückhaltend darstellen, solange „Heute“ nichts ändern würde (folgt dem Scrollen)
  const [atToday, setAtToday] = useState(false);
  const checkToday = useRef(() => {});
  checkToday.current = () => { const { t, cur } = calState(); setAtToday(isAtToday(t, cur, H)); };
  useLayoutEffect(() => checkToday.current());
  useEffect(() => {
    const box = calRef.current;
    if (!box) return;
    let raf = 0;
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; checkToday.current(); }); };
    box.addEventListener('scroll', onScroll, { passive: true });
    return () => { box.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, []);
  const openMonth = useCallback((d: string) => { goDay(d); setView('month'); }, [goDay]);
  // Wischen (Finger): Tag, Monat, Jahr – und die Woche, wenn sie ganz auf den Bildschirm passt (Handy quer).
  // Trackpad (waagerecht mit zwei Fingern): in allen Ansichten, sofern nichts darunter selbst waagerecht scrollt.
  // Karussell: die Nachbarseiten liegen schon gerendert links/rechts daneben und gleiten mit (swipe.ts).
  const swipeOn = shown !== 'week' || landscape;
  const navKey = shown === 'day' ? day : shown === 'week' ? ws : shown === 'month' ? day.slice(0, 7) : day.slice(0, 4);
  const keyOf = (d: string) => (shown === 'day' ? d : shown === 'week' ? weekStartOf(d) : shown === 'month' ? d.slice(0, 7) : d.slice(0, 4));
  const prevDay = shown === 'week' ? addDays(ws, -7) : stepDay(shown, day, -1);
  const nextDay = shown === 'week' ? addDays(ws, 7) : stepDay(shown, day, 1);
  const swipe = useCarousel({
    root: calRef, onStep: dir => goDay(stepDay(shown, day, dir)), touch: swipeOn, wheel: true,
    navKey, prevKey: keyOf(prevDay), nextKey: keyOf(nextDay), group: shown,
  });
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
  // Kanal der Erinnerungen: mit aktivem Apple-Abgleich über Apple, sonst Push (siehe reminderChannel)
  const appleActive = useAppleActive(sync);
  const appleActiveRef = useRef(appleActive);
  appleActiveRef.current = appleActive;
  useEffect(() => {
    const tick = () => {
      const n = nowInfo();
      setNow(n);
      // Fokus-Einheit mit abgelaufener Dauer beenden (kurzer Hinweis)
      const before = runningSession(dataRef.current);
      setData(d => plan(autoEnd(d, n)));
      if (before && autoEnd(dataRef.current, n) !== dataRef.current) setToast(`Fokus-Einheit „${before.title}“ ist um`);
      const d = dataRef.current;
      // Erinnerungen: alarms von Block/Quelle/Termin, sonst die Standard-Erinnerung (settings.defaultAlarms)
      for (const it of dueReminders(d, n, notified.current)) {
        const msg = `${it.title} ${it.date === n.date ? '' : 'morgen '}um ${minToHm(it.start)}`;
        setToast(msg);
        // Kommt die Erinnerung schon per Push auf dieses Gerät, keine zweite Systemmitteilung
        const viaPush = !!readLocalPush() && reminderChannel(!!appleActiveRef.current) === 'push';
        if (notifySupport() === 'granted' && !viaPush) new Notification('AllPlan', { body: msg });
      }
    };
    tick();
    const h = setInterval(tick, 30_000);
    return () => clearInterval(h);
  }, [plan]);

  // Antippen einer Push-Mitteilung: Tag öffnen und Block/Termin auswählen (?day=…&block=…, oder Nachricht des
  // Service Workers, wenn die App schon offen ist)
  const openLink = useCallback((l: DeepLink | null) => {
    if (!l) return;
    setSheet(null);
    openDay(l.date);
    const d = dataRef.current;
    if (l.block && d.blocks.some(b => b.id === l.block)) select({ kind: 'block', id: l.block });
    else if (l.event && d.events.some(e => e.id === l.event)) select({ kind: 'event', id: l.event, date: l.date });
  }, [openDay, select]);
  useEffect(() => {
    const l = parseDeepLink(new URLSearchParams(window.location.search));
    if (l) { openLink(l); history.replaceState(history.state, '', stripDeepLink(window.location.href)); }
    if (!('serviceWorker' in navigator)) return;
    const onMsg = (e: MessageEvent) => { if (e.data?.type === 'allplan-open') openLink(parseDeepLink(e.data)); };
    navigator.serviceWorker.addEventListener('message', onMsg);
    return () => navigator.serviceWorker.removeEventListener('message', onMsg);
  }, [openLink]);
  // Erneuertes Push-Abonnement (neuer endpoint) beim Server nachtragen
  useEffect(() => { if (loggedIn) void refreshSubscription(sync).catch(() => undefined); }, [loggedIn, sync]);

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 6000); return () => clearTimeout(t); }, [toast]);

  // Blöcke, die wegen eines darüber gezogenen Blocks, eines (Apple-)Termins oder Urlaubs ausweichen mussten:
  // kurzer Hinweis im Assistenten (MOVE_HINT_MS lang, neueste zuerst)
  const [moves, setMoves] = useState<{ at: number; issue: Issue }[]>([]);
  const prevData = useRef(data);
  useEffect(() => {
    const prev = prevData.current;
    prevData.current = data;
    if (prev.blocks === data.blocks) return;
    const found = relocations(prev, data, nowInfo());
    if (found.length) setMoves(m => [...found.map(issue => ({ at: Date.now(), issue })), ...m.filter(x => !found.some(f => f.text === x.issue.text))].slice(0, 6));
  }, [data]);
  const issues = useMemo(() => [
    ...moves.filter(m => Date.now() - m.at < MOVE_HINT_MS).map(m => m.issue),
    ...analyze(data, ws, now),
    ...focusIssues(data, ws, now),
  ], [data, ws, now, moves]);
  const warn = issues.some(i => i.level === 'error' || i.level === 'warn');
  const block = sel?.kind === 'block' ? data.blocks.find(b => b.id === sel.id) : undefined;
  const ev = sel?.kind === 'event' ? data.events.find(e => e.id === sel.id) : undefined;
  const ext = sel?.kind === 'external' ? data.external?.find(e => e.id === sel.id) : undefined;

  return (
    <div className="app">
      <header className="top" ref={topRef}>
        <div className="brand">
          <h1>AllPlan</h1>
          <button className="icon-btn undo" onClick={undo} disabled={!canUndo} title="Rückgängig (Strg+Z)" aria-label="Rückgängig"><UndoIcon /></button>
          <SyncBadge client={sync} onOpen={() => setSheet({ kind: 'settings' })} />
        </div>
        <CalendarNav view={shown} setView={changeView} day={day} setDay={d => { setDay(d); setScrollReq(null); }} ws={ws}
          setWs={w => { setWs(w); setScrollReq(null); }} today={now.date} onToday={goToday} atToday={atToday} noDay={landscape}
          extra={shown === 'week' ? (
            <button className="step replan-btn" aria-label="Neu planen…" title="Neu planen…: Woche oder ein Ziel neu verteilen, Tag/Woche leeren"
              aria-haspopup="dialog" onClick={e => setReplanMenu({ anchor: e.currentTarget.getBoundingClientRect() })}><ReplanIcon /></button>
          ) : undefined} />
        <div className="actions">
          <button className="icon-btn" aria-label="Neuer Eintrag" title="Neuer Eintrag"
            onClick={() => { const start = nextFullHour(nowInfo().min); setCreate({ date: day, start, end: start + 60 }); }}><PlusIcon /></button>
          <button className={'icon-btn' + (runningSession(data) ? ' has-dot' : '')} aria-label="Fokus" title="Fokuszeit: Fokus-Liste, laufende Einheit, Einstellungen"
            onClick={() => setSheet({ kind: 'focus' })}><FocusIcon />{runningSession(data) && <span className="dot live" aria-hidden />}</button>
          <button className="icon-btn" aria-label="Projekte" title="Projekte (Board, Liste, Galerie)" onClick={() => openProjects()}><ProjectsIcon /></button>
          <button className={'icon-btn' + (warn ? ' has-dot' : '')} aria-label={warn ? 'Verwalten (Hinweise vorhanden)' : 'Verwalten'}
            title="Ziele, Aufgaben, Termine, Orte, Urlaub, Hinweise" onClick={() => openManage(warn ? 'assistant' : lastTab.current)}>
            <ManageIcon />{warn && <span className="dot" aria-hidden />}
          </button>
          <button className="icon-btn" aria-label="Einstellungen" title="Einstellungen" onClick={() => setSheet({ kind: 'settings' })}><GearIcon /></button>
        </div>
      </header>

      <main className="layout">
        <section className={`cal v-${shown}`}>
          {shown === 'day' && (
            <WeekStrip day={day} today={now.date} summarize={summarize} onPick={goDay} onWeek={dir => goDay(addDays(day, 7 * dir))} />
          )}
          <div ref={calRef} className={'cal-scroll' + (swipeOn ? ' swipeable' : '')} {...swipe}>
            {shown === 'week' && <WeekView data={data} ws={ws} focusDay={day} now={now} onSelect={select} update={update} onCreate={setCreate} scrollTo={scrollReq} onPause={onPause} />}
            {shown === 'day' && <DayView data={data} ws={ws} day={day} now={now} onSelect={select} update={update} onCreate={setCreate} scrollTo={scrollReq} onPause={onPause} />}
            {shown === 'month' && (
              <CarouselPages fill cur={monthStartOf(day)} prev={monthStartOf(addMonths(day, -1))} next={monthStartOf(addMonths(day, 1))}
                render={m => <MonthView month={m} today={now.date} summarize={summarize} onPickDay={openDay} />} />
            )}
            {shown === 'year' && (
              <CarouselPages cur={day.slice(0, 4)} prev={String(Number(day.slice(0, 4)) - 1)} next={String(Number(day.slice(0, 4)) + 1)}
                render={y => <YearView year={Number(y)} today={now.date} summarize={summarize} onPickMonth={openMonth} onPickDay={openDay} />} />
            )}
          </div>
        </section>
      </main>

      {sheet?.kind === 'manage' && (
        <Sheet title="Verwalten" onClose={closeSheet} head={
          <nav className="tabs" aria-label="Bereich">
            {TABS.map(([k, l]) => (
              <button key={k} className={sheet.tab === k ? 'on' : ''} aria-pressed={sheet.tab === k} onClick={() => openManage(k)}>
                {l}{k === 'assistant' && issues.some(i => i.level === 'error') ? ' •' : ''}
              </button>
            ))}
          </nav>
        }>
          {sheet.tab === 'assistant' && (
            <Assistant data={data} ws={ws} now={now} issues={issues} update={update} notify={notify}
              onNotify={() => Notification.requestPermission().then(setNotify)}
              extra={<ProjectSuggestions store={projects} snap={psnap} data={data} onOpen={openProjects} />} />
          )}
          {sheet.tab === 'goals' && <GoalsPanel data={data} update={update} appleCals={appleCals} />}
          {sheet.tab === 'tasks' && <TasksPanel data={data} update={update} appleCals={appleCals} />}
          {sheet.tab === 'events' && <EventsPanel key={sheet.editEvent ?? ''} data={data} update={update} today={now.date} appleCals={appleCals} editId={sheet.editEvent} />}
          {sheet.tab === 'places' && <PlacesPanel data={data} update={update} />}
          {sheet.tab === 'absences' && <AbsencesPanel data={data} update={update} today={now.date} />}
        </Sheet>
      )}
      {sheet?.kind === 'settings' && (
        <Sheet title="Einstellungen" onClose={closeSheet}>
          <AccountPanel client={sync} data={data} update={update} />
          <TokensPanel client={sync} />
          <NotificationsPanel data={data} update={update} client={sync} />
          <SettingsPanel data={data} update={update} projects={projects} />
        </Sheet>
      )}
      {sheet?.kind === 'focus' && (
        <Sheet title="Fokuszeit" onClose={closeSheet}>
          <FocusSheet data={data} update={update} onDone={focusDone} projects={psnap.projects} />
        </Sheet>
      )}
      {sheet?.kind === 'projects' && (
        <ProjectsSheet store={projects} snap={psnap} data={data} today={now.date} loggedIn={loggedIn} target={pTarget} onClose={closeSheet} />
      )}

      {(block || ev || ext) && (
        <Popup onClose={() => setSel(null)} anchor={anchor} label={block ? 'Block' : ext ? 'Apple-Termin' : 'Termin'}>
            {block && <BlockDialog key={block.id} data={data} block={block} update={update} onClose={() => setSel(null)}
              onMessage={setToast} onFocusDone={focusDone}
              onOpenItem={(projectId, itemId) => openProjects({ projectId, itemId })} />}
            {ext && <ExternalDialog ev={ext} data={data} onClose={() => setSel(null)} />}
            {ev && sel?.kind === 'event' && (
              <EventDialog key={`${ev.id}|${sel.date}`} data={data} ev={ev} date={sel.date} update={update}
                onFocusDone={focusDone} onClose={() => setSel(null)} onEdit={() => { openManage('events', ev.id); setSel(null); }} />
            )}
        </Popup>
      )}

      {replanMenu && (
        <ReplanMenu data={data} ws={ws} now={now} update={update} plan={plan} anchor={replanMenu.anchor} initial={replanMenu.initial}
          onMessage={setToast} onClose={() => setReplanMenu(null)} />
      )}

      {create && <CreateDialog at={create} data={data} update={update} appleCals={appleCals} onClose={() => setCreate(null)} />}

      {toast && <div className="toast" onClick={() => setToast(null)}>🔔 {toast}</div>}
    </div>
  );
}
