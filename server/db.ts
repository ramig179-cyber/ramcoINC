import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import type { PoolClient } from 'pg'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Account } from '../shared/domain.ts'

export type Queryable = {
  exec(sql: string): Promise<unknown>
  query<T = unknown>(sql: string, values?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>
}
export type Database = Queryable & {
  transaction<T>(action: (tx: Queryable) => Promise<T>): Promise<T>
  close(): Promise<void>
}
export type Actor = Pick<Account, 'id' | 'role' | 'organization_id'>

export async function openDatabase(path?: string) {
  const dataDir = path ? resolve(path) : undefined
  if (dataDir) await mkdir(dataDir, { recursive: true })
  const db = new PGlite({ dataDir })
  await migrateDatabase(db)
  return db
}

function postgresConnection(client: Pick<PoolClient, 'query'>): Queryable {
  return {
    exec: sql => client.query(sql),
    async query<T>(sql: string, values?: unknown[]) {
      const result = await client.query(sql, values)
      return { rows: result.rows as T[], affectedRows: result.rowCount ?? 0 }
    },
  }
}

export async function openManagedDatabase(connection: string, ca?: string, mode: 'migrate' | 'runtime' = 'runtime') {
  const url = new URL(connection)
  if (!['postgres:','postgresql:'].includes(url.protocol) || !url.hostname ||
      [...url.searchParams.keys()].some(key => /^ssl/i.test(key))) {
    throw new Error('DATABASE_URL requires a PostgreSQL URL without TLS overrides.')
  }
  const types: typeof pg.types = {
    ...pg.types,
    getTypeParser(oid, format = 'text') {
      if (format === 'text' && oid === 20) return (value: string) => {
        const result = Number(value)
        if (!Number.isSafeInteger(result)) throw new Error('PostgreSQL integer exceeds the supported range.')
        return result
      }
      if (format === 'text' && (oid === 1184 || oid === 1114)) return (value: string) => new Date(value).toISOString()
      if (format === 'text' && oid === 1082) return (value: string) => value
      return pg.types.getTypeParser(oid, format)
    },
  }
  // Pilot transactions and job claims assume a single application writer. Scaling is gated by staging.
  const pool = new pg.Pool({ connectionString: url.href, ssl: { rejectUnauthorized: true, ca }, types, max: 1,
    connectionTimeoutMillis: 8_000, statement_timeout: 20_000, idle_in_transaction_session_timeout: 30_000 })
  pool.on('error', () => console.error(JSON.stringify({ level: 'error', event: 'database_connection' })))
  const db: Database = {
    ...postgresConnection(pool),
    async transaction(action) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('BEGIN')
        const result = await action(postgresConnection(client))
        await client.query('COMMIT')
        return result
      } catch (error) {
        try { await client.query('ROLLBACK') } catch { discard = true }
        throw error
      } finally { client.release(discard) }
    },
    close: () => pool.end(),
  }
  if (mode === 'migrate') await migrateDatabase(db, true)
  else {
    try {
      const migration = (await migrationFiles()).at(-1)!
      if (!await one(db, 'SELECT name FROM schema_migrations WHERE name=$1', [migration])) {
        throw new Error('Database migration is required before running this release.')
      }
      await db.transaction(async tx => { await tx.exec('SET LOCAL ROLE delivery_app'); await tx.query('SELECT 1') })
    } catch (error) { await db.close(); throw error }
  }
  return db
}

const migrationDirectory = new URL('./migrations/', import.meta.url)
const migrationFiles = async () => (await readdir(migrationDirectory)).filter(name => name.endsWith('.sql')).sort()
async function migrateDatabase(db: Database, managed = false) {
  try {
    await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)')
    for (const name of await migrationFiles()) {
      const sql = await readFile(new URL(name, migrationDirectory), 'utf8')
      await db.transaction(async tx => {
        if (managed) await tx.query('SELECT pg_advisory_xact_lock(19899501)')
        if (await one(tx, 'SELECT name FROM schema_migrations WHERE name = $1', [name])) return
        // Roles are server-wide. Separate environment clusters are recommended, but tolerate an existing non-login role.
        const migration = managed && name === '001_foundation.sql'
          ? sql.replace('CREATE ROLE delivery_app NOLOGIN;', () => `DO $$ BEGIN CREATE ROLE delivery_app NOLOGIN;
            EXCEPTION WHEN duplicate_object THEN NULL; END $$;
            GRANT delivery_app TO CURRENT_USER;`)
          : sql
        await tx.exec(migration)
        await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name])
      })
    }
  } catch (error) {
    await db.close()
    throw error
  }
}

export async function rows<T>(db: Queryable, sql: string, values: unknown[] = []) {
  return (await db.query<T>(sql, values)).rows
}

export async function one<T>(db: Queryable, sql: string, values: unknown[] = []) {
  return (await rows<T>(db, sql, values))[0]
}

export function withActor<T>(db: Database, actor: Actor, action: (tx: Queryable) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.query(`SELECT set_config('delivery.actor', $1, true), set_config('delivery.role', $2, true),
      set_config('delivery.tenant', $3, true)`, [actor.id, actor.role, actor.organization_id ?? ''])
    await tx.exec('SET LOCAL ROLE delivery_app')
    return action(tx)
  })
}
