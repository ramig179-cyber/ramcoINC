import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { TrackingStatus } from '../shared/operations.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database } from './db.ts'
import { visibleOrder } from './delivery.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent } from './orders.ts'

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const tokenFor = (secret: string, nonce: string) => createHmac('sha256', secret).update('tracking:' + nonce).digest('base64url')

export async function trackingLink(db: Database, actor: Actor, orderId: string, renew = false) {
  requireRole(actor, 'admin', 'retailer')
  const { secret } = await one<{ secret: string }>(db, "SELECT secret FROM instance_secrets WHERE name = 'tracking'")
  return withActor(db, actor, async tx => {
    await visibleOrder(tx, orderId)
    const current = !renew && await one<{ nonce: string; expires_at: string }>(tx,
      'SELECT nonce, expires_at FROM tracking_links WHERE order_id = $1 AND revoked_at IS NULL AND expires_at > now()', [orderId])
    if (current) return { token: tokenFor(secret, current.nonce), expires_at: current.expires_at }
    const nonce = randomUUID()
    const token = tokenFor(secret, nonce)
    const entry = await one<{ expires_at: string }>(tx, `INSERT INTO tracking_links (order_id, nonce, token_hash, expires_at)
      VALUES ($1,$2,$3,now() + interval '30 days') ON CONFLICT (order_id) DO UPDATE SET
      nonce = excluded.nonce, token_hash = excluded.token_hash, expires_at = excluded.expires_at, revoked_at = NULL
      RETURNING expires_at`, [orderId, nonce, digest(token)])
    await appendEvent(tx, actor.id, orderId, 'tracking_issued')
    return { token, expires_at: entry.expires_at }
  })
}

export function revokeTracking(db: Database, actor: Actor, orderId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    await visibleOrder(tx, orderId)
    if (await one(tx, 'UPDATE tracking_links SET revoked_at = now() WHERE order_id = $1 AND revoked_at IS NULL RETURNING order_id', [orderId])) {
      await appendEvent(tx, actor.id, orderId, 'tracking_revoked')
    }
  })
}

export function publicTracking(db: Database, token: string) {
  return db.transaction(async tx => {
    const order = await one<Omit<TrackingStatus, 'events'> & { id: string }>(tx, `SELECT o.id, o.reference, o.status,
      coalesce(r.service_date, o.delivery_date)::text AS date, o."window", o.updated_at
      FROM tracking_links t JOIN orders o ON o.id = t.order_id LEFT JOIN route_stops s ON s.order_id = o.id
      LEFT JOIN routes r ON r.id = s.route_id WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()`, [digest(token)])
    if (!order) throw new ApiError(404, 'tracking_unavailable')
    const events = await rows<TrackingStatus['events'][number]>(tx, `SELECT kind, created_at FROM order_events WHERE order_id = $1
      AND kind IN ('accepted','scheduled','out_for_delivery','delivered','partial','failed')
      ORDER BY number DESC LIMIT 12`, [order.id])
    const { reference, status, date, window, updated_at } = order
    return { reference, status, date, window, updated_at, events }
  })
}
