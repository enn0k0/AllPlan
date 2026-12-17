/**
 * Reine Logik des Apple-Abgleichs (ohne Netzwerk/DB): welche Blöcke und festen Termine in welchen Kalender
 * geschrieben werden, Diff gegen die gespeicherte Zuordnung und die Rückrichtung (Änderungen aus Apple Kalender
 * in Blöcke übernehmen; feste Termine nur in Richtung AllPlan → Apple).
 */
import type { Block, CalendarExtras, Data, Source } from '../types';
import { addDays, dayNumber, fromDayNumber, isoDate, parseIso, toDateMin, wallToUtc, weekdayOf, weekStartOf } from '../time';
import { blockIcsExtras, blockTitle, blockToIcs, blockUid, effectiveExtras, eventIcsExtras, eventTitle, eventToIcs, eventUid, isAllDayEvent, isWindowEvent, placeOf, sourceOf, stripFocusNotes } from '../ics/generate';
import { alarmMinutesOf, eventInfo, eventTimes } from '../ics/events';
import { findComponents, parseIcs } from '../ics/parse';
import { foreignLines } from '../ics/generate';
import { toHex } from '../auth';
import { type Calendar, isAllPlanHref, samePath } from '../caldav/client';

export const WRITE_PAST_DAYS = 7;
export const WRITE_FUTURE_DAYS = 28;
export const READ_PAST_DAYS = 7;
export const READ_FUTURE_DAYS = 56;

export interface Mapping {
  /** Schlüssel des Eintrags: Block-ID oder `eventKey(Termin-ID, Datum)` (Spalte block_id). */
  blockId: string;
  href: string;
  etag: string | null;
  hash: string;
  extras: string[];
  /** Fingerabdruck der Eingaben beim letzten Schreiben/Prüfen (siehe `blockInput`). */
  input?: string | null;
  /** Kalender, in dem das Objekt liegt; null/undefined = Kalender „AllPlan“. */
  calendar?: string | null;
}

/** Ein Vorkommen eines festen Termins im Schreibfenster (Ausnahmen bereits angewendet). */
export interface EventOccurrence {
  event: Source;
  date: string;
  start: number;
  end: number;
  /** Mehrtägiger einmaliger Termin: letzter Tag (end gilt dort). Fehlt = endet am Tag date. */
  endDate?: string;
  /** Ganztägig (start 0, end 1440): als VALUE=DATE geschrieben. */
  allDay?: boolean;
}

export interface Desired {
  /** Schlüssel wie Mapping.blockId. */
  key: string;
  /** UID und Dateiname (ohne .ics) des Kalenderobjekts. */
  uid: string;
  block?: Block;
  occ?: EventOccurrence;
  /** Zielkalender; null = Kalender „AllPlan“. */
  calendar: string | null;
  /** Leer, wenn der Eintrag unverändert ist (Fingerabdruck gleich) – dann wird er auch nicht geschrieben. */
  ics: string;
  hash: string;
  input: string;
}

/** Schlüssel eines Termin-Vorkommens. „:“ und „@“ kommen in Block-IDs nicht vor (BLOCK_ID_RE) → keine Kollision. */
export const eventKey = (eventId: string, date: string) => `event:${eventId}@${date}`;
export const isEventKey = (k: string) => k.startsWith('event:');
export function parseEventKey(k: string): { id: string; date: string } | null {
  const m = /^event:(.+)@(\d{4}-\d{2}-\d{2})$/.exec(k);
  return m ? { id: m[1], date: m[2] } : null;
}

/** Gleicher Kalender? null/undefined steht für „AllPlan“. */
export function sameCalendar(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return samePath(a, b);
}

/** Kalender, in die AllPlan schreiben darf (außer „AllPlan“ selbst). */
export interface WriteTargets {
  allplanUrl: string;
  /** Beschreibbare Kalender des Nutzers (VEVENT, nicht nur lesend, nicht zuletzt mit 403 abgelehnt). */
  writable: Calendar[];
}

/**
 * Zielkalender für eine Zuweisung (`appleCalendar` an Ziel/Aufgabe/Termin): die kanonische URL eines
 * beschreibbaren Kalenders, sonst null (= „AllPlan“) – auch wenn der Kalender nicht mehr existiert oder nicht
 * beschreibbar ist.
 */
