import { useState } from 'react'
import { Store } from 'lucide-react'
import type { StoreConnector } from '../shared/automation.ts'
import type { Account } from '../shared/domain.ts'
import { services } from '../shared/domain.ts'
import { api, displayDate, RequestError, useData } from './client.ts'
import { ErrorNote, Success, useLanguage } from './ui.tsx'

type Log = { id: number; name: string; external_id: string | null; order_id: string | null; result: string; created_at: string }
const names = { shopify: 'Shopify', woocommerce: 'WooCommerce' }
const statusLabels: Record<string, readonly [string,string]> = {
  imported: ['Imported','Importée'], duplicate: ['Duplicate ignored','Doublon ignoré'],
  invalid_order: ['Invalid delivery details','Données de livraison invalides'],
  store_mapping_required: ['Service mapping required','Correspondance de service requise'],
  retailer_unavailable: ['Retailer account unavailable','Compte détaillant indisponible'],
}
const lines = (values?: Record<string,string>) => Object.entries(values ?? {}).map(([key,value]) => key + '=' + value).join('\n')
function mappings(values: FormData, name: string) {
  const pairs: [string,string][] = []
  for (const line of String(values.get(name) ?? '').split(/\r?\n/).filter(line => line.trim())) {
    const parts = line.split('=').map(part => part.trim())
    if (parts.length !== 2 || !parts[0] || !services.some(service => service === parts[1])) throw new RequestError('store_mapping_required')
    pairs.push([parts[0], parts[1]])
  }
  return Object.fromEntries(pairs)
}
function sample(store: StoreConnector, external: string) {
  const firstProduct = Object.keys(store.profile.products)[0] ?? 'DEMO-SKU'
  const firstShipping = Object.keys(store.profile.shipping)[0] ?? 'demo-freight'
  const address = { first_name: 'Camille', last_name: 'Exemple', city: 'Montréal', country: 'CA', phone: '514-555-0145' }
  const item = { sku: firstProduct, name: 'Fictional floor lamp', quantity: 2 }
  return store.provider === 'shopify' ? {
    id: external, email: 'camille@example.test', note: 'Fictional delivery, use the front entrance.',
    shipping_address: { ...address, address1: '12 rue Exemple', zip: 'H2T 2S8', province_code: 'QC' },
    shipping_lines: [{ code: firstShipping }], line_items: [item],
  } : {
    id: external, billing: { email: 'camille@example.test' }, customer_note: 'Fictional delivery, use the front entrance.',
    shipping: { ...address, address_1: '12 rue Exemple', postcode: 'H2T 2S8', state: 'QC' },
    shipping_lines: [{ method_id: firstShipping }], line_items: [item],
  }
}
export function StoreConnections({ account, demo }: { account: Account; demo: boolean }) {
  const { t, lang } = useLanguage()
  const admin = account.role === 'admin'
  const [tenant, setTenant] = useState(account.organization_id ?? '')
  const [refresh, update] = useState(0)
  const [selected, select] = useState('')
  const [provider, setProvider] = useState<StoreConnector['provider']>('shopify')
  const [secret, setSecret] = useState<{ id: string; value: string; provider: StoreConnector['provider'] }>()
  const [error, setError] = useState<unknown>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [revoke, setRevoke] = useState(false)
  const path = '/integrations/stores'
  const suffix = admin ? '?organization=' + tenant : ''
  const organizations = useData<{ id: string; name: string }[]>(admin ? '/organizations' : null)
  const stores = useData<{ connectors: StoreConnector[]; activity: Log[] }>(tenant ? path + suffix : null, refresh)
  const store = stores.data?.connectors.find(item => item.id === selected)
  const status = (value: string) => statusLabels[value] ? t(...statusLabels[value]) : value
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(undefined); setMessage('')
    try { await action(); update(value => value + 1) } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <section className="panel form-section stack-panel"><div className="section-title"><div>
    <h2><Store size={20}/> {t('Shopify and WooCommerce','Shopify et WooCommerce')}</h2>
    <p>{t('Configure service mappings and verify signed order imports with fictional stores.',
      'Configurez les correspondances de services et vérifiez les imports signés avec des boutiques fictives.')}</p></div>
    <a className="button outline" href="/api/integrations/guide" target="_blank" rel="noopener noreferrer">{t('API guide','Guide API')}</a></div>
    <ErrorNote error={error || organizations.error || stores.error}/>
    {message && <Success>{message}</Success>}
    {admin && <label className="field">{t('Store retailer','Détaillant de la boutique')}<select value={tenant} onChange={e => {
      setTenant(e.target.value); select(''); setSecret(undefined); setRevoke(false)
    }}><option value="">{t('Choose a retailer','Choisir un détaillant')}</option>{organizations.data?.map(item =>
      <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
    {tenant && <>
      <label className="field">{t('Store connection','Connexion de boutique')}<select value={selected} onChange={e => {
        select(e.target.value); setSecret(undefined); setRevoke(false)
      }}><option value="">{t('New simulated store','Nouvelle boutique simulée')}</option>{stores.data?.connectors.map(item =>
        <option key={item.id} value={item.id}>{item.name} · {names[item.provider]}{!item.active && ' · ' + t('Revoked','Révoquée')}</option>)}</select></label>
      {(!selected || store?.active) && <form className="section-form" key={selected} onSubmit={e => {
        e.preventDefault()
        const fields = new FormData(e.currentTarget)
        void run(async () => {
          const platform = store?.provider ?? provider
          const response = await api<{ id: string; signing_secret?: string }>(path + (selected ? '/' + selected : '') + suffix,
            selected ? 'PUT' : 'POST', { name: fields.get('name'), provider: platform, profile: {
              source: fields.get('source'), pickup: fields.get('pickup'), fulfillment_path: fields.get('path'),
              products: mappings(fields,'products'), shipping: mappings(fields,'shipping'),
            } })
          if (response.signing_secret) setSecret({ id: response.id, value: response.signing_secret, provider: platform })
          select(response.id); setMessage(t('Connection saved.','Connexion enregistrée.'))
        })
      }}>
        <div className="fields two">
          <label className="field">{t('Platform','Plateforme')}<select value={store?.provider ?? provider} disabled={Boolean(store)}
            onChange={e => setProvider(e.target.value as StoreConnector['provider'])}><option value="shopify">Shopify</option>
            <option value="woocommerce">WooCommerce</option></select></label>
          <label className="field">{t('Store name','Nom de la boutique')}<input name="name" required maxLength={80} defaultValue={store?.name}/></label>
          <label className="field">{t('Store domain','Domaine de la boutique')}<input name="source" required maxLength={150}
            placeholder="fictional-store.example.test" defaultValue={store?.profile.source}/></label>
          <label className="field">{t('Pickup name or address','Nom ou adresse de ramassage')}<input name="pickup" required maxLength={80} defaultValue={store?.profile.pickup}/></label>
          <label className="field">{t('Fulfillment path','Mode de traitement')}<select name="path" defaultValue={store?.profile.fulfillment_path ?? 'direct'}>
            <option value="direct">{t('Direct','Direct')}</option><option value="warehouse">{t('Through warehouse','Via l’entrepôt')}</option></select></label>
        </div>
        <div className="fields two">
          <label className="field">{t('Product SKU or ID mappings','Correspondances de SKU ou d’identifiants de produit')}
            <textarea name="products" rows={3} maxLength={3000} defaultValue={store ? lines(store.profile.products) : 'DEMO-SKU=doorstep'}/></label>
          <label className="field">{t('Shipping method mappings','Correspondances des modes d’expédition')}
            <textarea name="shipping" rows={3} maxLength={3000} defaultValue={store ? lines(store.profile.shipping) : ''}/></label>
        </div>
        <p className="field-help">{t('Use one code=service per line. Services: doorstep, room, white_glove. A mapped shipping method takes priority.',
          'Utilisez un code=service par ligne. Services : doorstep, room, white_glove. Un mode d’expédition configuré est prioritaire.')}</p>
        <button className="button primary" disabled={busy}>{t('Save store connection','Enregistrer la connexion')}</button>
      </form>}
      {secret && <div className="inset stack-panel">
        <label className="field">{t('One-time sandbox signing secret','Secret de signature de test à affichage unique')}
          <input readOnly value={secret.value} onFocus={e => e.target.select()}/></label>
        <code>{'/api/sandbox/stores/' + secret.provider + '/' + secret.id}</code>
        <button className="button outline" onClick={() => setSecret(undefined)}>{t('Hide secret','Masquer le secret')}</button>
      </div>}
      {store?.active && <div className="inset stack-panel">
        {demo && <form className="action-form" key={store.id} onSubmit={e => {
          e.preventDefault()
          const external = String(new FormData(e.currentTarget).get('external'))
          void run(async () => {
            const result = await api<{ result: string }>(path + '/' + store.id + '/simulate' + suffix,'POST',
              { payload: sample(store, external), receipt: crypto.randomUUID() })
            setMessage(status(result.result))
          })
        }}><label className="field">{t('Fictional order ID','Identifiant de commande fictive')}<input name="external" required
          pattern="[A-Za-z0-9_\-]{1,70}" defaultValue={'demo-' + Date.now()} /></label>
          <button className="button outline" disabled={busy}>{t('Simulate signed order','Simuler une commande signée')}</button></form>}
        <button className="button outline" disabled={busy} onClick={() => revoke ? void run(async () => {
          await api(path + '/' + store.id + suffix,'DELETE'); setRevoke(false); setSecret(undefined)
        }) : setRevoke(true)}>{revoke ? t('Confirm connection revocation','Confirmer la révocation de la connexion') :
          t('Revoke store connection','Révoquer la connexion')}</button>
      </div>}
      {!!stores.data?.activity.length && <><h3>{t('Store activity','Activité des boutiques')}</h3><ul className="ops-list">
        {stores.data.activity.map(entry => <li key={entry.id}><div><strong>{entry.name} · {status(entry.result)}</strong>
          <span>{entry.external_id ?? '—'} · {displayDate(entry.created_at,lang,true)}</span></div></li>)}</ul></>}
    </>}
  </section>
}
