import type { z } from 'zod'
import type { OrderStatus, PackageStatus } from '../shared/domain.ts'
import type { Attempt, Charge, Exception, Proof, attemptInput, chargeInput, chargeReview, correctionInput, exceptionInput } from '../shared/operations.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { completeRouteIfReady, findRoute, setOrderStatus } from './dispatch.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent } from './orders.ts'

const terminal = new Set(['delivered', 'partial', 'failed'])
const exceptionFields = `e.id, e.order_id, o.reference, p.reference AS package_reference, e.code,
  e.notes, e.created_at, e.resolved_at, e.resolution`
const chargesFields = `c.id, c.order_id, o.reference, c.kind, c.quantity, c.notes, c.state,
  c.amount_cents, c.decision, c.created_at`

export async function visibleOrder(tx: Queryable, orderId: string) {
  const order = await one<{ id: string; status: OrderStatus }>(tx, 'SELECT id, status FROM orders WHERE id = $1', [orderId])
  if (!order) throw new ApiError(404, 'not_found')
  return order
}

async function assignedOrder(tx: Queryable, routeId: string, orderId: string) {
  const route = await findRoute(tx, routeId)
  if (!await one(tx, 'SELECT id FROM route_stops WHERE route_id = $1 AND order_id = $2', [routeId, orderId])) {
    throw new ApiError(404, 'not_found')
  }
  return { ...await visibleOrder(tx, orderId), route }
}

function imageBytes(data: string, format: 'jpeg' | 'png') {
  const prefix = 'data:image/' + format + ';base64,'
  if (!data.startsWith(prefix) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.slice(prefix.length))) throw new ApiError(400, 'invalid_proof')
  const bytes = Buffer.from(data.slice(prefix.length), 'base64')
  const magic = format === 'png' ? '89504e470d0a1a0a' : 'ffd8ff'
  const trailer = format === 'png' ? '49454e44ae426082' : 'ffd9'
  if (bytes.length < 16 || !bytes.toString('hex', 0, magic.length / 2).startsWith(magic) ||
    bytes.toString('hex', bytes.length - trailer.length / 2) !== trailer || bytes.length > 1_500_000) throw new ApiError(400, 'invalid_proof')
  return bytes
}