export function resolveCalendar(assigned: unknown, t: WriteTargets | undefined): string | null {
  if (!t || typeof assigned !== 'string' || !assigned || assigned.length > 1000) return null;
  if (sameCalendar(assigned, t.allplanUrl)) return null;
  return t.writable.find(c => samePath(c.url, assigned))?.url ?? null;
}

export const writeWindow = (today: string) => ({ from: addDays(today, -WRITE_PAST_DAYS), to: addDays(today, WRITE_FUTURE_DAYS) });
export const readWindow = (today: string) => ({ from: addDays(today, -READ_PAST_DAYS), to: addDays(today, READ_FUTURE_DAYS) });

/** Block-IDs, die als Dateiname und UID in iCloud landen (App: UUIDs bzw. Base36). */
const BLOCK_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Nur wohlgeformte Blöcke werden geschrieben: Die Daten kommen vom Client und landen als ICS-Zeilen und
 * Dateinamen in iCloud (keine Zeilenumbrüche o. Ä. in UID/DTSTART, keine absurden Zeiten).
 */
export function isWritableBlock(b: Block): boolean {
  return (
    typeof b?.id === 'string' && BLOCK_ID_RE.test(b.id) &&
    typeof b.date === 'string' && DATE_RE.test(b.date) &&
    Number.isInteger(b.start) && b.start >= 0 && b.start < 1440 &&
    Number.isInteger(b.end) && b.end >= 0 && b.end <= 2880 &&
    !!b.source && typeof b.source === 'object' && typeof b.source.id === 'string'
  );
}

/** Blöcke, die im Kalender „AllPlan“ stehen sollen. */
export function blocksToWrite(data: Data, today: string): Block[] {
  const w = writeWindow(today);
  return (Array.isArray(data.blocks) ? data.blocks : []).filter(
    b => (b?.status === 'planned' || b?.status === 'done') && isWritableBlock(b) && b.date >= w.from && b.date <= w.to,
  );
}

