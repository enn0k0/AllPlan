import { Absence, Block, Data, ExternalEvent, FixedEvent, Goal, ID, PlacePrefs, ProjectTask, Task, WINDOWS } from './types';
import { isWindow, placeById, prefsOf } from './places';
import { addDays, fmtDay, fmtDuration, minToHm, Now, uid, weekdayOf, weekStartOf } from './time';
import { segmentOn } from './multiday';
import { occurrenceKey } from './spans';

type Iv = [number, number];

export const ceil15 = (m: number) => Math.ceil(m / 15) * 15;
/** Stunden-Ziele: bevorzugte Mindestlänge eines Blocks (weich; maxBlock hat Vorrang). */
export const PREFERRED_MIN = 60;
export const weekDays = (ws: string) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));
const minutes = (b: Block) => b.end - b.start;
/**
 * Minuten, die für das Wochenziel zählen: ohne `extra` (Verlängerung per „+30“ usw. bei Zielen mit Aufgaben, siehe
 * extend.ts) – die kommt zum Wochenziel hinzu, statt andere Blöcke des Ziels zu kürzen.
 */
const goalMinutes = (b: Block) => minutes(b) - Math.min(Math.max(0, b.extra ?? 0), minutes(b));
const counts = (b: Block) => b.status === 'done' || b.status === 'planned';
type SrcType = Block['source']['type'];
const isOf = (b: Block, type: SrcType, id: string) => b.source.type === type && b.source.id === id;

/**
 * Alles, was wie eine Aufgabe eingeplant wird: eigene Aufgaben (`data.tasks`) und der Spiegel einplanbarer
 * Projektaufgaben (`data.projectTasks`, siehe src/projects/adapter.ts). Blöcke verweisen mit `source.type`
 * 'task' bzw. 'project' darauf; die Regeln sind dieselben.
 */
export function plannable(d: Pick<Data, 'tasks' | 'projectTasks'>): { t: Task; type: 'task' | 'project' }[] {
  return [
    ...d.tasks.map(t => ({ t, type: 'task' as const })),
    ...(Array.isArray(d.projectTasks) ? d.projectTasks : []).map(t => ({ t: t as Task, type: 'project' as const })),
  ];
}

/**
 * Ziel, dessen Zeit eine Projektaufgabe verbraucht (nur wenn es das Ziel gibt; unbekannte IDs werden ignoriert).
 * Eigene Aufgaben (`data.tasks`) haben kein Ziel.
 */
export function linkedGoal(d: Pick<Data, 'goals'>, t: Task): Goal | undefined {
  const id = (t as ProjectTask).goalId;
  return id ? d.goals.find(g => g.id === id) : undefined;
}

/**
 * Offene Projektaufgaben eines Ziels in der Reihenfolge, in der sie seine Zeit bekommen: mit Schätzung und
 * Fälligkeit (früheste zuerst, dann Priorität, dann Reihenfolge im Projekt), mit Schätzung ohne Fälligkeit, zuletzt
 * Aufgaben ohne Schätzung (sie nehmen die übrige Zielzeit, bis sie erledigt sind).
 */
