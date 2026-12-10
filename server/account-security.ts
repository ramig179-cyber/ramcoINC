import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Account, Language } from '../shared/domain.ts'
import { hashPassword, hashToken, issueSession, issueToken } from './auth.ts'
import { one, rows } from './db.ts'
import type { Database, Queryable } from './db.ts'
import { ApiError } from './errors.ts'

export type SecurityConfig = { key: Buffer; enrollment?: string; origin: string; mail?: { endpoint: URL; token: string } }
type Challenge = { account_id: string; credential_version: number; pending_secret: string | null;
  failures: number; sealed_secret: string | null; last_step: number | null; name: string; email: string; active: boolean }
type Mail = { recipient: string; subject: string; body: string }
export const secretKey = (key: string) => {
  const bytes = Buffer.from(key, 'base64url')
  if (bytes.length !== 32 || bytes.toString('base64url') !== key) throw new Error('Use a 32-byte base64url key.')
  return bytes
}
function constantEquals(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hashToken(a),'hex'), Buffer.from(hashToken(b),'hex'))
}
function seal(key: Buffer, scope: string, value: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(scope))
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}
function unseal(key: Buffer, scope: string, value: string) {
  const encoded = Buffer.from(value, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, encoded.subarray(0,12)).setAAD(Buffer.from(scope))
  decipher.setAuthTag(encoded.subarray(12,28))
  return Buffer.concat([decipher.update(encoded.subarray(28)),decipher.final()]).toString('utf8')
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32(key: Buffer) {
  let bits = 0, chunk = 0, output = ''
  for (const byte of key) {
    chunk = (chunk << 8) | byte
    bits += 8
    while (bits >= 5) { bits -= 5; output += alphabet[(chunk >>> bits) & 31] }
  }
  if (bits) output += alphabet[(chunk << (5-bits)) & 31]
  return output
}
export function totpCode(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac('sha1',secret).update(counter).digest()
  const offset = digest[digest.length - 1] & 15
  return String((digest.readUInt32BE(offset) & 0x7fff_ffff) % 1_000_000).padStart(6,'0')
}
export function securityEvent(db: Queryable, kind: string, account?: string, fingerprint?: string, request?: string) {
  return db.query('INSERT INTO security_events(kind,account_id,fingerprint,request_id) VALUES ($1,$2,$3,$4)',
    [kind,account ?? null,fingerprint ?? null,request ?? null])
}
export async function throttlePassword(db: Database, config: SecurityConfig, email: string, ip: string) {
  const fingerprint = (kind: string,value: string) => createHmac('sha256',config.key).update(kind + ':' + value).digest('hex')
  await db.transaction(async tx => {
    for (const [kind, value, limit] of [['by_account',email,12],['by_client',ip,50]] as const) {
      const digest = fingerprint(kind,value)
      const total = await one<{ count: number }>(tx, `SELECT count(*)::int AS count FROM security_events WHERE kind=$1
        AND fingerprint=$2 AND created_at>now()-interval '10 minutes'`, [kind,digest])
      if (total.count >= limit) throw new ApiError(429,'rate_limited')
      await securityEvent(tx,kind,undefined,digest)
    }
  })
}
export async function beginAdminAuth(db: Database, account: Account, version: number) {
  const challenge = issueToken()
  const enrolled = await db.transaction(async tx => {
    const member = await one(tx,'SELECT id FROM accounts WHERE id=$1 AND active AND credential_version=$2 FOR UPDATE',[account.id,version])
    if (!member) throw new ApiError(401,'sign_in_required')
    await tx.query(`INSERT INTO own_mfa_challenges(token_hash,account_id,credential_version,expires_at)
      VALUES ($1,$2,$3,now()+interval '5 minutes')`, [hashToken(challenge),account.id,version])
    return Boolean(await one(tx,'SELECT account_id FROM admin_authenticators WHERE account_id=$1',[account.id]))
  })
  return { challenge, next: enrolled ? 'mfa' as const : 'enroll' as const }
}
function readChallenge(tx: Queryable, token: string) {
  return one<Challenge>(tx, `SELECT c.account_id,c.credential_version,c.pending_secret,c.failures,m.sealed_secret,m.last_step,a.name,a.email,a.active
    FROM own_mfa_challenges c JOIN accounts a ON a.id=c.account_id JOIN memberships member ON member.account_id=a.id
    LEFT JOIN admin_authenticators m ON m.account_id=a.id WHERE c.token_hash=$1 AND c.expires_at>now() AND a.active
    AND a.credential_version=c.credential_version AND member.role='admin' FOR UPDATE OF a,c`, [hashToken(token)])
}
export async function enrollAdmin(db: Database, config: SecurityConfig, token: string, enrollment: string) {
  const result = await db.transaction(async tx => {
    const row = await readChallenge(tx,token)
    if (!row || row.sealed_secret || row.failures >= 5) return
    if (!config.enrollment || !constantEquals(config.enrollment,enrollment)) {
      await rejectChallenge(tx,row.account_id,token,'mfa_enrollment_failed')
      return
    }
    const bytes = row.pending_secret
      ? Buffer.from(unseal(config.key,row.account_id,row.pending_secret),'base64url') : randomBytes(20)
    await tx.query('UPDATE own_mfa_challenges SET pending_secret=$2 WHERE token_hash=$1',
      [hashToken(token),seal(config.key,row.account_id,bytes.toString('base64url'))])
    const secret = base32(bytes)
    const label = encodeURIComponent('Delivery OS:' + row.email)
    return { secret, uri: 'otpauth://totp/' + label + '?secret=' + secret + '&issuer=Delivery%20OS&digits=6&period=30' }
  })
  if (!result) throw new ApiError(401,'mfa_invalid')
  return result
}
async function rejectChallenge(tx: Queryable, account: string, token: string, kind: string) {
  await tx.query('UPDATE own_mfa_challenges SET failures=failures+1 WHERE token_hash=$1',[hashToken(token)])
  await securityEvent(tx,kind,account)
}
async function recoverCode(tx: Queryable, account: string, code: string) {
  return Boolean(await one(tx,`UPDATE admin_recovery_codes SET used_at=now()
    WHERE account_id=$1 AND code_hash=$2 AND used_at IS NULL RETURNING account_id`,
  [account,hashToken(code.replace(/[\s-]/g,'').toUpperCase())]))
}
export async function verifyAdmin(db: Database, config: SecurityConfig, token: string, code: string, old?: string) {
  const result = await db.transaction(async tx => {
    const row = await readChallenge(tx,token)
    if (!row || row.failures >= 5) return
    const stored = row.sealed_secret ?? row.pending_secret
    if (!stored) return
    const isTotp = /^\d{6}$/.test(code)
    const current = Math.floor(Date.now() / 30_000)
    const bytes = Buffer.from(unseal(config.key,row.account_id,stored),'base64url')
    const step = isTotp ? [current,current-1,current+1].find(step =>
      step > (row.last_step ?? -1) && constantEquals(code,totpCode(bytes,step))) : undefined
    const recovered = !isTotp && Boolean(row.sealed_secret) && await recoverCode(tx,row.account_id,code)
    if (step === undefined && !recovered) {
      await rejectChallenge(tx,row.account_id,token,'mfa_verification_failed')
      return
    }
    let recoveryCodes: string[] | undefined
    if (!row.sealed_secret && step !== undefined) {
      await tx.query('INSERT INTO admin_authenticators(account_id,sealed_secret,last_step) VALUES ($1,$2,$3)', [row.account_id,stored,step])
      recoveryCodes = []
      for (let count=0; count<8; count++) {
        const secret = randomBytes(12).toString('hex').toUpperCase()
        recoveryCodes.push(secret.match(/.{4}/g)!.join('-'))
        await tx.query('INSERT INTO admin_recovery_codes(account_id,code_hash) VALUES ($1,$2)',[row.account_id,hashToken(secret)])
      }
      await securityEvent(tx,'mfa_enrolled',row.account_id)
    } else if (step !== undefined) {
      await tx.query('UPDATE admin_authenticators SET last_step=$2 WHERE account_id=$1',[row.account_id,step])
    }
    if (recovered) {
      await securityEvent(tx,'mfa_recovery_code_used',row.account_id)
      await queueSecurityMail(tx, config, { recipient: row.email, subject: 'Delivery OS security / Sécurité',
        body: 'An offline recovery code was used for your account. / Un code de secours a été utilisé pour votre compte.' }, 60)
    }
    const account: Account = { id: row.account_id,name: row.name,email: row.email,active: true,role: 'admin',organization: null,organization_id: null }
    const session = await issueSession(tx,account,row.credential_version,true,old)
    await tx.query('DELETE FROM own_mfa_challenges WHERE token_hash=$1',[hashToken(token)])
    await securityEvent(tx,'login_succeeded',account.id)
    return { account, token: session, recovery_codes: recoveryCodes }
  })
  if (!result) throw new ApiError(401,'mfa_invalid')
  return result
}
export function listSessions(db: Database, actor: Account, token: string) {
  return rows(db,`SELECT id,created_at,last_seen_at,expires_at,token_hash=$2 AS current FROM sessions
    WHERE account_id=$1 AND expires_at>now() ORDER BY last_seen_at DESC LIMIT 100`,[actor.id,hashToken(token)])
}
export async function revokeSessions(db: Database, actor: Account, token: string, session?: string) {
  await db.transaction(async tx => {
    const result = await tx.query(`DELETE FROM sessions WHERE account_id=$1 AND token_hash<>$2 AND ($3::uuid IS NULL OR id=$3)`,
      [actor.id,hashToken(token),session ?? null])
    if (session && !result.affectedRows) throw new ApiError(404,'not_found')
    await securityEvent(tx,'sessions_revoked',actor.id)
  })
}
async function newReset(tx: Queryable, account: string) {
  const token = issueToken()
  await tx.query('DELETE FROM password_resets WHERE account_id=$1 AND used_at IS NULL',[account])
  await tx.query(`INSERT INTO password_resets(token_hash,account_id,expires_at) VALUES ($1,$2,now()+interval '30 minutes')`,[hashToken(token),account])
  return token
}
async function queueSecurityMail(tx: Queryable, config: SecurityConfig, message: Mail, minutes: number) {
  if (!config.mail) return
  const { id } = await one<{ id: string }>(tx,`INSERT INTO auth_mail(expires_at) VALUES (now()+make_interval(mins=>$1)) RETURNING id`,[minutes])
  await tx.query('UPDATE auth_mail SET payload=$2 WHERE id=$1',[id,seal(config.key,'auth-mail:' + id,JSON.stringify(message))])
}
export async function requestReset(db: Database, config: SecurityConfig, email: string, language: Language) {
  if (!config.mail) return
  await db.transaction(async tx => {
    const row = await one<{ id: string; email: string }>(tx,'SELECT id,email FROM accounts WHERE email=$1 AND active FOR UPDATE',[email])
    if (!row || await one(tx,`SELECT token_hash FROM password_resets WHERE account_id=$1 AND used_at IS NULL
      AND created_at>now()-interval '10 minutes'`,[row.id])) return
    const token = await newReset(tx,row.id)
    const url = config.origin + '/reset#' + token
    await queueSecurityMail(tx,config,{ recipient: row.email,subject: language === 'fr' ? 'Réinitialisation Delivery OS' : 'Delivery OS password reset',
      body: (language === 'fr' ? 'Lien à usage unique valable 30 minutes. ' : 'Single-use link valid for 30 minutes. ') + url },30)
    await securityEvent(tx,'password_reset_requested',row.id)
  })
}
export async function assistedReset(db: Database, actor: Account, account: string, reason: string) {
  return db.transaction(async tx => {
    const row = await one(tx,`SELECT a.id FROM accounts a JOIN memberships m ON m.account_id=a.id
      WHERE a.id=$1 AND a.active AND m.role<>'admin' FOR UPDATE OF a`,[account])
    if (!row) throw new ApiError(404,'not_found')
    const token = await newReset(tx,account)
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'verified_recovery_issued',$2)",
      [actor.id,JSON.stringify({ account,reason })])
    await securityEvent(tx,'assisted_reset_issued',account)
    return { token }
  })
}
export async function finishReset(db: Database, config: SecurityConfig | undefined, token: string, password: string) {
  const digest = hashToken(token)
  if (!await one(db,'SELECT account_id FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()',[digest])) {
    throw new ApiError(400,'invalid_reset')
  }
  const newHash = await hashPassword(password)
  await db.transaction(async tx => {
    const row = await one<{ id: string; email: string }>(tx,`SELECT a.id,a.email FROM accounts a JOIN password_resets p ON p.account_id=a.id
      WHERE p.token_hash=$1 AND p.used_at IS NULL AND p.expires_at>now() AND a.active FOR UPDATE OF a,p`,[digest])
    if (!row) throw new ApiError(400,'invalid_reset')
    await tx.query('UPDATE accounts SET password_hash=$2,credential_version=credential_version+1 WHERE id=$1',[row.id,newHash])
    await tx.query('UPDATE password_resets SET used_at=now() WHERE account_id=$1 AND used_at IS NULL',[row.id])
    await tx.query('DELETE FROM sessions WHERE account_id=$1',[row.id])
    await tx.query('DELETE FROM own_mfa_challenges WHERE account_id=$1',[row.id])
    await securityEvent(tx,'password_changed',row.id)
    if (config) await queueSecurityMail(tx,config,{ recipient: row.email,subject: 'Delivery OS security / Sécurité',
      body: 'Your password was changed. / Votre mot de passe a été modifié.' },60)
  })
}
export async function dispatchAuthMail(db: Database, config: SecurityConfig) {
  await db.query("UPDATE auth_mail SET payload=NULL,state='failed' WHERE state='pending' AND expires_at<=now()")
  if (!config.mail) return
  const provider = config.mail
  const pending = await rows<{ id: string; payload: string; attempts: number }>(db,`SELECT id,payload,attempts FROM auth_mail
    WHERE state='pending' AND expires_at>now() AND next_at<=now() ORDER BY next_at LIMIT 10`)
  for (const record of pending) {
    const message: Mail = JSON.parse(unseal(config.key,'auth-mail:' + record.id,record.payload))
    let sent = false
    try {
      const response = await fetch(provider.endpoint,{ method: 'POST',redirect: 'error',signal: AbortSignal.timeout(8000),
        headers:{ 'Content-Type':'application/json',Authorization:'Bearer ' + provider.token,'Idempotency-Key':record.id },
        body:JSON.stringify({ ...message,id:record.id,channel:'email' }) })
      sent = response.ok
    } catch { /* Leave transient errors for the next attempt. */ }
    const attempts = record.attempts + 1
    const final = sent || attempts >= 5
    await db.query(`UPDATE auth_mail SET attempts=$2,state=$3,payload=CASE WHEN $4 THEN NULL ELSE payload END,
      next_at=now()+make_interval(secs=>$5) WHERE id=$1`,[record.id,attempts,sent ? 'sent' : final ? 'failed' : 'pending',final,20 * 2 ** attempts])
  }
}

export async function recoverOwnerOffline(db: Database, email: string, password: string) {
  const hash=await hashPassword(password)
  await db.transaction(async tx=>{
    const mode=await one<{demo:boolean}>(tx,'SELECT demo FROM instance_mode')
    if (!mode || mode.demo) throw new Error('Owner recovery requires an initialized non-demo database.')
    const account=await one<{ id:string }>(tx,`SELECT a.id FROM accounts a JOIN memberships m ON m.account_id=a.id
      WHERE a.email=$1 AND a.active AND m.role='admin' FOR UPDATE OF a`,[email])
    if (!account) throw new Error('No matching enabled owner account.')
    await tx.query('UPDATE accounts SET password_hash=$2,credential_version=credential_version+1 WHERE id=$1',[account.id,hash])
    for (const table of ['sessions','own_mfa_challenges','admin_recovery_codes','admin_authenticators','password_resets']) {
      await tx.query('DELETE FROM '+table+' WHERE account_id=$1',[account.id])
    }
    await securityEvent(tx,'offline_owner_recovery',account.id)
  })
}
