import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Organization } from '../shared/domain.ts'
import type { ChargeRate, CommercialSettings, RetailerBilling } from '../shared/commercial.ts'
import { billingCadences } from '../shared/commercial-options.ts'
import { commercialLabels } from '../shared/commercial-copy.ts'
import { chargeKinds } from '../shared/operation-options.ts'
import { api, money, useData } from './client.ts'
import { cents } from './InvoiceWorkspace.tsx'
import { Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

function CompanySettings({ settings, admin, reload }: { settings: CommercialSettings; admin: boolean; reload: () => void }) {
  const { t, lang } = useLanguage()
  const [notice, setNotice] = useState(false)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  if (!admin) return <section className="panel form-section"><h2>{t('Company settings', 'Paramètres de l’entreprise')}</h2>
    <p>{t('Approved company targets and tax settings are available to finance staff.', 'Les objectifs et paramètres fiscaux approuvés sont accessibles à l’équipe des finances.')}</p>
    <div className="definition"><span>{t('Forecast revenue target per route', 'Objectif de revenus par tournée')}</span><strong>{money(settings.route_target_cents, lang)}</strong></div>
    <div className="definition"><span>{t('Operating margin target', 'Objectif de marge d’exploitation')}</span><strong>{settings.margin_target_bps / 100}%</strong></div>
  </section>
  const amounts = [
    ['revenue_target_cents', t('Dashboard revenue target (CAD)', 'Objectif de revenus (CAD)')],
    ['route_target_cents', t('Minimum forecast revenue per route (CAD)', 'Revenu prévu minimal par tournée (CAD)')],
    ['driver_hour_cents', t('Driver hourly cost (CAD)', 'Coût horaire du chauffeur (CAD)')],
    ['helper_hour_cents', t('Helper hourly cost (CAD)', 'Coût horaire de l’aide (CAD)')],
    ['vehicle_hour_cents', t('Vehicle hourly cost (CAD)', 'Coût horaire du véhicule (CAD)')],
    ['vehicle_day_cents', t('Vehicle daily cost (CAD)', 'Coût quotidien du véhicule (CAD)')],
  ] as const
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const form = { ...Object.fromEntries(values),
      ...Object.fromEntries(amounts.map(([key]) => [key, cents(values.get(key))])),
      gst_milli_percent: Math.round(Number(values.get('gst_milli_percent')) * 1000),
      qst_milli_percent: Math.round(Number(values.get('qst_milli_percent')) * 1000),
      margin_target_bps: Math.round(Number(values.get('margin_target_bps')) * 100),
    }
    setBusy(true); setError(undefined); setNotice(false)
    try { await api('/commercial/settings', 'PUT', form); reload(); setNotice(true) }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <form className="panel form-section" onSubmit={submit}><h2>{t('Company settings', 'Paramètres de l’entreprise')}</h2>
    <div className="fields two">
      <label className="field">{t('Seller name', 'Nom du fournisseur')}<input name="seller_name" defaultValue={settings.seller_name} required maxLength={120}/></label>
      <label className="field">{t('Seller billing address', 'Adresse de facturation du fournisseur')}<textarea name="seller_address" defaultValue={settings.seller_address} maxLength={320}/></label>
      <label className="field">{t('GST registration number', 'Numéro d’inscription à la TPS')}<input name="gst_number" defaultValue={settings.gst_number} maxLength={40}/></label>
      <label className="field">{t('QST registration number', 'Numéro d’inscription à la TVQ')}<input name="qst_number" defaultValue={settings.qst_number} maxLength={40}/></label>
      <label className="field">{t('GST rate (%)', 'Taux de TPS (%)')}<input name="gst_milli_percent" type="number" min="0" max="100" step=".001" required defaultValue={settings.gst_milli_percent / 1000}/></label>
      <label className="field">{t('QST rate (%)', 'Taux de TVQ (%)')}<input name="qst_milli_percent" type="number" min="0" max="100" step=".001" required defaultValue={settings.qst_milli_percent / 1000}/></label>
      {amounts.map(([key, caption]) => <label className="field" key={key}>{caption}<input name={key} type="number" min="0" step=".01" required defaultValue={settings[key] / 100}/></label>)}
      <label className="field">{t('Minimum projected margin (%)', 'Marge prévue minimale (%)')}<input name="margin_target_bps" type="number"
        min="0" max="100" step=".01" required defaultValue={settings.margin_target_bps / 100}/></label>
    </div>
    <ErrorNote error={error}/>{notice && <Success>{t('Company settings saved.', 'Paramètres de l’entreprise enregistrés.')}</Success>}
    <button className="button primary" disabled={busy}>{t('Save company settings', 'Enregistrer les paramètres')}</button>
  </form>
}

function RetailerTerms({ org, settings, rates, refresh }: { org: string; settings: RetailerBilling; rates: ChargeRate[]; refresh: () => void }) {
  const { t, lang } = useLanguage()
  const [cadence, setCadence] = useState(settings.cadence)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const path = '/commercial/retailers/' + org
  const describe = (key: string) => commercialLabels[key]?.[lang === 'en' ? 0 : 1] ?? key
  async function run(action: () => Promise<unknown>, message: string) {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try { await action(); refresh(); setNotice(message) }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <div className="ops-stack">
    <form className="panel form-section" onSubmit={e => {
      e.preventDefault()
      const values = new FormData(e.currentTarget)
      void run(() => api(path, 'PUT', {
        ...Object.fromEntries(values), cadence, terms_days: Number(values.get('terms_days')), interval_days: Number(values.get('interval_days') ?? settings.interval_days),
        gst_exempt: values.has('gst_exempt'), qst_exempt: values.has('qst_exempt'), automatic_drafts: values.has('automatic_drafts'),
      }), t('Billing contract saved.', 'Entente de facturation enregistrée.'))
    }}>
      <h2>{t('Retailer billing contract', 'Entente de facturation du détaillant')}</h2>
      <div className="fields two">
        <label className="field">{t('Billing name', 'Nom de facturation')}<input name="billing_name" defaultValue={settings.billing_name} maxLength={120}/></label>
        <label className="field">{t('Billing address', 'Adresse de facturation')}<textarea name="billing_address" defaultValue={settings.billing_address} maxLength={320}/></label>
        <label className="field">{t('Billing cycle', 'Cycle de facturation')}<select aria-label={t('Billing cycle', 'Cycle de facturation')} value={cadence}
          onChange={e => setCadence(e.target.value as RetailerBilling['cadence'])}>{billingCadences.map(item => <option key={item} value={item}>{describe(item)}</option>)}</select></label>
        {cadence === 'custom' && <label className="field">{t('Cycle length in days', 'Durée du cycle en jours')}<input name="interval_days" type="number" required min="1" max="366" defaultValue={settings.interval_days}/></label>}
        <label className="field">{t('First billing period start', 'Début de la première période')}<input name="anchor_date" type="date" required defaultValue={settings.anchor_date}/></label>
        <label className="field">{t('Payment terms in days', 'Délai de paiement en jours')}<input name="terms_days" type="number" required min="0" max="365" defaultValue={settings.terms_days}/></label>
        <label className="field">{t('Contract reference', 'Référence de l’entente')}<input name="contract_reference" defaultValue={settings.contract_reference} maxLength={100}/></label>
      </div>
      <label className="field">{t('Internal contract notes', 'Notes internes de l’entente')}<textarea name="contract_notes" defaultValue={settings.contract_notes} maxLength={600}/></label>
      <div className="actions">
        <label className="checkbox"><input type="checkbox" name="gst_exempt" defaultChecked={settings.gst_exempt}/>{t('GST exempt', 'Exonération de TPS')}</label>
        <label className="checkbox"><input type="checkbox" name="qst_exempt" defaultChecked={settings.qst_exempt}/>{t('QST exempt', 'Exonération de TVQ')}</label>
        <label className="checkbox"><input type="checkbox" name="automatic_drafts" defaultChecked={settings.automatic_drafts}/>{t('Prepare drafts automatically', 'Préparer les brouillons automatiquement')}</label>
      </div>
      {settings.drafted_through && <p>{t('Automatic billing processed through', 'Facturation automatique traitée jusqu’au')} {settings.drafted_through}</p>}
      <button className="button primary" disabled={busy}>{t('Save billing contract', 'Enregistrer l’entente')}</button>
    </form>
    <section className="panel form-section"><h2>{t('Configured additional charge rates', 'Tarifs des frais supplémentaires')}</h2>
      <ul className="ops-list">{rates.map(rate => <li key={rate.kind}><div><strong>{describe(rate.kind)}</strong><span>{money(rate.unit_cents, lang)} · {rate.unit_label}</span></div>
        <button className="button outline" disabled={busy} onClick={() => void run(() => api(path + '/charges/' + rate.kind, 'DELETE'),
          t('Rate removed.', 'Tarif retiré.'))}>{t('Remove rate', 'Retirer le tarif')}</button></li>)}</ul>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        const form = e.currentTarget
        const values = new FormData(form)
        void run(async () => {
          await api(path + '/charges', 'PUT', { kind: values.get('kind'), unit_label: values.get('unit_label'), unit_cents: cents(values.get('amount')) })
          form.reset()
        }, t('Additional charge rate saved.', 'Tarif de frais supplémentaires enregistré.'))
      }}>
        <div className="fields three">
          <label className="field">{t('Charge type', 'Type de frais')}<select name="kind">{chargeKinds.map(kind => <option key={kind} value={kind}>{describe(kind)}</option>)}</select></label>
          <label className="field">{t('Unit', 'Unité')}<input name="unit_label" required maxLength={50}/></label>
          <label className="field">{t('Price per unit CAD', 'Prix par unité CAD')}<input name="amount" required type="number" min="0" step=".01"/></label>
        </div>
        <button className="button outline" disabled={busy}>{t('Save charge rate', 'Enregistrer le tarif')}</button>
      </form>
    </section>
    <ErrorNote error={error}/>{notice && <Success>{notice}</Success>}
  </div>
}

export function FinanceSettings({ retailers, admin, refresh, reload }: {
  retailers: Organization[]; admin: boolean; refresh: number; reload: () => void;
}) {
  const { t } = useLanguage()
  const [selected, setSelected] = useState('')
  const org = selected || retailers[0]?.id
  const company = useData<CommercialSettings>('/commercial/settings', refresh)
  const terms = useData<{ billing: RetailerBilling; charge_rates: ChargeRate[] }>(org ? '/commercial/retailers/' + org : null, refresh)
  return <div className="ops-stack">
    <ErrorNote error={company.error || terms.error}/>
    {company.data ? <CompanySettings settings={company.data} reload={reload} admin={admin}/> : <Busy/>}
    <section className="panel form-section">{org ? <label className="field">{t('Retailer', 'Détaillant')}<select value={org} onChange={e => setSelected(e.target.value)}>
      {retailers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> :
      <Empty title={t('Add a retailer to configure its billing contract.', 'Ajoutez un détaillant pour configurer son entente.')}/>}</section>
    {org && (terms.data ? <RetailerTerms key={org} org={org} settings={terms.data.billing} rates={terms.data.charge_rates} refresh={reload}/> : <Busy/>)}
  </div>
}
