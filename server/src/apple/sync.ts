/** Ablauf des Apple-Abgleichs: Discovery, Rückrichtung, Lesen, Schreiben, Status speichern. */
import type { Db } from '../db';
import { kvGet, kvSet, kvDelete } from '../db';
import type { Data, ExternalEvent } from '../types';
import { todayIn } from '../time';
import { mutateDoc, loadDoc } from '../doc';
import { BudgetError, Calendar, CalDavClient, CalDavError, HttpFn, ICLOUD_ROOT, samePath } from '../caldav/client';
import { blockUid } from '../ics/generate';
import { applyPatches, buildDesired, diffWrite, Mapping, RemoteObject, ReverseResult, reverse } from './plan';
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
  /** ctag des Kalenders „AllPlan“ nach einem Lauf ohne eigene Schreibzugriffe → Rückrichtung überspringbar. */
  allplanCtag: 'apple_allplan_ctag',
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
    .prepare('SELECT block_id, href, etag, hash, extras, input FROM apple_blocks')
    .all<{ block_id: string; href: string; etag: string | null; hash: string; extras: string | null; input: string | null }>();
  return results.map(r => ({
    blockId: r.block_id, href: r.href, etag: r.etag, hash: r.hash,
    extras: r.extras ? (JSON.parse(r.extras) as string[]) : [], input: r.input,
  }));
}

