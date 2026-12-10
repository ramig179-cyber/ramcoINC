import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import type { DeliveryProfile, RoutePlan, RoutePlanInput, VehicleProfile, WarehouseSite } from '../shared/automation.ts'
import { demoAccounts, demoPassword, localDate } from '../shared/config.ts'
import type { Account, OrderDetail, OrderInput } from '../shared/domain.ts'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase, one, rows, withActor } from '../server/db.ts'
import type { Database } from '../server/db.ts'
import { processNotifications } from '../server/notifications.ts'
import type { NotificationMessage } from '../server/notifications.ts'
import { mainWarehouse } from '../server/warehouse.ts'

type Session = { account: Account; cookie: string }
const sample: OrderInput = { recipient: 'Fictional dispatch customer', phone: '514-555-0199', email: 'dispatch@example.test',
  street: '7 rue Exemple', unit: '', city: 'Montréal', postal_code: 'H2T 2S8', pickup: 'Fictional showroom', delivery_date: null,
  window: '09:00–17:00', service: 'doorstep', description: 'Fictional packaged furniture', billable_pieces: 2,
  instructions: 'Use the fictional front entrance.', external_reference: '', handling: '', fulfillment_path: 'direct' }
const capacity: VehicleProfile = { type: 'Box truck', pieces: 70, weight_kg: 3500, volume_m3: 45, length_cm: 650, width_cm: 230,
  height_cm: 245, merchandise: ['standard','fragile'], max_minutes: 600 }
const coordinates = { lat: 45.515, lng: -73.602 }
const today = localDate()
const date = (offset: number) => localDate(new Date(Date.now() + offset * 86_400_000))
let db: Database
let server: ReturnType<typeof createServer>
let origin: string
let admin: Session, retailer: Session, other: Session, driver: Session, warehouse: Session

async function request<T = Record<string, unknown>>(path: string, code: number, session?: Session, method = 'GET', form?: unknown,
  headers: Record<string,string> = {}, raw?: string): Promise<T> {
  const body = raw ?? (form === undefined ? undefined : JSON.stringify(form))
  const response = await fetch(origin + '/api' + path, { method, headers: {
    ...(session ? { Cookie: session.cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers,
  }, body })
  const json = await response.json()
  assert.equal(response.status, code, path + ' ' + JSON.stringify(json))
  return json
}
async function login(email: string): Promise<Session> {
  const response = await fetch(origin + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: demoPassword }) })
  assert.equal(response.status, 200)
  return { account: await response.json(), cookie: response.headers.get('set-cookie')!.split(';')[0] }
}
async function addDriver(name: string) {
  const email = name + '@example.test'
  const { token } = await request<{ token: string }>('/invitations', 200, admin, 'POST', {
    name: 'Fictional driver ' + name, email, role: 'driver', organization_id: null })
  await request('/invitations/redeem', 201, undefined, 'POST', { token, password: demoPassword })
  return login(email)
}
const truck = async (name: string) => (await request<{ id: string }>('/vehicles', 200, admin, 'POST', { name })).id
const route = async (name: string, vehicleId: string, member: Session, day: string) =>
  (await request<{ id: string }>('/routes', 200, admin, 'POST', { name, vehicle_id: vehicleId, driver_id: member.account.id, service_date: day })).id
const order = (session: Session, values: Partial<OrderInput> = {}) =>
  request<OrderDetail>('/orders', 200, session, 'POST', { request_id: randomUUID(), order: { ...sample, ...values } })
const planning = (delivery: OrderDetail, pieces: number, values: Partial<DeliveryProfile> = {}) =>
  request('/planning/orders/' + delivery.id, 200, admin, 'PUT', {
    point: coordinates, pickup_point: { lat: 45.52, lng: -73.615 }, warehouse_id: null, merchandise: 'standard',
    service_minutes: 12, pickup_minutes: 8, window_start: null, window_end: null, ...values,
    packages: [{ quantity: pieces, length_cm: 70, width_cm: 50, height_cm: 40, weight_kg: 18 }],
  })
const scan = (session: Session, routeId: string, code: string, mode: string, operation = randomUUID(), status = 200) =>
  request<{ already_done: boolean }>(`/routes/${routeId}/scan`, status, session, 'POST', { code, mode, operation_id: operation })

before(async () => {
  db = await openDatabase()
  await seedAccounts(db, true)
  server = createServer(createApp(db))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0,'127.0.0.1',resolve) })
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  ;[admin, retailer, other, driver, warehouse] = await Promise.all(demoAccounts.map(item => login(item.email)))
})
after(async () => {
  if (server?.listening) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())) }
  await db?.close()
})

