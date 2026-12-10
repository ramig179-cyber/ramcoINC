import type { Router, Response } from 'express'
import { z } from 'zod'
import { chargeRateInput, commercialSettingsInput, creditInput, expenseInput, financeDateRange, invoiceActionInput,
  invoiceDraftInput, paymentInput, retailerBillingInput, routeCostInput } from '../shared/commercial.ts'
import { id } from '../shared/domain.ts'
import { localDate } from '../shared/config.ts'
import { chargeKinds } from '../shared/operation-options.ts'
import { note } from '../shared/operations.ts'
import { rows, withActor } from './db.ts'
import type { Database } from './db.ts'
import { ApiError } from './errors.ts'
import { expensesList, getReceipt, postRecurringExpenses, recordExpense, stopRecurring, voidExpense } from './expenses.ts'
import { financeSettings, getBilling, listChargeRates, requireFinance, saveBilling, saveChargeRate, saveFinanceSettings, saveRouteCosts } from './finance-settings.ts'
import { param, validate } from './http.ts'
import type { Authenticate } from './http.ts'
import { invoicePdf } from './invoice-pdf.ts'
import { accountStatement, createInvoice, eligibleSources, issueCredit, listInvoices, prepareBillingCycles, readInvoice,
  recordPayment, transitionInvoice } from './invoices.ts'
import { financeOverview, routeProjection } from './route-finance.ts'

type Cell = string | number | null
export function csv(res: Response, name: string, table: Cell[][]) {
  const safe = (value: Cell) => {
    const content = value === null ? '' : typeof value === 'number' ? String(value) :
      /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value
    return '"' + content.replaceAll('"', '""') + '"'
  }
  res.type('text/csv; charset=utf-8').setHeader('Content-Disposition', 'attachment; filename="' + name + '.csv"')
  res.send('\uFEFF' + table.map(record => record.map(safe).join(',')).join('\r\n') + '\r\n')
}

const rangeOf = (query: Record<string, unknown>) => validate(financeDateRange, { start: query.start, end: query.end })
const decimal = (cents: number) => cents / 100

