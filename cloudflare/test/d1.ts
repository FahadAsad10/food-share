// A stand-in for Cloudflare D1 in tests: the same prepare/bind/all/first/run/batch calls,
// backed by Node's built-in SQLite, so the real SQL runs.
import { DatabaseSync } from "node:sqlite";

type Value = string | number | null;

class Statement {
  constructor(
    private db: DatabaseSync,
    readonly sql: string,
    readonly args: Value[] = [],
  ) {}

  bind(...args: Value[]): Statement {
    return new Statement(this.db, this.sql, args);
  }

  async all<T = Record<string, unknown>>() {
    const rows = this.db.prepare(this.sql).all(...this.args) as T[];
    return { results: rows.map((r) => ({ ...r })), success: true, meta: {} };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.args) as T | undefined;
    return row ? ({ ...row } as T) : null;
  }

  async run() {
    const stmt = this.db.prepare(this.sql);
    if (/^\s*(select|with)\b/i.test(this.sql) || /\breturning\b/i.test(this.sql)) {
      const rows = stmt.all(...this.args);
      return { results: rows.map((r) => ({ ...r })), success: true, meta: { changes: rows.length } };
    }
    const info = stmt.run(...this.args);
    return { results: [], success: true, meta: { changes: Number(info.changes) } };
  }
}

export class FakeD1 {
  db = new DatabaseSync(":memory:");

  prepare(sql: string) {
    return new Statement(this.db, sql);
  }

  async batch(statements: Statement[]) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of statements) out.push(await s.run());
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async exec(sql: string) {
    this.db.exec(sql);
    return { count: 0, duration: 0 };
  }
}

export const asD1 = (fake: FakeD1) => fake as unknown as D1Database;
