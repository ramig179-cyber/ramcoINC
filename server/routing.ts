import type { DeliveryProfile, PlanStop, PlanWarning, Point, RoutePlan, RoutePlanInput, VehicleProfile, WarehouseSite, Zone } from '../shared/automation.ts'
import { vehicleInput } from '../shared/automation.ts'
import type { CommercialSettings } from '../shared/commercial.ts'
import { ratioRound } from '../shared/commercial-options.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { financeSettings } from './finance-settings.ts'
import { appendEvent } from './orders.ts'
import { localRouting, proximity } from './routing-provider.ts'
import type { RoutingProvider } from './routing-provider.ts'

type Delivery = {
  id: string; reference: string; status: string; postal_code: string; delivery_date: string | null; city: string;
  price_cents: number; window: string; pickup: string; fulfillment_path: string; pieces: number; organization: string;
  profile: DeliveryProfile | null; position: number | null; assigned_route: string | null; service: string;
}
type Candidate = Delivery & { zone?: Zone; destination: Point | null; estimate: boolean }
type RouteHead = { id: string; status: string; date: string; vehicle: unknown }
const blocking = ['truck_overload', 'time_conflict', 'route_duration'] as const
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

export async function planningCatalog(tx: Queryable) {
  const records = await rows<{ id: string; name: string; profile: Omit<Zone, 'id' | 'name'> }>(tx,
    'SELECT id,name,profile FROM delivery_zones ORDER BY name,id')
  return {
    warehouses: await rows<WarehouseSite>(tx, 'SELECT id,name,point FROM warehouses ORDER BY name,id'),
    zones: records.map(({ id, name, profile }) => ({ id, name, ...profile })),
    vehicles: await rows<{ id: string; name: string; planning: Partial<VehicleProfile> }>(tx, 'SELECT id,name,planning FROM vehicles ORDER BY name'),
  }
}

async function candidates(tx: Queryable, date: string, routeId: string | null, selected: string[], includeUnassigned: boolean) {
  return rows<Delivery>(tx, `SELECT o.id,o.reference,o.status,o.postal_code,o.delivery_date::text,o.city,
    (o.price_cents + coalesce(ch.cents,0))::int AS price_cents,o."window",o.pickup,o.fulfillment_path,o.service,org.name AS organization,
    dp.profile,s.position,s.route_id AS assigned_route,p.pieces FROM orders o
    JOIN organizations org ON org.id=o.organization_id
    LEFT JOIN delivery_planning dp ON dp.order_id=o.id LEFT JOIN route_stops s ON s.order_id=o.id
    LEFT JOIN LATERAL (SELECT count(*)::int AS pieces FROM packages p WHERE p.order_id=o.id AND p.status<>'voided') p ON true
    LEFT JOIN LATERAL (SELECT sum(amount_cents) AS cents FROM charge_proposals c WHERE c.order_id=o.id AND c.state='approved') ch ON true
    WHERE s.route_id=$2 OR o.id=ANY($3::uuid[]) OR ($4 AND o.status='accepted' AND (o.delivery_date IS NULL OR o.delivery_date=$1))
    ORDER BY (s.route_id=$2) DESC NULLS LAST,s.position,o.delivery_date NULLS LAST,o.created_at,o.id LIMIT 1200`,
  [date, routeId, selected, includeUnassigned])
}
const locate = (order: Delivery, zones: Zone[]): Candidate => {
  const zone = zones.find(item => item.prefixes.includes(order.postal_code.slice(0, 3)))
  return { ...order, zone, destination: order.profile?.point ?? zone?.point ?? null, estimate: !order.profile?.point }
}
export function planningGroups(db: Database, actor: Actor, date: string) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const { zones } = await planningCatalog(tx)
    const orders = (await candidates(tx, date, null, [], true)).map(order => locate(order, zones))
    const groups: { name: string; point: Point | null; zone?: string; orders: Candidate[] }[] = []
    for (const order of orders) {
      let group = groups.find(group => group.orders.length < 60 &&
        (order.zone ? group.zone === order.zone.id : !group.zone &&
          (order.destination && group.point ? proximity(order.destination, group.point) <= 15 :
            !order.destination && !group.point && group.name === order.city)))
      if (!group) {
        group = { name: order.zone?.name ?? order.city, point: order.destination, zone: order.zone?.id, orders: [] }
        groups.push(group)
      }
      group.orders.push(order)
    }
    return groups.map(group => ({
      name: group.name, point: group.point, orders: group.orders.map(({ id, reference, organization, pieces, destination }) =>
        ({ id, reference, organization, pieces, located: Boolean(destination) })),
    }))
  })
}

