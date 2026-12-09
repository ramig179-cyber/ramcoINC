import type { z } from 'zod'
import type { DispatchOptions, Route, RouteStop, ScanMode, ScanPreview, ScanResult, routeInput, scanInput } from '../shared/domain.ts'
import { listAccounts } from './auth.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent } from './orders.ts'

type RouteRow = Omit<Route, 'stops'>
const routeFields = `r.id, r.name, r.service_date::text, r.vehicle_id, r.driver_id,
  r.driver_name AS driver, v.name AS vehicle, r.status`
const routeTables = 'FROM routes r JOIN vehicles v ON v.id = r.vehicle_id'
const stopFields = `s.route_id, s.id, s.order_id, s.position, o.reference, o.recipient, o.street, o.unit,
  o.city, o.postal_code, o.status, o."window", o.instructions,
  count(p.id)::int AS pieces, count(p.id) FILTER (WHERE p.status IN ('loaded', 'delivered'))::int AS loaded,
  count(p.id) FILTER (WHERE p.status = 'delivered')::int AS delivered`

export async function dispatchOptions(db: Database, actor: Actor): Promise<DispatchOptions> {
  requireRole(actor, 'admin')
  const accounts = await listAccounts(db)
  return {
    vehicles: await rows(db, 'SELECT id, name FROM vehicles ORDER BY name'),
    drivers: accounts.filter(account => account.role === 'driver' && account.active).map(({ id, name }) => ({ id, name })),
  }
}

export function listRoutes(db: Database, actor: Actor) {
  requireRole(actor, 'admin', 'driver')
  return withActor(db, actor, async tx => {
    const routes = await rows<RouteRow>(tx, `SELECT ${routeFields} ${routeTables}
      ORDER BY r.service_date DESC, r.created_at DESC LIMIT 100`)
    const stops = routes.length ? await rows<RouteStop & { route_id: string }>(tx,
      `SELECT ${stopFields} FROM route_stops s JOIN orders o ON o.id = s.order_id
      JOIN packages p ON p.order_id = o.id AND p.status <> 'voided'
      WHERE s.route_id = ANY($1::uuid[]) GROUP BY s.id, o.id ORDER BY s.position`, [routes.map(route => route.id)]) : []
    return routes.map(route => ({ ...route, stops: stops.filter(stop => stop.route_id === route.id) }))
  })
}

export async function createRoute(db: Database, actor: Actor, form: z.infer<typeof routeInput>) {
  requireRole(actor, 'admin')
  const { vehicles, drivers } = await dispatchOptions(db, actor)
  const driver = drivers.find(driver => driver.id === form.driver_id)
  if (!driver || !vehicles.some(vehicle => vehicle.id === form.vehicle_id)) throw new ApiError(400, 'invalid_assignment')
  return withActor(db, actor, async tx => {
    if (await one(tx, 'SELECT id FROM routes WHERE service_date = $1 AND (vehicle_id = $2 OR driver_id = $3)',
      [form.service_date, form.vehicle_id, form.driver_id])) throw new ApiError(409, 'route_conflict')
    return one<{ id: string }>(tx, `INSERT INTO routes (name, service_date, vehicle_id, driver_id, driver_name)
      VALUES ($1, $2, $3, $4, $5) RETURNING id`, [form.name, form.service_date, form.vehicle_id, driver.id, driver.name])
  })
}

async function findRoute(tx: Queryable, routeId: string) {
  const route = await one<RouteRow>(tx, `SELECT ${routeFields} ${routeTables} WHERE r.id = $1 FOR UPDATE OF r`, [routeId])
  if (!route) throw new ApiError(404, 'not_found')
  return route
}

export function assignOrder(db: Database, actor: Actor, routeId: string, orderId: string, remove = false) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status !== 'draft') throw new ApiError(409, 'route_locked')
    const order = await one<{ status: string }>(tx, 'SELECT status FROM orders WHERE id = $1 FOR UPDATE', [orderId])
    if (!order) throw new ApiError(404, 'not_found')
    if (remove) {
      if (!await one(tx, 'DELETE FROM route_stops WHERE route_id = $1 AND order_id = $2 RETURNING id', [routeId, orderId])) {
        throw new ApiError(404, 'not_found')
      }
      await tx.query("UPDATE orders SET status = 'accepted', version = version + 1, updated_at = now() WHERE id = $1", [orderId])
    } else {
      if (order.status !== 'accepted') throw new ApiError(409, 'already_assigned')
      await tx.query(`INSERT INTO route_stops (route_id, order_id, position)
        SELECT $1, $2, coalesce(max(position), 0) + 1 FROM route_stops WHERE route_id = $1`, [routeId, orderId])
      await tx.query("UPDATE orders SET status = 'scheduled', version = version + 1, updated_at = now() WHERE id = $1", [orderId])
    }
    await appendEvent(tx, actor.id, orderId, remove ? 'unassigned' : 'scheduled',
      { details: { route_id: routeId, service_date: route.service_date } })
  })
}

