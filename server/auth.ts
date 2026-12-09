import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { demoAccounts, demoPassword } from '../shared/domain.ts'
import type { Account, inviteInput, Organization, Role } from '../shared/domain.ts'
import type { z } from 'zod'
import { one, rows } from './db.ts'
import type { Database, Queryable } from './db.ts'
import { ApiError } from './errors.ts'

function scrypt(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, 64, { N: 65_536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}
const hours = 12
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
const issueToken = () => randomBytes(32).toString('base64url')
const accountColumns = `a.id, a.name, a.email, a.active, m.role, m.organization_id, o.name AS organization`
const accountTables = `accounts a JOIN memberships m ON a.id = m.account_id LEFT JOIN organizations o ON m.organization_id = o.id`

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await scrypt(password, salt)).toString('hex')
}

async function checkPassword(password: string, stored?: string) {
  const [salt, hash] = stored?.split(':') ?? ['0'.repeat(32), '0'.repeat(128)]
  const calculated = await scrypt(password, salt)
  return timingSafeEqual(calculated, Buffer.from(hash, 'hex'))
}

export function sessionCookie(token: string, secure: boolean) {
  const maxAge = token ? hours * 3600 : 0
  return `delivery_session=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
}

export function readSession(cookie?: string) {
  return cookie?.match(/(?:^|;\s*)delivery_session=([\w-]{43})(?:;|$)/)?.[1]
}

export function sessionAccount(db: Database, token: string) {
  return one<Account>(db, `SELECT ${accountColumns} FROM sessions s JOIN ${accountTables} ON s.account_id = a.id
    WHERE s.token_hash = $1 AND s.expires_at > now() AND a.active`, [hashToken(token)])
}

export async function closeSession(db: Database, token: string) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)])
}

export async function login(db: Database, email: string, password: string) {
  const account = await one<Account & { password_hash: string }>(db,
    `SELECT ${accountColumns}, a.password_hash FROM ${accountTables} WHERE a.email = $1`, [email])
  const passwordMatches = await checkPassword(password, account?.password_hash)
  if (!account?.active || !passwordMatches) throw new ApiError(401, 'invalid_login')
  const token = issueToken()
  await db.transaction(async tx => {
    await tx.exec('DELETE FROM sessions WHERE expires_at <= now()')
    await tx.query(`INSERT INTO sessions (token_hash, account_id, expires_at)
      VALUES ($1, $2, now() + interval '12 hours')`, [hashToken(token), account.id])
  })
  const profile: Account = {
    id: account.id, name: account.name, email: account.email, role: account.role,
    organization_id: account.organization_id, organization: account.organization, active: account.active,
  }
  return { token, account: profile }
}

async function addAccount(db: Queryable, name: string, email: string, hash: string, role: Role, organizationId: string | null) {
  const { id } = await one<{ id: string }>(db, `INSERT INTO accounts (name, email, password_hash)
    VALUES ($1, $2, $3) RETURNING id`, [name, email, hash])
  await db.query('INSERT INTO memberships VALUES ($1, $2, $3)', [id, role, organizationId])
  return id
}

export function listAccounts(db: Database) {
  return rows<Account>(db, `SELECT ${accountColumns} FROM ${accountTables} ORDER BY m.role, a.name`)
}

export async function invite(db: Database, actor: Account, form: z.infer<typeof inviteInput>) {
  const token = issueToken()
  await db.transaction(async tx => {
    if (await one(tx, 'SELECT 1 FROM accounts WHERE email = $1', [form.email])) throw new ApiError(409, 'email_exists')
    if (form.organization_id && !await one(tx, 'SELECT 1 FROM organizations WHERE id = $1', [form.organization_id])) {
      throw new ApiError(404, 'not_found')
    }
    await tx.query('DELETE FROM invitations WHERE email = $1 AND used_at IS NULL', [form.email])
    await tx.query(`INSERT INTO invitations (token_hash, email, name, role, organization_id, created_by, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, now() + interval '48 hours')`,
    [hashToken(token), form.email, form.name, form.role, form.organization_id, actor.id])
    await tx.query(`INSERT INTO admin_events (actor_id, kind, details) VALUES ($1, 'invited', $2)`,
      [actor.id, JSON.stringify(form)])
  })
  return token
}

export async function redeemInvitation(db: Database, token: string, password: string) {
  const hash = await hashPassword(password)
  await db.transaction(async tx => {
    const form = await one<z.infer<typeof inviteInput>>(tx,
      `UPDATE invitations SET used_at = now() WHERE token_hash = $1 AND expires_at > now()
        AND used_at IS NULL RETURNING name, email, role, organization_id`, [hashToken(token)])
    if (!form) throw new ApiError(400, 'invalid_invite')
    await addAccount(tx, form.name, form.email, hash, form.role, form.organization_id)
  })
}

export async function setAccountActive(db: Database, actor: Account, target: string, active: boolean) {
  if (actor.id === target) throw new ApiError(409, 'self_revoke')
  await db.transaction(async tx => {
    if (!await one(tx, 'UPDATE accounts SET active = $2 WHERE id = $1 RETURNING id', [target, active])) {
      throw new ApiError(404, 'not_found')
    }
    if (!active) await tx.query('DELETE FROM sessions WHERE account_id = $1', [target])
    await tx.query(`INSERT INTO admin_events (actor_id, kind, details) VALUES ($1, 'account_access_changed', $2)`,
      [actor.id, JSON.stringify({ target, active })])
  })
}

export async function seedAccounts(db: Database, demo: boolean, owner?: { email: string; password: string }) {
  const configured = await one<{ demo: boolean }>(db, 'SELECT demo FROM instance_mode')
  if (configured) {
    if (configured.demo !== demo) throw new Error('Use a separate DATA_DIR when changing DEMO_MODE.')
    return
  }
  if (!demo && !owner) throw new Error('Set OWNER_EMAIL and OWNER_PASSWORD to initialize a non-demo database.')
  const hash = await hashPassword(owner?.password ?? demoPassword)
  await db.transaction(async tx => {
    await tx.query('INSERT INTO instance_mode (demo) VALUES ($1)', [demo])
    if (demo) {
      const organizations = await rows<Organization>(tx, `INSERT INTO organizations (name)
        VALUES ('Maison Nordique'), ('Atelier Relais') RETURNING id, name`)
      for (const account of demoAccounts) {
        const organization = account.role === 'retailer' ? organizations[account.email.startsWith('camille') ? 0 : 1] : null
        await addAccount(tx, account.name, account.email, hash, account.role, organization?.id ?? null)
      }
      await tx.exec("INSERT INTO vehicles (name) VALUES ('Truck 01'), ('Truck 02')")
    } else if (owner) {
      await addAccount(tx, 'Owner', owner.email, hash, 'admin', null)
    }
  })
}
