import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Account, OrderInput } from '../shared/domain.ts'
import { integrationScopes } from '../shared/integration-options.ts'
import type { IntegrationScope, KeyMetadata } from '../shared/integration-options.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { insertOrder, readOrder } from './orders.ts'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const keyColumns = 'id,name,prefix,organization_id,scopes,created_at,expires_at,revoked_at'
export const integrationKeyInput = z.object({
  name: z.string().trim().min(1).max(80), scopes: z.array(z.enum(integrationScopes)).min(1).max(integrationScopes.length),
  expires_days: z.number().int().min(1).max(365).nullable().default(90),
}).refine(form => new Set(form.scopes).size === form.scopes.length)

export function listCredentials(db: Database, actor: Actor) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, tx => rows<KeyMetadata>(tx, `SELECT ${keyColumns} FROM integration_credentials ORDER BY created_at DESC LIMIT 150`))
}

export function createCredential(db: Database, actor: Actor, form: z.infer<typeof integrationKeyInput>, demo: boolean) {
  requireRole(actor, 'retailer')
  const token = (demo ? 'dos_test_' : 'dos_live_') + randomBytes(32).toString('base64url')
  return withActor(db, actor, async tx => {
    const active = await one<{ count: number }>(tx, `SELECT count(*)::int FROM integration_credentials
      WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())`)
    if (active.count >= 12) throw new ApiError(409, 'integration_key_limit')
    const result = await one<KeyMetadata>(tx, `INSERT INTO integration_credentials
      (organization_id,actor_id,name,prefix,token_hash,scopes,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7::int IS NULL THEN NULL ELSE now()+($7::int*interval '1 day') END)
      RETURNING ${keyColumns}`, [actor.organization_id, actor.id, form.name, token.slice(0, 17), digest(token), form.scopes, form.expires_days])
    return { ...result, token }
  })
}

export function revokeCredential(db: Database, actor: Actor, keyId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    const result = await one(tx, 'UPDATE integration_credentials SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 RETURNING id', [keyId])
    if (!result) throw new ApiError(404, 'not_found')
  })
}

export type IntegrationIdentity = Actor & { keyId: string; scopes: IntegrationScope[] }
export async function authenticateKey(db: Database, header?: string): Promise<IntegrationIdentity> {
  const key = /^Bearer (dos_(?:test|live)_[\w-]{43})$/i.exec(header ?? '')?.[1]
  if (!key) throw new ApiError(401, 'integration_auth_required')
  const record = await one<Pick<Account, 'id' | 'organization_id' | 'role'> & { key_id: string; scopes: IntegrationScope[] }>(db,
    `SELECT a.id,k.organization_id,m.role,k.id AS key_id,k.scopes FROM integration_credentials k
    JOIN accounts a ON a.id=k.actor_id AND a.active JOIN memberships m ON m.account_id=a.id
    AND m.organization_id=k.organization_id AND m.role='retailer'
    WHERE k.token_hash=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())`, [digest(key)])
  if (!record) throw new ApiError(401, 'integration_auth_required')
  return { id: record.id, role: 'retailer', organization_id: record.organization_id, keyId: record.key_id, scopes: record.scopes }
}

function requestUuid(tenant: string, key: string) {
  const id = digest(JSON.stringify(['delivery-os/integration/v1', tenant, key]))
  return id.slice(0, 8) + '-' + id.slice(8, 12) + '-5' + id.slice(13, 16) + '-a' + id.slice(17, 20) + '-' + id.slice(20, 32)
}

export function integrationOrder(db: Database, actor: IntegrationIdentity, key: string, form: OrderInput) {
  const hash = digest(JSON.stringify(form))
  const tenant = actor.organization_id!
  return withActor(db, actor, async tx => {
    const prior = await one<{ body_hash: string; order_id: string }>(tx, `SELECT body_hash,order_id FROM integration_requests
      WHERE organization_id=$1 AND idempotency_key=$2`, [tenant, key])
    if (prior) {
      if (prior.body_hash !== hash) throw new ApiError(409, 'operation_conflict')
      return readOrder(tx, actor, prior.order_id)
    }
    const order = await insertOrder(tx, actor, tenant, requestUuid(tenant, key), form)
    await tx.query('INSERT INTO integration_requests (organization_id,idempotency_key,body_hash,order_id) VALUES ($1,$2,$3,$4)',
      [tenant, key, hash, order.id])
    return readOrder(tx, actor, order.id)
  })
}
