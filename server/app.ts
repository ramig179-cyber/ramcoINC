import express from 'express'
import type { Request, Response } from 'express'
import helmet from 'helmet'
import { z } from 'zod'
import { editOrder, emailAddress, id, inviteInput, newOrder, passwordInput, rateInput, routeInput, scanInput, services } from '../shared/domain.ts'
import type { Account } from '../shared/domain.ts'
import { closeSession, invite, listAccounts, login, readSession, redeemInvitation, sessionAccount, sessionCookie, setAccountActive } from './auth.ts'
import { one, rows } from './db.ts'
import type { Database } from './db.ts'
import { assignOrder, commitScan, createRoute, dispatchOptions, listRoutes, moveStop, previewScan, publishRoute, startRoute } from './dispatch.ts'
import { ApiError, requireRole } from './errors.ts'
import { labelsPdf } from './labels.ts'
import { createOrder, getRates, listOrders, orderDetail, saveRate, updateOrder } from './orders.ts'

type Endpoint = (req: Request, res: Response, account: Account) => Promise<unknown>
const nameInput = z.object({ name: z.string().trim().min(1).max(100) })
const tokenInput = z.string().regex(/^[\w-]{43}$/)
const loginInput = z.object({ email: emailAddress, password: z.string().min(1).max(128) })

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError(400, 'invalid_fields', result.error.issues.map(issue => issue.path.join('.')))
  return result.data
}

export function createApp(db: Database, { demo = true, secure = false, dev = false, origin }: {
  demo?: boolean
  secure?: boolean
  dev?: boolean
  origin?: string
} = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use(helmet({
    contentSecurityPolicy: dev ? false : { directives: { upgradeInsecureRequests: null } },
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
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()')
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
  api.use(express.json({ limit: '32kb' }))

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
    const result = await handler(req, res, account)
    if (!res.headersSent) res.json(result ?? {})
  }
  const param = (req: Request, key = 'id') => validate(id, req.params[key])

  api.get('/config', (_req, res) => { res.json({ demo }) })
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
    return one(db, 'INSERT INTO organizations (name) VALUES ($1) RETURNING id, name', [name])
  }))
  api.post('/vehicles', authenticated(async (req, _res, actor) => {
    requireRole(actor, 'admin')
    const { name } = validate(nameInput, req.body)
    return one(db, 'INSERT INTO vehicles (name) VALUES ($1) RETURNING id, name', [name])
  }))
  api.get('/rates', authenticated(async (req, _res, actor) => getRates(db, actor,
    actor.role === 'admin' ? validate(id, req.query.organization) : undefined)))
  api.put('/rates/:id/:service', authenticated(async (req, _res, actor) =>
    saveRate(db, actor, param(req), validate(z.enum(services), req.params.service), validate(rateInput, req.body))))
  api.get('/orders', authenticated(async (req, _res, actor) =>
    listOrders(db, actor, validate(z.string().trim().max(120), req.query.q ?? ''))))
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
  api.post('/routes/:id/publish', authenticated(async (req, _res, actor) => publishRoute(db, actor, param(req))))
  api.post('/routes/:id/start', authenticated(async (req, _res, actor) => startRoute(db, actor, param(req))))
  api.post('/routes/:id/scan/preview', authenticated(async (req, _res, actor) =>
    previewScan(db, actor, param(req), validate(z.string().trim().min(1).max(100), req.body?.code))))
  api.post('/routes/:id/scan', authenticated(async (req, _res, actor) =>
    commitScan(db, actor, param(req), validate(scanInput, req.body))))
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
