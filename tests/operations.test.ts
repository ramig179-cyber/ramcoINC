import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import QRCode from 'qrcode'
import { readSheet } from 'read-excel-file/node'
import { demoAccounts, demoPassword } from '../shared/config.ts'
import type { Account, DispatchOptions, OrderDetail, OrderInput, Route } from '../shared/domain.ts'
import { frenchImportColumns, importColumns } from '../shared/import-format.ts'
import type { ImportPreview, ImportSummary } from '../shared/import-format.ts'
import type { InventoryPiece, Location, Movement, OrderOperations, ReturnRequest, TrackingStatus } from '../shared/operations.ts'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase, rows, withActor } from '../server/db.ts'
import type { Database } from '../server/db.ts'
import { importWorkbook } from '../server/import-template.ts'

type Session = { cookie: string; account: Account }
const sample: OrderInput = {
  recipient: 'Ari Test', street: '101 rue Exemple', unit: '3', city: 'Montréal', postal_code: 'H2T 2S8',
  phone: '514-555-0120', email: 'recipient@example.test', pickup: 'Demo showroom', service: 'room', description: 'Table',
  billable_pieces: 2, delivery_date: null, window: '10:00–13:00', instructions: 'Rear door', handling: '', external_reference: '',
}
let db: Database
let server: ReturnType<typeof createServer>
let url: string
let admin: Session
let retailer: Session
let otherRetailer: Session
let driver: Session
let warehouse: Session
let options: DispatchOptions

