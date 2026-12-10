import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { Expense, FinanceRange, RecurringExpense, expenseInput } from '../shared/commercial.ts'
import { plusDays, plusMonths } from '../shared/commercial-options.ts'
import { localDate } from '../shared/config.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError } from './errors.ts'
import { auditFinance, requireFinance } from './finance-settings.ts'

type Template = RecurringExpense & { route_id: string | null; vehicle_id: string | null }
const templateColumns = 'id,category,description,amount_cents,scope,route_id,vehicle_id,cadence,start_date::text,end_date::text,next_date::text,active'

async function postTemplate(tx: Queryable, actor: Actor, template: Template, now: string) {
  let day = template.next_date
  let count = 0
  while (count < 366 && day <= now && (!template.end_date || day <= template.end_date)) {
    await tx.query(`INSERT INTO operating_expenses
      (operation_id,actor_id,category,amount_cents,description,expense_date,scope,route_id,vehicle_id,recurring_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (recurring_id,expense_date) DO NOTHING`,
    [randomUUID(), actor.id, template.category, template.amount_cents, template.description, day, template.scope,
      template.route_id, template.vehicle_id, template.id])
    count++
    day = template.cadence === 'monthly' ? plusMonths(day, 1, Number(template.start_date.slice(8, 10))) :
      plusDays(day, template.cadence === 'daily' ? 1 : 7)
  }
  if (day !== template.next_date) await tx.query('UPDATE operating_recurring SET next_date=$2 WHERE id=$1', [template.id, day])
  if (count) await auditFinance(tx, actor, 'recurring_expenses_posted', template.id, { count, first: template.next_date, next: day })
  return count
}

export function postRecurringExpenses(db: Database, actor: Actor, day = localDate()) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const templates = await rows<Template>(tx, `SELECT ${templateColumns} FROM operating_recurring
      WHERE active AND next_date <= $1 AND (end_date IS NULL OR next_date <= end_date)
      ORDER BY next_date,id LIMIT 100 FOR UPDATE`, [day])
    let posted = 0
    for (const template of templates) posted += await postTemplate(tx, actor, template, day)
    return { posted }
  })
}

function decodeReceipt(value: string) {
  const match = value.match(/^data:(image\/jpeg|image\/png|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/)
  if (!match) throw new ApiError(400, 'expense_receipt_invalid')
  const contentType = match[1]
  const bytes = Buffer.from(match[2], 'base64')
  const signature = { 'image/jpeg': 'ffd8ff', 'image/png': '89504e470d0a1a0a', 'application/pdf': '255044462d' }[contentType]!
  if (bytes.length < 8 || bytes.length > 2_000_000 || bytes.toString('hex', 0, signature.length / 2) !== signature) {
    throw new ApiError(400, 'expense_receipt_invalid')
  }
  return { contentType, bytes }
}

export function recordExpense(db: Database, actor: Actor, form: z.infer<typeof expenseInput>) {
  requireFinance(actor)
  const receipt = form.receipt ? decodeReceipt(form.receipt) : null
  return withActor(db, actor, async tx => {
    if (form.route_id && !await one(tx, 'SELECT id FROM routes WHERE id=$1', [form.route_id])) throw new ApiError(404, 'not_found')
    if (form.vehicle_id && !await one(tx, 'SELECT id FROM vehicles WHERE id=$1', [form.vehicle_id])) throw new ApiError(404, 'not_found')
    const prior = await one<{ id: string; amount_cents: number }>(tx, `SELECT id,amount_cents FROM operating_expenses WHERE operation_id=$1
      UNION ALL SELECT id,amount_cents FROM operating_recurring WHERE operation_id=$1`, [form.operation_id])
    if (prior) {
      if (prior.amount_cents !== form.amount_cents) throw new ApiError(409, 'operation_conflict')
      return { id: prior.id }
    }
    const values = [form.operation_id, actor.id, form.category, form.amount_cents, form.description, form.scope, form.route_id, form.vehicle_id]
    if (form.recurrence) {
      const template = await one<Template>(tx, `INSERT INTO operating_recurring (operation_id,actor_id,category,amount_cents,description,scope,
        route_id,vehicle_id,cadence,start_date,end_date,next_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10)
        RETURNING ${templateColumns}`, [...values, form.recurrence.cadence, form.expense_date, form.recurrence.end_date])
      await auditFinance(tx, actor, 'recurring_expense_created', template.id, { category: form.category, amount_cents: form.amount_cents, scope: form.scope })
      await postTemplate(tx, actor, template, localDate())
      return { id: template.id }
    }
    const expense = await one<{ id: string }>(tx, `INSERT INTO operating_expenses
      (operation_id,actor_id,category,amount_cents,description,scope,route_id,vehicle_id,expense_date,source_reference)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [...values, form.expense_date, form.source_reference || null])
    if (receipt) await tx.query('INSERT INTO expense_receipts VALUES ($1,$2,$3)', [expense.id, receipt.contentType, receipt.bytes])
    await auditFinance(tx, actor, 'expense_recorded', expense.id, { category: form.category, amount_cents: form.amount_cents, scope: form.scope })
    return expense
  })
}

export function expensesList(db: Database, actor: Actor, range: FinanceRange) {
  requireFinance(actor)
  return withActor(db, actor, async tx => ({
    expenses: await rows<Expense>(tx, `SELECT e.id,e.category,e.amount_cents,e.description,e.expense_date::text,e.scope,e.route_id,e.vehicle_id,
      e.source_reference,e.recurring_id,e.voided_at,e.void_reason,p.expense_id IS NOT NULL AS has_receipt FROM operating_expenses e
      LEFT JOIN expense_receipts p ON p.expense_id=e.id WHERE e.expense_date BETWEEN $1 AND $2
      ORDER BY e.expense_date DESC,e.created_at DESC LIMIT 600`, [range.start, range.end]),
    recurring: await rows<RecurringExpense>(tx, `SELECT ${templateColumns} FROM operating_recurring ORDER BY active DESC,start_date DESC LIMIT 200`),
  }))
}

export function voidExpense(db: Database, actor: Actor, expenseId: string, reason: string) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const row = await one(tx, `UPDATE operating_expenses SET voided_at=now(),void_reason=$2
      WHERE id=$1 AND voided_at IS NULL RETURNING id`, [expenseId, reason])
    if (!row) throw new ApiError(409, 'expense_not_active')
    await auditFinance(tx, actor, 'expense_voided', expenseId, { reason })
  })
}

export function stopRecurring(db: Database, actor: Actor, templateId: string, reason: string) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const row = await one(tx, 'UPDATE operating_recurring SET active=false WHERE id=$1 AND active RETURNING id', [templateId])
    if (!row) throw new ApiError(409, 'expense_not_active')
    await auditFinance(tx, actor, 'recurring_expense_stopped', templateId, { reason })
  })
}

export function getReceipt(db: Database, actor: Actor, expenseId: string) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const receipt = await one<{ content_type: string; data: Uint8Array }>(tx,
      'SELECT content_type,data FROM expense_receipts WHERE expense_id=$1', [expenseId])
    if (!receipt) throw new ApiError(404, 'not_found')
    return receipt
  })
}
