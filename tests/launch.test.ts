import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { createServer,request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname,join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { totpCode } from '../server/account-security.ts'
import { openDatabase,one,rows,withActor } from '../server/db.ts'
import type { Database } from '../server/db.ts'
import { monitoredJob } from '../server/monitoring.ts'
import { runtimeEnvironment } from '../server/environment.ts'
import { backupEmbedded,restoreEmbedded,verifyBackup } from '../ops/backup.ts'
import { demoAccounts,demoPassword } from '../shared/config.ts'
import { emptyBusiness } from '../shared/launch.ts'
import type { Account,OrderDetail,OrderInput } from '../shared/domain.ts'

const sample: OrderInput={recipient:'Fictional launch customer',phone:'514-555-0119',email:'order@example.test',street:'60 rue Exemple',
  unit:'',city:'Montréal',postal_code:'H2T 2S8',pickup:'Fictional pickup',service:'doorstep',description:'Fictional furniture',
  billable_pieces:2,delivery_date:null,window:'',instructions:'Use the fictional loading area',handling:'',external_reference:''}
const owner={email:'owner@example.test',password:'FictionalLaunchOwner2026!'}
const business={...emptyBusiness,name:'Fictional Launch Operations',email:'office@example.test',
  privacy:{en:'Fictional local policy for tests.',fr:'Avis fictif réservé aux tests.'},privacy_contact:'privacy@example.test',accept_inquiries:true}
const inquiry={kind:'partner',name:'Fictional retailer operator',email:'new-retailer@example.test',company:'Fictional New Retailer',
  phone:'514-555-0131',area:'Montréal',message:'We need delivery of fictional parcels.',website:'',consent:true,language:'fr'}
type Result<T>= {data:T;headers:Headers}
function cookie(headers:Headers) { return headers.get('set-cookie')!.split(';')[0] }
async function serverFixture(db:Database,options?:Parameters<typeof createApp>[1]) {
  const server=createServer(createApp(db,options))
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port
  return {
    async call<T=Record<string,unknown>>(path:string,status:number, settings: {
      session?:string;form?:unknown;method?:string;host?:string;
    }={}):Promise<Result<T>> {
      const result=await new Promise<{status:number;headers:Headers;body:string}>((resolve,reject)=>{
        const payload=settings.form===undefined?undefined:JSON.stringify(settings.form)
        const task=request(origin+path,{method:settings.method ?? (payload===undefined?'GET':'POST'),
          headers:{...(settings.host?{Host:settings.host}:{}),...(settings.session?{Cookie:settings.session}:{}),
            ...(payload===undefined?{}:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)})}}, response=>{
          let body=''
          response.setEncoding('utf8')
          response.on('data',chunk=>{body+=chunk})
          response.on('error',reject)
          response.on('end',()=>{
            const headers=new Headers()
            for (const [name,value] of Object.entries(response.headers)) {
              if (Array.isArray(value)) for (const part of value) headers.append(name,part)
              else if (value!==undefined) headers.set(name,String(value))
            }
            resolve({ status:response.statusCode!,headers,body })
          })
        })
        task.on('error',reject)
        task.end(payload)
      })
      let data={} as T
      try { data=JSON.parse(result.body) as T } catch { /* Host filters may return an empty or text response. */ }
      assert.equal(result.status,status,path+' '+JSON.stringify(data))
      return {data,headers:result.headers}
    },
    async close() { server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await db.close() },
  }
}
function totpFromBase32(value:string) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits=Array.from(value,char=>alphabet.indexOf(char).toString(2).padStart(5,'0')).join('')
  const bytes=Buffer.from((bits.match(/.{8}/g)??[]).map(item=>parseInt(item,2)))
  return totpCode(bytes,Math.floor(Date.now()/30_000))
}

