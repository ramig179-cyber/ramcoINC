import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList } from 'node:net'
import { checkServerIdentity } from 'node:tls'
import { z } from 'zod'
import { webhookEvents } from '../shared/integration-options.ts'
import type { WebhookDelivery, WebhookSubscription } from '../shared/integration-options.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database } from './db.ts'
import { ApiError, requireRole } from './errors.ts'

export const webhookInput = z.object({
  name: z.string().trim().min(1).max(80), url: z.string().trim().max(500).nullable(),
  events: z.array(z.enum(webhookEvents)).min(1).max(webhookEvents.length),
  sandbox_failures: z.number().int().min(0).max(4).default(0),
}).refine(form => new Set(form.events).size === form.events.length && (!form.url || !form.sandbox_failures))

const subscriptionFields = 'id,name,organization_id,url,events,sandbox_failures,created_at,revoked_at'
const signingKey = (master: string, id: string) => createHmac('sha256', master).update('delivery-os/webhook/' + id).digest('base64url')
export const signedPayload = (key: string, time: string, body: string) =>
  'sha256=' + createHmac('sha256', key).update(time + '.' + body).digest('hex')

function endpointFor(url: string, allowedOrigins: readonly string[]) {
  try {
    const endpoint = new URL(url)
    if (endpoint.protocol === 'https:' && allowedOrigins.includes(endpoint.origin) && !endpoint.username &&
      !endpoint.password && !endpoint.hash && !endpoint.hostname.endsWith('.')) return endpoint
  } catch { /* invalid addresses use the same configuration error */ }
  throw new ApiError(400, 'webhook_destination')
}

export function listWebhooks(db: Database, actor: Actor) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, tx => rows<WebhookSubscription>(tx, `SELECT ${subscriptionFields} FROM webhook_subscriptions ORDER BY created_at DESC LIMIT 120`))
}

export async function createWebhook(db: Database, actor: Actor, form: z.infer<typeof webhookInput>, allowedOrigins: readonly string[], demo: boolean) {
  requireRole(actor, 'retailer')
  if (!form.url && !demo) throw new ApiError(400, 'webhook_destination')
  const target = form.url ? endpointFor(form.url, allowedOrigins).href : null
  const { secret } = await one<{ secret: string }>(db, "SELECT secret FROM instance_secrets WHERE name='webhook'")
  return withActor(db, actor, async tx => {
    const existing = await one<{ count: number }>(tx, 'SELECT count(*)::int FROM webhook_subscriptions WHERE revoked_at IS NULL')
    if (existing.count >= 8) throw new ApiError(409, 'webhook_limit')
    const subscription = await one<WebhookSubscription>(tx, `INSERT INTO webhook_subscriptions
      (organization_id,actor_id,name,url,events,sandbox_failures) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${subscriptionFields}`,
    [actor.organization_id, actor.id, form.name, target, form.events, form.sandbox_failures])
    return { ...subscription, signing_secret: signingKey(secret, subscription.id) }
  })
}

export async function revokeWebhook(db: Database, actor: Actor, subscriptionId: string) {
  requireRole(actor, 'admin', 'retailer')
  await withActor(db, actor, async tx => {
    if (!await one(tx, 'UPDATE webhook_subscriptions SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1 RETURNING id', [subscriptionId])) {
      throw new ApiError(404, 'not_found')
    }
  })
  await db.query("UPDATE webhook_deliveries SET state='canceled',lease_id=NULL,leased_until=NULL WHERE subscription_id=$1 AND state IN ('pending','retry')", [subscriptionId])
}

export function webhookLogs(db: Database, actor: Actor, subscriptionId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT id FROM webhook_subscriptions WHERE id=$1', [subscriptionId])) throw new ApiError(404, 'not_found')
    const deliveries = await rows<Omit<WebhookDelivery, 'log'>>(tx, `SELECT id,subscription_id,kind,state,attempts,next_at,created_at,payload
      FROM webhook_deliveries WHERE subscription_id=$1 ORDER BY created_at DESC LIMIT 60`, [subscriptionId])
    const attempts = !deliveries.length ? [] : await rows<WebhookDelivery['log'][number] & { delivery_id: string }>(tx,
      'SELECT delivery_id,attempt,sent_at,status_code,outcome,signature,signature_time FROM webhook_attempts WHERE delivery_id=ANY($1::uuid[]) ORDER BY attempt DESC',
      [deliveries.map(item => item.id)])
    const byId = new Map<string, WebhookDelivery['log']>()
    for (const item of attempts) {
      const history = byId.get(item.delivery_id) ?? []
      history.push(item)
      byId.set(item.delivery_id, history)
    }
    return deliveries.map(item => ({ ...item, log: byId.get(item.id) ?? [] }))
  })
}

export function sendTestWebhook(db: Database, actor: Actor, subscriptionId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT id FROM webhook_subscriptions WHERE id=$1 AND revoked_at IS NULL', [subscriptionId])) {
      throw new ApiError(404, 'not_found')
    }
    return one<{ id: string }>(tx, "INSERT INTO webhook_deliveries (subscription_id,kind,payload) VALUES ($1,'webhook.test',$2) RETURNING id",
      [subscriptionId, JSON.stringify({ event: 'webhook.test', reference: 'DEMO-ORDER', status: 'delivered', occurred_at: new Date().toISOString() })])
  })
}

