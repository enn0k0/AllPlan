/** Ablauf des Apple-Abgleichs: Discovery, Rückrichtung, Lesen, Schreiben, Status speichern. */
import type { Db } from '../db';
import { kvGet, kvSet, kvDelete } from '../db';
import type { Data, ExternalEvent } from '../types';
import { dayStartUtc, addDays, todayIn } from '../time';
import { mutateDoc, loadDoc } from '../doc';
import { BudgetError, Calendar, CalDavClient, CalDavError, HttpFn, samePath } from '../caldav/client';
import { eventsFromIcs } from '../ics/events';
import { blockUid } from '../ics/generate';
import { applyPatches, buildDesired, diffWrite, Mapping, readWindow, reverse } from './plan';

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
  readCache: 'apple_read_cache',
  lock: 'apple_lock',
} as const;

export interface SyncSummary {
  ok: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  skipped?: string;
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
}

export interface StoredStatus {
  lastSync?: string;
  lastSuccess?: string;
  lastError?: string | null;
  summary?: SyncSummary;
}

interface ReadCacheEntry { ctag?: string; day: string }

async function loadMappings(db: Db): Promise<Mapping[]> {
  const { results } = await db
    .prepare('SELECT block_id, href, etag, hash, extras FROM apple_blocks')
    .all<{ block_id: string; href: string; etag: string | null; hash: string; extras: string | null }>();
  return results.map(r => ({
    blockId: r.block_id, href: r.href, etag: r.etag, hash: r.hash,
    extras: r.extras ? (JSON.parse(r.extras) as string[]) : [],
  }));
}

async function saveMapping(db: Db, m: Mapping, now: number) {
  await db
    .prepare(
      'INSERT INTO apple_blocks (block_id, href, etag, hash, extras, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT(block_id) DO UPDATE SET href = excluded.href, etag = excluded.etag, hash = excluded.hash, extras = excluded.extras, updated_at = excluded.updated_at',
    )
    .bind(m.blockId, m.href, m.etag, m.hash, m.extras.length ? JSON.stringify(m.extras) : null, now)
    .run();
}

const deleteMapping = (db: Db, blockId: string) => db.prepare('DELETE FROM apple_blocks WHERE block_id = ?').bind(blockId).run();

