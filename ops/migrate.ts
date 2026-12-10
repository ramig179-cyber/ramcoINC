import { readFile } from 'node:fs/promises'
import { openManagedDatabase } from '../server/db.ts'
import { value } from '../server/environment.ts'

const connection = await value('DATABASE_MIGRATION_URL')
if (!connection) throw new Error('Configure DATABASE_MIGRATION_URL for this environment.')
const ca = process.env.DATABASE_CA_FILE ? await readFile(process.env.DATABASE_CA_FILE,'utf8') : undefined
const db = await openManagedDatabase(connection,ca,'migrate')
await db.close()
console.log('Database migrations applied.')
