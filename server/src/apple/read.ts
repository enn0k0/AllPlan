/**
 * Inkrementelles Lesen der ausgewählten Kalender.
 *
 * Statt bei jeder Änderung (ctag) den ganzen Kalender zu holen und auszuwerten, wird pro CalDAV-Ressource (href)
 * ein Cache geführt (Tabelle ext_objects). Ein Lauf
 *   1. holt per calendar-query nur href + ETag (billig, eigener sparsamer XML-Leser),
 *   2. holt per calendar-multiget nur neue/geänderte Ressourcen,
 *   3. wertet nur diese aus – höchstens bis zum Rechenbudget (PARSE_BUDGET, nach Gewicht, nicht nach Zeit,
 *      weil die Uhr in Workers während der Ausführung stillsteht),
 *   4. rechnet Serien nach, deren gespeicherter Horizont vom Lesefenster überholt wurde.
 * Was nicht drankommt, folgt im nächsten Lauf. data.external wird aus dem Cache zusammengesetzt.
 */
import type { Db, DbStatement } from '../db';
import { kvGet, kvSet } from '../db';
import type { ExternalEvent } from '../types';
import { addDays, dayStartUtc } from '../time';
import { ALLPLAN_PREFIX, BudgetError, Calendar, CalDavClient, CalDavError, isAllPlanHref, samePath } from '../caldav/client';
import { eventsFromComponents } from '../ics/events';
import { Component, findComponents, parseIcs, prop } from '../ics/parse';
import { READ_PAST_DAYS, readWindow } from './plan';

/** Ausgewertet wird bis heute + so viele Tage (Lesefenster: + 56), damit Serien nur selten nachgerechnet werden. */
export const HORIZON_FUTURE_DAYS = 120;
/** Standard-Rechenbudget je Lauf (Gewichtseinheiten, siehe `weightOf`). */
export const DEFAULT_PARSE_BUDGET = 100;
/** Ressourcen je calendar-multiget. */
const FETCH_BATCH = 40;
/** So viele Unteranfragen bleiben für das Schreiben in den Kalender „AllPlan“ übrig. */
const REQUEST_RESERVE = 10;
/** Größere, noch nicht ausgewertete Ressourcen werden nicht zwischengespeichert, sondern später neu geholt. */
const MAX_PENDING_ICS = 200_000;

export const READ_STATE_KEY = 'apple_read_cache';

/** Gespeichertes Vorkommen: ExternalEvent ohne Kalender-Angaben (die kommen beim Zusammensetzen dazu). */
export type StoredOcc = Omit<ExternalEvent, 'calendar' | 'calendarId' | 'color'>;

export interface ReadState {
  v: 2;
  /** Tag des letzten Zusammensetzens von data.external. */
  day?: string;
  /** Signatur der gewählten Kalender (URL, Name, Farbe). */
  meta?: string;
  /** Gesetzt während eines Laufs; bleibt er stehen (Abbruch), wird data.external beim nächsten Mal neu aufgebaut. */
  dirty?: boolean;
  /**
   * Je Kalender: ctag, für den der Cache vollständig ist (fehlt, solange der Abgleich noch läuft), Zeitzone und
   * letzter Tag des zuletzt gelisteten Bereichs (Liste = heute − 7 bis Horizont-Ende).
   */
  cals: Record<string, { ctag?: string; tz: string; listedTo?: string }>;
}

export interface ReadResult {
  /** Neu zusammengesetzte Termine; undefined = unverändert gegenüber dem Datendokument. */
  external?: ExternalEvent[];
  state: ReadState;
  calendarsRead: number;
  /** Ausgewertete Ressourcen in diesem Lauf. */
  parsed: number;
  /** Verbrauchtes Rechenbudget (Gewicht). */
  parseWork: number;
  /** Ressourcen, die noch auf Auswertung warten. */
  pending: number;
  /** Ressourcen der gewählten Kalender insgesamt. */
  total: number;
  /** Alle gewählten Kalender sind auf dem Stand ihres ctag (Nachrechnen über den Horizont ausgenommen). */
  complete: boolean;
  warnings: string[];
}

export interface ReadDeps {
  db: Db;
  client: CalDavClient;
  tz: string;
  today: string;
  now: number;
  calendars: Calendar[];
  selected: string[];
  allplanUrl: string;
  parseBudget: number;
  /** Bisheriges data.external – wird nur an den betroffenen UIDs geändert, solange kein Neuaufbau nötig ist. */
  previous?: ExternalEvent[];
}