function deliveryWindow(order: Delivery) {
  if (order.profile?.window_start && order.profile.window_end) return [minutes(order.profile.window_start), minutes(order.profile.window_end)]
  const legacy = order.window.match(/^([01]?\d|2[0-3]):([0-5]\d)\s*[-–—]\s*([01]?\d|2[0-3]):([0-5]\d)$/)
  if (!legacy) return null
  const from = Number(legacy[1]) * 60 + Number(legacy[2])
  const to = Number(legacy[3]) * 60 + Number(legacy[4])
  return from < to ? [from, to] : null
}

function loadWarnings(orders: Candidate[], vehicle: VehicleProfile | undefined, warnings: Set<PlanWarning>) {
  let weight = 0
  let volume = 0
  let pieces = 0
  for (const order of orders) {
    pieces += order.pieces
    const packages = order.profile?.packages ?? []
    if (!vehicle || packages.reduce((total, item) => total + item.quantity, 0) !== order.pieces) warnings.add('capacity_unknown')
    if (vehicle && order.profile && !vehicle.merchandise.includes(order.profile.merchandise)) warnings.add('truck_overload')
    for (const item of packages) {
      weight += item.weight_kg * item.quantity
      volume += item.length_cm * item.width_cm * item.height_cm * item.quantity / 1_000_000
      if (vehicle && (item.length_cm > vehicle.length_cm || item.width_cm > vehicle.width_cm || item.height_cm > vehicle.height_cm)) {
        warnings.add('truck_overload')
      }
    }
  }
  if (vehicle && (pieces > vehicle.pieces || weight > vehicle.weight_kg || volume > vehicle.volume_m3)) warnings.add('truck_overload')
  return { pieces, weight_kg: Math.round(weight * 10) / 10, volume_m3: Math.round(volume * 1000) / 1000 }
}

async function buildPlan(orders: Candidate[], fleet: VehicleProfile | undefined, warehouses: WarehouseSite[],
  input: RoutePlanInput, settings: CommercialSettings, provider: RoutingProvider): Promise<RoutePlan> {
  const warnings = new Set<PlanWarning>()
  const load = loadWarnings(orders, fleet, warnings)
  const findWarehouse = (warehouseId?: string | null) => warehouses.find(warehouse => warehouse.id === warehouseId)
  const base = findWarehouse(input.warehouse_id)
  const warehouseStops = new Map<string, PlanStop>()
  const pickupStops = new Map<string, PlanStop>()
  const orderStops = orders.map(order => {
    if (order.delivery_date && order.delivery_date !== input.service_date) warnings.add('time_conflict')
    if (order.window && !deliveryWindow(order)) warnings.add('window_unknown')
    if (order.fulfillment_path === 'warehouse') {
      const site = findWarehouse(order.profile?.warehouse_id ?? order.zone?.warehouse_id ?? input.warehouse_id)
      const key = site?.id ?? 'unknown-warehouse'
      warehouseStops.set(key, { key, reference: site?.name ?? '', kind: 'warehouse', point: site?.point ?? null,
        estimate: false, service_minutes: 15, arrival: null })
    } else if (order.profile?.pickup_point) {
      const point = order.profile.pickup_point
      const key = JSON.stringify(point)
      const previous = pickupStops.get(key)
      pickupStops.set(key, { key, point, reference: order.pickup, kind: 'pickup', estimate: false, arrival: null,
        service_minutes: Math.max(previous?.service_minutes ?? 0, order.profile.pickup_minutes) })
    } else warnings.add('pickup_unknown')
    if (order.destination && order.estimate) warnings.add('approximate_coordinates')
    return {
      key: order.id, order_id: order.id, reference: order.reference, kind: 'delivery' as const,
      point: order.destination, estimate: order.estimate, arrival: null,
      service_minutes: order.profile?.service_minutes ?? (order.service === 'white_glove' ? 45 : order.service === 'room' ? 25 : 15),
    }
  })
  const logistics = [...warehouseStops.values(), ...pickupStops.values()]
  const points = [base?.point ?? null, ...logistics.map(stop => stop.point), ...orderStops.map(stop => stop.point)]
  if (points.some(point => !point)) warnings.add('missing_coordinates')
  const unique = new Map<string, Point>()
  for (const point of points) if (point) unique.set(JSON.stringify(point), point)
  const known = [...unique.values()]
  const indexes = new Map([...unique.keys()].map((key, index) => [key, index]))
  let used = provider
  const options = provider.mode === 'road' && known.length > 100 ? localRouting : provider
  if (options !== provider) { used = options; warnings.add('provider_unavailable') }
  const matrix = await used.matrix(known).catch(async () => {
    warnings.add('provider_unavailable')
    used = localRouting
    return used.matrix(known)
  })
  const leg = (a: Point | null, b: Point | null) => a && b ? matrix[indexes.get(JSON.stringify(a))!]?.[indexes.get(JSON.stringify(b))!] : null
  let elapsed = minutes(input.departure)
  const departure = elapsed
  let distance = 0
  let current = base?.point ?? null
  let complete = Boolean(current)
  const stops: PlanStop[] = []
  function add(stop: PlanStop, window?: number[] | null) {
    const travel = leg(current, stop.point)
    if (!travel) { complete = false; warnings.add('missing_coordinates') }
    elapsed += travel?.minutes ?? 0
    distance += travel?.km ?? 0
    if (window) elapsed = Math.max(elapsed, window[0])
    if (window && elapsed > window[1]) warnings.add('time_conflict')
    stops.push({ ...stop, arrival: complete ? Math.ceil(elapsed) : null })
    elapsed += stop.service_minutes
    current = stop.point
  }
  for (const stop of logistics) add(stop)
  const waiting = orderStops.map((stop, index) => ({ stop, window: deliveryWindow(orders[index]) }))
  while (waiting.length) {
    if (input.optimize) {
      waiting.sort((a, b) => {
        const score = (entry: typeof a) => {
          const travel = leg(current, entry.stop.point)?.minutes ?? 90
          const arrival = Math.max(elapsed + travel, entry.window?.[0] ?? 0)
          const slack = (entry.window?.[1] ?? 1440) - arrival
          return travel + (arrival - elapsed - travel) + Math.min(60, Math.max(-120, slack)) / 2
        }
        return score(a) - score(b) || a.stop.reference.localeCompare(b.stop.reference)
      })
    }
    const next = waiting.shift()!
    add(next.stop, next.window)
  }
  const returnLeg = leg(current, base?.point ?? null)
  if (!returnLeg || warnings.has('pickup_unknown')) complete = false
  const duration = Math.ceil(elapsed - departure + (returnLeg?.minutes ?? 0))
  distance += returnLeg?.km ?? 0
  if (duration > (fleet?.max_minutes ?? 600) || departure + duration > 1440) warnings.add('route_duration')
  const revenue = orders.reduce((total, order) => total + order.price_cents, 0)
  const expense = settings.vehicle_day_cents + ratioRound(settings.driver_hour_cents + settings.vehicle_hour_cents, duration, 60)
  const margin = revenue - expense
  if (revenue < settings.route_target_cents || (settings.margin_target_bps > 0 && (!revenue || margin * 10000 / revenue < settings.margin_target_bps))) {
    warnings.add('below_target')
  }
  return { ...load, mode: used.mode, stops, warnings: [...warnings],
    order_ids: stops.flatMap(stop => stop.order_id ?? []), distance_km: complete ? Math.round(distance * 10) / 10 : null,
    minutes: complete ? duration : null, revenue_cents: revenue, expense_cents: expense, margin_cents: margin }
}

