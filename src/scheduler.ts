import { Absence, Block, Data, ExternalEvent, FixedEvent, Goal, ID, PlacePrefs, ProjectTask, Task, WINDOWS } from './types';
import { isWindow, placeById, prefsOf } from './places';
import { addDays, fmtDay, fmtDuration, minToHm, Now, uid, weekdayOf, weekStartOf } from './time';
import { segmentOn } from './multiday';

type Iv = [number, number];

export const ceil15 = (m: number) => Math.ceil(m / 15) * 15;
/** Stunden-Ziele: bevorzugte Mindestlänge eines Blocks (weich; maxBlock hat Vorrang). */
export const PREFERRED_MIN = 60;
export const weekDays = (ws: string) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));
const minutes = (b: Block) => b.end - b.start;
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

/** Titel eines Blocks; Projektaufgaben als „Projekt: Aufgabe“ (wie in Apple Kalender, siehe server/src/ics/generate.ts). */
export function titleOf(d: Data, b: Block) {
  const src = blockSource(d, b);
  if (!src) return '(gelöscht)';
  return b.source.type === 'project' && (src as ProjectTask).project ? `${(src as ProjectTask).project}: ${src.title}` : src.title;
}

/**
 * Plant eine Woche neu. Erledigte, verschobene, fixierte und bereits begonnene Blöcke bleiben erhalten,
 * vergangene geplante Blöcke werden als „verpasst“ markiert, alles andere wird in freie Zeit gelegt.
 */