export function registerCommercial(api: Router, db: Database, authenticated: Authenticate) {
  api.get('/commercial/lookups', authenticated(async (_req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, async tx => ({
      retailers: await rows(tx, 'SELECT id,name FROM organizations ORDER BY name'),
      trucks: await rows(tx, 'SELECT id,name FROM vehicles ORDER BY name'),
      routes: await rows(tx, 'SELECT id,name,service_date::text AS date FROM routes ORDER BY service_date DESC LIMIT 350'),
    }))
  }))
  api.get('/commercial/settings', authenticated(async (_req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, tx => financeSettings(tx))
  }))
  api.put('/commercial/settings', authenticated(async (req, _res, actor) =>
    saveFinanceSettings(db, actor, validate(commercialSettingsInput, req.body))))
  api.get('/commercial/retailers/:id', authenticated(async (req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, async tx => ({
      billing: await getBilling(tx, param(req)), charge_rates: await listChargeRates(tx, param(req)),
    }))
  }))
  api.put('/commercial/retailers/:id', authenticated(async (req, _res, actor) =>
    saveBilling(db, actor, param(req), validate(retailerBillingInput, req.body))))
  api.put('/commercial/retailers/:id/charges', authenticated(async (req, _res, actor) =>
    saveChargeRate(db, actor, param(req), validate(chargeRateInput, req.body))))
  api.delete('/commercial/retailers/:id/charges/:kind', authenticated(async (req, _res, actor) =>
    saveChargeRate(db, actor, param(req), { kind: validate(z.enum(chargeKinds), req.params.kind), unit_cents: 0, unit_label: '' }, true)))
  api.get('/commercial/charges/:id/suggested', authenticated(async (req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, async tx => {
      const rates = await rows<{ unit_cents: number; unit_label: string; quantity: number }>(tx, `SELECT r.unit_cents,r.unit_label,c.quantity
        FROM charge_proposals c JOIN orders o ON o.id=c.order_id JOIN retailer_charge_rates r
        ON r.organization_id=o.organization_id AND r.kind=c.kind WHERE c.id=$1`, [param(req)])
      return rates.length ? { ...rates[0], suggested_cents: rates[0].unit_cents * rates[0].quantity } : { suggested_cents: null }
    })
  }))
  api.get('/commercial/overview', authenticated(async (req, _res, actor) => financeOverview(db, actor, rangeOf(req.query))))
  api.get('/commercial/overview.csv', authenticated(async (req, res, actor) => {
    const overview = await financeOverview(db, actor, rangeOf(req.query))
    const label = (en: string, fr: string) => req.query.lang === 'fr' ? fr : en
    const table: Cell[][] = [
      [label('Metric', 'Indicateur'), label('Amount CAD', 'Montant CAD')],
      [label('Issued revenue before tax, net of credits', 'Revenus facturés avant taxes, déduction faite des crédits'), decimal(overview.revenue_cents)],
      [label('Gross issued invoices', 'Total des factures émises'), decimal(overview.gross_issued_cents)],
      [label('Cash collected, net of refunds', 'Encaissements après remboursements'), decimal(overview.cash_cents)],
      [label('Outstanding receivables', 'Comptes clients à recevoir'), decimal(overview.receivables_cents)],
      [label('Overdue receivables', 'Créances en retard'), decimal(overview.overdue_cents)],
      [label('Operating expenses', 'Dépenses d’exploitation'), decimal(overview.expenses_cents)],
      [label('Operating surplus', 'Excédent d’exploitation'), decimal(overview.surplus_cents)],
      [label('Unbilled deliveries', 'Livraisons non facturées'), decimal(overview.unbilled_cents)],
      [], [label('Retailer', 'Détaillant'), label('Issued revenue CAD', 'Revenus facturés CAD')],
      ...overview.retailers.map(item => [item.name, decimal(item.revenue_cents)]),
      [], [label('Truck', 'Camion'), label('Billable route revenue CAD', 'Revenus de tournée facturables CAD')],
      ...overview.trucks.map(item => [item.name, decimal(item.revenue_cents)]),
      [], [label('Route', 'Tournée'), label('Date', 'Date'), label('Forecast CAD', 'Prévision CAD'),
        label('Billable CAD', 'Facturable CAD'), label('Operating cost CAD', 'Coût d’exploitation CAD'), label('Operating surplus CAD', 'Excédent CAD')],
      ...overview.routes.map(route => [route.name, route.date, decimal(route.expected_cents), decimal(route.billable_cents),
        decimal(route.actual_cost_cents), decimal(route.actual_surplus_cents)]),
    ]
    csv(res, 'delivery-os-finance', table)
  }))
  api.get('/commercial/routes/:id', authenticated(async (req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, tx => routeProjection(tx, param(req)))
  }))
  api.put('/commercial/routes/:id', authenticated(async (req, _res, actor) =>
    saveRouteCosts(db, actor, param(req), validate(routeCostInput, req.body))))
  api.get('/commercial/expenses', authenticated(async (req, _res, actor) => expensesList(db, actor, rangeOf(req.query))))
  api.post('/commercial/expenses', authenticated(async (req, _res, actor) =>
    recordExpense(db, actor, validate(expenseInput, req.body))))
  api.get('/commercial/expenses/:id/receipt', authenticated(async (req, res, actor) => {
    const receipt = await getReceipt(db, actor, param(req))
    const extension = { 'image/jpeg': '.jpg', 'image/png': '.png', 'application/pdf': '.pdf' }[receipt.content_type]
    res.type(receipt.content_type).setHeader('Content-Disposition', 'attachment; filename="receipt-' + param(req) + extension + '"')
    res.send(Buffer.from(receipt.data))
  }))
  api.patch('/commercial/expenses/:id/void', authenticated(async (req, _res, actor) =>
    voidExpense(db, actor, param(req), validate(note, req.body?.reason))))
  api.patch('/commercial/recurring/:id/stop', authenticated(async (req, _res, actor) =>
    stopRecurring(db, actor, param(req), validate(note, req.body?.reason))))
  api.post('/commercial/recurring/post', authenticated(async (_req, _res, actor) => postRecurringExpenses(db, actor)))
  api.get('/commercial/billable', authenticated(async (req, _res, actor) => {
    requireFinance(actor)
    const range = rangeOf(req.query)
    const organization = validate(id, req.query.organization)
    return withActor(db, actor, async tx => (await eligibleSources(tx, organization, range)).map(item => ({
      kind: item.kind, source_id: item.source_id, order_id: item.order_id, reference: item.reference,
      service: item.service, billable_on: item.billable_on, price_cents: item.price_cents, extra_kind: item.extra_kind,
    })))
  }))
  api.post('/commercial/cycles/prepare', authenticated(async (_req, _res, actor) => prepareBillingCycles(db, actor)))
  api.get('/commercial/invoices', authenticated(async (req, _res, actor) =>
    listInvoices(db, actor, validate(id.optional(), req.query.organization))))
  api.post('/commercial/invoices', authenticated(async (req, _res, actor) =>
    createInvoice(db, actor, validate(invoiceDraftInput, req.body))))
  api.get('/commercial/invoices/:id', authenticated(async (req, _res, actor) => readInvoice(db, actor, param(req))))
  api.patch('/commercial/invoices/:id', authenticated(async (req, _res, actor) =>
    transitionInvoice(db, actor, param(req), validate(invoiceActionInput, req.body))))
  api.get('/commercial/invoices/:id/document.pdf', authenticated(async (req, res, actor) => {
    const invoice = await readInvoice(db, actor, param(req))
    const creditId = validate(id.optional(), req.query.credit)
    const credit = creditId ? invoice.credits.find(item => item.id === creditId) : undefined
    if (creditId && !credit) throw new ApiError(404, 'not_found')
    res.type('pdf').setHeader('Content-Disposition', 'inline; filename="' + (credit?.number ?? invoice.number ?? 'draft') + '.pdf"')
    res.send(Buffer.from(await invoicePdf(invoice, credit)))
  }))
  api.post('/commercial/invoices/:id/credits', authenticated(async (req, _res, actor) =>
    issueCredit(db, actor, param(req), validate(creditInput, req.body))))
  api.post('/commercial/invoices/:id/payments', authenticated(async (req, _res, actor) =>
    recordPayment(db, actor, param(req), validate(paymentInput, req.body))))
  api.get('/commercial/statements/:id', authenticated(async (req, _res, actor) =>
    accountStatement(db, actor, param(req), rangeOf(req.query))))
  api.get('/commercial/statements/:id/statement.csv', authenticated(async (req, res, actor) => {
    const statement = await accountStatement(db, actor, param(req), rangeOf(req.query))
    const fr = req.query.lang === 'fr'
    const table: Cell[][] = [[statement.retailer, fr ? 'Relevé de compte' : 'Account statement'],
      ['Date', fr ? 'Type' : 'Kind', fr ? 'Référence' : 'Reference', fr ? 'Montant CAD' : 'Amount CAD', fr ? 'Solde CAD' : 'Balance CAD'],
      ['', fr ? 'Solde d’ouverture' : 'Opening balance', '', '', decimal(statement.opening_cents)],
      ...statement.entries.map(entry => [entry.date, entry.kind, entry.reference, decimal(entry.amount_cents), decimal(entry.balance_cents)]),
      [localDate(), fr ? 'Solde de clôture' : 'Closing balance', '', '', decimal(statement.closing_cents)],
    ]
    csv(res, 'delivery-os-statement', table)
  }))
  api.get('/commercial/audit', authenticated(async (_req, _res, actor) => {
    requireFinance(actor)
    return withActor(db, actor, tx => rows(tx, `SELECT number::int,actor_id,kind,entity_id,details,created_at
      FROM finance_audit ORDER BY number DESC LIMIT 150`))
  }))
}