test('geographic route groups consolidate retailers and enforce capacity, schedule and dispatcher review', async () => {
  await request('/planning/warehouses/' + mainWarehouse, 200, admin, 'PUT', { name: 'Fictional main warehouse', point: coordinates })
  await request('/planning/zones', 200, admin, 'POST', { name: 'Fictional central district', prefixes: ['H2T'], point: coordinates, warehouse_id: mainWarehouse })
  await request('/planning/zones', 409, admin, 'POST', { name: 'Overlap', prefixes: ['H2T'], point: coordinates, warehouse_id: null })
  const vehicle = await truck('Fictional route truck')
  await request('/planning/vehicles/' + vehicle, 200, admin, 'PUT', { ...capacity, pieces: 3 })
  assert.equal((await withActor(db, driver.account, tx => tx.query("UPDATE vehicles SET planning='{}' WHERE id=$1", [vehicle]))).affectedRows, 0)
  const run = await route('Fictional planned route', vehicle, driver, today)
  const a = await order(retailer)
  const b = await order(other)
  await planning(a, 2, { point: null })
  await planning(b, 2, { window_start: '15:00', window_end: '16:00' })
  const groups = await request<{ orders: { id: string; organization: string }[] }[]>('/planning/groups?date=' + today, 200, admin)
  assert.equal(new Set(groups[0].orders.map(item => item.organization)).size, 2)
  await request('/planning/groups?date=' + today, 403, retailer)
  const form: RoutePlanInput = { service_date: today, departure: '16:10', order_ids: [a.id,b.id], warehouse_id: mainWarehouse,
    include_unassigned: false, optimize: true }
  const path = '/routes/' + run + '/plan'
  const overloaded = await request<RoutePlan>(path, 200, admin, 'POST', form)
  assert.ok(overloaded.warnings.includes('truck_overload') && overloaded.warnings.includes('time_conflict'))
  await request(path + '/approve', 409, admin, 'POST', { ...form, review_token: overloaded.review_token })
  await request('/planning/vehicles/' + vehicle, 200, admin, 'PUT', capacity)
  form.departure = '12:00'
  const preview = await request<RoutePlan>(path, 200, admin, 'POST', form)
  assert.equal(preview.mode, 'approximate')
  assert.ok(preview.distance_km && preview.minutes)
  assert.equal(preview.revenue_cents, 10_000)
  assert.equal(preview.stops.filter(stop => stop.kind === 'pickup').length, 1)
  assert.ok(preview.warnings.includes('approximate_coordinates'))
  assert.equal((await rows(db, 'SELECT id FROM route_stops WHERE route_id=$1', [run])).length, 0)
  await request(path + '/approve', 403, driver, 'POST', { ...form, review_token: preview.review_token })
  await request(path + '/approve', 409, admin, 'POST', { ...form, review_token: '0'.repeat(64) })
  await request(path + '/approve', 200, admin, 'POST', { ...form, review_token: preview.review_token })
  assert.equal((await one<{ status: string }>(db, 'SELECT status FROM routes WHERE id=$1', [run])).status, 'draft')
  await planning(a, 2)
  await request('/routes/' + run + '/publish', 409, admin, 'POST', {})
  const reviewed = await request<RoutePlan>(path, 200, admin, 'POST', form)
  await request(path + '/approve', 200, admin, 'POST', { ...form, review_token: reviewed.review_token })
  await request('/routes/' + run + '/publish', 200, admin, 'POST', {})
})

