/**
 * Shared PostgreSQL pool for the api (better-auth adapter + admin queries).
 * Connects as the least-privilege `openvfr_api` role in production.
 */
import pg from 'pg'

const DB_URL = process.env['DATABASE_URL']
if (!DB_URL) {
  throw new Error('DATABASE_URL must be set for better-auth PostgreSQL adapter')
}

export const pool = new pg.Pool({ connectionString: DB_URL })

/**
 * An idle pooled connection that the server drops (database restart, failover,
 * idle timeout on a managed server) makes the pool emit 'error'. Without a
 * listener that is an unhandled 'error' event and the whole api process exits.
 * The pool has already discarded the broken client and opens a new one on the
 * next query, so logging is all that is needed here.
 */
function logIdleClientError(err: Error): void {
  console.error('[db] idle connection error (connection discarded, the pool reconnects on demand):', err.message)
}
pool.on('error', logIdleClientError)
