import type { z } from 'zod'
import type { DispatchOptions, Route, RouteStop, ScanMode, ScanPreview, ScanResult, routeInput, scanInput } from '../shared/domain.ts'
import { listAccounts } from './auth.ts'
import { movePiece, priorMovement } from './custody.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent } from './orders.ts'
import { checkRouteProfit } from './route-finance.ts'
import { checkApprovedPlan } from './routing.ts'

type RouteRow = Omit<Route, 'stops'>
const routeFields = `r.id, r.name, r.service_date::text, r.vehicle_id, r.driver_id,
  r.driver_name AS driver, v.name AS vehicle, r.status, r.requires_completion, r.logistics`
const routeTables = 'FROM routes r JOIN vehicles v ON v.id = r.vehicle_id'
const stopFields = `s.route_id, s.id, s.order_id, s.position, o.reference, o.recipient, o.street, o.unit,
  o.city, o.postal_code, o.status, o."window", o.instructions, o.phone, o.email,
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
    const byRoute = new Map<string, RouteStop[]>()
    for (const stop of stops) {
      const group = byRoute.get(stop.route_id) ?? []
      group.push(stop)
      byRoute.set(stop.route_id, group)
    }
    return routes.map(route => ({ ...route, stops: byRoute.get(route.id) ?? [] }))
  })
}

export async function createRoute(db: Database, actor: Actor, form: z.infer<typeof routeInput>, requiresCompletion = true) {
  requireRole(actor, 'admin')
  const { vehicles, drivers } = await dispatchOptions(db, actor)
  const driver = drivers.find(driver => driver.id === form.driver_id)
  if (!driver || !vehicles.some(vehicle => vehicle.id === form.vehicle_id)) throw new ApiError(400, 'invalid_assignment')
  return withActor(db, actor, async tx => {
    if (await one(tx, 'SELECT id FROM routes WHERE service_date = $1 AND (vehicle_id = $2 OR driver_id = $3)',
      [form.service_date, form.vehicle_id, form.driver_id])) throw new ApiError(409, 'route_conflict')
    const route = await one<{ id: string }>(tx, `INSERT INTO routes (name, service_date, vehicle_id, driver_id, driver_name, requires_completion)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [form.name, form.service_date, form.vehicle_id, driver.id, driver.name, requiresCompletion])
    await tx.query("INSERT INTO admin_events (actor_id, kind, details) VALUES ($1, 'route_created', $2)",
      [actor.id, JSON.stringify({ route_id: route.id, name: form.name, service_date: form.service_date })])
    return route
  })
}

export async function findRoute(tx: Queryable, routeId: string, lock = true) {
  const route = await one<RouteRow>(tx, `SELECT ${routeFields} ${routeTables} WHERE r.id = $1 ${lock ? 'FOR UPDATE OF r' : ''}`, [routeId])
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

export function reassignStop(db: Database, actor: Actor, routeId: string, stopId: string, destination: string) {
  requireRole(actor, 'admin')
  if (routeId === destination) throw new ApiError(400, 'invalid_fields')
  return withActor(db, actor, async tx => {
    const [first, second] = [routeId, destination].sort()
    const locked = [await findRoute(tx, first), await findRoute(tx, second)]
    if (locked.some(route => route.status !== 'draft')) throw new ApiError(409, 'route_locked')
    const target = locked.find(route => route.id === destination)!
    const stop = await one<{ order_id: string; delivery_date: string | null }>(tx, `SELECT s.order_id,o.delivery_date::text
      FROM route_stops s JOIN orders o ON o.id=s.order_id WHERE s.route_id=$1 AND s.id=$2 FOR UPDATE OF o`, [routeId, stopId])
    if (!stop) throw new ApiError(404, 'not_found')
    if (stop.delivery_date && stop.delivery_date !== target.service_date) throw new ApiError(409, 'planning_conflict')
    await tx.query(`UPDATE route_stops SET route_id=$2,position=(SELECT coalesce(max(position),0)+1 FROM route_stops WHERE route_id=$2)
      WHERE id=$1`, [stopId, destination])
    await tx.query('UPDATE orders SET version=version+1,updated_at=now() WHERE id=$1', [stop.order_id])
    await appendEvent(tx, actor.id, stop.order_id, 'scheduled', { details: {
      replaced_route_id: routeId, route_id: destination, service_date: target.service_date,
    } })
    await tx.query('UPDATE route_plans SET invalidated=true WHERE route_id IN ($1,$2)', [routeId, destination])
  })
}

export function publishRoute(db: Database, actor: Actor, routeId: string, profitOverrideReason?: string) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status === 'published') return
    if (route.status !== 'draft') throw new ApiError(409, 'route_locked')
    const stops = await rows<{ order_id: string }>(tx, 'SELECT order_id FROM route_stops WHERE route_id = $1', [routeId])
    if (!stops.length) throw new ApiError(409, 'route_empty')
    await checkApprovedPlan(tx, routeId, actor, profitOverrideReason)
    await checkRouteProfit(tx, actor, routeId, profitOverrideReason)
    await tx.query("UPDATE routes SET status = 'published' WHERE id = $1", [routeId])
    for (const stop of stops) await appendEvent(tx, actor.id, stop.order_id, 'route_published', { details: { route_id: routeId } })
  })
}

