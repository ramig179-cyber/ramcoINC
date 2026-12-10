import { useState } from 'react'
import { AlertCircle, BarChart3, Download, Receipt, Truck } from 'lucide-react'
import type { Account } from '../shared/domain.ts'
import type { FinanceOverview, FinanceRange, RouteFinance } from '../shared/commercial.ts'
import { plusDays, plusMonths } from '../shared/commercial-options.ts'
import { localDate } from '../shared/config.ts'
import { api, displayDate, money, useData } from './client.ts'
import { FinanceExpenses } from './FinanceExpenses.tsx'
import type { FinanceLookups } from './FinanceExpenses.tsx'
import { FinanceSettings } from './FinanceSettings.tsx'
import { cents, InvoiceWorkspace, rangeQuery } from './InvoiceWorkspace.tsx'
import { Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

type Period = 'day' | 'week' | 'month' | 'year' | 'custom'
function defaultRange(period: Exclude<Period, 'custom'>): FinanceRange {
  const today = localDate()
  if (period === 'day') return { start: today, end: today }
  if (period === 'week') {
    const offset = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7
    const start = plusDays(today, -offset)
    return { start, end: plusDays(start, 6) }
  }
  const start = period === 'year' ? today.slice(0, 4) + '-01-01' : today.slice(0, 7) + '-01'
  return { start, end: plusDays(plusMonths(start, period === 'year' ? 12 : 1), -1) }
}

function RangePicker({ period, range, changed }: {
  period: Period; range: FinanceRange; changed: (period: Period, range: FinanceRange) => void;
}) {
  const { t } = useLanguage()
  return <div className="finance-filters">
    <div className="segmented" role="group" aria-label={t('Reporting period', 'Période de rapport')}>
      {([
        ['day', t('Daily', 'Jour')], ['week', t('Weekly', 'Semaine')], ['month', t('Monthly', 'Mois')],
        ['year', t('Annual', 'Année')], ['custom', t('Custom', 'Personnalisé')],
      ] as const).map(([item, title]) => <button type="button" key={item} className={period === item ? 'selected' : ''} aria-pressed={period === item}
        onClick={() => changed(item, item === 'custom' ? range : defaultRange(item))}>{title}</button>)}
    </div>
    <div className="fields two">
      <label className="field">{t('From', 'Du')}<input type="date" value={range.start} onChange={e => changed('custom', { ...range, start: e.target.value })}/></label>
      <label className="field">{t('Through', 'Au')}<input type="date" min={range.start} value={range.end} onChange={e => changed('custom', { ...range, end: e.target.value })}/></label>
    </div>
  </div>
}

function Summary({ data, range }: { data: FinanceOverview; range: FinanceRange }) {
  const { t, lang } = useLanguage()
  const cards = [
    [t('Issued revenue before tax', 'Revenus facturés avant taxes'), data.revenue_cents, t('After credit notes', 'Après les notes de crédit')],
    [t('Cash collected', 'Encaissements'), data.cash_cents, t('After recorded refunds', 'Après les remboursements enregistrés')],
    [t('Outstanding receivables', 'Créances à recevoir'), data.receivables_cents, data.unpaid_count + ' ' + t('open invoices', 'factures ouvertes')],
    [t('Overdue receivables', 'Créances en retard'), data.overdue_cents, data.overdue_count + ' ' + t('overdue invoices', 'factures en retard')],
    [t('Issued invoices', 'Factures émises'), data.gross_issued_cents, data.issued_count + ' ' + t('issued in period', 'émises pendant la période')],
    [t('Completed and unbilled', 'Livraisons terminées non facturées'), data.unbilled_cents, data.unbilled_count + ' ' + t('completed deliveries', 'livraisons terminées')],
    [t('Operating expenses', 'Dépenses d’exploitation'), data.expenses_cents, t('Recorded expenses', 'Dépenses enregistrées')],
    [t('Operating surplus', 'Excédent d’exploitation'), data.surplus_cents, data.margin_bps === null ?
      t('Margin unavailable', 'Marge indisponible') : new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 2 }).format(data.margin_bps / 10_000)],
  ] as const
  return <>
    <div className="metrics finance-metrics">{cards.map(([name, amount, caption]) => <div className="metric" key={name}>
      <span className="metric-top">{name}</span><strong>{money(amount, lang)}</strong><small>{caption}</small>
    </div>)}</div>
    <div className="detail-grid operations-grid">
      <section className="panel form-section"><h2><BarChart3 size={19}/>{t('Period indicators', 'Indicateurs de la période')}</h2>
        <div className="definition"><span>{t('Average billed delivery', 'Facturation moyenne par livraison')}</span><strong>{money(data.average_delivery_cents, lang)}</strong></div>
        <div className="definition"><span>{t('Approved charges ready to bill', 'Frais approuvés prêts à facturer')}</span><strong>{money(data.unbilled_charges_cents, lang)}</strong></div>
        <div className="definition"><span>{t('Deliveries reserved in drafts', 'Livraisons réservées dans des brouillons')}</span><strong>{data.draft_delivery_count} · {money(data.draft_delivery_cents, lang)}</strong></div>
        <div className="definition"><span>{t('Payments recorded', 'Paiements enregistrés')}</span><strong>{money(data.payments_cents, lang)}</strong></div>
        <div className="definition"><span>{t('Refunds recorded', 'Remboursements enregistrés')}</span><strong>{money(data.refunds_cents, lang)}</strong></div>
        {data.target_cents > 0 && <div className="definition"><span>{t('Revenue against target', 'Revenus par rapport à l’objectif')}</span><strong>{money(data.revenue_cents, lang)} / {money(data.target_cents, lang)}</strong></div>}
        <a className="button outline" href={'/api/commercial/overview.csv?' + rangeQuery(range) + '&lang=' + lang}><Download size={17}/>{t('Export financial CSV', 'Exporter les finances en CSV')}</a>
      </section>
      <section className="panel form-section"><h2>{t('Issued revenue by retailer', 'Revenus facturés par détaillant')}</h2>
        {data.retailers.length ? data.retailers.map(item => <div className="definition" key={item.id}><span>{item.name}</span><strong>{money(item.revenue_cents, lang)}</strong></div>) :
          <Empty title={t('No invoiced revenue in this period', 'Aucun revenu facturé dans cette période')}/>}
      </section>
      <section className="panel form-section"><h2>{t('Billable route revenue by truck', 'Revenus de tournée facturables par camion')}</h2>
        {data.trucks.length ? data.trucks.map(item => <div className="definition" key={item.id}><span>{item.name}</span><strong>{money(item.revenue_cents, lang)}</strong></div>) :
          <Empty title={t('No routes in this period', 'Aucune tournée dans cette période')}/>}
      </section>
    </div>
  </>
}