const sortedJson = (ev: ExternalEvent[]) => JSON.stringify([...ev].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Kalenderliste holen; bei veraltetem calendar-home-set (404/401 o. Ä.) neu entdecken. */
async function calendarsWithDiscovery(db: Db, client: CalDavClient): Promise<{ home: string; calendars: Calendar[] }> {
  let home = await kvGet<string>(db, K.home);
  if (home) {
    try {
      return { home, calendars: await client.listCalendars(home) };
    } catch (e) {
      if (!(e instanceof CalDavError) || e.status === 401) throw e;
      await kvDelete(db, K.home);
    }
  }
  home = (await client.discover()).home;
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
    pending: 0, requests: 0, warnings: [],
  };

  const lock = await kvGet<number>(db, K.lock);
  if (lock && now - lock < LOCK_MS) {
    summary.skipped = 'Ein Abgleich läuft bereits.';
    summary.ok = true;
    return summary;
  }
  await kvSet(db, K.lock, now);

  let client: CalDavClient | undefined;
  try {
    if (!deps.appleId || !deps.applePassword) {
      throw new Error('APPLE_ID und APPLE_APP_PASSWORD sind nicht gesetzt (wrangler secret put …).');
    }
    client = new CalDavClient(deps.http, { username: deps.appleId, password: deps.applePassword }, deps.budget ?? DEFAULT_BUDGET);
    const today = todayIn(tz, now);

    // 1) Kalender entdecken, „AllPlan“ finden oder anlegen
    const { home, calendars } = await calendarsWithDiscovery(db, client);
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
    }
    allplanUrl = allplan.url;
    await kvSet(db, K.allplan, allplanUrl);
    await kvSet(db, K.calendars, calendars);

    const doc = await loadDoc(db);
    if (!doc.data) {
      summary.skipped = 'Noch kein Datendokument gespeichert – die App muss zuerst einmal synchronisieren.';
      summary.ok = true;
      return summary;
    }

    // 2) Rückrichtung: Zuordnungen per calendar-multiget prüfen
    let mappings = await loadMappings(db);
    const remote = [];
    for (let i = 0; i < mappings.length; i += 200) {
      remote.push(...(await client.multiget(allplanUrl, mappings.slice(i, i + 200).map(m => m.href))));
    }
    const rev = reverse(doc.data, mappings, remote, tz, samePath);
    summary.movedFromApple = rev.moved;
    summary.deletedInApple = rev.deleted;
    summary.extrasFromApple = rev.extrasTaken;
    for (const m of rev.removed) await deleteMapping(db, m.blockId);
    const updatedById = new Map(rev.updated.map(m => [m.blockId, m]));
    const removedIds = new Set(rev.removed.map(m => m.blockId));
    mappings = mappings.filter(m => !removedIds.has(m.blockId)).map(m => updatedById.get(m.blockId) ?? m);

    // 3) Gelesene Kalender
    const selected = (await kvGet<string[]>(db, K.read)) ?? [];
    const cache = (await kvGet<Record<string, ReadCacheEntry>>(db, K.readCache)) ?? {};
    const newCache: Record<string, ReadCacheEntry> = {};
    const win = readWindow(today);
    const external: ExternalEvent[] = [];
    const previous = doc.data.external ?? [];
    for (const href of selected) {
      const cal = calendars.find(c => samePath(c.url, href));
      if (!cal) { summary.warnings.push(`Kalender nicht mehr vorhanden: ${href}`); continue; }
      if (samePath(cal.url, allplanUrl)) continue;
      const old = previous.filter(e => e.calendarId === cal.url);
      const c = cache[cal.url];
      if (c && c.ctag && c.ctag === cal.ctag && c.day === today) {
        external.push(...old.map(e => ({ ...e, calendar: cal.name, ...(cal.color ? { color: cal.color } : {}) })));
        newCache[cal.url] = c;
        summary.calendarsRead++;
        continue;
      }
      try {
        const objs = await client.calendarQuery(cal.url, dayStartUtc(win.from, tz), dayStartUtc(addDays(win.to, 1), tz));
        const texts = objs.filter(o => o.status >= 200 && o.status < 300 && o.data).map(o => o.data!);
        external.push(...eventsFromIcs(texts, { tz, from: win.from, to: win.to, calendar: cal.name, calendarId: cal.url, color: cal.color }));
        newCache[cal.url] = { ctag: cal.ctag, day: today };
        summary.calendarsRead++;
      } catch (e) {
        if (e instanceof BudgetError || (e instanceof CalDavError && e.status === 401)) throw e;
        summary.warnings.push(`${cal.name}: ${errMsg(e)}`);
        external.push(...old);
      }
    }
    await kvSet(db, K.readCache, newCache);
    summary.externalEvents = external.length;

    // 4) Datendokument aktualisieren (Patches aus der Rückrichtung + external)
    const extJson = sortedJson(external);
    const mut = await mutateDoc(db, d => {
      let changed = applyPatches(d, rev.patches);
      if (sortedJson(d.external ?? []) !== extJson) {
        d.external = external;
        changed = true;
        summary.externalChanged = true;
      }
      return changed;
    });
    summary.docVersion = mut.version;
    const data: Data = mut.data ?? doc.data;

    // 5) Schreiben: Diff gegen Zuordnungen
    const mapById = new Map(mappings.map(m => [m.blockId, m]));
    const desired = await buildDesired(data, today, tz, mapById, now);
    // Nach der Rückrichtung entspricht der Inhalt bereits dem Kalender → Hash übernehmen, nichts schreiben
    for (const d of desired) {
      const u = updatedById.get(d.block.id);
      if (u) { u.hash = d.hash; mapById.set(u.blockId, u); }
    }
    for (const u of updatedById.values()) if (!removedIds.has(u.blockId)) await saveMapping(db, u, now);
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
        await saveMapping(db, { ...m, etag: r.etag ?? null, hash: d.hash }, now);
        summary.updated++;
        summary.pending--;
      }
      for (const d of plan.create) {
        const href = new URL(`${encodeURIComponent(blockUid(d.block.id))}.ics`, allplanUrl).toString();
        let r = await client.put(href, d.ics);
        if (r.status === 412) r = await client.put(href, d.ics, '*'); // existiert schon (Zuordnung verloren)
        if (r.status === 412) { summary.warnings.push(`Block ${d.block.id}: konnte nicht angelegt werden.`); continue; }
        await saveMapping(db, { blockId: d.block.id, href, etag: r.etag ?? null, hash: d.hash, extras: [] }, now);
        summary.created++;
        summary.pending--;
      }
    } catch (e) {
      if (!(e instanceof BudgetError)) throw e;
      summary.warnings.push('Anfragekontingent erschöpft – restliche Änderungen folgen beim nächsten Lauf.');
    }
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
      };
      await kvSet(db, K.status, status);
      await kvDelete(db, K.lock);
    }
  }
  return summary;
}
