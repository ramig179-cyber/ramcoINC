import { useState } from 'react'
import type { FormEvent } from 'react'
import { Copy, Plus, Save, X } from 'lucide-react'
import { localDate, rolesForInvitation, services } from '../shared/config.ts'
import type { Account, DispatchOptions, Organization, Rate, RateInput, Service } from '../shared/domain.ts'
import { api, money, RequestError, useData } from './client.ts'
import { Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

const cents = (value: FormDataEntryValue | null) => Math.round(Number(value) * 100)

function RateEditor({ org, rate, reload }: { org: string; rate: Rate; reload: () => void }) {
  const { t, lang, label } = useLanguage()
  const [promo, setPromo] = useState(Boolean(rate.promotion))
  const [tiers, setTiers] = useState(rate.volume_tiers)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const today = localDate()
  const dollars = (name: string, caption: string, value: number) => <label className="field">{caption}<input type="number" min="0" max="10000" step=".01" name={name} defaultValue={value / 100} required /></label>
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(undefined); setSaved(false); setBusy(true)
    const form = new FormData(event.currentTarget)
    const values: RateInput = {
      base_cents: cents(form.get('base')), extra_cents: cents(form.get('extra')), included_pieces: Number(form.get('included')),
      promotion: promo ? { base_cents: cents(form.get('promoBase')), extra_cents: cents(form.get('promoExtra')),
        start: String(form.get('start')), end: String(form.get('end')) } : null,
      volume_tiers: tiers,
    }
    try { await api('/rates/' + org + '/' + rate.service, 'PUT', values); setSaved(true); reload() }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <form className="panel form-section" onSubmit={save}>
    <div className="section-title"><div><h2>{label(rate.service)}</h2><p>{rate.version ? t('Rate version ', 'Version tarifaire ') + rate.version : t('Default rate', 'Tarif par défaut')}</p></div>
      <span className="badge">{money(rate.base_cents, lang)}</span></div>
    <div className="fields three">
      {dollars('base', t('Base price (CAD)', 'Prix de base (CAD)'), rate.base_cents)}
      <label className="field">{t('Pieces included', 'Colis inclus')}<input type="number" name="included" min="0" max="30" required defaultValue={rate.included_pieces} /></label>
      {dollars('extra', t('Price per extra piece (CAD)', 'Prix par colis supplémentaire (CAD)'), rate.extra_cents)}
    </div>
    <label className="checkbox"><input type="checkbox" checked={promo} onChange={e => setPromo(e.target.checked)} />{t('Apply a scheduled promotion', 'Appliquer une promotion planifiée')}</label>
    {promo && <div className="inset"><div className="fields two">
      {dollars('promoBase', t('Promotional base price (CAD)', 'Prix de base promotionnel (CAD)'), rate.promotion?.base_cents ?? rate.base_cents)}
      {dollars('promoExtra', t('Promotional extra piece (CAD)', 'Colis supplémentaire en promotion (CAD)'), rate.promotion?.extra_cents ?? rate.extra_cents)}
      <label className="field">{t('Start date', 'Date de début')}<input type="date" required name="start" defaultValue={rate.promotion?.start ?? today} /></label>
      <label className="field">{t('End date (inclusive)', 'Date de fin (incluse)')}<input type="date" required name="end" defaultValue={rate.promotion?.end ?? today} /></label>
    </div></div>}
    <div className="section-title"><div><h3>{t('Piece-volume discounts', 'Rabais selon le nombre de colis')}</h3>
      <p>{t('Apply the highest eligible tier to the order subtotal.', 'Appliquez le palier admissible le plus élevé au sous-total.')}</p></div>
      <button className="button outline" type="button" disabled={tiers.length >= 10} onClick={() => setTiers([...tiers, { min_pieces: 5, discount_bps: 500 }])}><Plus size={17} />{t('Add tier', 'Ajouter un palier')}</button></div>
    {tiers.map((tier, index) => <div className="tier-row" key={index}>
      <label className="field">{t('Minimum pieces', 'Minimum de colis')}<input type="number" min="1" max="30" required value={Number.isNaN(tier.min_pieces) ? '' : tier.min_pieces}
        onChange={e => setTiers(tiers.map((item, i) => i === index ? { ...item, min_pieces: e.target.valueAsNumber } : item))} /></label>
      <label className="field">{t('Discount (%)', 'Rabais (%)')}<input type="number" min="0" max="100" step=".01" required value={Number.isNaN(tier.discount_bps) ? '' : tier.discount_bps / 100}
        onChange={e => setTiers(tiers.map((item, i) => i === index ? { ...item, discount_bps: Math.round(e.target.valueAsNumber * 100) } : item))} /></label>
      <button className="icon-button" type="button" aria-label={t('Remove tier', 'Retirer le palier')} onClick={() => setTiers(tiers.filter((_, i) => i !== index))}><X size={19} /></button>
    </div>)}
    <ErrorNote error={error} />{saved && <Success>{t('Rate saved.', 'Tarif enregistré.')}</Success>}
    <button className="button primary" disabled={busy}><Save size={17} />{t('Save rate', 'Enregistrer le tarif')}</button>
  </form>
}

export function Pricing() {
  const { t, label } = useLanguage()
  const { data: organizations = [], loading, error } = useData<Organization[]>('/organizations')
  const [organization, setOrganization] = useState('')
  const [service, setService] = useState<Service>('doorstep')
  const [refresh, setRefresh] = useState(0)
  const org = organization || organizations[0]?.id
  const { data, loading: ratesLoading, error: ratesError } = useData<{ rates: Rate[] }> (org ? '/rates?organization=' + org : null, refresh)
  const rate = data?.rates.find(item => item.service === service)
  return <>
    <div className="page-title"><div><h1>{t('Retailer pricing', 'Tarifs détaillants')}</h1><p>{t('Manage base rates, promotions, and piece-volume discounts in CAD.', 'Gérez les tarifs de base, les promotions et les rabais par nombre de colis en CAD.')}</p></div></div>
    <ErrorNote error={error || ratesError} />
    {loading ? <Busy /> : !org ? <section className="panel"><Empty title={t('Add a retailer in Access first.', 'Ajoutez un détaillant dans Accès.')}/></section> : <>
      <label className="field route-picker">{t('Retailer', 'Détaillant')}<select value={org} onChange={event => setOrganization(event.target.value)}>
        {organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></label>
      <div className="segmented settings-tabs" role="group" aria-label={t('Delivery service', 'Service de livraison')}>{services.map(value =>
        <button key={value} className={value === service ? 'selected' : ''} aria-pressed={value === service} onClick={() => setService(value)}>{label(value)}</button>)}</div>
      {ratesLoading && !rate ? <Busy /> : rate && <RateEditor key={org + ':' + service} org={org} rate={rate} reload={() => setRefresh(value => value + 1)} />}
    </>}
  </>
}

export function Access({ account }: { account: Account }) {
  const { t, label } = useLanguage()
  const [refresh, setRefresh] = useState(0)
  const [role, setRole] = useState('retailer')
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [confirmation, setConfirmation] = useState('')
  const { data: users = [], loading } = useData<Account[]>('/accounts', refresh)
  const { data: organizations = [] } = useData<Organization[]>('/organizations', refresh)
  const { data: options } = useData<DispatchOptions>('/dispatch-options', refresh)
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(undefined)
    try { await action(); setRefresh(value => value + 1) } catch (error) { setError(error) } finally { setBusy(false) }
  }
  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = Object.fromEntries(new FormData(form))
    void run(async () => {
      const { token } = await api<{ token: string }>('/invitations', 'POST', { ...data, organization_id: data.organization_id || null })
      setUrl(location.origin + '/invite#' + token); setCopied(false); form.reset()
    })
  }
  function add(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault()
    const form = event.currentTarget
    void run(async () => { await api(path, 'POST', Object.fromEntries(new FormData(form))); form.reset() })
  }
  return <>
    <div className="page-title"><div><h1>{t('Access & setup', 'Accès et configuration')}</h1><p>{t('Manage invitations, retailers, and trucks.', 'Gérez les invitations, les détaillants et les camions.')}</p></div></div>
    <ErrorNote error={error} />
    <div className="detail-grid">
      <section className="panel form-section"><h2>{t('Invite a user', 'Inviter une personne')}</h2>
        <form className="section-form" onSubmit={issue}>
          <label className="field">{t('Full name', 'Nom complet')}<input name="name" required maxLength={100} /></label>
          <label className="field">{t('Email', 'Courriel')}<input type="email" name="email" required /></label>
          <label className="field">{t('Role', 'Rôle')}<select name="role" value={role} onChange={e => setRole(e.target.value)}>
            {rolesForInvitation.map(role => <option value={role} key={role}>{label(role)}</option>)}</select></label>
          {role === 'retailer' && <label className="field">{t('Retailer', 'Détaillant')}<select name="organization_id" required defaultValue="">
            <option value="">{t('Choose a retailer', 'Choisir un détaillant')}</option>{organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></label>}
          <button className="button primary" disabled={busy}>{t('Create invitation', 'Créer l’invitation')}</button>
        </form>
        {url && <div className="inset"><p>{url.includes('/reset#') ?
          t('Share this single-use reset link with the verified account holder. It expires in 30 minutes.',
            'Remettez ce lien à usage unique à la personne vérifiée. Il expire dans 30 minutes.') :
          t('This single-use invitation expires in 48 hours.', 'Cette invitation à usage unique expire dans 48 heures.')}</p>
          <label className="field">{url.includes('/reset#') ? t('Password reset link','Lien de réinitialisation') : t('Invitation link', 'Lien d’invitation')}
            <input readOnly value={url} onFocus={e => e.target.select()} /></label>
          <button className="button outline" onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => setError(new RequestError('server_error')))}><Copy size={16}/>{copied ? t('Copied', 'Copié') : t('Copy link', 'Copier le lien')}</button></div>}
      </section>
      <section className="panel form-section"><h2>{t('Retailers and trucks', 'Détaillants et camions')}</h2>
        <form className="action-form" onSubmit={event => add(event, '/organizations')}><label className="field">{t('Retailer name', 'Nom du détaillant')}<input name="name" required maxLength={100}/></label>
          <button className="button outline" disabled={busy}>{t('Add retailer', 'Ajouter')}</button></form>
        <ul className="plain-list">{organizations.map(org => <li key={org.id}>{org.name}</li>)}</ul>
        <form className="action-form" onSubmit={event => add(event, '/vehicles')}><label className="field">{t('Truck name', 'Nom du camion')}<input name="name" required maxLength={100}/></label>
          <button className="button outline" disabled={busy}>{t('Add truck', 'Ajouter')}</button></form>
        <ul className="plain-list">{options?.vehicles.map(vehicle => <li key={vehicle.id}>{vehicle.name}</li>)}</ul>
      </section>
    </div>
    <section className="panel form-section timeline-panel"><h2>{t('User accounts', 'Comptes utilisateurs')}</h2>
      {loading && !users.length ? <Busy /> : users.map(user => <div className="piece-row user-account-row" key={user.id}><div><strong>{user.name}</strong>
        <span>{label(user.role)} · {user.email} · {user.active ? t('Active', 'Actif') : t('Inactive', 'Inactif')}</span></div>
        {user.id !== account.id && (confirmation === user.id ?
          <div className="actions"><button className="button primary compact" disabled={busy} onClick={() => void run(async () => {
            await api('/accounts/' + user.id, 'PATCH', { active: !user.active }); setConfirmation('')
          })}>{t('Confirm', 'Confirmer')}</button><button className="button outline compact" onClick={() => setConfirmation('')}>{t('Cancel', 'Annuler')}</button></div> :
          <button className="button outline compact" disabled={busy} onClick={() => setConfirmation(user.id)}>
            {user.active ? t('Deactivate', 'Désactiver') : t('Reactivate', 'Réactiver')}</button>)}
        {user.active && user.role!=='admin' && <details className="account-tools"><summary>{t('Recovery and role','Récupération et rôle')}</summary>
          <form className="section-form" onSubmit={event=>{
            event.preventDefault()
            const values=new FormData(event.currentTarget)
            void run(async ()=>{
              const { token }=await api<{token:string}>('/accounts/'+user.id+'/reset','POST',{reason:values.get('reason')})
              setUrl(location.origin+'/reset#'+token);setCopied(false)
            })
          }}>
            <label className="field">{t('Verified identity and recovery reason','Identité vérifiée et motif de récupération')}
              <input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline compact" disabled={busy}>{t('Create verified reset link','Créer un lien de récupération vérifié')}</button>
          </form>
          {['driver','warehouse','finance'].includes(user.role) && <form className="section-form" onSubmit={event=>{
            event.preventDefault()
            const values=new FormData(event.currentTarget)
            void run(async ()=>{await api('/accounts/'+user.id+'/role','PATCH',Object.fromEntries(values))})
          }}>
            <label className="field">{t('Employee role','Rôle de l’employé')}<select name="role" defaultValue={user.role}>
              {(['driver','warehouse','finance'] as const).map(role=><option value={role} key={role}>{label(role)}</option>)}</select></label>
            <label className="field">{t('Reason','Motif')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline compact" disabled={busy}>{t('Save employee role','Enregistrer le rôle')}</button>
          </form>}
        </details>}</div>)}
    </section>
  </>
}
