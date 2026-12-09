import { PGlite } from '@electric-sql/pglite'
import type { Transaction } from '@electric-sql/pglite'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Account } from '../shared/domain.ts'

export type Database = PGlite
export type Queryable = Database | Transaction
export type Actor = Pick<Account, 'id' | 'role' | 'organization_id'>

export async function openDatabase(path?: string) {
  const dataDir = path ? resolve(path) : undefined
  if (dataDir) await mkdir(dataDir, { recursive: true })
  const db = new PGlite({ dataDir })
  try {
    await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)')
    const directory = new URL('./migrations/', import.meta.url)
    const migrations = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
    for (const name of migrations) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      await db.transaction(async tx => {
        if (await one(tx, 'SELECT name FROM schema_migrations WHERE name = $1', [name])) return
        await tx.exec(sql)
        await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name])
      })
    }
    return db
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

export function withActor<T>(db: Database, actor: Actor, action: (tx: Transaction) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.query(`SELECT set_config('delivery.actor', $1, true), set_config('delivery.role', $2, true),
      set_config('delivery.tenant', $3, true)`, [actor.id, actor.role, actor.organization_id ?? ''])
    await tx.exec('SET LOCAL ROLE delivery_app')
    return action(tx)
  })
}
