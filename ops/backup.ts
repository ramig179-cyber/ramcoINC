import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { constants,createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdir, open, stat, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { PGlite } from '@electric-sql/pglite'

const formats = { embedded:'DOS-BK1-E', managed:'DOS-BK1-P' } as const
type Format=keyof typeof formats
const magicLength=9
const headerLength=magicLength+12
const tagLength=16

async function encrypt(input:Readable,output:string,key:Buffer,format:Format) {
  const destination=resolve(output)
  const temporary=destination+'.partial-'+randomBytes(10).toString('hex')
  const iv=randomBytes(12)
  const header=Buffer.concat([Buffer.from(formats[format]),iv])
  const cipher=createCipheriv('aes-256-gcm',key,iv).setAAD(header)
  await writeFile(temporary,header,{flag:'wx',mode:0o600})
  try {
    await pipeline(input,cipher,createWriteStream(temporary,{flags:'a'}))
    const file=await open(temporary,'a')
    try {
      await file.write(cipher.getAuthTag())
      await file.sync()
    } finally { await file.close() }
    await copyFile(temporary,destination,constants.COPYFILE_EXCL)
    const saved=await open(destination,'r+')
    try { await saved.sync() } finally { await saved.close() }
  } finally {
    await unlink(temporary)
  }
}
async function decrypted(input:string,key:Buffer,format:Format) {
  const descriptor=await open(resolve(input),'r')
  try {
    const size=(await descriptor.stat()).size
    if (size<=headerLength+tagLength) throw new Error('Backup file is truncated.')
    const header=Buffer.alloc(headerLength)
    const tag=Buffer.alloc(tagLength)
    await descriptor.read(header,0,headerLength,0)
    await descriptor.read(tag,0,tagLength,size-tagLength)
    if (header.subarray(0,magicLength).toString()!==formats[format]) throw new Error('Backup format does not match this command.')
    const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(magicLength)).setAAD(header).setAuthTag(tag)
    return { header,size,decipher }
  } finally { await descriptor.close() }
}
async function decode(input:string,key:Buffer,format:Format,sink:Writable) {
  const { size,decipher }=await decrypted(input,key,format)
  await pipeline(createReadStream(resolve(input),{start:headerLength,end:size-tagLength-1}),decipher,sink)
}
export async function verifyBackup(input:string,key:Buffer,format:Format) {
  await decode(input,key,format,new Writable({ write(_chunk,_encoding,done) { done() } }))
}
export async function backupEmbedded(source:string,output:string,key:Buffer) {
  if (!(await stat(resolve(source))).isDirectory()) throw new Error('Choose an existing stopped embedded database directory.')
  await stat(resolve(source,'PG_VERSION'))
  const db=new PGlite({dataDir:resolve(source)})
  try {
    await db.exec('CHECKPOINT')
    const dump=await db.dumpDataDir('gzip')
    const source=Readable.from((async function* () {
      const reader=dump.stream().getReader()
      try {
        let page=await reader.read()
        while (!page.done) { yield page.value;page=await reader.read() }
      } finally { reader.releaseLock() }
    })())
    await encrypt(source,output,key,'embedded')
  } finally { await db.close() }
  await verifyBackup(output,key,'embedded')
}
export async function restoreEmbedded(input:string,target:string,key:Buffer) {
  const buffers:Uint8Array<ArrayBuffer>[]=[]
  await decode(input,key,'embedded',new Writable({
    write(chunk:Buffer,_encoding,done) { buffers.push(new Uint8Array(chunk));done() },
  }))
  const destination=resolve(target)
  await mkdir(destination,{mode:0o700})
  const db=new PGlite({dataDir:destination,loadDataDir:new Blob(buffers)})
  try {
    const result=await db.query('SELECT 1 FROM schema_migrations LIMIT 1')
    if (!result.rows.length) throw new Error('Restored database has no migration history.')
  } finally { await db.close() }
}
function utilityEnvironment(input:string, ca?:string) {
  const url=new URL(input)
  if (!['postgresql:','postgres:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1) ||
      [...url.searchParams.keys()].some(name=>/^ssl/i.test(name))) throw new Error('Configure a PostgreSQL URL without TLS overrides.')
  const settings={...process.env}
  delete settings.PGSERVICE
  delete settings.PGOPTIONS
  return {...settings,PGHOST:url.hostname,PGPORT:url.port||'5432',PGDATABASE:decodeURIComponent(url.pathname.slice(1)),
    PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:'verify-full',
    PGSSLROOTCERT:ca?resolve(ca):'system'}
}
function command(name:string,args:string[],env:NodeJS.ProcessEnv) {
  const process=spawn(name,args,{env,stdio:['pipe','pipe','ignore'],windowsHide:true})
  const completed=new Promise<void>((resolve,reject)=>{
    process.once('error',()=>reject(new Error(name+' could not start.')))
    process.once('exit',code=>code===0?resolve():reject(new Error(name+' failed.')))
  })
  return { process,completed }
}
export async function backupManaged(connection:string,output:string,key:Buffer,ca?:string) {
  const { process:dump,completed }=command('pg_dump',['--format=custom','--no-owner'],utilityEnvironment(connection,ca))
  dump.stdin.end()
  const source=Readable.from((async function* () {
    for await (const chunk of dump.stdout) yield chunk
    await completed
  })())
  await Promise.all([completed,encrypt(source,output,key,'managed')])
  await verifyBackup(output,key,'managed')
}
export async function prepareManagedRestore(input:string,output:string,key:Buffer) {
  try { await stat(output); throw new Error('The restore path already exists.') }
  catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error }
  const destination=resolve(output)
  const temporary=destination+'.partial-'+randomBytes(10).toString('hex')
  await verifyBackup(input,key,'managed')
  try {
    await decode(input,key,'managed',createWriteStream(temporary,{flags:'wx',mode:0o600}))
    await copyFile(temporary,destination,constants.COPYFILE_EXCL)
  } finally { await unlink(temporary).catch(()=>undefined) }
}
