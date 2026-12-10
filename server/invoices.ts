import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { BillableItem, Credit, FinanceRange, InvoiceDetail, InvoiceLine, InvoiceSnapshot, InvoiceSummary, Payment,
  RetailerBilling, Statement, creditInput, invoiceActionInput, invoiceDraftInput, paymentInput } from '../shared/commercial.ts'
import { billingPeriod, plusDays, ratioRound } from '../shared/commercial-options.ts'
import { localDate } from '../shared/config.ts'
import type { RateSnapshot } from '../shared/domain.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { auditFinance, financeSettings, getBilling, requireFinance } from './finance-settings.ts'

type Source = BillableItem & { billable_pieces: number; rate_snapshot: RateSnapshot; quantity: number }
type DraftLine = Omit<InvoiceLine, 'amount_cents'> & { order_id: string | null }
type Draft = z.infer<typeof invoiceDraftInput>
const summary = `i.id,i.organization_id,i.number,i.status,i.period_start::text,i.period_end::text,i.issue_date::text,
  i.due_date::text,i.terms_days,i.subtotal_cents,i.gst_cents,i.qst_cents,i.total_cents,i.created_at,
  i.snapshot ->> 'buyer_name' AS retailer, coalesce(c.credit_cents,0) AS credit_cents, coalesce(p.paid_cents,0) AS paid_cents,
  greatest(i.total_cents - coalesce(c.credit_cents,0) - coalesce(p.paid_cents,0),0) AS balance_cents,
  greatest(coalesce(c.credit_cents,0) + coalesce(p.paid_cents,0) - i.total_cents,0) AS refundable_cents,
  coalesce(i.due_date < $1 AND i.total_cents > coalesce(c.credit_cents,0) + coalesce(p.paid_cents,0),false) AS overdue`
const joins = `FROM commercial_invoices i LEFT JOIN LATERAL
  (SELECT sum(total_cents)::bigint AS credit_cents FROM commercial_credits WHERE invoice_id=i.id) c ON true
  LEFT JOIN LATERAL (SELECT sum(CASE WHEN kind='payment' THEN amount_cents ELSE -amount_cents END)::bigint AS paid_cents
  FROM commercial_payments WHERE invoice_id=i.id) p ON true`

export function eligibleSources(tx: Queryable, organizationId: string | null, range: FinanceRange): Promise<Source[]> {
  return rows(tx, `WITH unclaimed AS (
    SELECT 'order'::text AS kind,o.id AS source_id,o.id AS order_id,o.reference,o.service,o.price_cents,o.rate_snapshot,
      it.billable_pieces,1 AS quantity,
      coalesce((SELECT max(e.created_at) FROM order_events e WHERE e.order_id=o.id AND e.kind='delivered'),o.updated_at) AS earned_at,
      NULL::text AS extra_kind FROM orders o JOIN order_items it ON it.order_id=o.id
    WHERE o.status='delivered' AND ($1::uuid IS NULL OR o.organization_id=$1)
    UNION ALL
    SELECT 'charge',c.id,o.id,o.reference,o.service,c.amount_cents,o.rate_snapshot,it.billable_pieces,c.quantity,c.decided_at,c.kind
    FROM charge_proposals c JOIN orders o ON o.id=c.order_id JOIN order_items it ON it.order_id=o.id
    WHERE c.state='approved' AND o.status IN ('delivered','failed','partial') AND ($1::uuid IS NULL OR o.organization_id=$1)
  )
  SELECT u.*,(u.earned_at AT TIME ZONE 'America/Toronto')::date::text AS billable_on FROM unclaimed u
  WHERE (u.earned_at AT TIME ZONE 'America/Toronto')::date BETWEEN $2 AND $3 AND
    NOT EXISTS (SELECT FROM commercial_invoice_sources s WHERE s.kind=u.kind AND s.source_id=u.source_id)
  ORDER BY earned_at,kind DESC,reference,source_id`, [organizationId, range.start, range.end])
}

