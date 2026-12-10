import { useState } from 'react'
import type { FormEvent } from 'react'
import { Box, ClipboardList, MapPin, Plus, ScanLine, Search, Truck } from 'lucide-react'
import { warehouseModes } from '../shared/operation-options.ts'
import type { InventoryPiece, InventoryRoute, Location, Movement, WarehouseMode } from '../shared/operations.ts'
import { api, displayDate, useData } from './client.ts'
import { CameraScanner } from './Dispatch.tsx'
import { Badge, Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

type InventoryFilter = 'incoming' | 'storage' | 'all'

export function Warehouse({ admin, refresh, changed }: { admin: boolean; refresh: number; changed: () => void }) {
  const { t, lang, label } = useLanguage()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<InventoryFilter>('incoming')
  const [mode, setMode] = useState<WarehouseMode>('receive')
  const [code, setCode] = useState('')
  const [locationId, setLocationId] = useState('')
  const [site, setSite] = useState('')
  const [routeId, setRouteId] = useState('')
  const [reason, setReason] = useState('')
  const [piece, setPiece] = useState<InventoryPiece>()
  const [history, setHistory] = useState<InventoryPiece>()
  const [operation, setOperation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [saved, setSaved] = useState<{ piece: InventoryPiece; already_done: boolean }>()
  const { data, error: optionsError } = useData<{ locations: Location[]; routes: InventoryRoute[]; warehouses: { id: string; name: string }[] }>('/warehouse/lookups', refresh, 12_000)
  const { data: pieces, loading, error: listError } = useData<InventoryPiece[]>(
    '/warehouse?filter=' + filter + '&q=' + encodeURIComponent(search) + (site ? '&warehouse=' + site : ''), refresh, 12_000)
  const { data: entries, error: historyError } = useData<Movement[]>(history ? '/warehouse/packages/' + history.id + '/movements' : null, refresh)
  const route = data?.routes.find(route => route.id === routeId)
  const locationTitle = (location: Location) => {
    const translated: Record<string, string> = {
      RECEIVING: t('Receiving', 'Réception'), RETURNS: t('Returns', 'Retours'), QUARANTINE: t('Quarantine', 'Quarantaine'),
    }
    return (location.warehouse ? location.warehouse + ' / ' : '') + location.code + ' · ' + (translated[location.code] ?? location.name)
  }
  const needsLocation = mode === 'putaway' || mode === 'transfer'
  const needsReason = mode === 'damage' || mode === 'missing'
  const wrongRoute = mode === 'load' && Boolean(piece && routeId && piece.route_id !== routeId)
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(undefined)
    try { await action() } catch (error) { setError(error) } finally { setBusy(false) }
  }
  function preview(value: string) {
    if (!value.trim() || busy) return
    setCode(value.trim()); setPiece(undefined); setSaved(undefined)
    void run(async () => {
      setPiece(await api<InventoryPiece>('/warehouse/preview', 'POST', { code: value.trim() }))
      setOperation(crypto.randomUUID())
    })
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const result = await api<{ piece: InventoryPiece; already_done: boolean }>('/warehouse/movements', 'POST', {
        mode, code, operation_id: operation, location_id: mode === 'load' ? null : locationId || null,
        route_id: mode === 'load' ? routeId || null : null, warehouse_id: site || undefined, reason,
      })
      setSaved(result); setPiece(undefined); setCode(''); setReason(''); changed()
    })
  }
  return <>
    <div className="page-title"><div><h1>{t('Warehouse', 'Entrepôt')}</h1>
      <p>{t('Receive, locate and verify packages before loading.', 'Recevez, localisez et vérifiez les colis avant le chargement.')}</p></div></div>
    <ErrorNote error={error || optionsError || listError}/>
    <label className="field route-picker">{t('Warehouse site','Site d’entreposage')}<select value={site} onChange={e => { setSite(e.target.value); setLocationId('') }}>
      <option value="">{t('All warehouses','Tous les entrepôts')}</option>{data?.warehouses.map(item =>
        <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <div className="detail-grid operations-grid">
      <section className="panel form-section"><h2><ScanLine size={20}/>{t('Package operations', 'Opérations sur les colis')}</h2>
        <label className="field">{t('Operation', 'Opération')}<select aria-label={t('Operation', 'Opération')} value={mode} disabled={busy} onChange={e => {
          setMode(e.target.value as WarehouseMode); setPiece(undefined); setCode(''); setSaved(undefined); setReason(''); setLocationId('')
        }}>{warehouseModes.map(action => <option key={action} value={action}>{label('warehouse_' + action)}</option>)}</select></label>
        {mode === 'load' && <><label className="field">{t('Truck and route', 'Camion et tournée')}<select aria-label={t('Truck and route', 'Camion et tournée')} value={routeId} onChange={e => setRouteId(e.target.value)}>
          <option value="">{t('Choose a published route', 'Choisir une tournée publiée')}</option>
          {data?.routes.map(item => <option value={item.id} key={item.id}>{item.vehicle} · {item.name}</option>)}
        </select></label>{route && <div className="definition"><span><Truck size={16}/> {t('Truck load', 'Chargement')}</span><strong>{route.loaded}/{route.pieces} · {route.pieces - route.loaded} {t('remaining', 'restants')}</strong></div>}</>}
        {mode !== 'load' && mode !== 'missing' && <label className="field">{t('Storage location', 'Emplacement de stockage')}<select
          aria-label={t('Storage location', 'Emplacement de stockage')} value={locationId} onChange={e => setLocationId(e.target.value)}>
          <option value="">{needsLocation ? t('Choose a location', 'Choisir un emplacement') : t('Use the default location', 'Utiliser l’emplacement par défaut')}</option>
          {data?.locations.map(location => <option key={location.id} value={location.id}>{locationTitle(location)}</option>)}
        </select></label>}
        <CameraScanner key={mode} detected={preview}/>
        <form className="action-form" onSubmit={e => { e.preventDefault(); preview(code) }}>
          <label className="field">{t('Package ID', 'Identifiant du colis')}<input required value={code} maxLength={100} placeholder="PKG-0000001-01"
            onChange={e => { setCode(e.target.value); setPiece(undefined); setSaved(undefined) }}/></label>
          <button className="button outline" disabled={busy}>{t('Find package', 'Trouver le colis')}</button>
        </form>
        {piece && <form className="scan-result" onSubmit={submit}>
          <strong>{piece.reference}</strong><span>{piece.order_reference} · {piece.organization}</span>
          <span>{piece.location ?? label(piece.fulfillment_path)}</span><Badge status={piece.status}/>
          {wrongRoute && <p className="notice error" role="alert">{t('This package is assigned to a different route or is unassigned.', 'Ce colis est affecté à une autre tournée ou n’est pas affecté.')}</p>}
          {needsReason && <label className="field full">{t('Reason', 'Motif')}<textarea required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/></label>}
          <button className="button primary full" disabled={busy || wrongRoute || (needsLocation && !locationId) || (mode === 'load' && !routeId)}>
            {t('Confirm', 'Confirmer')} · {label('warehouse_' + mode)}</button>
        </form>}
        {saved && <Success>{saved.piece.reference} · {saved.already_done ? t('Already recorded', 'Déjà enregistré') : label(saved.piece.status)}</Success>}
      </section>
      <section className="panel form-section"><h2><Box size={20}/>{t('Inventory', 'Inventaire')}</h2>
        <div className="segmented" role="group" aria-label={t('Inventory filter', 'Filtre de l’inventaire')}>
          {([['incoming', t('Incoming', 'Entrant')], ['storage', t('In storage', 'En stockage')], ['all', t('All packages', 'Tous les colis')]] as const).map(([key, title]) =>
            <button key={key} className={filter === key ? 'selected' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{title}</button>)}
        </div>
        <label className="search inventory-search"><Search size={17}/><input value={search} onChange={e => setSearch(e.target.value)}
          aria-label={t('Search inventory', 'Rechercher dans l’inventaire')} placeholder={t('Order, retailer, customer or package', 'Commande, détaillant, client ou colis')}/></label>
        {!pieces && loading ? <Busy/> : !pieces?.length ? <Empty title={t('No matching packages', 'Aucun colis correspondant')}/> :
          <ul className="ops-list">{pieces.map(item => <li key={item.id}>
            <div><strong>{item.reference}</strong><span>{item.order_reference} · {item.organization} · {item.recipient}</span>
              <span>{item.location ? [item.warehouse,item.location].filter(Boolean).join(' / ') : label(item.fulfillment_path)}</span><Badge status={item.status}/></div>
            <button className="button outline" onClick={() => setHistory(item)}><ClipboardList size={17}/>{t('History', 'Historique')}</button>
          </li>)}</ul>}
      </section>
    </div>
    {history && <section className="panel form-section timeline-panel"><div className="section-title"><h2>{history.reference} · {t('Movement history', 'Historique des mouvements')}</h2>
      <button className="button outline" onClick={() => setHistory(undefined)}>{t('Close', 'Fermer')}</button></div>
      <ErrorNote error={historyError}/>
      {entries?.length ? <ol className="timeline">{entries.map(entry => <li key={entry.id}>
        <div><strong>{label(entry.kind)}</strong><span> · {entry.actor}</span><p>{entry.from_location ?? label(entry.from_status)} → {entry.to_location ?? label(entry.to_status)}</p>
          {entry.reason && <p>{entry.reason}</p>}</div><time>{displayDate(entry.created_at, lang, true)}</time>
      </li>)}</ol> : <Empty title={t('No movements recorded yet', 'Aucun mouvement enregistré')}/>}
    </section>}
    {admin && <details className="panel form-section optional timeline-panel"><summary><span><MapPin size={18}/> {t('Add a storage location', 'Ajouter un emplacement')}</span></summary>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        const form = e.currentTarget
        const values = Object.fromEntries(new FormData(form))
        void run(async () => { await api('/warehouse/locations', 'POST', { ...values, warehouse_id: values.warehouse_id || undefined }); form.reset(); changed() })
      }}>
        <div className="fields two"><label className="field">{t('Location code', 'Code d’emplacement')}<input name="code" required placeholder="A-01-02" maxLength={24}/></label>
          <label className="field">{t('Location name', 'Nom de l’emplacement')}<input name="name" required maxLength={80}/></label></div>
        <label className="field">{t('Storage warehouse','Entrepôt de stockage')}<select name="warehouse_id" defaultValue="">
          <option value="">{t('Main warehouse','Entrepôt principal')}</option>{data?.warehouses.map(item =>
            <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button className="button outline" disabled={busy}><Plus size={17}/>{t('Save location', 'Enregistrer l’emplacement')}</button>
      </form>
    </details>}
  </>
}