export function submitAttempt(db: Database, actor: Actor, routeId: string, orderId: string, form: z.infer<typeof attemptInput>) {
  requireRole(actor, 'driver')
  const requestHash = createHash('sha256').update(JSON.stringify(form)).digest('hex')
  const photos = form.photo ? [form.photo, ...form.photos] : form.photos
  const files = [
    ...photos.map(photo => ({ kind: 'photo', type: 'jpeg', body: imageBytes(photo, 'jpeg') })),
    { kind: 'signature', type: 'png', body: form.signature ? imageBytes(form.signature, 'png') : null },
  ]
  return withActor(db, actor, async tx => {
    const order = await assignedOrder(tx, routeId, orderId)
    const previous = await one<{ id: string; order_id: string; route_id: string; actor_id: string; request_hash: string | null }>(tx,
      'SELECT id,order_id,route_id,actor_id,request_hash FROM delivery_attempts WHERE operation_id = $1', [form.operation_id])
    if (previous) {
      if (previous.order_id !== orderId || previous.route_id !== routeId || previous.actor_id !== actor.id ||
          (previous.request_hash && previous.request_hash !== requestHash)) throw new ApiError(409, 'operation_conflict')
      return { id: previous.id, already_done: true }
    }
    if (order.route.status !== 'in_progress' || order.status !== 'out_for_delivery') throw new ApiError(409, 'attempt_locked')
    const pieces = await rows<{ status: PackageStatus }>(tx, "SELECT status FROM packages WHERE order_id = $1 AND status <> 'voided'", [orderId])
    const verified = pieces.filter(piece => piece.status === 'delivered').length
    if (!pieces.length || (form.outcome === 'delivered' && verified !== pieces.length) ||
      (form.outcome === 'partial' && (!verified || verified === pieces.length)) ||
      (form.outcome === 'failed' && verified !== 0)) throw new ApiError(409, 'attempt_pieces')
    const attempt = await one<{ id: string }>(tx, `INSERT INTO delivery_attempts
      (operation_id, order_id, route_id, actor_id, outcome, reason_code, notes, signer, proof_unavailable, request_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [form.operation_id, orderId, routeId, actor.id, form.outcome, form.reason_code, form.notes, form.signer, form.proof_unavailable, requestHash])
    for (const file of files) if (file.body) {
      await tx.query('INSERT INTO proof_files (attempt_id, order_id, kind, content_type, data) VALUES ($1,$2,$3,$4,$5)',
        [attempt.id, orderId, file.kind, 'image/' + file.type, file.body])
    }
    if (form.reason_code) await addException(tx, actor, orderId, routeId, form.reason_code, form.notes)
    await appendEvent(tx, actor.id, orderId, 'attempt_recorded', {
      details: { route_id: routeId, attempt_id: attempt.id, outcome: form.outcome, reason_code: form.reason_code },
    })
    await setOrderStatus(tx, actor, orderId, form.outcome)
    await completeRouteIfReady(tx, routeId)
    return { ...attempt, already_done: false }
  })
}

export async function listAttempts(tx: Queryable, orderId: string) {
  const attempts = await rows<Omit<Attempt, 'files'>>(tx, `SELECT id, outcome, reason_code, notes, signer, proof_unavailable, created_at
    FROM delivery_attempts WHERE order_id = $1 ORDER BY created_at DESC`, [orderId])
  const proofs = await rows<Proof & { attempt_id: string }>(tx,
    'SELECT id, attempt_id, kind FROM proof_files WHERE order_id = $1 ORDER BY created_at', [orderId])
  return attempts.map(attempt => ({ ...attempt, files: proofs.filter(file => file.attempt_id === attempt.id) }))
}

export function privateProof(db: Database, actor: Actor, proofId: string) {
  requireRole(actor, 'admin', 'retailer', 'driver')
  return withActor(db, actor, async tx => {
    const file = await one<{ data: Uint8Array; content_type: string }>(tx,
      'SELECT data, content_type FROM proof_files WHERE id = $1', [proofId])
    if (!file) throw new ApiError(404, 'not_found')
    return file
  })
}

async function addException(tx: Queryable, actor: Actor, orderId: string, routeId: string | null, code: string, notes: string, operationId?: string) {
  const item = await one<{ id: string }>(tx, `INSERT INTO delivery_exceptions (order_id, route_id, actor_id, code, notes, operation_id)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [orderId, routeId, actor.id, code, notes, operationId ?? null])
  await appendEvent(tx, actor.id, orderId, 'exception_reported', { details: { exception_id: item.id, code } })
  return item
}

export function reportException(db: Database, actor: Actor, orderId: string, form: z.infer<typeof exceptionInput>, routeId?: string) {
  requireRole(actor, 'admin', 'driver')
  return withActor(db, actor, async tx => {
    const prior = form.operation_id && await one<{ id: string; order_id: string; route_id: string | null; actor_id: string; code: string; notes: string }>(
      tx, 'SELECT id,order_id,route_id,actor_id,code,notes FROM delivery_exceptions WHERE operation_id=$1', [form.operation_id])
    if (prior) {
      if (prior.order_id !== orderId || prior.route_id !== (routeId ?? null) || prior.actor_id !== actor.id ||
          prior.code !== form.code || prior.notes !== form.notes) throw new ApiError(409, 'operation_conflict')
      return { id: prior.id, already_done: true }
    }
    if (actor.role === 'driver') {
      if (!routeId) throw new ApiError(400, 'choose_route')
      const order = await assignedOrder(tx, routeId, orderId)
      if (order.route.status === 'completed') throw new ApiError(409, 'route_locked')
    } else await visibleOrder(tx, orderId)
    return addException(tx, actor, orderId, routeId ?? null, form.code, form.notes, form.operation_id)
  })
}

export function listExceptions(tx: Queryable, orderId: string | null) {
  return rows<Exception>(tx, `SELECT ${exceptionFields} FROM delivery_exceptions e JOIN orders o ON o.id = e.order_id
    LEFT JOIN packages p ON p.id = e.package_id WHERE ($1::uuid IS NULL OR o.id = $1)
    ORDER BY (e.resolved_at IS NOT NULL), e.created_at DESC LIMIT 250`, [orderId])
}

export function resolveException(db: Database, actor: Actor, exceptionId: string, reason: string) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const item = await one<{ order_id: string }>(tx, `UPDATE delivery_exceptions SET resolved_at = now(), resolved_by = $2, resolution = $3
      WHERE id = $1 AND resolved_at IS NULL RETURNING order_id`, [exceptionId, actor.id, reason])
    if (!item) throw new ApiError(409, 'already_reviewed')
    await appendEvent(tx, actor.id, item.order_id, 'exception_resolved', { details: { exception_id: exceptionId, reason } })
  })
}