export async function retryWebhook(db: Database, actor: Actor, deliveryId: string) {
  requireRole(actor, 'admin', 'retailer')
  const visible = await withActor(db, actor, tx => one(tx, `SELECT d.id FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id
    WHERE d.id=$1 AND s.revoked_at IS NULL AND d.state='retry'`, [deliveryId]))
  if (!visible) throw new ApiError(404, 'not_found')
  await db.query("UPDATE webhook_deliveries SET next_at=now() WHERE id=$1 AND state='retry' AND (leased_until IS NULL OR leased_until<=now())", [deliveryId])
}

const nonPublic = new BlockList()
for (const [base, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(base, prefix, 'ipv4')

async function sendHttps(endpoint: URL, body: string, headers: Record<string, string>) {
  const destinations = await lookup(endpoint.hostname, { all: true, family: 4 })
  if (!destinations.length || destinations.some(destination => nonPublic.check(destination.address, 'ipv4'))) {
    throw new Error('destination_unavailable')
  }
  return new Promise<number>((resolve, reject) => {
    const outbound = request({ protocol: 'https:', hostname: destinations[0].address, port: endpoint.port || 443,
      servername: endpoint.hostname, checkServerIdentity: (_host, cert) => checkServerIdentity(endpoint.hostname, cert),
      rejectUnauthorized: true, agent: false, path: endpoint.pathname + endpoint.search, method: 'POST',
      headers: { ...headers, Host: endpoint.host, 'Content-Length': Buffer.byteLength(body).toString() },
    }, response => {
      resolve(response.statusCode ?? 500)
      response.destroy()
    })
    const deadline = setTimeout(() => outbound.destroy(new Error('request_timeout')), 8_000)
    outbound.once('error', reject)
    outbound.once('close', () => clearTimeout(deadline))
    outbound.end(body)
  })
}

type Job = {
  id: string; subscription_id: string; kind: string; payload: Record<string, unknown>; attempts: number; url: string | null; sandbox_failures: number;
}

export async function deliverWebhooks(db: Database, allowedOrigins: readonly string[], limit = 25) {
  const { secret } = await one<{ secret: string }>(db, "SELECT secret FROM instance_secrets WHERE name='webhook'")
  let processed = 0
  for (let index = 0; index < limit; index++) {
    const lease = randomUUID()
    const job = await one<Job>(db, `WITH due AS (
      SELECT d.id FROM webhook_deliveries d JOIN webhook_subscriptions w ON w.id=d.subscription_id
      WHERE w.revoked_at IS NULL AND d.state IN ('pending','retry') AND d.next_at<=now()
        AND (d.leased_until IS NULL OR d.leased_until<=now()) ORDER BY d.next_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED)
      UPDATE webhook_deliveries d SET lease_id=$1,leased_until=now()+interval '2 minutes'
      FROM due,webhook_subscriptions w WHERE d.id=due.id AND w.id=d.subscription_id
      RETURNING d.id,d.subscription_id,d.kind,d.payload,d.attempts,w.url,w.sandbox_failures`, [lease])
    if (!job) break
    const time = Math.floor(Date.now() / 1000).toString()
    const body = JSON.stringify({ id: job.id, ...job.payload })
    const key = signingKey(secret, job.subscription_id)
    const signature = signedPayload(key, time, body)
    const attempt = job.attempts + 1
    let status: number | null = null
    let outcome = 'network_error'
    try {
      if (job.url) {
        status = await sendHttps(endpointFor(job.url, allowedOrigins), body, { 'Content-Type': 'application/json',
          'X-Delivery-Event': job.kind, 'X-Delivery-Signature': signature, 'X-Delivery-Timestamp': time, 'X-Delivery-Id': job.id })
      } else {
        const valid = timingSafeEqual(Buffer.from(signature), Buffer.from(signedPayload(key, time, body)))
        status = !valid ? 401 : attempt <= job.sandbox_failures ? 503 : 204
      }
      outcome = status >= 200 && status < 300 ? 'accepted' : 'http_error'
    } catch (error) {
      if (error instanceof ApiError) outcome = 'destination_disabled'
    }
    const state = outcome === 'accepted' ? 'delivered' : attempt >= 5 ? 'failed' : 'retry'
    await db.transaction(async tx => {
      if (!await one(tx, `UPDATE webhook_deliveries SET attempts=$3,state=$4,next_at=now()+($5::int*interval '1 minute'),
        leased_until=NULL,lease_id=NULL WHERE id=$1 AND lease_id=$2 RETURNING id`, [job.id, lease, attempt, state, 2 ** (attempt - 1)])) return
      await tx.query(`INSERT INTO webhook_attempts (delivery_id,attempt,status_code,outcome,signature,signature_time)
        VALUES ($1,$2,$3,$4,$5,$6)`, [job.id, attempt, status, outcome, signature, time])
    })
    processed++
  }
  return { processed }
}