test('launch environment fails closed and production administrator needs enrolled MFA', async () => {
  await assert.rejects(runtimeEnvironment({APP_ENV:'production'}),/DEMO_MODE/)
  await assert.rejects(runtimeEnvironment({APP_ENV:'staging',DEMO_MODE:'0',APP_ORIGIN:'https://workspace.example.test',
    TRUSTED_PROXY_CIDRS:'127.0.0.1'}),/PostgreSQL/)
  await assert.rejects(runtimeEnvironment({APP_ENV:'production',DEMO_MODE:'0',APP_ORIGIN:'https://workspace.example.test',
    TRUSTED_PROXY_CIDRS:'0.0.0.0/0'}),/trusted proxy/)
  const db=await openDatabase()
  await seedAccounts(db,false,owner)
  await assert.rejects(seedAccounts(db,true),/separate DATA_DIR/)
  const key=randomBytes(32)
  const enrollment=randomBytes(32).toString('base64url')
  const workspace='workspace.example.test'
  const publicHost='www.example.test'
  const instance=await serverFixture(db,{demo:false,secure:true,origin:'https://'+workspace,publicOrigin:'https://'+publicHost,
    security:{key,enrollment,origin:'https://'+workspace}})
  const { call }=instance
  const host=workspace
  const login=async(form=owner)=>call<{challenge:string;next:string}>('/api/login',200,{host,form})
  try {
    await call('/health/ready',200)
    assert.equal((await call('/api/config',200,{host})).data.demo,false)
    await call('/api/login',401,{host,form:{email:demoAccounts[0].email,password:demoPassword}})
    await call('/api/demo/login',404,{host,form:{email:demoAccounts[0].email}})
    assert.equal((await call('/api/public/profile',200,{host:publicHost})).data.demo,false)
    await call('/api/login',404,{host:publicHost,form:owner})
    await call('/api/public/inquiries',403,{host:publicHost,form:inquiry})
    const result=await login()
    assert.equal(result.data.next,'enroll')
    assert.match(result.headers.get('set-cookie')!,/^__Host-delivery_session=;/)
    await call('/api/system/settings',401,{host})
    const challenge=result.data.challenge
    await call('/api/auth/mfa/enroll',401,{host,form:{challenge,enrollment:randomBytes(32).toString('base64url')}})
    const {data:{secret}}=await call<{secret:string}>('/api/auth/mfa/enroll',200,{host,form:{challenge,enrollment}})
    const code=totpFromBase32(secret)
    const verified=await call<Account&{recovery_codes:string[]}>('/api/auth/mfa/verify',200,{host,form:{challenge,code}})
    assert.equal(verified.data.role,'admin')
    assert.equal(verified.data.recovery_codes.length,8)
    const session=cookie(verified.headers)
    assert.match(verified.headers.get('set-cookie')!,/HttpOnly; SameSite=Strict; Secure/)
    assert.ok(!(await one<{sealed_secret:string}>(db,'SELECT sealed_secret FROM admin_authenticators')).sealed_secret.includes(secret))
    await call('/api/system/settings',200,{host,session})
    await call('/api/system/business',200,{host,session,method:'PUT',form:business})
    await call('/api/public/inquiries',202,{host:publicHost,form:inquiry})
    const again=await login()
    assert.equal(again.data.next,'mfa')
    await call('/api/auth/mfa/verify',401,{host,form:{challenge:again.data.challenge,code}})
    const recovery=verified.data.recovery_codes[0]
    const second=await call('/api/auth/mfa/verify',200,{host,form:{challenge:again.data.challenge,code:recovery}})
    const otherSession=cookie(second.headers)
    const third=await login()
    await call('/api/auth/mfa/verify',401,{host,form:{challenge:third.data.challenge,code:recovery}})
    await call('/api/auth/sessions',200,{host,session,method:'DELETE',form:{}})
    await call('/api/session',401,{host,session:otherSession})
    await db.query("UPDATE sessions SET last_seen_at=now()-interval '31 minutes'")
    await call('/api/session',401,{host,session})
    assert.ok((await rows(db,"SELECT id FROM security_events WHERE kind='mfa_recovery_code_used'")).length===1)
    const generic=await call('/api/auth/reset/request',202,{host,form:{email:owner.email}})
    assert.deepEqual(generic.data,{})
  } finally { await instance.close() }
})

