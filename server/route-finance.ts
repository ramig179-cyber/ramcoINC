import type { CommercialSettings, Expense, FinanceOverview, FinanceRange, RouteCostInput, RouteFinance } from '../shared/commercial.ts'
import { ratioRound } from '../shared/commercial-options.ts'
import { localDate } from '../shared/config.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { auditFinance, financeSettings, requireFinance } from './finance-settings.ts'
import { eligibleSources } from './invoices.ts'
import { ApiError } from './errors.ts'

type Costs = { driver: number; helper: number; payroll: number; vehicle: number; other: number }
type RouteRow = RouteCostInput & {
  id: string; name: string; vehicle_id: string; truck: string; date: string; status: string; deliveries: number;
  packages: number; expected_cents: number; billable_cents: number;
}
type CostEntry = Pick<Expense, 'category' | 'amount_cents' | 'expense_date' | 'scope' | 'route_id' | 'vehicle_id'>
type Allocations = { direct: Costs; shared: Costs }
const emptyCosts = (): Costs => ({ driver: 0, helper: 0, payroll: 0, vehicle: 0, other: 0 })
function bucket(category: Expense['category']): keyof Costs {
  if (category === 'driver_wages') return 'driver'
  if (category === 'helper_wages') return 'helper'
  if (category === 'payroll') return 'payroll'
  if (['fuel', 'truck_payment', 'maintenance', 'truck_rental', 'insurance'].includes(category)) return 'vehicle'
  return 'other'
}
const total = (costs: Costs) => Object.values(costs).reduce((sum, value) => sum + value, 0)
const margin = (surplus: number, revenue: number) => revenue ? Math.round(surplus * 10_000 / revenue) : null

async function routeRows(tx: Queryable, range: FinanceRange) {
  return rows<RouteRow>(tx, `SELECT r.id,r.name,r.vehicle_id,v.name AS truck,r.service_date::text AS date,r.status,
    coalesce(b.estimated_driver_minutes,0) AS estimated_driver_minutes,coalesce(b.estimated_helper_minutes,0) AS estimated_helper_minutes,
    b.actual_driver_minutes,b.actual_helper_minutes,b.estimated_vehicle_cents,b.actual_vehicle_cents,
    count(o.id)::int AS deliveries,coalesce(sum(p.pieces),0)::int AS packages,
    (coalesce(sum(o.price_cents),0) + coalesce(sum(ch.amount),0))::bigint AS expected_cents,
    (coalesce(sum(o.price_cents) FILTER(WHERE o.status='delivered'),0) +
      coalesce(sum(ch.amount) FILTER(WHERE o.status IN ('delivered','partial','failed')),0))::bigint AS billable_cents
    FROM routes r JOIN vehicles v ON v.id=r.vehicle_id LEFT JOIN route_operating_inputs b ON b.route_id=r.id
    LEFT JOIN route_stops s ON s.route_id=r.id LEFT JOIN orders o ON o.id=s.order_id
    LEFT JOIN LATERAL (SELECT count(*)::int AS pieces FROM packages p WHERE p.order_id=o.id AND p.status<>'voided') p ON true
    LEFT JOIN LATERAL (SELECT sum(amount_cents) AS amount FROM charge_proposals c WHERE c.order_id=o.id AND c.state='approved') ch ON true
    WHERE r.service_date BETWEEN $1 AND $2 GROUP BY r.id,v.name,b.route_id ORDER BY r.service_date,r.id`, [range.start, range.end])
}

