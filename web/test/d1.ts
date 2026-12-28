// For tests only: a D1 database on Node's own SQLite, in memory, with the site's
// real tables (db/content-schema.sql). Covers what the site uses of D1: prepare,
// bind, first, all, run, and batch as one transaction.
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readWeb } from '../src/lib/seed-rows';

export function testDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readWeb('db/content-schema.sql'));
  const changed = () => ({ changes: Number(sqlite.prepare('SELECT changes() AS n').get()?.n) });
  const prepare = (sql: string, params: SQLInputValue[] = []) => {
    // Prepared only when run, as D1 does: a missing table is an error of the query, not of prepare().
    const query = () => {
      let next = 0;
      const args: SQLInputValue[] = [];
      const text = sql.replace(/\?(\d*)/g, (_m, n: string) => { args.push(params[n ? Number(n) - 1 : next++]); return '?'; });
      return { statement: sqlite.prepare(text), args };
    };
    const all = () => { const { statement, args } = query(); return statement.all(...args); };
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      all: () => Promise.resolve().then(() => ({ results: all() })),
      first: () => Promise.resolve().then(() => all()[0] ?? null),
      run: () => Promise.resolve().then(() => ({ results: all(), meta: changed() })),
      now: all,
    };
  };
  const batch = (statements: { now: () => unknown[] }[]) => Promise.resolve().then(() => {
    sqlite.exec('BEGIN');
    try {
      const out = statements.map((s) => ({ results: s.now(), meta: changed() }));
      sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  });
  return { sqlite, d1: { prepare: (sql: string) => prepare(sql), batch } };
}
