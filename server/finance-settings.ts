import type { ChargeRate, CommercialSettings, RetailerBilling, RouteCostInput } from '../shared/commercial.ts'
import { localDate } from '../shared/config.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'

export function requireFinance(actor: Actor) {
  requireRole(actor, 'admin', 'finance')
}

export function auditFinance(tx: Queryable, actor: Actor, kind: string, entityId: string | null, details: object = {}) {
  return tx.query('INSERT INTO finance_audit (actor_id,kind,entity_id,details) VALUES ($1,$2,$3,$4)',
    [actor.id, kind, entityId, JSON.stringify(details)])
}

const settingColumns = ['seller_name', 'seller_address', 'gst_number', 'qst_number', 'gst_milli_percent', 'qst_milli_percent',
  'revenue_target_cents', 'route_target_cents', 'margin_target_bps', 'driver_hour_cents', 'helper_hour_cents',
  'vehicle_hour_cents', 'vehicle_day_cents'] as const

export function financeSettings(tx: Queryable) {
  return one<CommercialSettings>(tx, 'SELECT ' + settingColumns.join(',') + ' FROM commercial_settings WHERE singleton')
}

export function saveFinanceSettings(db: Database, actor: Actor, form: CommercialSettings) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const before = await financeSettings(tx)
    const fields = settingColumns.map((column, index) => column + ' = $' + (index + 1)).join(', ')
    await tx.query('UPDATE commercial_settings SET ' + fields + ', updated_at = now() WHERE singleton', settingColumns.map(key => form[key]))
    await auditFinance(tx, actor, 'finance_settings_changed', null, { before, after: form })
    return financeSettings(tx)
  })
}

export async function getBilling(tx: Queryable, organizationId: string): Promise<RetailerBilling> {
  const organization = await one<{ id: string; name: string }>(tx, 'SELECT id,name FROM organizations WHERE id=$1', [organizationId])
  if (!organization) throw new ApiError(404, 'not_found')
  const settings = await one<RetailerBilling>(tx, `SELECT organization_id,billing_name,billing_address,cadence,interval_days,
    anchor_date::text,drafted_through::text,terms_days,gst_exempt,qst_exempt,automatic_drafts,contract_reference,contract_notes
    FROM retailer_billing WHERE organization_id=$1`, [organizationId])
  return settings ?? { organization_id: organizationId, billing_name: organization.name, billing_address: '', cadence: 'monthly',
    interval_days: 30, anchor_date: localDate(), drafted_through: null, terms_days: 30, gst_exempt: false, qst_exempt: false,
    automatic_drafts: false, contract_reference: '', contract_notes: '' }
}

export function saveBilling(db: Database, actor: Actor, organizationId: string, form: Omit<RetailerBilling, 'organization_id' | 'drafted_through'>) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    const before = await getBilling(tx, organizationId)
    await tx.query(`INSERT INTO retailer_billing
      (organization_id,billing_name,billing_address,cadence,interval_days,anchor_date,terms_days,gst_exempt,qst_exempt,automatic_drafts,contract_reference,contract_notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (organization_id) DO UPDATE SET
        billing_name=excluded.billing_name,billing_address=excluded.billing_address,cadence=excluded.cadence,
        interval_days=excluded.interval_days,anchor_date=excluded.anchor_date,terms_days=excluded.terms_days,
        gst_exempt=excluded.gst_exempt,qst_exempt=excluded.qst_exempt,automatic_drafts=excluded.automatic_drafts,
        contract_reference=excluded.contract_reference,contract_notes=excluded.contract_notes,
        drafted_through=CASE WHEN (retailer_billing.cadence,retailer_billing.interval_days,retailer_billing.anchor_date)
          IS DISTINCT FROM (excluded.cadence,excluded.interval_days,excluded.anchor_date) THEN NULL ELSE retailer_billing.drafted_through END`,
    [organizationId, form.billing_name, form.billing_address, form.cadence, form.interval_days, form.anchor_date, form.terms_days,
      form.gst_exempt, form.qst_exempt, form.automatic_drafts, form.contract_reference, form.contract_notes])
    await auditFinance(tx, actor, 'retailer_billing_changed', organizationId, { before, after: form })
    return getBilling(tx, organizationId)
  })
}

export function listChargeRates(tx: Queryable, organizationId: string) {
  return rows<ChargeRate>(tx, 'SELECT kind,unit_cents,unit_label FROM retailer_charge_rates WHERE organization_id=$1 ORDER BY kind', [organizationId])
}

export function saveChargeRate(db: Database, actor: Actor, organizationId: string, form: ChargeRate, remove = false) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    await getBilling(tx, organizationId)
    if (remove) await tx.query('DELETE FROM retailer_charge_rates WHERE organization_id=$1 AND kind=$2', [organizationId, form.kind])
    else await tx.query(`INSERT INTO retailer_charge_rates VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,kind) DO UPDATE SET
      unit_cents=excluded.unit_cents,unit_label=excluded.unit_label`, [organizationId, form.kind, form.unit_cents, form.unit_label])
    await auditFinance(tx, actor, remove ? 'charge_rate_removed' : 'charge_rate_changed', organizationId, form)
    return listChargeRates(tx, organizationId)
  })
}

export function saveRouteCosts(db: Database, actor: Actor, routeId: string, form: RouteCostInput) {
  requireFinance(actor)
  return withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT id FROM routes WHERE id=$1', [routeId])) throw new ApiError(404, 'not_found')
    await tx.query(`INSERT INTO route_operating_inputs VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (route_id) DO UPDATE SET estimated_driver_minutes=excluded.estimated_driver_minutes,
      estimated_helper_minutes=excluded.estimated_helper_minutes,actual_driver_minutes=excluded.actual_driver_minutes,
      actual_helper_minutes=excluded.actual_helper_minutes,estimated_vehicle_cents=excluded.estimated_vehicle_cents,
      actual_vehicle_cents=excluded.actual_vehicle_cents`, [routeId, form.estimated_driver_minutes, form.estimated_helper_minutes,
      form.actual_driver_minutes, form.actual_helper_minutes, form.estimated_vehicle_cents, form.actual_vehicle_cents])
    await auditFinance(tx, actor, 'route_costs_changed', routeId, form)
  })
}
