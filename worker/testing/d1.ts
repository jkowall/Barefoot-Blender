/**
 * A D1 stand-in over Node's built-in SQLite, for tests. It implements only the subset in env.ts,
 * with D1's behavior where it matters: foreign keys on, and batch() atomic.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Database, D1PreparedStatement, D1Result } from "../env";

/** Choptima's first, which create the account tables, then this repository's: the order in the real database. */
const MIGRATION_DIRS = [join(import.meta.dirname, "choptima-migrations"), join(import.meta.dirname, "..", "..", "migrations")];

class Statement implements D1PreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    readonly values: readonly unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new Statement(this.db, this.sql, values);
  }

  private params(): SQLInputValue[] {
    return this.values.map((value) => (value === undefined ? null : (value as SQLInputValue)));
  }

  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params()) as T | undefined) ?? null;
  }

  async all<T>(): Promise<D1Result<T>> {
    return { results: this.db.prepare(this.sql).all(...this.params()) as T[], meta: { changes: 0 } };
  }

  async run(): Promise<D1Result> {
    return this.runSync();
  }

  runSync(): D1Result {
    if (/^\s*SELECT/i.test(this.sql)) return { results: this.db.prepare(this.sql).all(...this.params()), meta: { changes: 0 } };
    const result = this.db.prepare(this.sql).run(...this.params());
    return { results: [], meta: { changes: Number(result.changes) } };
  }
}

export interface TestD1 extends D1Database {
  readonly raw: DatabaseSync;
}

export function createTestD1(): TestD1 {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const dir of MIGRATION_DIRS) {
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
      db.exec(readFileSync(join(dir, file), "utf8"));
    }
  }
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => (statement as Statement).runSync());
        db.exec("COMMIT");
        return results;
      } catch (cause) {
        db.exec("ROLLBACK");
        throw cause;
      }
    },
  };
}
