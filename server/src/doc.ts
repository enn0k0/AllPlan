/** Benannte Dokumente mit Versionsnummer und optimistischer Sperre (Tabelle `docs`). */
import type { Db } from './db';
import type { Data } from './types';

export const MAX_DOC_BYTES = 1_000_000;

/** Das Planer-Dokument (gesamtes `Data`-Objekt der App); nur dieses gleicht der Apple-Abgleich ab. */
export const PLANNER = 'planner';

/** Erlaubte Dokumentnamen, z. B. `planner`, `rewards`, `finance`. */
export const DOC_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;

export interface StoredDoc {
  version: number;
  updatedAt: string | null;
  data: Data | null;
}

export async function loadDoc(db: Db, name = PLANNER): Promise<StoredDoc> {
  const row = await db
    .prepare('SELECT version, updated_at, json FROM docs WHERE name = ?')
    .bind(name)
    .first<{ version: number; updated_at: string; json: string }>();
  if (!row) return { version: 0, updatedAt: null, data: null };
  return { version: Number(row.version), updatedAt: row.updated_at, data: JSON.parse(row.json) as Data };
}

export type SaveResult = { ok: true; version: number; updatedAt: string } | { ok: false; current: StoredDoc };

/** Speichert nur, wenn die gespeicherte Version noch baseVersion ist (0 = noch nichts gespeichert). */
export async function saveDoc(db: Db, baseVersion: number, data: unknown, now = new Date(), name = PLANNER): Promise<SaveResult> {
  const json = JSON.stringify(data);
  const version = baseVersion + 1;
  const updatedAt = now.toISOString();
  let changes = 0;
  if (baseVersion === 0) {
    const r = await db
      .prepare('INSERT INTO docs (name, version, updated_at, json) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING')
      .bind(name, version, updatedAt, json)
      .run();
    changes = r.meta.changes ?? 0;
  } else {
    const r = await db
      .prepare('UPDATE docs SET version = ?, updated_at = ?, json = ? WHERE name = ? AND version = ?')
      .bind(version, updatedAt, json, name, baseVersion)
      .run();
    changes = r.meta.changes ?? 0;
  }
  if (changes === 1) return { ok: true, version, updatedAt };
  return { ok: false, current: await loadDoc(db, name) };
}

/** Jedes Dokument muss ein JSON-Objekt sein. */
export const isPlainObject = (d: unknown): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d);

/** Form des Planer-Dokuments: Objekt; `events`, `goals`, `tasks`, `blocks` – wenn vorhanden – Arrays. */
export function isDataShape(d: unknown): d is Data {
  if (!isPlainObject(d)) return false;
  return ['events', 'goals', 'tasks', 'blocks'].every(k => d[k] === undefined || Array.isArray(d[k]));
}

/**
 * Ändert das Planer-Dokument serverseitig (Apple-Abgleich) und speichert es; bei gleichzeitigem Schreiben des
 * Clients wird die Änderung auf die neue Fassung erneut angewendet (bis zu 3 Versuche).
 * `mutate` gibt false zurück, wenn sich nichts geändert hat – dann wird nicht gespeichert.
 * `initial`: bereits geladenes Dokument für den ersten Versuch (spart erneutes Laden und Kopieren; es wird
 * dabei direkt verändert und darf danach nicht mehr als unverändert gelten).
 */
export async function mutateDoc(
  db: Db,
  mutate: (d: Data) => boolean,
  initial?: StoredDoc,
): Promise<{ changed: boolean; version: number; data: Data | null }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = attempt === 0 && initial ? initial : await loadDoc(db, PLANNER);
    if (!cur.data) return { changed: false, version: cur.version, data: null };
    const copy = attempt === 0 && initial ? cur.data : structuredClone(cur.data);
    if (!mutate(copy)) return { changed: false, version: cur.version, data: cur.data };
    const r = await saveDoc(db, cur.version, copy, new Date(), PLANNER);
    if (r.ok) return { changed: true, version: r.version, data: copy };
  }
  throw new Error('Datendokument konnte wegen gleichzeitiger Änderungen nicht gespeichert werden');
}
