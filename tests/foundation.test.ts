import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { calculatePrice, defaultRates, demoAccounts, demoPassword, localDate, snapshotRate } from '../shared/domain.ts'
import type { Account, DispatchOptions, OrderDetail, OrderInput, Organization, Rate, Route, ScanResult } from '../shared/domain.ts'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase, rows, withActor } from '../server/db.ts'
import type { Database } from '../server/db.ts'

let db: Database
let server: ReturnType<typeof createServer>
let origin: string
const sample: OrderInput = {
  recipient: 'Ari Démo', description: 'Dining set', phone: '514-555-0120', email: '', external_reference: 'SAMPLE-730',
  street: '101 rue Exemple', unit: '5', city: 'Montréal', postal_code: 'h2t2s8', pickup: 'Demo showroom',
  delivery_date: null, window: '', service: 'white_glove', billable_pieces: 3, instructions: '', handling: 'Fragile',
}

before(async () => {
  db = await openDatabase()
  await seedAccounts(db, true)
  server = createServer(createApp(db))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})
after(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  await db?.close()
})

async function request(path: string, status: number, options: {
  method?: string; body?: unknown; cookie?: string; requestOrigin?: string
} = {}) {
  const response = await fetch(origin + '/api' + path, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.method ? { 'Content-Type': 'application/json', Origin: options.requestOrigin ?? origin } : {}),
    },
    body: options.method ? JSON.stringify(options.body ?? {}) : undefined,
  })
  if (response.status !== status) assert.fail(path + ' returned ' + response.status + ' instead of ' + status + ' ' + await response.text())
  return response
}

async function json<T>(path: string, status: number, options?: Parameters<typeof request>[2]): Promise<T> {
  return (await request(path, status, options)).json()
}
async function signIn(email: string, password = demoPassword) {
  const response = await request('/login', 200, { method: 'POST', body: { email, password } })
  const raw = response.headers.get('set-cookie')!
  assert.match(raw, /HttpOnly; SameSite=Strict/)
  return { cookie: raw.split(';')[0], account: await response.json() as Account }
}
const createBody = (order: OrderInput = sample) => ({ request_id: randomUUID(), order })

test('retailer order, stable piece identities, 4×6 PDFs and database tenant isolation', async () => {
  const a = await signIn(demoAccounts[1].email)
  const b = await signIn(demoAccounts[2].email)
  await request('/orders', 401)
  const body = { ...createBody(), organization_id: b.account.organization_id }
  const order = await json<OrderDetail>('/orders', 200, { method: 'POST', body, cookie: a.cookie })
  assert.equal(order.organization_id, a.account.organization_id)
  assert.equal(order.price_cents, 11000)
  assert.equal(order.postal_code, 'H2T 2S8')
  assert.equal(new Set(order.packages.map(piece => piece.scan_code)).size, 3)
  assert.ok(order.packages.every(piece => /^DOS1:[\w-]{24}$/.test(piece.scan_code)))
  const retry = await json<OrderDetail>('/orders', 200, { method: 'POST', body, cookie: a.cookie })
  assert.equal(retry.id, order.id)
  assert.equal(retry.events.length, 2)
  const path = '/orders/' + order.id
  const pdf = await request(path + '/labels.pdf', 200, { cookie: a.cookie })
  assert.equal(pdf.headers.get('cache-control'), 'no-store')
  assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  const document = await PDFDocument.load(await pdf.arrayBuffer())
  assert.deepEqual(document.getPages().map(page => page.getSize()), Array.from({ length: 3 }, () => ({ width: 288, height: 432 })))
  const singlePdf = await request(path + '/labels.pdf?lang=fr&piece=' + order.packages[0].id, 200, { cookie: a.cookie })
  assert.equal((await PDFDocument.load(await singlePdf.arrayBuffer())).getPageCount(), 1)
  const letterPdf = await request(path + '/labels.pdf?paper=letter', 200, { cookie: a.cookie })
  assert.equal((await PDFDocument.load(await letterPdf.arrayBuffer())).getPageCount(), 2)
  assert.deepEqual(await json('/orders', 200, { cookie: b.cookie }), [])
  await request(path, 404, { cookie: b.cookie })
  await request(path + '/labels.pdf', 404, { cookie: b.cookie })
  await request(path, 404, { method: 'PATCH', body: { order: sample, version: 1 }, cookie: b.cookie })
  assert.deepEqual(await withActor(db, b.account, tx => rows(tx, 'SELECT id FROM packages WHERE order_id = $1', [order.id])), [])
  const change = { order: { ...sample, street: '102 rue Exemple', billable_pieces: 2 }, version: order.version }
  const updated = await json<OrderDetail>(path, 200, { method: 'PATCH', body: change, cookie: a.cookie })
  assert.equal(updated.packages[0].scan_code, order.packages[0].scan_code)
  assert.equal(updated.packages[2].status, 'voided')
  assert.equal(updated.price_cents, 10000)
  await request(path, 409, { method: 'PATCH', body: change, cookie: a.cookie })
  const resized = await json<OrderDetail>(path, 200, { method: 'PATCH', body: { order: sample, version: updated.version }, cookie: a.cookie })
  assert.equal(resized.packages.length, 4)
  assert.equal(resized.packages[3].serial, 4)
})

