import { z } from 'zod'
import { date, id } from './domain.ts'
import type { Service } from './domain.ts'
import { chargeKinds } from './operation-options.ts'
import { billingCadences, daysBetween, expenseCadences, expenseCategories, expenseScopes, invoiceActions, paymentMethods } from './commercial-options.ts'

const cents = z.number().int().min(0).max(100_000_000)
const positive = cents.min(1)
const text = (size: number) => z.string().trim().max(size)
const reason = text(500).min(3)
const tax = z.number().int().min(0).max(100_000)
const byDate = { start: date, end: date }
export const financeDateRange = z.object(byDate).refine(form => form.start <= form.end && daysBetween(form.start, form.end) <= 3660)
export const commercialSettingsInput = z.object({
  seller_name: text(120).min(1), seller_address: text(320), gst_number: text(40), qst_number: text(40),
  gst_milli_percent: tax, qst_milli_percent: tax, revenue_target_cents: cents, route_target_cents: cents,
  margin_target_bps: z.number().int().min(0).max(10_000),
  driver_hour_cents: cents, helper_hour_cents: cents, vehicle_hour_cents: cents, vehicle_day_cents: cents,
}).refine(form => (!form.gst_milli_percent || Boolean(form.gst_number)) && (!form.qst_milli_percent || Boolean(form.qst_number)))
export type CommercialSettings = z.infer<typeof commercialSettingsInput>
export const retailerBillingInput = z.object({
  billing_name: text(120), billing_address: text(320), cadence: z.enum(billingCadences), interval_days: z.number().int().min(1).max(366),
  anchor_date: date, terms_days: z.number().int().min(0).max(365), gst_exempt: z.boolean(), qst_exempt: z.boolean(),
  automatic_drafts: z.boolean(), contract_reference: text(100), contract_notes: text(600),
})
export type RetailerBilling = z.infer<typeof retailerBillingInput> & { organization_id: string; drafted_through: string | null }
export const chargeRateInput = z.object({ kind: z.enum(chargeKinds), unit_cents: cents, unit_label: text(50).min(1) })
export type ChargeRate = z.infer<typeof chargeRateInput>
const manualLine = z.object({
  title_en: text(140).min(1), title_fr: text(140).min(1), quantity: z.number().int().min(1).max(1_000),
  unit_cents: positive, gst_taxable: z.boolean().default(true), qst_taxable: z.boolean().default(true),
})
export const invoiceDraftInput = z.object({
  ...byDate, organization_id: id, request_id: id, include_eligible: z.boolean(),
  order_ids: z.array(id).max(250).default([]), charge_ids: z.array(id).max(250).default([]),
  manual_lines: z.array(manualLine).max(50).default([]),
}).refine(form => form.start <= form.end && daysBetween(form.start, form.end) <= 366)
export const invoiceActionInput = z.object({ action: z.enum(invoiceActions), reason: text(500).default('') })
  .refine(form => form.action !== 'cancel' || form.reason.length >= 3)
export const creditInput = z.object({ operation_id: id, subtotal_cents: positive, reason })
export const paymentInput = z.object({
  operation_id: id, kind: z.enum(['payment', 'refund']), amount_cents: positive, method: z.enum(paymentMethods),
  posted_date: date, reference: text(100), notes: text(500),
}).refine(form => form.kind !== 'refund' || form.notes.length >= 3)
export const expenseInput = z.object({
  operation_id: id, expense_date: date, amount_cents: positive, category: z.enum(expenseCategories),
  description: text(160).min(1), scope: z.enum(expenseScopes), route_id: id.nullable(), vehicle_id: id.nullable(),
  source_reference: text(100).default(''), receipt: z.string().max(2_670_000).nullable().default(null),
  recurrence: z.object({ cadence: z.enum(expenseCadences), end_date: date.nullable() }).nullable().default(null),
}).refine(form => (form.scope === 'route') === Boolean(form.route_id) && (form.scope === 'truck') === Boolean(form.vehicle_id))
  .refine(form => !form.recurrence?.end_date || form.expense_date <= form.recurrence.end_date)
  .refine(form => !form.recurrence || (!form.receipt && !form.source_reference))