test('GPS is scoped to a working route and only its next customer receives an approximate ETA', async () => {
  const v = await truck('Fictional GPS truck')
  const routeId = await route('Location test', v, driver, date(1))
  const otherDriver = await addDriver('gps-other')
  const a = await order(retailer, { billable_pieces: 1 })
  const b = await order(other, { billable_pieces: 1 })
  const location = { lat: 45.51, lng: -73.59, accuracy: 25 }
  const path = '/routes/' + routeId
  await planning(a, 1)
  await planning(b, 1)
  const track = async (orderId: string, session: Session) => (await request<{ token: string }>('/orders/' + orderId + '/tracking', 200, session, 'POST', {})).token
  const first = await track(a.id, retailer)
  const second = await track(b.id, other)
  for (const item of [a,b]) await request(path + '/stops', 200, admin, 'POST', { order_id: item.id })
  await request(path + '/location', 404, driver, 'POST', location)
  await request(path + '/publish', 200, admin, 'POST', {})
  await request('/tracking/respond', 409, undefined, 'POST', { token: first, response: { kind: 'confirm', date: today } })
  await Promise.all(Array.from({ length: 2 }, () => request('/tracking/respond', 200, undefined, 'POST', {
    token: first, response: { kind: 'reschedule', date: date(1), requested_date: date(2) },
  })))
  assert.equal((await rows(db, 'SELECT id FROM delivery_responses WHERE order_id=$1',[a.id])).length, 1)
  for (const item of [a,b]) await scan(driver, routeId, item.packages[0].scan_code, 'load')
  await request(path + '/start', 200, driver, 'POST', {})
  await request(path + '/location', 404, otherDriver, 'POST', location)
  await request('/gps/active', 403, retailer)
  await request(path + '/location', 200, driver, 'POST', location)
  const read = (token: string) => request('/tracking/lookup', 200, undefined, 'POST', { token })
  const mine = await read(first)
  assert.equal(mine.eta_mode, 'approximate')
  assert.deepEqual(Object.keys(mine).sort(), ['date','eta_at','eta_mode','events','reference','status','updated_at','window'])
  assert.equal((await read(second)).eta_at, undefined)
  assert.equal((await request<{ accuracy: number }[]>('/gps/active', 200, admin))[0].accuracy, 25)
  const exception = { operation_id: randomUUID(), code: 'delayed', notes: 'Fictional delayed delivery report' }
  const report = path + '/stops/' + a.id + '/exception'
  await request(report, 200, driver, 'POST', exception)
  assert.equal((await request(report, 200, driver, 'POST', exception)).already_done, true)
  await request(report, 409, driver, 'POST', { ...exception, notes: 'Different fictional report' })
  for (const item of [a,b]) {
    await scan(driver, routeId, item.packages[0].scan_code, 'deliver')
    const attempt = { operation_id: randomUUID(), outcome: 'delivered', reason_code: null, signature: null, proof_unavailable: 'Fictional proof waiver' }
    const url = path + '/stops/' + item.id + '/attempt'
    await request(url, 200, driver, 'POST', attempt)
    assert.equal((await request(url, 200, driver, 'POST', attempt)).already_done, true)
  }
  assert.deepEqual(await request('/gps/active', 200, admin), [])
  assert.equal((await read(first)).eta_at, undefined)
  assert.deepEqual(await rows(db,'SELECT route_id FROM route_locations WHERE route_id=$1',[routeId]),[])
  await request(path + '/location', 404, driver, 'POST', location)
})

test('notification preferences, language, recipient controls, retry and duplicate protection', async () => {
  const id = retailer.account.organization_id!
  const path = '/automation/notifications/' + id + '/preferences'
  await request(path, 404, other)
  await request(path, 200, admin, 'PUT', { channels: ['sms','email'], events: ['confirmation'],
    language: 'fr', simulate_failures: 1 })
  await request('/automation/templates', 400, admin, 'PUT', { kind: 'confirmation', channel: 'email', language: 'fr', subject: 'Planifié', body: 'Sans lien' })
  await request('/automation/templates', 200, admin, 'PUT', { kind: 'confirmation', channel: 'email', language: 'fr',
    subject: 'Commande {{reference}}', body: 'Suivre {{tracking_url}}' })
  await processNotifications(db, origin)
  const delivery = await order(retailer)
  await processNotifications(db, origin)
  assert.equal((await rows(db,"SELECT id FROM notification_deliveries WHERE order_id=$1 AND state='retry'",[delivery.id])).length, 2)
  await db.query('UPDATE notification_deliveries SET next_at=now() WHERE order_id=$1', [delivery.id])
  const sent: NotificationMessage[] = []
  await processNotifications(db, origin, { async send(message) { sent.push(message); return 'sent' } })
  await processNotifications(db, origin)
  assert.equal(sent.length, 2)
  const message = sent.find(item => item.channel === 'email')!
  assert.equal(message.subject, 'Commande ' + delivery.reference)
  const link = message.body.split(' ').at(-1)!
  assert.equal((await request('/tracking/lookup', 200, undefined, 'POST', { token: new URL(link).hash.slice(1) })).reference, delivery.reference)
  assert.equal((await rows(db,'SELECT id FROM notification_deliveries WHERE order_id=$1',[delivery.id])).length, 2)
  assert.equal((await rows(db,`SELECT a.id FROM notification_attempts a JOIN notification_deliveries n ON n.id=a.delivery_id
    WHERE n.order_id=$1`,[delivery.id])).length, 4)
  await request('/automation/history', 403, retailer)
})

