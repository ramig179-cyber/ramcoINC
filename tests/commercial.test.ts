import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { demoAccounts, demoPassword, localDate } from '../shared/config.ts'
import { plusDays } from '../shared/commercial-options.ts'
import type { Account, DispatchOptions, OrderDetail, OrderInput } from '../shared/domain.ts'
import type { CommercialSettings, FinanceOverview, InvoiceDetail, RouteFinance, Statement } from '../shared/commercial.ts'
import type { WebhookDelivery } from '../shared/integration-options.ts'
import { createApp } from '../server/app.ts'
import { seedAccounts } from '../server/auth.ts'
import { openDatabase, one, rows, withActor } from '../server/db.ts'
import type { Database } from '../server/db.ts'
import { postRecurringExpenses } from '../server/expenses.ts'
import { prepareBillingCycles } from '../server/invoices.ts'
import { deliverWebhooks, signedPayload } from '../server/webhooks.ts'

type Session = { account: Account; cookie: string }
const today = localDate()
const sample: OrderInput = {
  recipient: 'Fictional Commercial Test', phone: '514-555-0102', email: 'delivery@example.test', street: '99 rue Exemple',
  unit: '', city: 'Montréal', postal_code: 'H2T 2S8', pickup: 'Fictional showroom', service: 'doorstep', description: 'Table',
  billable_pieces: 4, delivery_date: null, window: '09:00–13:00', instructions: '', handling: '', external_reference: '',
}
const company: CommercialSettings = {
  seller_name: 'Fictional Delivery Company', seller_address: '10 rue Exemple\nMontréal QC H2T 2S8', gst_number: 'DEMO-GST',
  qst_number: 'DEMO-QST', gst_milli_percent: 5000, qst_milli_percent: 9975, revenue_target_cents: 200_000,
  route_target_cents: 0, margin_target_bps: 0, driver_hour_cents: 2000, helper_hour_cents: 1000, vehicle_hour_cents: 300, vehicle_day_cents: 1200,
}
let db: Database
let server: ReturnType<typeof createServer>
let origin: string
let admin: Session
let retailer: Session
let other: Session
let driver: Session
let warehouse: Session
let finance: Session
let options: DispatchOptions

async function request(path: string, status: number, settings: {
  session?: Session; body?: unknown; method?: string; headers?: Record<string, string>;
} = {}) {
  const response = await fetch(origin + '/api' + path, {
    method: settings.method ?? (settings.body === undefined ? 'GET' : 'POST'),
    headers: { ...(settings.session ? { Cookie: settings.session.cookie } : {}),
      ...(settings.body === undefined ? {} : { 'Content-Type': 'application/json', Origin: origin }), ...settings.headers },
    body: settings.body === undefined ? undefined : JSON.stringify(settings.body),
  })
  if (response.status !== status) assert.fail(path + ' received ' + response.status + ' instead of ' + status + ' ' + await response.text())
  return response
}
async function json<T>(path: string, status: number, session?: Session, body?: unknown, method?: string): Promise<T> {
  return (await request(path, status, { session, body, method })).json()
}
async function signin(email: string): Promise<Session> {
  const response = await request('/login', 200, { body: { email, password: demoPassword } })
  return { account: await response.json(), cookie: response.headers.get('set-cookie')!.split(';')[0] }
}
async function employee(role: 'finance' | 'driver', email: string) {
  const { token } = await json<{ token: string }>('/invitations', 200, admin, { role, name: 'Fictional ' + role, email, organization_id: null })
  await request('/invitations/redeem', 201, { body: { token, password: demoPassword } })
  return signin(email)
}
before(async () => {
  db = await openDatabase()
  await seedAccounts(db, true)
  server = createServer(createApp(db))
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  ;[admin, retailer, other, driver, warehouse] = await Promise.all(demoAccounts.map(account => signin(account.email)))
  finance = await employee('finance', 'finance@example.test')
  options = await json('/dispatch-options', 200, admin)
})
after(async () => {
  if (server?.listening) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  await db?.close()
})
async function order(session: Session, values: Partial<OrderInput> = {}) {
  return json<OrderDetail>('/orders', 200, session, { order: { ...sample, ...values }, request_id: randomUUID() })
}
async function route(delivery: OrderDetail, date = today, assignee = driver, vehicle = options.vehicles[0].id) {
  const result = await json<{ id: string }>('/routes', 200, admin, {
    name: 'Commercial test ' + date, service_date: date, vehicle_id: vehicle, driver_id: assignee.account.id,
  })
  const path = '/routes/' + result.id
  await json(path + '/stops', 200, admin, { order_id: delivery.id })
  return { path, id: result.id }
}
async function deliver(path: string, delivery: OrderDetail, assignee = driver, reason?: string) {
  await json(path + '/publish', 200, admin, reason ? { profit_override_reason: reason } : {})
  for (const piece of delivery.packages) await json(path + '/scan', 200, assignee,
    { code: piece.scan_code, mode: 'load', operation_id: randomUUID() })
  await json(path + '/start', 200, assignee, {})
  for (const piece of delivery.packages) await json(path + '/scan', 200, assignee,
    { code: piece.scan_code, mode: 'deliver', operation_id: randomUUID() })
  await json(path + '/stops/' + delivery.id + '/attempt', 200, assignee, {
    operation_id: randomUUID(), outcome: 'delivered', reason_code: null, photo: null, signature: null, proof_unavailable: 'Fictional automated test',
  })
}
function draft(organization: Session, extra: Record<string, unknown> = {}) {
  return { organization_id: organization.account.organization_id, request_id: randomUUID(), start: today, end: today,
    include_eligible: true, order_ids: [], charge_ids: [], manual_lines: [], ...extra }
}
async function issue(invoice: string) {
  await json('/commercial/invoices/' + invoice, 200, finance, { action: 'approve' }, 'PATCH')
  return json<InvoiceDetail>('/commercial/invoices/' + invoice, 200, finance, { action: 'issue' }, 'PATCH')
}

