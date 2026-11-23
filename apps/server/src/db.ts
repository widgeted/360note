import pg from 'pg';
import { config } from './config.js';

const { Pool } = pg;

const baseOptions = {
  connectionString: config.databaseUrl,
  idleTimeoutMillis: 30_000,
};

/**
 * Main pool. Auth resolution uses a separate small pool so a burst of
 * expensive requests can never turn "database busy" into "logged out".
 */
export const pool = new Pool({
  ...baseOptions,
  max: 30,
  connectionTimeoutMillis: 10_000,
  application_name: '360note',
});

/** Dedicated pool for session/API-token resolution and health checks. */
export const authPool = new Pool({
  ...baseOptions,
  max: 4,
  connectionTimeoutMillis: 5_000,
  application_name: '360note-auth',
});

for (const entry of [
  ['main', pool],
  ['auth', authPool],
] as const) {
  entry[1].on('error', (error) => {
    console.error(`[db] ${entry[0]} idle client error`, error);
  });
}

/** True when pg-pool failed to check out a client (pool busy or connect stall). */
export function isPoolConnectTimeout(error: unknown): boolean {
  return error instanceof Error && /timeout exceeded when trying to connect/i.test(error.message);
}

export type Queryable = Pick<pg.PoolClient, 'query'>;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client?: Queryable,
): Promise<pg.QueryResult<T>> {
  const executor = client ?? pool;
  return executor.query<T>(text, params);
}

export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client?: Queryable,
): Promise<T | null> {
  const result = await query<T>(text, params, client);
  return result.rows[0] ?? null;
}

export async function many<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  client?: Queryable,
): Promise<T[]> {
  const result = await query<T>(text, params, client);
  return result.rows;
}

export async function transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function closePools(): Promise<void> {
  await Promise.all([pool.end(), authPool.end()]);
}
