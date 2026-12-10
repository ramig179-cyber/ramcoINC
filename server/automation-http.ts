import type { Request, Response, Router } from 'express'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { connectorInput, planInput, planningInput, preferenceInput, responseInput, routeLocationInput,
  storeProviders, templateInput, vehicleInput, warehouseInput, zoneInput, type RoutePlan } from '../shared/automation.ts'
import { date, id } from '../shared/domain.ts'
import { one, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { param, validate } from './http.ts'
import type { Endpoint } from './http.ts'
import { activeLocations, ceaseLocation, gpsSettings, shareLocation } from './live-location.ts'
import { notificationHistory, notificationTemplates, preferences, processNotifications } from './notifications.ts'
import { planningCatalog, planningGroups, planRoute } from './routing.ts'
import type { RoutingProvider } from './routing-provider.ts'
import { ingestStore, listStores, revokeStore, saveStore, simulateStore } from './store-connectors.ts'
import { respondToDelivery } from './tracking.ts'

async function audit(tx: Queryable, actor: Actor, kind: string, id: string) {
  await tx.query('INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,$2,$3)', [actor.id, kind, JSON.stringify({ id })])
}
export function registerAutomation(api: Router, db: Database, auth: (handler: Endpoint) => (req: Request, res: Response) => Promise<void>,
  options: { routing: RoutingProvider; demo: boolean; origin?: string; limit: (key: string, max: number) => void }) {
  api.get('/planning/catalog', auth(async (_req, _res, actor) => {
    requireRole(actor, 'admin')
    return withActor(db, actor, planningCatalog)
  }))
  api.get('/planning/groups', auth(async (req, _res, actor) => planningGroups(db, actor, validate(date, req.query.date))))
  api.put('/planning/vehicles/:id', auth(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const profile = validate(vehicleInput, req.body)
    const id = param(req)
    return withActor(db, actor, async tx => {
      if (!await one(tx, 'UPDATE vehicles SET planning=$2 WHERE id=$1 RETURNING id', [id, JSON.stringify(profile)])) throw new ApiError(404, 'not_found')
      await tx.query("UPDATE route_plans SET invalidated=true WHERE route_id IN (SELECT id FROM routes WHERE vehicle_id=$1 AND status='draft')", [id])
      await audit(tx, actor, 'vehicle_capacity_changed', id)
      return profile
    })
  }))
  const warehouse = (edit: boolean): Endpoint => async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const form = validate(warehouseInput, req.body)
    const point = form.point ? JSON.stringify(form.point) : null
    return withActor(db, actor, async tx => {
      const entry = edit ? await one<{ id: string }>(tx, 'UPDATE warehouses SET name=$2,point=$3 WHERE id=$1 RETURNING id', [param(req), form.name, point]) :
        await one<{ id: string }>(tx, 'INSERT INTO warehouses(name,point) VALUES ($1,$2) RETURNING id', [form.name, point])
      if (!entry) throw new ApiError(404, 'not_found')
      if (edit) await tx.query("UPDATE route_plans SET invalidated=true WHERE route_id IN (SELECT id FROM routes WHERE status='draft')")
      if (!edit) await tx.query(`INSERT INTO warehouse_locations(warehouse_id,code,name) VALUES
        ($1,'RECEIVING','Receiving'),($1,'RETURNS','Returns'),($1,'QUARANTINE','Quarantine')`, [entry.id])
      await audit(tx, actor, 'warehouse_saved', entry.id)
      return { ...entry, ...form }
    })
  }
  api.post('/planning/warehouses', auth(warehouse(false)))
  api.put('/planning/warehouses/:id', auth(warehouse(true)))
  const zone = (edit: boolean): Endpoint => async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const { name, ...profile } = validate(zoneInput, req.body)
    return withActor(db, actor, async tx => {
      const zoneId = edit ? param(req) : null
      if (profile.warehouse_id && !await one(tx, 'SELECT id FROM warehouses WHERE id=$1', [profile.warehouse_id])) throw new ApiError(404, 'not_found')
      if (await one(tx, `SELECT id FROM delivery_zones WHERE ($1::uuid IS NULL OR id<>$1)
        AND (profile->'prefixes') ?| $2::text[]`, [zoneId, profile.prefixes])) throw new ApiError(409, 'zone_overlap')
      const entry = zoneId ? await one<{ id: string }>(tx, 'UPDATE delivery_zones SET name=$2,profile=$3 WHERE id=$1 RETURNING id',
        [zoneId, name, JSON.stringify(profile)]) : await one<{ id: string }>(tx, 'INSERT INTO delivery_zones(name,profile) VALUES ($1,$2) RETURNING id',
        [name, JSON.stringify(profile)])
      if (!entry) throw new ApiError(404, 'not_found')
      await tx.query("UPDATE route_plans SET invalidated=true WHERE route_id IN (SELECT id FROM routes WHERE status='draft')")
      await audit(tx, actor, 'routing_zone_saved', entry.id)
      return { id: entry.id, name, ...profile }
    })
  }
  api.post('/planning/zones', auth(zone(false)))
  api.put('/planning/zones/:id', auth(zone(true)))
  api.get('/planning/orders/:id', auth(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    return withActor(db, actor, async tx => {
      const record = await one<{ profile: unknown }>(tx, `SELECT dp.profile FROM orders o
        LEFT JOIN delivery_planning dp ON dp.order_id=o.id WHERE o.id=$1`, [param(req)])
      if (!record) throw new ApiError(404, 'not_found')
      return record
    })
  }))
  api.put('/planning/orders/:id', auth(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const orderId = param(req)
    const form = validate(planningInput, req.body)
    return withActor(db, actor, async tx => {
      const order = await one<{ status: string }>(tx, 'SELECT status FROM orders WHERE id=$1 FOR UPDATE', [orderId])
      if (!order) throw new ApiError(404, 'not_found')
      if (!['accepted','scheduled'].includes(order.status)) throw new ApiError(409, 'route_locked')
      if (await one(tx, `SELECT r.id FROM route_stops s JOIN routes r ON r.id=s.route_id WHERE s.order_id=$1 AND r.status<>'draft'`, [orderId])) {
        throw new ApiError(409, 'route_locked')
      }
      if (form.warehouse_id && !await one(tx, 'SELECT id FROM warehouses WHERE id=$1', [form.warehouse_id])) throw new ApiError(404, 'not_found')
      if (form.packages.length) {
        const pieces = await one<{ count: number }>(tx, "SELECT count(*)::int AS count FROM packages WHERE order_id=$1 AND status<>'voided'", [orderId])
        if (form.packages.reduce((sum, item) => sum + item.quantity, 0) !== pieces.count) throw new ApiError(400, 'planning_piece_total')
      }
      await tx.query(`INSERT INTO delivery_planning(order_id,profile) VALUES ($1,$2)
        ON CONFLICT(order_id) DO UPDATE SET profile=excluded.profile`, [orderId, JSON.stringify(form)])
      await tx.query('UPDATE route_plans SET invalidated=true WHERE route_id IN (SELECT route_id FROM route_stops WHERE order_id=$1)', [orderId])
      await audit(tx, actor, 'delivery_planning_saved', orderId)
      return { profile: form }
    })
  }))
  api.post('/routes/:id/plan', auth(async (req, _res, actor) =>
    planRoute(db, actor, param(req), validate(planInput, req.body), options.routing, false)))
  api.get('/routes/:id/plan', auth(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    return withActor(db, actor, async tx => {
      if (!await one(tx, 'SELECT id FROM routes WHERE id=$1', [param(req)])) throw new ApiError(404, 'not_found')
      const saved = await one<{ plan: RoutePlan; invalidated: boolean }>(tx, 'SELECT plan,invalidated FROM route_plans WHERE route_id=$1', [param(req)])
      return { saved: saved ?? null }
    })
  }))
  api.post('/routes/:id/plan/approve', auth(async (req, _res, actor) =>
    planRoute(db, actor, param(req), validate(planInput, req.body), options.routing, true)))
  api.get('/gps/settings', auth(async (_req, _res, actor) => gpsSettings(db, actor)))
  api.put('/gps/settings', auth(async (req, _res, actor) => gpsSettings(db, actor, validate(z.number().int().min(10).max(180), req.body?.gps_seconds))))
  api.get('/gps/active', auth(async (_req, _res, actor) => activeLocations(db, actor)))
  api.post('/routes/:id/location', auth(async (req, _res, actor) =>
    shareLocation(db, actor, param(req), validate(routeLocationInput, req.body), options.routing)))
  api.delete('/routes/:id/location', auth(async (req, _res, actor) => ceaseLocation(db, actor, param(req))))

  const publicToken = z.string().regex(/^[\w-]{43}$/)
  api.post('/tracking/respond', async (req, res) => {
    options.limit('tracking-response:' + req.ip, 60)
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.json(await respondToDelivery(db, validate(publicToken, req.body?.token), validate(responseInput, req.body?.response)))
  })
  api.get('/automation/notifications/:id/preferences', auth(async (req, _res, actor) => preferences(db, actor, param(req))))
  api.put('/automation/notifications/:id/preferences', auth(async (req, _res, actor) => preferences(db, actor, param(req), validate(preferenceInput, req.body))))
  api.get('/automation/templates', auth(async (_req, _res, actor) => notificationTemplates(db, actor)))
  api.put('/automation/templates', auth(async (req, _res, actor) => notificationTemplates(db, actor, validate(templateInput, req.body))))
  api.get('/automation/history', auth(async (_req, _res, actor) => notificationHistory(db, actor)))
  api.post('/automation/simulate', auth(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    if (!options.demo) throw new ApiError(404, 'not_found')
    await processNotifications(db, options.origin ?? req.protocol + '://' + req.headers.host)
    return notificationHistory(db, actor)
  }))

  const tenant = (req: Request) => validate(id.optional(), req.query.organization)
  api.get('/integrations/guide', auth(async (_req, res, actor) => {
    requireRole(actor, 'admin', 'retailer')
    res.type('text/plain').send(await readFile(new URL('../docs/RETAILER-API.md', import.meta.url), 'utf8'))
  }))
  api.get('/integrations/stores', auth(async (req, _res, actor) => listStores(db, actor, tenant(req))))
  api.post('/integrations/stores', auth(async (req, _res, actor) => saveStore(db, actor, tenant(req), validate(connectorInput, req.body))))
  api.put('/integrations/stores/:id', auth(async (req, _res, actor) => saveStore(db, actor, tenant(req), validate(connectorInput, req.body), param(req))))
  api.delete('/integrations/stores/:id', auth(async (req, _res, actor) => revokeStore(db, actor, tenant(req), param(req))))
  api.post('/integrations/stores/:id/simulate', auth(async (req, _res, actor) => {
    if (!options.demo) throw new ApiError(404, 'not_found')
    const { payload, receipt } = validate(z.object({ payload: z.record(z.string(), z.unknown()), receipt: id }), req.body)
    return simulateStore(db, actor, tenant(req), param(req), payload, receipt)
  }))
  api.post('/sandbox/stores/:provider/:id', async (req, res) => {
    if (!options.demo) throw new ApiError(404, 'not_found')
    options.limit('sandbox-store:' + req.ip, 180)
    const provider = validate(z.enum(storeProviders), req.params.provider)
    const shopify = provider === 'shopify'
    const source = req.get(shopify ? 'X-Shopify-Shop-Domain' : 'X-WC-Webhook-Source') ?? ''
    let domain = source
    if (!shopify) {
      try { domain = new URL(source).hostname } catch { throw new ApiError(403, 'store_signature_invalid') }
    }
    const header = (a: string, b: string) => req.get(shopify ? a : b) ?? ''
    if (!Buffer.isBuffer(req.body)) throw new ApiError(400, 'invalid_input')
    res.json(await ingestStore(db, param(req), { provider, source: domain,
      signature: header('X-Shopify-Hmac-SHA256', 'X-WC-Webhook-Signature'),
      topic: header('X-Shopify-Topic', 'X-WC-Webhook-Topic'),
      receipt: header('X-Shopify-Webhook-Id', 'X-WC-Webhook-Delivery-Id'),
    }, req.body))
  })
}
