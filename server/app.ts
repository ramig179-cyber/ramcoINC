import express from 'express'
import type { Request, Response } from 'express'
import helmet from 'helmet'
import { z } from 'zod'
import { editOrder, emailAddress, id, inviteInput, newOrder, passwordInput, rateInput, routeInput, scanInput, services } from '../shared/domain.ts'
import { frenchImportColumns } from '../shared/import-format.ts'
import { attemptInput, chargeInput, chargeReview, correctionInput, exceptionInput, newLocation, note,
  returnInput, returnReview, warehouseOperation } from '../shared/operations.ts'
import { closeSession, invite, listAccounts, login, readSession, redeemInvitation, sessionAccount, sessionCookie, setAccountActive } from './auth.ts'
import { registerCommercial } from './commercial-http.ts'
import { registerAutomation } from './automation-http.ts'
import { localRouting, type RoutingProvider } from './routing-provider.ts'
import { one, rows, withActor } from './db.ts'
import type { Database } from './db.ts'
import { assignOrder, commitScan, createRoute, dispatchOptions, listRoutes, moveStop, previewScan, publishRoute, reassignStop, startRoute } from './dispatch.ts'
import { ApiError, requireRole } from './errors.ts'
import { param, validate } from './http.ts'
import type { Endpoint } from './http.ts'
import { registerIntegrations } from './integration-http.ts'
import { labelsPdf } from './labels.ts'
import { createOrder, getRates, listOrders, orderDetail, saveRate, updateOrder } from './orders.ts'
import { correctOrderStatus, listAttempts, listCharges, listExceptions, privateProof, reportException,
  resolveException, reviewCharge, submitAttempt, submitCharge, visibleOrder } from './delivery.ts'
import { confirmImport, importHistory, importInput, previewImport } from './imports.ts'
import { importWorkbook } from './import-template.ts'
import { listReturns, requestReturn, reviewReturn } from './returns.ts'
import { publicTracking, revokeTracking, trackingLink } from './tracking.ts'
import { addLocation, inventory, inventoryOperation, movements, previewInventory, warehouseLookups } from './warehouse.ts'

const nameInput = z.object({ name: z.string().trim().min(1).max(100) })
const tokenInput = z.string().regex(/^[\w-]{43}$/)
const loginInput = z.object({ email: emailAddress, password: z.string().min(1).max(128) })