test('partner approval, tenant-only pickup details, recovery and prospective default pricing',async()=>{
  const db=await openDatabase()
  await seedAccounts(db,true)
  const instance=await serverFixture(db)
  const { call }=instance
  const signin=async(email:string,password=demoPassword)=>call<Account>('/api/login',200,{form:{email,password}})
  try {
    const adm=await signin(demoAccounts[0].email)
    const first=await signin(demoAccounts[1].email)
    const second=await signin(demoAccounts[2].email)
    const admin=cookie(adm.headers),retailer=cookie(first.headers),other=cookie(second.headers)
    const request=()=>call<OrderDetail>('/api/orders',200,{session:retailer,form:{request_id:randomUUID(),order:sample}})
    const initial=(await request()).data
    assert.equal(initial.price_cents,5000)
    await call('/api/system/default-rates/doorstep',403,{session:retailer,method:'PUT',form:{base_cents:7100,included_pieces:2,
      extra_cents:500,promotion:null,volume_tiers:[]}})
    await call('/api/system/default-rates/doorstep',200,{session:admin,method:'PUT',form:{base_cents:7100,included_pieces:2,
      extra_cents:500,promotion:null,volume_tiers:[]}})
    assert.equal((await request()).data.price_cents,7100)
    assert.equal((await call<OrderDetail>('/api/orders/'+initial.id,200,{session:retailer})).data.price_cents,5000)
    await call('/api/system/services/doorstep',200,{session:admin,method:'PUT',form:{active:false,name:{en:'Threshold',fr:'Au seuil'},description:{en:'',fr:''}}})
    await call('/api/orders',409,{session:retailer,form:{request_id:randomUUID(),order:sample}})
    const pickup={name:'Fictional Montreal showroom',address:'32 rue Exemple',city:'Montréal',postal_code:'H2V 2S8',instructions:'Fictional dock',active:true}
    const {data:{id}}=await call<{id:string}>('/api/retailer/pickups',200,{session:retailer,form:pickup})
    await call('/api/retailer/pickups/'+id,404,{session:other,method:'PUT',form:pickup})
    assert.deepEqual(await withActor(db,second.data,tx=>rows(tx,'SELECT id FROM retailer_pickup_sites WHERE id=$1',[id])),[])
    for (let index=0;index<2;index++) await call('/api/public/inquiries',202,{form:inquiry})
    await call('/api/system/inquiries',403,{session:retailer})
    const {data:leads}=await call<{id:string}[]>('/api/system/inquiries',200,{session:admin})
    assert.equal(leads.length,1)
    const {data:approval}=await call<{token:string;organization_id:string}>('/api/system/inquiries/'+leads[0].id,200,
      {session:admin,method:'PATCH',form:{action:'approve',reason:'Fictional identity verified'}})
    const firstPassword='FakeLaunchRetailer2026!'
    await call('/api/invitations/redeem',201,{form:{token:approval.token,password:firstPassword}})
    const newAccount=await signin(inquiry.email,firstPassword)
    assert.equal(newAccount.data.organization_id,approval.organization_id)
    await call('/api/orders/'+initial.id,404,{session:cookie(newAccount.headers)})
    const path='/api/accounts/'+newAccount.data.id+'/reset'
    await call(path,403,{session:retailer,form:{reason:'Fictional recovery'}})
    const {data:{token}}=await call<{token:string}>(path,200,{session:admin,form:{reason:'Verified fictional retailer identity'}})
    const changed='FakeRetailerReplacement2026!'
    await call('/api/auth/reset/finish',200,{form:{token,password:changed}})
    await call('/api/auth/reset/finish',400,{form:{token,password:changed}})
    await call('/api/session',401,{session:cookie(newAccount.headers)})
    await call('/api/login',401,{form:{email:inquiry.email,password:firstPassword}})
    await signin(inquiry.email,changed)
    await db.query("UPDATE orders SET status='delivered',updated_at=now()-interval '15 days' WHERE id=$1",[initial.id])
    await call('/api/system/retention/hold',200,{session:admin,form:{order_id:initial.id,reason:'Fictional hold',active:true}})
    const link=(await call<{token:string}>('/api/orders/'+initial.id+'/tracking',200,{session:retailer,form:{}})).data.token
    await db.query("UPDATE launch_inquiries SET decided_at=now()-interval '15 days'")
    await call('/api/system/retention',200,{session:admin,method:'PUT',form:{proof_days:0,lead_days:7,audit_days:0,expired_tracking_days:0,contact_days:7}})
    const retention='/api/system/retention/run'
    const preview=await call(retention,200,{session:admin,form:{preview:true,reason:''}})
    assert.equal(preview.data.lead_days,1)
    assert.equal(preview.data.contact_days,0)
    await call(retention,400,{session:admin,form:{preview:false,reason:'Owner approved fictional notice'}})
    await call(retention,200,{session:admin,form:{preview:false,confirmed:true,reason:'Owner approved fictional notice'}})
    assert.equal((await rows(db,'SELECT id FROM launch_inquiries')).length,0)
    await call('/api/tracking/lookup',200,{form:{token:link}})
    await call('/api/system/retention/hold',200,{session:admin,form:{order_id:initial.id,reason:'Fictional hold released',active:false}})
    assert.equal((await call(retention,200,{session:admin,form:{preview:false,confirmed:true,reason:'Owner approved fictional contact disposal'}})).data.contact_days,1)
    const archived=(await call<OrderDetail>('/api/orders/'+initial.id,200,{session:retailer})).data
    assert.equal(archived.price_cents,5000)
    assert.equal(archived.phone,'')
    assert.equal(archived.street,'')
    assert.deepEqual(archived.packages,initial.packages)
    await call('/api/tracking/lookup',404,{form:{token:link}})
    await call('/api/orders/'+initial.id+'/tracking',404,{session:retailer,form:{}})
    assert.ok(await one(db,'SELECT id FROM organizations WHERE id=$1',[approval.organization_id]))
    assert.ok(await one(db,'SELECT id FROM orders WHERE id=$1',[initial.id]))
  } finally { await instance.close() }
})