async function allocatedCosts(tx: Queryable, range: FinanceRange, routes: RouteRow[]) {
  const expenses = await rows<CostEntry>(tx, `SELECT category,amount_cents,expense_date::text,scope,route_id,vehicle_id
    FROM operating_expenses WHERE voided_at IS NULL AND ((scope<>'route' AND expense_date BETWEEN $1 AND $2)
      OR (scope='route' AND route_id=ANY($3::uuid[])))`, [range.start, range.end, routes.map(route => route.id)])
  const allocations = new Map<string, Allocations>(routes.map(route => [route.id, { direct: emptyCosts(), shared: emptyCosts() }]))
  const days = new Map<string, RouteRow[]>()
  for (const route of routes) {
    const day = days.get(route.date) ?? []
    day.push(route)
    days.set(route.date, day)
  }
  let unallocated = 0
  for (const item of expenses) {
    const key = bucket(item.category)
    if (item.scope === 'route') {
      allocations.get(item.route_id!)!.direct[key] += item.amount_cents
      continue
    }
    const pool = (days.get(item.expense_date) ?? []).filter(route => item.scope === 'general' || item.vehicle_id === route.vehicle_id)
    if (!pool.length) {
      unallocated += item.amount_cents
      continue
    }
    const share = Math.floor(item.amount_cents / pool.length)
    const remainder = item.amount_cents % pool.length
    for (const [index, route] of pool.entries()) {
      allocations.get(route.id)!.shared[key] += share + (index < remainder ? 1 : 0)
    }
  }
  return { allocations, unallocated }
}

function calculateRoute(route: RouteRow, costs: Allocations, settings: CommercialSettings): RouteFinance {
  const { direct, shared } = costs
  const overhead = total(shared)
  const projectedLabour = (direct.driver || (shared.driver ? 0 : ratioRound(settings.driver_hour_cents, route.estimated_driver_minutes, 60)))
    + (direct.helper || (shared.helper ? 0 : ratioRound(settings.helper_hour_cents, route.estimated_helper_minutes, 60))) + direct.payroll
  const actualLabour = (direct.driver || (shared.driver ? 0 : ratioRound(settings.driver_hour_cents, route.actual_driver_minutes ?? 0, 60)))
    + (direct.helper || (shared.helper ? 0 : ratioRound(settings.helper_hour_cents, route.actual_helper_minutes ?? 0, 60))) + direct.payroll
  const projectedVehicle = direct.vehicle || (shared.vehicle ? 0 : route.estimated_vehicle_cents ??
    (settings.vehicle_day_cents + ratioRound(settings.vehicle_hour_cents, route.estimated_driver_minutes, 60)))
  const recordedVehicle = direct.vehicle || (shared.vehicle ? 0 : route.actual_vehicle_cents ??
    (route.actual_driver_minutes === null ? 0 : settings.vehicle_day_cents + ratioRound(settings.vehicle_hour_cents, route.actual_driver_minutes, 60)))
  const projectedCost = projectedLabour + projectedVehicle + overhead + direct.other
  const actualCost = actualLabour + recordedVehicle + overhead + direct.other
  const projectedSurplus = route.expected_cents - projectedCost
  const actualSurplus = route.billable_cents - actualCost
  const projectedMargin = margin(projectedSurplus, route.expected_cents)
  const estimatedHours = route.estimated_driver_minutes + route.estimated_helper_minutes
  const actualHours = (route.actual_driver_minutes ?? 0) + (route.actual_helper_minutes ?? 0)
  return {
    ...route, projected_labour_cents: projectedLabour, actual_labour_cents: actualLabour,
    projected_vehicle_cents: projectedVehicle, recorded_vehicle_cents: recordedVehicle, allocated_overhead_cents: overhead,
    projected_cost_cents: projectedCost, actual_cost_cents: actualCost, projected_surplus_cents: projectedSurplus,
    actual_surplus_cents: actualSurplus, projected_margin_bps: projectedMargin, actual_margin_bps: margin(actualSurplus, route.billable_cents),
    revenue_per_delivery_cents: route.deliveries ? ratioRound(route.billable_cents, 1, route.deliveries) : 0,
    estimated_revenue_per_hour_cents: estimatedHours ? ratioRound(route.expected_cents, 60, estimatedHours) : null,
    actual_revenue_per_hour_cents: actualHours ? ratioRound(route.billable_cents, 60, actualHours) : null,
    warning: route.expected_cents < settings.route_target_cents ||
      (settings.margin_target_bps > 0 && (projectedMargin === null || projectedMargin < settings.margin_target_bps)),
    actual_inputs_incomplete: route.actual_driver_minutes === null ||
      (!direct.vehicle && !shared.vehicle && route.actual_vehicle_cents === null &&
        (!settings.vehicle_day_cents && !settings.vehicle_hour_cents)),
  }
}

