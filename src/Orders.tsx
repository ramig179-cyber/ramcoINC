import { useEffect,useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDownRight, ArrowLeft, ArrowRight, Box, CalendarDays, ChevronDown, ChevronRight, Clock3, MapPin, PackageCheck, Pencil, Plus, Printer, Search, Truck } from 'lucide-react'
import { calculatePrice, services, snapshotRate } from '../shared/config.ts'
import type { Account, Order, OrderDetail, OrderInput, OrderStatus, Organization, Rate } from '../shared/domain.ts'
import type { PickupSite } from '../shared/launch.ts'
import { api, displayDate, money, RequestError, useData } from './client.ts'
import { DeliveryOperations } from './Operations.tsx'
import { Badge, Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

type OrderActions = {
  account: Account
  list: boolean
  refresh: number
  openOrder: (id: string) => void
  create: () => void
  seeAll: () => void
  dispatch: () => void
}
const orderStatuses: OrderStatus[] = ['accepted', 'scheduled', 'out_for_delivery', 'delivered', 'partial', 'failed']

export function Orders({ account, list, refresh, openOrder, create, seeAll, dispatch }: OrderActions) {
  const { t, lang, label } = useLanguage()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<OrderStatus | ''>('')
  const { data: orders = [], error, loading } = useData<Order[]>('/orders?q=' + encodeURIComponent(search), refresh, 15_000)
  const admin = account.role === 'admin'
  const metrics = [
    { label: t('Accepted', 'Acceptées'), icon: Box, status: 'accepted' },
    { label: t('Scheduled', 'Planifiées'), icon: CalendarDays, status: 'scheduled' },
    { label: t('Out for delivery', 'En livraison'), icon: Truck, status: 'out_for_delivery' },
    { label: t('Delivered', 'Livrées'), icon: PackageCheck, status: 'delivered' },
  ]
  const filtered = orders.filter(order => !filter || order.status === filter)
  const visible = list ? filtered : filtered.slice(0, 7)
  return <>
    <div className="page-title">
      <div><div className="date-line"><CalendarDays size={15} />{displayDate(new Date().toISOString(), lang)}</div>
        <h1>{list ? t('Deliveries', 'Livraisons') : admin ? t('Operations overview', 'Vue des opérations') : t('Delivery overview', 'Vue des livraisons')}</h1>
        <p>{list ? t('Find, manage and print labels for your deliveries.', 'Trouvez et gérez vos livraisons, puis imprimez les étiquettes.') :
          admin ? t('Track orders and keep your routes moving.', 'Suivez les commandes et l’avancement des tournées.') :
            t('Create deliveries and follow every package.', 'Créez des livraisons et suivez chaque colis.')}</p>
      </div>
      <button className="button primary" onClick={create}><Plus size={19} />{t('New delivery', 'Nouvelle livraison')}</button>
    </div>
    {!list && <>
      <div className="metrics">{metrics.map(item => <button key={item.status} className={'metric' + (filter === item.status ? ' metric-selected' : '')}
        onClick={() => setFilter(value => value === item.status ? '' : item.status as OrderStatus)} aria-pressed={filter === item.status}>
        <span className="metric-top"><span>{item.label}</span><item.icon size={18} /></span>
        <strong>{loading && !orders.length ? '–' : orders.filter(order => order.status === item.status).length}</strong>
        <ArrowDownRight size={15} className="metric-arrow" />
      </button>)}</div>
      {admin && <div className="dispatch-strip"><span className="dispatch-icon"><Truck size={21} /></span><div>
        <strong>{t('Dispatch board', 'Tableau de répartition')}</strong>
        <span>{t('Assign trucks, sequence stops and publish routes.', 'Affectez les camions, ordonnez les arrêts et publiez les tournées.')}</span>
      </div><button className="button outline compact" onClick={dispatch}>{t('Open dispatch', 'Ouvrir la répartition')}<ArrowRight size={16} /></button></div>}
    </>}
    <section className="panel orders-panel">
      <div className="panel-head">
        <div><h2>{list ? t('All deliveries', 'Toutes les livraisons') : t('Recent deliveries', 'Livraisons récentes')}</h2>
          <p>{t('Orders, destinations, and their latest status.', 'Commandes, destinations et derniers statuts.')}</p></div>
        <div className="table-tools">
          {list && <label className="search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} aria-label={t('Search deliveries', 'Rechercher des livraisons')} placeholder={t('Search deliveries', 'Rechercher')} /></label>}
          <select aria-label={t('Filter by status', 'Filtrer par statut')} value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
            <option value="">{t('All statuses', 'Tous les statuts')}</option>
            {orderStatuses.map(status => <option key={status} value={status}>{label(status)}</option>)}
          </select>
        </div>
      </div>
      <ErrorNote error={error} />
      {loading && !orders.length ? <Busy /> : !visible.length ? <Empty title={t('No deliveries found', 'Aucune livraison trouvée')} /> :
        <table className="delivery-table">
          <thead><tr><th>{t('Delivery', 'Livraison')}</th><th>{t('Destination', 'Destination')}</th><th>{t('Pieces', 'Colis')}</th>
            <th>{t('Status', 'Statut')}</th><th>{t('Estimate', 'Estimation')}</th><th aria-label={t('Open', 'Ouvrir')} /></tr></thead>
          <tbody>{visible.map(order => <tr key={order.id}>
            <td><button className="row-link" onClick={() => openOrder(order.id)}>{order.reference}</button><span>{admin ? order.organization : order.description}</span></td>
            <td><strong>{order.recipient}</strong><span>{order.city}, QC</span></td><td>{order.billable_pieces}</td><td><Badge status={order.status} /></td>
            <td className="strong">{money(order.price_cents, lang)}</td><td><button className="icon-button" onClick={() => openOrder(order.id)} aria-label={t('Open ', 'Ouvrir ') + order.reference}><ChevronRight size={17}/></button></td>
          </tr>)}</tbody>
        </table>}
      {!list && orders.length > 0 && <div className="panel-foot"><button className="text-button" onClick={seeAll}>{t('View all deliveries', 'Voir toutes les livraisons')} <ArrowRight size={16} /></button></div>}
      {list && orders.length === 150 && <div className="panel-foot">{t('Showing up to 150 deliveries. Search by reference to find older orders.', 'Jusqu’à 150 livraisons affichées. Recherchez par référence pour les anciennes commandes.')}</div>}
    </section>
  </>
}

const blankOrder: OrderInput = {
  recipient: '', phone: '', email: '', street: '', unit: '', city: '', postal_code: '', pickup: '', delivery_date: null, window: '',
  service: 'doorstep', description: '', billable_pieces: 1, external_reference: '', instructions: '', handling: '',
  fulfillment_path: 'direct',
}

export function OrderForm({ account, order, back, saved }: { account: Account; order?: OrderDetail; back: () => void; saved: (id: string, created: boolean) => void }) {
  const { t, lang, label,business } = useLanguage()
  const { data: organizations = [] } = useData<Organization[]>(account.role === 'admin' && !order ? '/organizations' : null)
  const { data: retailer }=useData<{ sites:PickupSite[] }>(account.role==='retailer'?'/retailer/profile':null)
  const sites=retailer?.sites.filter(site=>site.active) ?? []
  const [organization, setOrganization] = useState(order?.organization_id ?? '')
  const [form, setForm] = useState<OrderInput>(order ?? { ...blankOrder, pickup: account.organization ?? '' })
  const [requestId] = useState(() => crypto.randomUUID())
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const available=services.filter(service=>business.services?.[service].active!==false || order?.service===service)
  const fallback=available[0]
  useEffect(()=>{
    if (!order && fallback && business.services?.[form.service].active===false) setForm(value=>({...value,service:fallback}))
  },[order,fallback,business.services,form.service])
  const ratesPath = account.role === 'retailer' ? '/rates' : organization ? '/rates?organization=' + organization : null
  const { data: rates, loading: ratesLoading } = useData<{ rates: Rate[]; today: string }>(ratesPath)
  const rate = !ratesLoading && rates?.rates.find(rate => rate.service === form.service)
  const estimated = rate && rates && Number.isFinite(form.billable_pieces) ? calculatePrice(snapshotRate(rate, rates.today), form.billable_pieces) : null
  const shownPrice = order && order.service === form.service ? (order.billable_pieces === form.billable_pieces ? order.price_cents : null) : estimated
  const fields = error instanceof RequestError ? error.fields.map(field => field.replace(/^order\./, '')) : []
  const update = <K extends keyof OrderInput>(key: K, value: OrderInput[K]) => setForm(previous => ({ ...previous, [key]: value }))
  const field = (key: Exclude<keyof OrderInput, 'billable_pieces' | 'service' | 'fulfillment_path'>, name: string, required = false, type = 'text', maxLength = 180) =>
    <label className="field">{name}<input value={form[key] ?? ''} required={required} type={type} maxLength={maxLength}
      aria-invalid={fields.includes(key)} onChange={e => update(key, key === 'delivery_date' ? e.target.value || null : e.target.value)} /></label>
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const result = order ? await api<OrderDetail>('/orders/' + order.id, 'PATCH', { version: order.version, order: form }) :
        await api<OrderDetail>('/orders', 'POST', { organization_id: organization || undefined, request_id: requestId, order: form })
      saved(result.id, !order)
    } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <>
    <button className="text-button breadcrumb" onClick={back}><ArrowLeft size={17} />{t('Back to deliveries', 'Retour aux livraisons')}</button>
    <div className="page-title"><div><h1>{order ? t('Edit delivery', 'Modifier la livraison') : t('New delivery', 'Nouvelle livraison')}</h1>
      <p>{order ? order.reference : t('Enter the destination and the packages to deliver.', 'Indiquez la destination et les colis à livrer.')}</p></div></div>
    <form className="form-layout" onSubmit={submit}>
      <div className="form-main">
        <section className="panel form-section"><h2><MapPin size={19} />{t('Destination', 'Destination')}</h2>
          {account.role === 'admin' && !order && <label className="field">{t('Retailer', 'Détaillant')}<select required value={organization} onChange={e => {
            setOrganization(e.target.value)
            update('pickup', organizations.find(org => org.id === e.target.value)?.name ?? '')
          }}><option value="">{t('Choose a retailer', 'Choisir un détaillant')}</option>{organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></label>}
          {field('recipient', t('Recipient name', 'Nom du destinataire'), true, 'text', 100)}
          <div className="fields two">{field('phone', t('Phone', 'Téléphone'), false, 'tel', 25)}{field('email', t('Email', 'Courriel'), false, 'email', 254)}</div>
          <p className="field-help">{t('Enter at least one contact method.', 'Indiquez au moins un moyen de contact.')}</p>
          <div className="fields address">{field('street', t('Street address', 'Adresse'), true, 'text', 120)}{field('unit', t('Unit', 'Unité'), false, 'text', 30)}</div>
          <div className="fields two">{field('city', t('City', 'Ville'), true, 'text', 80)}{field('postal_code', t('Postal code', 'Code postal'), true, 'text', 7)}</div>
        </section>
        <section className="panel form-section"><h2><Box size={19} />{t('Packages and service', 'Colis et service')}</h2>
          {field('description', t('Item description', 'Description des articles'), true)}
          <div className="fields two">
            <label className="field">{t('Number of physical pieces', 'Nombre de colis physiques')}<input type="number" min="1" max="30" required
              value={Number.isNaN(form.billable_pieces) ? '' : form.billable_pieces} onChange={e => update('billable_pieces', e.target.valueAsNumber)} /></label>
            <label className="field">{t('Delivery service', 'Service de livraison')}<select value={form.service}
              onChange={e => update('service', e.target.value as OrderInput['service'])}>{available.map(service => <option key={service} value={service}>{label(service)}</option>)}</select></label>
          </div>
          {sites.length>0 && <label className="field">{t('Saved pickup location','Lieu de ramassage enregistré')}<select defaultValue="" onChange={e=>{
            const site=sites.find(item=>item.id===e.target.value)
            if (site) update('pickup',[site.address,site.city,site.postal_code].join(', ').slice(0,120))
          }}><option value="">{t('Choose a saved pickup','Choisir un lieu enregistré')}</option>
            {sites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select></label>}
          {field('pickup', t('Pickup location', 'Lieu de ramassage'), true, 'text', 120)}
          <label className="field">{t('Delivery path', 'Parcours de livraison')}<select aria-label={t('Delivery path', 'Parcours de livraison')}
            value={form.fulfillment_path ?? 'direct'} onChange={e => update('fulfillment_path', e.target.value as OrderInput['fulfillment_path'])}>
            <option value="direct">{t('Direct to customer', 'Directement au client')}</option>
            <option value="warehouse">{t('Via warehouse', 'Via l’entrepôt')}</option>
          </select></label>
        </section>
        <details className="panel form-section optional"><summary>{t('Optional details', 'Détails facultatifs')} <ChevronDown size={18} /></summary>
          <div className="fields two">{field('external_reference', t('Retailer reference', 'Référence du détaillant'), false, 'text', 80)}
            {field('delivery_date', t('Requested date', 'Date demandée'), false, 'date')}</div>
          {field('window', t('Requested window', 'Plage horaire demandée'), false, 'text', 70)}{field('handling', t('Handling instructions for label', 'Consignes de manutention pour l’étiquette'), false, 'text', 120)}
          <label className="field">{t('Instructions for driver', 'Consignes au chauffeur')}<textarea maxLength={500} value={form.instructions} onChange={e => update('instructions', e.target.value)} /></label>
        </details>
      </div>
      <aside className="panel form-section form-summary"><h2>{t('Delivery summary', 'Résumé de la livraison')}</h2>
        <div className="definition"><span>{t('Service', 'Service')}</span><strong>{label(form.service)}</strong></div>
        <div className="definition"><span>{t('Pieces', 'Colis')}</span><strong>{form.billable_pieces || '—'}</strong></div>
        <div className="definition total"><span>{t('Estimate before taxes', 'Estimation avant taxes')}</span><strong>{shownPrice === null ? '—' : money(shownPrice, lang)}</strong></div>
        {!order && rate && rates && snapshotRate(rate, rates.today).promotion_applied && <span className="badge">{t('Promotion applied', 'Promotion appliquée')}</span>}
        <ErrorNote error={error} />
        {!available.length && <p>{t('No delivery service is currently available.','Aucun service de livraison n’est disponible.')}</p>}
        <button className="button primary full" disabled={busy || !available.length}><span>{busy ? t('Saving…', 'Enregistrement…') : order ? t('Save changes', 'Enregistrer') : t('Create & print labels', 'Créer et imprimer')}</span>{order ? <ArrowRight size={18} /> : <Printer size={18} />}</button>
      </aside>
    </form>
  </>
}

export function OrderView({ id, account, refresh, justCreated, back, edit, changed, open }: {
  id: string; account: Account; refresh: number; justCreated: boolean; back: () => void; edit: (detail: OrderDetail) => void;
  changed: () => void; open: (id: string) => void;
}) {
  const { t, lang, label } = useLanguage()
  const { data: order, loading, error } = useData<OrderDetail>('/orders/' + id, refresh, 10_000)
  const pdf = '/api/orders/' + id + '/labels.pdf?lang=' + lang
  const packages = order?.packages.filter(piece => piece.status !== 'voided') ?? []
  const editable = order?.status === 'accepted' || (account.role === 'admin' && order?.route_status === 'draft')
  return <>
    <button className="text-button breadcrumb" onClick={back}><ArrowLeft size={17} />{t('Back to deliveries', 'Retour aux livraisons')}</button>
    <ErrorNote error={error} />
    {loading && !order ? <Busy /> : order && <>
      <div className="page-title"><div><Badge status={order.status} /><h1>{order.reference}</h1><p>{order.organization} · {order.description}</p></div>
        <div className="actions">{editable && <button className="button outline" onClick={() => edit(order)}><Pencil size={17} />{t('Edit delivery', 'Modifier')}</button>}
          <a className="button primary" href={pdf} target="_blank" rel="noopener"><Printer size={18} />{t('Print 4×6 labels', 'Imprimer les étiquettes 4×6')}</a></div>
      </div>
      {justCreated && <Success>{t('Delivery created. Your package labels are ready.', 'Livraison créée. Vos étiquettes sont prêtes.')}</Success>}
      <div className="detail-grid">
        <section className="panel form-section"><h2><MapPin size={19} />{t('Delivery details', 'Détails de livraison')}</h2>
          <div className="definition"><span>{t('Recipient', 'Destinataire')}</span><strong>{order.recipient}</strong></div>
          <div className="definition"><span>{t('Address', 'Adresse')}</span><strong>{order.street}{order.unit && ', ' + order.unit}<br/>{order.city}, QC {order.postal_code}</strong></div>
          <div className="definition"><span>{t('Contact', 'Coordonnées')}</span><strong>{[order.phone, order.email].filter(Boolean).join(' · ')}</strong></div>
          <div className="definition"><span>{t('Pickup', 'Ramassage')}</span><strong>{order.pickup}</strong></div>
          <div className="definition"><span>{t('Delivery path', 'Parcours de livraison')}</span><strong>{label(order.fulfillment_path)}</strong></div>
          <div className="definition"><span>{t('Service', 'Service')}</span><strong>{label(order.service)}</strong></div>
          <div className="definition"><span>{t('Requested date', 'Date demandée')}</span><strong>{order.delivery_date ? displayDate(order.delivery_date, lang) : '—'} {order.window}</strong></div>
          <div className="definition total"><span>{t('Estimate before taxes', 'Estimation avant taxes')}</span><strong>{money(order.price_cents, lang)}</strong></div>
        </section>
        <section className="panel form-section"><h2><Box size={19} />{t('Packages', 'Colis')} <span className="count">{packages.length}</span></h2>
          {packages.map(piece => <div className="piece-row" key={piece.id}><div><strong>{piece.reference}</strong><Badge status={piece.status}/></div>
            <a className="icon-button" href={pdf + '&piece=' + piece.id} target="_blank" rel="noopener" aria-label={t('Print label ', 'Imprimer l’étiquette ') + piece.reference}><Printer size={18}/></a></div>)}
          <a className="text-button" href={pdf + '&paper=letter'} target="_blank" rel="noopener">{t('Print on letter paper', 'Imprimer sur papier lettre')} <ArrowRight size={15} /></a>
        </section>
      </div>
      <DeliveryOperations order={order} admin={account.role === 'admin'} refresh={refresh} changed={changed} open={open}/>
      <section className="panel form-section timeline-panel"><h2><Clock3 size={19} />{t('Delivery history', 'Historique de livraison')}</h2>
        <ol className="timeline">{order.events.map(event => <li key={event.number}><div><strong>{label(event.kind)}</strong>
          {event.package_reference && <span> · {event.package_reference}</span>}{event.actor && <span> · {event.actor}</span>}
          {typeof event.details.reason === 'string' && event.details.reason && <p>{event.details.reason}</p>}</div><time>{displayDate(event.created_at, lang, true)}</time></li>)}</ol>
      </section>
    </>}
  </>
}