function invoiceLines(sources: Source[], manual: Draft['manual_lines']): DraftLine[] {
  const lines: DraftLine[] = []
  for (const source of sources) {
    const identity = { order_id: source.order_id, order_reference: source.reference, service: source.service, gst_taxable: true,
      qst_taxable: true, title_en: '', title_fr: '', rate_version: source.rate_snapshot.version }
    if (source.kind === 'charge') {
      const units = source.quantity > 0 && source.price_cents % source.quantity === 0 ? source.quantity : 1
      lines.push({ ...identity, kind: source.extra_kind!, quantity: units, unit_cents: source.price_cents / units, rate_version: null })
      continue
    }
    const { base_cents, extra_cents, included_pieces } = source.rate_snapshot
    const extras = Math.max(0, source.billable_pieces - included_pieces)
    const adjustment = source.price_cents - base_cents - extras * extra_cents
    lines.push({ ...identity, kind: 'service', quantity: 1, unit_cents: base_cents })
    if (extras) lines.push({ ...identity, kind: 'extra_pieces', quantity: extras, unit_cents: extra_cents })
    if (adjustment) lines.push({ ...identity, kind: adjustment < 0 ? 'discount' : 'rate_adjustment', quantity: 1, unit_cents: adjustment })
  }
  return [...lines, ...manual.map(line => ({ ...line, kind: 'manual', order_id: null, order_reference: '', service: null, rate_version: null }))]
}

export function invoiceTotals(lines: DraftLine[], snapshot: Pick<InvoiceSnapshot, 'gst_milli_percent' | 'qst_milli_percent'>) {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unit_cents, 0)
  const base = (kind: 'gst_taxable' | 'qst_taxable') =>
    Math.max(0, lines.reduce((sum, line) => sum + (line[kind] ? line.quantity * line.unit_cents : 0), 0))
  if (!Number.isSafeInteger(subtotal) || subtotal < 0 || subtotal > 100_000_000_000) throw new ApiError(400, 'invoice_total_invalid')
  return { subtotal, gst: ratioRound(base('gst_taxable'), snapshot.gst_milli_percent, 100_000),
    qst: ratioRound(base('qst_taxable'), snapshot.qst_milli_percent, 100_000) }
}