async function request(path: string, expected: number, session?: Session, data?: unknown, method = data === undefined ? 'GET' : 'POST') {
  const response = await fetch(url + '/api' + path, {
    method,
    headers: {
      ...(session ? { Cookie: session.cookie } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json', Origin: url }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  if (response.status !== expected) assert.fail(path + ' returned ' + response.status + ' instead of ' + expected + ' ' + await response.text())
  return response
}

async function json<T>(path: string, expected: number, session?: Session, data?: unknown, method?: string): Promise<T> {
  return (await request(path, expected, session, data, method)).json()
}

async function login(email: string, password = demoPassword): Promise<Session> {
  const response = await request('/login', 200, undefined, { email, password })
  return { cookie: response.headers.get('set-cookie')!.split(';')[0], account: await response.json() }
}

before(async () => {
  db = await openDatabase()
  await seedAccounts(db, true)
  server = createServer(createApp(db))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  ;[admin, retailer, otherRetailer, driver, warehouse] = await Promise.all(demoAccounts.map(item => login(item.email)))
  options = await json('/dispatch-options', 200, admin)
})

after(async () => {
  if (server?.listening) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  await db?.close()
})

function order(form: Partial<OrderInput> = {}, actor = retailer) {
  return json<OrderDetail>('/orders', 200, actor, { request_id: randomUUID(), order: { ...sample, ...form } })
}
async function route(date: string, deliveries: OrderDetail[]) {
  const { id } = await json<{ id: string }>('/routes', 200, admin, {
    name: 'Fictional route ' + date, service_date: date, vehicle_id: options.vehicles[0].id, driver_id: options.drivers[0].id,
  })
  const path = '/routes/' + id
  for (const delivery of deliveries) await request(path + '/stops', 200, admin, { order_id: delivery.id })
  await request(path + '/publish', 200, admin, {})
  return { id, path }
}
function movement(mode: string, code: string, extra: Record<string, unknown> = {}) {
  return { operation_id: randomUUID(), mode, code, location_id: null, route_id: null, reason: '', ...extra }
}
function scan(mode: string, code: string) {
  return { mode, code, operation_id: randomUUID() }
}

test('warehouse custody, replays, dispatch, private proof, customer tracking and linked exchange', async () => {
  const delivery = await order({ fulfillment_path: 'warehouse', external_reference: 'WAREHOUSE-LIFECYCLE' })
  const [first, second] = delivery.packages
  const scheduled = await route('2031-09-08', [delivery])
  const unrelated = await route('2031-09-09', [await order({}, otherRetailer)])
  const stop = scheduled.path + '/stops/' + delivery.id
  const ordersPath = '/orders/' + delivery.id
  const sessionsBefore = await json<InventoryPiece[]>('/warehouse?filter=incoming&q=Ari', 200, warehouse)
  assert.ok(sessionsBefore.some(item => item.id === first.id))
  await request('/warehouse', 403, retailer)
  await request('/warehouse/lookups', 403, driver)
  await request(ordersPath + '/operations', 404, otherRetailer)
  const { id: location } = await json<Location>('/warehouse/locations', 200, admin, { code: 'a-01', name: 'Fictional shelf A' })
  const secondLocation = await json<Location>('/warehouse/locations', 200, admin, { code: 'b-02', name: 'Fictional shelf B' })
  await request('/warehouse/movements', 409, warehouse, movement('load', first.scan_code, { route_id: scheduled.id }))
  await request(scheduled.path + '/start', 409, driver, {})
  const receive = movement('receive', first.scan_code)
  assert.equal((await json<{ piece: InventoryPiece }>('/warehouse/movements', 200, warehouse, receive)).piece.status, 'received')
  await request('/warehouse/movements', 200, warehouse, movement('putaway', first.reference, { location_id: location }))
  const transfer = movement('transfer', first.scan_code, { location_id: secondLocation.id })
  await request('/warehouse/movements', 200, warehouse, transfer)
  assert.equal((await json<{ already_done: boolean }>('/warehouse/movements', 200, warehouse, receive)).already_done, true)
  assert.equal((await json<{ already_done: boolean }>('/warehouse/movements', 200, warehouse, transfer)).already_done, true)
  const storage = await json<InventoryPiece[]>('/warehouse?filter=storage&q=Maison', 200, warehouse)
  assert.equal(storage.find(piece => piece.id === first.id)?.location, 'B-02')
  await request('/warehouse/movements', 404, warehouse, movement('load', first.scan_code, { route_id: unrelated.id }))
  await request('/warehouse/movements', 200, warehouse, movement('receive', second.scan_code))
  for (const piece of delivery.packages) await request('/warehouse/movements', 200, warehouse, movement('load', piece.scan_code, { route_id: scheduled.id }))
  const history = await json<Movement[]>('/warehouse/packages/' + first.id + '/movements', 200, warehouse)
  assert.deepEqual(history.map(entry => entry.kind), ['scan_load', 'warehouse_transfer', 'warehouse_putaway', 'warehouse_receive'])
  assert.ok(history.every(entry => entry.actor === warehouse.account.name))
  await request(scheduled.path + '/start', 200, driver, {})
  const { token: invite } = await json<{ token: string }>('/invitations', 200, admin,
    { email: 'other-driver@example.test', name: 'Other fictional driver', role: 'driver', organization_id: null })
  await request('/invitations/redeem', 201, undefined, { token: invite, password: demoPassword })
  const secondDriver = await login('other-driver@example.test')
  await request(scheduled.path + '/scan/preview', 404, secondDriver, { code: first.scan_code })
  const attempt = { operation_id: randomUUID(), outcome: 'delivered', reason_code: null, photo: null,
    signature: await QRCode.toDataURL('Fictional signed sample'), signer: 'Ari Test', proof_unavailable: 'Photo unavailable in API test' }
  await request(stop + '/attempt', 409, driver, attempt)
  const { id: charge } = await json<{ id: string }>(stop + '/charge', 200, driver,
    { operation_id: randomUUID(), kind: 'stairs', notes: 'Fictional two flights', quantity: 2 })
  assert.equal((await json<OrderOperations>(ordersPath + '/operations', 200, retailer)).charges.length, 0)
  await request('/charges/' + charge, 403, driver, { approved: true, amount_cents: 500, reason: 'Pending review' }, 'PATCH')
  await request('/charges/' + charge, 200, admin, { approved: true, amount_cents: 1000, reason: 'Reviewed for test' }, 'PATCH')
  for (const piece of delivery.packages) {
    const verified = { ...scan('deliver', piece.scan_code), queue_actor: driver.account.id }
    await request(scheduled.path + '/scan', 200, driver, verified)
    assert.equal((await json<{ already_done: boolean }>(scheduled.path + '/scan', 200, driver, verified)).already_done, true)
  }
  const out = await json<OrderDetail>(ordersPath, 200, retailer)
  assert.equal(out.status, 'out_for_delivery')
  const completed = await json<{ id: string }>(stop + '/attempt', 200, driver, attempt)
  assert.equal((await json<{ id: string; already_done: boolean }>(stop + '/attempt', 200, driver, attempt)).id, completed.id)
  const profile = await json<OrderOperations>(ordersPath + '/operations', 200, retailer)
  assert.equal(profile.attempts.length, 1)
  assert.equal(profile.charges[0].amount_cents, 1000)
  assert.equal((await json<Route[]>('/routes', 200, driver)).find(item => item.id === scheduled.id)?.status, 'completed')
  const proof = profile.attempts[0].files[0].id
  const file = await request('/proofs/' + proof, 200, retailer)
  assert.equal(file.headers.get('cache-control'), 'private, no-store')
  assert.equal(file.headers.get('content-type'), 'image/png')
  assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString('hex'), '89504e47')
  await request('/proofs/' + proof, 404, otherRetailer)
  await request('/proofs/' + proof, 404, secondDriver)
  assert.deepEqual(await withActor(db, otherRetailer.account, tx => rows(tx, 'SELECT id FROM proof_files WHERE id = $1', [proof])), [])
  await request(ordersPath + '/tracking', 404, otherRetailer, {})
  const { token } = await json<{ token: string }>(ordersPath + '/tracking', 200, retailer, {})
  const publicResult = await json<TrackingStatus>('/tracking/lookup', 200, undefined, { token })
  assert.equal(publicResult.status, 'delivered')
  assert.equal(publicResult.date, '2031-09-08')
  assert.equal(publicResult.window, sample.window)
  assert.deepEqual(Object.keys(publicResult).sort(), ['date', 'events', 'reference', 'status', 'updated_at', 'window'])
  const outbox = await rows<{ state: string }>(db, 'SELECT state FROM notification_outbox WHERE order_id = $1', [delivery.id])
  assert.ok(outbox.length >= 4 && outbox.every(item => item.state === 'held'))
  await request(ordersPath + '/tracking', 200, retailer, {}, 'DELETE')
  await request('/tracking/lookup', 404, undefined, { token })
  const { id: requestId } = await json<{ id: string }>(ordersPath + '/returns', 200, retailer,
    { operation_id: randomUUID(), kind: 'exchange', packages: [first.id], reason: 'Fictional replacement request' })
  await request(ordersPath + '/returns', 409, retailer, { operation_id: randomUUID(), kind: 'return', packages: [first.id], reason: 'Duplicate request' })
  await request('/warehouse/movements', 409, warehouse, movement('receive_return', first.scan_code))
  await request('/returns/' + requestId, 403, retailer, { approved: true, reason: 'Not authorized' }, 'PATCH')
  const replacement = await json<{ replacement_order_id: string }>('/returns/' + requestId, 200, admin,
    { approved: true, reason: 'Approved fictional replacement' }, 'PATCH')
  const newOrder = await json<OrderDetail>('/orders/' + replacement.replacement_order_id, 200, retailer)
  assert.notEqual(newOrder.packages[0].scan_code, first.scan_code)
  await request('/orders/' + newOrder.id, 404, otherRetailer)
  const returned = movement('receive_return', first.scan_code)
  await request('/warehouse/movements', 200, warehouse, returned)
  assert.equal((await json<{ already_done: boolean }>('/warehouse/movements', 200, warehouse, returned)).already_done, true)
  assert.equal((await json<ReturnRequest[]>('/returns', 200, retailer))[0].status, 'received')
  assert.deepEqual(await json('/returns', 200, otherRetailer), [])
})

test('failed and partial stops record exceptions, and admin override is audited', async () => {
  const failure = await order({ billable_pieces: 1, external_reference: 'FAILED-ONE' })
  const partial = await order({ fulfillment_path: 'warehouse', external_reference: 'PARTIAL-TWO' })
  const run = await route('2031-09-11', [failure, partial])
  await request(run.path + '/scan', 200, driver, scan('load', failure.packages[0].reference))
  await request('/warehouse/movements', 200, warehouse, movement('receive', partial.packages[0].scan_code))
  await request('/warehouse/movements', 200, warehouse, movement('load', partial.packages[0].scan_code, { route_id: run.id }))
  await request('/warehouse/movements', 200, warehouse, movement('missing', partial.packages[1].scan_code, { reason: 'Fictional missing item' }))
  await request(run.path + '/start', 409, driver, {})
  await request(run.path + '/release', 403, driver, { reason: 'Cannot authorize' })
  await request(run.path + '/release', 400, admin, { reason: '' })
  await request(run.path + '/release', 200, admin, { reason: 'Leave missing test piece for reconciliation' })
  await request(run.path + '/scan', 200, driver, scan('deliver', partial.packages[0].scan_code))
  for (const [delivery, outcome, reason] of [[failure, 'failed', 'customer_unavailable'], [partial, 'partial', 'missing']] as const) {
    await request(run.path + '/stops/' + delivery.id + '/attempt', 200, driver,
      { operation_id: randomUUID(), outcome, reason_code: reason, photo: null, signature: null, notes: 'Fictional result' })
    const result = await json<OrderOperations>('/orders/' + delivery.id + '/operations', 200, retailer)
    assert.equal(result.attempts[0].outcome, outcome)
    assert.ok(result.exceptions.some(exception => exception.code === reason))
  }
  const audited = await json<OrderDetail>('/orders/' + partial.id, 200, admin)
  assert.ok(audited.events.some(event => event.kind === 'route_load_override' && event.actor === admin.account.name))
  await request('/orders/' + failure.id + '/status', 400, admin, { status: 'out_for_delivery', reason: '' }, 'PATCH')
  await request('/orders/' + failure.id + '/status', 200, admin, { status: 'out_for_delivery', reason: 'A retry was authorized' }, 'PATCH')
  const retried = await json<OrderDetail>('/orders/' + failure.id, 200, admin)
  assert.ok(retried.events.some(event => event.kind === 'status_corrected' && event.details.reason === 'A retry was authorized'))
})

test('Excel preview validates rows, scopes duplicate detection and confirms once', async () => {
  const row = ['IMPORT-123', 'Léo Fiction', '514-555-0130', '', '25 rue Exemple', '', 'Montréal',
    'H2T 2S8', 'Demo showroom', 'Au seuil', 'Table', '3', '', '13:00–16:00', '', '', 'entrepôt']
  const workbook = importWorkbook([importColumns, row, row, [...row.slice(0, 7), 'wrong', ...row.slice(8)]])
  const worksheet = await readSheet(Buffer.from(workbook), 1)
  const preview = await json<ImportPreview>('/imports/preview', 200, retailer, { rows: worksheet, organization_id: otherRetailer.account.organization_id })
  assert.equal(preview.entries.length, 3)
  assert.equal(preview.entries[0].service, 'doorstep')
  assert.deepEqual(preview.entries[1].issues, ['import_duplicate'])
  assert.ok(preview.entries[2].issues.includes('postal_code'))
  await request('/imports/' + preview.id + '/confirm', 404, otherRetailer, {})
  const confirmed = await json<ImportSummary>('/imports/' + preview.id + '/confirm', 200, retailer, {})
  assert.equal(confirmed.created.length, 1)
  assert.equal(confirmed.skipped.length, 2)
  assert.deepEqual(await json('/imports/' + preview.id + '/confirm', 200, retailer, {}), confirmed)
  const imported = await json<OrderDetail>('/orders/' + confirmed.created[0].id, 200, retailer)
  assert.equal(imported.organization_id, retailer.account.organization_id)
  assert.equal(imported.packages.length, 3)
  assert.equal(imported.fulfillment_path, 'warehouse')
  assert.equal(imported.price_cents, 5500)
  const again = await json<ImportPreview>('/imports/preview', 200, retailer, { rows: [importColumns, row] })
  assert.deepEqual(again.entries[0].issues, ['import_duplicate'])
  const template = await request('/imports/template.xlsx', 200, retailer)
  assert.deepEqual((await readSheet(Buffer.from(await template.arrayBuffer()), 1))[0], importColumns)
  const frenchTemplate = await request('/imports/template.xlsx?lang=fr', 200, retailer)
  assert.deepEqual((await readSheet(Buffer.from(await frenchTemplate.arrayBuffer()), 1))[0], frenchImportColumns)
})

test('live updates are tenant-scoped and reject stale workspace accounts', { timeout: 12_000 }, async () => {
  const stale = await fetch(url + '/api/orders', {
    headers: { Cookie: otherRetailer.cookie, 'X-Delivery-Account': retailer.account.id },
  })
  assert.equal(stale.status, 401)
  await request('/orders/events?account=' + retailer.account.id, 401, otherRetailer)
  const response = await request('/orders/events?account=' + retailer.account.id, 200, retailer)
  const reader = response.body!.getReader()
  try {
    const decode = new TextDecoder()
    assert.match(decode.decode((await reader.read()).value), /event: orders/)
    await order({ external_reference: 'OTHER-LIVE-EVENT' }, otherRetailer)
    assert.match(decode.decode((await reader.read()).value), /^: heartbeat/)
    await order({ external_reference: 'OWN-LIVE-EVENT' }, retailer)
    assert.match(decode.decode((await reader.read()).value), /event: orders/)
  } finally { await reader.cancel() }
})
