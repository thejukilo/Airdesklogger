/**
 * PostgreSQL connection pool.
 *
 * Serverless-friendly for Vercel: the pool is tiny by default (each warm lambda
 * keeps its own), and connection details come from DATABASE_URL when set, falling
 * back to standard PG* environment variables (used by local development/tests).
 * Point DATABASE_URL at a POOLED endpoint (Vercel Postgres / Neon pooler /
 * Supabase pgbouncer) in production to avoid exhausting direct connections.
 */

import { readFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";
import type { ConnectionOptions } from "node:tls";

/**
 * TLS settings for a connection string. Local hosts connect without TLS, as
 * before. Every other host gets TLS WITH certificate verification:
 *
 *   DATABASE_CA_CERT   PEM text of the provider's CA (literal "\n" sequences
 *                      are accepted, for single-line env values), or
 *   PGSSLROOTCERT      path to a CA file (also honoured: sslrootcert= in the URL).
 *   Without either, Node's built-in public CA store is used.
 *
 *   DATABASE_SSL_INSECURE=true  turns verification off. Development only: it is
 *                      refused on a production deployment.
 *
 * sslmode/sslrootcert parameters are removed from the URL so they cannot
 * silently override this (node-postgres lets URL parameters win).
 */
export function connectionConfigFor(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
): { connectionString: string; ssl?: ConnectionOptions } {
  const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString) ||
    /\?host=\/|&host=\//.test(connectionString);
  if (isLocal) return { connectionString };

  let cleaned = connectionString;
  let urlRootCert: string | undefined;
  try {
    const url = new URL(connectionString);
    urlRootCert = url.searchParams.get("sslrootcert") ?? undefined;
    let changed = false;
    for (const p of ["sslmode", "sslrootcert", "ssl", "sslcert", "sslkey", "uselibpqcompat"]) {
      if (url.searchParams.has(p)) {
        url.searchParams.delete(p);
        changed = true;
      }
    }
    if (changed) cleaned = url.toString();
  } catch {
    // Not a URL we can parse; leave it to node-postgres.
  }

  const production = env.VERCEL_ENV === "production" || env.NODE_ENV === "production";
  if (env.DATABASE_SSL_INSECURE === "true") {
    if (production) {
      throw new Error("DATABASE_SSL_INSECURE is not allowed in production; configure DATABASE_CA_CERT instead.");
    }
    return { connectionString: cleaned, ssl: { rejectUnauthorized: false } };
  }

  const inlineCa = env.DATABASE_CA_CERT?.trim();
  const caPath = env.PGSSLROOTCERT?.trim() || urlRootCert;
  const ca = inlineCa ? inlineCa.replace(/\\n/g, "\n") : caPath ? readFileSync(caPath, "utf8") : undefined;
  return { connectionString: cleaned, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}

let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    const max = Number(process.env.PGPOOL_MAX ?? "1") || 1;
    const connectionString = process.env.DATABASE_URL;
    if (connectionString) {
      // Managed Postgres (Supabase, Neon, Vercel Postgres) requires TLS, and
      // the server certificate is verified (see connectionConfigFor).
      pool = new Pool({ ...connectionConfigFor(connectionString), max });
    } else {
      pool = new Pool({ max }); // falls back to PGHOST/PGUSER/PGDATABASE/...
    }
  }
  return pool;
}

/** Run a function inside a transaction, committing on success. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}
