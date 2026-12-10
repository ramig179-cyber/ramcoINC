import { readFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { resolve } from 'node:path'
import express from 'express'
import { emailAddress, passwordInput } from '../shared/domain.ts'
import { createApp } from './app.ts'
import { seedAccounts } from './auth.ts'
import { openDatabase } from './db.ts'
import { seedOrders } from './seed.ts'
import { startCommercialJobs } from './commercial-jobs.ts'
import { localRouting, roadRouting } from './routing-provider.ts'
import { notificationRelay } from './notifications.ts'

const env = process.env
const host = env.HOST ?? '127.0.0.1'
const port = Number(env.PORT ?? 4173)
const dev = process.argv.includes('--dev')
const demo = env.DEMO_MODE !== '0'
const origin = env.APP_ORIGIN ? new URL(env.APP_ORIGIN).origin : undefined
const secure = Boolean(env.TLS_CERT_FILE && env.TLS_KEY_FILE)
if ((env.TLS_CERT_FILE || env.TLS_KEY_FILE) && !secure) throw new Error('Set both TLS_CERT_FILE and TLS_KEY_FILE.')
if ((!['localhost', '127.0.0.1', '::1'].includes(host) || !demo) && (!secure || !origin?.startsWith('https://'))) {
  throw new Error('A configured HTTPS origin and certificate are required for non-loopback or non-demo access.')
}
if (origin && secure !== origin.startsWith('https://')) throw new Error('APP_ORIGIN must match the configured transport.')
const tls = secure ? { cert: await readFile(env.TLS_CERT_FILE!), key: await readFile(env.TLS_KEY_FILE!) } : null
const db = await openDatabase(env.DATA_DIR ?? (demo ? '.data/demo' : '.data/private'))
const owner = !demo && env.OWNER_EMAIL && env.OWNER_PASSWORD
  ? { email: emailAddress.parse(env.OWNER_EMAIL), password: passwordInput.parse(env.OWNER_PASSWORD) }
  : undefined
await seedAccounts(db, demo, owner)
if (demo) await seedOrders(db)
const webhookOrigins = (env.WEBHOOK_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean).map(value => {
  const target = new URL(value)
  if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('WEBHOOK_ALLOWED_ORIGINS must contain HTTPS origins only.')
  }
  return target.origin
})
const routing = env.ROUTING_OSRM_URL ? roadRouting(env.ROUTING_OSRM_URL) : localRouting
if (env.NOTIFICATION_RELAY_URL && (demo || !env.NOTIFICATION_RELAY_TOKEN || !origin)) {
  throw new Error('The notification relay requires a private instance with APP_ORIGIN and a relay token.')
}
const notifications = env.NOTIFICATION_RELAY_URL ? notificationRelay(env.NOTIFICATION_RELAY_URL, env.NOTIFICATION_RELAY_TOKEN!) : undefined
const app = createApp(db, { demo, secure, dev, origin, webhookOrigins, routing })
const server = tls ? httpsServer(tls, app) : httpServer(app)
const vite = dev ? await (await import('vite')).createServer({ configLoader: 'native', server: { middlewareMode: true, hmr: { server } } }) : null
if (vite) {
  app.use(vite.middlewares)
} else {
  const dist = resolve('dist')
  await readFile(resolve(dist, 'index.html'))
  app.use(express.static(dist, { index: false, maxAge: 0 }))
  app.get(['/', '/invite'], (_req, res) => { res.sendFile(resolve(dist, 'index.html')) })
  app.get('/track', (_req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.sendFile(resolve(dist, 'index.html'))
  })
}
server.listen(port, host, () => console.info('Delivery OS · ' + (origin ?? `${secure ? 'https' : 'http'}://${host}:${port}`)))
const stopCommercialJobs = startCommercialJobs(db, webhookOrigins, origin ?? `${secure ? 'https' : 'http'}://${host}:${port}`, notifications)
const shutdown = () => {
  server.closeAllConnections()
  server.close(async () => {
    await stopCommercialJobs()
    await vite?.close()
    await db.close()
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