async function planningSnapshot(tx: Queryable, routeId: string, input: RoutePlanInput) {
  const route = await one<RouteHead>(tx, `SELECT r.id,r.status,r.service_date::text AS date,v.planning AS vehicle
    FROM routes r JOIN vehicles v ON v.id=r.vehicle_id WHERE r.id=$1`, [routeId])
  if (!route) throw new ApiError(404, 'not_found')
  if (route.status !== 'draft' || route.date !== input.service_date) throw new ApiError(409, 'route_locked')
  const { warehouses, zones } = await planningCatalog(tx)
  if (input.warehouse_id && !warehouses.some(item => item.id === input.warehouse_id)) throw new ApiError(404, 'not_found')
  const orders = (await candidates(tx, route.date, route.id, input.order_ids, input.include_unassigned)).map(order => locate(order, zones))
  if (input.order_ids.some(id => !orders.some(order => order.id === id))) throw new ApiError(404, 'not_found')
  const selected = orders.filter(order => order.assigned_route === route.id || input.order_ids.includes(order.id))
  if (selected.some(order => order.assigned_route !== route.id && order.status !== 'accepted')) throw new ApiError(409, 'already_assigned')
  if (!input.optimize) {
    const requestedOrder = new Map(input.order_ids.map((id, index) => [id, index]))
    selected.sort((a, b) => (requestedOrder.get(a.id) ?? 1000) - (requestedOrder.get(b.id) ?? 1000))
  }
  const fleet = vehicleInput.safeParse(route.vehicle).data
  if (input.include_unassigned) {
    const anchor = selected.find(order => order.destination)?.destination ?? warehouses.find(item => item.id === input.warehouse_id)?.point
    const available = orders.filter(order => order.status === 'accepted' && !selected.includes(order) && order.destination)
    available.sort((a, b) => anchor ? proximity(anchor, a.destination!) - proximity(anchor, b.destination!) : 0)
    const origin = anchor ?? available[0]?.destination
    for (const order of available) {
      if (selected.length >= 60 || (origin && proximity(origin, order.destination!) > 25)) break
      const warnings = new Set<PlanWarning>()
      const trial = [...selected, order]
      loadWarnings(trial, fleet, warnings)
      if (!warnings.has('truck_overload')) selected.push(order)
    }
  }
  if (selected.length > 60) throw new ApiError(409, 'planning_limit')
  return { warehouses, selected, fleet, settings: await financeSettings(tx) }
}