test('manual dispatch, driver access, wrong pieces, missing load and idempotent scan-to-delivery', async () => {
  const admin = await signIn(demoAccounts[0].email)
  const retailer = await signIn(demoAccounts[1].email)
  const driver = await signIn(demoAccounts[3].email)
  const order = await json<OrderDetail>('/orders', 200, { method: 'POST', body: createBody(), cookie: retailer.cookie })
  const more = await json<OrderDetail>('/orders', 200, { method: 'POST',
    body: createBody({ ...sample, billable_pieces: 1 }), cookie: retailer.cookie })
  const { vehicles, drivers } = await json<DispatchOptions>('/dispatch-options', 200, { cookie: admin.cookie })
  const route = await json<{ id: string }>('/routes', 200, { method: 'POST', cookie: admin.cookie,
    body: { name: 'Test route', service_date: localDate(), vehicle_id: vehicles[0].id, driver_id: drivers[0].id } })
  const path = '/routes/' + route.id
  const adminWrite = { method: 'POST', cookie: admin.cookie }
  assert.deepEqual(await json('/routes', 200, { cookie: driver.cookie }), [])
  await request('/routes', 403, { cookie: retailer.cookie })
  await request(path + '/stops', 200, { ...adminWrite, body: { order_id: order.id } })
  await request(path + '/stops', 200, { ...adminWrite, body: { order_id: more.id } })
  const [draft] = await json<Route[]>('/routes', 200, { cookie: admin.cookie })
  await request(path + '/stops/' + draft.stops[1].id, 200, { method: 'PATCH', cookie: admin.cookie, body: { direction: 'up' } })
  assert.equal((await json<Route[]>('/routes', 200, { cookie: admin.cookie }))[0].stops[0].order_id, more.id)
  await request(path + '/publish', 200, adminWrite)
  const driverWrite = { method: 'POST', cookie: driver.cookie }
  assert.equal((await json<Route[]>('/routes', 200, { cookie: driver.cookie }))[0].id, route.id)
  await request(path + '/start', 409, driverWrite)
  await request(path + '/scan/preview', 404, { ...driverWrite, body: { code: 'PKG-UNASSIGNED' } })
  await request('/orders/' + order.id, 403, { cookie: driver.cookie })
  for (const piece of [...order.packages, ...more.packages]) {
    const scan = { code: piece.scan_code, mode: 'load', operation_id: randomUUID() }
    assert.equal((await json<ScanResult>(path + '/scan', 200, { ...driverWrite, body: scan })).status, 'loaded')
    assert.equal((await json<ScanResult>(path + '/scan', 200, { ...driverWrite, body: scan })).already_done, true)
  }
  await request(path + '/start', 200, driverWrite)
  assert.equal((await json<OrderDetail>('/orders/' + order.id, 200, { cookie: retailer.cookie })).status, 'out_for_delivery')
  for (const piece of [...order.packages, ...more.packages]) {
    await request(path + '/scan', 200, { ...driverWrite, body: { code: piece.reference, mode: 'deliver', operation_id: randomUUID() } })
  }
  assert.equal((await json<OrderDetail>('/orders/' + order.id, 200, { cookie: retailer.cookie })).status, 'out_for_delivery')
  for (const delivery of [order, more]) await request(path + '/stops/' + delivery.id + '/attempt', 200, {
    ...driverWrite, body: { operation_id: randomUUID(), outcome: 'delivered', reason_code: null,
      photo: null, signature: null, proof_unavailable: 'Fictional automated test' },
  })
  const latest = await json<OrderDetail>('/orders/' + order.id, 200, { cookie: retailer.cookie })
  assert.equal(latest.status, 'delivered')
  assert.equal(latest.events.filter(event => event.kind === 'scan_load').length, 3)
  assert.equal((await json<Route[]>('/routes', 200, { cookie: driver.cookie }))[0].status, 'completed')
})

