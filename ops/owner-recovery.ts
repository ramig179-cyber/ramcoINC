import { readFile } from 'node:fs/promises'
import { recoverOwnerOffline } from '../server/account-security.ts'
import { openManagedDatabase } from '../server/db.ts'
import { emailAddress,passwordInput } from '../shared/domain.ts'
import { value } from '../server/environment.ts'

if (process.env.OWNER_RECOVERY_APPROVED!=='operator-verified-and-service-stopped') {
  throw new Error('Verify the owner’s identity and stop the application before offline recovery.')
}
const connection=await value('DATABASE_MIGRATION_URL')
if (!connection) throw new Error('Configure DATABASE_MIGRATION_URL for this environment.')
if (!/^[\w-]{43}$/.test((await value('OWNER_MFA_ENROLLMENT_TOKEN')) ?? '')) throw new Error('Prepare a new 32-byte enrollment token.')
const email=emailAddress.parse(await value('OWNER_EMAIL'))
const password=passwordInput.parse(await value('OWNER_PASSWORD'))
const ca=process.env.DATABASE_CA_FILE?await readFile(process.env.DATABASE_CA_FILE,'utf8'):undefined
const db=await openManagedDatabase(connection,ca)
try {
  await recoverOwnerOffline(db,email,password)
  console.log('Owner sign-in reset. Restart with the new enrollment token and enroll a new authenticator.')
} finally { await db.close() }
