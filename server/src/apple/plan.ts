/**
 * Reine Logik des Apple-Abgleichs (ohne Netzwerk/DB): welche Blöcke geschrieben werden, Diff gegen die
 * gespeicherte Zuordnung und die Rückrichtung (Änderungen aus Apple Kalender in Blöcke übernehmen).
 */
import type { Block, CalendarExtras, Data } from '../types';
import { addDays, toDateMin, wallToUtc, weekStartOf } from '../time';
import { blockTitle, blockToIcs, effectiveExtras } from '../ics/generate';
import { alarmMinutesOf, eventInfo, eventTimes } from '../ics/events';
import { findComponents, parseIcs } from '../ics/parse';
import { foreignLines } from '../ics/generate';
import { toHex } from '../auth';

export const WRITE_PAST_DAYS = 7;
export const WRITE_FUTURE_DAYS = 28;
export const READ_PAST_DAYS = 7;
export const READ_FUTURE_DAYS = 56;

export interface Mapping {
  blockId: string;
  href: string;
  etag: string | null;
  hash: string;
  extras: string[];
  /** Fingerabdruck der Eingaben beim letzten Schreiben/Prüfen (siehe `blockInput`). */
  input?: string | null;
}

export interface Desired {
  block: Block;
  /** Leer, wenn der Block unverändert ist (Fingerabdruck gleich) – dann wird er auch nicht geschrieben. */
  ics: string;
  hash: string;
  input: string;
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
  return quickHash(JSON.stringify([GENERATOR_VERSION, tz, b, blockTitle(data, b), effectiveExtras(data, b), extras ?? []]));
}

export async function buildDesired(data: Data, today: string, tz: string, mappings: Map<string, Mapping>, now = Date.now()): Promise<Desired[]> {
  const out: Desired[] = [];
  for (const b of blocksToWrite(data, today)) {
    const m = mappings.get(b.id);
    const input = blockInput(data, b, tz, m?.extras);
    if (m && m.input === input) {
      out.push({ block: b, ics: '', hash: m.hash, input });
      continue;
    }
    const { ics, stable } = blockToIcs(data, b, tz, { now, extras: m?.extras });
    out.push({ block: b, ics, hash: await hashText(stable), input });
  }
  return out;
}

export interface WritePlan {
  create: Desired[];
  update: Array<{ desired: Desired; mapping: Mapping }>;
  /** Im Kalender löschen (Block entfernt, übersprungen, verpasst oder aus dem Fenster in die Zukunft verschoben). */
  remove: Mapping[];
  /** Nur die Zuordnung vergessen: Block liegt inzwischen vor dem Fenster und bleibt als Verlauf im Kalender. */
  forget: Mapping[];
}

export function diffWrite(desired: Desired[], mappings: Mapping[], data: Data, today: string): WritePlan {
  const byId = new Map(mappings.map(m => [m.blockId, m]));
  const want = new Set(desired.map(d => d.block.id));
  const plan: WritePlan = { create: [], update: [], remove: [], forget: [] };
  for (const d of desired) {
    const m = byId.get(d.block.id);
    if (!m) plan.create.push(d);
    else if (m.hash !== d.hash) plan.update.push({ desired: d, mapping: m });
  }
  const from = writeWindow(today).from;
  for (const m of mappings) {
    if (want.has(m.blockId)) continue;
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

export interface ReverseResult {
  /** Änderungen je Block-ID (werden auf das Datendokument angewendet). */
  patches: Map<string, Partial<Block>>;
  /** Zuordnungen mit neuem ETag / neuen fremden Zeilen. */
  updated: Mapping[];
  /** Zuordnungen, deren Ereignis in Apple Kalender gelöscht wurde. */
  removed: Mapping[];
  moved: number;
  deleted: number;
  extrasTaken: number;
}

const sameAlarms = (a?: number[], b?: number[]) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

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

    const info = eventInfo(ev);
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