async function draftInTransaction(tx: Queryable, actor: Actor, form: Draft, automatic = false) {
  const previous = await one<{ id: string }>(tx,
    'SELECT id FROM commercial_invoices WHERE organization_id=$1 AND request_id=$2', [form.organization_id, form.request_id])
  if (previous) return previous
  const contract = await getBilling(tx, form.organization_id)
  const settings = await financeSettings(tx)
  const retailer = await one<{ name: string }>(tx, 'SELECT name FROM organizations WHERE id=$1', [form.organization_id])
  const snapshot: InvoiceSnapshot = {
    seller_name: settings.seller_name, seller_address: settings.seller_address, buyer_name: contract.billing_name || retailer.name,
    buyer_address: contract.billing_address, gst_number: settings.gst_number, qst_number: settings.qst_number,
    gst_milli_percent: contract.gst_exempt ? 0 : settings.gst_milli_percent,
    qst_milli_percent: contract.qst_exempt ? 0 : settings.qst_milli_percent, contract_reference: contract.contract_reference,
  }
  const allowed = await eligibleSources(tx, form.organization_id, { start: form.start, end: form.end })
  const orderIds = new Set(form.order_ids)
  const chargeIds = new Set(form.charge_ids)
  const selected = form.include_eligible ? allowed : allowed.filter(source =>
    (source.kind === 'order' ? orderIds : chargeIds).has(source.source_id))
  if (!form.include_eligible && selected.length !== orderIds.size + chargeIds.size) throw new ApiError(409, 'invoice_sources_unavailable')
  const lines = invoiceLines(selected, form.manual_lines)
  if (!lines.length) {
    if (automatic) return null
    throw new ApiError(409, 'invoice_no_items')
  }
  const { subtotal, gst, qst } = invoiceTotals(lines, snapshot)
  const draft = await one<{ id: string }>(tx, `INSERT INTO commercial_invoices
    (organization_id,request_id,period_start,period_end,terms_days,subtotal_cents,gst_cents,qst_cents,snapshot,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
  [form.organization_id, form.request_id, form.start, form.end, contract.terms_days, subtotal, gst, qst, JSON.stringify(snapshot), actor.id])
  if (selected.length) await tx.query(`INSERT INTO commercial_invoice_sources (kind,source_id,order_id,invoice_id)
    SELECT kind,source_id,order_id,$2 FROM jsonb_to_recordset($1::jsonb) AS s(kind text,source_id uuid,order_id uuid)`,
  [JSON.stringify(selected.map(({ kind, source_id, order_id }) => ({ kind, source_id, order_id }))), draft.id])
  await tx.query(`INSERT INTO commercial_invoice_lines
    (invoice_id,order_id,service,rate_version,kind,title_en,title_fr,quantity,unit_cents,gst_taxable,qst_taxable,order_reference)
    SELECT $2,order_id,service,rate_version,kind,title_en,title_fr,quantity,unit_cents,gst_taxable,qst_taxable,order_reference
    FROM jsonb_to_recordset($1::jsonb) AS l(order_id uuid,service text,rate_version integer,kind text,title_en text,title_fr text,
      quantity integer,unit_cents bigint,gst_taxable boolean,qst_taxable boolean,order_reference text)`, [JSON.stringify(lines), draft.id])
  await auditFinance(tx, actor, automatic ? 'invoice_automatic_draft' : 'invoice_drafted', draft.id, { subtotal, gst, qst, sources: selected.length })
  return draft
}

export function createInvoice(db: Database, actor: Actor, form: Draft) {
  requireFinance(actor)
  return withActor(db, actor, tx => draftInTransaction(tx, actor, form))
}

export async function prepareBillingCycles(db: Database, actor: Actor, today = localDate()) {
  requireFinance(actor)
  const contracts = await withActor(db, actor, tx => rows<Pick<RetailerBilling, 'organization_id'>>(tx,
    'SELECT organization_id FROM retailer_billing WHERE automatic_drafts'))
  const created: string[] = []
  for (const contract of contracts) {
    const drafts = await withActor(db, actor, async tx => {
      await tx.query('SELECT organization_id FROM retailer_billing WHERE organization_id=$1 FOR UPDATE', [contract.organization_id])
      const current = await getBilling(tx, contract.organization_id)
      if (!current.automatic_drafts) return []
      let start = current.drafted_through ? plusDays(current.drafted_through, 1) : current.anchor_date
      const ids: string[] = []
      for (let index = 0; index < 12; index++) {
        const period = billingPeriod(start, current.cadence, current.interval_days, current.anchor_date)
        if (period.end >= today) break
        const invoice = await draftInTransaction(tx, actor, { organization_id: current.organization_id, request_id: randomUUID(),
          start, end: period.end, include_eligible: true, order_ids: [], charge_ids: [], manual_lines: [] }, true)
        if (invoice) ids.push(invoice.id)
        await tx.query('UPDATE retailer_billing SET drafted_through=$2 WHERE organization_id=$1', [current.organization_id, period.end])
        start = period.next
      }
      return ids
    })
    created.push(...drafts)
  }
  return { created }
}

export function listInvoices(db: Database, actor: Actor, organizationId?: string) {
  requireRole(actor, 'admin', 'finance', 'retailer')
  return withActor(db, actor, tx => rows<InvoiceSummary>(tx, `SELECT ${summary} ${joins}
    WHERE ($2::uuid IS NULL OR i.organization_id=$2) ORDER BY i.created_at DESC LIMIT 500`, [localDate(), organizationId ?? null]))
}

async function invoiceDetailTx(tx: Queryable, invoiceId: string, retailer: boolean): Promise<InvoiceDetail> {
  const invoice = await one<InvoiceSummary & { snapshot: InvoiceSnapshot }>(tx,
    `SELECT ${summary},i.snapshot ${joins} WHERE i.id=$2`, [localDate(), invoiceId])
  if (!invoice) throw new ApiError(404, 'not_found')
  const lines = await rows<InvoiceLine>(tx, `SELECT kind,service,rate_version,order_reference,title_en,title_fr,quantity,unit_cents,
    amount_cents,gst_taxable,qst_taxable FROM commercial_invoice_lines WHERE invoice_id=$1 ORDER BY id`, [invoiceId])
  const credits = await rows<Credit>(tx, `SELECT id,number,subtotal_cents,gst_cents,qst_cents,total_cents,reason,posted_date::text
    FROM commercial_credits WHERE invoice_id=$1 ORDER BY posted_date,created_at`, [invoiceId])
  const payments = await rows<Payment>(tx, `SELECT id,kind,method,amount_cents,posted_date::text,reference,
    ${retailer ? "'' AS notes" : 'notes'} FROM commercial_payments WHERE invoice_id=$1 ORDER BY posted_date,created_at`, [invoiceId])
  return { ...invoice, lines, credits, payments }
}

export function readInvoice(db: Database, actor: Actor, invoiceId: string) {
  requireRole(actor, 'admin', 'finance', 'retailer')
  return withActor(db, actor, tx => invoiceDetailTx(tx, invoiceId, actor.role === 'retailer'))
}

async function nextNumber(tx: Queryable, kind: 'invoice' | 'credit') {
  const column = kind === 'invoice' ? 'next_invoice' : 'next_credit'
  const { number } = await one<{ number: number }>(tx,
    'UPDATE commercial_settings SET ' + column + '=' + column + '+1 WHERE singleton RETURNING ' + column + '-1 AS number')
  return (kind === 'invoice' ? 'INV-' : 'CN-') + String(number).padStart(7, '0')
}

export function transitionInvoice(db: Database, actor: Actor, invoiceId: string, form: z.infer<typeof invoiceActionInput>) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const row = await one<{ status: InvoiceSummary['status']; terms_days: number }>(tx,
      'SELECT status,terms_days FROM commercial_invoices WHERE id=$1 FOR UPDATE', [invoiceId])
    if (!row) throw new ApiError(404, 'not_found')
    if (form.action === 'approve' && row.status === 'draft') {
      await tx.query("UPDATE commercial_invoices SET status='approved',approved_at=now(),approved_by=$2 WHERE id=$1", [invoiceId, actor.id])
    } else if (form.action === 'issue' && row.status === 'approved') {
      const today = localDate()
      await tx.query(`UPDATE commercial_invoices SET status='issued',number=$2,issue_date=$3,due_date=$4,issued_by=$5 WHERE id=$1`,
        [invoiceId, await nextNumber(tx, 'invoice'), today, plusDays(today, row.terms_days), actor.id])
    } else if (form.action === 'cancel' && ['draft', 'approved'].includes(row.status)) {
      await tx.query("UPDATE commercial_invoices SET status='canceled' WHERE id=$1", [invoiceId])
      await tx.query('DELETE FROM commercial_invoice_sources WHERE invoice_id=$1', [invoiceId])
    } else {
      const finished = { approve: 'approved', issue: 'issued', cancel: 'canceled' }[form.action]
      if (row.status === finished) return invoiceDetailTx(tx, invoiceId, false)
      throw new ApiError(409, 'invoice_state')
    }
    await auditFinance(tx, actor, 'invoice_' + form.action, invoiceId, { reason: form.reason })
    return invoiceDetailTx(tx, invoiceId, false)
  })
}

async function lockIssued(tx: Queryable, invoiceId: string) {
  const invoice = await one<{ status: string }>(tx, 'SELECT status FROM commercial_invoices WHERE id=$1 FOR UPDATE', [invoiceId])
  if (!invoice) throw new ApiError(404, 'not_found')
  if (invoice.status !== 'issued') throw new ApiError(409, 'invoice_state')
  return invoiceDetailTx(tx, invoiceId, false)
}

export function issueCredit(db: Database, actor: Actor, invoiceId: string, form: z.infer<typeof creditInput>) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const invoice = await lockIssued(tx, invoiceId)
    const previous = await one<{ id: string; invoice_id: string; subtotal_cents: number }>(tx,
      'SELECT id,invoice_id,subtotal_cents FROM commercial_credits WHERE operation_id=$1', [form.operation_id])
    if (previous) {
      if (previous.invoice_id !== invoiceId || previous.subtotal_cents !== form.subtotal_cents) throw new ApiError(409, 'operation_conflict')
      return invoice
    }
    const credited = invoice.credits.reduce((sum, credit) => sum + credit.subtotal_cents, 0)
    const total = credited + form.subtotal_cents
    if (total > invoice.subtotal_cents) throw new ApiError(409, 'credit_above_invoice')
    const gst = ratioRound(invoice.gst_cents, total, invoice.subtotal_cents) - invoice.credits.reduce((sum, credit) => sum + credit.gst_cents, 0)
    const qst = ratioRound(invoice.qst_cents, total, invoice.subtotal_cents) - invoice.credits.reduce((sum, credit) => sum + credit.qst_cents, 0)
    const { id } = await one<{ id: string }>(tx, `INSERT INTO commercial_credits
      (invoice_id,operation_id,number,reason,subtotal_cents,gst_cents,qst_cents,posted_date,actor_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [invoiceId, form.operation_id, await nextNumber(tx, 'credit'),
      form.reason, form.subtotal_cents, gst, qst, localDate(), actor.id])
    await auditFinance(tx, actor, 'credit_issued', id, { invoice_id: invoiceId, amount_cents: form.subtotal_cents + gst + qst })
    return invoiceDetailTx(tx, invoiceId, false)
  })
}

