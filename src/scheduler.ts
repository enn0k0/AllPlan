import { Absence, Block, Data, ExternalEvent, FixedEvent, Goal, ID, MissedMode, Pause, PlacePrefs, ProjectTask, RhythmSlot, Settings, Task, WINDOWS } from './types';
import { isWindow, placeById, prefsOf } from './places';
import { addDays, fmtDay, fmtDuration, minToHm, Now, uid, WEEKDAYS, weekdayOf, weekStartOf } from './time';
import { segmentOn } from './multiday';
import { occurrenceKey } from './spans';

type Iv = [number, number];

export const ceil15 = (m: number) => Math.ceil(m / 15) * 15;
/** Stunden-Ziele: bevorzugte Mindestlänge eines Blocks (weich; maxBlock hat Vorrang). */
export const PREFERRED_MIN = 60;
export const weekDays = (ws: string) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));
const minutes = (b: Block) => b.end - b.start;
/**
 * Minuten, die für das Wochenziel zählen: ohne `extra` (zusätzliche Fokuszeit, siehe Block.extra) – die kommt zum
 * Wochenziel hinzu, statt andere Blöcke des Ziels zu kürzen.
 */
const goalMinutes = (b: Block) => minutes(b) - Math.min(Math.max(0, b.extra ?? 0), minutes(b));
const counts = (b: Block) => b.status === 'done' || b.status === 'planned';
type SrcType = Block['source']['type'];
const isOf = (b: Block, type: SrcType, id: string) => b.source.type === type && b.source.id === id;

/**
 * Ziele, die der Planer einplant: alle außer Zielen „in der Fokuszeit“ (Goal.inFocus – ihre Zeit entsteht in der
 * Fokuszeit, siehe focus.ts). Reihenfolge: tägliche Routinen, andere Ziele, zuletzt die Fokuszeit (sie füllt, was
 * übrig bleibt).
 */
export function plannedGoals(d: Pick<Data, 'goals'>): Goal[] {
  const gs = d.goals.filter(g => !g.inFocus);
  return [...gs.filter(g => g.kind === 'daily' && !g.focusTime), ...gs.filter(g => g.kind !== 'daily' && !g.focusTime), ...gs.filter(g => g.focusTime)];
}

/** Feste Fokuszeit (FixedEvent mit kind 'focus'). */
export const isFocusEvent = (e: Pick<FixedEvent, 'kind'>) => e.kind === 'focus';

/** Ist das ein Block der Fokuszeit (Ziel mit focusTime)? */
export const isFocusBlock = (d: Pick<Data, 'goals'>, b: Block) => b.source.type === 'goal' && !!d.goals.find(g => g.id === b.source.id)?.focusTime;

/** Minuten fester Fokuszeiten (kind 'focus') in Woche ws (wöchentliche entfallen im Urlaub wie andere Termine). */
export function fixedFocusMinutes(data: Pick<Data, 'events' | 'absences'>, ws: string): number {
  let n = 0;
  for (const d of weekDays(ws)) for (const e of activeEvents({ ...data, external: [] }, d, { external: false })) if (isFocusEvent(e)) n += e.end - e.start;
  return n;
}

/** Gab es in [start, end) an diesem Tag eine Fokus-Einheit (siehe focus.ts)? */
export const sessionIn = (d: Pick<Data, 'focusSessions'>, date: string, start: number, end: number) =>
  (d.focusSessions ?? []).some(s => s.date === date && s.start < end && (s.end ?? s.start + 1) > start);

/** Quelle eines Blocks (Ziel; bei alten Blöcken auch Aufgabe oder Projektaufgabe). */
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

/** Pause der Woche ws („Woche pausieren“, siehe reset.ts). */
export function weekPause(data: Pick<Data, 'pauses'>, ws: string): Pause | undefined {
  return (data.pauses ?? []).find(p => p.kind === 'week' && p.date === ws);
}

/**
 * Pause, in die der Tag fällt: die Pause des Tags („Tag leeren“) bzw. der ganzen Woche. Der Planer legt dort nichts
 * hin (wie an einem freien Tag); anders als Urlaub kürzt sie keine Ziele.
 */