export function createApp(db: Database, { demo = true, secure = false, dev = false, origin, webhookOrigins = [], routing = localRouting }: {
  demo?: boolean
  secure?: boolean
  dev?: boolean
  origin?: string
  webhookOrigins?: string[]
  routing?: RoutingProvider
} = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use(helmet({
    contentSecurityPolicy: dev ? false : { directives: { upgradeInsecureRequests: null, imgSrc: ["'self'", 'data:', 'blob:'] } },
    strictTransportSecurity: secure ? undefined : false,
    referrerPolicy: { policy: 'no-referrer' },
  }))
  app.use((req, res, next) => {
    const host = req.headers.host
    if (!host || (origin ? host.toLowerCase() !== new URL(origin).host.toLowerCase() :
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host))) {
      res.status(403).json({ code: 'forbidden' })
      return
    }
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self)')
    next()
  })
  const api = express.Router()
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const expected = origin ?? ((secure ? 'https://' : 'http://') + req.headers.host)
      if (!req.is('application/json') || (req.headers.origin && req.headers.origin !== expected) ||
        req.headers['sec-fetch-site'] === 'cross-site') return next(new ApiError(403, 'forbidden'))
    }
    next()
  })
  const json = express.json({ limit: '32kb' })
  const proofJson = express.json({ limit: '6200kb' })
  const receiptJson = express.json({ limit: '2800kb' })
  const importJson = express.json({ limit: '1024kb' })
  const rawStore = express.raw({ type: 'application/json', limit: '256kb', inflate: false })
  api.use((req, res, next) => {
    if (req.method === 'POST' && /^\/sandbox\/stores\/[^/]+\/[^/]+$/.test(req.path)) return rawStore(req, res, next)
    if (req.method === 'POST' && /^\/integrations\/stores\/[^/]+\/simulate$/.test(req.path)) return importJson(req, res, next)
    if (req.path === '/imports/preview' && req.method === 'POST') return importJson(req, res, next)
    if (req.path === '/commercial/expenses' && req.method === 'POST') return receiptJson(req, res, next)
    if (/^\/routes\/[^/]+\/stops\/[^/]+\/attempt$/.test(req.path) && req.method === 'POST') return proofJson(req, res, next)
    return json(req, res, next)
  })

  const throttle = new Map<string, { count: number; expires: number }>()
  function limit(key: string, maximum: number) {
    const now = Date.now()
    for (const [id, value] of throttle) if (value.expires <= now) throttle.delete(id)
    if (throttle.size >= 2_000) throw new ApiError(429, 'rate_limited')
    const entry = throttle.get(key) ?? { count: 0, expires: now + 600_000 }
    if (entry.count >= maximum) throw new ApiError(429, 'rate_limited')
    entry.count++
    throttle.set(key, entry)
  }
  const authenticated = (handler: Endpoint) => async (req: Request, res: Response) => {
    const token = readSession(req.headers.cookie)
    const account = token && await sessionAccount(db, token)
    if (!account) throw new ApiError(401, 'sign_in_required')
    if (req.headers['x-delivery-account'] && req.headers['x-delivery-account'] !== account.id) {
      throw new ApiError(401, 'sign_in_required')
    }
    const result = await handler(req, res, account)
    if (!res.headersSent) res.json(result ?? {})
  }
  api.get('/config', (_req, res) => { res.json({ demo, outbound_webhooks: webhookOrigins.length > 0 }) })
  api.get('/session', authenticated(async (_req, _res, account) => account))
  api.post('/login', async (req, res) => {
    limit('address:' + req.ip, 50)
    const input = validate(loginInput, req.body)
    const loginKey = 'account:' + input.email
    limit(loginKey, 12)
    const { account, token } = await login(db, input.email, input.password)
    const old = readSession(req.headers.cookie)
    if (old) await closeSession(db, old)
    throttle.delete(loginKey)
    res.setHeader('Set-Cookie', sessionCookie(token, secure))
    res.json(account)
  })
  api.post('/logout', async (req, res) => {
    const token = readSession(req.headers.cookie)
    if (token) await closeSession(db, token)
    res.setHeader('Set-Cookie', sessionCookie('', secure))
    res.json({})
  })
  api.post('/invitations/redeem', async (req, res) => {
    limit('invite:' + req.ip, 16)
    const form = validate(z.object({ token: tokenInput, password: passwordInput }), req.body)
    await redeemInvitation(db, form.token, form.password)
    res.status(201).json({})
  })
  api.get('/accounts', authenticated(async (_req, _res, actor) => {
    requireRole(actor, 'admin')
    return listAccounts(db)
  }))
  api.get('/audit', authenticated(async (_req, _res, actor) => {
    requireRole(actor, 'admin')
    return rows(db, `SELECT e.number::int, a.name AS actor, e.kind, e.details, e.created_at
      FROM admin_events e JOIN accounts a ON a.id = e.actor_id ORDER BY e.number DESC LIMIT 150`)
  }))
  api.post('/invitations', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    return { token: await invite(db, actor, validate(inviteInput, req.body)) }
  }))
  api.patch('/accounts/:id', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const { active } = validate(z.object({ active: z.boolean() }), req.body)
    await setAccountActive(db, actor, param(req), active)
  }))
  api.get('/organizations', authenticated(async (_req, _res, actor) => {
    requireRole(actor, 'admin')
    return rows(db, 'SELECT id, name FROM organizations ORDER BY name')
  }))
  api.post('/organizations', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const { name } = validate(nameInput, req.body)
    return db.transaction(async tx => {
      const organization = await one(tx, 'INSERT INTO organizations (name) VALUES ($1) RETURNING id, name', [name])
      await tx.query("INSERT INTO admin_events (actor_id, kind, details) VALUES ($1,'retailer_created',$2)", [actor.id, JSON.stringify(organization)])
      return organization
    })
  }))
  api.post('/vehicles', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const { name } = validate(nameInput, req.body)
    return db.transaction(async tx => {
      const truck = await one(tx, 'INSERT INTO vehicles (name) VALUES ($1) RETURNING id, name', [name])
      await tx.query("INSERT INTO admin_events (actor_id, kind, details) VALUES ($1,'truck_created',$2)", [actor.id, JSON.stringify(truck)])
      return truck
    })
  }))
  api.get('/rates', authenticated(async (req, _res, actor) => getRates(db, actor,
    actor.role === 'admin' ? validate(id, req.query.organization) : undefined)))
  api.put('/rates/:id/:service', authenticated(async (req, _res, actor) =>
    saveRate(db, actor, param(req), validate(z.enum(services), req.params.service), validate(rateInput, req.body))))
  api.get('/orders', authenticated(async (req, _res, actor) =>
    listOrders(db, actor, validate(z.string().trim().max(120), req.query.q ?? ''))))
  api.get('/orders/events', authenticated(async (req, res, actor) => {
    requireRole(actor, 'admin', 'retailer')
    if (req.query.account && req.query.account !== actor.id) throw new ApiError(401, 'sign_in_required')
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
    let cursor: string | undefined
    let taking = false
    const token = readSession(req.headers.cookie)!
    const tick = async () => {
      if (taking || res.destroyed) return
      taking = true
      try {
        if (!await sessionAccount(db, token)) { res.end(); return }
        const snapshot = await withActor(db, actor, tx => one<{ value: string }>(tx, 'SELECT coalesce(max(number),0)::text AS value FROM order_events'))
        if (res.destroyed) return
        if (snapshot.value !== cursor) {
          cursor = snapshot.value
          res.write('event: orders\ndata: {}\n\n')
        } else res.write(': heartbeat\n\n')
      } catch { res.end() } finally { taking = false }
    }
    const interval = setInterval(() => void tick(), 2_000)
    const timeout = setTimeout(() => res.end(), 55_000)
    res.on('close', () => { clearInterval(interval); clearTimeout(timeout) })
    void tick()
  }))
  api.post('/orders', authenticated(async (req, _res, actor) => {
    const form = validate(newOrder, req.body)
    return createOrder(db, actor, form.organization_id, form.request_id, form.order)
  }))
  api.get('/orders/:id', authenticated(async (req, _res, actor) => orderDetail(db, actor, param(req))))
  api.patch('/orders/:id', authenticated(async (req, _res, actor) => {
    const form = validate(editOrder, req.body)
    return updateOrder(db, actor, param(req), form.version, form.order)
  }))
  api.get('/orders/:id/labels.pdf', authenticated(async (req, res, actor) => {
    const packageId = validate(id.optional(), req.query.piece)
    const order = await orderDetail(db, actor, param(req))
    const pdf = await labelsPdf(order, req.query.lang === 'fr' ? 'fr' : 'en', packageId, req.query.paper === 'letter')
    res.type('pdf').setHeader('Content-Disposition', `inline; filename="${order.reference}-labels.pdf"`)
    res.send(Buffer.from(pdf))
  }))
  api.get('/dispatch-options', authenticated(async (_req, _res, actor) => dispatchOptions(db, actor)))
  api.get('/routes', authenticated(async (_req, _res, actor) => listRoutes(db, actor)))
  api.post('/routes', authenticated(async (req, _res, actor) => createRoute(db, actor, validate(routeInput, req.body))))
  api.post('/routes/:id/stops', authenticated(async (req, _res, actor) =>
    assignOrder(db, actor, param(req), validate(id, req.body?.order_id))))
  api.delete('/routes/:id/stops/:order', authenticated(async (req, _res, actor) =>
    assignOrder(db, actor, param(req), param(req, 'order'), true)))
  api.patch('/routes/:id/stops/:stop', authenticated(async (req, _res, actor) =>
    moveStop(db, actor, param(req), param(req, 'stop'), validate(z.enum(['up', 'down']), req.body?.direction))))
  api.post('/routes/:id/stops/:stop/move', authenticated(async (req, _res, actor) =>
    reassignStop(db, actor, param(req), param(req, 'stop'), validate(id, req.body?.route_id))))
  api.post('/routes/:id/publish', authenticated(async (req, _res, actor) =>
    publishRoute(db, actor, param(req), validate(note.optional(), req.body?.profit_override_reason))))
  api.post('/routes/:id/start', authenticated(async (req, _res, actor) => startRoute(db, actor, param(req))))
  api.post('/routes/:id/release', authenticated(async (req, _res, actor) =>
    startRoute(db, actor, param(req), validate(note, req.body?.reason))))
  api.post('/routes/:id/scan/preview', authenticated(async (req, _res, actor) =>
    previewScan(db, actor, param(req), validate(z.string().trim().min(1).max(100), req.body?.code))))
  api.post('/routes/:id/scan', authenticated(async (req, _res, actor) =>
    commitScan(db, actor, param(req), validate(scanInput, req.body))))
  api.post('/routes/:id/stops/:order/attempt', authenticated(async (req, _res, actor) =>
    submitAttempt(db, actor, param(req), param(req, 'order'), validate(attemptInput, req.body))))
  api.post('/routes/:id/stops/:order/exception', authenticated(async (req, _res, actor) =>
    reportException(db, actor, param(req, 'order'), validate(exceptionInput, req.body), param(req))))
  api.post('/routes/:id/stops/:order/charge', authenticated(async (req, _res, actor) =>
    submitCharge(db, actor, param(req), param(req, 'order'), validate(chargeInput, req.body))))
  api.get('/warehouse', authenticated(async (req, _res, actor) =>
    inventory(db, actor, validate(z.string().trim().max(120), req.query.q ?? ''),
      validate(z.enum(['incoming', 'storage', 'all']), req.query.filter ?? 'all'), validate(id.optional(), req.query.warehouse))))
  api.get('/warehouse/lookups', authenticated(async (_req, _res, actor) => warehouseLookups(db, actor)))
  api.post('/warehouse/locations', authenticated(async (req, _res, actor) =>
    addLocation(db, actor, validate(newLocation, req.body))))
  api.post('/warehouse/preview', authenticated(async (req, _res, actor) =>
    previewInventory(db, actor, validate(z.string().trim().min(1).max(100), req.body?.code))))
  api.post('/warehouse/movements', authenticated(async (req, _res, actor) =>
    inventoryOperation(db, actor, validate(warehouseOperation, req.body))))
  api.get('/warehouse/packages/:id/movements', authenticated(async (req, _res, actor) =>
    movements(db, actor, param(req))))
  api.get('/orders/:id/operations', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin', 'retailer')
    const orderId = param(req)
    return withActor(db, actor, async tx => {
      await visibleOrder(tx, orderId)
      return { attempts: await listAttempts(tx, orderId), exceptions: await listExceptions(tx, orderId),
        returns: await listReturns(tx, orderId), charges: await listCharges(tx, orderId, actor.role === 'retailer') }
    })
  }))
  api.get('/proofs/:id', authenticated(async (req, res, actor) => {
    const file = await privateProof(db, actor, param(req))
    res.type(file.content_type)
    res.setHeader('Cache-Control', 'private, no-store')
    res.send(Buffer.from(file.data))
  }))
  api.post('/orders/:id/returns', authenticated(async (req, _res, actor) =>
    requestReturn(db, actor, param(req), validate(returnInput, req.body))))
  api.get('/returns', authenticated(async (_req, _res, actor) => {
    requireRole(actor, 'admin', 'warehouse', 'retailer')
    return withActor(db, actor, tx => listReturns(tx, null))
  }))
  api.patch('/returns/:id', authenticated(async (req, _res, actor) =>
    reviewReturn(db, actor, param(req), validate(returnReview, req.body))))
  api.get('/exceptions', authenticated(async (_req, _res, actor) => {
    requireRole(actor, 'admin')
    return withActor(db, actor, async tx => ({
      exceptions: await listExceptions(tx, null), charges: await listCharges(tx, null),
      delayed: await rows(tx, `SELECT o.id, o.reference, r.name AS route, r.service_date::text FROM route_stops s
        JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
        WHERE r.service_date < (now() AT TIME ZONE 'America/Toronto')::date AND o.status IN ('scheduled','out_for_delivery')
        ORDER BY r.service_date, s.position LIMIT 100`),
    }))
  }))
  api.post('/orders/:id/exception', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    return reportException(db, actor, param(req), validate(exceptionInput, req.body))
  }))
  api.patch('/exceptions/:id', authenticated(async (req, _res, actor) =>
    resolveException(db, actor, param(req), validate(note, req.body?.reason))))
  api.patch('/charges/:id', authenticated(async (req, _res, actor) =>
    reviewCharge(db, actor, param(req), validate(chargeReview, req.body))))
  api.patch('/orders/:id/status', authenticated(async (req, _res, actor) =>
    correctOrderStatus(db, actor, param(req), validate(correctionInput, req.body))))
  api.post('/orders/:id/tracking', authenticated(async (req, _res, actor) =>
    trackingLink(db, actor, param(req), validate(z.boolean().default(false), req.body?.renew))))
  api.delete('/orders/:id/tracking', authenticated(async (req, _res, actor) =>
    revokeTracking(db, actor, param(req))))
  api.post('/tracking/lookup', async (req, res) => {
    limit('tracking:' + req.ip, 600)
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.json(await publicTracking(db, validate(tokenInput, req.body?.token)))
  })
  api.get('/imports', authenticated(async (_req, _res, actor) => importHistory(db, actor)))
  api.get('/imports/template.xlsx', authenticated(async (req, res, actor) => {
    requireRole(actor, 'admin', 'retailer')
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="delivery-os-import.xlsx"')
    res.send(Buffer.from(req.query.lang === 'fr' ? importWorkbook([frenchImportColumns], 'Livraisons') : importWorkbook()))
  }))
  api.post('/imports/preview', authenticated(async (req, _res, actor) =>
    previewImport(db, actor, validate(importInput, req.body))))
  api.post('/imports/:id/confirm', authenticated(async (req, _res, actor) =>
    confirmImport(db, actor, param(req))))
  api.get('/search', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const query = validate(z.string().trim().min(2).max(120), req.query.q)
    const [orders, pieces, retailers] = await Promise.all([
      listOrders(db, actor, query),
      inventory(db, actor, query, 'all'),
      rows(db, 'SELECT id, name FROM organizations WHERE strpos(lower(name), lower($1)) > 0 ORDER BY name LIMIT 30', [query]),
    ])
    return { orders: orders.slice(0, 35), pieces: pieces.slice(0, 35), retailers }
  }))
  registerCommercial(api, db, authenticated)
  registerIntegrations(api, db, authenticated, { origins: webhookOrigins, demo, limit })
  registerAutomation(api, db, authenticated, { routing, demo, origin, limit })
  api.use((_req, _res, next) => next(new ApiError(404, 'not_found')))
  api.use((error: unknown, _req: Request, res: Response, next: (err?: unknown) => void) => {
    if (res.headersSent) return next(error)
    if (error instanceof ApiError) return res.status(error.status).json({ code: error.code, fields: error.fields })
    const failure = error as { code?: string; type?: string }
    if (failure.type === 'entity.parse.failed' || failure.type === 'entity.too.large') return res.status(400).json({ code: 'invalid_fields' })
    if (failure.code === '23505') return res.status(409).json({ code: 'duplicate' })
    console.error('Request failed:', error instanceof Error ? error.name : 'unknown', failure.code ?? '')
    return res.status(500).json({ code: 'server_error' })
  })
  app.use('/api', api)
  return app
}
