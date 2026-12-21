// One small database interface with two drivers behind it:
//  - Postgres (pg) when DATABASE_URL is set: production on Neon/Supabase.
//  - PGlite (Postgres compiled to WASM) otherwise: zero-setup local dev and tests.
// Both speak the same SQL, so the rest of the code never knows which one it has.
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Runs fn inside a transaction; rolls back if it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Runs several ';'-separated statements without parameters (schema setup). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function fromPool(pool: pg.Pool): Db {
  return {
    query: async (text, params) => pool.query(text, params as unknown[]) as never,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({ query: (t, p) => client.query(t, p as unknown[]) as never });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

function fromPglite(lite: PGlite): Db {
  return {
    query: (text, params) => lite.query(text, params) as never,
    tx: (fn) => lite.transaction((t) => fn({ query: (q, p) => t.query(q, p) as never })),
    exec: async (sql) => {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}

export function createDb(databaseUrl?: string, pgliteDir?: string): Db {
  if (databaseUrl) {
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      max: Number(process.env.PG_POOL_MAX ?? 5),
      ssl: /localhost|127\.0\.0\.1/.test(databaseUrl) ? undefined : { rejectUnauthorized: false },
    });
    return fromPool(pool);
  }
  // No dataDir = purely in-memory (used by tests).
  return fromPglite(new PGlite(pgliteDir));
}