test('issued invoices retain discounts, rates, tax, credits, payments and retailer boundaries', async () => {
  const org = retailer.account.organization_id!
  await request('/commercial/settings', 403, { session: finance, method: 'PUT', body: company })
  await json('/commercial/settings', 200, admin, company, 'PUT')
  await request('/commercial/overview?start=' + today + '&end=' + today, 403, { session: warehouse })
  await request('/routes', 403, { session: finance })
  await json('/commercial/retailers/' + org, 200, finance, { billing_name: 'Fictional Billed Retailer', billing_address: '204 rue Exemple',
    cadence: 'biweekly', interval_days: 14, anchor_date: today, terms_days: 14, gst_exempt: false, qst_exempt: false,
    automatic_drafts: false, contract_reference: 'FICTIONAL-2026', contract_notes: 'Private fictional contract terms' }, 'PUT')
  const oldRate = { base_cents: 8000, included_pieces: 2, extra_cents: 800, promotion: { base_cents: 6000, extra_cents: 700, start: today, end: today },
    volume_tiers: [{ min_pieces: 4, discount_bps: 1000 }] }
  await json('/rates/' + org + '/doorstep', 200, admin, oldRate, 'PUT')
  const delivery = await order(retailer)
  assert.equal(delivery.price_cents, 6660)
  await json('/rates/' + org + '/doorstep', 200, admin, { ...oldRate, base_cents: 20000, promotion: null }, 'PUT')
  const assigned = await route(delivery)
  await deliver(assigned.path, delivery)
  const charge = await json<{ id: string }>(assigned.path + '/stops/' + delivery.id + '/charge', 200, driver,
    { operation_id: randomUUID(), kind: 'stairs', quantity: 2, notes: 'Fictional stairs charge' })
  await json('/commercial/retailers/' + org + '/charges', 200, finance, { kind: 'stairs', unit_cents: 600, unit_label: 'flight' }, 'PUT')
  assert.equal((await json<{ suggested_cents: number }>('/commercial/charges/' + charge.id + '/suggested', 200, admin)).suggested_cents, 1200)
  await json('/charges/' + charge.id, 200, admin, { approved: true, amount_cents: 1200, reason: 'Fictional approval' }, 'PATCH')
  const first = await json<{ id: string }>('/commercial/invoices', 200, finance, draft(retailer))
  await request('/commercial/invoices', 409, { session: finance, body: draft(retailer) })
  await request('/commercial/invoices/' + first.id, 404, { session: retailer })
  await json('/commercial/invoices/' + first.id, 200, finance, { action: 'cancel', reason: 'Replace provisional draft' }, 'PATCH')
  const pending = await json<{ id: string }>('/commercial/invoices', 200, finance, draft(retailer))
  const invoice = await issue(pending.id)
  assert.equal(invoice.number, 'INV-0000001')
  assert.equal(invoice.due_date, plusDays(today, 14))
  assert.deepEqual(invoice.lines.map(line => [line.kind,line.quantity,line.amount_cents]), [
    ['service', 1, 6000], ['extra_pieces', 2, 1400], ['discount', 1, -740], ['stairs', 2, 1200],
  ])
  assert.equal(invoice.lines[0].rate_version, 1)
  assert.equal(invoice.subtotal_cents, 7860)
  assert.equal(invoice.gst_cents, 393)
  assert.equal(invoice.qst_cents, 784)
  assert.equal(invoice.total_cents, 9037)
  assert.equal(invoice.snapshot.contract_reference, 'FICTIONAL-2026')
  await request('/commercial/invoices', 409, { session: finance, body: draft(retailer) })
  await request('/commercial/invoices/' + invoice.id, 404, { session: other })
  await request('/commercial/invoices/' + invoice.id + '/document.pdf', 404, { session: other })
  assert.deepEqual(await withActor(db, other.account, tx => rows(tx, 'SELECT id FROM commercial_invoices WHERE id=$1', [invoice.id])), [])
  assert.deepEqual(await withActor(db, driver.account, tx => rows(tx, 'SELECT id FROM commercial_invoices')), [])
  const pdf = await request('/commercial/invoices/' + invoice.id + '/document.pdf', 200, { session: retailer })
  assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(), 1)
  await assert.rejects(db.query('UPDATE commercial_invoices SET subtotal_cents=1 WHERE id=$1', [invoice.id]), /immutable/)
  await request('/commercial/invoices/' + invoice.id, 409, { session: finance, method: 'PATCH', body: { action: 'cancel', reason: 'Cannot cancel issued records' } })
  const write = '/commercial/invoices/' + invoice.id
  const payment = { operation_id: randomUUID(), amount_cents: 2000, method: 'transfer', kind: 'payment',
    posted_date: today, reference: 'FICT-PAY-1', notes: '' }
  const part = await json<InvoiceDetail>(write + '/payments', 200, finance, payment)
  assert.equal(part.balance_cents, 7037)
  assert.equal((await json<InvoiceDetail>(write + '/payments', 200, finance, payment)).payments.length, 1)
  await request(write + '/payments', 409, { session: finance, body: { ...payment, operation_id: randomUUID(), amount_cents: 7038 } })
  await json(write + '/payments', 200, finance, { ...payment, operation_id: randomUUID(), amount_cents: 7037, method: 'cheque' })
  const credited = await json<InvoiceDetail>(write + '/credits', 200, finance, {
    operation_id: randomUUID(), subtotal_cents: 3000, reason: 'Fictional merchandise credit',
  })
  assert.equal(credited.credits[0].number, 'CN-0000001')
  assert.equal(credited.total_cents, 9037)
  assert.equal(credited.refundable_cents, 3449)
  await request(write + '/payments', 409, { session: finance, body: { ...payment, operation_id: randomUUID(), kind: 'refund', amount_cents: 3450, notes: 'Fictional refund' } })
  const released = await json<InvoiceDetail>(write + '/payments', 200, finance, {
    ...payment, operation_id: randomUUID(), kind: 'refund', amount_cents: 1000, method: 'cash', notes: 'Fictional refund',
  })
  assert.equal(released.refundable_cents, 2449)
  const statement = await json<Statement>('/commercial/statements/' + org + '?start=' + today + '&end=' + today, 200, retailer)
  assert.equal(statement.closing_cents, -2449)
  assert.equal(statement.entries.length, 5)
  await request('/commercial/statements/' + org + '?start=' + today + '&end=' + today, 404, { session: other })
  const dashboard = await json<FinanceOverview>('/commercial/overview?start=' + today + '&end=' + today, 200, finance)
  assert.equal(dashboard.revenue_cents, 4860)
  assert.equal(dashboard.cash_cents, 8037)
  assert.equal(dashboard.receivables_cents, 0)
  assert.equal(dashboard.routes.find(item => item.id === assigned.id)?.billable_cents, 7860)
  const exportFile = await request('/commercial/overview.csv?start=' + today + '&end=' + today, 200, { session: finance })
  assert.match(await exportFile.text(), /"486\.?"|"48\.6"/)
})