test('Shopify and WooCommerce verify raw signatures, apply mappings and isolate imported orders', async () => {
  for (const provider of ['shopify','woocommerce']) {
    const shopify = provider === 'shopify'
    const { id, signing_secret } = await request<{ id: string; signing_secret: string }>('/integrations/stores', 200, retailer, 'POST',
      { name: 'Fictional ' + provider, provider, profile: { source: 'store.example.test', pickup: 'Fictional store',
        products: { 'SKU-1': 'white_glove' }, shipping: { 'room-truck': 'room' }, fulfillment_path: 'direct' } })
    const target = '/sandbox/stores/' + provider + '/' + id
    const shipping = { first_name: 'Fictional', last_name: 'Customer', city: 'Montréal', country: 'CA', phone: '514-555-0100' }
    const raw = JSON.stringify({
      id: 'fictional-1', line_items: [{ name: 'Fictional sofa', sku: 'SKU-1', quantity: 3 }],
      ...(shopify ? { shipping_address: { ...shipping, province_code: 'QC', zip: 'H2T 2S8', address1: '8 rue Exemple' },
        shipping_lines: [{ code: 'room-truck' }], note: 'Fictional shipping note' } :
        { shipping: { ...shipping, state: 'QC', postcode: 'H2T 2S8', address_1: '8 rue Exemple' }, customer_note: 'Fictional shipping note' }),
    })
    const sigHeader = shopify ? 'X-Shopify-Hmac-SHA256' : 'X-WC-Webhook-Signature'
    const receiptHeader = shopify ? 'X-Shopify-Webhook-Id' : 'X-WC-Webhook-Delivery-Id'
    const signed = { [sigHeader]: createHmac('sha256', signing_secret).update(raw).digest('base64'), [receiptHeader]: randomUUID(),
      ...(shopify ? { 'X-Shopify-Shop-Domain': 'store.example.test', 'X-Shopify-Topic': 'orders/create' } :
        { 'X-WC-Webhook-Source': 'https://store.example.test', 'X-WC-Webhook-Topic': 'order.created' }) }
    await request(target, 403, undefined, 'POST', undefined, signed, raw + ' ')
    const imported = await request<{ result: string; order_id: string }>(target, 200, undefined, 'POST', undefined, signed, raw)
    assert.equal(imported.result, 'imported')
    assert.equal((await request(target, 200, undefined, 'POST', undefined, { ...signed,[receiptHeader]: randomUUID() }, raw)).result, 'duplicate')
    const visible = await request<OrderDetail>('/orders/' + imported.order_id, 200, retailer)
    assert.equal(visible.service, shopify ? 'room' : 'white_glove')
    assert.equal(visible.packages.length, 3)
    assert.equal(visible.instructions, 'Fictional shipping note')
    await request('/orders/' + imported.order_id, 404, other)
    await request('/integrations/stores/' + id, 404, other, 'DELETE', {})
    await request('/integrations/stores/' + id, 200, retailer, 'DELETE', {})
    await request(target, 403, undefined, 'POST', undefined, signed, raw)
  }
})

test('warehouse sites share custody history while preserving package identifiers', async () => {
  const site = await request<WarehouseSite>('/planning/warehouses', 200, admin, 'POST', { name: 'Fictional second warehouse', point: coordinates })
  const location = await request<{ id: string }>('/warehouse/locations', 200, admin, 'POST',
    { name: 'Fictional storage', code: 'A-01', warehouse_id: site.id })
  const destination = await request<{ id: string }>('/warehouse/locations', 200, admin, 'POST',
    { name: 'Fictional storage', code: 'A-01', warehouse_id: mainWarehouse })
  const delivery = await order(retailer, { fulfillment_path: 'warehouse' })
  await planning(delivery, 2, { warehouse_id: site.id, pickup_point: null })
  const packageOne = delivery.packages[0]
  const move = (mode: string, extras: Record<string, unknown>) => request('/warehouse/movements', 200, warehouse, 'POST',
    { mode, code: packageOne.scan_code, operation_id: randomUUID(), location_id: null, route_id: null, ...extras })
  await move('receive', { warehouse_id: site.id })
  await move('putaway', { location_id: location.id })
  await move('transfer', { location_id: destination.id })
  const inventory = await request<{ id: string }[]>('/warehouse?filter=storage&warehouse=' + mainWarehouse, 200, warehouse)
  assert.ok(inventory.some(item => item.id === packageOne.id))
  const source = await request<{ id: string }[]>('/warehouse?filter=storage&warehouse=' + site.id, 200, warehouse)
  assert.ok(!source.some(item => item.id === packageOne.id))
  assert.equal((await request<unknown[]>('/warehouse/packages/' + packageOne.id + '/movements', 200, warehouse)).length, 3)
})