export function planWeek(data: Data, ws: string, now: Now): Block[] {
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
  for (const b of data.blocks) {
    if (b.weekStart !== ws || !sourceExists(data, b) || twin.has(b.id)) continue;
    if (b.status !== 'planned') kept.push(b);
    else if (past(b.date, b.end)) kept.push({ ...b, status: 'missed' });
    else if (b.locked || past(b.date, b.start)) kept.push(b);
    else discarded.push(b);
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
    for (const b of kept) if (b.date === d && b.status !== 'missed') iv = subtract(iv, b.start - buf, b.end + buf);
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

  /** Frühester Start für dur Minuten an Tag d innerhalb von win (weich) und hard (hart), Orte nach `zone`. */
  const slot = (d: string, dur: number, win: Iv | null, hard: Iv | null = null): number | null => {
    if (load[d] + dur > st.maxPerDay) return null;
    for (const list of zoneIvs(d)) {
      const ivs = hard ? list.map(([a, b]): Iv => [Math.max(a, hard[0]), Math.min(b, hard[1])]).filter(([a, b]) => b > a) : list;
      for (const [a0, b0] of ivs) {
        const a = ceil15(win ? Math.max(a0, win[0]) : a0);
        const b = win ? Math.min(b0, win[1]) : b0;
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

  // --- Aufgaben ---
  const weekEnd = days[6];
  const jobs = plannable(data)
    .filter(({ t }) => !t.done)
    .map(({ t, type }) => {
      let used = 0;
      for (const b of data.blocks) {
        if (!isOf(b, type, t.id)) continue;
        if (b.status === 'done') used += minutes(b);
        else if (b.status === 'planned' && b.weekStart < ws && !past(b.date, b.end)) used += minutes(b);
      }
      for (const b of kept) if (isOf(b, type, t.id) && b.status === 'planned') used += minutes(b);
      for (const w of data.history ?? []) used += w.tasks[t.id] ?? 0; // archivierte Wochen
      return { t, type, rest: Math.max(0, t.minutes - used) };
    })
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
    const c = t.chunkMinutes && t.chunkMinutes > 0 ? Math.max(15, Math.round(t.chunkMinutes)) : 120;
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
              const L = fitLen(d, Math.min(30, dur), dur - 15, w);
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
  const placeGoal = (g: Goal) => {
    const mine = () => out.filter(b => isOf(b, 'goal', g.id) && counts(b));
    const have = mine();
    const target = effectiveTarget(data, g, ws);
    const allowed = days.filter(d => goalDays(g, freeDays).includes(weekdayOf(d)));
    const win = WINDOWS[g.window];
    const hard: Iv | null = g.earliest != null || g.latest != null ? [g.earliest ?? 0, g.latest ?? 24 * 60] : null;
    const wins = (win ? [win, null] : [null]).map(w => {
      if (!w || !hard) return w;
      const c: Iv = [Math.max(w[0], hard[0]), Math.min(w[1], hard[1])];
      return c[1] > c[0] ? c : null;
    });
    // Blöcke dieses Ziels aus angrenzenden Wochen zählen für noConsecutive mit.
    const outside = data.blocks.filter(b => b.weekStart !== ws && isOf(b, 'goal', g.id) && counts(b)).map(b => b.date);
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
    const perDay = g.kind === 'hours' ? Math.max(1, g.maxPerDay ?? Infinity) : 1;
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
      const minB = Math.max(15, Math.round(g.sessionMinutes) || 15);
      const maxB = Math.min(st.maxPerDay, g.maxBlock && g.maxBlock >= minB ? g.maxBlock : Infinity);
      let rest = Math.round(target * 60) - have.reduce((s, b) => s + minutes(b), 0);
      while (rest >= 15) {
        const used = mine();
        // Ein Rest unter dem Mindestblock wird auf den Mindestblock aufgerundet (nie kürzere Blöcke, z. B. kein
        // 15-min-Block, wenn 3 h 45 von 4 h erledigt sind und der Mindestblock 30 min ist).
        const lo = minB;
        // Kandidaten mit Platz für mindestens einen Mindestblock; Tage ohne Block dieses Ziels zählen für die Verteilung.
        // In den Zeitfenstern bevorzugter Orte (1. Durchgang) nur Tage ohne Block dieses Ziels: Wurde ein Block dort
        // gekürzt, kommt der Rest nicht direkt dahinter, sondern verteilt sich im 2. Durchgang auf andere Tage.
        const freshOnly = !!zone.only && g.maxPerDay == null;
        const cand = order(used, 1).filter(d => (!freshOnly || !used.some(b => b.date === d)) && wins.some(w => slot(d, lo, w, hard) !== null));
        if (!cand.length) break;
        const fresh = cand.filter(d => !used.some(b => b.date === d)).length;
        let D = Math.max(1, fresh || cand.length);
        if (g.noConsecutive && perDay === 1) D = Math.max(1, Math.min(D, room(used.map(b => b.date))));
        // Zahl der Blöcke für den Rest: höchstens ein Block je freiem Tag, aber keiner kürzer als die Wunschlänge
        // (z. B. 90 min Rest → ein Block à 90 statt 60 + 30); maxB erzwingt ggf. mehr Blöcke. Gleich lang verteilt.
        const prefLen = Math.min(maxB, Math.max(minB, PREFERRED_MIN));
        const n = Math.max(1, Math.min(D, Math.floor(rest / prefLen)), Math.ceil(rest / maxB));
        let want = Math.min(maxB, rest, ceil15(rest / n));
        // Keinen Rest unter dem Mindestblock übrig lassen.
        const left = rest - want;
        if (left > 0 && left < minB) want = rest <= maxB ? rest : rest - minB >= minB ? rest - minB : want;
        want = Math.max(want, lo);
        const units = Math.max(1, Math.ceil((rest - want) / want));
        const cs = order(used, units).filter(d => cand.includes(d));
        let placed = 0;
        for (const w of wins) {
          const d = cs.find(c => slot(c, want, w, hard) !== null);
          if (d) { put(d, slot(d, want, w, hard)!, want, { type: 'goal', id: g.id }); placed = want; break; }
        }
        if (!placed) {
          let best: { d: string; L: number; w: Iv | null } | null = null;
          for (const w of wins)
            for (const d of cs) {
              const L = fitLen(d, lo, want - 15, w, hard);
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

  const urgent = jobs.filter(j => j.t.deadline && j.t.deadline <= weekEnd);
  const later = jobs.filter(j => !(j.t.deadline && j.t.deadline <= weekEnd));
  // Reihenfolge: dringende Aufgaben, tägliche Routinen (an feste Tage gebunden und kurz), andere Ziele, übrige Aufgaben.
  const order: { prefs: PlacePrefs; run: () => void }[] = [
    ...urgent.map(j => ({ prefs: j.t as PlacePrefs, run: () => placeTask(j) })),
    ...[...goals.filter(g => g.kind === 'daily'), ...goals.filter(g => g.kind !== 'daily')].map(g => ({ prefs: g as PlacePrefs, run: () => placeGoal(g) })),
    ...later.map(j => ({ prefs: j.t as PlacePrefs, run: () => placeTask(j) })),
  ];
  // Zwei Durchgänge (generisch für alles mit PlacePrefs):
  //  1. Alles mit bevorzugten Orten zuerst NUR in die Zeitfenster dieser Orte – so viel, wie es braucht.
  //  2. Alles (der Rest der Bevorzugten wie Einträge ohne Ort) wie bisher in die freie Zeit; innerhalb eines Tages
  //     zuerst in Zeitfenster (nicht ausgeschlossener Orte), Fenster ausgeschlossener Orte nie.
  // Mehr als nötig wird nicht geplant – der Rest eines Fensters bleibt frei.
  for (const phase of anyWindow ? (['only', 'rest'] as const) : (['rest'] as const))
    for (const it of order) {
      const { preferred, excluded } = prefsOf(data, it.prefs);
      if (phase === 'only' && !preferred.length) continue;
      zone = { avoid: new Set(excluded), only: phase === 'only' ? new Set(preferred) : undefined, prefer: phase === 'rest' };
      it.run();
    }
  zone = {};
  assignIds(out, discarded);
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
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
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

/** Der „Assistent“: findet Überschneidungen, Lücken bei Zielen, gefährdete Deadlines und verpasste Blöcke. */
export function analyze(data: Data, ws: string, now: Now): Issue[] {
  const issues: Issue[] = [];
  const wb = data.blocks.filter(b => b.weekStart === ws);
  const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

  for (const d of weekDays(ws)) {
    const evs = activeEvents(data, d);
    const away = absenceOn(data, d);
    if (away)
      for (const e of evs)
        if (e.date && !e.ext)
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
      .filter(b => isOf(b, type, t.id) && counts(b) && b.date <= t.deadline!)
      .reduce((s, b) => s + minutes(b), 0)
      + (data.history ?? []).filter(w => w.weekStart <= t.deadline!).reduce((s, w) => s + (w.tasks[t.id] ?? 0), 0);
    if (got >= t.minutes) continue;
    const name = type === 'project' ? `Projektaufgabe „${(t as ProjectTask).project}: ${t.title}“` : `Aufgabe „${t.title}“`;
    if (t.deadline < now.date) issues.push({ level: 'error', text: `${name} ist überfällig (Deadline ${fmtDay(t.deadline)}).` });
    else if (t.deadline <= addDays(ws, 6))
      issues.push({ level: 'error', text: `${name} passt nicht vollständig vor die Deadline (${fmtDay(t.deadline)}).` });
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
      const got = t ? data.blocks.filter(b => isOf(b, b0.source.type, t.id) && counts(b)).reduce((n, b) => n + minutes(b), 0)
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