async function routeMetrics(tx: Queryable, range: FinanceRange, settings: CommercialSettings) {
  const routes = await routeRows(tx, range)
  const { allocations, unallocated } = await allocatedCosts(tx, range, routes)
  return { routes: routes.map(route => calculateRoute(route, allocations.get(route.id)!, settings)), unallocated }
}

export async function routeProjection(tx: Queryable, routeId: string, checkOnly = false) {
  const settings = await financeSettings(tx)
  if (checkOnly && !settings.route_target_cents && !settings.margin_target_bps) return null
  const route = await one<{ date: string }>(tx, 'SELECT service_date::text AS date FROM routes WHERE id=$1', [routeId])
  if (!route) throw new ApiError(404, 'not_found')
  const metrics = await routeMetrics(tx, { start: route.date, end: route.date }, settings)
  const result = metrics.routes.find(item => item.id === routeId)!
  return { ...result, target_cents: settings.route_target_cents, margin_target_bps: settings.margin_target_bps }
}

export async function checkRouteProfit(tx: Queryable, actor: Actor, routeId: string, reason?: string) {
  const forecast = await routeProjection(tx, routeId, true)
  if (!forecast?.warning) return
  if (!reason) throw new ApiError(409, 'route_below_target')
  await auditFinance(tx, actor, 'route_profit_override', routeId, {
    reason, expected_cents: forecast.expected_cents, projected_margin_bps: forecast.projected_margin_bps,
    target_cents: forecast.target_cents, margin_target_bps: forecast.margin_target_bps,
  })
}