// ------------------------------------------------------------------------------------------ Auswertung

const KEEP = new Set([
  'UID', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'EXDATE', 'RECURRENCE-ID', 'STATUS',
  'SUMMARY', 'LOCATION', 'DESCRIPTION', 'URL', 'X-MICROSOFT-CDO-ALLDAYEVENT', 'X-MICROSOFT-MSNCALENDAR-ALLDAYEVENT',
]);

/**
 * Gekürzte ICS einer Ressource: nur VEVENTs mit den Eigenschaften, die die Auswertung braucht, und VALARMs nur
 * mit TRIGGER. VTIMEZONE, Anhänge, X-Eigenschaften usw. fallen weg (Zeitzonen werden über die TZID aufgelöst).
 */
export function compactIcs(vevents: Component[]): string {
  const lines = ['BEGIN:VCALENDAR'];
  for (const ev of vevents) {
    lines.push('BEGIN:VEVENT');
    for (const p of ev.props) if (KEEP.has(p.name)) lines.push(p.raw);
    for (const a of ev.components) {
      if (a.name !== 'VALARM') continue;
      const t = prop(a, 'TRIGGER');
      if (t) lines.push('BEGIN:VALARM', t.raw, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\n');
}

export interface Evaluation {
  uid: string | null;
  occ: StoredOcc[];
  weight: number;
  /** Es kann Vorkommen nach `to` geben → später nachrechnen. */
  open: boolean;
  /** Gekürzte ICS (nur bei open). */
  ics: string | null;
}

/**
 * Gewicht einer Auswertung: 1 je Termin ohne Wiederholung, sonst etwa die Zahl der erzeugten Vorkommen
 * (Tageseinträge) im Horizont – das ist der Teil, der CPU kostet.
 */
export const weightOf = (vevents: number, occurrences: number) => Math.max(1, vevents, occurrences);

/**
 * Grobe Schätzung des Gewichts vor dem Parsen (nur Textsuche), damit ein Lauf das Budget nicht durch eine
 * unerwartet große Serie weit überschreitet. Überschätzt eher (COUNT/UNTIL werden ignoriert).
 */
export function estimateWeight(text: string, horizonDays: number): number {
  const vevents = text.split('BEGIN:VEVENT').length - 1;
  let w = Math.max(1, vevents);
  const re = /^RRULE:(.*)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const r = m[1];
    const interval = Math.max(1, parseInt(/INTERVAL=(\d+)/i.exec(r)?.[1] ?? '1', 10) || 1);
    const byDay = (/BYDAY=([^;\r\n]*)/i.exec(r)?.[1] ?? '').split(',').filter(Boolean).length;
    const freq = /FREQ=(\w+)/i.exec(r)?.[1]?.toUpperCase();
    let n = 1;
    if (freq === 'DAILY') n = (horizonDays / interval) * (byDay ? byDay / 7 : 1);
    else if (freq === 'WEEKLY') n = (horizonDays / 7 / interval) * Math.max(1, byDay);
    else if (freq === 'MONTHLY') n = (horizonDays / 30 / interval) * Math.max(1, byDay);
    w += Math.ceil(n);
  }
  return w;
}

/** Wertet eine Ressource für den Horizont [from, to] aus. */
export function evaluateResource(text: string, tz: string, from: string, to: string): Evaluation {
  const all = findComponents(parseIcs(text), 'VEVENT');
  const uid = prop(all[0] ?? { name: '', props: [], components: [] }, 'UID')?.value.trim() || null;
  // Zweite Absicherung (neben dem Dateinamen): AllPlan-eigene Termine (UID „allplan-…“) nie als fremde lesen
  const vevents = all.some(v => prop(v, 'UID')?.value.trim().startsWith(ALLPLAN_PREFIX)) ? [] : all;
  const events = eventsFromComponents(vevents, { tz, from, to, calendar: '', calendarId: '' });
  const occ: StoredOcc[] = events.map(e => {
    const { calendar: _c, calendarId: _i, color: _col, ...rest } = e;
    return rest;
  });
  const recurring = vevents.some(v => prop(v, 'RRULE'));
  const open = recurring || occ.some(o => o.date === to);
  return {
    uid,
    occ,
    weight: weightOf(vevents.length, occ.length),
    open,
    ics: open ? compactIcs(vevents) : null,
  };
}

// ------------------------------------------------------------------------------------------ Cache

interface Row {
  href: string;
  uid: string | null;
  etag: string | null;
  open: number;
  horizon_to: string | null;
  weight: number;
  next_etag: string | null;
}

/** Vergleichsschlüssel für hrefs (Host und Prozent-Kodierung egal). */
export function pathKey(href: string): string {
  // Schnellweg für den Normalfall (absoluter Pfad ohne Kodierung) – new URL() ist vergleichsweise teuer
  if (href.charCodeAt(0) === 47 && !/[%?#\s]|\/\.\.?\//.test(href)) return href;
  const p = new URL(href, 'https://x.invalid/').pathname;
  try { return decodeURIComponent(p); } catch { return p; }
}

const UPSERT =
  'INSERT INTO ext_objects (calendar_id, href, etag, uid, occ, horizon_from, horizon_to, open, weight, ics, next_etag, next_ics, updated_at) ' +
  'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?) ON CONFLICT(calendar_id, href) DO UPDATE SET ' +
  'etag = excluded.etag, uid = excluded.uid, occ = excluded.occ, horizon_from = excluded.horizon_from, horizon_to = excluded.horizon_to, ' +
  'open = excluded.open, weight = excluded.weight, ics = excluded.ics, next_etag = NULL, next_ics = NULL, updated_at = excluded.updated_at';

const STORE_NEXT =
  'INSERT INTO ext_objects (calendar_id, href, next_etag, next_ics, updated_at) VALUES (?, ?, ?, ?, ?) ' +
  'ON CONFLICT(calendar_id, href) DO UPDATE SET next_etag = excluded.next_etag, next_ics = excluded.next_ics, updated_at = excluded.updated_at';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function loadReadState(db: Db): Promise<ReadState> {
  const s = await kvGet<ReadState>(db, READ_STATE_KEY);
  return s && s.v === 2 && s.cals ? s : { v: 2, cals: {} };
}

/**
 * Liest die gewählten Kalender inkrementell. Wirft nur bei 401 (Anmeldung abgelehnt); andere Fehler eines
 * Kalenders werden zu Warnungen, sein Cache bleibt erhalten. Den zurückgegebenen `state` erst speichern, wenn
 * das Datendokument aktualisiert ist.
 */
export async function readCalendars(deps: ReadDeps): Promise<ReadResult> {
  const { db, client, tz, today, now, parseBudget } = deps;
  const win = readWindow(today);
  const horizonTo = addDays(today, HORIZON_FUTURE_DAYS);
  const horizonDays = HORIZON_FUTURE_DAYS + READ_PAST_DAYS + 1;
  const prev = await loadReadState(db);
  const state: ReadState = { v: 2, day: prev.day, meta: prev.meta, cals: {} };
  // Bis der Aufrufer den neuen Zustand speichert, gilt der Cache als „schmutzig“ (siehe ReadState.dirty).
  if (!prev.dirty) await kvSet(db, READ_STATE_KEY, { ...prev, dirty: true });
  const res: ReadResult = { state, calendarsRead: 0, parsed: 0, parseWork: 0, pending: 0, total: 0, complete: true, warnings: [] };

  const sel: Calendar[] = [];
  for (const href of deps.selected) {
    const cal = deps.calendars.find(c => samePath(c.url, href));
    if (!cal) { res.warnings.push(`Kalender nicht mehr vorhanden: ${href}`); continue; }
    if (samePath(cal.url, deps.allplanUrl) || sel.some(c => c.url === cal.url)) continue;
    sel.push(cal);
  }

  const meta = JSON.stringify(sel.map(c => [c.url, c.name, c.color ?? null]));
  // Neuaufbau von data.external nötig (sonst nur die betroffenen UIDs austauschen)?
  let full = !!prev.dirty || prev.day !== today || prev.meta !== meta || !deps.previous;
  /** Je Kalender die UIDs, deren Vorkommen sich geändert haben können. */
  const touched = new Map<string, Set<string>>();
  const touch = (calUrl: string, uid: string | null) => {
    if (uid === null) { full = true; return; }
    let set = touched.get(calUrl);
    if (!set) touched.set(calUrl, (set = new Set()));
    set.add(uid);
  };

  // Cache nicht mehr gewählter Kalender verwerfen
  const keep = sel.map(c => c.url);
  const del = await db
    .prepare(keep.length ? `DELETE FROM ext_objects WHERE calendar_id NOT IN (${keep.map(() => '?').join(', ')})` : 'DELETE FROM ext_objects')
    .bind(...keep)
    .run();
  if (del.meta.changes) full = true;

  let used = 0;
  const hasBudget = (estimate = 1) => used === 0 || used + estimate <= parseBudget;
  const outOfBudget = () => used >= parseBudget;

  /** Wertet aus und liefert die Upsert-Anweisung; zählt Budget und Statistik. */
  const evaluate = (calUrl: string, href: string, etag: string | null, text: string, oldUid: string | null | undefined): DbStatement => {
    let ev: Evaluation;
    try {
      ev = evaluateResource(text, tz, win.from, horizonTo);
    } catch (e) {
      res.warnings.push(`${href}: nicht auswertbar (${errMsg(e)})`);
      ev = { uid: null, occ: [], weight: 1, open: false, ics: null };
    }
    used += ev.weight;
    res.parsed++;
    if (oldUid !== undefined) touch(calUrl, oldUid);
    touch(calUrl, ev.uid);
    return db.prepare(UPSERT).bind(
      calUrl, href, etag, ev.uid, JSON.stringify(ev.occ), win.from, horizonTo, ev.open ? 1 : 0, ev.weight, ev.ics, now,
    );
  };

  for (const cal of sel) {
    let entry: ReadState['cals'][string] | undefined = prev.cals[cal.url];
    if (entry && entry.tz !== tz) {
      await db.prepare('DELETE FROM ext_objects WHERE calendar_id = ?').bind(cal.url).run();
      entry = undefined;
      full = true;
    }
    const { results: rows } = await db
      .prepare('SELECT href, uid, etag, open, horizon_to, weight, next_etag FROM ext_objects WHERE calendar_id = ?')
      .bind(cal.url)
      .all<Row>();
    const byKey = new Map(rows.map(r => [pathKey(r.href), r]));

    // 1) Liste href + ETag (für den ganzen Horizont), wenn sich der Kalender geändert hat, der letzte Abgleich
    //    unvollständig war oder das Lesefenster über den zuletzt gelisteten Bereich hinausläuft (dann können Termine
    //    hinzukommen, die vorher außerhalb lagen)
    const needList = !entry || !entry.ctag || !cal.ctag || entry.ctag !== cal.ctag || !entry.listedTo || entry.listedTo < win.to;
    let listedTo = entry?.listedTo;
    let listed: Map<string, { href: string; etag?: string }> | null = null;
    let listOk = !needList;
    if (needList) {
      if (client.remaining <= REQUEST_RESERVE) {
        res.warnings.push(`${cal.name}: Anfragekontingent erschöpft – Abgleich folgt beim nächsten Lauf.`);
      } else {
        try {
          const list = await client.listEtags(cal.url, dayStartUtc(win.from, tz), dayStartUtc(addDays(horizonTo, 1), tz));
          listed = new Map();
          // Von AllPlan selbst geschriebene Termine (Ziele/Aufgaben/feste Termine mit zugewiesenem Kalender) nicht
          // als fremde Termine lesen – sonst stünden sie doppelt in der App und würden die Planung blockieren
          for (const e of list) {
            if (e.status >= 200 && e.status < 300 && !isAllPlanHref(e.href)) listed.set(pathKey(e.href), { href: e.href, etag: e.etag });
          }
          listOk = true;
          listedTo = horizonTo;
        } catch (e) {
          if (e instanceof CalDavError && e.status === 401) throw e;
          res.warnings.push(e instanceof BudgetError
            ? `${cal.name}: Anfragekontingent erschöpft – Abgleich folgt beim nächsten Lauf.`
            : `${cal.name}: ${errMsg(e)}`);
        }
      }
    }

    // 2) Arbeit bestimmen
    const stmts: DbStatement[] = [];
    const next: Row[] = [];
    /** `uid`: UID der bisher ausgewerteten Fassung (undefined = noch keine). */
    const fetch: Array<{ href: string; etag?: string; weight: number; uid?: string | null }> = [];
    if (listed) {
      for (const [k, l] of listed) {
        const r = byKey.get(k);
        if (r && r.etag && l.etag && r.etag === l.etag) continue;
        if (r && r.next_etag && l.etag && r.next_etag === l.etag) next.push(r);
        else fetch.push({ href: l.href, etag: l.etag, weight: r?.weight ?? 1, uid: r?.etag ? r.uid : undefined });
      }
      for (const [k, r] of byKey) {
        if (listed.has(k)) continue;
        stmts.push(db.prepare('DELETE FROM ext_objects WHERE calendar_id = ? AND href = ?').bind(cal.url, r.href));
        if (r.etag) touch(cal.url, r.uid);
      }
    }
    const busy = new Set([...next.map(r => pathKey(r.href)), ...fetch.map(f => pathKey(f.href))]);
    const extend = rows.filter(r => {
      const k = pathKey(r.href);
      return r.open && r.etag && r.horizon_to !== null && r.horizon_to < win.to && !busy.has(k) && (!listed || listed.has(k));
    });
    res.total += listed ? listed.size : rows.length;

    // Offene Arbeit dieses Kalenders: `left` = noch zu holen/auszuwerten (verhindert „vollständig“),
    // `leftExtend` = nur noch nachzurechnen (ctag darf trotzdem gespeichert werden)
    const left = new Set<string>();
    let leftExtend = 0;

    // 3) Bereits geholte, noch nicht ausgewertete Fassungen (ohne erneuten Download)
    for (const r of next) {
      if (outOfBudget()) { left.add(pathKey(r.href)); continue; }
      const row = await db
        .prepare('SELECT next_ics FROM ext_objects WHERE calendar_id = ? AND href = ?')
        .bind(cal.url, r.href)
        .first<{ next_ics: string | null }>();
      const oldUid = r.etag ? r.uid : undefined;
      if (!row?.next_ics) { fetch.push({ href: r.href, etag: r.next_etag ?? undefined, weight: r.weight, uid: oldUid }); continue; }
      if (!hasBudget(estimateWeight(row.next_ics, horizonDays))) { left.add(pathKey(r.href)); continue; }
      stmts.push(evaluate(cal.url, r.href, r.next_etag, row.next_ics, oldUid));
    }

    // 4) Neue/geänderte Ressourcen holen (in Paketen) und auswerten; Überzähliges als next_ics ablegen
    let fetchDone = 0;
    while (fetchDone < fetch.length && !outOfBudget()) {
      if (client.remaining <= REQUEST_RESERVE) {
        res.warnings.push(`${cal.name}: Anfragekontingent erschöpft – Abgleich folgt beim nächsten Lauf.`);
        break;
      }
      const n = Math.min(FETCH_BATCH, Math.max(1, parseBudget - used), fetch.length - fetchDone);
      const chunk = fetch.slice(fetchDone, fetchDone + n);
      let objs;
      try {
        objs = await client.multiget(cal.url, chunk.map(c => c.href));
      } catch (e) {
        if (e instanceof CalDavError && e.status === 401) throw e;
        res.warnings.push(e instanceof BudgetError
          ? `${cal.name}: Anfragekontingent erschöpft – Abgleich folgt beim nächsten Lauf.`
          : `${cal.name}: ${errMsg(e)}`);
        break;
      }
      fetchDone += chunk.length;
      const got = new Map(objs.map(o => [pathKey(o.href), o]));
      for (const c of chunk) {
        const k = pathKey(c.href);
        const o = got.get(k);
        if (o && (o.status === 404 || o.status === 410)) {
          stmts.push(db.prepare('DELETE FROM ext_objects WHERE calendar_id = ? AND href = ?').bind(cal.url, c.href));
          if (c.uid !== undefined) touch(cal.url, c.uid);
          continue;
        }
        if (!o || o.status < 200 || o.status >= 300 || o.data === undefined) { left.add(k); continue; }
        const etag = o.etag ?? c.etag ?? null;
        if (!outOfBudget() && hasBudget(estimateWeight(o.data, horizonDays))) { stmts.push(evaluate(cal.url, c.href, etag, o.data, c.uid)); continue; }
        if (o.data.length <= MAX_PENDING_ICS) stmts.push(db.prepare(STORE_NEXT).bind(cal.url, c.href, etag, o.data, now));
        left.add(k);
      }
      if (stmts.length >= 50) await db.batch(stmts.splice(0));
    }
    for (const c of fetch.slice(fetchDone)) left.add(pathKey(c.href));

    // 5) Serien, deren gespeicherter Horizont vom Lesefenster überholt wurde, aus der gespeicherten ICS nachrechnen
    for (const r of extend) {
      if (outOfBudget() || !hasBudget(r.weight)) { leftExtend++; continue; }
      const row = await db
        .prepare('SELECT ics FROM ext_objects WHERE calendar_id = ? AND href = ?')
        .bind(cal.url, r.href)
        .first<{ ics: string | null }>();
      if (row?.ics) stmts.push(evaluate(cal.url, r.href, r.etag, row.ics, r.uid));
      else {
        // Ohne gespeicherte ICS (sollte nicht vorkommen): beim nächsten Listen neu holen
        stmts.push(db.prepare('UPDATE ext_objects SET etag = NULL WHERE calendar_id = ? AND href = ?').bind(cal.url, r.href));
        left.add(pathKey(r.href));
      }
    }
    if (stmts.length) await db.batch(stmts);

    // 6) Fortschritt und Vollständigkeit. Ohne erfolgreiche Liste ist unklar, was fehlt → unvollständig.
    if (!listOk) for (const r of rows) if (!r.etag || r.next_etag) left.add(pathKey(r.href));
    res.pending += left.size + leftExtend;
    const complete = listOk && left.size === 0;
    if (!complete) res.complete = false;
    state.cals[cal.url] = complete ? { ctag: cal.ctag, tz, listedTo } : { tz };
    if (listOk) res.calendarsRead++;
  }
  res.parseWork = used;

  // 7) data.external: neu zusammensetzen (neuer Tag, andere Auswahl, abgebrochener Lauf) oder nur die betroffenen
  //    UIDs austauschen – oder gar nichts tun, wenn sich nichts geändert hat
  if (full) res.external = await assembleExternal(db, sel, win.from, win.to);
  else if (touched.size) res.external = await patchExternal(db, sel, deps.previous ?? [], touched, win.from, win.to);
  state.day = today;
  state.meta = meta;
  return res;
}

/** Reihenfolge von data.external: Datum, Beginn, id. */
export const compareEvents = (a: ExternalEvent, b: ExternalEvent) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const sortEvents = (out: ExternalEvent[]) => out.sort(compareEvents);

function pushOccurrences(out: ExternalEvent[], cal: Calendar, occJson: string, from: string, to: string) {
  for (const o of JSON.parse(occJson) as StoredOcc[]) {
    if (o.date < from || o.date > to) continue;
    const { id, uid, ...rest } = o;
    out.push({ id, uid, calendar: cal.name, calendarId: cal.url, ...(cal.color ? { color: cal.color } : {}), ...rest });
  }
}

/** Bisheriges data.external, in dem nur die Vorkommen der betroffenen UIDs aus dem Cache neu eingesetzt werden. */
export async function patchExternal(
  db: Db, cals: Calendar[], previous: ExternalEvent[], touched: Map<string, Set<string>>, from: string, to: string,
): Promise<ExternalEvent[]> {
  const out = previous.filter(e => !touched.get(e.calendarId)?.has(e.uid));
  for (const [calUrl, uids] of touched) {
    const cal = cals.find(c => c.url === calUrl);
    if (!cal) continue;
    const list = [...uids];
    for (let i = 0; i < list.length; i += 90) {
      const chunk = list.slice(i, i + 90);
      const { results } = await db
        .prepare(`SELECT occ FROM ext_objects WHERE calendar_id = ? AND occ IS NOT NULL AND uid IN (${chunk.map(() => '?').join(', ')})`)
        .bind(calUrl, ...chunk)
        .all<{ occ: string }>();
      for (const r of results) pushOccurrences(out, cal, r.occ, from, to);
    }
  }
  return sortEvents(out);
}

/** Vorkommen im Lesefenster aller gewählten Kalender aus dem Cache. */
export async function assembleExternal(db: Db, cals: Calendar[], from: string, to: string): Promise<ExternalEvent[]> {
  const byUrl = new Map(cals.map(c => [c.url, c]));
  const { results } = await db
    .prepare('SELECT calendar_id, occ FROM ext_objects WHERE occ IS NOT NULL')
    .all<{ calendar_id: string; occ: string }>();
  const out: ExternalEvent[] = [];
  for (const r of results) {
    const cal = byUrl.get(r.calendar_id);
    if (cal) pushOccurrences(out, cal, r.occ, from, to);
  }
  return sortEvents(out);
}
