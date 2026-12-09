/**
 * D1-Ersatz für Tests auf Basis von node:sqlite (echtes SQLite im Speicher, gleiche Migrationen wie in Produktion).
 */
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, DbStatement } from '../../src/db';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

export function createDb(): Db & { raw: DatabaseSync } {
  const sql = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  const norm = (v: unknown[]) => v.map(x => (x === undefined ? null : x)) as Array<string | number | null>;
  const plain = <T>(r: unknown) => (r ? ({ ...(r as object) } as T) : null);

  class Stmt implements DbStatement {
    constructor(readonly text: string, readonly args: unknown[] = []) {}
    bind(...values: unknown[]): DbStatement {
      return new Stmt(this.text, values);
    }
    async first<T>(): Promise<T | null> {
      return plain<T>(sql.prepare(this.text).get(...norm(this.args)));
    }
    async all<T>(): Promise<{ results: T[] }> {
      return { results: sql.prepare(this.text).all(...norm(this.args)).map(r => plain<T>(r)!) };
    }
    async run() {
      const r = sql.prepare(this.text).run(...norm(this.args));
      return { meta: { changes: Number(r.changes) } };
    }
  }

  return {
    raw: sql,
    prepare: (text: string) => new Stmt(text),
    async batch(stmts: DbStatement[]) {
      sql.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sql.exec('COMMIT');
        return out;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