export function financeOverview(db: Database, actor: Actor, range: FinanceRange): Promise<FinanceOverview> {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const settings = await financeSettings(tx)
    const { routes, unallocated } = await routeMetrics(tx, range, settings)
    const unbilled = await eligibleSources(tx, null, range)
    const reserved = await one<{ count: number; amount: number }>(tx, `SELECT count(*)::int AS count,coalesce(sum(o.price_cents),0)::bigint AS amount
      FROM commercial_invoice_sources s JOIN commercial_invoices i ON i.id=s.invoice_id JOIN orders o ON o.id=s.order_id
      WHERE s.kind='order' AND i.status IN ('draft','approved') AND o.status='delivered'
      AND (coalesce((SELECT max(e.created_at) FROM order_events e WHERE e.order_id=o.id AND e.kind='delivered'),o.updated_at)
        AT TIME ZONE 'America/Toronto')::date BETWEEN $1 AND $2`, [range.start, range.end])
    const figures = await one<Pick<FinanceOverview, 'revenue_cents' | 'gross_issued_cents' | 'payments_cents' | 'refunds_cents'
      | 'receivables_cents' | 'overdue_cents' | 'issued_count' | 'unpaid_count' | 'overdue_count' | 'expenses_cents' | 'billed_deliveries'> &
      { delivery_cents: number }>(tx, `WITH issued AS (
      SELECT * FROM commercial_invoices WHERE status='issued' AND issue_date <= $2
    ), pending AS (
      SELECT i.due_date,greatest(0,i.total_cents-coalesce(c.credit,0)-coalesce(p.paid,0)) AS balance FROM issued i
      LEFT JOIN LATERAL (SELECT sum(total_cents) AS credit FROM commercial_credits WHERE invoice_id=i.id AND posted_date <= $2) c ON true
      LEFT JOIN LATERAL (SELECT sum(CASE WHEN kind='payment' THEN amount_cents ELSE -amount_cents END) AS paid
        FROM commercial_payments WHERE invoice_id=i.id AND posted_date <= $2) p ON true
    ), sales AS (
      SELECT coalesce(sum(subtotal_cents) FILTER (WHERE issue_date >= $1),0) AS subtotal,
        coalesce(sum(total_cents) FILTER(WHERE issue_date >= $1),0) AS gross,count(*) FILTER(WHERE issue_date >= $1)::int AS count FROM issued
    ), delivery_sales AS (
      SELECT coalesce(sum(l.amount_cents),0)::bigint AS revenue,count(DISTINCT l.order_id)::int AS count FROM commercial_invoice_lines l
      JOIN issued i ON i.id=l.invoice_id WHERE i.issue_date >= $1 AND l.kind IN ('service','extra_pieces','discount','rate_adjustment')
    )
    SELECT (sales.subtotal - (SELECT coalesce(sum(subtotal_cents),0) FROM commercial_credits WHERE posted_date BETWEEN $1 AND $2))::bigint AS revenue_cents,
      sales.gross::bigint AS gross_issued_cents,sales.count AS issued_count,
      (SELECT coalesce(sum(amount_cents),0)::bigint FROM commercial_payments WHERE kind='payment' AND posted_date BETWEEN $1 AND $2) AS payments_cents,
      (SELECT coalesce(sum(amount_cents),0)::bigint FROM commercial_payments WHERE kind='refund' AND posted_date BETWEEN $1 AND $2) AS refunds_cents,
      (SELECT coalesce(sum(balance),0)::bigint FROM pending) AS receivables_cents,
      (SELECT coalesce(sum(balance),0)::bigint FROM pending WHERE due_date < least($2,$3::date)) AS overdue_cents,
      (SELECT count(*)::int FROM pending WHERE balance > 0) AS unpaid_count,
      (SELECT count(*)::int FROM pending WHERE balance > 0 AND due_date < least($2,$3::date)) AS overdue_count,
      (SELECT coalesce(sum(amount_cents),0)::bigint FROM operating_expenses WHERE voided_at IS NULL AND expense_date BETWEEN $1 AND $2) AS expenses_cents,
      delivery_sales.count AS billed_deliveries,delivery_sales.revenue AS delivery_cents FROM sales,delivery_sales`, [range.start, range.end, localDate()])
    const retailers = await rows<FinanceOverview['retailers'][number]>(tx, `WITH ledger AS (
      SELECT organization_id,subtotal_cents amount FROM commercial_invoices WHERE status='issued' AND issue_date BETWEEN $1 AND $2
      UNION ALL SELECT i.organization_id,-c.subtotal_cents FROM commercial_credits c JOIN commercial_invoices i ON i.id=c.invoice_id
        WHERE c.posted_date BETWEEN $1 AND $2)
      SELECT o.id,o.name,sum(l.amount)::bigint AS revenue_cents FROM ledger l JOIN organizations o ON o.id=l.organization_id
      GROUP BY o.id ORDER BY revenue_cents DESC,o.name`, [range.start, range.end])
    const trucks = new Map<string, FinanceOverview['trucks'][number]>()
    for (const route of routes) {
      const truck = trucks.get(route.vehicle_id) ?? { id: route.vehicle_id, name: route.truck, revenue_cents: 0 }
      truck.revenue_cents += route.billable_cents
      trucks.set(truck.id, truck)
    }
    const surplus = figures.revenue_cents - figures.expenses_cents
    const deliveries = unbilled.filter(item => item.kind === 'order')
    return { ...figures, cash_cents: figures.payments_cents - figures.refunds_cents, surplus_cents: surplus,
      margin_bps: figures.revenue_cents > 0 ? margin(surplus, figures.revenue_cents) : null, unallocated_expenses_cents: unallocated,
      average_delivery_cents: figures.billed_deliveries ? ratioRound(figures.delivery_cents, 1, figures.billed_deliveries) : 0,
      unbilled_count: deliveries.length + reserved.count, unbilled_cents: deliveries.reduce((sum, item) => sum + item.price_cents, 0) + reserved.amount,
      draft_delivery_count: reserved.count, draft_delivery_cents: reserved.amount,
      unbilled_charges_cents: unbilled.filter(item => item.kind === 'charge').reduce((sum, item) => sum + item.price_cents, 0),
      target_cents: settings.revenue_target_cents, retailers, trucks: [...trucks.values()], routes }
  })
}
