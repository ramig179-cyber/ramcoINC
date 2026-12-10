import { useState } from 'react'
import type { FormEvent } from 'react'
import { MapPin, Route as RouteIcon } from 'lucide-react'
import { merchandiseTypes } from '../shared/automation-options.ts'
import type { DeliveryProfile, PlanWarning, Point, RoutePlan, RoutePlanInput, VehicleProfile, WarehouseSite, Zone } from '../shared/automation.ts'
import { localDate } from '../shared/config.ts'
import type { Order, Route } from '../shared/domain.ts'
import { api, money, RequestError, useData } from './client.ts'
import { ErrorNote, Success, useLanguage } from './ui.tsx'

type Catalog = { warehouses: WarehouseSite[]; zones: Zone[]; vehicles: { id: string; name: string; planning: Partial<VehicleProfile> }[] }
type Group = { name: string; point: Point | null; orders: { id: string; reference: string; organization: string; pieces: number; located: boolean }[] }
const string = (values: FormData, name: string) => String(values.get(name) ?? '').trim()
const number = (values: FormData, name: string) => Number(string(values, name))
function point(values: FormData, prefix: string) {
  const lat = string(values, prefix + '_lat')
  const lng = string(values, prefix + '_lng')
  if (!lat && !lng) return null
  if (!lat || !lng) throw new RequestError('invalid_fields')
  return { lat: Number(lat), lng: Number(lng) }
}
function Coordinates({ name, value }: { name: string; value?: Point | null }) {
  const { t } = useLanguage()
  return <div className="fields two">
    <label className="field">{t('Latitude', 'Latitude')}<input type="number" step="any" min="-90" max="90" name={name + '_lat'} defaultValue={value?.lat}/></label>
    <label className="field">{t('Longitude', 'Longitude')}<input type="number" step="any" min="-180" max="180" name={name + '_lng'} defaultValue={value?.lng}/></label>
  </div>
}
function WarehouseSelect({ locations, selected, required = false }: { locations: WarehouseSite[]; selected?: string | null; required?: boolean }) {
  const { t } = useLanguage()
  return <label className="field">{t('Warehouse or route depot', 'Entrepôt ou dépôt de la tournée')}
    <select name="warehouse_id" defaultValue={selected ?? ''} required={required}><option value="">{t('Choose a site', 'Choisir un site')}</option>
      {locations.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
}
const merchandiseNames: Record<typeof merchandiseTypes[number], readonly [string,string]> = {
  standard: ['Standard','Standard'], fragile: ['Fragile','Fragile'], oversized: ['Oversized','Hors format'],
  upright: ['Keep upright','Garder debout'], appliance: ['Appliance','Électroménager'],
} as const
const sizes = [
  ['weight_kg','Weight (kg)','Poids (kg)'],['length_cm','Length (cm)','Longueur (cm)'],
  ['width_cm','Width (cm)','Largeur (cm)'],['height_cm','Height (cm)','Hauteur (cm)'],
] as const

function CatalogSettings({ data, orderList, changed }: { data: Catalog; orderList: Order[]; changed: () => void }) {
  const { t } = useLanguage()
  const [siteId, selectSite] = useState('')
  const [zoneId, selectZone] = useState('')
  const [truckId, selectTruck] = useState('')
  const [orderId, selectOrder] = useState('')
  const [error, setError] = useState<unknown>()
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const details = useData<{ profile: DeliveryProfile | null }>(orderId ? '/planning/orders/' + orderId : null)
  const site = data.warehouses.find(item => item.id === siteId)
  const zone = data.zones.find(item => item.id === zoneId)
  const truck = data.vehicles.find(item => item.id === truckId)
  const order = orderList.find(item => item.id === orderId)
  const profile = details.data?.profile
  function save(event: FormEvent<HTMLFormElement>, action: (fields: FormData) => Promise<unknown>) {
    event.preventDefault()
    if (saving) return
    setSaving(true); setError(undefined); setSaved(false)
    const fields = new FormData(event.currentTarget)
    void Promise.resolve().then(() => action(fields)).then(() => { setSaved(true); changed() }, setError).finally(() => setSaving(false))
  }
  return <details className="panel form-section stack-panel">
    <summary>{t('Planning setup', 'Configuration de la planification')}</summary>
    <ErrorNote error={error || details.error}/>
    {saved && <Success>{t('Planning details saved.', 'Données de planification enregistrées.')}</Success>}
    <div className="detail-grid operations-grid">
      <section className="inset"><h3>{t('Warehouses and depots', 'Entrepôts et dépôts')}</h3>
        <label className="field">{t('Warehouse record', 'Fiche d’entrepôt')}<select value={siteId} onChange={e => selectSite(e.target.value)}>
          <option value="">{t('New warehouse', 'Nouvel entrepôt')}</option>{data.warehouses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <form key={siteId} className="section-form" onSubmit={e => save(e, fields => api('/planning/warehouses' + (siteId ? '/' + siteId : ''),
          siteId ? 'PUT' : 'POST', { name: string(fields, 'name'), point: point(fields, 'site') }))}>
          <label className="field">{t('Site name', 'Nom du site')}<input name="name" maxLength={80} required defaultValue={site?.name}/></label>
          <Coordinates name="site" value={site?.point}/>
          <button className="button outline" disabled={saving}>{t('Save warehouse', 'Enregistrer l’entrepôt')}</button></form></section>
      <section className="inset"><h3>{t('Delivery zones', 'Zones de livraison')}</h3>
        <label className="field">{t('Zone record', 'Fiche de zone')}<select value={zoneId} onChange={e => selectZone(e.target.value)}>
          <option value="">{t('New zone', 'Nouvelle zone')}</option>{data.zones.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <form key={zoneId} className="section-form" onSubmit={e => save(e, fields => api('/planning/zones' + (zoneId ? '/' + zoneId : ''),
          zoneId ? 'PUT' : 'POST', { name: string(fields, 'name'), point: point(fields, 'zone'),
            prefixes: string(fields,'prefixes').split(/[\s,]+/).filter(Boolean), warehouse_id: string(fields,'warehouse_id') || null }))}>
          <label className="field">{t('Zone name', 'Nom de la zone')}<input name="name" maxLength={80} required defaultValue={zone?.name}/></label>
          <label className="field">{t('Postal prefixes, separated by commas', 'Préfixes postaux séparés par des virgules')}
            <input name="prefixes" required placeholder="H2T, H2V" defaultValue={zone?.prefixes.join(', ')}/></label>
          <Coordinates name="zone" value={zone?.point}/><WarehouseSelect locations={data.warehouses} selected={zone?.warehouse_id}/>
          <button className="button outline" disabled={saving}>{t('Save zone', 'Enregistrer la zone')}</button></form></section>
      <section className="inset"><h3>{t('Truck capacity', 'Capacité du camion')}</h3>
        <label className="field">{t('Choose truck to configure', 'Camion à configurer')}<select value={truckId} onChange={e => selectTruck(e.target.value)}>
          <option value="">{t('Choose a truck', 'Choisir un camion')}</option>{data.vehicles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {truck && <form key={truckId} className="section-form" onSubmit={e => save(e, fields => api('/planning/vehicles/' + truckId, 'PUT', {
          type: string(fields,'type'), pieces: number(fields,'pieces'), weight_kg: number(fields,'weight_kg'), volume_m3: number(fields,'volume_m3'),
          length_cm: number(fields,'length_cm'), width_cm: number(fields,'width_cm'), height_cm: number(fields,'height_cm'),
          max_minutes: number(fields,'max_minutes'), merchandise: fields.getAll('merchandise'),
        }))}>
          <label className="field">{t('Vehicle type', 'Type de véhicule')}<input name="type" required maxLength={80} defaultValue={truck.planning.type}/></label>
          <div className="fields two">
            {([...sizes, ['pieces','Maximum pieces','Maximum de pièces'],['volume_m3','Capacity (m³)','Capacité (m³)'],
              ['max_minutes','Maximum route minutes','Durée maximale en minutes']] as const).map(([key,en,fr]) =>
              <label className="field" key={key}>{t(en,fr)}<input name={key} type="number" step="any" min="0.01" required defaultValue={truck.planning[key]}/></label>)}
          </div>
          <fieldset className="plain-fieldset"><legend>{t('Allowed merchandise','Marchandises autorisées')}</legend>
            {merchandiseTypes.map(key => <label key={key} className="check-line"><input type="checkbox" name="merchandise" value={key}
              defaultChecked={truck.planning.merchandise?.includes(key) ?? true}/>{t(...merchandiseNames[key])}</label>)}</fieldset>
          <button className="button outline" disabled={saving}>{t('Save capacity','Enregistrer la capacité')}</button></form>}</section>
      <section className="inset"><h3>{t('Delivery planning details','Données de planification de la livraison')}</h3>
        <label className="field">{t('Delivery to configure','Livraison à configurer')}<select value={orderId} onChange={e => selectOrder(e.target.value)}>
          <option value="">{t('Choose a delivery','Choisir une livraison')}</option>{orderList.filter(item => ['accepted','scheduled'].includes(item.status))
            .map(item => <option key={item.id} value={item.id}>{item.reference} · {item.city}</option>)}</select></label>
        {details.data && order && <DeliveryFields key={orderId} order={order} profile={profile} locations={data.warehouses} busy={saving} submit={save}/>}
      </section>
    </div>
  </details>
}

function DeliveryFields({ order, profile, locations, busy, submit }: { order: Order; profile?: DeliveryProfile | null;
  locations: WarehouseSite[]; busy: boolean; submit: (event: FormEvent<HTMLFormElement>, save: (fields: FormData) => Promise<unknown>) => void }) {
  const { t } = useLanguage()
  const [lots, setLots] = useState(Math.max(1, profile?.packages.length ?? 0))
  return <form className="section-form" onSubmit={e => submit(e, fields => {
    const packages = Array.from({ length: lots }, (_, index) => ({
      quantity: number(fields, 'quantity_' + index), weight_kg: number(fields, 'weight_kg_' + index),
      length_cm: number(fields, 'length_cm_' + index), width_cm: number(fields, 'width_cm_' + index),
      height_cm: number(fields, 'height_cm_' + index),
    })).filter(item => item.quantity || item.weight_kg || item.length_cm || item.width_cm || item.height_cm)
    if (packages.length && packages.reduce((sum, item) => sum + item.quantity, 0) !== order.billable_pieces) throw new RequestError('planning_piece_total')
    return api('/planning/orders/' + order.id, 'PUT', {
      point: point(fields,'dropoff'), pickup_point: point(fields,'pickup'), warehouse_id: string(fields,'warehouse_id') || null,
      merchandise: string(fields,'merchandise'), service_minutes: number(fields,'service_minutes'), pickup_minutes: number(fields,'pickup_minutes'),
      window_start: string(fields,'start') || null, window_end: string(fields,'end') || null, packages,
    })
  })}>
    <fieldset className="plain-fieldset"><legend>{t('Delivery coordinates','Coordonnées de livraison')}</legend><Coordinates name="dropoff" value={profile?.point}/></fieldset>
    <fieldset className="plain-fieldset"><legend>{t('Retailer pickup coordinates','Coordonnées de ramassage chez le détaillant')}</legend><Coordinates name="pickup" value={profile?.pickup_point}/></fieldset>
    <WarehouseSelect locations={locations} selected={profile?.warehouse_id}/>
    <div className="fields two">
      <label className="field">{t('Delivery service minutes','Minutes de service à la livraison')}<input type="number" name="service_minutes"
        min="1" max="240" required defaultValue={profile?.service_minutes ?? (order.service === 'white_glove' ? 45 : order.service === 'room' ? 25 : 15)}/></label>
      <label className="field">{t('Pickup minutes','Minutes de ramassage')}<input type="number" name="pickup_minutes" min="1" max="240" required defaultValue={profile?.pickup_minutes ?? 10}/></label>
      <label className="field">{t('Delivery window starts','Début de la plage de livraison')}<input type="time" name="start" defaultValue={profile?.window_start ?? ''}/></label>
      <label className="field">{t('Delivery window ends','Fin de la plage de livraison')}<input type="time" name="end" defaultValue={profile?.window_end ?? ''}/></label>
    </div>
    <label className="field">{t('Merchandise type','Type de marchandise')}<select name="merchandise" defaultValue={profile?.merchandise ?? 'standard'}>
      {merchandiseTypes.map(key => <option key={key} value={key}>{t(...merchandiseNames[key])}</option>)}</select></label>
    <p className="field-help">{t('Enter measurements per piece. Combine identical packages in one row.', 'Saisissez les mesures par colis. Regroupez les colis identiques sur une ligne.')}</p>
    {Array.from({ length: lots }, (_, index) => <fieldset className="plain-fieldset" key={index}>
      <legend>{t('Package group','Groupe de colis')} {index + 1}</legend><div className="fields two">
        <label className="field">{t('Pieces','Colis')}<input type="number" name={'quantity_' + index} min="1" max={order.billable_pieces}
          defaultValue={profile?.packages[index]?.quantity}/></label>
        {sizes.map(([key,en,fr]) => <label className="field" key={key}>{t(en,fr)}<input name={key + '_' + index}
          type="number" step="any" min="0.01" defaultValue={profile?.packages[index]?.[key]}/></label>)}</div></fieldset>)}
    <div className="actions"><button type="button" className="button outline" disabled={lots >= order.billable_pieces}
      onClick={() => setLots(lots + 1)}>{t('Add package group','Ajouter un groupe de colis')}</button>
      {lots > 1 && <button type="button" className="button outline" onClick={() => setLots(lots - 1)}>{t('Remove last group','Retirer le dernier groupe')}</button>}
      <button className="button primary" disabled={busy}>{t('Save delivery details','Enregistrer les données de livraison')}</button></div>
  </form>
}

const warningText: Record<PlanWarning, readonly [string,string]> = {
  missing_coordinates: ['Distance and arrival times are incomplete because a stop or depot has no coordinates.', 'Les distances et les heures d’arrivée sont incomplètes, car un arrêt ou un dépôt n’a pas de coordonnées.'],
  approximate_coordinates: ['Some destinations use their postal zone center.', 'Certaines destinations utilisent le centre de leur zone postale.'],
  capacity_unknown: ['Truck capacity or package measurements are incomplete.', 'La capacité du camion ou les mesures des colis sont incomplètes.'],
  truck_overload: ['Truck capacity or merchandise requirements are exceeded.', 'La capacité du camion ou les exigences de la marchandise sont dépassées.'],
  time_conflict: ['A scheduled date or delivery window conflicts with this route.', 'Une date prévue ou une plage de livraison est incompatible avec cette tournée.'],
  route_duration: ['The planned route exceeds the permitted working duration.', 'La tournée prévue dépasse la durée de travail permise.'],
  below_target: ['Projected route profitability is below target.', 'La rentabilité prévue de la tournée est sous l’objectif.'],
  pickup_unknown: ['One or more retailer pickups are missing coordinates and are excluded from travel estimates.', 'Des ramassages sans coordonnées sont exclus des estimations de déplacement.'],
  window_unknown: ['A free-text delivery window could not be interpreted. Add exact times in planning setup.', 'Une plage horaire en texte libre n’a pas pu être interprétée. Ajoutez des heures précises dans la configuration.'],
  provider_unavailable: ['The road-routing provider could not estimate this route. The local estimate is shown.', 'Le fournisseur d’itinéraires routiers n’a pas pu estimer cette tournée. L’estimation locale est affichée.'],
} as const
const clock = (minute: number) => String(Math.floor(minute / 60)).padStart(2,'0') + ':' + String(minute % 60).padStart(2,'0')
function RouteVisual({ plan }: { plan: RoutePlan }) {
  const { t, lang } = useLanguage()
  const pins = plan.stops.flatMap((stop,index) => stop.point ? [{ point: stop.point, index, key: stop.key }] : [])
  const minLat = Math.min(...pins.map(pin => pin.point.lat))
  const minLng = Math.min(...pins.map(pin => pin.point.lng))
  const height = Math.max(.01, Math.max(...pins.map(pin => pin.point.lat)) - minLat)
  const width = Math.max(.01, Math.max(...pins.map(pin => pin.point.lng)) - minLng)
  const plot = pins.map(pin => ({ ...pin, x: 6 + (pin.point.lng - minLng) / width * 88, y: 94 - (pin.point.lat - minLat) / height * 88 }))
  return <>
    <div className="inset stack-panel">
      <strong>{plan.mode === 'road' ? t('Road-based routing estimate','Estimation sur le réseau routier') : t('Approximate local routing','Estimation locale approximative')}</strong>
      <div className="definition"><span>{t('Distance · duration','Distance · durée')}</span>
        <strong>{plan.distance_km === null ? t('Incomplete','Incomplète') : plan.distance_km + ' km · ' + plan.minutes + ' min'}</strong></div>
      <div className="definition"><span>{t('Pieces · known weight · known volume','Colis · poids connu · volume connu')}</span>
        <strong>{plan.pieces} · {plan.weight_kg} kg · {plan.volume_m3} m³</strong></div>
      <div className="definition"><span>{t('Estimated revenue · expenses · surplus','Revenus · dépenses · excédent estimés')}</span>
        <strong>{money(plan.revenue_cents,lang)} · {money(plan.expense_cents,lang)} · {money(plan.margin_cents,lang)}</strong></div>
      {plan.warnings.length > 0 && <ul className="planning-warnings">{plan.warnings.map(warning => <li key={warning}>{t(...warningText[warning])}</li>)}</ul>}
    </div>
    {plot.length > 0 && <div className="planning-plot" aria-hidden="true">{plot.map(pin =>
      <span className="stop-number" key={pin.key} style={{ left: pin.x + '%', top: pin.y + '%' }}>{pin.index + 1}</span>)}</div>}
    <ol className="stop-list">{plan.stops.map((stop,index) => <li key={stop.key}><span className="stop-number">{index + 1}</span>
      <div className="stop-copy"><strong>{stop.reference || t('Warehouse','Entrepôt')}</strong><span>{stop.kind === 'pickup' ? t('Retailer pickup','Ramassage chez le détaillant') :
        stop.kind === 'warehouse' ? t('Warehouse stop','Arrêt à l’entrepôt') : t('Delivery','Livraison')} · {stop.service_minutes} min</span></div>
      <span>{stop.arrival === null ? '—' : clock(stop.arrival)}</span></li>)}</ol>
  </>
}

export function DispatchPlanner({ route, orders, changed }: { route?: Route; orders: Order[]; changed: () => void }) {
  const { t } = useLanguage()
  const [date, setDate] = useState(localDate)
  const [refresh, update] = useState(0)
  const catalog = useData<Catalog>('/planning/catalog', refresh)
  const groups = useData<Group[]>('/planning/groups?date=' + (route?.service_date ?? date), refresh)
  const [chosen, choose] = useState<string[]>([])
  const [preview, setPreview] = useState<{ input: RoutePlanInput; plan: RoutePlan }>()
  const [busy, setBusy] = useState(false)
  const [approved, setApproved] = useState(false)
  const [error, setError] = useState<unknown>()
  const changedSetup = () => { update(value => value + 1); setPreview(undefined); setApproved(false) }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!route) return
    const values = new FormData(event.currentTarget)
    const input: RoutePlanInput = { service_date: route.service_date, order_ids: chosen,
      warehouse_id: string(values,'warehouse_id') || null, departure: string(values,'departure'),
      optimize: values.has('optimize'), include_unassigned: values.has('include_unassigned') }
    void run(async () => {
      setApproved(false)
      setPreview({ input, plan: await api('/routes/' + route.id + '/plan', 'POST', input) })
    })
  }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(undefined)
    try { await action() } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <>
    <details className="panel form-section stack-panel">
      <summary><RouteIcon size={18}/> {t('Intelligent route planner','Planification intelligente')}</summary>
      <ErrorNote error={error || groups.error || catalog.error}/>
      {!route && <label className="field">{t('Planning date','Date de planification')}<input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)}/></label>}
      <h3>{t('Nearby delivery groups','Groupes de livraisons proches')}</h3>
      {!groups.data?.length && <p>{t('No eligible unassigned deliveries for this date.','Aucune livraison admissible sans affectation pour cette date.')}</p>}
      {groups.data?.map((group,index) => <details className="inset" key={group.name + index}><summary>
        <MapPin size={16}/> {group.name} · {group.orders.length} {t('deliveries','livraisons')}</summary>
        <div className="stack-panel">
          {!group.point && <p>{t('Grouped by city. Coordinates are unavailable.','Regroupement par ville. Les coordonnées sont indisponibles.')}</p>}
          {route?.status === 'draft' && <button type="button" className="button outline" onClick={() => {
            choose([...new Set([...chosen,...group.orders.map(order => order.id)])].slice(0,60)); setPreview(undefined)
          }}>{t('Select this group','Sélectionner ce groupe')}</button>}
          {group.orders.map(order => <label className="check-line" key={order.id}>{route?.status === 'draft' && <input type="checkbox"
            checked={chosen.includes(order.id)} onChange={e => {
              choose(e.target.checked ? [...chosen,order.id] : chosen.filter(id => id !== order.id)); setPreview(undefined)
            }}/>} {order.reference} · {order.organization} · {order.pieces} {t('pieces','colis')}</label>)}
        </div></details>)}
      {route?.status === 'draft' && <form className="section-form" onSubmit={submit} onChange={() => { setPreview(undefined); setApproved(false) }}>
        <p>{route.name} · {route.service_date}</p>
        <div className="fields two"><WarehouseSelect locations={catalog.data?.warehouses ?? []}/>
          <label className="field">{t('Departure time','Heure de départ')}<input name="departure" type="time" required defaultValue="08:00"/></label></div>
        <label className="check-line"><input type="checkbox" name="optimize" defaultChecked/>{t('Suggest delivery sequence','Suggérer l’ordre des livraisons')}</label>
        <label className="check-line"><input type="checkbox" name="include_unassigned"/>{t('Add nearby unassigned orders that fit the truck','Ajouter les commandes proches compatibles avec le camion')}</label>
        <button className="button primary" disabled={busy}>{t('Preview route plan','Prévisualiser la tournée')}</button></form>}
      {preview && <RouteVisual plan={preview.plan}/>}
      {approved && <Success>{t('Route plan approved and saved as a draft. Review the stops, then publish.','Plan de tournée approuvé et enregistré comme brouillon. Vérifiez les arrêts, puis publiez.')}</Success>}
      {preview && !approved && <button className="button outline" disabled={busy || !preview.plan.order_ids.length ||
        preview.plan.warnings.some(warning => ['truck_overload','time_conflict','route_duration'].includes(warning))}
      onClick={() => void run(async () => {
        await api('/routes/' + route!.id + '/plan/approve','POST',{ ...preview.input, review_token: preview.plan.review_token })
        setApproved(true); choose([]); changed(); update(value => value + 1)
      })}>{t('Approve draft plan','Approuver le plan brouillon')}</button>}
    </details>
    {catalog.data && <CatalogSettings data={catalog.data} orderList={orders} changed={changedSetup}/>}
  </>
}