function RouteCard({ route, reload }: { route: RouteFinance; reload: () => void }) {
  const { t, lang } = useLanguage()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(false)
  const values = [
    [t('Revenue before taxes', 'Revenus avant taxes'), route.expected_cents, route.billable_cents],
    [t('Labour', 'Main-d’œuvre'), route.projected_labour_cents, route.actual_labour_cents],
    [t('Vehicle costs', 'Coûts du véhicule'), route.projected_vehicle_cents, route.recorded_vehicle_cents],
    [t('Allocated overhead', 'Frais indirects répartis'), route.allocated_overhead_cents, route.allocated_overhead_cents],
    [t('Total operating cost', 'Coûts d’exploitation totaux'), route.projected_cost_cents, route.actual_cost_cents],
    [t('Operating surplus', 'Excédent d’exploitation'), route.projected_surplus_cents, route.actual_surplus_cents],
  ] as const
  const numberOrNull = (value: FormDataEntryValue | null) => value === '' ? null : Number(value)
  const perHour = (amount: number | null) => amount === null ? '—' : money(amount, lang)
  const percent = (amount: number | null) => amount === null ? '—' : new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 2 }).format(amount / 10_000)
  return <section className="panel form-section">
    <div className="section-title"><div><h2><Truck size={18}/>{route.name}</h2><p>{route.truck} · {route.date} · {route.deliveries} {t('deliveries', 'livraisons')} · {route.packages} {t('packages', 'colis')}</p></div>
      {route.warning && <span className="badge"><AlertCircle size={14}/>{t('Below target', 'Sous l’objectif')}</span>}</div>
    <table className="comparison-table"><thead><tr>
      <th>{t('Measure', 'Indicateur')}</th><th>{t('Estimated', 'Estimé')}</th><th>{t('Actual / billable', 'Réel / facturable')}</th>
    </tr></thead><tbody>
      {values.map(([name, expected, actual]) => <tr key={name}><th>{name}</th><td>{money(expected, lang)}</td><td>{money(actual, lang)}</td></tr>)}
      <tr><th>{t('Operating margin', 'Marge d’exploitation')}</th><td>{percent(route.projected_margin_bps)}</td><td>{percent(route.actual_margin_bps)}</td></tr>
      <tr><th>{t('Revenue per labour hour', 'Revenu par heure de travail')}</th><td>{perHour(route.estimated_revenue_per_hour_cents)}</td><td>{perHour(route.actual_revenue_per_hour_cents)}</td></tr>
      <tr><th>{t('Total labour hours', 'Heures de travail totales')}</th>
        <td>{((route.estimated_driver_minutes + route.estimated_helper_minutes) / 60).toFixed(2)}</td>
        <td>{route.actual_driver_minutes === null && route.actual_helper_minutes === null ? '—' :
          (((route.actual_driver_minutes ?? 0) + (route.actual_helper_minutes ?? 0)) / 60).toFixed(2)}</td></tr>
      <tr><th>{t('Revenue per stop', 'Revenu par arrêt')}</th><td>{money(route.deliveries ? Math.round(route.expected_cents / route.deliveries) : 0, lang)}</td><td>{money(route.revenue_per_delivery_cents, lang)}</td></tr>
    </tbody></table>
    {route.actual_inputs_incomplete && <p>{t('Actual costs reflect recorded inputs to date.', 'Les coûts réels reflètent les données enregistrées à ce jour.')}</p>}
    <details className="action-details"><summary>{t('Enter labour and vehicle costs', 'Saisir les coûts de main-d’œuvre et du véhicule')}</summary>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        const values = new FormData(e.currentTarget)
        setBusy(true); setError(undefined); setNotice(false)
        const vehicle = (name: string) => values.get(name) === '' ? null : cents(values.get(name))
        void api('/commercial/routes/' + route.id, 'PUT', {
          estimated_driver_minutes: Number(values.get('estimate_driver')), estimated_helper_minutes: Number(values.get('estimate_helper')),
          actual_driver_minutes: numberOrNull(values.get('actual_driver')), actual_helper_minutes: numberOrNull(values.get('actual_helper')),
          estimated_vehicle_cents: vehicle('estimate_vehicle'), actual_vehicle_cents: vehicle('actual_vehicle'),
        }).then(() => { reload(); setNotice(true) }, setError).finally(() => setBusy(false))
      }}>
        <div className="fields two">
          <label className="field">{t('Estimated driver minutes', 'Minutes chauffeur estimées')}<input name="estimate_driver" type="number" min="0" max="1440" required defaultValue={route.estimated_driver_minutes}/></label>
          <label className="field">{t('Actual driver minutes', 'Minutes chauffeur réelles')}<input name="actual_driver" type="number" min="0" max="1440" defaultValue={route.actual_driver_minutes ?? ''}/></label>
          <label className="field">{t('Estimated helper minutes', 'Minutes aide estimées')}<input name="estimate_helper" type="number" min="0" max="1440" required defaultValue={route.estimated_helper_minutes}/></label>
          <label className="field">{t('Actual helper minutes', 'Minutes aide réelles')}<input name="actual_helper" type="number" min="0" max="1440" defaultValue={route.actual_helper_minutes ?? ''}/></label>
          <label className="field">{t('Estimated vehicle cost CAD', 'Coût véhicule estimé CAD')}<input name="estimate_vehicle" type="number" min="0" step=".01"
            defaultValue={route.estimated_vehicle_cents === null ? '' : route.estimated_vehicle_cents / 100}/></label>
          <label className="field">{t('Actual vehicle cost CAD', 'Coût véhicule réel CAD')}<input name="actual_vehicle" type="number" min="0" step=".01"
            defaultValue={route.actual_vehicle_cents === null ? '' : route.actual_vehicle_cents / 100}/></label>
        </div>
        <ErrorNote error={error}/>{notice && <Success>{t('Route costs saved.', 'Coûts de tournée enregistrés.')}</Success>}
        <button className="button primary" disabled={busy}>{t('Save route costs', 'Enregistrer les coûts')}</button>
      </form>
    </details>
  </section>
}