const minutes = z.number().int().min(0).max(1_440)
export const routeCostInput = z.object({
  estimated_driver_minutes: minutes, estimated_helper_minutes: minutes, actual_driver_minutes: minutes.nullable(),
  actual_helper_minutes: minutes.nullable(), estimated_vehicle_cents: cents.nullable(), actual_vehicle_cents: cents.nullable(),
})
export type RouteCostInput = z.infer<typeof routeCostInput>
export type FinanceRange = z.infer<typeof financeDateRange>

export type InvoiceSnapshot = {
  seller_name: string; seller_address: string; buyer_name: string; buyer_address: string;
  gst_number: string; qst_number: string; gst_milli_percent: number; qst_milli_percent: number; contract_reference: string;
}
export type InvoiceSummary = {
  id: string; number: string | null; organization_id: string; retailer: string; status: 'draft' | 'approved' | 'issued' | 'canceled';
  period_start: string; period_end: string; issue_date: string | null; due_date: string | null; terms_days: number;
  subtotal_cents: number; gst_cents: number; qst_cents: number; total_cents: number; credit_cents: number;
  paid_cents: number; balance_cents: number; refundable_cents: number; overdue: boolean; created_at: string;
}
export type InvoiceLine = {
  kind: string; service: Service | null; rate_version: number | null; order_reference: string;
  title_en: string; title_fr: string; quantity: number; unit_cents: number; amount_cents: number;
  gst_taxable: boolean; qst_taxable: boolean;
}
export type Credit = {
  id: string; number: string; subtotal_cents: number; gst_cents: number; qst_cents: number; total_cents: number;
  reason: string; posted_date: string;
}
export type Payment = {
  id: string; kind: 'payment' | 'refund'; method: typeof paymentMethods[number]; posted_date: string;
  amount_cents: number; reference: string; notes: string;
}
export type InvoiceDetail = InvoiceSummary & { snapshot: InvoiceSnapshot; lines: InvoiceLine[]; credits: Credit[]; payments: Payment[] }
export type BillableItem = {
  kind: 'order' | 'charge'; source_id: string; order_id: string; reference: string; service: Service; billable_on: string;
  price_cents: number; extra_kind: string | null;
}
export type Expense = {
  id: string; category: typeof expenseCategories[number]; amount_cents: number; description: string; expense_date: string;
  scope: typeof expenseScopes[number]; route_id: string | null; vehicle_id: string | null; source_reference: string | null;
  recurring_id: string | null; has_receipt: boolean; voided_at: string | null; void_reason: string | null;
}
export type RecurringExpense = {
  id: string; category: Expense['category']; description: string; amount_cents: number; scope: Expense['scope'];
  cadence: typeof expenseCadences[number]; start_date: string; end_date: string | null; next_date: string; active: boolean;
}
export type RouteFinance = RouteCostInput & {
  id: string; name: string; vehicle_id: string; truck: string; date: string; status: string; deliveries: number; packages: number;
  expected_cents: number; billable_cents: number; projected_labour_cents: number; actual_labour_cents: number;
  projected_vehicle_cents: number; recorded_vehicle_cents: number; allocated_overhead_cents: number;
  projected_cost_cents: number; actual_cost_cents: number; projected_surplus_cents: number; actual_surplus_cents: number;
  projected_margin_bps: number | null; actual_margin_bps: number | null; revenue_per_delivery_cents: number;
  estimated_revenue_per_hour_cents: number | null; actual_revenue_per_hour_cents: number | null;
  warning: boolean; actual_inputs_incomplete: boolean;
}
export type FinanceOverview = {
  revenue_cents: number; gross_issued_cents: number; payments_cents: number; refunds_cents: number; cash_cents: number;
  receivables_cents: number; overdue_cents: number; issued_count: number; unpaid_count: number; overdue_count: number;
  unbilled_count: number; unbilled_cents: number; unbilled_charges_cents: number; expenses_cents: number;
  draft_delivery_count: number; draft_delivery_cents: number;
  surplus_cents: number; margin_bps: number | null; billed_deliveries: number; average_delivery_cents: number;
  unallocated_expenses_cents: number; target_cents: number;
  retailers: { id: string; name: string; revenue_cents: number }[];
  trucks: { id: string; name: string; revenue_cents: number }[]; routes: RouteFinance[];
}
export type Statement = {
  organization_id: string; retailer: string; opening_cents: number; closing_cents: number;
  entries: { date: string; kind: 'invoice' | 'credit' | 'payment' | 'refund'; reference: string; amount_cents: number; balance_cents: number; invoice_id: string }[];
}
