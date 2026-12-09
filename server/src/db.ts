/**
 * Schmale Datenbank-Schnittstelle (Teilmenge von D1). In Tests ersetzt durch einen Fake auf Basis von node:sqlite.
 */
export interface DbStatement {
  bind(...values: unknown[]): DbStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes?: number } }>;
}

export interface Db {
  prepare(sql: string): DbStatement;
  batch(statements: DbStatement[]): Promise<unknown[]>;
}

export async function kvGet<T>(db: Db, key: string): Promise<T | undefined> {
  const row = await db.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first<{ value: string }>();
  if (!row) return undefined;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return undefined;
  }
}

export async function kvSet(db: Db, key: string, value: unknown): Promise<void> {
  await db
    .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value))
    .run();
}

export async function kvDelete(db: Db, key: string): Promise<void> {
  await db.prepare('DELETE FROM kv WHERE key = ?').bind(key).run();
}