export async function hashText(s: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

/** Erhöhen, wenn sich die ICS-Erzeugung ändert, damit alle Blöcke einmal neu geprüft werden. */
export const GENERATOR_VERSION = 1;

/** Schneller 64-Bit-Hash (zwei 32-Bit-Spuren, cyrb53-Art) – nur zum Erkennen unveränderter Eingaben. */
export function quickHash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/**
 * Fingerabdruck aller Eingaben von `blockToIcs` (außer DTSTAMP): Block, Titel, wirksame Zusatzfelder,
 * fremde Zeilen, Zeitzone. Gleicher Fingerabdruck → gleiches ICS, also weder erzeugen noch hashen.
 */
export function blockInput(data: Data, b: Block, tz: string, extras: string[] | undefined): string {
  return quickHash(JSON.stringify([GENERATOR_VERSION, tz, b, blockTitle(data, b), blockIcsExtras(data, b), extras ?? []]));
}

const MAX_OCCURRENCES_PER_EVENT = 64;

/** Längster mehrtägiger Termin, der geschrieben wird (Tage zwischen date und endDate). */
export const MAX_EVENT_DAYS = 366;

/**
 * Letzter Tag eines mehrtägigen einmaligen Termins (`endDate` nach `date`, siehe CLIENT_CONTRACT.md), sonst undefined.
 * Wie `isMultiDay` in der App: ein endDate, das nicht nach date liegt, wird ignoriert.
 */
export function multiDayEnd(e: Source): string | undefined {
  return typeof e.date === 'string' && typeof e.endDate === 'string' && e.endDate > e.date ? e.endDate : undefined;
}

/**
 * Nur wohlgeformte feste Termine werden geschrieben (Daten vom Client → ICS-Zeilen und Dateinamen in iCloud).
 * Eintägig: 0 ≤ start < end ≤ 1440. Mehrtägig (nur einmalige, `endDate`): start < 1440 am Tag date, end ≤ 1440 am
 * Tag endDate (darf vor start liegen), höchstens MAX_EVENT_DAYS Tage.
 */
export function isWritableEvent(e: Source): boolean {
  if (!(
    !!e && typeof e === 'object' &&
    typeof e.id === 'string' && BLOCK_ID_RE.test(e.id) &&
    typeof e.title === 'string' &&
    Number.isInteger(e.start) && Number.isInteger(e.end) &&
    (e.start as number) >= 0 && (e.end as number) <= 1440 &&
    (typeof e.date === 'string' ? DATE_RE.test(e.date) : Array.isArray(e.weekdays))
  )) return false;
  const last = multiDayEnd(e);
  if (!last) return (e.end as number) > (e.start as number);
  if (!DATE_RE.test(last) || (e.start as number) >= 1440 || (e.end as number) < 0) return false;
  const days = dayNumberOf(last) - dayNumberOf(e.date as string);
  return days > 0 && days <= MAX_EVENT_DAYS;
}

const dayNumberOf = (s: string) => { const { y, m, d } = parseIso(s); return dayNumber(y, m, d); };

const validTimes = (o: unknown): o is { start: number; end: number } => {
  const x = o as { start?: unknown; end?: unknown } | null;
  return !!x && Number.isInteger(x.start) && Number.isInteger(x.end) &&
    (x.start as number) >= 0 && (x.end as number) <= 1440 && (x.end as number) > (x.start as number);
};

/**
 * Wird dieses Zeitfenster an einem Ort nach Apple übertragen? Nur wenn sein Ort existiert und die Einstellung
 * des Orts (`appleWindows: 'on' | 'off'`) bzw. sonst `settings.appleWindows === true` es erlaubt. Standard: nein.
 */
export function windowToApple(data: Data, e: Source): boolean {
  const p = placeOf(data, e.placeId);
  if (!p) return false;
  if (p.appleWindows === 'on') return true;
  if (p.appleWindows === 'off') return false;
  return data.settings?.appleWindows === true;
}

/**
 * Vorkommen der festen Termine im Schreibfenster – wie `eventsOn` in der App: einmalig am Datum, wöchentlich an
 * den Wochentagen (0 = Mo) ohne `skipDates`, mit Uhrzeit aus `overrides`. Abwesenheiten spielen keine Rolle.
 * Zeitfenster an Orten (`kind: 'window'`) nur, wenn `windowToApple` es erlaubt (sonst werden vorhandene gelöscht).
 */
export function eventOccurrences(data: Data, today: string): EventOccurrence[] {
  const w = writeWindow(today);
  const out: EventOccurrence[] = [];
  for (const e of Array.isArray(data.events) ? data.events : []) {
    if (!isWritableEvent(e)) continue;
    if (isWindowEvent(e) && !windowToApple(data, e)) continue;
    // Ganztägig: Uhrzeiten (und Uhrzeit-Ausnahmen) zählen nicht
    const allDay = isAllDayEvent(e);
    const ad = allDay ? { allDay: true, start: 0, end: 1440 } : {};
    if (typeof e.date === 'string') {
      // Mehrtägig: ein einziges Kalenderobjekt (Schlüssel = Beginntag), sobald der Termin das Fenster berührt
      const last = multiDayEnd(e);
      if (e.date <= w.to && (last ?? e.date) >= w.from)
        out.push({ event: e, date: e.date, start: e.start as number, end: e.end as number, ...(last ? { endDate: last } : {}), ...ad });
      continue;
    }
    const wd = new Set((e.weekdays as unknown[]).filter((x): x is number => Number.isInteger(x)));
    const skip = Array.isArray(e.skipDates) ? new Set(e.skipDates as unknown[]) : new Set<unknown>();
    const ov = e.overrides && typeof e.overrides === 'object' ? (e.overrides as Record<string, unknown>) : {};
    let n = 0;
    for (let d = w.from; d <= w.to && n < MAX_OCCURRENCES_PER_EVENT; d = addDays(d, 1)) {
      if (!wd.has(weekdayOf(d)) || skip.has(d)) continue;
      const o = Object.prototype.hasOwnProperty.call(ov, d) ? ov[d] : undefined;
      const t = validTimes(o) ? o : { start: e.start as number, end: e.end as number };
      out.push({ event: e, date: d, start: t.start, end: t.end, ...ad });
      n++;
    }
  }
  return out;
}

/** Fingerabdruck aller Eingaben von `eventToIcs` (wie `blockInput`). */
export function eventInput(data: Data, o: EventOccurrence, tz: string, extras: string[] | undefined): string {
  // endDate nur bei mehrtägigen Terminen: Fingerabdrücke eintägiger Termine bleiben gleich (kein Neuschreiben)
  return quickHash(JSON.stringify([GENERATOR_VERSION, 'ev', tz, o.event.id, eventTitle(data, o.event), o.date, o.start, o.end, eventIcsExtras(data, o.event, o), extras ?? [],
    ...(o.endDate ? [o.endDate] : []), ...(isWindowEvent(o.event) ? ['window'] : []), ...(o.allDay ? ['allday'] : [])]));
}

/**
 * Soll-Zustand aller zu schreibenden Einträge (Blöcke und Vorkommen fester Termine) samt Zielkalender.
 * ICS wird nur erzeugt, wenn sich die Eingaben geändert haben oder der Eintrag den Kalender wechselt.
 * `targets` fehlt → alles in „AllPlan“ (wie bisher).
 */
export async function buildDesired(
  data: Data, today: string, tz: string, mappings: Map<string, Mapping>, now = Date.now(), targets?: WriteTargets,
): Promise<Desired[]> {
  const out: Desired[] = [];
  const add = async (key: string, uid: string, calendar: string | null, input: string, m: Mapping | undefined,
    gen: () => { stable: string; ics: string }, extra: Pick<Desired, 'block' | 'occ'>) => {
    if (m && m.input === input && sameCalendar(m.calendar, calendar) && isAllPlanHref(m.href)) {
      out.push({ key, uid, calendar, ics: '', hash: m.hash, input, ...extra });
      return;
    }
    const { ics, stable } = gen();
    out.push({ key, uid, calendar, ics, hash: await hashText(stable), input, ...extra });
  };
  for (const b of blocksToWrite(data, today)) {
    const m = mappings.get(b.id);
    const cal = resolveCalendar(sourceOf(data, b)?.appleCalendar, targets);
    await add(b.id, blockUid(b.id), cal, blockInput(data, b, tz, m?.extras), m,
      () => blockToIcs(data, b, tz, { now, extras: m?.extras }), { block: b });
  }
  for (const o of eventOccurrences(data, today)) {
    const key = eventKey(o.event.id, o.date);
    const m = mappings.get(key);
    const cal = resolveCalendar(o.event.appleCalendar, targets);
    await add(key, eventUid(o.event.id, o.date), cal, eventInput(data, o, tz, m?.extras), m,
      () => eventToIcs(data, o.event, o, tz, { now, extras: m?.extras }), { occ: o });
  }
  return out;
}

export interface WritePlan {
  create: Desired[];
  update: Array<{ desired: Desired; mapping: Mapping }>;
  /** Kalender gewechselt: im alten Kalender löschen, im neuen anlegen. */
  move: Array<{ desired: Desired; mapping: Mapping }>;
  /** Im Kalender löschen (Block entfernt, übersprungen, verpasst oder aus dem Fenster in die Zukunft verschoben). */
  remove: Mapping[];
  /**
   * Nur die Zuordnung vergessen: Eintrag liegt inzwischen vor dem Fenster und bleibt als Verlauf im Kalender –
   * oder die Zuordnung zeigt (unerwartet) nicht auf ein AllPlan-Objekt; dann wird dort nie etwas geändert.
   */
  forget: Mapping[];
}

export function diffWrite(desired: Desired[], mappings: Mapping[], data: Data, today: string): WritePlan {
  const byId = new Map(mappings.map(m => [m.blockId, m]));
  const want = new Set(desired.map(d => d.key));
  const plan: WritePlan = { create: [], update: [], move: [], remove: [], forget: [] };
  const foreign = new Set<string>();
  for (const d of desired) {
    const m = byId.get(d.key);
    if (!m) plan.create.push(d);
    else if (!isAllPlanHref(m.href)) {
      // Sicherheitsnetz: nie ein Objekt ändern, das nicht von AllPlan stammt – Zuordnung vergessen, neu anlegen
      foreign.add(m.blockId);
      plan.forget.push(m);
      plan.create.push(d);
    } else if (!sameCalendar(m.calendar, d.calendar)) plan.move.push({ desired: d, mapping: m });
    else if (m.hash !== d.hash) plan.update.push({ desired: d, mapping: m });
  }
  const from = writeWindow(today).from;
  for (const m of mappings) {
    if (want.has(m.blockId) || foreign.has(m.blockId)) continue;
    if (!isAllPlanHref(m.href)) { plan.forget.push(m); continue; }
    const ev = parseEventKey(m.blockId);
    if (ev) {
      if (ev.date < from) plan.forget.push(m);
      else plan.remove.push(m);
      continue;
    }
    const b = data.blocks.find(x => x.id === m.blockId);
    if (b && b.date < from && (b.status === 'planned' || b.status === 'done')) plan.forget.push(m);
    else plan.remove.push(m);
  }
  return plan;
}

export interface RemoteObject {
  href: string;
  status: number;
  etag?: string;
  data?: string;
}

/** Neue Tage eines ganztägigen einmaligen Termins (in Apple verschoben/verlängert); endDate undefined = eintägig. */
export interface EventDays { date: string; endDate?: string }

export interface ReverseResult {
  /** Änderungen je Block-ID (werden auf das Datendokument angewendet). */
  patches: Map<string, Partial<Block>>;
  /** Neue Tage je Termin-ID (nur ganztägige einmalige Termine, siehe allDayFromApple). Fehlt = keine. */
  eventPatches?: Map<string, EventDays>;
  /** Zuordnungen mit neuem ETag / neuen fremden Zeilen. */
  updated: Mapping[];
  /** Zuordnungen, deren Ereignis in Apple Kalender gelöscht wurde. */
  removed: Mapping[];
  moved: number;
  deleted: number;
  extrasTaken: number;
}

const sameAlarms = (a?: number[], b?: number[]) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/** Einmaliger ganztägiger Termin zum Schlüssel einer Zuordnung (nur dessen Tage werden aus Apple übernommen). */
export function allDayEventOf(data: Data, key: string): Source | undefined {
  const k = parseEventKey(key);
  if (!k || !Array.isArray(data.events)) return undefined;
  const e = data.events.find(x => !!x && x.id === k.id);
  return e && isAllDayEvent(e) && typeof e.date === 'string' && e.date === k.date ? e : undefined;
}

/**
 * Rückrichtung für ganztägige einmalige Termine: Wurde das Objekt in Apple Kalender auf andere Tage gelegt bzw.
 * verlängert (weiterhin ganztägig, DATE-Werte), liefert das die neuen Tage – sonst null (dann gilt wie bei allen
 * festen Terminen: die AllPlan-Fassung wird wiederhergestellt). Termine mit Uhrzeit bleiben „nur AllPlan → Apple“.
 */
export function allDayFromApple(e: Source, ics: string, tz: string): EventDays | null {
  const ev = findComponents(parseIcs(ics), 'VEVENT').find(c => !c.props.some(p => p.name === 'RECURRENCE-ID'));
  const t = ev && eventTimes(ev, tz);
  if (!t || !t.start.allDay || t.start.keyTz) return null;
  const s = fromDayNumber(t.start.day), l = fromDayNumber(t.start.day + Math.max(1, t.durationDays) - 1);
  const date = isoDate(s.y, s.m, s.d), last = isoDate(l.y, l.m, l.d);
  const cur = typeof e.endDate === 'string' && e.endDate > (e.date as string) ? e.endDate : e.date;
  if (date === e.date && last === cur) return null;
  if (dayNumber(l.y, l.m, l.d) - t.start.day > MAX_EVENT_DAYS) return null;
  return last > date ? { date, endDate: last } : { date };
}

/**
 * Rückrichtung. `remote` ist das Ergebnis eines calendar-multiget über alle Zuordnungen; ein fehlender Eintrag
 * oder Status 404 bedeutet „in Apple Kalender gelöscht“. `samePath` vergleicht hrefs robust.
 */
export function reverse(
  data: Data,
  mappings: Mapping[],
  remote: RemoteObject[],
  tz: string,
  samePath: (a: string, b: string) => boolean,
): ReverseResult {
  const res: ReverseResult = { patches: new Map(), updated: [], removed: [], moved: 0, deleted: 0, extrasTaken: 0 };
  for (const m of mappings) {
    const r = remote.find(x => samePath(x.href, m.href));
    if (isEventKey(m.blockId)) {
      // Feste Termine: nur AllPlan → Apple. Gelöscht → Zuordnung weg (wird neu angelegt); geändert → neuen ETag
      // merken und den Hash verwerfen, damit der nächste Schreibschritt die AllPlan-Fassung wiederherstellt.
      // Ausnahme: ganztägige einmalige Termine übernehmen neue Tage aus Apple (wie Blöcke ihre Zeit). Ändert sich
      // dadurch der Beginntag, ist der Schlüssel neu: das alte Objekt wird gelöscht, ein neues angelegt.
      if (!r || r.status === 404 || r.status === 410) res.removed.push(m);
      else if (r.status >= 200 && r.status < 300 && r.etag && r.etag !== m.etag) {
        const e = r.data ? allDayEventOf(data, m.blockId) : undefined;
        const days = e && allDayFromApple(e, r.data!, tz);
        if (e && days) {
          (res.eventPatches ??= new Map()).set(e.id, days);
          res.moved++;
        }
        res.updated.push({ ...m, etag: r.etag, hash: '', input: null });
      }
      continue;
    }
    const block = data.blocks.find(b => b.id === m.blockId);
    if (!r || r.status === 404 || r.status === 410) {
      res.removed.push(m);
      if (block && (block.status === 'planned' || block.status === 'done')) {
        res.patches.set(block.id, { status: 'skipped' });
        res.deleted++;
      }
      continue;
    }
    if (r.status < 200 || r.status >= 300 || !r.data) continue;
    if (r.etag && m.etag && r.etag === m.etag) continue;

    const ev = findComponents(parseIcs(r.data), 'VEVENT').find(c => !c.props.some(p => p.name === 'RECURRENCE-ID'));
    if (!ev) continue;
    const upd: Mapping = { ...m, etag: r.etag ?? null, extras: foreignLines(ev, a => alarmMinutesOf(a) !== null) };
    res.updated.push(upd);
    if (!block) continue;

    const patch: Partial<Block> = {};
    const t = eventTimes(ev, tz);
    if (t && !t.start.allDay) {
      const s = wallToUtc(t.start.wall, t.start.tz);
      const sp = toDateMin(s, tz);
      const ep = toDateMin(s + t.durationMs, tz);
      const end = ep.date === sp.date ? ep.min : 1440;
      if (sp.date !== block.date || sp.min !== block.start || end !== block.end) {
        Object.assign(patch, { date: sp.date, start: sp.min, end: Math.max(end, sp.min + 1), weekStart: weekStartOf(sp.date), locked: true });
        res.moved++;
      }
    }

    // Fokus-Abschnitt der Notiz schreibt der Server selbst – nicht als eigene Notiz zurück übernehmen
    const raw = eventInfo(ev);
    const info = { ...raw, notes: stripFocusNotes(raw.notes) || undefined };
    const eff = effectiveExtras(data, block);
    let took = false;
    const takeStr = (k: 'location' | 'notes' | 'url') => {
      const remoteV = info[k] ?? '';
      if (remoteV !== (eff[k] ?? '')) {
        (patch as CalendarExtras)[k] = remoteV;
        took = true;
      }
    };
    takeStr('location');
    takeStr('notes');
    takeStr('url');
    if (!sameAlarms(info.alarms, eff.alarms)) {
      patch.alarms = info.alarms ?? [];
      took = true;
    }
    if (took) res.extrasTaken++;
    if (Object.keys(patch).length) res.patches.set(block.id, patch);
  }
  return res;
}

/** Übernimmt neue Tage ganztägiger Termine (allDayFromApple); true, wenn sich etwas geändert hat. */
export function applyEventPatches(data: Data, patches: Map<string, EventDays> | undefined): boolean {
  let changed = false;
  if (!patches?.size || !Array.isArray(data.events)) return false;
  for (const e of data.events) {
    const p = e && patches.get(e.id);
    if (!p || !isAllDayEvent(e) || typeof e.date !== 'string') continue;
    const curEnd = typeof e.endDate === 'string' && e.endDate > e.date ? e.endDate : undefined;
    if (e.date === p.date && curEnd === p.endDate) continue;
    e.date = p.date;
    if (p.endDate) e.endDate = p.endDate;
    else delete e.endDate;
    changed = true;
  }
  return changed;
}

/** Wendet Block-Patches auf ein Dokument an; true, wenn sich etwas geändert hat. */
export function applyPatches(data: Data, patches: Map<string, Partial<Block>>): boolean {
  let changed = false;
  for (const b of data.blocks ?? []) {
    const p = patches.get(b.id);
    if (!p) continue;
    for (const [k, v] of Object.entries(p)) {
      if (JSON.stringify(b[k]) !== JSON.stringify(v)) {
        b[k] = v;
        changed = true;
      }
    }
  }
  return changed;
}
