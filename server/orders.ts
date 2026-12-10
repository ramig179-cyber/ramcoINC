import { randomBytes } from 'node:crypto'
import { calculatePrice, defaultRates, localDate, services, snapshotRate } from '../shared/domain.ts'
import type { Order, OrderDetail, OrderEvent, OrderInput, Package, Rate, RateInput, RateSnapshot, Service } from '../shared/domain.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { ensureService } from './launch.ts'

const orderFields = `o.id, o.organization_id, org.name AS organization, o.reference, o.status,
  o.external_reference, o.recipient, o.phone, o.email, o.street, o.unit, o.city, o.postal_code, o.pickup,
  o.delivery_date::text, o."window", o.service, o.instructions, o.handling, o.price_cents, o.version,
  o.created_at, o.updated_at, i.description, i.billable_pieces, r.status AS route_status, o.fulfillment_path`
const orderJoins = `FROM orders o JOIN organizations org ON org.id = o.organization_id
  JOIN order_items i ON i.order_id = o.id LEFT JOIN route_stops s ON s.order_id = o.id
  LEFT JOIN routes r ON r.id = s.route_id`
const inputFields = ['external_reference', 'recipient', 'phone', 'email', 'street', 'unit', 'city', 'postal_code',
  'pickup', 'delivery_date', 'window', 'service', 'instructions', 'handling', 'fulfillment_path'] as const

export async function appendEvent(db: Queryable, actorId: string, orderId: string, kind: string,
  options: { packageId?: string; operationId?: string; details?: object } = {}) {
  await db.query(`INSERT INTO order_events (order_id, package_id, kind, actor_id, operation_id, details)
    VALUES ($1, $2, $3, $4, $5, $6)`, [orderId, options.packageId ?? null, kind, actorId,
    options.operationId ?? null, JSON.stringify(options.details ?? {})])
}

export function listOrders(db: Database, actor: Actor, search: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, tx => rows<Order>(tx, `SELECT ${orderFields} ${orderJoins}
    WHERE $1 = '' OR strpos(lower(concat_ws(' ', o.reference, o.recipient, o.external_reference, org.name, o.city)), lower($1)) > 0
      OR EXISTS (SELECT FROM packages p WHERE p.order_id = o.id AND (strpos(lower(p.reference), lower($1)) > 0 OR p.scan_code = $1))
    ORDER BY o.created_at DESC, o.reference DESC LIMIT 150`, [search]))
}

export async function readOrder(tx: Queryable, actor: Actor, orderId: string): Promise<OrderDetail> {
  const order = await one<Order>(tx, `SELECT ${orderFields} ${orderJoins} WHERE o.id = $1`, [orderId])
  if (!order) throw new ApiError(404, 'not_found')
  const packages = await rows<Package>(tx, `SELECT id, serial, reference, scan_code, status
    FROM packages WHERE order_id = $1 ORDER BY serial`, [orderId])
  const events = await rows<OrderEvent>(tx, `SELECT e.number::int, e.kind, e.created_at,
    ${actor.role === 'admin' ? 'e.details, delivery_private.audit_actor(e.actor_id) AS actor' : "'{}'::jsonb AS details, NULL AS actor"},
    p.reference AS package_reference
    FROM order_events e LEFT JOIN packages p ON p.id = e.package_id
    WHERE e.order_id = $1 ORDER BY e.number DESC`, [orderId])
  return { ...order, packages, events }
}

export function orderDetail(db: Database, actor: Actor, orderId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, tx => readOrder(tx, actor, orderId))
}

export function resolveOrganization(actor: Actor, organizationId?: string) {
  if (actor.role === 'retailer') return actor.organization_id!
  if (!organizationId) throw new ApiError(400, 'select_retailer')
  return organizationId
}

async function currentRate(tx: Queryable, organizationId: string, service: Service) {
  const rate = await one<Rate>(tx, `SELECT service, version, base_cents, included_pieces, extra_cents, promotion, volume_tiers
    FROM rates WHERE organization_id = $1 AND service = $2 ORDER BY version DESC LIMIT 1`, [organizationId, service])
  return rate ?? await one<Rate>(tx,`SELECT service,version,base_cents,included_pieces,extra_cents,promotion,volume_tiers
    FROM launch_default_rates WHERE service=$1`,[service]) ?? defaultRates[service]
}

export function getRates(db: Database, actor: Actor, organizationId?: string) {
  requireRole(actor, 'admin', 'retailer')
  const tenant = resolveOrganization(actor, organizationId)
  return withActor(db, actor, async tx => {
    const rates: Rate[] = []
    for (const service of services) rates.push(await currentRate(tx, tenant, service))
    return { rates, today: localDate() }
  })
}

export function saveRate(db: Database, actor: Actor, organizationId: string, service: Service, form: RateInput) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT 1 FROM organizations WHERE id = $1', [organizationId])) throw new ApiError(404, 'not_found')
    const { version } = await currentRate(tx, organizationId, service)
    const rate = await one<Rate>(tx, `INSERT INTO rates (organization_id, service, version, base_cents, included_pieces,
      extra_cents, promotion, volume_tiers, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING service, version, base_cents, included_pieces, extra_cents, promotion, volume_tiers`,
    [organizationId, service, version + 1, form.base_cents, form.included_pieces, form.extra_cents,
      form.promotion && JSON.stringify(form.promotion), JSON.stringify(form.volume_tiers), actor.id])
    await tx.query("INSERT INTO admin_events (actor_id, kind, details) VALUES ($1, 'retailer_rate_changed', $2)",
      [actor.id, JSON.stringify({ retailer: organizationId, service, version: rate.version })])
    return rate
  })
}