test('scheduled billing, exemptions, manual line quantities and sequential numbers', async () => {
  const org = other.account.organization_id!
  const delivery = await order(other, { service: 'room', billable_pieces: 2 })
  const run = await route(delivery, plusDays(today, 1))
  await deliver(run.path, delivery)
  await json('/commercial/retailers/' + org, 200, finance, { billing_name: '', billing_address: '', cadence: 'custom',
    interval_days: 3, anchor_date: today, terms_days: 7, gst_exempt: true, qst_exempt: false,
    automatic_drafts: true, contract_reference: '', contract_notes: '' }, 'PUT')
  const scheduled = await prepareBillingCycles(db, finance.account, plusDays(today, 3))
  assert.equal(scheduled.created.length, 1)
  assert.deepEqual((await prepareBillingCycles(db, finance.account, plusDays(today, 3))).created, [])
  const result = await issue(scheduled.created[0])
  assert.equal(result.number, 'INV-0000002')
  assert.equal(result.subtotal_cents, 6500)
  assert.equal(result.gst_cents, 0)
  assert.equal(result.qst_cents, 648)
  const { id } = await json<{ id: string }>('/commercial/invoices', 200, finance, draft(other, { include_eligible: false,
    manual_lines: [{ title_en: 'Fictional storage', title_fr: 'Entreposage fictif', quantity: 2, unit_cents: 500, gst_taxable: false, qst_taxable: false }] }))
  const manual = await issue(id)
  assert.equal(manual.number, 'INV-0000003')
  assert.equal(manual.total_cents, 1000)
})

