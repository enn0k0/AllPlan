/** Ablauf des Apple-Abgleichs: Discovery, Rückrichtung, Lesen, Schreiben, Status speichern. */
import type { Db } from '../db';
import { kvGet, kvSet, kvDelete } from '../db';
import type { AppleCalendarInfo, Data, ExternalEvent } from '../types';
import { todayIn } from '../time';
import { mutateDoc, loadDoc } from '../doc';
import { BudgetError, Calendar, CalDavClient, CalDavError, HttpFn, ICLOUD_ROOT, isAllPlanHref, samePath } from '../caldav/client';
import { findComponents, parseIcs, prop } from '../ics/parse';
import { allDayEventOf, applyEventPatches, applyPatches, buildDesired, Desired, diffWrite, isEventKey, Mapping, RemoteObject, ReverseResult, reverse, WriteTargets } from './plan';
import { compareEvents, DEFAULT_PARSE_BUDGET, pathKey, READ_STATE_KEY, readCalendars } from './read';

export const ALLPLAN_CALENDAR_NAME = 'AllPlan';
export const ALLPLAN_CALENDAR_COLOR = '#2F7DE1';
/** Workers Free erlaubt 50 Unteranfragen je Aufruf; etwas Reserve lassen. */
export const DEFAULT_BUDGET = 45;
const LOCK_MS = 5 * 60_000;

export const K = {
  home: 'apple_home',
  calendars: 'apple_calendars',
  read: 'apple_read',
  allplan: 'apple_allplan_url',
  status: 'apple_status',
  readCache: READ_STATE_KEY,
  /** (veraltet, nur noch zum Aufräumen) ctag von „AllPlan“; ersetzt durch `writeCtags`. */
  allplanCtag: 'apple_allplan_ctag',
  /**
   * ctag je Kalender mit AllPlan-Objekten nach einem Lauf ohne eigene Schreibzugriffe dort → Rückrichtung für
   * diesen Kalender überspringbar, solange sich sein ctag nicht ändert.
   */
  writeCtags: 'apple_write_ctags',
  /** Kalender, die ein Schreiben mit 403 abgelehnt haben → vorerst „AllPlan“ verwenden ({ url: Zeitpunkt }). */
  denied: 'apple_denied',
  lock: 'apple_lock',
  /** Einstellungen { enabled, mode } (POST /api/apple/settings). */
  settings: 'apple_settings',
} as const;

export type AppleMode = 'auto' | 'manual';

export interface AppleSettings {
  enabled: boolean;
  mode: AppleMode;
}

export const DEFAULT_APPLE_SETTINGS: AppleSettings = { enabled: false, mode: 'auto' };

export async function loadAppleSettings(db: Db): Promise<AppleSettings> {
  const s = await kvGet<Partial<AppleSettings>>(db, K.settings);
  return {
    enabled: typeof s?.enabled === 'boolean' ? s.enabled : DEFAULT_APPLE_SETTINGS.enabled,
    mode: s?.mode === 'manual' || s?.mode === 'auto' ? s.mode : DEFAULT_APPLE_SETTINGS.mode,
  };
}

/** Lesefortschritt: schon ausgewertete und gesamte Termine (CalDAV-Ressourcen) der gelesenen Kalender. */
export interface SyncProgress {
  done: number;
  total: number;
}

export interface SyncSummary {
  ok: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  /** true, wenn der Lauf nichts getan hat; der Grund steht in `message` (bzw. bei `ok: false` in `error`). */
  skipped?: boolean;
  message?: string;
  calendarsRead: number;
  externalEvents: number;
  externalChanged: boolean;
  created: number;
  updated: number;
  deleted: number;
  /** In einen anderen Kalender verschoben (Zuweisung an Ziel/Aufgabe/Termin geändert oder Ausweichen auf „AllPlan“). */
  moved: number;
  forgotten: number;
  movedFromApple: number;
  deletedInApple: number;
  extrasFromApple: number;
  /** Änderungen, die wegen des Anfragekontingents erst im nächsten Lauf übertragen werden. */
  pending: number;
  /** Lesen: in diesem Lauf ausgewertete Termine (CalDAV-Ressourcen) und verbrauchtes Rechenbudget. */
  parsed: number;
  parseWork: number;
  parseBudget: number;
  /** Lesen: Termine der gewählten Kalender insgesamt und davon noch nicht (vollständig) ausgewertet. */
  readTotal: number;
  readPending: number;
  /** Nur solange der Lesecache noch nicht vollständig ist, z. B. { done: 120, total: 340 }. */
  progress?: SyncProgress;
  docVersion?: number;
  requests: number;
  warnings: string[];
}