async function saveMapping(db: Db, m: Mapping, now: number) {
  await db
    .prepare(
      'INSERT INTO apple_blocks (block_id, href, etag, hash, extras, input, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(block_id) DO UPDATE SET href = excluded.href, etag = excluded.etag, hash = excluded.hash, extras = excluded.extras, input = excluded.input, updated_at = excluded.updated_at',
    )
    .bind(m.blockId, m.href, m.etag, m.hash, m.extras.length ? JSON.stringify(m.extras) : null, m.input ?? null, now)
    .run();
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
  for (const m of mappings) {
    const e = etags.get(pathKey(m.href));
    const gone = !e || e.status === 404 || e.status === 410;
    if (!gone && e.etag && m.etag && e.etag === m.etag) continue;
    check.push(m);
    if (!gone && e.status >= 200 && e.status < 300) fetch.push(m.href);
  }
  if (!check.length) return NO_REVERSE;
  const remote: RemoteObject[] = [];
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
    created: 0, updated: 0, deleted: 0, forgotten: 0, movedFromApple: 0, deletedInApple: 0, extrasFromApple: 0,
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
    let allplanUrl = await kvGet<string>(db, K.allplan);
    let allplan = allplanUrl ? calendars.find(c => samePath(c.url, allplanUrl!)) : undefined;
    if (!allplan) allplan = calendars.find(c => c.name === ALLPLAN_CALENDAR_NAME && c.components.includes('VEVENT'));
    if (!allplan) {
      const url = newCalendarUrl(home);
      await client.mkcalendar(url, ALLPLAN_CALENDAR_NAME, ALLPLAN_CALENDAR_COLOR);
      allplan = { url, name: ALLPLAN_CALENDAR_NAME, color: ALLPLAN_CALENDAR_COLOR, components: ['VEVENT'] };
      calendars.push(allplan);
      // Vorhandene Zuordnungen gehörten zu einem nicht mehr existierenden Kalender
      await db.prepare('DELETE FROM apple_blocks').run();
      await kvDelete(db, K.allplanCtag);
    }
    allplanUrl = allplan.url;
    await kvSet(db, K.allplan, allplanUrl);
    await kvSet(db, K.calendars, calendars);

    const doc = await loadDoc(db);
    if (!doc.data) {
      summary.skipped = true;
      summary.message = 'Noch kein Datendokument gespeichert – die App muss zuerst einmal synchronisieren.';
      summary.ok = true;
      return summary;
    }

    // 2) Rückrichtung. Ist der ctag von „AllPlan“ seit einem Lauf ohne eigene Schreibzugriffe gleich, hat sich dort
    //    nichts geändert → keine Anfrage. Sonst erst nur ETags, dann nur Geändertes holen.
    let mappings = await loadMappings(db);
    const knownCtag = await kvGet<string>(db, K.allplanCtag);
    const skipReverse = !!allplan.ctag && knownCtag === allplan.ctag;
    const rev = skipReverse ? NO_REVERSE : await reverseIncremental(client, allplanUrl, doc.data, mappings, tz);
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

    // 4) Datendokument aktualisieren (Patches aus der Rückrichtung + external) – nur wenn es etwas zu tun gibt
    let data: Data = doc.data;
    summary.docVersion = doc.version;
    summary.externalEvents = (external ?? doc.data.external ?? []).length;
    if (rev.patches.size || external) {
      const extJson = external ? JSON.stringify(external) : '';
      const mut = await mutateDoc(db, d => {
        let changed = applyPatches(d, rev.patches);
        if (external && !sameEvents(d.external ?? [], external, extJson)) {
          d.external = external;
          changed = true;
          summary.externalChanged = true;
        }
        return changed;
      }, doc);
      summary.docVersion = mut.version;
      data = mut.data ?? doc.data;
    }
    await kvSet(db, K.readCache, read.state);

    // 5) Schreiben: Diff gegen Zuordnungen
    const mapById = new Map(mappings.map(m => [m.blockId, m]));
    const desired = await buildDesired(data, today, tz, mapById, now);
    // Nach der Rückrichtung entspricht der Inhalt bereits dem Kalender → Hash übernehmen, nichts schreiben
    for (const d of desired) {
      const u = updatedById.get(d.block.id);
      if (u) { u.hash = d.hash; u.input = d.input; mapById.set(u.blockId, u); }
    }
    for (const u of updatedById.values()) if (!removedIds.has(u.blockId)) await saveMapping(db, u, now);
    // Inhalt unverändert, nur Fingerabdruck neu (z. B. erster Lauf nach dem Update) → Fingerabdruck merken
    const inputs = desired.filter(d => {
      const m = mapById.get(d.block.id);
      return m && !updatedById.has(m.blockId) && m.hash === d.hash && m.input !== d.input;
    });
    if (inputs.length) {
      await db.batch(inputs.map(d => db.prepare('UPDATE apple_blocks SET input = ? WHERE block_id = ?').bind(d.input, d.block.id)));
      for (const d of inputs) mapById.get(d.block.id)!.input = d.input;
    }
    const plan = diffWrite(desired, [...mapById.values()], data, today);
    summary.pending = plan.create.length + plan.update.length + plan.remove.length;

    try {
      for (const m of plan.forget) {
        await deleteMapping(db, m.blockId);
        summary.forgotten++;
      }
      for (const m of plan.remove) {
        let st = await client.delete(m.href, m.etag ?? undefined);
        if (st === 412) st = await client.delete(m.href);
        await deleteMapping(db, m.blockId);
        summary.deleted++;
        summary.pending--;
      }
      for (const { desired: d, mapping: m } of plan.update) {
        const r = await client.put(m.href, d.ics, m.etag ?? '*');
        if (r.status === 412) {
          // In Apple Kalender geändert, seit wir nachgesehen haben → nächster Lauf übernimmt die Änderung zuerst.
          summary.warnings.push(`Block ${d.block.id}: zwischenzeitlich in Apple Kalender geändert, später erneut.`);
          continue;
        }
        await saveMapping(db, { ...m, etag: r.etag ?? null, hash: d.hash, input: d.input }, now);
        summary.updated++;
        summary.pending--;
      }
      for (const d of plan.create) {
        const href = new URL(`${encodeURIComponent(blockUid(d.block.id))}.ics`, allplanUrl).toString();
        let r = await client.put(href, d.ics);
        if (r.status === 412) r = await client.put(href, d.ics, '*'); // existiert schon (Zuordnung verloren)
        if (r.status === 412) { summary.warnings.push(`Block ${d.block.id}: konnte nicht angelegt werden.`); continue; }
        await saveMapping(db, { blockId: d.block.id, href, etag: r.etag ?? null, hash: d.hash, extras: [], input: d.input }, now);
        summary.created++;
        summary.pending--;
      }
    } catch (e) {
      if (!(e instanceof BudgetError)) throw e;
      summary.warnings.push('Anfragekontingent erschöpft – restliche Änderungen folgen beim nächsten Lauf.');
    }
    // Ohne eigene Schreibzugriffe bleibt der ctag von „AllPlan“ der vom Laufbeginn → nächster Lauf kann die
    // Rückrichtung überspringen, solange in Apple Kalender nichts geändert wird.
    const wrote = summary.created + summary.updated + summary.deleted > 0 || summary.pending > 0;
    if (!wrote && allplan.ctag) await kvSet(db, K.allplanCtag, allplan.ctag);
    else await kvDelete(db, K.allplanCtag);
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
