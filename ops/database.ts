import { backupEmbedded, backupManaged, prepareManagedRestore, restoreEmbedded, verifyBackup } from './backup.ts'
import { secretKey } from '../server/account-security.ts'
import { value } from '../server/environment.ts'

const [verb,kind,location,output]=process.argv.slice(2)
if ((kind!=='embedded' && kind!=='managed') || !location) {
  throw new Error('Use: backup|verify|restore embedded|managed <file> [new-directory-or-dump-file].')
}
const key=secretKey((await value('BACKUP_KEY')) ?? '')
if (verb==='backup') {
  if (kind==='managed') {
    const connection=await value('DATABASE_BACKUP_URL')
    if (!connection) throw new Error('Configure DATABASE_BACKUP_URL.')
    await backupManaged(connection,location,key,process.env.DATABASE_CA_FILE)
  } else {
    if (!process.env.DATA_DIR || process.env.BACKUP_EMBEDDED_STOPPED!=='1') {
      throw new Error('Stop the embedded database server and set DATA_DIR and BACKUP_EMBEDDED_STOPPED=1 first.')
    }
    await backupEmbedded(process.env.DATA_DIR,location,key)
  }
  console.log('Backup written and authenticated.')
} else if (verb==='verify') {
  await verifyBackup(location,key,kind)
  console.log('Backup authenticated.')
} else if (verb==='restore' && output) {
  if (kind==='embedded') await restoreEmbedded(location,output,key)
  else await prepareManagedRestore(location,output,key)
  console.log(kind==='embedded'?'Restored into a new directory.':'Authenticated dump prepared for pg_restore into a fresh database.')
} else throw new Error('Unknown operation or missing new restore destination.')