export function pauseOn(data: Pick<Data, 'pauses'>, date: string): Pause | undefined {
  return (data.pauses ?? []).find(p => p.kind === 'day' && p.date === date) ?? weekPause(data, weekStartOf(date));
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

/** Einstellung „Verpasstes“ (Settings.missedMode); fehlt bzw. unbekannt = 'catchup' (Nachholen). */
export const missedModeOf = (s?: Pick<Settings, 'missedMode'>): MissedMode =>
  s?.missedMode === 'gentle' || s?.missedMode === 'drop' ? s.missedMode : 'catchup';

/**
 * Ist heute für dieses Ziel nichts mehr nachzuholen? Bei „Nachholen“ (Standard): heute schon zweimal ein Block
 * verpasst (vorbei, nicht erledigt) – also auch der Ersatz für den ersten. Bei „Sanft nachholen“ und „Verfällt“
 * schon nach dem ersten: Es gibt keinen Ersatz am selben Tag (er wäre ein zweiter Block des Ziels an diesem Tag).
 * Dann plant der Planer das Ziel heute nicht noch einmal ein (siehe planCore), sondern erst an den folgenden Tagen.
 */
export const missedToday = (d: Pick<Data, 'blocks' | 'goals' | 'focusSessions'> & { settings?: Pick<Settings, 'missedMode'> }, goalId: ID, now: Now) =>
  d.blocks.filter(b => b.date === now.date && isOf(b, 'goal', goalId) && (b.status === 'missed'
    // vorbei, aber noch nicht markiert (wird beim Planen verpasst; Fokusblöcke mit Fokus-Einheiten erledigt)
    || (b.status === 'planned' && b.end <= now.min && !(isFocusBlock(d, b) && sessionIn(d, b.date, b.start, b.end))))).length
    >= (missedModeOf(d.settings) === 'catchup' ? 2 : 1);

/**
 * Verpasste Zeit eines Ziels in Woche ws (Stunden bei 'hours', Anzahl bei 'sessions'; tägliche Routinen 0 – ein
 * verpasster Tag ist ohnehin vorbei). Verpasstes an pausierten Tagen zählt nicht (der Tag ist bewusst frei, seine
 * Zeit wandert wie bei jeder Pause auf die anderen Tage). Grundlage für „Sanft nachholen“ und „Verfällt“.
 */
export function missedAmount(data: Pick<Data, 'blocks' | 'pauses'>, g: Goal, ws: string, blocks: Block[] = data.blocks): number {
  if (g.kind === 'daily') return 0;
  let n = 0;
  for (const b of blocks)
    if (b.weekStart === ws && b.status === 'missed' && isOf(b, 'goal', g.id) && !pauseOn(data, b.date)) n += g.kind === 'hours' ? goalMinutes(b) / 60 : 1;
  return n;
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
 * Ziel dieser Woche: das Grundziel, bei Abwesenheiten anteilig gekürzt (siehe weekBase); ist die ganze Woche
 * abwesend, ist das Ziel 0. Das frühere „Verpasstes übertragen“ (Goal.carryOver) entfällt und wird ignoriert.
 */
export function effectiveTarget(data: Data, g: Goal, ws: string): number {
  // Fokuszeit: feste Fokuszeiten der Woche zählen mit, der Planer legt nur den Rest (auf 15 min genau)
  if (g.focusTime) return Math.max(0, Math.round((weekBase(data, g, ws) * 60 - fixedFocusMinutes(data, ws)) / 15) / 4);
  return weekBase(data, g, ws);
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

// --- Fester Rhythmus (Goal.rhythm) ---

/** Kann ein Ziel „Fester Rhythmus“ haben? Nur Ziele mit eigenen Blöcken (nicht die Fokuszeit, ein Pool, und nicht „in der Fokuszeit“). */
export const rhythmCapable = (g: Goal) => !g.focusTime && !g.inFocus;

/** Ist „Fester Rhythmus“ für das Ziel eingeschaltet (und möglich)? */
export const rhythmOn = (g: Goal) => g.rhythm?.on === true && rhythmCapable(g);

/**
 * Muss der Planer die Plätze (neu) wählen? Ja, wenn noch keine gespeichert sind oder sich die Einstellungen des Ziels
 * seit der Wahl bzw. der letzten Bearbeitung der Plätze geändert haben (Fingerabdruck, siehe goalSig).
 */
export const rhythmNeedsPick = (g: Goal) => rhythmOn(g) && (!Array.isArray(g.rhythm!.slots) || g.rhythm!.sig !== goalSig(g));

/** Die maßgeblichen Plätze eines Ziels mit aktivem Rhythmus; null = kein Rhythmus bzw. Wahl steht noch aus. */
export function rhythmSlots(g: Goal): RhythmSlot[] | null {
  return rhythmOn(g) && !rhythmNeedsPick(g) ? g.rhythm!.slots! : null;
}

/** Plätze nach Wochentag und Beginn. */
export const sortSlots = (xs: RhythmSlot[]) => [...xs].sort((a, b) => a.weekday - b.weekday || a.start - b.start || a.end - b.end);

/**
 * Wählt die Plätze der Ziele mit „Fester Rhythmus“, die noch keine (gültigen) haben, und speichert sie am Ziel.
 * Gewählt wird in einer „typischen Woche“ (Tage der Woche ws, alle als Zukunft): nur wöchentliche Termine (ohne
 * Ausnahmen), wöchentliche Zeitfenster und Apple-Serien (Termine, deren UID an mehreren Tagen vorkommt), keine
 * einmaligen Termine, kein Urlaub, keine Pausen. Plätze anderer Rhythmus-Ziele gelten als belegt, andere Ziele nicht
 * (Rhythmus-Blöcke werden zuerst gelegt). Die Ziele werden dabei ganz normal verteilt (planWeek) – Vorlieben,
 * Tageszeit, Orte, Regeln gelten wie immer. Ergebnis ist auf allen Geräten gleich (feste ids `<Wochentag>-<Beginn>`).
 */
export function pickRhythm(d: Data, ws: string): Data {
  const goals = plannedGoals(d);
  const need = goals.filter(rhythmNeedsPick);
  if (!need.length) return d;
  const events: FixedEvent[] = d.events.filter(e => !e.date).map(e => ({ ...e, skipDates: undefined, overrides: undefined }));
  const series = new Map<string, ExternalEvent[]>();
  for (const x of d.external ?? []) if (!x.allDay) series.set(x.uid, [...(series.get(x.uid) ?? []), x]);
  for (const [u, xs] of series) {
    if (new Set(xs.map(x => x.date)).size < 2) continue;
    const seen = new Set<string>();
    for (const x of xs) {
      const k = `${weekdayOf(x.date)}|${x.start}|${x.end}`;
      if (seen.has(k)) continue;
      seen.add(k);
      events.push({ id: `rhythm-ext:${u}:${k}`, title: x.title, start: x.start, end: Math.max(x.start, x.end), weekdays: [weekdayOf(x.date)] });
    }
  }
  for (const g of goals) for (const sl of rhythmSlots(g) ?? []) events.push({ id: `rhythm:${g.id}:${sl.id}`, title: g.title, start: sl.start, end: sl.end, weekdays: [sl.weekday] });
  const typical: Data = {
    ...d, events, external: [], absences: [], pauses: [], blocks: [], focusSessions: [],
    goals: need.map(g => ({ ...g, rhythm: undefined })),
  };
  const blocks = planWeek(typical, ws, { date: addDays(ws, -1), min: 0 });
  const picked = new Map<ID, RhythmSlot[]>();
  for (const g of need) {
    const ids = new Set<string>();
    picked.set(g.id, blocks.filter(b => b.status === 'planned' && isOf(b, 'goal', g.id)).sort(byTime).map(b => {
      const wd = weekdayOf(b.date);
      let id = `${wd}-${b.start}`;
      while (ids.has(id)) id += '+';
      ids.add(id);
      return { id, weekday: wd, start: b.start, end: b.end };
    }));
  }
  return { ...d, goals: d.goals.map(g => (picked.has(g.id) ? { ...g, rhythm: { on: true, slots: picked.get(g.id)!, sig: goalSig(g) } } : g)) };
}

/** Datum eines Platzes in Woche ws. */
export const slotDate = (ws: string, s: Pick<RhythmSlot, 'weekday'>) => addDays(ws, s.weekday);

/**
 * Plätze eines Rhythmus-Ziels, die in Woche ws (ab jetzt) ausfallen – und warum: Kein Block des Ziels stammt aus dem
 * Platz (Block.slot) bzw. liegt an dem Tag (Blöcke ohne Platz, z. B. von Hand angelegt). Vergangene Plätze, Plätze
 * an pausierten Tagen (bewusst frei) und heute schon vorbei gegangene zählen nicht.
 */
export function rhythmSkips(data: Data, ws: string, now: Now): { goal: Goal; slot: RhythmSlot; why: string }[] {
  const out: { goal: Goal; slot: RhythmSlot; why: string }[] = [];
  if (weekPause(data, ws)) return out;
  const wb = data.blocks.filter(b => b.weekStart === ws);
  for (const g of plannedGoals(data)) {
    const slots = rhythmSlots(g);
    if (!slots) continue;
    const mine = wb.filter(b => isOf(b, 'goal', g.id));
    const taken = new Set(mine.map(b => b.slot).filter(Boolean));
    const loose = mine.filter(b => !b.slot || !slots.some(s => s.id === b.slot));
    for (const s of sortSlots(slots)) {
      const d = slotDate(ws, s);
      if (taken.has(s.id) || d < now.date || (d === now.date && s.start < now.min) || pauseOn(data, d)) continue;
      const i = loose.findIndex(b => b.date === d);
      if (i >= 0) { loose.splice(i, 1); continue; }
      const why = absenceOn(data, d) ? 'Urlaub' : (data.settings.freeDays ?? []).includes(s.weekday) ? 'freier Tag'
        : activeEvents(data, d).some(e => { const sp = eventSpan(e); return sp.start - data.settings.buffer < s.end && s.start < sp.end + data.settings.buffer; }) ? 'Termin'
          : 'kein Platz';
      out.push({ goal: g, slot: s, why });
    }
  }
  return out;
}

/** Titel eines Blocks; (alte) Projektaufgaben als „Projekt: Aufgabe“ (wie in Apple Kalender, siehe server/src/ics/generate.ts). */
export function titleOf(d: Data, b: Block) {
  const src = blockSource(d, b);
  if (!src) return '(gelöscht)';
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
 *  - 'keep': wie 'all', aber ein Ziel mit gültigen Blöcken bleibt auch liegen, wenn sie zusammen zu wenig oder zu
 *    viel sind (fehlt etwas, ergänzt placeGoal, was noch Platz hat) – nur, wenn 'all' nichts Besseres findet (planWeek),
 *  - 'today': nur die heutigen Blöcke (alles andere neu),
 *  - 'none': nichts (alles neu wie früher).
 */
type Carry = 'all' | 'keep' | 'today' | 'none';

/**
 * Plant eine Woche neu. Erledigte, verschobene, fixierte und bereits begonnene Blöcke bleiben erhalten,
 * vergangene geplante Blöcke werden als „verpasst“ markiert (Fokusblöcke mit Fokus-Einheiten darin als erledigt),
 * alles andere wird in freie Zeit gelegt. Geplant werden nur Ziele (inkl. der Fokuszeit, siehe plannedGoals);
 * Aufgaben und Projektaufgaben stehen in der Fokus-Liste (focus.ts) und bekommen keine eigenen Blöcke mehr.
 *
 * Stabilität: Der bisherige Plan bleibt so weit wie möglich liegen (kein Umräumen ohne Grund):
 *  - Ziele, deren Blöcke noch gültig sind und genau den Bedarf decken, bleiben unverändert.
 *  - Kollidiert ein Block (neuer/verschobener Termin, Apple-Termin, darüber gezogener Block, Urlaub …), wird nur er
 *    neu eingeplant; die übrigen Blöcke dieses Ziels bleiben.
 *  - Ändert sich der Bedarf (Block gekürzt/verlängert/hinzugefügt/entfernt/verpasst, Ziel geändert) oder passt die
 *    Verteilung nicht mehr (Regeln, Tageszeit, Ort), wird dieses Ziel neu verteilt – außer heute: Liegt heute
 *    schon ein Block des Ziels (geplant, fixiert oder erledigt), bleibt der heutige Tag, wie er ist, und neu verteilt
 *    wird auf die folgenden Tage.
 * Bleibt so etwas ungeplant, was ein Neuplanen von Grund auf unterbrächte, wird das genommen ('today', dann 'none');
 * bei Gleichstand gewinnt der stabilere Plan.
 */
export function planWeek(data: Data, ws: string, now: Now): Block[] {
  let best = planCore(data, ws, now, 'all');
  // Passt nicht alles (short) bzw. ist ein Ziel überplant (over: ein Rest unter dem Mindestblock wurde auf einen
  // ganzen Mindestblock aufgerundet), bleibt der bisherige Plan liegen ('keep'), wenn Neuverteilen nicht besser ist –
  // sonst würde er bei jedem Durchlauf anders, aber nicht besser verteilt.
  if (best.short > 0 || best.over > 0) {
    const keep = planCore(data, ws, now, 'keep');
    if (keep.short < best.short || (keep.short === best.short && keep.over <= best.over)) best = keep;
  }
  for (const mode of ['today', 'none'] as const) {
    if (best.short === 0) break;
    const r = planCore(data, ws, now, mode);
    if (r.short < best.short) best = r;
  }
  return best.blocks;
}

function planCore(data: Data, ws: string, now: Now, mode: Carry): { blocks: Block[]; short: number; over: number } {
  const { settings: st } = data;
  const allGoals = plannedGoals(data);
  // Ziele mit „Fester Rhythmus“ (und gespeicherten Plätzen) legt der Planer zuerst aus ihren Plätzen (siehe unten);
  // alle übrigen Schritte (Übernehmen, Verteilen, Verpasstes, Fehlbetrag) betreffen nur die anderen Ziele.
  const rhythmic = allGoals.filter(g => rhythmSlots(g));
  const rh = new Set(rhythmic.map(g => g.id));
  const goals = allGoals.filter(g => !rh.has(g.id));
  const planned = new Set(allGoals.map(g => g.id));
  const freeDays = st.freeDays ?? [];
  const days = weekDays(ws);
  const buf = st.buffer;
  const past = (date: string, m: number) => date < now.date || (date === now.date && m <= now.min);

  const kept: Block[] = [];
  // Verworfene geplante Blöcke: ihre ids werden für neue Blöcke desselben Ziels wiederverwendet (siehe assignIds).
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
  for (const b of data.blocks) {
    if (b.weekStart !== ws || !sourceExists(data, b) || twin.has(b.id)) continue;
    if (b.status !== 'planned') kept.push(b);
    // Vorbei: verpasst – ein Fokusblock, in dem gearbeitet wurde (Fokus-Einheiten), gilt als erledigt
    else if (past(b.date, b.end)) kept.push({ ...b, status: isFocusBlock(data, b) && sessionIn(data, b.date, b.start, b.end) ? 'done' : 'missed' });
    else if (b.locked || past(b.date, b.start)) kept.push(b);
    // Nicht fixierte künftige Blöcke von Aufgaben (bis v3) bzw. von Zielen „in der Fokuszeit“ entfallen
    else if (b.source.type === 'goal' && planned.has(b.source.id)) discarded.push(b);
  }
  const out = [...kept];

  const free: Record<string, Iv[]> = {};
  const load: Record<string, number> = {};
  // Freie Zeit des ganzen Tages (heute auch vor „jetzt“): nur für die Nachhol-Kapazität bei „Sanft nachholen“
  // (siehe catchRoom) – sie soll sich nicht im Laufe des Tages ändern, sonst verteilte der Planer ohne Anlass neu.
  const whole: Record<string, Iv[]> = {};
  for (const d of days) {
    const lo = d === now.date ? Math.max(st.dayStart, ceil15(now.min)) : st.dayStart;
    // Freie Tage, Abwesenheiten und Pausen: keine neuen Ziele (behaltene Blöcke und Termine bleiben unberührt).
    const off = freeDays.includes(weekdayOf(d)) || !!absenceOn(data, d) || !!pauseOn(data, d);
    let iv: Iv[] = d < now.date || lo >= st.dayEnd || off ? [] : [[lo, st.dayEnd]];
    let all: Iv[] = d < now.date || off ? [] : [[st.dayStart, st.dayEnd]];
    for (const e of activeEvents(data, d)) {
      const sp = eventSpan(e); // Fahrtzeit gilt als belegt, Puffer kommt hinzu
      iv = subtract(iv, sp.start - buf, sp.end + buf);
      all = subtract(all, sp.start - buf, sp.end + buf);
    }
    for (const b of kept) if (b.date === d && b.status !== 'missed') {
      iv = subtract(iv, b.start - buf, b.end + buf);
      all = subtract(all, b.start - buf, b.end + buf);
    }
    free[d] = iv;
    whole[d] = all;
    load[d] = kept.filter(b => b.date === d && counts(b)).reduce((s, b) => s + minutes(b), 0);
  }

  // --- Fester Rhythmus (Goal.rhythm): Blöcke aus den festen Plätzen, vor allen anderen Zielen ---
  // Je Platz ein Block am selben Wochentag zur selben Uhrzeit. Ist der Platz belegt (Termin, Apple-Termin, behaltener
  // Block, Tageslimit), kommt der Block auf die nächstgelegene freie Zeit DESSELBEN Tages (gleich lang, sonst kürzer bis
  // zum Mindestblock); passt nichts, fällt er diese Woche aus (rhythmSkips) – nie auf einen anderen Tag. Freie Tage,
  // Urlaub und Pausen: fällt aus. Behaltene Blöcke (erledigt, verpasst, ausgelassen, verschoben/fixiert, begonnen)
  // verbrauchen ihren Platz: Verpasstes verfällt also immer, unabhängig von „Verpasstes“. Das Ergebnis hängt nur von
  // Plätzen, Terminen und behaltenen Blöcken ab – das Neuplanen alle 30 s bewegt Rhythmus-Blöcke nicht.
  const usedPrev = new Set<ID>();
  /** Beginn/Ende für Platz s an Tag d (nächstgelegene freie Zeit am selben Tag) oder null. */
  const rhythmFit = (d: string, s: RhythmSlot, g: Goal): Iv | null => {
    const dur = s.end - s.start;
    if (dur <= 0) return null;
    const minLen = Math.min(dur, g.kind === 'hours' ? Math.max(15, Math.round(g.sessionMinutes) || 15) : g.sessionMinutes);
    // Planungsfenster bzw. früheste/späteste Uhrzeit – ein von Hand gesetzter Platz außerhalb davon gilt trotzdem
    const lo = Math.min(s.start, Math.max(st.dayStart, g.earliest ?? 0));
    const hi = Math.max(s.end, Math.min(st.dayEnd, g.latest ?? 24 * 60));
    let ivs: Iv[] = [[d === now.date ? Math.max(lo, now.min) : lo, hi]];
    for (const e of activeEvents(data, d)) { const sp = eventSpan(e); ivs = subtract(ivs, sp.start - buf, sp.end + buf); }
    for (const b of out) if (b.date === d && b.status !== 'missed') ivs = subtract(ivs, b.start - buf, b.end + buf);
    const room = st.maxPerDay - load[d];
    if (dur <= room && ivs.some(([a, z]) => a <= s.start && s.end <= z)) return [s.start, s.end];
    for (let L = Math.min(dur, room); L >= minLen; L = L % 15 ? L - (L % 15) : L - 15) {
      let best: number | null = null;
      for (const [a0, z] of ivs) {
        const a = ceil15(a0), last = Math.floor((z - L) / 15) * 15;
        let c: number;
        if (s.start >= a0 && s.start + L <= z) c = s.start;
        else if (last < a) continue;
        else c = s.start < a ? a : last;
        if (best === null || Math.abs(c - s.start) < Math.abs(best - s.start)) best = c;
      }
      if (best !== null) return [best, best + L];
    }
    return null;
  };
  for (const g of rhythmic) {
    const slots = sortSlots(rhythmSlots(g)!);
    const mine = kept.filter(b => isOf(b, 'goal', g.id));
    const consumed = new Set<ID>();
    const loose: Block[] = [];
    for (const b of mine) {
      if (b.slot && slots.some(s => s.id === b.slot) && !consumed.has(b.slot)) consumed.add(b.slot);
      else loose.push(b);
    }
    // Blöcke ohne (gültigen) Platz verbrauchen den nächstgelegenen freien Platz ihres Tages
    for (const b of loose) {
      const c = slots.filter(s => !consumed.has(s.id) && slotDate(ws, s) === b.date)
        .sort((x, y) => Math.abs(x.start - b.start) - Math.abs(y.start - b.start))[0];
      if (c) consumed.add(c.id);
    }
    for (const s of slots) {
      if (consumed.has(s.id) || !(s.weekday >= 0 && s.weekday <= 6)) continue;
      const d = slotDate(ws, s);
      if (d < now.date || freeDays.includes(s.weekday) || absenceOn(data, d) || pauseOn(data, d)) continue;
      const prev = discarded.find(b => isOf(b, 'goal', g.id) && b.slot === s.id && !usedPrev.has(b.id));
      // Platz heute schon vorbei (z. B. Rhythmus erst danach eingeschaltet): nicht nachholen. Ein wegen eines Termins
      // auf später verlegter Block (prev) bleibt dagegen.
      if (d === now.date && s.start < now.min && !prev) continue;
      const at = rhythmFit(d, s, g);
      if (!at) continue;
      const b: Block = { id: '', weekStart: ws, date: d, start: at[0], end: at[1], source: { type: 'goal', id: g.id }, status: 'planned', slot: s.id };
      if (prev) {
        usedPrev.add(prev.id);
        b.id = prev.id;
        for (const f of ['location', 'notes', 'url', 'alarms'] as const) if (prev[f] !== undefined) (b as Block)[f] = prev[f] as never;
      }
      free[d] = subtract(free[d], b.start - buf, b.end + buf);
      whole[d] = subtract(whole[d], b.start - buf, b.end + buf);
      load[d] += minutes(b);
      out.push(b);
    }
  }

  // --- Orte & Zeitfenster ---
  // Zeitfenster (FixedEvents mit kind 'window') belegen keine Zeit; sie steuern nur, WO in der freien Zeit geplant wird.
  // `zone` gilt für das gerade eingeplante Ziel (siehe die Durchgänge unten):
  //  - avoid: Fenster ausgeschlossener Orte sind für dieses Ziel tabu (hart, nur innerhalb dieser Fenster),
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

  // Bisherige Anfangszeiten des gerade eingeplanten Ziels je Tag: Passt ein Block dort noch, bleibt er auf seiner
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
  /** Größte Länge in [lo, hi] (Schritte von 15 min abwärts ab hi), die an Tag d in win/hard passt; null, wenn keine. */
  const fitLen = (d: string, lo: number, hi: number, win: Iv | null, hard: Iv | null = null): number | null => {
    for (let L = hi; L >= lo; L = L % 15 ? L - (L % 15) : L - 15) if (slot(d, L, win, hard) !== null) return L;
    return null;
  };
  const put = (d: string, start: number, dur: number, source: Block['source']) => {
    free[d] = subtract(free[d], start - buf, start + dur + buf);
    load[d] += dur;
    out.push({ id: '', weekStart: ws, date: d, start, end: start + dur, source, status: 'planned' }); // id: siehe assignIds
  };
  const idx = (d: string) => days.indexOf(d);

  // --- Regeln je Ziel (für das Einplanen und für die Prüfung bisheriger Blöcke) ---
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
    // „Sanft nachholen“ mit Nachholen in dieser Woche: höchstens ein Block des Ziels pro Tag (siehe oneADay)
    const perDay = g.kind === 'hours' && !oneADay.has(g.id) ? Math.max(1, g.maxPerDay ?? Infinity) : 1;
    const allowed = days.filter(d => goalDays(g, freeDays).includes(weekdayOf(d)));
    // Blöcke dieses Ziels aus angrenzenden Wochen zählen für noConsecutive mit.
    const outside = data.blocks.filter(b => b.weekStart !== ws && isOf(b, 'goal', g.id) && counts(b)).map(b => b.date);
    return { win, hard, wins, minB, maxB, perDay, allowed, outside };
  };
  const sum = (bs: Block[]) => bs.reduce((s, b) => s + minutes(b), 0);
  const goalHave = (g: Goal) => out.filter(b => isOf(b, 'goal', g.id) && counts(b));
  /**
   * Tägliche Routine: Tage ab heute, an denen eine Einheit fehlt (heute nicht mehr, wenn heute zweimal verpasst – bei
   * „Sanft nachholen“/„Verfällt“ schon nach dem ersten Mal, siehe missedToday).
   */
  const lostToday = new Set(goals.filter(g => missedToday(data, g.id, now)).map(g => g.id));
  const dailyOpen = (g: Goal, allowed: string[]) => allowed.filter(d => d >= now.date && free[d].length > 0
    && !(d === now.date && lostToday.has(g.id))
    && !out.some(b => b.date === d && isOf(b, 'goal', g.id) && counts(b))).length;

  // --- Verpasstes (Settings.missedMode): Bedarf der Woche für die Planung ---
  // Grundlage ist das Ziel der Woche (effectiveTarget). Fortschritt und Statistik zählen Verpasstes weiter als nicht
  // erledigt; nur die Planung (und damit die Warnungen im Assistenten, siehe analyze) sieht den verringerten Bedarf.
  //  - 'catchup': unverändert – Verpasstes wird in der restlichen Woche neu eingeplant.
  //  - 'drop': der Bedarf sinkt um die verpasste Zeit (als wäre sie verbraucht).
  //  - 'gentle': Nachgeholt wird nur, was mit höchstens einem Block des Ziels je Tag (≤ längster Block, Tageslimit,
  //    früheste/späteste Uhrzeit) an den restlichen Tagen ohne eigenen Block (erledigt, verpasst, fixiert …) Platz
  //    hat: Bedarf ab jetzt = min(offen, max(Grundbedarf ohne das Verpasste, Kapazität dieser Tage)). Der Rest wird
  //    für diese Woche losgelassen. Wird nachgeholt, gilt für das Ziel diese Woche höchstens ein Block pro Tag
  //    (oneADay) – auch für die nicht nachgeholten Blöcke, die dann ebenfalls je Tag einzeln Platz haben.
  //    Das Nachholen ist „nach Kräften“ (flex): Die Kapazität ist eine Schätzung ohne die anderen Ziele. Was davon am
  //    Ende doch nicht passt, zählt nicht als Fehlbetrag (kein Umräumen deswegen, siehe short) und ein bisheriger Plan
  //    des Ziels, der zwischen Grundbedarf und vollem Bedarf liegt, bleibt liegen (siehe carry); der Assistent
  //    meldet es als losgelassen (siehe analyze).
  // Die Kapazität hängt nur von Terminen, behaltenen Blöcken und dem Tag ab, nicht vom bisherigen Plan des Ziels
  // oder der Uhrzeit (siehe whole) – so bleibt der Plan stabil.
  const mmode = missedModeOf(st);
  const oneADay = new Set<ID>();
  const flex = new Map<ID, number>();
  const planTarget = new Map<ID, number>();
  /** Nachhol-Kapazität (Minuten bzw. Einheiten) für „Sanft nachholen“: je freiem Tag ohne Block des Ziels ein Block. */
  const catchRoom = (g: Goal, mine: Block[]) => {
    const R = goalRules(g);
    const busy = new Set(mine.map(b => b.date));
    let room = 0;
    for (const d of R.allowed) {
      if (d < now.date || busy.has(d) || !free[d].length || (d === now.date && lostToday.has(g.id))) continue;
      let best = 0;
      for (const [a0, b0] of whole[d]) {
        const a = ceil15(R.hard ? Math.max(a0, R.hard[0]) : a0), b = R.hard ? Math.min(b0, R.hard[1]) : b0;
        best = Math.max(best, b - a);
      }
      const len = Math.min(best, R.maxB, st.maxPerDay - load[d]);
      if (len >= R.minB) room += g.kind === 'hours' ? len - (len % 15) : 1;
    }
    return room;
  };
  for (const g of goals) {
    const t = effectiveTarget(data, g, ws);
    planTarget.set(g.id, t);
    if (mmode === 'catchup' || g.kind === 'daily') continue;
    const mine = kept.filter(b => isOf(b, 'goal', g.id));
    const hrs = g.kind === 'hours';
    const missed = Math.round(missedAmount(data, g, ws, mine) * (hrs ? 60 : 1));
    if (missed <= 0) continue;
    const T = hrs ? Math.round(t * 60) : t;
    const open = Math.max(0, T - mine.filter(counts).reduce((s, b) => s + (hrs ? goalMinutes(b) : 1), 0));
    const base = Math.max(0, open - missed);
    let rest = base;
    if (mmode === 'gentle') {
      rest = Math.min(open, Math.max(base, catchRoom(g, mine)));
      if (rest > base) { oneADay.add(g.id); flex.set(g.id, rest - base); }
    }
    planTarget.set(g.id, (T - (open - rest)) / (hrs ? 60 : 1));
  }
  /** Ziel der Woche für die Planung (effectiveTarget, bei „Sanft nachholen“/„Verfällt“ ggf. verringert). */
  const targetOf = (g: Goal) => planTarget.get(g.id) ?? effectiveTarget(data, g, ws);

  const prevOf = new Map<ID, Block[]>();
  for (const b of discarded) prevOf.set(b.source.id, [...(prevOf.get(b.source.id) ?? []), b]);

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
   * Prüft die bisherigen Blöcke eines Ziels und übernimmt sie, soweit möglich:
   *  'stable' alle, 'repair' alle ohne Kollision (kollidierte werden neu eingeplant), sonst nur die heutigen.
   */
  const noPrev = new Set<ID>();
  const carry = (g: Goal) => {
    const cs = prevOf.get(g.id) ?? [];
    if (!cs.length) return;
    const snapF = { ...free }, snapL = { ...load }, n0 = out.length;
    const restore = () => { Object.assign(free, snapF); Object.assign(load, snapL); out.length = n0; };
    let rule = false, soft = false;
    const R = goalRules(g);
    const target = targetOf(g);
    const have = goalHave(g);
    const dates = (taken: Block[]) => new Set([...have, ...taken].map(b => b.date).concat(R.outside));
    // Rest eines Stunden-Zielblocks, dessen erster Teil schon läuft bzw. erledigt ist (z. B. geteilt): gehört zu diesem
    // Block (darf kürzer als der Mindestblock sein und zählt nicht als weiterer Block am Tag).
    const cont = (b: Block) => g.kind === 'hours' && have.some(x => x.date === b.date && x.end === b.start);
    /** Harte Regeln je Block (ohne Kollision); `taken` = bereits übernommene/behaltene Blöcke dieses Ziels. */
    const hardOk = (b: Block, taken: Block[]) => {
      const len = minutes(b);
      const sameDay = [...have, ...taken].filter(x => x.date === b.date).length;
      const ds = dates(taken);
      const c = cont(b);
      return R.allowed.includes(b.date) && inIv(b, R.hard) && !hitsExcluded(b, g)
        && (g.kind === 'hours' ? (c || len >= R.minB) && len <= R.maxB : len === g.sessionMinutes)
        && (c || sameDay < R.perDay)
        && !(g.noConsecutive && (ds.has(addDays(b.date, -1)) || ds.has(addDays(b.date, 1))));
    };
    // Stunden-Ziel ohne „Blöcke pro Tag“: zwei Blöcke an einem Tag nur, wenn der Planer es so wollte – d. h. wenn ab
    // heute kein erlaubter Tag ohne Block dieses Ziels mehr Platz für einen Mindestblock hat (in der Tageszeit des
    // Blocks; sonst würde der Planer seinen eigenen Plan beim nächsten Durchlauf verwerfen und anders verteilen).
    const fresh = (w: Iv | null, taken: Block[]) => R.allowed.some(d => d >= now.date
      && ![...have, ...taken, ...cs].some(x => x.date === d) && slot(d, R.minB, w, R.hard) !== null);
    const freshDay = (b: Block, taken: Block[]) => (inIv(b, R.wins[0]) ? fresh(R.wins[0], taken) : R.wins.some(w => fresh(w, taken)));
    // Außerhalb der Tageszeit (window) nur, wenn sie an keinem passenden Tag mehr Platz hat (wie beim Einplanen)
    const others = (b: Block, taken: Block[]) => [...have, ...taken, ...cs].filter(x => x !== b && x.id !== b.id);
    const windowMiss = (b: Block, taken: Block[]) => !inIv(b, R.wins[0]) && R.allowed.some(d => {
      if (d < now.date) return false;
      const o = others(b, taken);
      if (d !== b.date && o.some(x => x.date === d)) return false;
      if (g.noConsecutive && o.some(x => x.date === addDays(d, -1) || x.date === addDays(d, 1))) return false;
      return slot(d, minutes(b), R.wins[0], R.hard) !== null;
    });
    const softOk = (b: Block, taken: Block[]) => !windowMiss(b, taken)
      && !(g.kind === 'hours' && g.maxPerDay == null && !cont(b) && [...have, ...taken].some(x => x.date === b.date) && freshDay(b, taken))
      && !missesPreferred(b, g, R.allowed, R.minB, d => [...have, ...taken, ...cs].some(x => x.date === d));
    let need: number;
    /** Übernimmt einen Block im Rahmen des Bedarfs (ggf. gekürzt); null = passt nicht mehr in den Bedarf. */
    let take: (b: Block) => Block | null;
    let totalsOk: (taken: Block[]) => boolean;
    // „Sanft nachholen“: so viel des Bedarfs ist Nachholen nach Kräften (siehe flex) – weniger ist auch in Ordnung
    const fx = flex.get(g.id) ?? 0;
    if (g.kind === 'hours') {
      need = Math.round(target * 60) - have.reduce((s, b) => s + goalMinutes(b), 0);
      const n0 = need;
      totalsOk = taken => { const tot = sum(taken); return tot === n0 || (n0 > 0 && n0 < R.minB && taken.length === 1 && tot === R.minB) || (tot < n0 && tot >= n0 - fx); };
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
      totalsOk = taken => taken.length === n0 || (taken.length < n0 && taken.length >= n0 - fx);
      take = b => (need-- > 0 ? b : null);
    }

    // Einstellungen des Ziels geändert (Fingerabdruck an den Blöcken weicht ab, siehe goalSig): sofort neu verteilen,
    // auch wenn die Blöcke noch alle Regeln erfüllen (z. B. andere bevorzugte Tage). Blöcke ohne Fingerabdruck (vor
    // dessen Einführung geplant) gelten als passend.
    const sg = goalSig(g);
    if (cs.some(b => b.sig !== undefined && b.sig !== sg)) rule = true;
    // Mehr geplant als nötig (z. B. zwei Geräte haben unabhängig geplant und die Stände wurden zusammengeführt):
    // ohne Vorliebe für bisherige Uhrzeiten neu verteilen – so kommen alle Geräte zum selben Plan wie das erste.
    if (g.kind !== 'hours' ? cs.length > need : sum(cs) > need) noPrev.add(g.id);
    if ((mode === 'all' || mode === 'keep') && !rule) {
      const taken: Block[] = [];
      for (const b of cs) {
        if (!hardOk(b, taken)) { rule = true; continue; }
        if (!softOk(b, taken)) soft = true;
        if (!fitsFree(b)) continue; // kollidiert: wird neu eingeplant
        taken.push(b);
        reserve(b);
      }
      if (!rule && !soft && totalsOk(cs)) return; // unverändert bzw. nur kollidierte Blöcke neu
      // 'keep': alles gültig, nur zu wenig bzw. zu viel – liegen lassen, placeGoal ergänzt, was noch fehlt
      if (!rule && !soft && mode === 'keep') return;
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
  if (mode !== 'none') for (const g of goals) carry(g);

  // Heute schon ein Block des Ziels (geplant, fixiert, erledigt)? Dann bleibt heute, wie es ist: Neu verteilt wird auf
  // die folgenden Tage (heute nur, wenn sonst kein Tag mehr bleibt).
  // Heute schon zweimal ein Block des Ziels verpasst (auch der Ersatz)? Dann heute keinen neuen mehr (auch nicht am
  // letzten Tag): sonst käme bei offener App immer wieder ein neuer Block, der verfällt (jedes Mal „Block verpasst“).
  const noToday = new Set<ID>();
  for (const g of goals) {
    if (lostToday.has(g.id)) { noToday.add(g.id); continue; }
    if (!goalHave(g).some(b => b.date === now.date)) continue;
    if (goalRules(g).allowed.some(d => d > now.date && free[d].length > 0)) noToday.add(g.id);
  }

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
    const target = targetOf(g);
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
      // Ein Rest unter dem Mindestblock wird auf den Mindestblock aufgerundet (nie kürzere Blöcke).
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
      /**
       * Rest, für den kein eigener Block (mehr) passt: an die in diesem Durchlauf gelegten Blöcke des Ziels hinten
       * anhängen, soweit direkt danach frei ist (höchstens maxB, innerhalb Tageszeit, Zeitfenster und earliest/latest)
       * – statt ihn fallen zu lassen bzw. auf einen ganzen Mindestblock aufzurunden.
       */
      const prefPlaces = new Set(prefsOf(data, g).preferred);
      const topUp = (max: number) => {
        // nicht im 1. Durchgang (Zeitfenster bevorzugter Orte): der Rest gehört in den 2. Durchgang
        if (zone.only) return 0;
        let added = 0;
        for (const b of out) {
          if (added >= max) break;
          if (b.id !== '' || !isOf(b, 'goal', g.id) || b.status !== 'planned') continue;
          // Blöcke in Fenstern bevorzugter Orte behalten ihre Länge (gleichmäßig über die Fenster, siehe cap)
          if (winOn[b.date].some(x => prefPlaces.has(x.place) && x.start <= b.start && b.end <= x.end)) continue;
          let lim = Math.min(max - added, maxB - minutes(b), st.maxPerDay - load[b.date]);
          if (hard) lim = Math.min(lim, hard[1] - b.end);
          if (wins[0] && inIv(b, wins[0])) lim = Math.min(lim, wins[0][1] - b.end);
          const w = winOn[b.date].find(x => x.start <= b.start && b.end <= x.end);
          if (w) lim = Math.min(lim, w.end - b.end);
          const iv = free[b.date].find(([a, z]) => a <= b.end + buf && b.end + buf < z);
          if (iv) lim = Math.min(lim, iv[1] - b.end); // das Ende der freien Zeit enthält schon den Puffer zum Nächsten
          lim -= lim % 15;
          if (!iv || lim <= 0) continue;
          free[b.date] = subtract(free[b.date], b.end + buf, b.end + buf + lim);
          load[b.date] += lim;
          b.end += lim;
          added += lim;
        }
        return added;
      };
      while (rest >= 15) {
        if (rest < minB) {
          rest -= topUp(rest);
          if (rest < 15) break;
        }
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
        let n = Math.max(1, Math.min(D, Math.floor(rest / prefLen)), Math.ceil(rest / maxB));
        // In den Zeitfenstern bevorzugter Orte gibt es höchstens einen Block je Fenster-Tag: Was dort nicht hineinpasst,
        // kommt im 2. Durchgang woandershin – die Fenster-Blöcke deshalb nicht kürzer machen, als sie sein dürfen.
        if (freshOnly) n = Math.min(n, D);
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
          if (!d) continue;
          let at = { d, L: lenOn(d) };
          // Ohne „Blöcke pro Tag“: lieber ein kürzerer Block an einem Tag ohne Block dieses Ziels als ein zweiter an
          // einem Tag, der schon einen hat (gleichmäßig verteilen, nicht stapeln)
          if (g.maxPerDay == null && used.some(b => b.date === d))
            for (const c of cs) {
              if (used.some(b => b.date === c)) continue;
              const L = fitLen(c, lo, lenOn(c) - 15, w, hard);
              if (L !== null && (at.d === d || L > at.L)) at = { d: c, L };
            }
          put(at.d, slot(at.d, at.L, w, hard)!, at.L, { type: 'goal', id: g.id });
          placed = at.L;
          break;
        }
        if (!placed) {
          let best: { d: string; L: number; w: Iv | null } | null = null;
          for (const w of wins)
            for (const d of cs) {
              const L = fitLen(d, lo, lenOn(d) - 15, w, hard);
              if (L !== null && (!best || L > best.L)) best = { d, L, w };
            }
          if (!best) break;
          // Kein Rest unter dem Mindestblock übrig lassen (er würde später auf einen ganzen Mindestblock aufgerundet und
          // das Ziel überplanen): lieber kürzer, wenn der Rest als Mindestblock noch an einem anderen Tag Platz hat.
          const r = rest - best.L;
          if (r > 0 && r < minB && rest - minB >= lo) {
            const b0 = best;
            const other = cs.some(d => d !== b0.d && wins.some(w => slot(d, minB, w, hard) !== null));
            if (other) best = { ...b0, L: rest - minB };
          }
          put(best.d, slot(best.d, best.L, best.w, hard)!, best.L, { type: 'goal', id: g.id });
          placed = best.L;
        }
        rest -= placed;
      }
      if (rest >= 15) topUp(rest);
      return;
    }

    for (let i = 0; i < chunks.length; i++) {
      const dur = chunks[i];
      if (!tryPlace(order(mine(), chunks.length - i - 1), dur)) break;
    }
  };

  // Zwei Durchgänge:
  //  1. Ziele mit bevorzugten Orten zuerst NUR in die Zeitfenster dieser Orte – so viel, wie sie brauchen.
  //  2. Alle (der Rest der Bevorzugten wie Ziele ohne Ort) wie bisher in die freie Zeit; innerhalb eines Tages
  //     zuerst in Zeitfenster (nicht ausgeschlossener Orte), Fenster ausgeschlossener Orte nie.
  // Mehr als nötig wird nicht geplant – der Rest eines Fensters bleibt frei.
  for (const phase of anyWindow ? (['only', 'rest'] as const) : (['rest'] as const))
    for (const g of goals) {
      const { preferred, excluded } = prefsOf(data, g);
      if (phase === 'only' && !preferred.length) continue;
      zone = { avoid: new Set(excluded), only: phase === 'only' ? new Set(preferred) : undefined, prefer: phase === 'rest' };
      prevStarts = new Map();
      if (!noPrev.has(g.id)) for (const b of prevOf.get(g.id) ?? []) prevStarts.set(b.date, [...(prevStarts.get(b.date) ?? []), b.start]);
      placeGoal(g);
    }
  zone = {};
  prevStarts = new Map();

  // Was fehlt bzw. zu viel geplant ist (Minuten, Stunden-Ziele): Maß für den Vergleich der Varianten in planWeek.
  let short = 0, over = 0;
  for (const g of goals) {
    const have = goalHave(g);
    const diff = Math.round(targetOf(g) * 60) - have.reduce((s, b) => s + goalMinutes(b), 0);
    const fx = flex.get(g.id) ?? 0; // Nachholen nach Kräften zählt nicht als Fehlbetrag
    if (g.kind === 'hours') { short += Math.max(0, diff - fx); over += Math.max(0, -diff); }
    else if (g.kind === 'sessions') short += Math.max(0, targetOf(g) - have.length - fx) * g.sessionMinutes;
    else short += dailyOpen(g, goalRules(g).allowed) * g.sessionMinutes;
  }

  // ids übernommener Blöcke sind vergeben (ein gekürzter heutiger Block behält seine id)
  const carriedIds = new Set(out.filter(b => b.id).map(b => b.id));
  assignIds(out, discarded.filter(b => !carriedIds.has(b.id)));
  // Geplante Zielblöcke bekommen den Fingerabdruck der Einstellungen ihres Ziels (siehe goalSig).
  const sigs = new Map(allGoals.map(g => [g.id, goalSig(g)]));
  for (let i = 0; i < out.length; i++) {
    const b = out[i];
    if (b.status !== 'planned') continue;
    const sg = b.source.type === 'goal' ? sigs.get(b.source.id) : undefined;
    if (sg && b.sig !== sg) out[i] = { ...b, sig: sg };
    // Rhythmus ausgeschaltet: übernommene Blöcke verlieren den Verweis auf ihren Platz
    if (out[i].slot !== undefined && !(b.source.type === 'goal' && rh.has(b.source.id))) {
      const c = { ...out[i] };
      delete c.slot;
      out[i] = c;
    }
  }
  // Geplante Blöcke, die ganz in einem Zeitfenster liegen, bekommen dessen Ort (Anzeige und LOCATION in Apple).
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
  return { blocks: out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start), short, over };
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
export function replan(d0: Data, weeks: string[], now: Now): Data {
  const cur = weekStartOf(now.date);
  // „Fester Rhythmus“: fehlende Plätze zuerst wählen (einmalig, danach gelten sie für jede Woche)
  const d = pickRhythm(d0, cur);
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

/** Knopf an einem Hinweis (z. B. „Fokuszeit hinzufügen“): ändert die Daten (als Nutzeränderung). */
export interface IssueAction { label: string; apply: (d: Data, now: Now) => Data }

export interface Issue { level: 'error' | 'warn' | 'info'; text: string; actions?: IssueAction[] }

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
  const mode = missedModeOf(data.settings);
  /**
   * Was vom Ziel diese Woche noch fehlt (Ziel − erledigt − geplant) und wie viel davon losgelassen ist: Bei „Sanft
   * nachholen“ und „Verfällt“ ist ein Fehlbetrag bis zur verpassten Zeit gewollt (nicht nachgeholt) – er ist
   * „losgelassen“ und keine Warnung wert; gewarnt wird nur, wenn darüber hinaus etwas fehlt.
   */
  const gap = (g: Goal) => {
    const raw = goalMissing(data, g, ws, wb, now);
    const gone = mode === 'catchup' ? 0 : Math.min(missedAmount(data, g, ws), Math.max(0, raw));
    return { missing: raw - gone, gone };
  };
  const missingOf = (g: Goal) => gap(g).missing;
  const amount = (g: Goal, n: number) => (g.kind !== 'hours' ? `${Math.round(n * 100) / 100}× ` : fmtDuration(Math.round(n * 60)) + ' ');
  // Pausierte Woche: bewusst leer – keine Warnungen zu offenen Zielen, keine Hinweise zu Zeitfenstern
  const paused = !!weekPause(data, ws);
  const letGo: Issue[] = [];
  if (current && !paused) {
    for (const g of plannedGoals(data)) {
      // Fester Rhythmus: kein Fehlbetrag – ausgefallene Plätze nennt eine ruhige Zeile (rhythmSkips)
      if (rhythmSlots(g)) continue;
      const { missing, gone } = gap(g);
      if (missing > 0.01)
        issues.push({
          level: 'warn',
          text: `„${g.title}“: ${amount(g, missing)}passen diese Woche nicht mehr in den Plan.`,
        });
      // „Sanft nachholen“: eine ruhige Zeile je Ziel (bei „Verfällt“ sagt das die Zeile „Verpasst“)
      if (mode === 'gentle' && gone > 0.01) letGo.push({ level: 'info', text: `„${g.title}“: ${amount(g, gone)}diese Woche losgelassen (verpasst).` });
    }
  }

  if (ws >= weekStartOf(now.date) && !paused) {
    for (const x of rhythmSkips(data, ws, now))
      issues.push({ level: 'info', text: `${x.goal.title}: ${WEEKDAYS[x.slot.weekday]}-Platz fällt diese Woche aus (${x.why}).` });
    issues.push(...placeHints(data, ws, now));
  }
  issues.push(...letGo);

  // Verpasste Blöcke: eine Zeile je Ziel/Aufgabe (statt je Block), mit dem tatsächlichen Ergebnis des Neuplanens
  const missed = new Map<string, Block[]>();
  // Pausierte Tage: nicht als „Verpasst“ melden (der Tag ist bewusst frei)
  for (const b of wb) if (b.status === 'missed' && !pauseOn(data, b.date)) missed.set(`${b.source.type}|${b.source.id}`, [...(missed.get(`${b.source.type}|${b.source.id}`) ?? []), b]);
  for (const bs of missed.values()) {
    const b0 = bs[0];
    const src = blockSource(data, b0);
    const when = bs.slice(0, 3).map(b => `${fmtDay(b.date)} ${minToHm(b.start)}`).join(', ') + (bs.length > 3 ? ` und ${bs.length - 3} weitere` : '');
    let result = '';
    if (!current) { /* vergangene Woche: nur auflisten */ } else if (b0.source.type === 'goal') {
      const g = src as Goal | undefined;
      // Tägliche Routine: nur am selben Tag nachholbar (vergangene Tage nicht)
      const lost = g?.kind === 'daily' && bs.some(b => !wb.some(x => x.date === b.date && isOf(x, 'goal', g.id) && counts(x)));
      result = !g ? '' : rhythmSlots(g) ? ' – verfällt (fester Rhythmus), nächste Woche ist der Platz wieder da.'
        : mode === 'drop' ? ' – verfällt, wird nicht nachgeholt.'
        : lost ? (mode === 'gentle' ? ' – tägliche Routine, verpasste Tage werden nicht nachgeholt.' : ' – tägliche Routine, vergangene Tage werden nicht nachgeholt.')
          : missingOf(g) > 0.01 ? ' – nicht mehr alles passt in diese Woche.'
            : mode === 'gentle' && gap(g).gone > 0.01 ? ' – nachgeholt, soweit Platz ist; der Rest ist losgelassen.' : ' – neu eingeplant.';
    } else {
      // alte Aufgaben-Blöcke (bis v3): Aufgaben stehen jetzt in der Fokus-Liste
      const t = src as Task | undefined;
      result = !t ? '' : t.done ? ' – Aufgabe ist erledigt.' : ' – steht in der Fokus-Liste.';
    }
    issues.push({ level: 'info', text: `Verpasst: „${titleOf(data, b0)}“ ${when}${result}` });
  }

  return issues;
}

/**
 * Wie viel von einem Ziel in Woche ws (noch) fehlt: Ziel − erledigt − geplant (Stunden bzw. Anzahl).
 * Tägliche Routinen: nur Tage ab heute zählen (verpasste vergangene Tage lassen sich nicht nachholen und stehen
 * schon unter „Verpasst“); heute nur, solange das Planungsfenster (dayEnd) nicht vorbei ist (und nicht schon
 * aufgegeben, siehe missedToday). Verpasstes bei „Sanft nachholen“/„Verfällt“ ist hier noch enthalten (siehe analyze).
 */
export function goalMissing(data: Data, g: Goal, ws: string, wb: Block[], now: Now): number {
  if (g.kind === 'daily') {
    const free = data.settings.freeDays ?? [];
    return weekDays(ws).filter(d => (d > now.date || (d === now.date && now.min < data.settings.dayEnd && !missedToday(data, g.id, now)))
      && goalDays(g, free).includes(weekdayOf(d)) && !absenceOn(data, d) && !pauseOn(data, d)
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
  for (const x of plannedGoals(data)) {
    const kind = 'goal' as const;
    const { preferred } = prefsOf(data, x);
    if (!preferred.length) continue;
    const outside = data.blocks.filter(b => b.weekStart === ws && isOf(b, kind, x.id) && b.status === 'planned' && b.date >= now.date
      && !(b.placeId && preferred.includes(b.placeId)));
    if (!outside.length) continue;
    const names = preferred.map(id => placeById(data, id)!.name).join(', ');
    const n = outside.length === 1 ? '1 Block' : `${outside.length} Blöcke`;
    // Sind die Fenster gar nicht voll, liegt es an „ein Block je Tag“ (Stunden-Ziel ohne „Blöcke pro Tag“, siehe
    // placeGoal) – dann nicht „voll“ behaupten.
    const roomLeft = rest.reduce((s, d) => s + preferred.reduce((t, p) => t + windowFree(data, d, p, from(d)), 0), 0);
    const oneADay = x.kind === 'hours' && x.maxPerDay == null && roomLeft >= Math.max(15, x.sessionMinutes);
    out.push(!preferred.some(hasWindow)
      ? { level: 'info', text: `„${x.title}“: kein passendes Zeitfenster mehr diese Woche (${names}) – ${n} anderswo geplant.` }
      : oneADay
        ? { level: 'info', text: `„${x.title}“: ${n} außerhalb des bevorzugten Orts geplant – in den Zeitfenstern dort (${names}) ist je Tag schon ein Block eingeplant.` }
        : { level: 'info', text: `„${x.title}“: ${n} außerhalb des bevorzugten Orts geplant, weil die Zeitfenster dort voll sind (${names}).` });
  }
  return out;
}