type Tab = 'summary' | 'invoices' | 'expenses' | 'routes' | 'settings' | 'audit'
export function Finance({ account }: { account: Account }) {
  const { t, lang } = useLanguage()
  const staff = account.role === 'admin' || account.role === 'finance'
  const [tab, setTab] = useState<Tab>(staff ? 'summary' : 'invoices')
  const [range, setRange] = useState<FinanceRange>(() => defaultRange('month'))
  const [period, setPeriod] = useState<Period>('month')
  const [refresh, setRefresh] = useState(0)
  const changed = () => setRefresh(value => value + 1)
  const valid = Boolean(range.start && range.end && range.start <= range.end)
  const lookups = useData<FinanceLookups>(staff ? '/commercial/lookups' : null)
  const report = useData<FinanceOverview>(staff && ['summary', 'routes'].includes(tab) && valid ?
    '/commercial/overview?' + rangeQuery(range) : null, refresh)
  const audit = useData<{ number: number; actor_id: string; kind: string; entity_id: string | null; created_at: string }[]>(
    tab === 'audit' ? '/commercial/audit' : null, refresh)
  const auditNames: Record<string, [string, string]> = {
    invoice_drafted: ['Invoice drafted', 'Brouillon créé'], invoice_automatic_draft: ['Scheduled invoice drafted', 'Brouillon planifié créé'],
    invoice_approve: ['Invoice approved', 'Facture approuvée'], invoice_issue: ['Invoice issued', 'Facture émise'],
    invoice_cancel: ['Draft canceled', 'Brouillon annulé'], credit_issued: ['Credit note issued', 'Note de crédit émise'],
    payment_recorded: ['Payment recorded', 'Paiement enregistré'], refund_recorded: ['Refund recorded', 'Remboursement enregistré'],
    expense_recorded: ['Expense recorded', 'Dépense enregistrée'], expense_voided: ['Expense voided', 'Dépense annulée'],
    recurring_expense_created: ['Recurring expense created', 'Dépense récurrente créée'],
    recurring_expense_stopped: ['Recurring expense stopped', 'Dépense récurrente arrêtée'],
    recurring_expenses_posted: ['Recurring expenses posted', 'Dépenses récurrentes comptabilisées'],
    finance_settings_changed: ['Company settings updated', 'Paramètres de l’entreprise modifiés'],
    retailer_billing_changed: ['Billing contract updated', 'Entente de facturation modifiée'],
    charge_rate_changed: ['Charge rate updated', 'Tarif de frais modifié'], charge_rate_removed: ['Charge rate removed', 'Tarif de frais retiré'],
    route_costs_changed: ['Route costs updated', 'Coûts de tournée modifiés'], route_profit_override: ['Profitability warning overridden', 'Dérogation à l’objectif de rentabilité'],
  }
  return <>
    <div className="page-title"><div><h1>{staff ? t('Finance', 'Finances') : t('Invoices and statements', 'Factures et relevés')}</h1>
      <p>{staff ? t('Review revenue, receivables, expenses and route costs.', 'Suivez les revenus, créances, dépenses et coûts de tournée.') :
        t('Download issued invoices and review your balance.', 'Téléchargez vos factures et consultez votre solde.')}</p></div></div>
    {staff && <div className="segmented finance-tabs" role="group" aria-label={t('Finance section', 'Section financière')}>
      {([
        ['summary', t('Overview', 'Aperçu')], ['invoices', t('Invoices', 'Factures')], ['expenses', t('Expenses', 'Dépenses')],
        ['routes', t('Route margins', 'Marges par tournée')], ['settings', t('Settings', 'Paramètres')], ['audit', t('Audit', 'Audit')],
      ] as const).map(([key, label]) => <button key={key} className={tab === key ? 'selected' : ''} aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
    </div>}
    {tab !== 'settings' && tab !== 'audit' && <RangePicker period={period} range={range} changed={(type, value) => { setPeriod(type); setRange(value) }}/>}
    <ErrorNote error={lookups.error || report.error || audit.error}/>
    {!valid && tab !== 'settings' && tab !== 'audit' && <div className="notice error" role="alert">{t('Choose a valid date range.', 'Choisissez une période valide.')}</div>}
    {valid && tab === 'summary' && (report.data ? <Summary data={report.data} range={range}/> : report.loading && <Busy/>)}
    {valid && tab === 'routes' && (report.data?.routes.length ? <div className="ops-stack">
      {report.data.unallocated_expenses_cents > 0 && <div className="notice">{t('Expenses without a matching route', 'Dépenses sans tournée correspondante')} · {money(report.data.unallocated_expenses_cents, lang)}</div>}
      {report.data.routes.map(route => <RouteCard key={route.id} route={route} reload={changed}/>)}
    </div> : report.loading ? <Busy/> : <Empty title={t('No routes in this period', 'Aucune tournée dans cette période')}/>)}
    {valid && tab === 'invoices' && <InvoiceWorkspace account={account} retailers={lookups.data?.retailers ?? []} range={range} refresh={refresh} reload={changed}/>}
    {valid && tab === 'expenses' && (lookups.data ? <FinanceExpenses lookups={lookups.data} range={range} refresh={refresh} reload={changed}/> : <Busy/>)}
    {tab === 'settings' && (lookups.data ? <FinanceSettings retailers={lookups.data.retailers} admin={account.role === 'admin'} refresh={refresh} reload={changed}/> : <Busy/>)}
    {tab === 'audit' && <section className="panel form-section"><h2><Receipt size={19}/>{t('Financial activity', 'Activité financière')}</h2>
      {audit.data?.length ? <ol className="timeline">{audit.data.map(item => <li key={item.number}>
        <div><strong>{auditNames[item.kind]?.[lang === 'en' ? 0 : 1] ?? item.kind}</strong>{item.entity_id && <p className="audit-id">{item.entity_id}</p>}</div>
        <time>{displayDate(item.created_at, lang, true)}</time>
      </li>)}</ol> : audit.loading ? <Busy/> : <Empty title={t('No financial activity recorded', 'Aucune activité financière enregistrée')}/>}
    </section>}
  </>
}
