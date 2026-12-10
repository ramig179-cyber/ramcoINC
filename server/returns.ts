import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { ReturnRequest, returnInput, returnReview } from '../shared/operations.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent, insertOrder, readOrder } from './orders.ts'

export async function listReturns(tx: Queryable, orderId: string | null) {
  const requests = await rows<Omit<ReturnRequest, 'packages'>>(tx, `SELECT r.id, r.order_id, o.reference, r.kind, r.reason,
    r.status, r.decision, r.created_at, r.replacement_order_id, replacement.reference AS replacement_reference
    FROM return_requests r JOIN orders o ON o.id = r.order_id LEFT JOIN orders replacement ON replacement.id = r.replacement_order_id
    WHERE ($1::uuid IS NULL OR o.id = $1) ORDER BY (r.status <> 'requested'), r.created_at DESC LIMIT 250`, [orderId])
  if (!requests.length) return []
  const pieces = await rows<ReturnRequest['packages'][number] & { request_id: string }>(tx,
    `SELECT p.id, p.reference, i.request_id, i.received_at FROM return_items i
    JOIN packages p ON p.id = i.package_id WHERE i.request_id = ANY($1::uuid[]) ORDER BY p.serial`, [requests.map(request => request.id)])
  return requests.map(request => ({ ...request, packages: pieces.filter(piece => piece.request_id === request.id) }))
}

export function requestReturn(db: Database, actor: Actor, orderId: string, form: z.infer<typeof returnInput>) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    const order = await one<{ status: string; contact_redacted_at: string | null }>(tx,
      'SELECT status,contact_redacted_at FROM orders WHERE id=$1 FOR UPDATE',[orderId])
    if (!order) throw new ApiError(404, 'not_found')
    const existing = await one<{ id: string; order_id: string }>(tx,
      'SELECT id, order_id FROM return_requests WHERE operation_id = $1', [form.operation_id])
    if (existing) {
      if (existing.order_id !== orderId) throw new ApiError(409, 'operation_conflict')
      return { id: existing.id }
    }
    if (order.contact_redacted_at || !['delivered', 'partial'].includes(order.status)) throw new ApiError(409, 'return_unavailable')
    const pieces = await rows<{ id: string }>(tx, `SELECT p.id FROM packages p WHERE p.order_id = $1
      AND p.id = ANY($2::uuid[]) AND p.status = 'delivered' AND NOT EXISTS (
        SELECT FROM return_items i JOIN return_requests r ON r.id = i.request_id
        WHERE i.package_id = p.id AND r.status <> 'rejected'
      )`, [orderId, form.packages])
    if (pieces.length !== form.packages.length) throw new ApiError(409, 'return_unavailable')
    const request = await one<{ id: string }>(tx, `INSERT INTO return_requests (operation_id, order_id, actor_id, kind, reason)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [form.operation_id, orderId, actor.id, form.kind, form.reason])
    await tx.query('INSERT INTO return_items (request_id, package_id) SELECT $1, unnest($2::uuid[])', [request.id, form.packages])
    await appendEvent(tx, actor.id, orderId, 'return_requested', { details: { request_id: request.id, kind: form.kind } })
    return request
  })
}

export function reviewReturn(db: Database, actor: Actor, requestId: string, form: z.infer<typeof returnReview>) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const request = await one<{ order_id: string; kind: string; status: string }>(tx,
      'SELECT order_id, kind, status FROM return_requests WHERE id = $1 FOR UPDATE', [requestId])
    if (!request) throw new ApiError(404, 'not_found')
    if (request.status !== 'requested') throw new ApiError(409, 'already_reviewed')
    let replacementId: string | null = null
    if (form.approved && request.kind === 'exchange') {
      const order = await readOrder(tx, actor, request.order_id)
      const quantity = await one<{ count: number }>(tx, 'SELECT count(*)::int AS count FROM return_items WHERE request_id = $1', [requestId])
      const replacement = await insertOrder(tx, actor, order.organization_id, randomUUID(),
        { ...order, external_reference: '', billable_pieces: quantity.count, delivery_date: null, window: '' })
      replacementId = replacement.id
      await appendEvent(tx, actor.id, replacementId, 'exchange_replacement', { details: { request_id: requestId, original_order_id: order.id } })
    }
    const status = form.approved ? 'approved' : 'rejected'
    await tx.query(`UPDATE return_requests SET status = $2, decision = $3, decided_by = $4,
      decided_at = now(), replacement_order_id = $5 WHERE id = $1`, [requestId, status, form.reason, actor.id, replacementId])
    await appendEvent(tx, actor.id, request.order_id, 'return_' + status, { details: { request_id: requestId, reason: form.reason, replacement_order_id: replacementId } })
    return { replacement_order_id: replacementId }
  })
}