async function resizePackages(tx: Queryable, order: { id: string; reference: string }, count: number) {
  const existing = await rows<Package>(tx, `SELECT id, serial, status FROM packages WHERE order_id = $1 ORDER BY serial`, [order.id])
  const active = existing.filter(piece => piece.status !== 'voided')
  if (active.length > count) {
    const removed = active.slice(count)
    if (removed.some(piece => piece.status !== 'expected')) throw new ApiError(409, 'custody_locked')
    await tx.query("UPDATE packages SET status = 'voided' WHERE id = ANY($1::uuid[])", [removed.map(piece => piece.id)])
  }
  let serial = existing.at(-1)?.serial ?? 0
  for (let index = active.length; index < count; index++) {
    serial++
    const reference = order.reference.replace('ORD-', 'PKG-') + '-' + String(serial).padStart(2, '0')
    await tx.query('INSERT INTO packages (order_id, serial, reference, scan_code) VALUES ($1, $2, $3, $4)',
      [order.id, serial, reference, 'DOS1:' + randomBytes(18).toString('base64url')])
  }
}

export function createOrder(db: Database, actor: Actor, organizationId: string | undefined, requestId: string, form: OrderInput) {
  requireRole(actor, 'admin', 'retailer')
  const tenant = resolveOrganization(actor, organizationId)
  return withActor(db, actor, async tx => {
    const order = await insertOrder(tx, actor, tenant, requestId, form)
    return readOrder(tx, actor, order.id)
  })
}

export async function insertOrder(tx: Queryable, actor: Actor, tenant: string, requestId: string, form: OrderInput) {
  const existing = await one<{ id: string; reference: string }>(tx,
    'SELECT id, reference FROM orders WHERE organization_id = $1 AND request_id = $2', [tenant, requestId])
  if (existing) return existing
  await ensureService(tx,form.service)
  if (!await one(tx, 'SELECT 1 FROM organizations WHERE id = $1', [tenant])) throw new ApiError(404, 'not_found')
  const rate = snapshotRate(await currentRate(tx, tenant, form.service), localDate())
  const price = calculatePrice(rate, form.billable_pieces)
  const fields = inputFields.map(field => '"' + field + '"').join(', ')
  const params = inputFields.map((_, index) => '$' + (index + 6)).join(', ')
  const values = { ...form, fulfillment_path: form.fulfillment_path ?? 'direct' }
  const order = await one<{ id: string; reference: string }>(tx,
    `INSERT INTO orders (organization_id, request_id, created_by, price_cents, rate_snapshot, reference, ${fields})
    VALUES ($1,$2,$3,$4,$5,'ORD-' || lpad(nextval('order_reference')::text, 7, '0'), ${params}) RETURNING id, reference`,
  [tenant, requestId, actor.id, price, JSON.stringify(rate), ...inputFields.map(field => values[field])])
  await tx.query('INSERT INTO order_items VALUES ($1, $2, $3)', [order.id, form.description, form.billable_pieces])
  await resizePackages(tx, order, form.billable_pieces)
  await appendEvent(tx, actor.id, order.id, 'submitted')
  await appendEvent(tx, actor.id, order.id, 'accepted', { details: { price_cents: price, rate } })
  return order
}

export function updateOrder(db: Database, actor: Actor, orderId: string, version: number, form: OrderInput) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    const old = await one<Order & { rate_snapshot: RateSnapshot }>(tx,
      `SELECT ${orderFields}, o.rate_snapshot ${orderJoins} WHERE o.id = $1 FOR UPDATE OF o`, [orderId])
    if (!old) throw new ApiError(404, 'not_found')
    if (old.version !== version) throw new ApiError(409, 'edit_conflict')
    if (old.status !== 'accepted' && !(actor.role === 'admin' && old.status === 'scheduled' && old.route_status === 'draft')) {
      throw new ApiError(409, 'order_locked')
    }
    const fields = [...inputFields, 'description', 'billable_pieces'] as const
    const values = { ...form, fulfillment_path: form.fulfillment_path ?? old.fulfillment_path }
    const changed = fields.filter(field => old[field] !== values[field])
    if (!changed.length) return readOrder(tx, actor, orderId)
    if (changed.includes('fulfillment_path') && await one(tx,
      "SELECT id FROM packages WHERE order_id = $1 AND status NOT IN ('expected', 'voided') LIMIT 1", [orderId])) {
      throw new ApiError(409, 'custody_locked')
    }
    if (old.service !== form.service) await ensureService(tx,form.service)
    const rate = old.service === form.service ? old.rate_snapshot : snapshotRate(await currentRate(tx, old.organization_id, form.service), localDate())
    const price = calculatePrice(rate, form.billable_pieces)
    const assignments = inputFields.map((field, index) => '"' + field + '" = $' + (index + 4)).join(', ')
    await tx.query(`UPDATE orders SET ${assignments}, price_cents = $2, rate_snapshot = $3, version = version + 1,
      updated_at = now() WHERE id = $1`, [orderId, price, JSON.stringify(rate), ...inputFields.map(field => values[field])])
    await tx.query('UPDATE order_items SET description = $2, billable_pieces = $3 WHERE order_id = $1',
      [orderId, form.description, form.billable_pieces])
    await resizePackages(tx, old, form.billable_pieces)
    await appendEvent(tx, actor.id, orderId, 'edited', { details: { fields: changed,
      price_cents: { before:old.price_cents,after:price } } })
    return readOrder(tx, actor, orderId)
  })
}