export async function planRoute(db: Database, actor: Actor, routeId: string, input: RoutePlanInput,
  provider: RoutingProvider, approve: boolean) {
  requireRole(actor, 'admin')
  const snapshot = await withActor(db, actor, tx => planningSnapshot(tx, routeId, input))
  const plan = await buildPlan(snapshot.selected, snapshot.fleet, snapshot.warehouses, input, snapshot.settings, provider)
  const reviewToken = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
  plan.review_token = reviewToken
  if (!approve) return plan
  if (input.review_token !== reviewToken) throw new ApiError(409, 'planning_changed')
  if (!plan.order_ids.length) throw new ApiError(409, 'route_empty')
  if (blocking.some(warning => plan.warnings.includes(warning))) throw new ApiError(409, 'planning_conflict')
  return withActor(db, actor, async tx => {
    await tx.query('SELECT id FROM routes WHERE id=$1 FOR UPDATE', [routeId])
    const fresh = await planningSnapshot(tx, routeId, input)
    if (JSON.stringify(fresh) !== JSON.stringify(snapshot)) throw new ApiError(409, 'planning_changed')
    const existing = fresh.selected.filter(order => order.assigned_route === routeId)
    for (const [index, id] of plan.order_ids.entries()) {
      if (existing.some(order => order.id === id)) {
        await tx.query('UPDATE route_stops SET position=$3 WHERE route_id=$1 AND order_id=$2', [routeId, id, index + 1])
      } else {
        await tx.query('INSERT INTO route_stops(route_id,order_id,position) VALUES ($1,$2,$3)', [routeId, id, index + 1])
        await tx.query("UPDATE orders SET status='scheduled',version=version+1,updated_at=now() WHERE id=$1", [id])
        await appendEvent(tx, actor.id, id, 'scheduled', { details: { route_id: routeId, service_date: input.service_date } })
      }
    }
    await tx.query(`INSERT INTO route_plans(route_id,approved_by,plan) VALUES ($1,$2,$3)
      ON CONFLICT(route_id) DO UPDATE SET approved_by=excluded.approved_by,approved_at=now(),plan=excluded.plan,invalidated=false`,
    [routeId, actor.id, JSON.stringify(plan)])
    const logistics = plan.stops.filter(stop => stop.kind !== 'delivery').map(({ key, kind, reference, point, arrival }) =>
      ({ key, kind, reference, point, arrival }))
    await tx.query('UPDATE routes SET logistics=$2 WHERE id=$1', [routeId, JSON.stringify(logistics)])
    if (plan.minutes !== null) await tx.query(`INSERT INTO route_operating_inputs(route_id,estimated_driver_minutes)
      VALUES ($1,$2) ON CONFLICT(route_id) DO UPDATE SET estimated_driver_minutes=excluded.estimated_driver_minutes`, [routeId, plan.minutes])
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'route_plan_approved',$2)",
      [actor.id, JSON.stringify({ route_id: routeId, mode: plan.mode, deliveries: plan.order_ids.length, warnings: plan.warnings })])
    return plan
  })
}

export async function checkApprovedPlan(tx: Queryable, routeId: string, actor: Actor, override?: string) {
  const item = await one<{ plan: RoutePlan; invalidated: boolean }>(tx, 'SELECT plan,invalidated FROM route_plans WHERE route_id=$1', [routeId])
  if (!item) return
  if (item.invalidated) throw new ApiError(409, 'planning_changed')
  const stops = await rows<{ order_id: string }>(tx, 'SELECT order_id FROM route_stops WHERE route_id=$1 ORDER BY position', [routeId])
  if (JSON.stringify(stops.map(stop => stop.order_id)) !== JSON.stringify(item.plan.order_ids)) throw new ApiError(409, 'planning_changed')
  if (item.plan.warnings.includes('below_target')) {
    if (!override) throw new ApiError(409, 'route_below_target')
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'plan_profit_override',$2)",
      [actor.id, JSON.stringify({ route_id: routeId, reason: override, projected_surplus_cents: item.plan.margin_cents })])
  }
}

import { createHash } from 'node:crypto'