export interface SyncDeps {
  db: Db;
  http: HttpFn;
  tz: string;
  appleId?: string;
  applePassword?: string;
  now?: number;
  budget?: number;
  /** Rechenbudget für das Auswerten von Terminen je Lauf (PARSE_BUDGET). */
  parseBudget?: number;
  /** Einstieg für die Discovery (nur Entwicklung: APPLE_CALDAV_URL), Standard https://caldav.icloud.com/. */
  root?: string;
}

export interface StoredStatus {
  lastSync?: string;
  lastSuccess?: string;
  lastError?: string | null;
  summary?: SyncSummary;
  /** Lesefortschritt des letzten Laufs, der bis zum Lesen kam; bleibt über Fehlläufe hinweg erhalten. */
  progress?: SyncProgress | null;
}

async function loadMappings(db: Db): Promise<Mapping[]> {
  const { results } = await db
    .prepare('SELECT block_id, href, etag, hash, extras, input, calendar FROM apple_blocks')
    .all<{ block_id: string; href: string; etag: string | null; hash: string; extras: string | null; input: string | null; calendar: string | null }>();
  return results.map(r => ({
    blockId: r.block_id, href: r.href, etag: r.etag, hash: r.hash,
    extras: r.extras ? (JSON.parse(r.extras) as string[]) : [], input: r.input, calendar: r.calendar ?? null,
  }));
}

async function saveMapping(db: Db, m: Mapping, now: number) {
  await db
    .prepare(
      'INSERT INTO apple_blocks (block_id, href, etag, hash, extras, input, calendar, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(block_id) DO UPDATE SET href = excluded.href, etag = excluded.etag, hash = excluded.hash, extras = excluded.extras, input = excluded.input, calendar = excluded.calendar, updated_at = excluded.updated_at',
    )
    .bind(m.blockId, m.href, m.etag, m.hash, m.extras.length ? JSON.stringify(m.extras) : null, m.input ?? null, m.calendar ?? null, now)
    .run();
}

/** Abgelehnte Kalender (403) werden nach dieser Zeit erneut versucht (Rechte können sich ändern). */
const DENIED_MS = 24 * 3600_000;

