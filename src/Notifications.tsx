import { useState } from 'react'
import type { z } from 'zod'
import { notificationChannels, notificationKinds } from '../shared/automation-options.ts'
import type { preferenceInput, templateInput } from '../shared/automation.ts'
import type { Account } from '../shared/domain.ts'
import { api, displayDate, useData } from './client.ts'
import { Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

type Preference = z.infer<typeof preferenceInput>
type Template = z.infer<typeof templateInput>
type History = { notifications: { id: string; reference: string; kind: Template['kind']; channel: Template['channel'];
  language: string; state: string; attempts: number; created_at: string; next_at: string;
  history: { result: string; created_at: string }[] }[];
  responses: { id: string; order_id: string; reference: string; kind: string; service_date: string; requested_date: string | null; created_at: string }[];
}
const eventNames: Record<Template['kind'], readonly [string,string]> = {
  confirmation: ['Order confirmation','Confirmation de commande'], scheduled: ['Delivery scheduled','Livraison planifiée'],
  reminder: ['Delivery reminder','Rappel de livraison'], out_for_delivery: ['Out for delivery','En cours de livraison'],
  approaching: ['Approaching arrival','Arrivée imminente'], completed: ['Completed delivery','Livraison terminée'],
  failed: ['Failed or partial delivery','Livraison échouée ou partielle'],
} as const
const states: Record<string, readonly [string,string]> = {
  pending: ['Pending','En attente'], retry: ['Retry scheduled','Nouvelle tentative planifiée'], simulated: ['Simulated','Simulation'],
  sent: ['Sent','Envoyé'], failed: ['Failed','Échec'], cancelled: ['Cancelled','Annulé'],
  temporary_failure: ['Temporary failure','Échec temporaire'], provider_rejected: ['Provider rejected','Refus du fournisseur'],
  schedule_changed: ['Schedule changed','Horaire modifié'], tracking_unavailable: ['Tracking unavailable','Suivi indisponible'],
  preference_or_contact_changed: ['Preference or contact changed','Préférence ou coordonnées modifiées'],
}
export function Notifications({ account, openOrder, demo }: { account: Account; openOrder: (id: string) => void; demo: boolean }) {
  const { t, lang } = useLanguage()
  const admin = account.role === 'admin'
  const [organization, setOrganization] = useState(account.organization_id ?? '')
  const [kind, setKind] = useState<Template['kind']>('confirmation')
  const [channel, setChannel] = useState<Template['channel']>('email')
  const [language, setLanguage] = useState<Template['language']>(lang)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState<unknown>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const retailers = useData<{ id: string; name: string }[]>(admin ? '/organizations' : null)
  const prefPath = '/automation/notifications/' + organization + '/preferences'
  const settings = useData<Preference>(organization ? prefPath : null, refresh)
  const templates = useData<Template[]>(admin ? '/automation/templates' : null, refresh)
  const logs = useData<History>(admin ? '/automation/history' : null, refresh, 10_000)
  const gps = useData<{ gps_seconds: number }>(admin ? '/gps/settings' : null, refresh)
  const template = templates.data?.find(item => item.kind === kind && item.channel === channel && item.language === language)
  const state = (key: string) => states[key] ? t(...states[key]) : key
  async function run(action: () => Promise<unknown>, text: string) {
    if (busy) return
    setBusy(true); setError(undefined); setMessage('')
    try { await action(); setRefresh(value => value + 1); setMessage(text) } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <>
    <div className="page-title"><div><h1>{t('Notifications','Notifications')}</h1><p>{t('Manage customer messages and delivery responses.',
      'Gérez les messages aux clients et leurs réponses de livraison.')}</p></div></div>
    {demo && <p className="notice">{t('Simulation. Email and SMS stay in Delivery OS.', 'Simulation. Les courriels et les SMS restent dans Delivery OS.')}</p>}
    <ErrorNote error={error || settings.error || templates.error || logs.error || retailers.error || gps.error}/>
    {message && <Success>{message}</Success>}
    <div className="detail-grid operations-grid">
      <section className="panel form-section stack-panel"><h2>{t('Retailer preferences','Préférences du détaillant')}</h2>
        {admin && <label className="field">{t('Retailer','Détaillant')}<select value={organization} onChange={e => setOrganization(e.target.value)}>
          <option value="">{t('Choose a retailer','Choisir un détaillant')}</option>{retailers.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {settings.data && <form className="section-form" key={organization} onSubmit={e => {
          e.preventDefault()
          const values = new FormData(e.currentTarget)
          void run(() => api(prefPath,'PUT',{ language: values.get('language'), channels: values.getAll('channel'),
            events: values.getAll('event'), simulate_failures: Number(values.get('failures') ?? 0) }),
          t('Preferences saved.','Préférences enregistrées.'))
        }}>
          <label className="field">{t('Customer message language','Langue des messages clients')}<select name="language" defaultValue={settings.data.language}>
            <option value="en">English</option><option value="fr">Français</option></select></label>
          <fieldset className="plain-fieldset"><legend>{t('Channels','Canaux')}</legend>{notificationChannels.map(value =>
            <label className="check-line" key={value}><input type="checkbox" name="channel" value={value} defaultChecked={settings.data?.channels.includes(value)}/>
              {value === 'sms' ? 'SMS' : t('Email','Courriel')}</label>)}</fieldset>
          <fieldset className="plain-fieldset"><legend>{t('Events','Événements')}</legend>{notificationKinds.map(value =>
            <label className="check-line" key={value}><input type="checkbox" name="event" value={value} defaultChecked={settings.data?.events.includes(value)}/>
              {t(...eventNames[value])}</label>)}</fieldset>
          {admin && demo && <label className="field">{t('Simulated failures before delivery','Échecs simulés avant la livraison')}
            <input type="number" name="failures" min="0" max="2" defaultValue={settings.data.simulate_failures}/></label>}
          <button className="button primary" disabled={busy}>{t('Save preferences','Enregistrer les préférences')}</button>
        </form>}
      </section>
      {admin && <section className="panel form-section stack-panel"><h2>{t('Message templates','Modèles de message')}</h2>
        <div className="fields two">
          <label className="field">{t('Event','Événement')}<select value={kind} onChange={e => setKind(e.target.value as Template['kind'])}>
            {notificationKinds.map(value => <option key={value} value={value}>{t(...eventNames[value])}</option>)}</select></label>
          <label className="field">{t('Channel','Canal')}<select value={channel} onChange={e => setChannel(e.target.value as Template['channel'])}>
            <option value="email">{t('Email','Courriel')}</option><option value="sms">SMS</option></select></label>
          <label className="field">{t('Language','Langue')}<select value={language} onChange={e => setLanguage(e.target.value as Template['language'])}>
            <option value="en">English</option><option value="fr">Français</option></select></label>
        </div>
        {template && <form key={kind + channel + language} className="section-form" onSubmit={e => {
          e.preventDefault()
          const values = new FormData(e.currentTarget)
          void run(() => api('/automation/templates','PUT',{ kind, channel, language, subject: values.get('subject'), body: values.get('body') }),
            t('Template saved.','Modèle enregistré.'))
        }}><label className="field">{t('Subject','Objet')}<input name="subject" maxLength={160} defaultValue={template.subject}/></label>
          <label className="field">{t('Message','Message')}<textarea name="body" required maxLength={2500} defaultValue={template.body}/></label>
          <p className="field-help">{t('Include {{tracking_url}}. You can also use {{reference}}, {{date}} and {{window}}.',
            'Incluez {{tracking_url}}. Vous pouvez aussi utiliser {{reference}}, {{date}} et {{window}}.')}</p>
          <button className="button outline" disabled={busy}>{t('Save template','Enregistrer le modèle')}</button></form>}
        {gps.data && <form className="section-form" onSubmit={e => {
          e.preventDefault()
          const values = new FormData(e.currentTarget)
          void run(() => api('/gps/settings','PUT',{ gps_seconds: Number(values.get('seconds')) }), t('GPS settings saved.','Paramètres GPS enregistrés.'))
        }}><label className="field">{t('Driver location interval in seconds','Intervalle de position des chauffeurs en secondes')}
          <input name="seconds" type="number" required min="10" max="180" defaultValue={gps.data.gps_seconds}/></label>
          <button className="button outline" disabled={busy}>{t('Save GPS interval','Enregistrer l’intervalle GPS')}</button></form>}
      </section>}
    </div>
    {admin && <>
      <section className="panel form-section stack-panel"><div className="section-title"><h2>{t('Notification history','Historique des notifications')}</h2>
        {demo && <button className="button outline" disabled={busy} onClick={() => void run(() => api('/automation/simulate','POST'),
          t('Simulation checked for pending messages.','La simulation a vérifié les messages en attente.'))}>{t('Process sandbox queue','Traiter la file de test')}</button>}</div>
        {!logs.data?.notifications.length ? <Empty title={t('No messages queued','Aucun message en attente')}/> :
          <ul className="ops-list">{logs.data.notifications.map(item => <li key={item.id}><div>
            <strong>{item.reference} · {t(...eventNames[item.kind])}</strong>
            <span>{item.channel === 'sms' ? 'SMS' : t('Email','Courriel')} · {item.language.toUpperCase()} · {displayDate(item.created_at,lang,true)}</span>
            <span>{state(item.state)} · {item.attempts} {t('attempts','tentatives')}</span>
            {item.history.length > 0 && <details><summary>{t('Attempt history','Historique des tentatives')}</summary>
              {item.history.map((entry,index) => <p key={index}>{displayDate(entry.created_at,lang,true)} · {state(entry.result)}</p>)}</details>}
          </div></li>)}</ul>}
      </section>
      <section className="panel form-section stack-panel"><h2>{t('Delivery responses','Réponses de livraison')}</h2>
        {!logs.data?.responses.length ? <Empty title={t('No customer responses','Aucune réponse client')}/> :
          <ul className="ops-list">{logs.data.responses.map(item => <li key={item.id}><div>
            <strong>{item.reference} · {item.kind === 'confirm' ? t('Date confirmed','Date confirmée') : t('Reschedule requested','Demande de report')}</strong>
            <span>{displayDate(item.service_date,lang)}{item.requested_date && ' → ' + displayDate(item.requested_date,lang)}</span>
            <span>{displayDate(item.created_at,lang,true)}</span></div>
            <button className="button outline" onClick={() => openOrder(item.order_id)}>{t('Open delivery','Ouvrir la livraison')}</button></li>)}</ul>}
      </section>
    </>}
  </>
}