test('expense allocation counts each cost once, recurring entries and profitability overrides are auditable', async () => {
  await json('/commercial/settings', 200, admin, { ...company, route_target_cents: 10000 }, 'PUT')
  const start = plusDays(today, 2)
  const first = await route(await order(other, { billable_pieces: 1 }), start)
  const secondDriver = await employee('driver', 'routes@example.test')
  const second = await route(await order(other, { billable_pieces: 1 }), start, secondDriver, options.vehicles[1].id)
  await json('/commercial/routes/' + first.id, 200, finance, { estimated_driver_minutes: 60, estimated_helper_minutes: 0,
    actual_driver_minutes: 60, actual_helper_minutes: 0, estimated_vehicle_cents: null, actual_vehicle_cents: 9999 }, 'PUT')
  const cost = (extra: Record<string, unknown>) => ({ operation_id: randomUUID(), amount_cents: 1001, description: 'Fictional cost',
    scope: 'general', expense_date: start, category: 'software', route_id: null, vehicle_id: null, ...extra })
  const document = await PDFDocument.create()
  document.addPage()
  const attachment = 'data:application/pdf;base64,' + Buffer.from(await document.save()).toString('base64')
  const sharedCost = await json<{ id: string }>('/commercial/expenses', 200, finance, cost({ receipt: attachment, source_reference: 'FICT-RECEIPT-001' }))
  await request('/commercial/expenses', 409, { session: finance, body: cost({ source_reference: 'fict-receipt-001' }) })
  const receipt = await request('/commercial/expenses/' + sharedCost.id + '/receipt', 200, { session: finance })
  assert.equal(receipt.headers.get('content-type'), 'application/pdf')
  assert.equal((await PDFDocument.load(await receipt.arrayBuffer())).getPageCount(), 1)
  await request('/commercial/expenses/' + sharedCost.id + '/receipt', 403, { session: retailer })
  await json('/commercial/expenses', 200, finance, cost({ scope: 'truck', vehicle_id: options.vehicles[0].id, category: 'insurance', amount_cents: 200 }))
  await json('/commercial/expenses', 200, finance, cost({ scope: 'route', route_id: first.id, category: 'driver_wages', amount_cents: 900 }))
  await json('/commercial/expenses', 200, finance, cost({ scope: 'route', route_id: first.id, category: 'fuel', amount_cents: 1200 }))
  const a = await json<RouteFinance>('/commercial/routes/' + first.id, 200, admin)
  const b = await json<RouteFinance>('/commercial/routes/' + second.id, 200, admin)
  assert.equal(a.actual_labour_cents, 900)
  assert.equal(a.recorded_vehicle_cents, 1200)
  assert.equal(a.projected_labour_cents, 900)
  assert.equal(a.projected_vehicle_cents, 1200)
  assert.equal(a.allocated_overhead_cents + b.allocated_overhead_cents, 1201)
  assert.equal(a.actual_cost_cents + b.actual_cost_cents, 3301)
  assert.equal(a.warning, true)
  await request(first.path + '/publish', 409, { session: admin, body: {} })
  await json(first.path + '/publish', 200, admin, { profit_override_reason: 'Fictional exception authorized' })
  const audit = await rows(db, "SELECT entity_id FROM finance_audit WHERE kind='route_profit_override' AND entity_id=$1", [first.id])
  assert.equal(audit.length, 1)
  const recurrence = cost({ expense_date: today, amount_cents: 500, recurrence: { cadence: 'daily', end_date: plusDays(today, 2) } })
  const recurring = await json<{ id: string }>('/commercial/expenses', 200, finance, recurrence)
  assert.equal((await postRecurringExpenses(db, finance.account, plusDays(today, 2))).posted, 2)
  assert.equal((await postRecurringExpenses(db, finance.account, plusDays(today, 2))).posted, 0)
  assert.equal((await rows(db, 'SELECT id FROM operating_expenses WHERE recurring_id=$1', [recurring.id])).length, 3)
  await json('/commercial/settings', 200, admin, company, 'PUT')
})

