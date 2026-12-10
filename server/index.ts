import { readFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { resolve } from 'node:path'
import express from 'express'
import { emailAddress, passwordInput } from '../shared/domain.ts'
import { createApp } from './app.ts'
import { seedAccounts } from './auth.ts'
import { one, openDatabase, openManagedDatabase } from './db.ts'
import { seedOrders } from './seed.ts'
import { startCommercialJobs } from './commercial-jobs.ts'
import { localRouting, roadRouting } from './routing-provider.ts'
import { notificationRelay } from './notifications.ts'
import { runtimeEnvironment, value } from './environment.ts'
import { log } from './monitoring.ts'

const env = process.env
const dev = process.argv.includes('--dev')
const { environment,release,demo,host,port,secure,origin,publicOrigin,proxy,tls,database,security,ca } = await runtimeEnvironment()
if (dev && release) throw new Error('Dev middleware is disabled in production and staging.')
const db = database ? await openManagedDatabase(database,ca) : await openDatabase(env.DATA_DIR ?? (demo ? '.data/demo' : '.data/private'))
const ownerEmail = await value('OWNER_EMAIL')
const ownerPassword = await value('OWNER_PASSWORD')
const owner = !demo && ownerEmail && ownerPassword
  ? { email: emailAddress.parse(ownerEmail), password: passwordInput.parse(ownerPassword) }
  : undefined
await seedAccounts(db, demo, owner)
await db.transaction(async tx => {
  const result = await one<{ app_environment: string | null }>(tx,'SELECT app_environment FROM instance_mode FOR UPDATE')
  if (result.app_environment && result.app_environment !== environment) throw new Error('Use a separate database for this APP_ENV.')
  if (!result.app_environment) await tx.query('UPDATE instance_mode SET app_environment=$1',[environment])
})
if (!demo && !security?.enrollment && await one(db,`SELECT a.id FROM accounts a JOIN memberships m ON m.account_id=a.id
  LEFT JOIN admin_authenticators f ON f.account_id=a.id WHERE a.active AND m.role='admin' AND f.account_id IS NULL`)) {
  throw new Error('An unenrolled administrator needs OWNER_MFA_ENROLLMENT_TOKEN.')
}
if (demo) await seedOrders(db)
const webhookOrigins = (env.WEBHOOK_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean).map(value => {
  const target = new URL(value)
  if (target.protocol !== 'https:' || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('WEBHOOK_ALLOWED_ORIGINS must contain HTTPS origins only.')
  }
  return target.origin
})
const routing = env.ROUTING_OSRM_URL ? roadRouting(env.ROUTING_OSRM_URL) : localRouting
const notificationToken = await value('NOTIFICATION_RELAY_TOKEN')
if (env.NOTIFICATION_RELAY_URL && (demo || !notificationToken || !origin)) {
  throw new Error('The notification relay requires a private instance with APP_ORIGIN and a relay token.')
}
const notifications = env.NOTIFICATION_RELAY_URL ? notificationRelay(env.NOTIFICATION_RELAY_URL, notificationToken!) : undefined
const app = createApp(db, { demo, secure, dev, origin, publicOrigin, proxy, security, webhookOrigins, routing })
const server = tls ? httpsServer(tls, app) : httpServer(app)
const vite = dev ? await (await import('vite')).createServer({ configLoader: 'native', server: { middlewareMode: true, hmr: { server } } }) : null
if (vite) {
  app.use(vite.middlewares)
} else {
  const dist = resolve('dist')
  await readFile(resolve(dist, 'index.html'))
  app.use(express.static(dist, { index: false, maxAge: 0 }))
  app.get(['/', '/invite', '/business', '/business/:page'], (_req, res) => { res.sendFile(resolve(dist, 'index.html')) })
  app.get(['/track','/reset'], (_req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.sendFile(resolve(dist, 'index.html'))
  })
}
const site = origin ?? `${secure ? 'https' : 'http'}://${host}:${port}`
server.listen(port, host, () => log('server_started',{ environment,site }))
const stopCommercialJobs = startCommercialJobs(db,webhookOrigins,site,notifications,security)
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