/** Kalenderliste für das Datendokument (`data.appleCalendars`): „AllPlan“ zuerst, dann beschreibbare Kalender. */
export function appleCalendarList(allplan: Calendar, writable: Calendar[]): AppleCalendarInfo[] {
  const info = (c: Calendar, own: boolean): AppleCalendarInfo => ({
    id: c.url, name: c.name, ...(c.color && /^#[0-9a-fA-F]{6}$/.test(c.color) ? { color: c.color } : {}), ...(own ? { allplan: true as const } : {}),
  });
  return [info(allplan, true), ...writable.map(c => info(c, false))];
}

/**
 * Prüft vor dem Überschreiben eines vorhandenen Objekts (412 beim Anlegen) in einem Kalender des Nutzers, ob es
 * wirklich von AllPlan stammt (gleiche UID). Im Kalender „AllPlan“ ist das nicht nötig.
 */
async function isOwnObject(client: CalDavClient, calUrl: string, href: string, uid: string): Promise<boolean> {
  const [o] = await client.multiget(calUrl, [href]);
  if (!o?.data) return false;
  const ev = findComponents(parseIcs(o.data), 'VEVENT')[0];
  return !!ev && prop(ev, 'UID')?.value.trim() === uid;
}

const NO_REVERSE: ReverseResult = { patches: new Map(), updated: [], removed: [], moved: 0, deleted: 0, extrasTaken: 0 };

/**
 * Rückrichtung sparsam: zuerst nur die ETags der Zuordnungen holen (calendar-multiget ohne calendar-data),
 * dann nur geänderte Objekte vollständig. Fehlende/404 = in Apple Kalender gelöscht.
 */
async function reverseIncremental(client: CalDavClient, calUrl: string, data: Data, mappings: Mapping[], tz: string): Promise<ReverseResult> {
  if (!mappings.length) return NO_REVERSE;
  const etags = new Map<string, { etag?: string; status: number }>();
  for (let i = 0; i < mappings.length; i += 200) {
    for (const e of await client.multigetEtags(calUrl, mappings.slice(i, i + 200).map(m => m.href))) etags.set(pathKey(e.href), e);
  }
  const check: Mapping[] = [];
  const fetch: string[] = [];
  const remote: RemoteObject[] = [];
  for (const m of mappings) {
    const e = etags.get(pathKey(m.href));
    const gone = !e || e.status === 404 || e.status === 410;
    if (!gone && e.etag && m.etag && e.etag === m.etag) continue;
    check.push(m);
    if (gone || e.status < 200 || e.status >= 300) continue;
    // Feste Termine brauchen nur den neuen ETag (sie werden mit der AllPlan-Fassung überschrieben) – außer
    // ganztägige einmalige: deren neue Tage werden übernommen (allDayFromApple)
    if (isEventKey(m.blockId) && !allDayEventOf(data, m.blockId)) remote.push({ href: m.href, status: e.status, etag: e.etag });
    else fetch.push(m.href);
  }
  if (!check.length) return NO_REVERSE;
  for (let i = 0; i < fetch.length; i += 50) remote.push(...(await client.multiget(calUrl, fetch.slice(i, i + 50))));
  return reverse(data, check, remote, tz, samePath);
}

const deleteMapping = (db: Db, blockId: string) => db.prepare('DELETE FROM apple_blocks WHERE block_id = ?').bind(blockId).run();

const sortedJson = (ev: ExternalEvent[]) => JSON.stringify([...ev].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));

/**
 * Gleiche Termine? `b` ist nach `compareEvents` sortiert. Ist `a` es auch (der Normalfall, seit der Server so
 * sortiert), genügt ein Textvergleich; sonst (ältere Dokumente) unabhängig von der Reihenfolge vergleichen.
 */