test('scoped retailer API and signed webhook retries isolate credentials and events', async () => {
  const key = await json<{ id: string; token: string }>('/integrations/keys', 200, retailer,
    { name: 'Fictional scoped key', scopes: ['orders:write', 'orders:read', 'labels:read', 'tracking:read'] })
  const readOnly = await json<{ token: string }>('/integrations/keys', 200, other, { name: 'Other tenant', scopes: ['orders:read'] })
  assert.match(key.token, /^dos_test_/)
  assert.equal((await one<{ token_hash: string }>(db, 'SELECT token_hash FROM integration_credentials WHERE id=$1', [key.id])).token_hash.length, 64)
  const hook = await json<{ id: string; signing_secret: string }>('/integrations/webhooks', 200, retailer,
    { name: 'Fictional sandbox receiver', url: null, events: ['order.status_changed', 'delivery.completed'], sandbox_failures: 1 })
  await request('/integrations/webhooks/' + hook.id + '/log', 404, { session: other })
  await request('/integrations/webhooks', 400, { session: retailer, body: { name: 'Requires operator approval',
    url: 'https://hooks.example.test/receive', events: ['delivery.completed'] } })
  const headers = { Authorization: 'Bearer ' + key.token, 'Idempotency-Key': 'test-commercial-01' }
  await request('/v1/orders', 401, { session: retailer, body: sample })
  const created = await (await request('/v1/orders', 201, { headers, body: { ...sample, billable_pieces: 1 } })).json() as { id: string; reference: string }
  assert.deepEqual(await (await request('/v1/orders', 201, { headers, body: { ...sample, billable_pieces: 1 } })).json(), created)
  await request('/v1/orders', 409, { headers, body: sample })
  await request('/v1/orders/' + created.id, 404, { headers: { Authorization: 'Bearer ' + readOnly.token } })
  await request('/v1/orders/' + created.id + '/labels.pdf', 403, { headers: { Authorization: 'Bearer ' + readOnly.token } })
  const labels = await request('/v1/orders/' + created.id + '/labels.pdf', 200, { headers })
  assert.equal((await PDFDocument.load(await labels.arrayBuffer())).getPageCount(), 1)
  const tracking = await (await request('/v1/orders/' + created.id + '/tracking', 200, { headers, body: {} })).json() as { token: string }
  assert.match(tracking.token, /^[\w-]{43}$/)
  const delivery = await json<OrderDetail>('/orders/' + created.id, 200, retailer)
  const assigned = await route(delivery, plusDays(today, 3))
  await deliver(assigned.path, delivery)
  await deliverWebhooks(db, [])
  const sent = await json<WebhookDelivery[]>('/integrations/webhooks/' + hook.id + '/log', 200, retailer)
  const completed = sent.find(entry => entry.kind === 'delivery.completed')!
  assert.equal(completed.state, 'retry')
  assert.equal(completed.log[0].status_code, 503)
  assert.equal(completed.payload.reference, created.reference)
  assert.equal('recipient' in completed.payload, false)
  await request('/integrations/deliveries/' + completed.id + '/retry', 404, { session: other, body: {} })
  await request('/integrations/deliveries/' + completed.id + '/retry', 200, { session: retailer, body: {} })
  await deliverWebhooks(db, [])
  const retried = (await json<WebhookDelivery[]>('/integrations/webhooks/' + hook.id + '/log', 200, retailer)).find(entry => entry.id === completed.id)!
  assert.equal(retried.state, 'delivered')
  assert.equal(retried.log[0].status_code, 204)
  assert.equal(retried.log[0].signature, signedPayload(hook.signing_secret, retried.log[0].signature_time!,
    JSON.stringify({ id: retried.id, ...retried.payload })))
  await request('/integrations/keys/' + key.id, 200, { session: retailer, body: {}, method: 'DELETE' })
  await request('/v1/orders/' + created.id, 401, { headers })
})
