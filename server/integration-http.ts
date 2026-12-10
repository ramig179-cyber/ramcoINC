import type { Router, Request, Response } from 'express'
import { z } from 'zod'
import { orderInput } from '../shared/domain.ts'
import type { IntegrationScope } from '../shared/integration-options.ts'
import type { Database } from './db.ts'
import { ApiError } from './errors.ts'
import { param, validate } from './http.ts'
import type { Authenticate } from './http.ts'
import { authenticateKey, createCredential, integrationKeyInput, integrationOrder, listCredentials, revokeCredential } from './integrations.ts'
import type { IntegrationIdentity } from './integrations.ts'
import { labelsPdf } from './labels.ts'
import { orderDetail } from './orders.ts'
import { trackingLink } from './tracking.ts'
import { createWebhook, listWebhooks, retryWebhook, revokeWebhook, sendTestWebhook, webhookInput, webhookLogs } from './webhooks.ts'

export function registerIntegrations(api: Router, db: Database, authenticated: Authenticate,
  options: { origins: readonly string[]; demo: boolean; limit: (key: string, maximum: number) => void }) {
  api.get('/integrations/keys', authenticated(async (_req, _res, actor) => listCredentials(db, actor)))
  api.post('/integrations/keys', authenticated(async (req, _res, actor) =>
    createCredential(db, actor, validate(integrationKeyInput, req.body), options.demo)))
  api.delete('/integrations/keys/:id', authenticated(async (req, _res, actor) => revokeCredential(db, actor, param(req))))
  api.get('/integrations/webhooks', authenticated(async (_req, _res, actor) => listWebhooks(db, actor)))
  api.post('/integrations/webhooks', authenticated(async (req, _res, actor) =>
    createWebhook(db, actor, validate(webhookInput, req.body), options.origins, options.demo)))
  api.delete('/integrations/webhooks/:id', authenticated(async (req, _res, actor) => revokeWebhook(db, actor, param(req))))
  api.get('/integrations/webhooks/:id/log', authenticated(async (req, _res, actor) => webhookLogs(db, actor, param(req))))
  api.post('/integrations/webhooks/:id/test', authenticated(async (req, _res, actor) => {
    options.limit('webhook-test:' + actor.id, 30)
    return sendTestWebhook(db, actor, param(req))
  }))
  api.post('/integrations/deliveries/:id/retry', authenticated(async (req, _res, actor) => {
    options.limit('webhook-retry:' + actor.id, 30)
    return retryWebhook(db, actor, param(req))
  }))
  const bearer = (scope: IntegrationScope, handler: (req: Request, res: Response, actor: IntegrationIdentity) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      options.limit('integration-ip:' + req.ip, 1200)
      const actor = await authenticateKey(db, req.headers.authorization)
      options.limit('integration-key:' + actor.keyId, 600)
      if (!actor.scopes.includes(scope)) throw new ApiError(403, 'integration_scope')
      const result = await handler(req, res, actor)
      if (!res.headersSent) res.json(result ?? {})
    }
  api.post('/v1/orders', bearer('orders:write', async (req, res, actor) => {
    const key = validate(z.string().min(1).max(100).regex(/^[\w.:-]+$/), req.get('Idempotency-Key'))
    const order = await integrationOrder(db, actor, key, validate(orderInput, req.body))
    res.status(201)
    return { id: order.id, reference: order.reference, status: order.status,
      packages: order.packages.map(piece => ({ id: piece.id, reference: piece.reference })) }
  }))
  api.get('/v1/orders/:id', bearer('orders:read', async (req, _res, actor) => {
    const order = await orderDetail(db, actor, param(req))
    return { id: order.id, reference: order.reference, status: order.status, updated_at: order.updated_at,
      packages: order.packages.map(piece => ({ id: piece.id, reference: piece.reference, status: piece.status })) }
  }))
  api.get('/v1/orders/:id/labels.pdf', bearer('labels:read', async (req, res, actor) => {
    const order = await orderDetail(db, actor, param(req))
    res.type('pdf').setHeader('Content-Disposition', 'inline; filename="' + order.reference + '-labels.pdf"')
    res.send(Buffer.from(await labelsPdf(order, req.query.lang === 'fr' ? 'fr' : 'en')))
  }))
  api.post('/v1/orders/:id/tracking', bearer('tracking:read', async (req, _res, actor) =>
    trackingLink(db, actor, param(req))))
}
