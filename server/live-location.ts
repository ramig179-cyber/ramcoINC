import type { Point } from '../shared/automation.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import type { RoutingProvider } from './routing-provider.ts'
import { localRouting } from './routing-provider.ts'

type Location = Point & { accuracy: number }
type Target = { order_id: string; point?: Point; gps_seconds: number; updated_at: string | null }

export function gpsSettings(db: Database, actor: Actor, seconds?: number) {
  requireRole(actor, ...(seconds === undefined ? ['admin','driver'] as const : ['admin'] as const))
  return withActor(db, actor, tx => seconds === undefined
    ? one<{ gps_seconds: number }>(tx, 'SELECT gps_seconds FROM automation_settings')
    : one<{ gps_seconds: number }>(tx, 'UPDATE automation_settings SET gps_seconds=$1 RETURNING gps_seconds', [seconds]))
}

export function activeLocations(db: Database, actor: Actor) {
  requireRole(actor, 'admin')
  return withActor(db, actor, tx => rows(tx, `SELECT r.id,r.name,v.name AS vehicle,r.driver_name AS driver,l.lat,l.lng,l.accuracy,l.updated_at
    FROM route_locations l JOIN routes r ON r.id=l.route_id JOIN vehicles v ON v.id=r.vehicle_id CROSS JOIN automation_settings c
    WHERE r.status='in_progress' AND l.updated_at > now()-make_interval(secs=>greatest(180,c.gps_seconds*3))
    ORDER BY l.updated_at DESC LIMIT 100`))
}

async function target(db: Queryable, actor: Actor, routeId: string) {
  return one<Target>(db, `SELECT next.order_id, dp.profile->'point' AS point,c.gps_seconds,l.updated_at
    FROM routes r CROSS JOIN automation_settings c LEFT JOIN route_locations l ON l.route_id=r.id
    LEFT JOIN LATERAL (SELECT s.order_id FROM route_stops s JOIN orders o ON o.id=s.order_id
       WHERE s.route_id=r.id AND o.status='out_for_delivery' ORDER BY s.position LIMIT 1) next ON true
    LEFT JOIN delivery_planning dp ON dp.order_id=next.order_id
    WHERE r.id=$1 AND r.driver_id=$2 AND r.status='in_progress'`, [routeId, actor.id])
}

export async function shareLocation(db: Database, actor: Actor, routeId: string, location: Location, routing: RoutingProvider) {
  requireRole(actor, 'driver')
  const current = await target(db, actor, routeId)
  if (!current) throw new ApiError(404, 'not_found')
  const recentlyUpdated = (item: Target) => item.updated_at && Date.now() - Date.parse(item.updated_at) < item.gps_seconds * 1000 - 500
  if (recentlyUpdated(current)) return { updated: false }
  let estimate: number | null = null
  let mode = routing.mode
  if (current.point && current.order_id && location.accuracy <= 250) {
    const matrix = await routing.matrix([location, current.point]).catch(async () => {
      mode = 'approximate'
      return localRouting.matrix([location, current.point!])
    })
    estimate = matrix[0]?.[1]?.minutes ?? null
    if (estimate !== null) estimate = Math.max(1, Math.ceil(estimate))
  }
  return db.transaction(async tx => {
    await tx.query('SELECT id FROM routes WHERE id=$1 AND driver_id=$2 FOR UPDATE', [routeId, actor.id])
    const fresh = await target(tx, actor, routeId)
    if (!fresh) throw new ApiError(404, 'not_found')
    if (recentlyUpdated(fresh)) return { updated: false }
    if (fresh.order_id !== current.order_id || JSON.stringify(fresh.point) !== JSON.stringify(current.point)) estimate = null
    await tx.query(`INSERT INTO route_locations(route_id,driver_id,lat,lng,accuracy,eta_order_id,eta_at,eta_mode)
      VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7::int IS NULL THEN NULL ELSE now()+make_interval(mins=>$7) END,$8)
      ON CONFLICT(route_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,accuracy=excluded.accuracy,
      eta_order_id=excluded.eta_order_id,eta_at=excluded.eta_at,eta_mode=excluded.eta_mode,updated_at=now()`,
    [routeId, actor.id, location.lat, location.lng, location.accuracy, estimate === null ? null : current.order_id, estimate, estimate === null ? null : mode])
    return { updated: true }
  })
}

export function ceaseLocation(db: Database, actor: Actor, routeId: string) {
  requireRole(actor, 'driver')
  return withActor(db, actor, async tx => {
    await tx.query('DELETE FROM route_locations WHERE route_id=$1 AND driver_id=$2', [routeId, actor.id])
  })
}

export function arrivalForOrder(tx: Queryable, orderId: string) {
  return one<{ eta_at: string; eta_mode: 'approximate' | 'road' }>(tx, `SELECT l.eta_at,l.eta_mode
    FROM route_locations l JOIN routes r ON r.id=l.route_id JOIN route_stops s ON s.route_id=r.id
    JOIN orders o ON o.id=s.order_id CROSS JOIN automation_settings c
    WHERE l.eta_order_id=$1 AND s.order_id=$1 AND o.status='out_for_delivery'
    AND r.status='in_progress' AND l.eta_at>now() AND l.updated_at>now()-make_interval(secs=>greatest(120,c.gps_seconds*2))
    AND s.position = (SELECT min(rs.position) FROM route_stops rs JOIN orders os ON os.id=rs.order_id
      WHERE rs.route_id=r.id AND os.status='out_for_delivery')`, [orderId])
}