test('custom promotions and volume tiers apply per retailer and leave prior snapshots intact', async () => {
  const admin = await signIn(demoAccounts[0].email)
  const retailer = await signIn(demoAccounts[2].email)
  const [organization] = await json<Organization[]>('/organizations', 200, { cookie: admin.cookie })
  assert.equal(organization.id, retailer.account.organization_id)
  const today = localDate()
  const order = { ...sample, service: 'doorstep' as const, billable_pieces: 4 }
  const beforeRate = await json<OrderDetail>('/orders', 200, { method: 'POST', body: createBody(order), cookie: retailer.cookie })
  assert.equal(beforeRate.price_cents, 6000)
  const rate = await json<Rate>('/rates/' + organization.id + '/doorstep', 200, { method: 'PUT', cookie: admin.cookie, body: {
    ...defaultRates.doorstep, base_cents: 5500, promotion: { base_cents: 4000, extra_cents: 600, start: today, end: today },
    volume_tiers: [{ min_pieces: 3, discount_bps: 500 }, { min_pieces: 4, discount_bps: 1000 }],
  } })
  assert.equal(rate.version, 1)
  const promoted = await json<OrderDetail>('/orders', 200, { method: 'POST', body: createBody(order), cookie: retailer.cookie })
  assert.equal(promoted.price_cents, 4680)
  assert.equal((await json<OrderDetail>('/orders/' + beforeRate.id, 200, { cookie: retailer.cookie })).price_cents, 6000)
  assert.equal(calculatePrice(snapshotRate(defaultRates.room, today), 3), 7000)
})

test('invites are single-use, account revocation terminates sessions, and cross-origin writes are denied', async () => {
  const admin = await signIn(demoAccounts[0].email)
  const email = 'new-driver@delivery.example'
  const form = { name: 'Driver two', email, role: 'driver', organization_id: null }
  await request('/invitations', 403, { method: 'POST', cookie: admin.cookie, body: form, requestOrigin: 'https://unrelated.example' })
  const { token } = await json<{ token: string }>('/invitations', 200, { method: 'POST', cookie: admin.cookie, body: form })
  const redeem = { method: 'POST', body: { token, password: 'FictionalPass2026!' } }
  await request('/invitations/redeem', 201, redeem)
  await request('/invitations/redeem', 400, redeem)
  const user = await signIn(email, redeem.body.password)
  assert.deepEqual(await json('/routes', 200, { cookie: user.cookie }), [])
  await request('/accounts/' + user.account.id, 200, { method: 'PATCH', cookie: admin.cookie, body: { active: false } })
  await request('/session', 401, { cookie: user.cookie })
  await assert.rejects(seedAccounts(db, false, { email: 'owner@delivery.example', password: 'FictionalPass2026!' }), /separate DATA_DIR/)
})