export function recordPayment(db: Database, actor: Actor, invoiceId: string, form: z.infer<typeof paymentInput>) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const invoice = await lockIssued(tx, invoiceId)
    const prior = await one<{ invoice_id: string; amount_cents: number; kind: string }>(tx,
      'SELECT invoice_id,amount_cents,kind FROM commercial_payments WHERE operation_id=$1', [form.operation_id])
    if (prior) {
      if (prior.invoice_id !== invoiceId || prior.kind !== form.kind || prior.amount_cents !== form.amount_cents) throw new ApiError(409, 'operation_conflict')
      return invoice
    }
    if (form.posted_date > localDate() || form.posted_date < invoice.issue_date! ||
      form.amount_cents > (form.kind === 'refund' ? invoice.refundable_cents : invoice.balance_cents)) throw new ApiError(409, 'payment_invalid')
    const { id } = await one<{ id: string }>(tx, `INSERT INTO commercial_payments
      (invoice_id,operation_id,kind,method,amount_cents,reference,notes,posted_date,actor_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [invoiceId, form.operation_id, form.kind, form.method,
      form.amount_cents, form.reference, form.notes, form.posted_date, actor.id])
    await auditFinance(tx, actor, form.kind + '_recorded', id, { invoice_id: invoiceId, amount_cents: form.amount_cents })
    return invoiceDetailTx(tx, invoiceId, false)
  })
}

export function accountStatement(db: Database, actor: Actor, organizationId: string, range: FinanceRange): Promise<Statement> {
  requireRole(actor, 'admin', 'finance', 'retailer')
  if (actor.role === 'retailer' && actor.organization_id !== organizationId) throw new ApiError(404, 'not_found')
  return withActor(db, actor, async tx => {
    const organization = await one<{ name: string }>(tx, 'SELECT name FROM organizations WHERE id=$1', [organizationId])
    if (!organization) throw new ApiError(404, 'not_found')
    const entries = await rows<Omit<Statement['entries'][number], 'balance_cents'>>(tx, `WITH ledger AS (
      SELECT i.issue_date AS date,'invoice'::text AS kind,i.number AS reference,i.total_cents AS amount_cents,i.id AS invoice_id,i.created_at
      FROM commercial_invoices i WHERE i.organization_id=$1 AND i.status='issued'
      UNION ALL SELECT c.posted_date,'credit',c.number,-c.total_cents,c.invoice_id,c.created_at
      FROM commercial_credits c JOIN commercial_invoices i ON i.id=c.invoice_id WHERE i.organization_id=$1
      UNION ALL SELECT p.posted_date,p.kind,coalesce(nullif(p.reference,''),i.number),
      CASE WHEN p.kind='refund' THEN p.amount_cents ELSE -p.amount_cents END,p.invoice_id,p.created_at
      FROM commercial_payments p JOIN commercial_invoices i ON i.id=p.invoice_id WHERE i.organization_id=$1)
      SELECT date::text,kind,reference,amount_cents,invoice_id FROM ledger WHERE date <= $2
      ORDER BY date,CASE WHEN kind='invoice' THEN 0 ELSE 1 END,created_at,reference`, [organizationId, range.end])
    const opening = entries.filter(entry => entry.date < range.start).reduce((sum, entry) => sum + entry.amount_cents, 0)
    let running = opening
    const items = entries.filter(entry => entry.date >= range.start).map(entry => ({ ...entry, balance_cents: running += entry.amount_cents }))
    return { organization_id: organizationId, retailer: organization.name, opening_cents: opening, closing_cents: running, entries: items }
  })
}