export function moveStop(db: Database, actor: Actor, routeId: string, stopId: string, direction: 'up' | 'down') {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status !== 'draft') throw new ApiError(409, 'route_locked')
    const stops = await rows<{ id: string; position: number; order_id: string }>(tx,
      'SELECT id, position, order_id FROM route_stops WHERE route_id = $1 ORDER BY position', [routeId])
    const index = stops.findIndex(stop => stop.id === stopId)
    if (index < 0) throw new ApiError(404, 'not_found')
    const stop = stops[index]
    const neighbor = stops[index + (direction === 'up' ? -1 : 1)]
    if (!neighbor) return
    await tx.query(`UPDATE route_stops SET position = CASE WHEN id = $1 THEN $3::integer ELSE $4::integer END
      WHERE id IN ($1, $2)`, [stop.id, neighbor.id, neighbor.position, stop.position])
    await appendEvent(tx, actor.id, stop.order_id, 'reordered', { details: { route_id: routeId, position: neighbor.position } })
  })
}

export function publishRoute(db: Database, actor: Actor, routeId: string) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status === 'published') return
    if (route.status !== 'draft') throw new ApiError(409, 'route_locked')
    const stops = await rows<{ order_id: string }>(tx, 'SELECT order_id FROM route_stops WHERE route_id = $1', [routeId])
    if (!stops.length) throw new ApiError(409, 'route_empty')
    await tx.query("UPDATE routes SET status = 'published' WHERE id = $1", [routeId])
    for (const stop of stops) await appendEvent(tx, actor.id, stop.order_id, 'route_published', { details: { route_id: routeId } })
  })
}

export function startRoute(db: Database, actor: Actor, routeId: string) {
  requireRole(actor, 'driver')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status === 'in_progress') return
    if (route.status !== 'published') throw new ApiError(409, 'route_locked')
    if (await one(tx, `SELECT p.id FROM route_stops s JOIN packages p ON p.order_id = s.order_id
      WHERE s.route_id = $1 AND p.status NOT IN ('loaded', 'voided') LIMIT 1`, [routeId])) {
      throw new ApiError(409, 'missing_pieces')
    }
    await tx.query("UPDATE routes SET status = 'in_progress' WHERE id = $1", [routeId])
    const stops = await rows<{ order_id: string }>(tx, 'SELECT order_id FROM route_stops WHERE route_id = $1', [routeId])
    for (const { order_id } of stops) {
      await tx.query("UPDATE orders SET status = 'out_for_delivery', version = version + 1, updated_at = now() WHERE id = $1", [order_id])
      await appendEvent(tx, actor.id, order_id, 'out_for_delivery')
    }
  })
}

async function findPiece(tx: Queryable, routeId: string, code: string) {
  const piece = await one<ScanPreview>(tx, `SELECT p.id, p.reference, p.status, o.id AS order_id,
    o.reference AS order_reference, o.city FROM packages p JOIN orders o ON o.id = p.order_id
    JOIN route_stops s ON s.order_id = o.id WHERE s.route_id = $1 AND p.status <> 'voided'
      AND (p.scan_code = $2 OR p.reference = upper($2)) FOR UPDATE OF p`, [routeId, code.trim()])
  if (!piece) throw new ApiError(404, 'wrong_piece')
  return piece
}

export function previewScan(db: Database, actor: Actor, routeId: string, code: string) {
  requireRole(actor, 'driver')
  return withActor(db, actor, async tx => {
    await findRoute(tx, routeId)
    return findPiece(tx, routeId, code)
  })
}

const targetStatus = { pickup: 'picked_up', load: 'loaded', deliver: 'delivered' } as const
const milestone = ['expected', 'picked_up', 'loaded', 'delivered']
const allowedFrom: Record<ScanMode, string[]> = {
  pickup: ['expected'],
  load: ['expected', 'picked_up'],
  deliver: ['loaded'],
}

export function commitScan(db: Database, actor: Actor, routeId: string, form: z.infer<typeof scanInput>): Promise<ScanResult> {
  requireRole(actor, 'driver')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    const piece = await findPiece(tx, routeId, form.code)
    const status = targetStatus[form.mode]
    const previous = await one<{ package_id: string; kind: string }>(tx, 'SELECT package_id, kind FROM order_events WHERE operation_id = $1', [form.operation_id])
    if (previous && (previous.package_id !== piece.id || previous.kind !== 'scan_' + form.mode)) throw new ApiError(409, 'operation_conflict')
    if (milestone.indexOf(piece.status) >= milestone.indexOf(status)) return { ...piece, already_done: true }
    if ((form.mode === 'deliver' ? route.status !== 'in_progress' : route.status !== 'published') ||
      !allowedFrom[form.mode].includes(piece.status)) throw new ApiError(409, 'invalid_scan')
    await tx.query('UPDATE packages SET status = $2 WHERE id = $1', [piece.id, status])
    await appendEvent(tx, actor.id, piece.order_id, 'scan_' + form.mode,
      { packageId: piece.id, operationId: form.operation_id, details: { route_id: routeId, from: piece.status, to: status } })
    if (form.mode === 'deliver') {
      if (!await one(tx, "SELECT id FROM packages WHERE order_id = $1 AND status NOT IN ('delivered', 'voided') LIMIT 1", [piece.order_id])) {
        await tx.query("UPDATE orders SET status = 'delivered', version = version + 1, updated_at = now() WHERE id = $1", [piece.order_id])
        await appendEvent(tx, actor.id, piece.order_id, 'delivered')
      }
      if (!await one(tx, `SELECT o.id FROM route_stops s JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = $1 AND o.status <> 'delivered' LIMIT 1`, [routeId])) {
        await tx.query("UPDATE routes SET status = 'completed' WHERE id = $1", [routeId])
      }
    }
    return { ...piece, status, already_done: false }
  })
}