export function submitCharge(db: Database, actor: Actor, routeId: string, orderId: string, form: z.infer<typeof chargeInput>) {
  requireRole(actor, 'driver')
  return withActor(db, actor, async tx => {
    const order = await assignedOrder(tx, routeId, orderId)
    const existing = await one<{ id: string; order_id: string; route_id: string; actor_id: string }>(tx,
      'SELECT id, order_id, route_id, actor_id FROM charge_proposals WHERE operation_id = $1', [form.operation_id])
    if (existing) {
      if (existing.order_id !== orderId || existing.route_id !== routeId || existing.actor_id !== actor.id) throw new ApiError(409, 'operation_conflict')
      return { id: existing.id }
    }
    if (order.route.status === 'published') throw new ApiError(409, 'attempt_locked')
    const charge = await one<{ id: string }>(tx, `INSERT INTO charge_proposals
      (operation_id, order_id, route_id, actor_id, kind, quantity, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [form.operation_id, orderId, routeId, actor.id, form.kind, form.quantity, form.notes])
    await appendEvent(tx, actor.id, orderId, 'charge_proposed', { details: { charge_id: charge.id } })
    return charge
  })
}

export function listCharges(tx: Queryable, orderId: string | null, approvedOnly = false) {
  return rows<Charge>(tx, `SELECT ${chargesFields} FROM charge_proposals c JOIN orders o ON o.id = c.order_id
    WHERE ($1::uuid IS NULL OR o.id = $1) AND (NOT $2::boolean OR c.state = 'approved')
    ORDER BY (c.state <> 'pending'), c.created_at DESC LIMIT 250`, [orderId, approvedOnly])
}

export function reviewCharge(db: Database, actor: Actor, chargeId: string, form: z.infer<typeof chargeReview>) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const state = form.approved ? 'approved' : 'rejected'
    const item = await one<{ order_id: string }>(tx, `UPDATE charge_proposals SET state = $2, amount_cents = $3, decision = $4,
      decided_by = $5, decided_at = now() WHERE id = $1 AND state = 'pending' RETURNING order_id`,
    [chargeId, state, form.amount_cents, form.reason, actor.id])
    if (!item) throw new ApiError(409, 'already_reviewed')
    await appendEvent(tx, actor.id, item.order_id, 'charge_' + state,
      { details: { charge_id: chargeId, amount_cents: form.amount_cents, reason: form.reason } })
  })
}

export function correctOrderStatus(db: Database, actor: Actor, orderId: string, form: z.infer<typeof correctionInput>) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const assigned = await one<{ route_id: string }>(tx, 'SELECT route_id FROM route_stops WHERE order_id = $1', [orderId])
    const route = assigned ? await findRoute(tx, assigned.route_id) : null
    const order = await one<{ status: OrderStatus; contact_redacted_at: string | null }>(tx,
      'SELECT status,contact_redacted_at FROM orders WHERE id=$1 FOR UPDATE',[orderId])
    if (!order) throw new ApiError(404, 'not_found')
    if (form.status === order.status) throw new ApiError(409, 'status_unchanged')
    if (order.contact_redacted_at && !terminal.has(form.status)) throw new ApiError(409,'correction_conflict')
    const pieces = await rows<{ status: PackageStatus }>(tx, "SELECT status FROM packages WHERE order_id = $1 AND status <> 'voided'", [orderId])
    if (pieces.some(piece => piece.status === 'returned')) throw new ApiError(409, 'correction_conflict')
    const verified = pieces.filter(piece => piece.status === 'delivered').length
    if (form.status === 'accepted' && route ||
      form.status === 'scheduled' && (!route || !['draft', 'published'].includes(route.status)) ||
      (form.status === 'out_for_delivery' || terminal.has(form.status)) && (!route || !['in_progress', 'completed'].includes(route.status)) ||
      form.status === 'delivered' && verified !== pieces.length ||
      form.status === 'partial' && (!verified || verified === pieces.length) ||
      form.status === 'failed' && verified !== 0) throw new ApiError(409, 'correction_conflict')
    if (route?.status === 'completed' && form.status === 'out_for_delivery') {
      await tx.query("UPDATE routes SET status = 'in_progress' WHERE id = $1", [route.id])
    }
    await setOrderStatus(tx, actor, orderId, form.status)
    await appendEvent(tx, actor.id, orderId, 'status_corrected', { details: { before: order.status, after: form.status, reason: form.reason } })
    if (route) await completeRouteIfReady(tx, route.id)
  })
}
import { createHash } from 'node:crypto'