export function goalTasks(d: Pick<Data, 'goals' | 'projectTasks'>, goalId: ID): ProjectTask[] {
  if (!d.goals.some(g => g.id === goalId)) return [];
  const grp = (t: ProjectTask) => (t.minutes > 0 ? (t.deadline ? 0 : 1) : 2);
  return (Array.isArray(d.projectTasks) ? d.projectTasks : [])
    .filter(t => !t.done && t.goalId === goalId)
    .sort((a, b) => grp(a) - grp(b) || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') || a.priority - b.priority
      || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

/** Zählt Block b für die Aufgabe (type, id)? Projektaufgaben auch über Zielblöcke, die an ihr arbeiten. */
export const countsFor = (b: Block, type: SrcType, id: ID) =>
  isOf(b, type, id) || (type === 'project' && b.source.type === 'goal' && b.projectTask === id);

/** Projektaufgabe, an der in einem Zielblock gearbeitet wird (undefined: kein Zielblock bzw. ohne Aufgabe). */
export function blockTask(d: Pick<Data, 'projectTasks'>, b: Block): ProjectTask | undefined {
  return b.source.type === 'goal' && b.projectTask ? d.projectTasks?.find(t => t.id === b.projectTask) : undefined;
}

/** Quelle eines Blocks (Ziel, Aufgabe oder Projektaufgabe). */
export function blockSource(d: Data, b: Block): Goal | Task | ProjectTask | undefined {
  if (b.source.type === 'goal') return d.goals.find(g => g.id === b.source.id);
  if (b.source.type === 'project') return d.projectTasks?.find(t => t.id === b.source.id);
  return d.tasks.find(t => t.id === b.source.id);
}

/** Wöchentlicher Termin mit Ausnahmen: abgesagte Vorkommen fallen weg, Overrides ändern die Uhrzeit (Kopie, gleiche id). */
function occurrence(e: FixedEvent, date: string): FixedEvent {
  const o = e.date ? undefined : e.overrides?.[date];
  return o ? { ...e, start: o.start, end: o.end } : e;
}

/**
 * Termine an diesem Tag (nach Beginn sortiert). Mehrtägige einmalige Termine liefern ihren Tagesabschnitt
 * (Kopie mit gleicher id und Original-date/endDate, start/end des Tages, siehe segmentOn in multiday.ts) – so
 * belegen sie in Planung und Überschneidungsprüfung jeden ihrer Tage.
 */
export function eventsOn(date: string, events: FixedEvent[]) {
  const wd = weekdayOf(date);
  const out: FixedEvent[] = [];
  for (const e of events) {
    if (e.date) { const seg = segmentOn(e, date); if (seg) out.push(seg); }
    else if (e.weekdays?.includes(wd) && !e.skipDates?.includes(date)) out.push(occurrence(e, date));
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Die (zuerst eingetragene) Abwesenheit, in die der Tag fällt. */
export function absenceOn(data: Pick<Data, 'absences'>, date: string): Absence | undefined {
  return (data.absences ?? []).find(a => a.from <= date && date <= a.to);
}

/** Bezeichnung in der Oberfläche: immer „Urlaub“, mit eigenem Titel dahinter (z. B. „Urlaub: Krank“). */
export const urlaubLabel = (a: Pick<Absence, 'title'>) => (/^\s*urlaub\s*$/i.test(a.title) || !a.title.trim() ? 'Urlaub' : `Urlaub: ${a.title.trim()}`);

/** Termin für Planung und Anzeige: ein fester Termin oder ein zeitgebundener Apple-Termin (dann mit `ext`). */
export type CalEvent = FixedEvent & { ext?: ExternalEvent };

/** Präfix der ids von Apple-Terminen in activeEvents(). */
export const EXT_PREFIX = 'ext:';

/**
 * Apple-Termine an diesem Tag (nach Beginn sortiert). allDay: true = nur ganztägige, false = nur zeitgebundene,
 * undefined = alle. Unabhängig von Abwesenheiten (sie bleiben immer sichtbar).
 */
export function externalOn(data: Pick<Data, 'external'>, date: string, allDay?: boolean): ExternalEvent[] {
  return (data.external ?? [])
    .filter(x => x.date === date && (allDay === undefined || !!x.allDay === allDay))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Ein zeitgebundener Apple-Termin als (nur lesbarer) CalEvent. */
export const externalAsEvent = (x: ExternalEvent): CalEvent => ({
  id: EXT_PREFIX + x.id, title: x.title, date: x.date, start: x.start, end: Math.max(x.start, x.end),
  location: x.location, notes: x.notes, url: x.url, alarms: x.alarms, ext: x,
});

/**
 * Termine, die an diesem Tag tatsächlich stattfinden und die Zeit belegen: wie eventsOn, aber an
 * Abwesenheitstagen ohne wöchentliche Termine (außer die Abwesenheit hat skipRecurring: false). Einmalige Termine bleiben.
 * Dazu kommen zeitgebundene Apple-Termine (data.external, nicht ganztägig) – außer an Abwesenheitstagen
 * (dort blockieren sie nicht zusätzlich; angezeigt werden sie trotzdem, siehe externalOn).
 * Mit `{ external: false }` nur die eigenen festen Termine.
 */
export function activeEvents(data: Pick<Data, 'events' | 'absences' | 'external'>, date: string, opts: { external?: boolean } = {}): CalEvent[] {
  // Zeitfenster an Orten belegen keine Zeit (siehe windowsOn); ganztägige eigene Termine wie ganztägige Apple-Termine
  // auch nicht (Ganztagszeile, siehe allday.ts)
  const evs: CalEvent[] = eventsOn(date, data.events).filter(e => !isWindow(e) && !e.allDay);
  const away = (data.absences ?? []).filter(a => a.from <= date && date <= a.to);
  const own = away.some(a => a.skipRecurring !== false) ? evs.filter(e => !!e.date) : evs;
  if (opts.external === false || away.length || !data.external?.length) return own;
  return [...own, ...externalOn(data, date, false).map(externalAsEvent)].sort((a, b) => a.start - b.start);
}

/**
 * Zeitfenster an Orten an diesem Tag (FixedEvents mit kind 'window', nach Beginn sortiert): wie eventsOn, wöchentliche
 * entfallen an Abwesenheitstagen wie wöchentliche Termine. Nur Fenster, deren Ort (noch) existiert.
 */
export function windowsOn(data: Pick<Data, 'events' | 'absences' | 'places'>, date: string): FixedEvent[] {
  const ws = eventsOn(date, data.events).filter(e => isWindow(e) && !!placeById(data, e.placeId));
  const away = (data.absences ?? []).filter(a => a.from <= date && date <= a.to);
  return away.some(a => a.skipRecurring !== false) ? ws.filter(e => !!e.date) : ws;
}

/** Zeitspanne eines Termins inklusive Anfahrt und Rückweg (ohne Puffer). */
export function eventSpan(e: FixedEvent): { start: number; end: number } {
  return { start: e.start - Math.max(0, e.travelBefore ?? 0), end: e.end + Math.max(0, e.travelAfter ?? 0) };
}

/** Wochentage (0 = Mo), an denen ein Ziel geplant werden darf: erlaubte Tage ohne freie Tage. */
export const goalDays = (g: Goal, freeDays: number[] = []) => g.days.filter(w => !freeDays.includes(w));

/** Grundziel einer Woche ohne Übertrag: bei 'daily' die Zahl der erlaubten (nicht freien) Tage. */
function baseTarget(g: Goal, freeDays: number[] = []) {
  return g.kind === 'daily' ? new Set(goalDays(g, freeDays)).size : g.target;
}

/**
 * Grundziel der Woche ws unter Berücksichtigung von Abwesenheiten: anteilig gekürzt um
 * erlaubte Tage ohne Abwesenheit / erlaubte Tage ('sessions' gerundet, 'hours' auf 0,5 h gerundet);
 * bei 'daily' zählen Abwesenheitstage einfach nicht mit.
 */
function weekBase(data: Data, g: Goal, ws: string) {
  const free = data.settings.freeDays ?? [];
  const allowed = weekDays(ws).filter(d => goalDays(g, free).includes(weekdayOf(d)));
  const avail = allowed.filter(d => !absenceOn(data, d)).length;
  if (g.kind === 'daily') return avail;
  if (avail === allowed.length) return baseTarget(g, free);
  const raw = (g.target * avail) / allowed.length;
  return g.kind === 'sessions' ? Math.max(0, Math.round(raw)) : Math.max(0, Math.round(raw * 2) / 2);
}

/**
 * Ziel dieser Woche inklusive Übertrag: Bei carryOver wird der Fehlbetrag der direkten Vorwoche
 * (deren Grundziel − erledigt) addiert, aber nur, wenn es dort Blöcke dieses Ziels gab, und höchstens 1× das Ziel.
 * Für 'daily' gibt es keinen Übertrag (mehr als eine Einheit pro Tag ist nicht vorgesehen).
 * Abwesenheiten kürzen das Grundziel anteilig (siehe weekBase); ist die ganze Woche abwesend, ist das Ziel 0.
 * Eine Abwesenheitswoche ohne Blöcke erzeugt keinen Übertrag für die Woche danach.
 */
export function effectiveTarget(data: Data, g: Goal, ws: string): number {
  const base = weekBase(data, g, ws);
  if (!g.carryOver || g.kind === 'daily') return base;
  const free = data.settings.freeDays ?? [];
  const allowed = weekDays(ws).filter(d => goalDays(g, free).includes(weekdayOf(d)));
  if (allowed.length && allowed.every(d => absenceOn(data, d))) return 0;
  const prevWs = addDays(ws, -7);
  const prev = data.blocks.filter(b => b.weekStart === prevWs && isOf(b, 'goal', g.id));
  // Bereits archivierte Vorwoche: Ergebnis aus data.history
  const arch = prev.length ? undefined : (data.history ?? []).find(w => w.weekStart === prevWs)?.goals[g.id];
  if (!prev.length && !arch) return base;
  const prevBase = weekBase(data, g, prevWs);
  const short = Math.max(0, prevBase - (arch ? arch.done : goalProgress(g, prev, prevBase).done));
  return base + Math.min(short, baseTarget(g, free));
}

/** Entfernt [s, e) aus einer Liste freier Intervalle. */
export function subtract(ivs: Iv[], s: number, e: number): Iv[] {
  const out: Iv[] = [];
  for (const [a, b] of ivs) {
    if (e <= a || s >= b) { out.push([a, b]); continue; }
    if (s > a) out.push([a, s]);
    if (e < b) out.push([e, b]);
  }
  return out;
}

const sourceExists = (d: Data, b: Block) => !!blockSource(d, b);

/**
 * Fingerabdruck der Einstellungen eines Ziels, die die Verteilung bestimmen (Art, Umfang, Tage, bevorzugte Tage,
 * Tageszeit, früheste/späteste Uhrzeit, Blocklängen, Blöcke pro Tag, Abstand, Orte, Übertrag). Der Planer stempelt
 * ihn an die geplanten Blöcke des Ziels (`Block.sig`); weicht er beim nächsten Planen ab, wird das Ziel sofort neu
 * verteilt (auch wenn seine Blöcke noch alle Regeln erfüllen, z. B. bei geänderten bevorzugten Tagen). Titel, Farbe,
 * Notizen usw. zählen nicht. Auf allen Geräten gleich (sortierte Listen, feste Feldreihenfolge).
 */
export function goalSig(g: Goal): string {
  const sorted = (xs?: (number | string)[]) => (xs?.length ? [...xs].sort() : null);
  const v = [g.kind, g.target, g.sessionMinutes, g.window, sorted(g.days), sorted(g.preferredDays), g.earliest ?? null,
    g.latest ?? null, g.maxBlock ?? null, g.maxPerDay ?? null, !!g.noConsecutive, sorted(g.preferredPlaces),
    sorted(g.excludedPlaces), !!g.carryOver];
  const str = JSON.stringify(v);
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Titel eines Blocks; Projektaufgaben als „Projekt: Aufgabe“ (wie in Apple Kalender, siehe server/src/ics/generate.ts). */
export function titleOf(d: Data, b: Block) {
  const src = blockSource(d, b);
  if (!src) return '(gelöscht)';
  // Zielblock, der an einer Projektaufgabe arbeitet: Titel der Aufgabe (Ziel als kleines Label, siehe DayColumn)
  const pt = blockTask(d, b);
  if (pt) return pt.title;
  return b.source.type === 'project' && (src as ProjectTask).project ? `${(src as ProjectTask).project}: ${src.title}` : src.title;
}

/**
 * Längster Block (min), bis zu dem ein Ziel mit bevorzugtem Ort den Anteil eines ausgefallenen Zeitfensters in den
 * übrigen Fenstern dieses Orts auffängt (siehe placeGoal, 1. Durchgang). Was darüber hinausgeht, kommt auf andere Tage.
 */
export const WINDOW_SPREAD_MAX = 120;

/**
 * Wie viel vom bisherigen Plan beim Neuplanen liegen bleibt (siehe planWeek):
 *  - 'all': alle noch gültigen Blöcke unveränderter Ziele/Aufgaben; nur betroffene werden neu verteilt,
 *  - 'today': nur die heutigen Blöcke (alles andere neu),
 *  - 'none': nichts (alles neu wie früher).
 */
type Carry = 'all' | 'today' | 'none';

/**
 * Plant eine Woche neu. Erledigte, verschobene, fixierte und bereits begonnene Blöcke bleiben erhalten,
 * vergangene geplante Blöcke werden als „verpasst“ markiert, alles andere wird in freie Zeit gelegt.
 *
 * Stabilität: Der bisherige Plan bleibt so weit wie möglich liegen (kein Umräumen ohne Grund):
 *  - Ziele/Aufgaben, deren Blöcke noch gültig sind und genau den Bedarf decken, bleiben unverändert.
 *  - Kollidiert ein Block (neuer/verschobener Termin, Apple-Termin, darüber gezogener Block, Urlaub …), wird nur er
 *    neu eingeplant; die übrigen Blöcke dieses Eintrags bleiben.
 *  - Ändert sich der Bedarf (Block gekürzt/verlängert/hinzugefügt/entfernt/verpasst, Ziel geändert) oder passt die
 *    Verteilung nicht mehr (Regeln, Tageszeit, Ort), wird dieser Eintrag neu verteilt – außer heute: Liegt heute
 *    schon ein Block des Ziels (geplant, fixiert oder erledigt), bleibt der heutige Tag, wie er ist, und neu verteilt
 *    wird auf die folgenden Tage.
 * Bleibt so etwas ungeplant, was ein Neuplanen von Grund auf unterbrächte (z. B. eine dringende Aufgabe), wird das
 * genommen ('today', dann 'none'); bei Gleichstand gewinnt der stabilere Plan.
 */
export function planWeek(data: Data, ws: string, now: Now): Block[] {
  let best: { blocks: Block[]; short: number } | null = null;
  for (const mode of ['all', 'today', 'none'] as const) {
    const r = planCore(data, ws, now, mode);
    if (!best || r.short < best.short) best = r;
    if (best.short === 0) break;
  }
  return best!.blocks;
}

function planCore(data: Data, ws: string, now: Now, mode: Carry): { blocks: Block[]; short: number } {
  const { goals, settings: st } = data;
  const freeDays = st.freeDays ?? [];
  const days = weekDays(ws);
  const buf = st.buffer;
  const past = (date: string, m: number) => date < now.date || (date === now.date && m <= now.min);

  const kept: Block[] = [];
  // Verworfene geplante Blöcke: ihre ids werden für neue Blöcke derselben Quelle wiederverwendet (siehe assignIds).
  const discarded: Block[] = [];
  // Doppelte automatisch geplante Blöcke (gleiche Quelle, gleiche Zeit, nicht fixiert) – entstehen, wenn zwei Geräte
  // gleichzeitig neu planen und ihre Stände zusammengeführt werden: Ein Block, der „jetzt“ beginnt, gilt auf beiden
  // schon als begonnen und bliebe sonst doppelt stehen. Es bleibt der mit der kleinsten id (auf allen Geräten gleich).
  const twin = new Set<string>();
  const seenAt = new Map<string, string>();
  for (const b of [...data.blocks].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))) {
    if (b.weekStart !== ws || b.locked || (b.status !== 'planned' && b.status !== 'missed')) continue;
    const k = `${b.source.type}|${b.source.id}|${b.date}|${b.start}|${b.end}`;
    if (seenAt.has(k)) twin.add(b.id); else seenAt.set(k, b.id);
  }
  // Behaltene Zielblöcke, deren Zeit fillGoals (neu) an Aufgaben vergibt, obwohl sie laufen bzw. fixiert sind: Rest
  // eines laufenden Blocks, dessen Aufgabe gerade erledigt wurde, und fixierte Blöcke ohne (offene) Aufgabe.
  const freed = new Set<Block>();
  // In einen solchen Rest aufgenommene Folgeteile (ihre ids bleiben für neue Teile verfügbar, siehe assignIds).
  const absorbed: Block[] = [];
  const running: Block[] = [];
  for (const b of data.blocks) {
    if (b.weekStart !== ws || !sourceExists(data, b) || twin.has(b.id)) continue;
    if (b.status !== 'planned') kept.push(b);
    else if (past(b.date, b.end)) kept.push({ ...b, status: 'missed' });
    else if (b.source.type === 'goal' && !!b.projectTask && !!data.projectTasks?.find(t => t.id === b.projectTask)?.done
      && past(b.date, b.start)) {
      // Aufgabe früher erledigt, während ihr Block läuft: Die verstrichene Zeit zählt als erledigt für sie, der Rest
      // (ab jetzt) geht an die nächsten Aufgaben des Ziels – gleiche Zeit, neue Beschriftung (siehe fillGoals).
      const cut = now.min;
      const rest: Block = { ...b, id: cut > b.start ? `${b.id}-n` : b.id, start: cut };
      delete rest.projectTask;
      if (cut > b.start) delete rest.extra; // bleibt am erledigten Teil
      if (cut > b.start) kept.push({ ...b, end: cut, status: 'done' });
      kept.push(rest);
      freed.add(rest);
      running.push(rest);
    } else if (b.locked || past(b.date, b.start)) {
      // Fixierter künftiger Zielblock ohne offene Aufgabe: Zeit bleibt, Beschriftung vergibt fillGoals neu
      if (b.source.type === 'goal' && b.locked && !past(b.date, b.start) && (!b.projectTask || finishedLabel(data, b))) {
        const c = { ...b };
        delete c.projectTask;
        kept.push(c);
        freed.add(c);
      } else kept.push(b);
    } else discarded.push(b);
  }
  // Direkt folgende, noch nicht begonnene Teile desselben Zielblocks gehören zum freigewordenen Rest (ein Block,
  // den fillGoals neu aufteilt) – so rückt die nächste Aufgabe in denselben Block nach.
  for (const r of running) {
    for (;;) {
      const i = discarded.findIndex(c => isOf(c, 'goal', r.source.id) && c.date === r.date && c.start === r.end);
      if (i < 0) break;
      r.end = discarded[i].end;
      absorbed.push(...discarded.splice(i, 1));
    }
  }
  const out = [...kept];

  const free: Record<string, Iv[]> = {};
  const load: Record<string, number> = {};
  for (const d of days) {
    const lo = d === now.date ? Math.max(st.dayStart, ceil15(now.min)) : st.dayStart;
    // Freie Tage und Abwesenheiten: keine neuen Ziele/Aufgaben (behaltene Blöcke und Termine bleiben unberührt).
    const off = freeDays.includes(weekdayOf(d)) || !!absenceOn(data, d);
    let iv: Iv[] = d < now.date || lo >= st.dayEnd || off ? [] : [[lo, st.dayEnd]];
    for (const e of activeEvents(data, d)) {
      const sp = eventSpan(e); // Fahrtzeit gilt als belegt, Puffer kommt hinzu
      iv = subtract(iv, sp.start - buf, sp.end + buf);
    }
    // Kein Puffer zwischen einem behaltenen Zielblock und dem direkt anschließenden Rest desselben Ziels (aufgeteilter
    // Zielblock, siehe fillGoals: z. B. Teil „Aufgabe A“ läuft schon, Teil „Aufgabe B“ folgt direkt danach).
    const contAfter = (k: Block) => k.source.type === 'goal' && discarded.some(c => c.date === k.date && c.start === k.end && isOf(c, 'goal', k.source.id));
    for (const b of kept) if (b.date === d && b.status !== 'missed') iv = subtract(iv, b.start - buf, b.end + (contAfter(b) ? 0 : buf));
    free[d] = iv;
    load[d] = kept.filter(b => b.date === d && counts(b)).reduce((s, b) => s + minutes(b), 0);
  }

  // --- Orte & Zeitfenster ---
  // Zeitfenster (FixedEvents mit kind 'window') belegen keine Zeit; sie steuern nur, WO in der freien Zeit geplant wird.
  // `zone` gilt für das gerade eingeplante Ziel bzw. die Aufgabe (siehe placeAll unten):
  //  - avoid: Fenster ausgeschlossener Orte sind für diesen Eintrag tabu (hart, nur innerhalb dieser Fenster),
  //  - only: nur innerhalb der Fenster dieser Orte (1. Durchgang für bevorzugte Orte),
  //  - prefer: innerhalb eines Tages zuerst in (nicht ausgeschlossenen) Fenstern, dann außerhalb (weich).
  const winOn: Record<string, { start: number; end: number; place: ID }[]> = {};
  for (const d of days) winOn[d] = windowsOn(data, d).map(w => ({ start: w.start, end: w.end, place: w.placeId! }));
  const anyWindow = days.some(d => winOn[d].length > 0);
  interface Zone { avoid?: Set<ID>; only?: Set<ID>; prefer?: boolean }
  let zone: Zone = {};
  /** Freie Intervalle an Tag d für die aktuelle zone: Liste von Kandidatenlisten in Vorrangreihenfolge. */
  const zoneIvs = (d: string): Iv[][] => {
    const wins = winOn[d];
    if (!wins.length) return zone.only ? [] : [free[d]];
    let ivs = free[d];
    if (zone.avoid?.size) for (const w of wins) if (zone.avoid.has(w.place)) ivs = subtract(ivs, w.start, w.end);
    if (zone.only) return [intersect(ivs, wins.filter(w => zone.only!.has(w.place)).map((w): Iv => [w.start, w.end]))];
    if (zone.prefer) {
      const inside = intersect(ivs, wins.filter(w => !zone.avoid?.has(w.place)).map((w): Iv => [w.start, w.end]));
      if (inside.length) return [inside, ivs];
    }
    return [ivs];
  };

  // Bisherige Anfangszeiten des gerade eingeplanten Eintrags je Tag: Passt ein Block dort noch, bleibt er auf seiner
  // Uhrzeit, statt auf die früheste freie Zeit zu rutschen (weniger Umräumen, gleiche Wahl auf allen Geräten).
  let prevStarts = new Map<string, number[]>();
  /** Frühester Start für dur Minuten an Tag d innerhalb von win (weich) und hard (hart), Orte nach `zone`. */
  const slot = (d: string, dur: number, win: Iv | null, hard: Iv | null = null): number | null => {
    if (load[d] + dur > st.maxPerDay) return null;
    const prev = prevStarts.get(d) ?? [];
    for (const list of zoneIvs(d)) {
      const ivs = (hard ? list.map(([a, b]): Iv => [Math.max(a, hard[0]), Math.min(b, hard[1])]).filter(([a, b]) => b > a) : list)
        .map(([a0, b0]): Iv => [win ? Math.max(a0, win[0]) : a0, win ? Math.min(b0, win[1]) : b0]);
      for (const s of prev) if (ivs.some(([a, b]) => a <= s && s + dur <= b)) return s;
      for (const [a0, b] of ivs) {
        const a = ceil15(a0);
        if (b - a >= dur) return a;
      }
    }
    return null;
  };
  /**
   * Größte Länge in [lo, hi] (Schritte von 15 min abwärts ab hi), die an Tag d in win/hard passt; null, wenn keine.
   */
  const fitLen = (d: string, lo: number, hi: number, win: Iv | null, hard: Iv | null = null): number | null => {
    for (let L = hi; L >= lo; L = L % 15 ? L - (L % 15) : L - 15) if (slot(d, L, win, hard) !== null) return L;
    return null;
  };
  /** In diesem Lauf neu gelegte Minuten je Aufgabe (für den zweiten Durchgang, siehe placeAll). */
  const placedNew: Record<string, number> = {};
  const put = (d: string, start: number, dur: number, source: Block['source']) => {
    free[d] = subtract(free[d], start - buf, start + dur + buf);
    load[d] += dur;
    if (source.type !== 'goal') placedNew[source.id] = (placedNew[source.id] ?? 0) + dur;
    out.push({ id: '', weekStart: ws, date: d, start, end: start + dur, source, status: 'planned' }); // id: siehe assignIds
  };
  const idx = (d: string) => days.indexOf(d);
  const weekEnd = days[6];

  // --- Regeln je Ziel bzw. Aufgabe (für das Einplanen und für die Prüfung bisheriger Blöcke) ---
  const goalRules = (g: Goal) => {
    const win = WINDOWS[g.window];
    const hard: Iv | null = g.earliest != null || g.latest != null ? [g.earliest ?? 0, g.latest ?? 24 * 60] : null;
    const wins = (win ? [win, null] : [null]).map(w => {
      if (!w || !hard) return w;
      const c: Iv = [Math.max(w[0], hard[0]), Math.min(w[1], hard[1])];
      return c[1] > c[0] ? c : null;
    });
    // Stunden-Ziel: sessionMinutes ist der Mindestblock, maxBlock die optionale Obergrenze.
    const minB = g.kind === 'hours' ? Math.max(15, Math.round(g.sessionMinutes) || 15) : g.sessionMinutes;
    const maxB = g.kind === 'hours' ? Math.min(st.maxPerDay, g.maxBlock && g.maxBlock >= minB ? g.maxBlock : Infinity) : g.sessionMinutes;
    const perDay = g.kind === 'hours' ? Math.max(1, g.maxPerDay ?? Infinity) : 1;
    const allowed = days.filter(d => goalDays(g, freeDays).includes(weekdayOf(d)));
    // Blöcke dieses Ziels aus angrenzenden Wochen zählen für noConsecutive mit.
    const outside = data.blocks.filter(b => b.weekStart !== ws && isOf(b, 'goal', g.id) && counts(b)).map(b => b.date);
    return { win, hard, wins, minB, maxB, perDay, allowed, outside };
  };
  const chunkOf = (t: Task) => (t.chunkMinutes && t.chunkMinutes > 0 ? Math.max(15, Math.round(t.chunkMinutes)) : 120);
  /**
   * Schon verbrauchte bzw. sicher geplante Minuten einer Aufgabe (ohne die neu zu planenden Blöcke dieser Woche).
   * Projektaufgaben zählen auch Zielblöcke, die an ihnen arbeiten (projectTask); übernommene Zielblöcke tragen bis
   * fillGoals kein projectTask (siehe mergeSplits), zählen hier also nur behaltene (laufende, fixierte, erledigte).
   */
  const usedOf = (t: Task, type: SrcType) => {
    let used = 0;
    for (const b of data.blocks) {
      if (!countsFor(b, type, t.id)) continue;
      if (b.status === 'done') used += minutes(b);
      else if (b.status === 'planned' && b.weekStart < ws && !past(b.date, b.end)) used += minutes(b);
    }
    for (const b of out) if (countsFor(b, type, t.id) && b.status === 'planned') used += minutes(b);
    for (const w of data.history ?? []) used += w.tasks[t.id] ?? 0; // archivierte Wochen
    return used;
  };
  const sum = (bs: Block[]) => bs.reduce((s, b) => s + minutes(b), 0);
  const goalHave = (g: Goal) => out.filter(b => isOf(b, 'goal', g.id) && counts(b));
  /** Tägliche Routine: Tage ab heute, an denen eine Einheit fehlt. */
  const dailyOpen = (g: Goal, allowed: string[]) => allowed.filter(d => d >= now.date && free[d].length > 0
    && !out.some(b => b.date === d && isOf(b, 'goal', g.id) && counts(b))).length;

  // Einträge in Planungsreihenfolge: dringende Aufgaben, tägliche Routinen (an feste Tage gebunden und kurz), andere
  // Ziele, übrige Aufgaben.
  // Projektaufgaben mit Ziel bekommen keine eigenen Blöcke: Sie verbrauchen die Zeit des Ziels (siehe fillGoals).
  const open = plannable(data).filter(({ t, type }) => !t.done && !(type === 'project' && linkedGoal(data, t)));
  const urgentT = open.filter(({ t }) => t.deadline && t.deadline <= weekEnd);
  const laterT = open.filter(({ t }) => !(t.deadline && t.deadline <= weekEnd));
  type Item = { kind: 'goal'; g: Goal } | { kind: 'task'; t: Task; type: 'task' | 'project' };
  const items: Item[] = [
    ...urgentT.map(({ t, type }) => ({ kind: 'task' as const, t, type })),
    ...[...goals.filter(g => g.kind === 'daily'), ...goals.filter(g => g.kind !== 'daily')].map(g => ({ kind: 'goal' as const, g })),
    ...laterT.map(({ t, type }) => ({ kind: 'task' as const, t, type })),
  ];
  const keyOf = (s: Block['source']) => `${s.type}|${s.id}`;
  const itemKey = (it: Item) => (it.kind === 'goal' ? `goal|${it.g.id}` : `${it.type}|${it.t.id}`);
  const prevOf = new Map<string, Block[]>();
  for (const b of mergeSplits(discarded)) prevOf.set(keyOf(b.source), [...(prevOf.get(keyOf(b.source)) ?? []), b]);

  // --- Stabilität: bisherige Blöcke übernehmen (siehe planWeek) ---
  const fitsFree = (b: Block) => (free[b.date] ?? []).some(([a, z]) => a <= b.start && b.end <= z) && load[b.date] + minutes(b) <= st.maxPerDay;
  const inIv = (b: Block, w: Iv | null) => !w || (w[0] <= b.start && b.end <= w[1]);
  const hitsExcluded = (b: Block, prefs: PlacePrefs) => {
    const ex = new Set(prefsOf(data, prefs).excluded);
    return ex.size > 0 && (winOn[b.date] ?? []).some(w => ex.has(w.place) && w.start < b.end && b.start < w.end);
  };
  const reserve = (b: Block) => {
    free[b.date] = subtract(free[b.date], b.start - buf, b.end + buf);
    load[b.date] += minutes(b);
    out.push(b);
  };
  /** Liegt der Block nicht in einem Fenster eines bevorzugten Orts, obwohl dort noch ein Tag ohne Block Platz hätte? */
  const missesPreferred = (b: Block, prefs: PlacePrefs, allowed: string[], minLen: number, has: (d: string) => boolean) => {
    const pref = new Set(prefsOf(data, prefs).preferred);
    if (!pref.size || !anyWindow) return false;
    if ((winOn[b.date] ?? []).some(w => pref.has(w.place) && w.start <= b.start && b.end <= w.end)) return false;
    return allowed.some(d => d >= now.date && !has(d)
      && intersect(free[d], winOn[d].filter(w => pref.has(w.place)).map((w): Iv => [w.start, w.end])).some(([a, z]) => z - ceil15(a) >= minLen));
  };

  /**
   * Prüft die bisherigen Blöcke eines Eintrags und übernimmt sie, soweit möglich:
   *  'stable' alle, 'repair' alle ohne Kollision (kollidierte werden neu eingeplant), sonst nur die heutigen.
   */
  const noPrev = new Set<string>();
  const carry = (it: Item) => {
    const cs = prevOf.get(itemKey(it)) ?? [];
    if (!cs.length) return;
    const snapF = { ...free }, snapL = { ...load }, n0 = out.length;
    const restore = () => { Object.assign(free, snapF); Object.assign(load, snapL); out.length = n0; };
    let rule = false, soft = false;
    /** Harte Regeln je Block (ohne Kollision); `taken` = bereits übernommene/behaltene Blöcke dieses Eintrags. */
    let hardOk: (b: Block, taken: Block[]) => boolean;
    let softOk: (b: Block, taken: Block[]) => boolean;
    let need: number;
    /** Übernimmt einen Block im Rahmen des Bedarfs (ggf. gekürzt); false = passt nicht mehr in den Bedarf. */
    let take: (b: Block) => Block | null;
    let totalsOk: (taken: Block[]) => boolean;

    if (it.kind === 'goal') {
      const g = it.g;
      const R = goalRules(g);
      const target = effectiveTarget(data, g, ws);
      const have = goalHave(g);
      const dates = (taken: Block[]) => new Set([...have, ...taken].map(b => b.date).concat(R.outside));
      // Rest eines aufgeteilten Stunden-Zielblocks, dessen erster Teil schon läuft bzw. erledigt ist: gehört zu diesem
      // Block (darf kürzer als der Mindestblock sein und zählt nicht als weiterer Block am Tag).
      const cont = (b: Block) => g.kind === 'hours' && have.some(x => x.date === b.date && x.end === b.start);
      hardOk = (b, taken) => {
        const len = minutes(b);
        const sameDay = [...have, ...taken].filter(x => x.date === b.date).length;
        const ds = dates(taken);
        const c = cont(b);
        return R.allowed.includes(b.date) && inIv(b, R.hard) && !hitsExcluded(b, g)
          && (g.kind === 'hours' ? (c || len >= R.minB) && len <= R.maxB : len === g.sessionMinutes)
          && (c || sameDay < R.perDay)
          // Stunden-Ziel ohne „Blöcke pro Tag“: zwei Blöcke an einem Tag nur, wenn der Planer es so wollte (s. u.)
          && !(g.noConsecutive && (ds.has(addDays(b.date, -1)) || ds.has(addDays(b.date, 1))));
      };
      softOk = (b, taken) => inIv(b, R.wins[0])
        && !(g.kind === 'hours' && g.maxPerDay == null && !cont(b) && [...have, ...taken].some(x => x.date === b.date))
        && !missesPreferred(b, g, R.allowed, R.minB, d => [...have, ...taken, ...cs].some(x => x.date === d));
      if (g.kind === 'hours') {
        need = Math.round(target * 60) - have.reduce((s, b) => s + goalMinutes(b), 0);
        const n0 = need;
        totalsOk = taken => { const tot = sum(taken); return tot === n0 || (n0 > 0 && n0 < R.minB && taken.length === 1 && tot === R.minB); };
        take = b => {
          if (need <= 0) return null;
          const len = minutes(b);
          if (len > need) { if (need < R.minB) return null; b = { ...b, end: b.start + need }; }
          need -= minutes(b);
          return b;
        };
      } else {
        need = g.kind === 'sessions' ? target - have.length : dailyOpen(g, R.allowed);
        const n0 = need;
        totalsOk = taken => taken.length === n0;
        take = b => (need-- > 0 ? b : null);
      }
    } else {
      const { t, type } = it;
      const c = chunkOf(t);
      const overdue = !!t.deadline && t.deadline < now.date;
      need = t.minutes - usedOf(t, type);
      const n0 = need;
      hardOk = b => !overdue && (!t.deadline || b.date <= t.deadline) && minutes(b) <= c && !hitsExcluded(b, t);
      softOk = b => inIv(b, WINDOWS[t.window ?? 'any'])
        && !missesPreferred(b, t, days.filter(d => !t.deadline || d <= t.deadline), Math.min(minutes(b), 30), () => false);
      totalsOk = taken => sum(taken) === n0;
      take = b => {
        if (need <= 0) return null;
        if (minutes(b) > need) { if (need < 30) return null; b = { ...b, end: b.start + need }; }
        need -= minutes(b);
        return b;
      };
    }

    // Einstellungen des Ziels geändert (Fingerabdruck an den Blöcken weicht ab, siehe goalSig): sofort neu verteilen,
    // auch wenn die Blöcke noch alle Regeln erfüllen (z. B. andere bevorzugte Tage). Blöcke ohne Fingerabdruck (vor
    // dessen Einführung geplant) gelten als passend.
    if (it.kind === 'goal') { const sg = goalSig(it.g); if (cs.some(b => b.sig !== undefined && b.sig !== sg)) rule = true; }
    // Mehr geplant als nötig (z. B. zwei Geräte haben unabhängig geplant und die Stände wurden zusammengeführt):
    // ohne Vorliebe für bisherige Uhrzeiten neu verteilen – so kommen alle Geräte zum selben Plan wie das erste.
    if (it.kind === 'goal' && it.g.kind !== 'hours' ? cs.length > need : sum(cs) > need) noPrev.add(itemKey(it));
    if (mode === 'all' && !rule) {
      const taken: Block[] = [];
      for (const b of cs) {
        if (!hardOk(b, taken)) { rule = true; continue; }
        if (!softOk(b, taken)) soft = true;
        if (!fitsFree(b)) continue; // kollidiert: wird neu eingeplant
        taken.push(b);
        reserve(b);
      }
      if (!rule && !soft && totalsOk(cs)) return; // unverändert bzw. nur kollidierte Blöcke neu
      restore();
    }
    // Neu verteilen – heute bleibt, wie es ist (soweit noch gültig und nötig)
    const taken: Block[] = [];
    for (const b0 of cs) {
      if (b0.date !== now.date || !hardOk(b0, taken) || !fitsFree(b0)) continue;
      const b = take(b0);
      if (!b) break;
      taken.push(b);
      reserve(b);
    }
  };
  if (mode !== 'none') for (const it of items) carry(it);

  // Heute schon ein Block des Ziels (geplant, fixiert, erledigt)? Dann bleibt heute, wie es ist: Neu verteilt wird auf
  // die folgenden Tage (heute nur, wenn sonst kein Tag mehr bleibt).
  const noToday = new Set<ID>();
  for (const g of goals) {
    if (!goalHave(g).some(b => b.date === now.date)) continue;
    if (goalRules(g).allowed.some(d => d > now.date && free[d].length > 0)) noToday.add(g.id);
  }

  // --- Aufgaben ---
  const jobs = open
    .map(({ t, type }) => ({ t, type, rest: Math.max(0, t.minutes - usedOf(t, type)) }))
    .filter(j => j.rest > 0)
    .sort((a, b) => (a.t.deadline ?? '9999').localeCompare(b.t.deadline ?? '9999') || a.t.priority - b.t.priority);

  // Regeln für Aufgaben (placeTask):
  //  - Blöcke von chunkMinutes (Standard 120, mind. 15); ein kleinerer Rest bzw. eine kleine Aufgabe bleibt ein Block.
  //  - Überfällige Aufgaben: sofort, so früh wie möglich und am Stück (Verteilung und Tageszeit werden ignoriert).
  //  - Kandidatentage: ab heute bis zur Deadline; ohne Deadline oder bei Deadline nach dieser Woche bis Sonntag.
  //  - Der Deadline-Tag wird nur genutzt, wenn sonst nicht alles davor passt (Probelauf ohne ihn, sonst mit ihm).
  //  - spread (Standard): höchstens ein Block pro Tag, solange genug Tage frei sind, sonst mehrere.
  //    Block i von n zielt auf Tag ⌊i·D/n⌋ der D verfügbaren Tage (gleichmäßig ab heute);
  //    bei Gleichstand: geringere Tageslast, dann früherer Tag.
  //  - spread=false: so früh wie möglich, auch mehrere Blöcke am selben Tag.
  //  - window ist weich: erst im Fenster, dann außerhalb (wie bei Zielen).
  //  - Passt ein Stück nirgends mehr ganz, wird es geteilt: die größte freie Lücke (mind. 30 min bzw. das ganze
  //    Stück, wenn es kürzer ist) bekommt einen Teil, der Rest kommt wieder in die Reihe.
  //  - Harte Regeln (freie Tage, maxPerDay, Puffer, gesperrte/behaltene Blöcke) stecken in free/load und slot().
  const taskChunks = (t: Task, rest: number) => {
    const c = chunkOf(t);
    const sizes: number[] = [];
    while (rest > 0) { const dur = Math.min(c, rest); sizes.push(dur); rest -= dur; }
    return sizes;
  };

  const placeTask = ({ t, type, rest: total }: { t: Task; type: 'task' | 'project'; rest: number }) => {
    const rest = total - (placedNew[t.id] ?? 0);
    if (rest <= 0) return;
    const src: Block['source'] = { type, id: t.id };
    const sizes = taskChunks(t, rest);
    const overdue = !!t.deadline && t.deadline < now.date;
    if (overdue) {
      for (const dur of sizes) {
        const d = days.find(c => slot(c, dur, null) !== null);
        if (!d) break;
        put(d, slot(d, dur, null)!, dur, src);
      }
      return;
    }
    const last = t.deadline && t.deadline < weekEnd ? t.deadline : weekEnd;
    const cand = days.filter(d => d >= now.date && d <= last);
    const win = WINDOWS[t.window ?? 'any'];
    const wins = win ? [win, null] : [null];
    const spread = t.spread !== false;
    const cnt = (d: string) => out.filter(b => b.date === d && isOf(b, type, t.id) && counts(b)).length;

    /** Plant alle Blöcke auf den Tagen cs; liefert die gelegten Minuten. */
    const run = (cs: string[]) => {
      const queue = [...sizes];
      const avail = cs.filter(d => slot(d, queue[0], null) !== null);
      const D = Math.max(1, avail.length);
      const pos = (d: string) => (avail.includes(d) ? avail.indexOf(d) : D);
      let placed = 0;
      for (let i = 0; i < queue.length; i++) {
        const dur = queue[i];
        const ideal = Math.floor((i * D) / queue.length);
        const order = spread
          ? [...cs].sort((a, b) => cnt(a) - cnt(b) || Math.abs(pos(a) - ideal) - Math.abs(pos(b) - ideal) || load[a] - load[b] || idx(a) - idx(b))
          : cs;
        let got = 0;
        for (const w of wins) {
          const d = order.find(c => slot(c, dur, w) !== null);
          if (d) { put(d, slot(d, dur, w)!, dur, src); got = dur; break; }
        }
        if (!got) {
          // Größte freie Lücke (Fenster nur bei Gleichstand bevorzugt), Rest wieder einreihen.
          let best: { d: string; L: number; w: Iv | null } | null = null;
          for (const w of wins)
            for (const d of order) {
              // kein Rest unter 30 min (z. B. nicht 105 + 15, sondern 90 + 30)
              const L = fitLen(d, Math.min(30, dur), dur >= 60 ? dur - 30 : dur - 15, w);
              if (L !== null && (!best || L > best.L)) best = { d, L, w };
            }
          if (!best) break;
          put(best.d, slot(best.d, best.L, best.w)!, best.L, src);
          got = best.L;
          queue.splice(i + 1, 0, dur - got);
        }
        placed += got;
      }
      return placed;
    };

    const dl = t.deadline && cand.includes(t.deadline) ? t.deadline : null;
    if (dl) {
      // Probelauf ohne den Deadline-Tag; passt nicht alles, wird zurückgesetzt und mit ihm geplant.
      const snapFree = { ...free }, snapLoad = { ...load }, len = out.length, snapNew = placedNew[t.id];
      if (run(cand.filter(d => d !== dl)) === rest) return;
      Object.assign(free, snapFree);
      Object.assign(load, snapLoad);
      out.length = len;
      placedNew[t.id] = snapNew;
    }
    run(cand);
  };

  // --- Ziele ---
  // Reihenfolge der Kandidatentage (für 'hours' und 'sessions'):
  //   0. bei noConsecutive: Tage, die genug Platz für die restlichen Einheiten lassen (siehe room()),
  //   1. wenige Blöcke dieses Ziels am Tag (gleichmäßige Verteilung),
  //   2. bevorzugte Tage (preferredDays, weiche Vorliebe),
  //   3. großer Abstand zu anderen Blöcken dieses Ziels,
  //   4. geringe Tageslast, 5. früher in der Woche.
  // Harte Regeln (erlaubte/freie Tage, noConsecutive, maxPerDay, earliest/latest) filtern vorher bzw. begrenzen den Slot.
  // Die Tageszeit (window) ist weich: erst innerhalb, dann außerhalb des Fensters (aber innerhalb earliest/latest).
  // Liegt heute schon ein Block des Ziels, kommt heute keiner dazu (noToday, siehe oben).
  const placeGoal = (g: Goal) => {
    const mine = () => out.filter(b => isOf(b, 'goal', g.id) && counts(b));
    const have = mine();
    const target = effectiveTarget(data, g, ws);
    const R = goalRules(g);
    const { hard, wins, outside, perDay } = R;
    const allowed = noToday.has(g.id) ? R.allowed.filter(d => d !== now.date) : R.allowed;
    const blocksNeighbour = (d: string, used: Block[]) =>
      !!g.noConsecutive && [addDays(d, -1), addDays(d, 1)].some(n => outside.includes(n) || used.some(b => b.date === n));

    const tryPlace = (cand: string[], dur: number) => {
      for (const w of wins) {
        for (const d of cand) {
          const s = slot(d, dur, w, hard);
          if (s !== null) { put(d, s, dur, { type: 'goal', id: g.id }); return true; }
        }
      }
      return false;
    };

    if (g.kind === 'daily') {
      // Tägliche Routine: genau eine Einheit an jedem erlaubten Tag, unabhängig von den anderen Tagen.
      for (const d of allowed) {
        const used = mine();
        if (used.some(b => b.date === d) || blocksNeighbour(d, used)) continue;
        tryPlace([d], g.sessionMinutes);
      }
      return;
    }

    const chunks: number[] = [];
    if (g.kind === 'sessions') for (let i = have.length; i < target; i++) chunks.push(g.sessionMinutes);
    const pref = (d: string) => (g.preferredDays?.includes(weekdayOf(d)) ? 0 : 1);
    // Bei noConsecutive mit 1 Einheit pro Tag: wie viele weitere Tage blieben nach diesen Daten noch frei?
    // (Greedy von vorne ist für eine Tagesfolge optimal.) Dieser Vorausblick hat Vorrang vor allen weichen
    // Kriterien, damit z. B. der Abstand (Mo, So, Do) nicht die restlichen Einheiten verbaut.
    const room = (taken: string[]) => {
      const t = new Set([...taken, ...outside]);
      let c = 0;
      for (const d of allowed)
        if (free[d].length && !t.has(d) && !t.has(addDays(d, -1)) && !t.has(addDays(d, 1))) { t.add(d); c++; }
      return c;
    };
    const order = (used: Block[], rest: number) => {
      const cnt = (d: string) => used.filter(b => b.date === d).length;
      const dist = (d: string) => (used.length ? Math.min(...used.map(b => Math.abs(idx(b.date) - idx(d)))) : 99);
      // Fehlbetrag an Tagen, wenn d gewählt wird (0 = alle restlichen Einheiten hätten noch Platz).
      const fits = (d: string) => (g.noConsecutive && perDay === 1 ? Math.max(0, rest - room([...used.map(b => b.date), d])) : 0);
      return allowed
        .filter(d => cnt(d) < perDay && !blocksNeighbour(d, used))
        .sort((a, b) => fits(a) - fits(b) || cnt(a) - cnt(b) || pref(a) - pref(b) || dist(b) - dist(a) || load[a] - load[b] || idx(a) - idx(b));
    };

    if (g.kind === 'hours') {
      // Stunden-Ziel: sessionMinutes ist der Mindestblock (Untergrenze), maxBlock die optionale Obergrenze.
      // Die Restzeit wird gleichmäßig auf die restlichen verfügbaren Tage (ab heute) verteilt: so viele gleich lange
      // Blöcke wie freie Tage, aber keiner kürzer als max(Mindestblock, PREFERRED_MIN) – lieber wenige lange als
      // viele kurze Blöcke, auch kein kurzer Rest-Block –, höchstens maxBlock bzw. die Tagesgrenze. Die Länge wird
      // nach jedem Block neu berechnet. Kürzere Blöcke (≥ Mindestblock) nur, wenn nirgends eine passende Lücke frei ist.
      const { minB, maxB } = R;
      // Ein Rest unter dem Mindestblock wird auf den Mindestblock aufgerundet (nie kürzere Blöcke, z. B. kein
      // 15-min-Block, wenn 3 h 45 von 4 h erledigt sind und der Mindestblock 30 min ist).
      const lo = minB;
      const prefLen = Math.min(maxB, Math.max(minB, PREFERRED_MIN));
      let rest = Math.round(target * 60) - have.reduce((s, b) => s + goalMinutes(b), 0);
      // In den Zeitfenstern bevorzugter Orte (1. Durchgang) nur Tage ohne Block dieses Ziels: Wurde ein Block dort
      // gekürzt, kommt der Rest nicht direkt dahinter, sondern verteilt sich im 2. Durchgang auf andere Tage.
      const freshOnly = !!zone.only && g.maxPerDay == null;
      const dayMin = (d: string) => mine().filter(b => b.date === d).reduce((s, b) => s + minutes(b), 0);
      // 1. Durchgang: gleichmäßig über ALLE Fenster des bevorzugten Orts. Je Fenster-Tag höchstens `cap`: der
      // Wochenanteil (Ziel ÷ Fenster-Tage der Woche); fällt ein Fenster aus (verpasst, voll), nehmen die übrigen
      // dessen Anteil nur bis WINDOW_SPREAD_MAX mit auf, der Rest kommt im 2. Durchgang auf andere Tage – statt eines
      // überlangen Blocks im nächsten Fenster.
      let cap = Infinity;
      if (zone.only && rest >= 15) {
        const winDays = allowed.filter(d => winOn[d].some(w => zone.only!.has(w.place)));
        const weekShare = ceil15(Math.round(target * 60) / Math.max(1, winDays.length));
        const remain = winDays.filter(d => d >= now.date && (!freshOnly || !have.some(b => b.date === d)) && wins.some(w => slot(d, lo, w, hard) !== null)).length;
        cap = Math.min(maxB, Math.max(prefLen, weekShare, Math.min(WINDOW_SPREAD_MAX, ceil15(rest / Math.max(1, remain)))));
      }
      const roomOn = (d: string) => cap - dayMin(d);
      while (rest >= 15) {
        const used = mine();
        // Kandidaten mit Platz für mindestens einen Mindestblock; Tage ohne Block dieses Ziels zählen für die Verteilung.
        const cand = order(used, 1).filter(d => (!freshOnly || !used.some(b => b.date === d)) && roomOn(d) >= lo
          && wins.some(w => slot(d, lo, w, hard) !== null));
        if (!cand.length) break;
        const fresh = cand.filter(d => !used.some(b => b.date === d)).length;
        let D = Math.max(1, fresh || cand.length);
        if (g.noConsecutive && perDay === 1) D = Math.max(1, Math.min(D, room(used.map(b => b.date))));
        // Zahl der Blöcke für den Rest: höchstens ein Block je freiem Tag, aber keiner kürzer als die Wunschlänge
        // (z. B. 90 min Rest → ein Block à 90 statt 60 + 30); maxB erzwingt ggf. mehr Blöcke. Gleich lang verteilt.
        const n = Math.max(1, Math.min(D, Math.floor(rest / prefLen)), Math.ceil(rest / maxB));
        let want = Math.min(maxB, rest, ceil15(rest / n));
        // Keinen Rest unter dem Mindestblock übrig lassen.
        const left = rest - want;
        if (left > 0 && left < minB) want = rest <= maxB ? rest : rest - minB >= minB ? rest - minB : want;
        if (want > cap) {
          want = cap;
          const l = rest - want;
          if (l > 0 && l < minB && want - (minB - l) >= lo) want -= minB - l;
        }
        want = Math.max(want, lo);
        const units = Math.max(1, Math.ceil((rest - want) / want));
        const cs = order(used, units).filter(d => cand.includes(d));
        const lenOn = (d: string) => Math.min(want, roomOn(d));
        let placed = 0;
        for (const w of wins) {
          const d = cs.find(c => slot(c, lenOn(c), w, hard) !== null);
          if (d) { const L = lenOn(d); put(d, slot(d, L, w, hard)!, L, { type: 'goal', id: g.id }); placed = L; break; }
        }
        if (!placed) {
          let best: { d: string; L: number; w: Iv | null } | null = null;
          for (const w of wins)
            for (const d of cs) {
              const L = fitLen(d, lo, lenOn(d) - 15, w, hard);
              if (L !== null && (!best || L > best.L)) best = { d, L, w };
            }
          if (!best) break;
          put(best.d, slot(best.d, best.L, best.w, hard)!, best.L, { type: 'goal', id: g.id });
          placed = best.L;
        }
        rest -= placed;
      }
      return;
    }

    for (let i = 0; i < chunks.length; i++) {
      const dur = chunks[i];
      if (!tryPlace(order(mine(), chunks.length - i - 1), dur)) break;
    }
  };

  // Zwei Durchgänge (generisch für alles mit PlacePrefs):
  //  1. Alles mit bevorzugten Orten zuerst NUR in die Zeitfenster dieser Orte – so viel, wie es braucht.
  //  2. Alles (der Rest der Bevorzugten wie Einträge ohne Ort) wie bisher in die freie Zeit; innerhalb eines Tages
  //     zuerst in Zeitfenster (nicht ausgeschlossener Orte), Fenster ausgeschlossener Orte nie.
  // Mehr als nötig wird nicht geplant – der Rest eines Fensters bleibt frei.
  const jobOf = new Map(jobs.map(j => [`${j.type}|${j.t.id}`, j]));
  for (const phase of anyWindow ? (['only', 'rest'] as const) : (['rest'] as const))
    for (const it of items) {
      const prefs: PlacePrefs = it.kind === 'goal' ? it.g : it.t;
      const { preferred, excluded } = prefsOf(data, prefs);
      if (phase === 'only' && !preferred.length) continue;
      const job = it.kind === 'task' ? jobOf.get(itemKey(it)) : undefined;
      if (it.kind === 'task' && !job) continue;
      zone = { avoid: new Set(excluded), only: phase === 'only' ? new Set(preferred) : undefined, prefer: phase === 'rest' };
      prevStarts = new Map();
      if (!noPrev.has(itemKey(it))) for (const b of prevOf.get(itemKey(it)) ?? []) prevStarts.set(b.date, [...(prevStarts.get(b.date) ?? []), b.start]);
      if (it.kind === 'goal') placeGoal(it.g); else placeTask(job!);
    }
  zone = {};
  prevStarts = new Map();

  // --- Ziele mit verknüpften Projektaufgaben ---
  // Die Zielzeit ist geplant wie immer; jetzt bekommen die (noch nicht begonnenen, nicht fixierten) Zielblöcke ihre
  // Aufgaben (goalTasks-Reihenfolge, der Reihe nach durch die Blöcke der Woche). Stunden-Ziele: Braucht eine Aufgabe
  // weniger als den Block, wird er in direkt aufeinanderfolgende Blöcke geteilt (Aufgabe A, Aufgabe B bzw. der Rest
  // als Ziel); Teile sind Vielfache von 15 min, ein Rest unter MIN_PIECE kommt zur Aufgabe davor. Einheiten-Ziele
  // ('sessions', 'daily') werden nicht geteilt (jeder Block zählt als eine Einheit): Ein Block gehört ganz einer Aufgabe.
  // Aufgaben mit Fälligkeit nehmen nur Blöcke bis zur Fälligkeit (spätere Wochen: geschätzte Zielzeit je Tag, siehe
  // futureGoalCapacity); passt ihre Restzeit dort nicht hinein, wird der fehlende Teil zusätzlich wie eine normale
  // Projektaufgabe vor der Fälligkeit eingeplant (Hinweis im Assistenten, siehe analyze). Überfällige Aufgaben kommen
  // zuerst dran, aber ohne Zusatzblöcke.
  const extras: { t: Task; rest: number }[] = [];
  for (const g of goals) {
    const tasks = goalTasks(data, g.id);
    if (!tasks.length) continue;
    const split = g.kind === 'hours';
    const pieces = out.map((b, i) => ({ b, i }))
      .filter(({ b }) => isOf(b, 'goal', g.id) && b.status === 'planned' && (freed.has(b) || (!b.locked && !past(b.date, b.start))))
      .sort((x, y) => byTime(x.b, y.b));
    const cap = pieces.map(p => minutes(p.b));
    const segs: { task: ID; len: number }[][] = pieces.map(() => []);
    const lastDl = tasks.reduce((m, t) => (t.minutes > 0 && t.deadline && t.deadline > m ? t.deadline : m), '');
    const future: { date: string; cap: number }[] = [];
    for (let w = addDays(ws, 7), n = 0; w <= lastDl && n < 26; w = addDays(w, 7), n++) future.push(...futureGoalCapacity(data, g, w));
    for (const t of tasks) {
      let rest = t.minutes > 0 ? t.minutes - usedOf(t, 'project') : Infinity;
      if (rest <= 0) continue;
      const overdue = !!t.deadline && t.deadline < now.date;
      const limit = t.minutes > 0 && t.deadline && !overdue ? t.deadline : null;
      for (let k = 0; k < pieces.length && rest > 0; k++) {
        if (limit && pieces[k].b.date > limit) break;
        if (cap[k] <= 0 || (!split && segs[k].length)) continue;
        let take = split ? Math.min(cap[k], rest === Infinity ? cap[k] : ceil15(rest)) : cap[k];
        if (cap[k] - take < MIN_PIECE) take = cap[k];
        segs[k].push({ task: t.id, len: take });
        cap[k] -= take;
        rest -= take;
      }
      if (!limit || rest <= 0) continue;
      for (const f of future) {
        if (f.date > limit || rest <= 0) break;
        const take = Math.min(f.cap, rest);
        f.cap -= take;
        rest -= take;
      }
      // geschätzte Zielzeit späterer Wochen ist nicht ganzzahlig: runden, Zusatzblöcke in Vielfachen von 15 min
      if (Math.round(rest) > 0) extras.push({ t, rest: ceil15(Math.round(rest)) });
    }
    // Blöcke beschriften bzw. teilen (gleiche Zeit; der erste Teil behält die id des Blocks)
    pieces.forEach(({ b, i }, k) => {
      if (!segs[k].length) return;
      const parts: { task?: ID; len: number }[] = [...segs[k], ...(cap[k] > 0 ? [{ len: cap[k] }] : [])];
      let s0 = b.start;
      parts.forEach((p, j) => {
        const nb: Block = { ...b, id: j === 0 ? b.id : '', start: s0, end: s0 + p.len };
        if (p.task) nb.projectTask = p.task; else delete nb.projectTask;
        if (j > 0) delete nb.extra;
        s0 += p.len;
        if (j === 0) out[i] = nb; else out.push(nb);
      });
    });
  }
  // Zusatzblöcke für Aufgaben, deren Restzeit nicht mehr in die Zielzeit vor der Fälligkeit passt
  for (const { t, rest } of extras) {
    zone = { avoid: new Set(prefsOf(data, t).excluded), prefer: true };
    prevStarts = new Map();
    for (const b of prevOf.get(`project|${t.id}`) ?? []) prevStarts.set(b.date, [...(prevStarts.get(b.date) ?? []), b.start]);
    placeTask({ t, type: 'project', rest });
  }
  zone = {};
  prevStarts = new Map();

  // Was fehlt (Minuten): Maß für den Vergleich der Varianten in planWeek.
  let short = 0;
  for (const g of goals) {
    const have = goalHave(g);
    if (g.kind === 'hours') short += Math.max(0, Math.round(effectiveTarget(data, g, ws) * 60) - have.reduce((s, b) => s + goalMinutes(b), 0));
    else if (g.kind === 'sessions') short += Math.max(0, effectiveTarget(data, g, ws) - have.length) * g.sessionMinutes;
    else short += dailyOpen(g, goalRules(g).allowed) * g.sessionMinutes;
  }
  for (const j of [...jobs, ...extras]) short += Math.max(0, j.rest - (placedNew[j.t.id] ?? 0));

  // ids übernommener Blöcke sind vergeben (ein gekürzter heutiger Block behält seine id)
  const carriedIds = new Set(out.filter(b => b.id).map(b => b.id));
  assignIds(out, [...discarded, ...absorbed].filter(b => !carriedIds.has(b.id)));
  // Geplante Blöcke, die ganz in einem Zeitfenster liegen, bekommen dessen Ort (Anzeige und LOCATION in Apple).
  // Geplante Zielblöcke bekommen den Fingerabdruck der Einstellungen ihres Ziels (siehe goalSig).
  const sigs = new Map(goals.map(g => [g.id, goalSig(g)]));
  for (let i = 0; i < out.length; i++) {
    const b = out[i];
    if (b.status !== 'planned') continue;
    const sg = b.source.type === 'goal' ? sigs.get(b.source.id) : undefined;
    if (sg && b.sig !== sg) out[i] = { ...b, sig: sg };
  }
  for (let i = 0; i < out.length; i++) {
    const b = out[i];
    if (b.status !== 'planned') continue;
    const w = (winOn[b.date] ?? windowsOn(data, b.date).map(x => ({ start: x.start, end: x.end, place: x.placeId! })))
      .find(x => x.start <= b.start && b.end <= x.end);
    if (w ? b.placeId !== w.place : b.placeId !== undefined) {
      const c = { ...b };
      if (w) c.placeId = w.place; else delete c.placeId;
      out[i] = c;
    }
  }
  return { blocks: out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start), short };
}

/**
 * Trägt der (fixierte) Zielblock eine Aufgabe, die nicht mehr an diesem Ziel arbeitet (erledigt oder einem anderen
 * Ziel zugeordnet)? Dann vergibt der Planer seine Zeit neu (siehe planCore). Unbekannte Aufgaben (gelöscht bzw. auf
 * diesem Gerät noch nicht abgeglichen) behalten ihre Beschriftung – sonst löschte ein Gerät mit altem Projektstand
 * die von Hand gesetzte Zuordnung.
 */
function finishedLabel(d: Pick<Data, 'projectTasks'>, b: Block): boolean {
  const t = d.projectTasks?.find(x => x.id === b.projectTask);
  return !!t && (t.done || t.goalId !== b.source.id);
}

/** Kleinster Teil eines aufgeteilten Zielblocks (min); kleinere Reste bekommt die Aufgabe davor. */
export const MIN_PIECE = 15;

/**
 * Geschätzte Zielzeit (min) je Tag einer späteren Woche ws (für die Frage, ob eine verknüpfte Aufgabe bis zu ihrer
 * Fälligkeit in die Zielzeit passt): Wochenziel (ohne Übertrag, Abwesenheiten anteilig) gleichmäßig auf die
 * erlaubten Tage ohne Abwesenheit verteilt.
 */
export function futureGoalCapacity(data: Data, g: Goal, ws: string): { date: string; cap: number }[] {
  const free = data.settings.freeDays ?? [];
  const avail = weekDays(ws).filter(d => goalDays(g, free).includes(weekdayOf(d)) && !absenceOn(data, d));
  if (!avail.length) return [];
  const base = weekBase(data, g, ws);
  const total = g.kind === 'hours' ? base * 60 : g.kind === 'sessions' ? base * g.sessionMinutes : avail.length * g.sessionMinutes;
  return avail.map(date => ({ date, cap: total / avail.length }));
}

/**
 * Bisherige Blöcke für die Stabilität (siehe carry in planCore): Teile eines aufgeteilten Zielblocks (direkt
 * aufeinanderfolgend, mindestens einer mit projectTask) werden wieder zu einem Block (id des ersten Teils); Zielblöcke
 * verlieren ihr projectTask – das vergibt fillGoals neu.
 */
function mergeSplits(bs: Block[]): Block[] {
  const out: Block[] = [];
  const last = new Map<ID, { b: Block; labelled: boolean }>();
  for (const b of [...bs].sort(byTime)) {
    if (b.source.type !== 'goal') { out.push(b); continue; }
    const p = last.get(b.source.id);
    if (p && p.b.date === b.date && p.b.end === b.start && (p.labelled || b.projectTask)) {
      p.b.end = b.end;
      p.labelled = true;
      continue;
    }
    const c = { ...b };
    delete c.projectTask;
    out.push(c);
    last.set(b.source.id, { b: c, labelled: !!b.projectTask });
  }
  return out;
}

/** Schnittmenge freier Intervalle mit (ggf. überlappenden) Fenstern. */
export function intersect(ivs: Iv[], wins: Iv[]): Iv[] {
  const merged: Iv[] = [];
  for (const w of [...wins].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else merged.push([w[0], w[1]]);
  }
  const out: Iv[] = [];
  for (const [a, b] of ivs)
    for (const [c, e] of merged) {
      const s = Math.max(a, c), t = Math.min(b, e);
      if (t > s) out.push([s, t]);
    }
  return out;
}

const byTime = (a: Block, b: Block) => a.date.localeCompare(b.date) || a.start - b.start;

/**
 * Stabile ids: Neue Blöcke (id '') bekommen die ids verworfener geplanter Blöcke derselben Quelle, damit der Server
 * Apple-Termine aktualisieren kann, statt sie zu löschen und neu anzulegen. Zuerst exakt gleiche Zeitpunkte, dann
 * der Reihe nach (nach Datum/Beginn); erst wenn keine mehr übrig sind, neue ids. Block-Zusatzfelder
 * (Ort, Notiz, Link, Erinnerungen) wandern mit der id mit.
 */
function assignIds(out: Block[], discarded: Block[]) {
  const pool = new Map<string, Block[]>();
  const key = (b: Block) => `${b.source.type}|${b.source.id}`;
  for (const b of [...discarded].sort(byTime)) pool.set(key(b), [...(pool.get(key(b)) ?? []), b]);
  const fresh = out.filter(b => b.id === '').sort(byTime);
  const take = (b: Block, old: Block) => {
    b.id = old.id;
    for (const f of ['location', 'notes', 'url', 'alarms'] as const) if (old[f] !== undefined) (b as Block)[f] = old[f] as never;
  };
  for (const b of fresh) {
    const list = pool.get(key(b));
    const i = list?.findIndex(o => o.date === b.date && o.start === b.start && o.end === b.end) ?? -1;
    if (i >= 0) take(b, list!.splice(i, 1)[0]);
  }
  for (const b of fresh) {
    if (b.id) continue;
    const old = pool.get(key(b))?.shift();
    if (old) take(b, old);
    else b.id = uid();
  }
}

/**
 * Ab diesem Wochentag (0 = Mo, 5 = Sa) wird die nächste Woche schon mit geplant: Am Wochenende ist von der
 * laufenden Woche kaum noch etwas übrig, der Plan für Montag soll aber schon stehen (Apple Kalender,
 * Erinnerungen, „morgen“ im Briefing) – auch wenn niemand in die nächste Woche blättert.
 */
export const PLAN_AHEAD_FROM = 5;

/** Wochen, die neu geplant werden: die laufende, am Wochenende auch die nächste, und die angezeigte (ws). */
export function planWeeks(now: Now, ws?: string): string[] {
  const cur = weekStartOf(now.date);
  const out = [cur];
  if (weekdayOf(now.date) >= PLAN_AHEAD_FROM) out.push(addDays(cur, 7));
  if (ws && !out.includes(ws)) out.push(ws);
  return out;
}

/** Plant die aktuelle und ggf. die angezeigte Woche neu. Vergangene Wochen bleiben unverändert. */
export function replan(d: Data, weeks: string[], now: Now): Data {
  const cur = weekStartOf(now.date);
  let blocks = d.blocks;
  for (const ws of new Set(weeks)) {
    if (ws < cur) continue;
    const planned = planWeek({ ...d, blocks }, ws, now);
    blocks = blocks.filter(b => b.weekStart !== ws).concat(planned);
  }
  return { ...d, blocks };
}

/**
 * Fortschritt eines Ziels. Einheiten: 'hours' in Stunden, 'sessions'/'daily' in Anzahl.
 * target: optional das effektive Ziel (z. B. effectiveTarget()); sonst g.target bzw. bei 'daily' die Zahl der erlaubten Tage.
 */
export function goalProgress(g: Goal, weekBlocks: Block[], target?: number) {
  let done = 0, planned = 0;
  for (const b of weekBlocks) {
    if (!isOf(b, 'goal', g.id)) continue;
    const v = g.kind === 'hours' ? minutes(b) / 60 : 1;
    if (b.status === 'done') done += v;
    if (b.status === 'planned') planned += v;
  }
  return { done, planned, target: target ?? baseTarget(g) };
}

export interface Issue { level: 'error' | 'warn' | 'info'; text: string }

/** „heute 14:30“, „morgen 9:00“ bzw. „Mi 3.12. 9:00“. */
function whenText(date: string, min: number, now: Now) {
  const day = date === now.date ? 'heute' : date === addDays(now.date, 1) ? 'morgen' : fmtDay(date);
  return `${day} ${minToHm(min)}`;
}

/**
 * Hinweis, wenn eine Aufgabe eines Ziels erledigt ist: wer ihre Zielzeit bekommt („„X“ früher erledigt – „Y“ rückt
 * nach (heute 14:30)“) bzw. dass die Zeit beim Ziel bleibt. „früher“ nur, wenn die Schätzung noch nicht verbraucht
 * war. `done` = erledigte Minuten der Aufgabe (Blöcke und Archiv).
 */
export function earlyDoneText(data: Data, t: Pick<ProjectTask, 'title' | 'minutes'>, g: Goal, done: number, now: Now): string {
  const next = data.blocks
    .filter(b => isOf(b, 'goal', g.id) && b.status === 'planned' && (b.date > now.date || (b.date === now.date && b.end > now.min)))
    .sort(byTime)[0];
  const head = `„${t.title}“ ${t.minutes > 0 && done < t.minutes ? 'früher ' : ''}erledigt`;
  if (!next) return `${head}.`;
  const y = blockTask(data, next);
  const at = whenText(next.date, Math.max(next.start, next.date === now.date ? now.min : 0), now);
  return y ? `${head} – „${y.title}“ rückt nach (${at}).` : `${head} – die Zeit bleibt für „${g.title}“ (${at}).`;
}

/**
 * Hinweise für Aufgaben mit Ziel, die zwischen `before` und `after` erledigt wurden (bzw. aus dem Spiegel fielen),
 * nach dem Neuplanen (`after`). Für eine kurze Meldung direkt beim Erledigen (beide Geräte, siehe App.tsx).
 */
export function earlyDoneNotes(before: Data, after: Data, now: Now): string[] {
  const out: string[] = [];
  for (const t of before.projectTasks ?? []) {
    if (t.done || !t.goalId) continue;
    const n = after.projectTasks?.find(x => x.id === t.id);
    if (n && !n.done) continue;
    const g = after.goals.find(x => x.id === t.goalId);
    if (!g) continue;
    const done = after.blocks.filter(b => countsFor(b, 'project', t.id) && b.status === 'done').reduce((s, b) => s + minutes(b), 0)
      + (after.history ?? []).reduce((s, w) => s + (w.tasks[t.id] ?? 0), 0);
    out.push(earlyDoneText(after, t, g, done, now));
  }
  return out;
}

/** Der „Assistent“: findet Überschneidungen, Lücken bei Zielen, gefährdete Deadlines und verpasste Blöcke. */
export function analyze(data: Data, ws: string, now: Now): Issue[] {
  const issues: Issue[] = [];
  const wb = data.blocks.filter(b => b.weekStart === ws);
  const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

  // Mehrtägige Termine (eigene mit endDate, je Tag zerlegte Apple-Termine) stehen an jedem ihrer Tage in
  // activeEvents: dieselbe Überschneidung bzw. derselbe Termin im Urlaub wird nur einmal gemeldet (am ersten Tag).
  const occ = (e: CalEvent, d: string) => (e.ext ? `x:${occurrenceKey(e.ext)}` : e.date ? e.id : `${e.id}@${d}`);
  const seen = new Set<string>();
  const once = (k: string) => (seen.has(k) ? false : (seen.add(k), true));
  for (const d of weekDays(ws)) {
    const evs = activeEvents(data, d);
    const away = absenceOn(data, d);
    if (away)
      for (const e of evs)
        if (e.date && !e.ext && once(`away|${e.id}`))
          issues.push({
            level: 'info',
            text: `Termin „${e.title}“ (${fmtDay(d)}) liegt in deinem ${urlaubLabel(away).replace(/^Urlaub: (.*)$/, 'Urlaub „$1“')}.`,
          });
    const spans = evs.map(eventSpan);
    for (let i = 0; i < evs.length; i++)
      for (let j = i + 1; j < evs.length; j++) {
        const [a, b] = [evs[i], evs[j]];
        if (a.ext && b.ext) continue; // beide aus Apple Kalender: dort zu klären
        if (!overlap(spans[i], spans[j])) continue;
        if (!once([occ(a, d), occ(b, d)].sort().join('|'))) continue;
        const extra = overlap(a, b) ? '' : ' (inkl. Fahrtzeit)';
        if (a.ext || b.ext) {
          const [own, x] = a.ext ? [b, a] : [a, b];
          issues.push({ level: 'warn', text: `Überschneidung ${fmtDay(d)}: „${own.title}“ mit Apple-Termin „${x.title}“ (${x.ext!.calendar})${extra}.` });
        } else issues.push({ level: 'error', text: `Überschneidung ${fmtDay(d)}: „${a.title}“ und „${b.title}“${extra}.` });
      }
    for (const b of wb) {
      if (b.date !== d || b.status !== 'planned') continue;
      const hit = evs.find((_, i) => overlap(spans[i], b));
      if (hit)
        issues.push({
          level: 'warn',
          text: hit.ext
            ? `${fmtDay(d)}: „${titleOf(data, b)}“ (fixiert) kollidiert mit Apple-Termin „${hit.title}“ (${hit.ext.calendar}).`
            : `${fmtDay(d)}: „${titleOf(data, b)}“ (fixiert) kollidiert mit einem Termin.`,
        });
    }
    // Zwei Blöcke übereinander: kann nur mit fixierten (bzw. erledigten oder laufenden) Blöcken passieren – ungefixte
    // weichen beim Neuplanen aus. Ab heute melden, der Nutzer entscheidet.
    if (d >= now.date) {
      const day = wb.filter(b => b.date === d && counts(b)).sort((a, b) => a.start - b.start);
      for (let i = 0; i < day.length; i++)
        for (let j = i + 1; j < day.length; j++) {
          const [a, b] = [day[i], day[j]];
          if (!overlap(a, b) || (a.status === 'done' && b.status === 'done')) continue;
          issues.push({ level: 'warn', text: `Überschneidung ${fmtDay(d)}: „${titleOf(data, a)}“ (${minToHm(a.start)}) und „${titleOf(data, b)}“ (${minToHm(b.start)}) liegen übereinander.` });
        }
    }
  }

  const current = ws >= weekStartOf(now.date);
  const missingOf = (g: Goal) => goalMissing(data, g, ws, wb, now);
  if (current) {
    for (const g of data.goals) {
      const missing = missingOf(g);
      if (missing > 0.01)
        issues.push({
          level: 'warn',
          text: `„${g.title}“: ${g.kind !== 'hours' ? `${missing}× ` : fmtDuration(missing * 60) + ' '}passen diese Woche nicht mehr in den Plan.`,
        });
    }
  }

  for (const { t, type } of plannable(data)) {
    if (t.done || !t.deadline) continue;
    const got = data.blocks
      .filter(b => countsFor(b, type, t.id) && counts(b) && b.date <= t.deadline!)
      .reduce((s, b) => s + minutes(b), 0)
      + (data.history ?? []).filter(w => w.weekStart <= t.deadline!).reduce((s, w) => s + (w.tasks[t.id] ?? 0), 0);
    if (got >= t.minutes) continue;
    const name = type === 'project' ? `Projektaufgabe „${(t as ProjectTask).project}: ${t.title}“` : `Aufgabe „${t.title}“`;
    if (t.deadline < now.date) issues.push({ level: 'error', text: `${name} ist überfällig (Deadline ${fmtDay(t.deadline)}).` });
    else if (t.deadline <= addDays(ws, 6))
      issues.push({ level: 'error', text: `${name} passt nicht vollständig vor die Deadline (${fmtDay(t.deadline)}).` });
  }

  // Projektaufgaben mit Ziel, die zusätzlich eigene Blöcke bekommen haben (Zielzeit bis zur Fälligkeit reicht nicht)
  for (const t of data.projectTasks ?? []) {
    const g = !t.done ? linkedGoal(data, t) : undefined;
    if (!g || !wb.some(b => isOf(b, 'project', t.id) && b.status === 'planned' && !b.locked)) continue;
    issues.push({ level: 'info', text: `Aufgabe „${t.title}“ braucht mehr Zeit als das Ziel „${g.title}“ bis zur Fälligkeit hergibt – zusätzlich eingeplant.` });
  }

  // Heute erledigte Aufgaben mit Ziel: wer ihre Zielzeit bekommt (siehe earlyDoneText)
  if (ws === weekStartOf(now.date))
    for (const t of data.projectTasks ?? []) {
      const g = t.done && t.goalId ? data.goals.find(x => x.id === t.goalId) : undefined;
      if (!g) continue;
      const mine = data.blocks.filter(b => isOf(b, 'goal', g.id) && b.projectTask === t.id);
      if (!mine.some(b => b.status === 'done' && b.date === now.date) || mine.some(b => b.status === 'planned')) continue;
      const done = data.blocks.filter(b => countsFor(b, 'project', t.id) && b.status === 'done').reduce((s, b) => s + minutes(b), 0)
        + (data.history ?? []).reduce((s, w) => s + (w.tasks[t.id] ?? 0), 0);
      issues.push({ level: 'info', text: earlyDoneText(data, t, g, done, now) });
    }

  if (ws >= weekStartOf(now.date)) issues.push(...placeHints(data, ws, now));

  // Verpasste Blöcke: eine Zeile je Ziel/Aufgabe (statt je Block), mit dem tatsächlichen Ergebnis des Neuplanens
  const missed = new Map<string, Block[]>();
  for (const b of wb) if (b.status === 'missed') missed.set(`${b.source.type}|${b.source.id}`, [...(missed.get(`${b.source.type}|${b.source.id}`) ?? []), b]);
  for (const bs of missed.values()) {
    const b0 = bs[0];
    const src = blockSource(data, b0);
    const when = bs.slice(0, 3).map(b => `${fmtDay(b.date)} ${minToHm(b.start)}`).join(', ') + (bs.length > 3 ? ` und ${bs.length - 3} weitere` : '');
    let result = '';
    if (!current) { /* vergangene Woche: nur auflisten */ } else if (b0.source.type === 'goal') {
      const g = src as Goal | undefined;
      // Tägliche Routine: nur am selben Tag nachholbar (vergangene Tage nicht)
      const lost = g?.kind === 'daily' && bs.some(b => !wb.some(x => x.date === b.date && isOf(x, 'goal', g.id) && counts(x)));
      result = !g ? '' : lost ? ' – tägliche Routine, vergangene Tage werden nicht nachgeholt.'
        : missingOf(g) > 0.01 ? ' – nicht mehr alles passt in diese Woche.' : ' – neu eingeplant.';
    } else {
      const t = src as Task | undefined;
      const got = t ? data.blocks.filter(b => countsFor(b, b0.source.type, t.id) && counts(b)).reduce((n, b) => n + minutes(b), 0)
        + (data.history ?? []).reduce((n, w) => n + (w.tasks[t.id] ?? 0), 0) : 0;
      result = !t ? '' : t.done ? ' – Aufgabe ist erledigt.' : got >= t.minutes ? ' – neu eingeplant.' : ' – nicht vollständig neu eingeplant.';
    }
    issues.push({ level: 'info', text: `Verpasst: „${titleOf(data, b0)}“ ${when}${result}` });
  }

  return issues;
}

/**
 * Wie viel von einem Ziel in Woche ws (noch) fehlt: Ziel − erledigt − geplant (Stunden bzw. Anzahl).
 * Tägliche Routinen: nur Tage ab heute zählen (verpasste vergangene Tage lassen sich nicht nachholen und stehen
 * schon unter „Verpasst“); heute nur, solange das Planungsfenster (dayEnd) nicht vorbei ist.
 */
export function goalMissing(data: Data, g: Goal, ws: string, wb: Block[], now: Now): number {
  if (g.kind === 'daily') {
    const free = data.settings.freeDays ?? [];
    return weekDays(ws).filter(d => (d > now.date || (d === now.date && now.min < data.settings.dayEnd))
      && goalDays(g, free).includes(weekdayOf(d)) && !absenceOn(data, d)
      && !wb.some(b => b.date === d && isOf(b, 'goal', g.id) && counts(b))).length;
  }
  const p = goalProgress(g, wb, effectiveTarget(data, g, ws));
  return p.target - p.done - p.planned;
}

/**
 * Freie Minuten in den Zeitfenstern eines Orts an Tag d ab Minute `from`: Fenster minus feste Termine (mit Fahrtzeit)
 * und geplante/erledigte Blöcke.
 */
export function windowFree(data: Data, d: string, placeId: ID, from = 0): number {
  let ivs: Iv[] = windowsOn(data, d).filter(w => w.placeId === placeId).map((w): Iv => [Math.max(w.start, from), w.end]).filter(([a, b]) => b > a);
  ivs = intersect([[0, 24 * 60]], ivs); // überlappende Fenster nur einmal zählen
  for (const e of activeEvents(data, d)) { const sp = eventSpan(e); ivs = subtract(ivs, sp.start, sp.end); }
  for (const b of data.blocks) if (b.date === d && counts(b)) ivs = subtract(ivs, b.start, b.end);
  return ivs.reduce((n, [a, b]) => n + b - a, 0);
}

/**
 * Hinweise zu Orten & Zeitfenstern (Woche ws, ab jetzt):
 *  - je Ort mit Zeitfenstern: freie Zeit darin heute bzw. in der restlichen Woche,
 *  - Ziele/Aufgaben mit bevorzugten Orten, die (auch) außerhalb geplant sind: weil die Fenster voll sind bzw.
 *    weil es diese Woche kein passendes Fenster mehr gibt.
 */
export function placeHints(data: Data, ws: string, now: Now): Issue[] {
  const out: Issue[] = [];
  const places = data.places ?? [];
  if (!places.length) return out;
  const rest = weekDays(ws).filter(d => d >= now.date);
  const from = (d: string) => (d === now.date ? now.min : 0);
  /** Gibt es ab jetzt noch ein Fenster dieses Orts in der Woche (egal ob voll)? */
  const hasWindow = (id: ID) => rest.some(d => windowsOn(data, d).some(w => w.placeId === id && w.end > from(d)));
  for (const p of places) {
    if (!hasWindow(p.id)) continue;
    const today = rest.includes(now.date) ? windowFree(data, now.date, p.id, now.min) : 0;
    const week = rest.reduce((n, d) => n + windowFree(data, d, p.id, from(d)), 0);
    const todayHas = rest.includes(now.date) && windowsOn(data, now.date).some(w => w.placeId === p.id && w.end > now.min);
    const text = week <= 0
      ? `📍 ${p.name}: Die Zeitfenster sind diese Woche voll.`
      : todayHas
        ? `📍 ${p.name}: heute noch ${fmtDuration(today)} frei im Zeitfenster, diese Woche noch ${fmtDuration(week)}.`
        : `📍 ${p.name}: diese Woche noch ${fmtDuration(week)} frei in Zeitfenstern.`;
    out.push({ level: 'info', text });
  }
  const items: { kind: SrcType; x: Goal | Task }[] = [
    ...data.goals.map(x => ({ kind: 'goal' as const, x })),
    ...plannable(data).filter(({ t }) => !t.done).map(({ t, type }) => ({ kind: type, x: t })),
  ];
  for (const { kind, x } of items) {
    const { preferred } = prefsOf(data, x);
    if (!preferred.length) continue;
    const outside = data.blocks.filter(b => b.weekStart === ws && isOf(b, kind, x.id) && b.status === 'planned' && b.date >= now.date
      && !(b.placeId && preferred.includes(b.placeId)));
    if (!outside.length) continue;
    const names = preferred.map(id => placeById(data, id)!.name).join(', ');
    const n = outside.length === 1 ? '1 Block' : `${outside.length} Blöcke`;
    out.push(preferred.some(hasWindow)
      ? { level: 'info', text: `„${x.title}“: ${n} außerhalb des bevorzugten Orts geplant, weil die Zeitfenster dort voll sind (${names}).` }
      : { level: 'info', text: `„${x.title}“: kein passendes Zeitfenster mehr diese Woche (${names}) – ${n} anderswo geplant.` });
  }
  return out;
}
