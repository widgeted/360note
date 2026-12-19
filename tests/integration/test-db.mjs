import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const nodeBin = process.env.NOTE360_NODE_BIN || process.execPath;

function safeDatabaseName(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Unsafe test database name: ${name}`);
  return name;
}

async function createWithClient(connectionString, name) {
  const client = new pg.Client({ connectionString });
  try {
    await client.connect();
    await client.query(`CREATE DATABASE "${safeDatabaseName(name)}"`);
    return true;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Create an isolated throwaway database. Prefers a normal SQL connection
 * (CI / managed Postgres with an admin role), with NOTE360_TEST_PG_ADMIN_URL
 * as an explicit admin credential and a local `sudo -u postgres` fallback for
 * the production host's note360 role that cannot create databases.
 */
export async function createTestDatabase(baseDatabaseUrl, database) {
  const name = safeDatabaseName(database);
  const adminUrl = process.env.NOTE360_TEST_PG_ADMIN_URL || baseDatabaseUrl;
  try {
    await createWithClient(adminUrl, name);
    return;
  } catch (error) {
    if (process.env.NOTE360_TEST_PG_ADMIN_URL && adminUrl !== baseDatabaseUrl) {
      try {
        await createWithClient(baseDatabaseUrl, name);
        return;
      } catch {
        /* fall through */
      }
    }
    const url = new URL(baseDatabaseUrl);
    const owner = decodeURIComponent(url.username || 'postgres');
    try {
      execFileSync('sudo', ['-u', 'postgres', 'createdb', '-O', owner, name], { stdio: 'pipe' });
      return;
    } catch (fallbackError) {
      throw new Error(`Unable to create test database ${name}: ${(error).message}; sudo fallback: ${fallbackError.message}`);
    }
  }
}

export async function dropTestDatabase(baseDatabaseUrl, database) {
  const name = safeDatabaseName(database);
  const adminUrl = process.env.NOTE360_TEST_PG_ADMIN_URL || baseDatabaseUrl;
  for (const connectionString of adminUrl === baseDatabaseUrl ? [adminUrl] : [adminUrl, baseDatabaseUrl]) {
    const client = new pg.Client({ connectionString });
    try {
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await client.end();
      return;
    } catch {
      await client.end().catch(() => {});
    }
  }
  try {
    execFileSync('sudo', ['-u', 'postgres', 'dropdb', '--if-exists', name], { stdio: 'pipe' });
  } catch {
    /* best effort cleanup; caller still reports the main failure */
  }
}