test('performance pilot handles five active routes, 60 deliveries and 210 packages', { timeout: 120_000 }, async t => {
  const serviceDate = date(5)
  const fleet = await Promise.all(Array.from({ length: 5 }, async (_, index) => {
    const operator = await addDriver('perf-m4-' + index)
    const vehicle = await truck('Fictional performance truck ' + index)
    await request('/planning/vehicles/' + vehicle, 200, admin, 'PUT', capacity)
    const id = await route('Fictional performance route ' + index, vehicle, operator, serviceDate)
    const deliveries = []
    for (let index = 0; index < 12; index++) {
      const pieces = 2 + index % 4
      const delivery = await order(index % 2 ? retailer : other, { billable_pieces: pieces, delivery_date: serviceDate,
        external_reference: 'Fictional load ' + index, window: '08:00–18:00' })
      await planning(delivery, pieces, { point: { lat: coordinates.lat + index * .001, lng: coordinates.lng + index * .001 } })
      deliveries.push(delivery)
    }
    return { id, operator, vehicle, deliveries }
  }))
  const start = performance.now()
  const previews = await Promise.all(fleet.map(item => {
    const input: RoutePlanInput = { service_date: serviceDate, order_ids: item.deliveries.map(order => order.id), optimize: true,
      departure: '08:00', warehouse_id: mainWarehouse, include_unassigned: false }
    return request<RoutePlan>('/routes/' + item.id + '/plan', 200, admin, 'POST', input).then(plan => ({ ...item, plan, input }))
  }))
  const planningMs = performance.now() - start
  await Promise.all(previews.map(async item => {
    assert.equal(item.plan.order_ids.length, 12)
    const path = '/routes/' + item.id
    await request(path + '/plan/approve', 200, admin, 'POST', { ...item.input, review_token: item.plan.review_token })
    await request(path + '/publish', 200, admin, 'POST', {})
    for (const delivery of item.deliveries) for (const piece of delivery.packages) await scan(item.operator, item.id, piece.scan_code, 'load')
    await request(path + '/start', 200, item.operator, 'POST', {})
  }))
  const activationMs = performance.now() - start - planningMs
  const polling = performance.now()
  const [views,retailerViews] = await Promise.all([
    Promise.all(fleet.map(item => request<{ id: string; status: string; stops: { loaded: number }[] }[]>('/routes', 200, item.operator))),
    Promise.all([retailer,other].map(session=>request<OrderDetail[]>('/orders',200,session))),
  ])
  for (const [index,tenant] of [retailer,other].entries()) {
    assert.ok(retailerViews[index].every(order=>order.organization_id===tenant.account.organization_id))
    assert.equal(retailerViews[index].filter(order=>order.delivery_date===serviceDate).length,30)
  }
  let total = 0
  for (const [index, view] of views.entries()) {
    const active = view.find(item => item.id === fleet[index].id)!
    assert.equal(active.status,'in_progress')
    assert.equal(active.stops.length,12)
    total += active.stops.reduce((total, stop) => total + stop.loaded, 0)
  }
  assert.equal(total, 210)
  const pollingMs = performance.now() - polling
  const otherRoutes = await Promise.all(Array.from({ length: 45 }, (_, index) =>
    route('Fictional future draft ' + index, fleet[0].vehicle, fleet[0].operator, date(index + 10))))
  const routeListStart = performance.now()
  const adminList = await request<{ id: string }[]>('/routes', 200, admin)
  const adminIds = new Set(adminList.map(item => item.id))
  assert.ok([...otherRoutes, ...fleet.map(item => item.id)].every(id => adminIds.has(id)))
  t.diagnostic('Five concurrent previews ' + Math.round(planningMs) + ' ms, approval/publish/210 scans/departure ' +
    Math.round(activationMs) + ' ms, simultaneous reads from five drivers and two retailers ' + Math.round(pollingMs) + ' ms, ' +
    'dispatcher index of at least 50 routes ' + Math.round(performance.now() - routeListStart) + ' ms')
})
