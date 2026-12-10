import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID,randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp,readFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join } from 'node:path'
import pg from 'pg'
import { openManagedDatabase,one,rows,withActor } from '../server/db.ts'
import { authenticatePassword,invite,redeemInvitation,seedAccounts } from '../server/auth.ts'
import { createOrder,listOrders } from '../server/orders.ts'
import { backupManaged,prepareManagedRestore,verifyBackup } from '../ops/backup.ts'
import { value } from '../server/environment.ts'

const connection=await value('TEST_POSTGRES_URL')
test('native PostgreSQL verifies TLS, tenant isolation, migrations and encrypted logical restore',
  {skip:!connection,timeout:100_000},async()=>{
    const base=new URL(connection!)
    assert.ok(['postgres:','postgresql:'].includes(base.protocol) && base.pathname==='/postgres' && !base.search,
      'Use a dedicated test cluster maintenance database with no TLS query overrides.')
    const caFile=process.env.TEST_POSTGRES_CA_FILE
    const ca=caFile?await readFile(caFile,'utf8'):undefined
    const pool=new pg.Pool({connectionString:base.href,ssl:{ca,rejectUnauthorized:true},max:1})
    const databases:string[]=[]
    const directory=await mkdtemp(join(tmpdir(),'delivery-native-pg-'))
    assert.equal(dirname(directory),tmpdir())
    const database=(name:string)=>{const url=new URL(base.href);url.pathname='/'+name;return url.href}
    const credentials={ email:'native-owner@example.test',password:'FictionalNativeOwner2026!' }
    try {
      const version=await pool.query<{ version:string }>('SELECT version()')
      const suffix=randomUUID().replaceAll('-','').slice(0,10)
      const [source,recovery]=['dos_test_src_'+suffix,'dos_test_dest_'+suffix]
      for (const name of [source,recovery]) {
        await pool.query('CREATE DATABASE '+name)
        databases.push(name)
      }
      const migrated=await openManagedDatabase(database(source),ca,'migrate')
      let packageKeys:string[][]=[]
      let recorded:unknown
      let versionCount=0
      try {
        await seedAccounts(migrated,false,credentials)
        const {account:admin}=await authenticatePassword(migrated,credentials.email,credentials.password)
        const tenants=[]
        for (const index of [0,1]) {
          const email='native-retailer-'+index+'@example.test'
          const org=await one<{id:string}>(migrated,'INSERT INTO organizations(name) VALUES ($1) RETURNING id',['Fictional retailer '+index])
          const token=await invite(migrated,admin,{email,name:'Fictional operator '+index,role:'retailer',organization_id:org.id})
          await redeemInvitation(migrated,token,credentials.password)
          tenants.push((await authenticatePassword(migrated,email,credentials.password)).account)
        }
        const order=await createOrder(migrated,tenants[0],undefined,randomUUID(),{
          recipient:'Fictional recipient',phone:'514-555-0107',email:'',street:'44 rue Exemple',city:'Montréal',postal_code:'H2T 2S8',
          pickup:'Fictional pickup',unit:'',service:'room',billable_pieces:3,description:'Fictional lamps',delivery_date:null,window:'',
          external_reference:'',instructions:'',handling:'',
        })
        assert.equal(order.price_cents,7000)
        packageKeys=order.packages.map(item=>[item.id,item.scan_code])
        assert.equal(packageKeys.length,3)
        assert.equal((await listOrders(migrated,tenants[1],'')).length,0)
        assert.deepEqual(await withActor(migrated,tenants[1],tx=>rows(tx,'SELECT id FROM packages WHERE order_id=$1',[order.id])),[])
        versionCount=(await one<{count:number}>(migrated,'SELECT count(*)::int AS count FROM schema_migrations')).count
        recorded=await one(migrated,'SELECT id,price_cents,rate_snapshot FROM orders')
      } finally { await migrated.close() }
      const encrypted=join(directory,'database.dos'), plaintext=join(directory,'verified.dump')
      const key=randomBytes(32)
      await backupManaged(database(source),encrypted,key,caFile)
      await verifyBackup(encrypted,key,'managed')
      await assert.rejects(verifyBackup(encrypted,randomBytes(32),'managed'))
      await prepareManagedRestore(encrypted,plaintext,key)
      execFileSync('pg_restore',['--single-transaction','--exit-on-error','--no-owner','--dbname',recovery,plaintext],{
        env:{...process.env,PGHOST:base.hostname,PGPORT:base.port||'5432',PGUSER:decodeURIComponent(base.username),
          PGPASSWORD:decodeURIComponent(base.password),PGSSLMODE:'verify-full',PGSSLROOTCERT:caFile||'system'},
        stdio:['ignore','ignore','pipe'],windowsHide:true,
      })
      const restored=await openManagedDatabase(database(recovery),ca)
      try {
        assert.deepEqual(await one(restored,'SELECT id,price_cents,rate_snapshot FROM orders'),recorded)
        const packages=await rows<{id:string;scan_code:string}>(restored,'SELECT id,scan_code FROM packages ORDER BY serial')
        assert.deepEqual(packages.map(item=>[item.id,item.scan_code]),packageKeys)
        assert.equal((await one<{count:number}>(restored,'SELECT count(*)::int AS count FROM schema_migrations')).count,versionCount)
      } finally { await restored.close() }
      console.log('Native PostgreSQL verified with '+versionCount+' migrations · '+version.rows[0].version)
    } finally {
      try { for (const name of databases) await pool.query('DROP DATABASE '+name) }
      finally { await pool.end();await rm(directory,{recursive:true,force:true}) }
    }
  })
