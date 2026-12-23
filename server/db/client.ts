// One small database interface with two drivers behind it:
//  - Postgres (pg) when DATABASE_URL is set: production on Neon/Supabase.
//  - PGlite (Postgres compiled to WASM) otherwise: zero-setup local dev and tests.
// Both speak the same SQL, so the rest of the code never knows which one it has.
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** Inside a transaction: queries, plus several ';'-separated statements at once. */
export interface Tx extends Queryable {
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Runs fn inside a transaction; rolls back if it throws. */
  tx<T>(fn: (q: Tx) => Promise<T>): Promise<T>;
  /** Runs several ';'-separated statements without parameters (schema setup). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function fromPool(pool: pg.Pool): Db {
  return {
    query: async (text, params) => pool.query(text, params as unknown[]) as never,
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: (t, p) => client.query(t, p as unknown[]) as never,
          exec: async (sql) => {
            await client.query(sql);
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        // If the connection itself died, ROLLBACK fails too: keep the original error and
        // discard this client instead of handing a dead one to the next request.
        await client.query("ROLLBACK").catch((e: Error) => {
          broken = e;
        });
        throw err;
      } finally {
        client.release(broken);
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
    tx: (fn) =>
      lite.transaction((t) =>
        fn({
          query: (q, p) => t.query(q, p) as never,
          exec: async (sql) => {
            await t.exec(sql);
          },
        }),
      ),
    exec: async (sql) => {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}

/**
 * The database can't be reached or dropped the connection: not the caller's fault, and worth
 * another try. Class 08 = connection errors, 57P = shutting down, 53300 = too many connections.
 */
export function isDbDown(err: unknown): boolean {
  const { code, message = "" } = (err ?? {}) as { code?: unknown; message?: string };
  if (typeof code === "string" && /^(08|57P|53300$|ECONNREFUSED$|ECONNRESET$|ETIMEDOUT$|ENOTFOUND$|EAI_AGAIN$|EPIPE$)/.test(code)) return true;
  return /^(timeout exceeded when trying to connect|Connection terminated|Query read timeout)/.test(message);
}

export function createDb(databaseUrl?: string, pgliteDir?: string): Db {
  if (databaseUrl) {
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      max: Number(process.env.PG_POOL_MAX ?? 5),
      // Without these, a database that accepts the connection but never answers would hang
      // every request forever instead of failing with a message.
      connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS ?? 8_000),
      query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS ?? 30_000),
      keepAlive: true,
      ssl: /localhost|127\.0\.0\.1/.test(databaseUrl) ? undefined : { rejectUnauthorized: false },
    });
    // An idle connection dropped by the database (Neon does this routinely) is emitted
    // as an 'error' on the pool; without a listener Node would crash the process.
    pool.on("error", (err) => console.error("Postgres pool: idle client error", err.message));
    return fromPool(pool);
  }
  // No dataDir = purely in-memory (used by tests).
  return fromPglite(new PGlite(pgliteDir));
}