test('job retry state survives a failed run',async()=>{
  const db=await openDatabase()
  try {
    await monitoredJob(db,'fixture',1,async()=>{throw new Error('fictional job failure')})
    assert.equal((await one<{failures:number}>(db,"SELECT failures FROM launch_job_health WHERE name='fixture'")).failures,1)
    let calls=0
    await monitoredJob(db,'fixture',1,async()=>{calls++})
    assert.equal(calls,0)
    await db.query("UPDATE launch_job_health SET next_attempt=now() WHERE name='fixture'")
    await monitoredJob(db,'fixture',1,async()=>{calls++})
    assert.equal(calls,1)
    assert.equal((await one<{failures:number}>(db,"SELECT failures FROM launch_job_health WHERE name='fixture'")).failures,0)
  } finally { await db.close() }
})

test('encrypted backup restores records after an unexpected database process termination',{timeout:60_000},async()=>{
  const parent=await mkdtemp(join(tmpdir(),'delivery-launch-recovery-'))
  assert.equal(dirname(parent),tmpdir())
  const source=join(parent,'source'), restored=join(parent,'restored'), archived=join(parent,'database.dos')
  const key=randomBytes(32)
  const fixture=`import { openDatabase } from './server/db.ts'
    const db=await openDatabase(process.env.DELIVERY_RECOVERY_TEST);
    await db.query('INSERT INTO organizations(name) VALUES ($1)', ['Fictional recovery organization']);
    process.stdout.write('COMMITTED\\n');
    setInterval(()=>{},1000)`
  const writer=spawn(process.execPath,['--input-type=module','-e',fixture],{env:{...process.env,DELIVERY_RECOVERY_TEST:source},
    stdio:['ignore','pipe','pipe'],windowsHide:true})
  const exited=once(writer,'exit')
  try {
    let output=''
    for await (const chunk of writer.stdout) { output+=chunk; if (output.includes('COMMITTED')) break }
    assert.match(output,/COMMITTED/)
    writer.kill('SIGKILL')
    await exited
    const recovered=await openDatabase(source)
    assert.equal((await one<{name:string}>(recovered,'SELECT name FROM organizations')).name,'Fictional recovery organization')
    await recovered.close()
    await backupEmbedded(source,archived,key)
    await assert.rejects(verifyBackup(archived,randomBytes(32),'embedded'))
    const bytes=await readFile(archived)
    bytes[Math.floor(bytes.length/2)]^=1
    const damaged=join(parent,'damaged.dos')
    await writeFile(damaged,bytes)
    await assert.rejects(restoreEmbedded(damaged,join(parent,'rejected'),key))
    await restoreEmbedded(archived,restored,key)
    await assert.rejects(restoreEmbedded(archived,restored,key),/EEXIST/)
    const check=await openDatabase(restored)
    try { assert.equal((await one<{name:string}>(check,'SELECT name FROM organizations')).name,'Fictional recovery organization') }
    finally { await check.close() }
  } finally {
    if (writer.exitCode===null && writer.signalCode===null) { writer.kill();await exited }
    await rm(parent,{recursive:true,force:true})
  }
})