function sameEvents(a: ExternalEvent[], b: ExternalEvent[], bJson: string): boolean {
  if (a.length !== b.length) return false;
  let sorted = true;
  for (let i = 1; i < a.length && sorted; i++) if (compareEvents(a[i - 1], a[i]) > 0) sorted = false;
  return sorted ? JSON.stringify(a) === bJson : sortedJson(a) === sortedJson(b);
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Kalenderliste holen; bei veraltetem calendar-home-set (404/401 o. Ä.) neu entdecken. */
async function calendarsWithDiscovery(db: Db, client: CalDavClient, root: string): Promise<{ home: string; calendars: Calendar[] }> {
  let home = await kvGet<string>(db, K.home);
  if (home) {
    try {
      return { home, calendars: await client.listCalendars(home) };
    } catch (e) {
      if (!(e instanceof CalDavError) || e.status === 401) throw e;
      await kvDelete(db, K.home);
    }
  }
  home = (await client.discover(root)).home;
  await kvSet(db, K.home, home);
  return { home, calendars: await client.listCalendars(home) };
}

function newCalendarUrl(home: string): string {
  const base = home.endsWith('/') ? home : `${home}/`;
  return new URL(`allplan-${crypto.randomUUID()}/`, base).toString();
}

/**
 * Führt einen vollständigen Abgleich aus. Wirft nie: Fehler landen im Status (kv apple_status) und in der Rückgabe.
 */
export async function runAppleSync(deps: SyncDeps): Promise<SyncSummary> {
  const { db, tz } = deps;
  const now = deps.now ?? Date.now();
  const summary: SyncSummary = {
    ok: false, startedAt: new Date(now).toISOString(), calendarsRead: 0, externalEvents: 0, externalChanged: false,
    created: 0, updated: 0, deleted: 0, moved: 0, forgotten: 0, movedFromApple: 0, deletedInApple: 0, extrasFromApple: 0,
    pending: 0, parsed: 0, parseWork: 0, parseBudget: deps.parseBudget ?? DEFAULT_PARSE_BUDGET, readTotal: 0, readPending: 0,
    requests: 0, warnings: [],
  };

  const lock = await kvGet<number>(db, K.lock);
  if (lock && now - lock < LOCK_MS) {
    summary.skipped = true;
    summary.message = 'Ein Abgleich läuft bereits.';
    summary.ok = true;
    return summary;
  }
  await kvSet(db, K.lock, now);

  let client: CalDavClient | undefined;
  let readDone = false;
  try {
    if (!deps.appleId || !deps.applePassword) {
      throw new Error('APPLE_ID und APPLE_APP_PASSWORD sind nicht gesetzt (wrangler secret put …).');
    }
    client = new CalDavClient(deps.http, { username: deps.appleId, password: deps.applePassword }, deps.budget ?? DEFAULT_BUDGET, deps.root ?? ICLOUD_ROOT);
    const today = todayIn(tz, now);

    // 1) Kalender entdecken, „AllPlan“ finden oder anlegen
    const { home, calendars } = await calendarsWithDiscovery(db, client, deps.root ?? ICLOUD_ROOT);
    const storedAllplan = await kvGet<string>(db, K.allplan);
    let allplan = storedAllplan ? calendars.find(c => samePath(c.url, storedAllplan)) : undefined;
    if (!allplan) allplan = calendars.find(c => c.name === ALLPLAN_CALENDAR_NAME && c.components.includes('VEVENT'));
    if (!allplan) {
      const url = newCalendarUrl(home);
      await client.mkcalendar(url, ALLPLAN_CALENDAR_NAME, ALLPLAN_CALENDAR_COLOR);
      allplan = { url, name: ALLPLAN_CALENDAR_NAME, color: ALLPLAN_CALENDAR_COLOR, components: ['VEVENT'] };
      calendars.push(allplan);
    }
    if (storedAllplan && !samePath(storedAllplan, allplan.url)) {
      // Zuordnungen im früheren (nicht mehr vorhandenen) Kalender „AllPlan“ sind hinfällig. Zuordnungen in Kalendern
      // des Nutzers bleiben erhalten – sonst entstünden dort Doppel.
      await db.prepare('DELETE FROM apple_blocks WHERE calendar IS NULL').run();
    }
    const allplanUrl = allplan.url;
    await kvSet(db, K.allplan, allplanUrl);
    await kvSet(db, K.calendars, calendars);

    // Beschreibbare Kalender des Nutzers (Ziel für zugewiesene Ziele/Aufgaben/Termine); mit 403 abgelehnte
    // Kalender werden einen Tag lang übersprungen
    const denied: Record<string, number> = {};
    for (const [u, t] of Object.entries((await kvGet<Record<string, number>>(db, K.denied)) ?? {})) if (now - t < DENIED_MS) denied[u] = t;
    const isDenied = (u: string) => Object.keys(denied).some(d => samePath(d, u));
    const writable = calendars.filter(c =>
      c.components.includes('VEVENT') && c.writable !== false && !samePath(c.url, allplanUrl) && !isDenied(c.url));
    const targets: WriteTargets = { allplanUrl, writable };
    const calList = appleCalendarList(allplan, writable);
    const findCal = (u: string) => calendars.find(c => samePath(c.url, u));
    const calOf = (m: Mapping) => findCal(m.calendar ?? allplanUrl)?.url ?? m.calendar ?? allplanUrl;

    const doc = await loadDoc(db);
    if (!doc.data) {
      summary.skipped = true;
      summary.message = 'Noch kein Datendokument gespeichert – die App muss zuerst einmal synchronisieren.';
      summary.ok = true;
      return summary;
    }

    // 2) Rückrichtung je Kalender mit AllPlan-Objekten. Ist sein ctag seit einem Lauf ohne eigene Schreibzugriffe
    //    gleich, hat sich dort nichts geändert → keine Anfrage. Sonst erst nur ETags, dann nur Geändertes holen.
    let mappings = await loadMappings(db);
    // Zuordnungen in Kalendern, die es nicht mehr gibt (in Apple gelöscht): vergessen; die Einträge werden im
    // Zielkalender neu angelegt (die Blöcke bleiben unverändert)
    const orphans = mappings.filter(m => m.calendar && !findCal(m.calendar));
    if (orphans.length) {
      await db.batch(orphans.map(m => db.prepare('DELETE FROM apple_blocks WHERE block_id = ?').bind(m.blockId)));
      summary.forgotten += orphans.length;
      summary.warnings.push(`${orphans.length} Einträge lagen in einem nicht mehr vorhandenen Kalender und werden neu angelegt.`);
      mappings = mappings.filter(m => !orphans.includes(m));
    }
    const knownCtags = (await kvGet<Record<string, string>>(db, K.writeCtags)) ?? {};
    const groups = new Map<string, Mapping[]>();
    for (const m of mappings) {
      const u = calOf(m);
      const g = groups.get(u);
      if (g) g.push(m); else groups.set(u, [m]);
    }
    /** Kalender, deren AllPlan-Objekte beim jetzigen ctag vollständig geprüft sind. */
    const verified = new Set<string>();
    const rev: ReverseResult = { patches: new Map(), updated: [], removed: [], moved: 0, deleted: 0, extrasTaken: 0 };
    for (const [url, group] of groups) {
      const cal = findCal(url);
      if (cal?.ctag && knownCtags[url] === cal.ctag) { verified.add(url); continue; }
      try {
        const r = await reverseIncremental(client, url, doc.data, group, tz);
        for (const [k, p] of r.patches) rev.patches.set(k, p);
        for (const [k, p] of r.eventPatches ?? []) (rev.eventPatches ??= new Map()).set(k, p);
        rev.updated.push(...r.updated);
        rev.removed.push(...r.removed);
        rev.moved += r.moved;
        rev.deleted += r.deleted;
        rev.extrasTaken += r.extrasTaken;
        verified.add(url);
      } catch (e) {
        // Fehler im Kalender „AllPlan“ (und 401) beenden den Lauf wie bisher; ein Kalender des Nutzers wird übersprungen
        if (url === allplanUrl || !(e instanceof CalDavError) || e.status === 401) throw e;
        summary.warnings.push(`Kalender „${cal?.name ?? url}“: ${errMsg(e)}`);
      }
    }
    summary.movedFromApple = rev.moved;
    summary.deletedInApple = rev.deleted;
    summary.extrasFromApple = rev.extrasTaken;
    for (const m of rev.removed) await deleteMapping(db, m.blockId);
    const updatedById = new Map(rev.updated.map(m => [m.blockId, m]));
    const removedIds = new Set(rev.removed.map(m => m.blockId));
    mappings = mappings.filter(m => !removedIds.has(m.blockId)).map(m => updatedById.get(m.blockId) ?? m);

    // 3) Gelesene Kalender: inkrementell aus dem Cache, nur Geändertes holen und auswerten (Rechenbudget)
    const read = await readCalendars({
      db, client, tz, today, now, calendars, allplanUrl,
      selected: (await kvGet<string[]>(db, K.read)) ?? [],
      parseBudget: summary.parseBudget,
      previous: doc.data.external,
    });
    summary.warnings.push(...read.warnings);
    summary.calendarsRead = read.calendarsRead;
    summary.parsed = read.parsed;
    summary.parseWork = read.parseWork;
    summary.readTotal = read.total;
    summary.readPending = read.pending;
    if (read.pending > 0 || !read.complete) {
      summary.progress = { done: Math.max(0, read.total - read.pending), total: read.total };
    }
    readDone = true;
    const external = read.external;

    // 4) Datendokument aktualisieren (Patches aus der Rückrichtung, external, Liste der beschreibbaren Kalender) –
    //    nur wenn es etwas zu tun gibt
    let data: Data = doc.data;
    summary.docVersion = doc.version;
    summary.externalEvents = (external ?? doc.data.external ?? []).length;
    const calJson = JSON.stringify(calList);
    const calsChanged = (d: Data) => JSON.stringify(d.appleCalendars ?? null) !== calJson;
    if (rev.patches.size || rev.eventPatches?.size || external || calsChanged(doc.data)) {
      const extJson = external ? JSON.stringify(external) : '';
      const mut = await mutateDoc(db, d => {
        let changed = applyPatches(d, rev.patches);
        if (applyEventPatches(d, rev.eventPatches)) changed = true;
        if (external && !sameEvents(d.external ?? [], external, extJson)) {
          d.external = external;
          changed = true;
          summary.externalChanged = true;
        }
        if (calsChanged(d)) {
          d.appleCalendars = calList;
          changed = true;
        }
        return changed;
      }, doc);
      summary.docVersion = mut.version;
      data = mut.data ?? doc.data;
    }
    await kvSet(db, K.readCache, read.state);

    // 5) Schreiben: Diff gegen Zuordnungen
    const mapById = new Map(mappings.map(m => [m.blockId, m]));
    const desired = await buildDesired(data, today, tz, mapById, now, targets);
    // Nach der Rückrichtung entspricht der Inhalt eines Blocks bereits dem Kalender → Hash übernehmen, nichts
    // schreiben. Feste Termine nicht: dort wird die Änderung aus Apple mit der AllPlan-Fassung überschrieben.
    for (const d of desired) {
      if (isEventKey(d.key)) continue;
      const u = updatedById.get(d.key);
      if (u) { u.hash = d.hash; u.input = d.input; mapById.set(u.blockId, u); }
    }
    for (const u of updatedById.values()) if (!removedIds.has(u.blockId)) await saveMapping(db, u, now);
    // Inhalt unverändert, nur Fingerabdruck neu (z. B. erster Lauf nach dem Update) → Fingerabdruck merken
    const inputs = desired.filter(d => {
      const m = mapById.get(d.key);
      return m && !updatedById.has(m.blockId) && m.hash === d.hash && m.input !== d.input;
    });
    if (inputs.length) {
      await db.batch(inputs.map(d => db.prepare('UPDATE apple_blocks SET input = ? WHERE block_id = ?').bind(d.input, d.key)));
      for (const d of inputs) mapById.get(d.key)!.input = d.input;
    }
    const plan = diffWrite(desired, [...mapById.values()], data, today);
    summary.pending = plan.create.length + plan.update.length + plan.remove.length + plan.move.length;

    /** Kalender, in die dieser Lauf geschrieben hat (ihr ctag hat sich dadurch geändert). */
    const wrote = new Set<string>();
    const nameOf = (u: string | null) => (u ? findCal(u)?.name ?? u : allplan.name);
    const label = (d: Desired) => (d.occ ? `Termin ${d.occ.event.id} am ${d.occ.date}` : `Block ${d.key}`);
    const is403 = (e: unknown) => e instanceof CalDavError && e.status === 403;
    const deny = async (u: string) => {
      if (!isDenied(u)) {
        denied[u] = now;
        await kvSet(db, K.denied, denied);
      }
      summary.warnings.push(`Kalender „${nameOf(u)}“ ist nicht beschreibbar (403) – AllPlan verwendet stattdessen „${allplan.name}“.`);
    };

    /**
     * Löscht ein AllPlan-Objekt (nur über eine Zuordnung und nur mit AllPlan-Dateinamen). Verweigert ein Kalender
     * des Nutzers das Löschen (403), bleibt das Objekt dort stehen; die Zuordnung wird trotzdem vergessen.
     */
    const removeObject = async (m: Mapping) => {
      if (isAllPlanHref(m.href)) {
        try {
          const st = await client!.delete(m.href, m.etag ?? undefined);
          if (st === 412) await client!.delete(m.href);
          wrote.add(calOf(m));
        } catch (e) {
          if (!m.calendar || !is403(e)) throw e;
          await deny(m.calendar);
          summary.warnings.push(`Ein AllPlan-Termin im Kalender „${nameOf(m.calendar)}“ konnte nicht entfernt werden.`);
        }
      }
      await deleteMapping(db, m.blockId);
    };

    /** Legt ein Objekt im Zielkalender an; bei 403 in einem Kalender des Nutzers stattdessen in „AllPlan“. */
    const createObject = async (d: Desired, extras: string[]): Promise<boolean> => {
      let cal = d.calendar;
      for (;;) {
        const base = cal ?? allplanUrl;
        const href = new URL(`${encodeURIComponent(d.uid)}.ics`, base).toString();
        try {
          let r = await client!.put(href, d.ics);
          // Existiert schon (Zuordnung verloren): in „AllPlan“ überschreiben; in Kalendern des Nutzers nur, wenn das
          // vorhandene Objekt nachweislich von AllPlan stammt (gleiche UID)
          if (r.status === 412 && (cal === null || (await isOwnObject(client!, base, href, d.uid)))) r = await client!.put(href, d.ics, '*');
          if (r.status === 412) { summary.warnings.push(`${label(d)}: konnte nicht angelegt werden.`); return false; }
          wrote.add(findCal(base)?.url ?? base);
          await saveMapping(db, { blockId: d.key, href, etag: r.etag ?? null, hash: d.hash, extras, input: d.input, calendar: cal }, now);
          return true;
        } catch (e) {
          if (cal === null || !is403(e)) throw e;
          await deny(cal);
          cal = null;
        }
      }
    };

    try {
      for (const m of plan.forget) {
        await deleteMapping(db, m.blockId);
        summary.forgotten++;
      }
      for (const m of plan.remove) {
        await removeObject(m);
        summary.deleted++;
        summary.pending--;
      }
      // Kalender gewechselt: erst im alten Kalender löschen (gleiche UID in zwei Kalendern vermeiden), dann anlegen
      for (const { desired: d, mapping: m } of plan.move) {
        await removeObject(m);
        if (!(await createObject(d, m.extras))) continue;
        summary.moved++;
        summary.pending--;
      }
      for (const { desired: d, mapping: m } of plan.update) {
        let r: { status: number; etag?: string };
        try {
          r = await client.put(m.href, d.ics, m.etag ?? '*');
        } catch (e) {
          if (!m.calendar || !is403(e)) throw e;
          await deny(m.calendar); // nächster Lauf verschiebt den Eintrag nach „AllPlan“
          continue;
        }
        if (r.status === 412) {
          // In Apple Kalender geändert, seit wir nachgesehen haben → nächster Lauf übernimmt die Änderung zuerst.
          summary.warnings.push(`${label(d)}: zwischenzeitlich in Apple Kalender geändert, später erneut.`);
          continue;
        }
        wrote.add(calOf(m));
        await saveMapping(db, { ...m, etag: r.etag ?? null, hash: d.hash, input: d.input }, now);
        summary.updated++;
        summary.pending--;
      }
      for (const d of plan.create) {
        if (!(await createObject(d, []))) continue;
        summary.created++;
        summary.pending--;
      }
    } catch (e) {
      if (!(e instanceof BudgetError)) throw e;
      summary.warnings.push('Anfragekontingent erschöpft – restliche Änderungen folgen beim nächsten Lauf.');
    }
    // Ohne eigene Schreibzugriffe bleibt der ctag eines Kalenders der vom Laufbeginn → nächster Lauf kann die
    // Rückrichtung dort überspringen, solange in Apple Kalender nichts geändert wird.
    const ctags: Record<string, string> = {};
    if (summary.pending === 0) {
      for (const u of verified) {
        const c = findCal(u);
        if (c?.ctag && !wrote.has(u)) ctags[u] = c.ctag;
      }
    }
    if (Object.keys(ctags).length) await kvSet(db, K.writeCtags, ctags);
    else if (Object.keys(knownCtags).length) await kvDelete(db, K.writeCtags);
    summary.ok = true;
  } catch (e) {
    summary.ok = false;
    summary.error = errMsg(e);
  } finally {
    summary.requests = client?.requests ?? 0;
    summary.finishedAt = new Date().toISOString();
    {
      const prev = (await kvGet<StoredStatus>(db, K.status)) ?? {};
      const status: StoredStatus = {
        lastSync: summary.startedAt,
        lastSuccess: summary.ok ? summary.startedAt : prev.lastSuccess,
        lastError: summary.ok ? null : summary.error,
        summary,
        progress: readDone ? summary.progress ?? null : prev.progress ?? null,
      };
      await kvSet(db, K.status, status);
      await kvDelete(db, K.lock);
    }
  }
  return summary;
}
