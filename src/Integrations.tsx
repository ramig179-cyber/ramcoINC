import { lazy, Suspense, useState } from 'react'
import { Copy, KeyRound, Webhook } from 'lucide-react'
import type { Account } from '../shared/domain.ts'
import { integrationScopes, webhookEvents } from '../shared/integration-options.ts'
import type { KeyMetadata, WebhookDelivery, WebhookSubscription } from '../shared/integration-options.ts'
import { api, displayDate, RequestError, useData } from './client.ts'
import { Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'
const StoreConnections = lazy(async () => ({ default: (await import('./StoreConnections.tsx')).StoreConnections }))

export function Integrations({ account }: { account: Account }) {
  const { t, lang } = useLanguage()
  const [refresh, setRefresh] = useState(0)
  const [selected, setSelected] = useState('')
  const [secret, setSecret] = useState<{ type: 'key' | 'webhook'; value: string }>()
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [outbound, setOutbound] = useState(false)
  const cfg = useData<{ demo: boolean; outbound_webhooks: boolean }>('/config')
  const keys = useData<KeyMetadata[]>('/integrations/keys', refresh)
  const subscriptions = useData<WebhookSubscription[]>('/integrations/webhooks', refresh)
  const logs = useData<WebhookDelivery[]>(selected ? '/integrations/webhooks/' + selected + '/log' : null, refresh, 5_000)
  const staff = account.role === 'admin'
  const scopeLabels: Record<typeof integrationScopes[number], string> = {
    'orders:write': t('Create orders', 'Créer des commandes'), 'orders:read': t('Read order status', 'Lire les statuts'),
    'labels:read': t('Download labels', 'Télécharger les étiquettes'), 'tracking:read': t('Get tracking links', 'Obtenir les liens de suivi'),
  }
  const eventLabels = { 'order.status_changed': t('Order status changed', 'Statut de commande modifié'),
    'delivery.completed': t('Delivery completed', 'Livraison terminée'), 'webhook.test': t('Test event', 'Événement de test') }
  const stateLabels: Record<string, string> = {
    pending: t('Pending', 'En attente'), retry: t('Retry scheduled', 'Nouvelle tentative planifiée'),
    delivered: t('Delivered', 'Livré'), failed: t('Failed', 'Échec'), canceled: t('Canceled', 'Annulé'),
    accepted: t('Accepted', 'Accepté'), http_error: t('HTTP error', 'Erreur HTTP'), network_error: t('Network error', 'Erreur réseau'),
    destination_disabled: t('Destination disabled', 'Destination désactivée'),
  }
  async function run(action: () => Promise<void>, message = '') {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try { await action(); setRefresh(value => value + 1); setNotice(message) }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  const revoke = (path: string, id: string) => confirm === id ? <div className="actions">
    <button className="button primary" disabled={busy} onClick={() => void run(async () => { await api(path + id, 'DELETE'); setConfirm('') },
      t('Access revoked.', 'Accès révoqué.'))}>{t('Confirm revocation', 'Confirmer la révocation')}</button>
    <button className="button outline" onClick={() => setConfirm('')}>{t('Cancel', 'Annuler')}</button>
  </div> : <button className="button outline" onClick={() => setConfirm(id)}>{t('Revoke', 'Révoquer')}</button>
  return <>
    <div className="page-title"><div><h1>{t('Retailer integrations', 'Intégrations détaillants')}</h1>
      <p>{t('Manage scoped API credentials and signed webhooks.', 'Gérez les clés API à portée limitée et les webhooks signés.')}</p></div></div>
    <ErrorNote error={error || cfg.error || keys.error || subscriptions.error || logs.error}/>
    {notice && <Success>{notice}</Success>}
    {secret && <section className="panel form-section stack-panel"><h2>{secret.type === 'key' ?
      t('New API credential', 'Nouvelle clé API') : t('Webhook signing secret', 'Secret de signature du webhook')}</h2>
      <p>{t('Copy this value now and store it securely.', 'Copiez cette valeur maintenant et conservez-la en lieu sûr.')}</p>
      <label className="field">{t('Secret', 'Secret')}<input readOnly value={secret.value} onFocus={e => e.target.select()}/></label>
      <div className="actions"><button className="button outline" onClick={() => void navigator.clipboard.writeText(secret.value).then(
        () => setNotice(t('Copied.', 'Copié.')), () => setError(new RequestError('copy_failed')))}><Copy size={16}/>{t('Copy', 'Copier')}</button>
        <button className="button outline" onClick={() => setSecret(undefined)}>{t('Done', 'Terminé')}</button></div>
    </section>}
    <div className="detail-grid operations-grid">
      <section className="panel form-section"><h2><KeyRound size={19}/>{t('API credentials', 'Clés API')}</h2>
        {keys.data?.length ? <ul className="ops-list">{keys.data.map(key => <li key={key.id}><div>
          <strong>{key.name}</strong><span>{key.prefix}… · {key.scopes.map(scope => scopeLabels[scope]).join(', ')}</span>
          {key.revoked_at ? <span>{t('Revoked', 'Révoquée')}</span> : key.expires_at &&
            <span>{t('Expires ', 'Expire le ')}{displayDate(key.expires_at, lang)}</span>}</div>
          {!key.revoked_at && revoke('/integrations/keys/', key.id)}</li>)}</ul> :
          <Empty title={t('No credentials issued', 'Aucune clé émise')}/>}
        {!staff && <form className="section-form" onSubmit={e => {
          e.preventDefault()
          const form = e.currentTarget
          const values = new FormData(form)
          void run(async () => {
            const key = await api<{ token: string }>('/integrations/keys', 'POST', {
              name: values.get('name'), scopes: values.getAll('scope'), expires_days: values.get('expires') ? Number(values.get('expires')) : null,
            })
            setSecret({ type: 'key', value: key.token }); form.reset()
          })
        }}>
          <label className="field">{t('Credential name', 'Nom de la clé')}<input name="name" required maxLength={80}/></label>
          <label className="field">{t('Expiry in days', 'Durée de validité en jours')}<input name="expires" type="number" defaultValue="90" required min="1" max="365"/></label>
          <fieldset className="finance-fieldset"><legend>{t('API permissions', 'Autorisations de l’API')}</legend>{integrationScopes.map(scope =>
            <label className="checkbox" key={scope}><input type="checkbox" name="scope" value={scope} defaultChecked={scope === 'orders:read'}/>{scopeLabels[scope]}</label>)}</fieldset>
          <button className="button primary" disabled={busy}>{cfg.data?.demo ? t('Create sandbox key', 'Créer une clé de test') : t('Create API key', 'Créer une clé API')}</button>
        </form>}
      </section>
      <section className="panel form-section"><h2><Webhook size={19}/>{t('Signed webhooks', 'Webhooks signés')}</h2>
        {subscriptions.data?.length ? <ul className="ops-list">{subscriptions.data.map(item => <li key={item.id}>
          <div><strong>{item.name}</strong><span>{item.url ?? t('Local sandbox', 'Bac à sable local')}</span>
            <span>{item.events.map(event => eventLabels[event]).join(', ')}</span></div>
          <div className="actions"><button className="button outline" onClick={() => setSelected(item.id)}>{t('Delivery log', 'Journal des livraisons')}</button>
            {!item.revoked_at && <><button className="button outline" disabled={busy} onClick={() => void run(async () => {
              await api('/integrations/webhooks/' + item.id + '/test', 'POST'); setSelected(item.id)
            }, t('Test event queued.', 'Événement de test mis en file.'))}>{t('Send test', 'Envoyer un test')}</button>
              {revoke('/integrations/webhooks/', item.id)}</>}</div>
        </li>)}</ul> : <Empty title={t('No webhook subscriptions', 'Aucun abonnement webhook')}/>}
        {!staff && (cfg.data?.demo || cfg.data?.outbound_webhooks) && <form className="section-form" onSubmit={e => {
          e.preventDefault()
          const form = e.currentTarget
          const values = new FormData(form)
          void run(async () => {
            const hook = await api<{ id: string; signing_secret: string }>('/integrations/webhooks', 'POST', {
              name: values.get('name'), events: values.getAll('event'), url: values.get('url') || null, sandbox_failures: Number(values.get('failures') || 0),
            })
            setSelected(hook.id); setSecret({ type: 'webhook', value: hook.signing_secret }); form.reset()
          })
        }}>
          <label className="field">{t('Subscription name', 'Nom de l’abonnement')}<input name="name" required maxLength={80}/></label>
          {cfg.data.outbound_webhooks && cfg.data.demo && <label className="checkbox"><input type="checkbox" checked={outbound} onChange={e => setOutbound(e.target.checked)}/>
            {t('Use an approved HTTPS receiver', 'Utiliser un destinataire HTTPS approuvé')}</label>}
          {outbound || !cfg.data.demo ? <label className="field">{t('Approved HTTPS destination', 'Destination HTTPS approuvée')}<input name="url" type="url" required maxLength={500}/></label> :
            <label className="field">{t('Simulated failures before success', 'Échecs simulés avant réussite')}<input type="number" name="failures" defaultValue="0" min="0" max="4" required/></label>}
          <fieldset className="finance-fieldset"><legend>{t('Events', 'Événements')}</legend>{webhookEvents.map(event =>
            <label className="checkbox" key={event}><input type="checkbox" name="event" value={event} defaultChecked/>{eventLabels[event]}</label>)}</fieldset>
          <button className="button primary" disabled={busy}>{t('Create subscription', 'Créer l’abonnement')}</button>
        </form>}
      </section>
    </div>
    {selected && <section className="panel form-section stack-panel"><h2>{t('Webhook delivery log', 'Journal des livraisons webhook')}</h2>
      {logs.data?.length ? <ul className="ops-list">{logs.data.map(item => <li key={item.id}><div>
        <strong>{eventLabels[item.kind as keyof typeof eventLabels] ?? item.kind}</strong><span>
          {displayDate(item.created_at, lang, true)} · {stateLabels[item.state] ?? item.state} · {item.attempts} {t('attempts', 'tentatives')}</span>
        {item.log.map(log => <span key={log.attempt}>{displayDate(log.sent_at, lang, true)} · #{log.attempt} · {log.status_code ?? '—'} · {stateLabels[log.outcome] ?? log.outcome}</span>)}
      </div>{item.state === 'retry' && <button className="button outline" disabled={busy} onClick={() => void run(async () => {
        await api('/integrations/deliveries/' + item.id + '/retry', 'POST')
      }, t('Retry queued.', 'Nouvelle tentative mise en file.'))}>{t('Retry now', 'Réessayer maintenant')}</button>}</li>)}</ul> :
        <Empty title={t('No delivery attempts yet', 'Aucune tentative de livraison')}/>}
    </section>}
    <Suspense fallback={<Busy/>}><StoreConnections account={account} demo={Boolean(cfg.data?.demo)}/></Suspense>
  </>
}