export function startRoute(db: Database, actor: Actor, routeId: string, override?: string) {
  requireRole(actor, override ? 'admin' : 'driver')
  return withActor(db, actor, async tx => {
    const route = await findRoute(tx, routeId)
    if (route.status === 'in_progress') return
    if (route.status !== 'published') throw new ApiError(409, 'route_locked')
    const missing = await rows<{ id: string; order_id: string; reference: string }>(tx,
      `SELECT p.id, p.order_id, p.reference FROM route_stops s JOIN packages p ON p.order_id = s.order_id
      WHERE s.route_id = $1 AND p.status NOT IN ('loaded', 'voided')`, [routeId])
    if (missing.length && !override) throw new ApiError(409, 'missing_pieces')
    await tx.query("UPDATE routes SET status = 'in_progress' WHERE id = $1", [routeId])
    const stops = await rows<{ order_id: string }>(tx, 'SELECT order_id FROM route_stops WHERE route_id = $1', [routeId])
    for (const { order_id } of stops) {
      await tx.query("UPDATE orders SET status = 'out_for_delivery', version = version + 1, updated_at = now() WHERE id = $1", [order_id])
      await appendEvent(tx, actor.id, order_id, 'out_for_delivery')
      const pieces = missing.filter(piece => piece.order_id === order_id)
      if (override && pieces.length) {
        await appendEvent(tx, actor.id, order_id, 'route_load_override', { details: { reason: override, packages: pieces.map(piece => piece.reference) } })
        for (const piece of pieces) await tx.query(`INSERT INTO delivery_exceptions (order_id, package_id, route_id, actor_id, code, notes)
          SELECT $1,$2,$3,$4,'missing',$5 WHERE NOT EXISTS (
            SELECT FROM delivery_exceptions WHERE package_id = $2 AND code = 'missing' AND resolved_at IS NULL
          )`, [order_id, piece.id, routeId, actor.id, override])
      }
    }
  })
}

async function findPiece(tx: Queryable, routeId: string, code: string) {
  const piece = await one<ScanPreview & { location_id: string | null; fulfillment_path: 'direct' | 'warehouse'; order_status: string }>(tx,
    `SELECT p.id, p.reference, p.status, o.id AS order_id, p.location_id, o.fulfillment_path, o.status AS order_status,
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
    return publicPiece(await findPiece(tx, routeId, code))
  })
}

const targetStatus = { pickup: 'picked_up', load: 'loaded', deliver: 'delivered' } as const
const milestone = ['expected', 'picked_up', 'received', 'stored', 'loaded', 'delivered']
const allowedFrom: Record<ScanMode, string[]> = {
  pickup: ['expected'],
  load: ['expected', 'picked_up', 'received', 'stored'],
  deliver: ['loaded'],
}

const publicPiece = ({ id, reference, status, order_id, order_reference, city }: ScanPreview): ScanPreview =>
  ({ id, reference, status, order_id, order_reference, city })

export function commitScan(db: Database, actor: Actor, routeId: string, form: z.infer<typeof scanInput>): Promise<ScanResult> {
  requireRole(actor, 'driver')
  return withActor(db, actor, tx => recordScan(tx, actor, routeId, form))
}

export async function recordScan(tx: Queryable, actor: Actor, routeId: string, form: z.infer<typeof scanInput>): Promise<ScanResult> {
  if (form.queue_actor && form.queue_actor !== actor.id) throw new ApiError(403, 'forbidden')
  if (form.mode !== 'load') requireRole(actor, 'driver')
  const route = await findRoute(tx, routeId, actor.role !== 'warehouse')
  const piece = await findPiece(tx, routeId, form.code)
  const status = targetStatus[form.mode]
  const move = { operationId: form.operation_id, kind: 'scan_' + form.mode, status, routeId }
  const previous = await one<{ package_id: string; kind: string }>(tx,
    'SELECT package_id, kind FROM order_events WHERE operation_id = $1', [form.operation_id])
  if (previous && (previous.package_id !== piece.id || previous.kind !== move.kind)) throw new ApiError(409, 'operation_conflict')
  if (await priorMovement(tx, piece.id, move) || previous || milestone.indexOf(piece.status) >= milestone.indexOf(status)) {
    return { ...publicPiece(piece), already_done: true }
  }
  if ((form.mode === 'deliver' ? route.status !== 'in_progress' || piece.order_status !== 'out_for_delivery' : route.status !== 'published') ||
    !allowedFrom[form.mode].includes(piece.status)) throw new ApiError(409, 'invalid_scan')
  if (form.mode === 'load' && piece.fulfillment_path === 'warehouse' && !piece.location_id) throw new ApiError(409, 'receive_first')
  await movePiece(tx, actor, piece, move)
  if (form.mode === 'deliver' && !route.requires_completion) {
    if (!await one(tx, "SELECT id FROM packages WHERE order_id = $1 AND status NOT IN ('delivered', 'voided') LIMIT 1", [piece.order_id])) {
      await setOrderStatus(tx, actor, piece.order_id, 'delivered')
    }
    await completeRouteIfReady(tx, routeId)
  }
  return { ...publicPiece(piece), status, already_done: false }
}

export function setOrderStatus(tx: Queryable, actor: Actor, orderId: string, status: string) {
  return tx.query('UPDATE orders SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [orderId, status])
    .then(() => appendEvent(tx, actor.id, orderId, status))
}

export async function completeRouteIfReady(tx: Queryable, routeId: string) {
  if (!await one(tx, `SELECT o.id FROM route_stops s JOIN orders o ON o.id = s.order_id
    WHERE s.route_id = $1 AND o.status NOT IN ('delivered', 'partial', 'failed') LIMIT 1`, [routeId])) {
    await tx.query("UPDATE routes SET status = 'completed' WHERE id = $1 AND status = 'in_progress'", [routeId])
  }
}
