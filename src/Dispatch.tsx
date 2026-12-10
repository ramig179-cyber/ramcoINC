import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Camera, ChevronRight, MapPin, Plus, ScanLine, Truck, X } from 'lucide-react'
import { localDate } from '../shared/config.ts'
import type { DispatchOptions, Order, Route, ScanMode, ScanPreview, ScanResult } from '../shared/domain.ts'
import type { RouteFinance } from '../shared/commercial.ts'
import type { RoutePlan } from '../shared/automation.ts'
import { api, displayDate, money, RequestError, useData } from './client.ts'
import { DriverStopActions } from './DriverActions.tsx'
import { cacheRoutes, clearDriverData, savedRoutes, useDriverQueue } from './offline.ts'
import { DriverLocation } from './LiveTrucks.tsx'
import { Badge, Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'
const DispatchPlanner = lazy(async () => ({ default: (await import('./Planning.tsx')).DispatchPlanner }))

export function Dispatch({ refresh, change, openOrder }: { refresh: number; change: () => void; openOrder: (id: string) => void }) {
  const { t, lang } = useLanguage()
  const { data: routes = [], loading, error } = useData<Route[]>('/routes', refresh, 15_000)
  const { data: options, error: optionsError } = useData<DispatchOptions>('/dispatch-options', refresh)
  const { data: orders = [] } = useData<Order[]>('/orders', refresh, 15_000)
  const [selected, select] = useState('')
  const [composing, compose] = useState(false)
  const [orderId, setOrderId] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<unknown>()
  const [overrideReason, setOverrideReason] = useState('')
  const route = routes.find(route => route.id === selected) ?? routes[0]
  const forecast = useData<RouteFinance & { target_cents: number; margin_target_bps: number }>(route?.status === 'draft' && route.stops.length ?
    '/commercial/routes/' + route.id : null, refresh)
  const approvedPlan = useData<{ saved: { plan: RoutePlan; invalidated: boolean } | null }>(route?.status === 'draft' ?
    '/routes/' + route.id + '/plan' : null, refresh)
  const planningWarning = approvedPlan.data?.saved?.plan.warnings.includes('below_target')
  const marginWarning = planningWarning || forecast.data?.warning
  const unassigned = orders.filter(order => order.status === 'accepted')
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setActionError(undefined)
    try { await action(); change() } catch (error) { setActionError(error) } finally { setBusy(false) }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    void run(async () => {
      const created = await api<{ id: string }>('/routes', 'POST', fields)
      select(created.id); compose(false)
    })
  }
  const routePath = '/routes/' + route?.id
  return <>
    <div className="page-title"><div><h1>{t('Dispatch', 'Répartition')}</h1><p>{t('Assign trucks and drivers, sequence stops, and publish routes.', 'Affectez les camions et les chauffeurs, ordonnez les arrêts et publiez les tournées.')}</p></div>
      <button className="button primary" onClick={() => compose(!composing)}><Plus size={19} />{t('New route', 'Nouvelle tournée')}</button>
    </div>
    <ErrorNote error={actionError || error || optionsError} />
    {composing && <form className="panel form-section stack-panel" onSubmit={create}><h2>{t('Create a route', 'Créer une tournée')}</h2>
      <div className="fields two"><label className="field">{t('Route name', 'Nom de la tournée')}<input name="name" required maxLength={80} /></label>
        <label className="field">{t('Route date', 'Date de la tournée')}<input type="date" name="service_date" defaultValue={localDate()} required /></label></div>
      <div className="fields two"><label className="field">{t('Truck', 'Camion')}<select name="vehicle_id" aria-label={t('Truck', 'Camion')} required defaultValue=""><option value="">{t('Select truck', 'Choisir un camion')}</option>{options?.vehicles.map(vehicle => <option value={vehicle.id} key={vehicle.id}>{vehicle.name}</option>)}</select></label>
        <label className="field">{t('Driver', 'Chauffeur')}<select name="driver_id" aria-label={t('Driver', 'Chauffeur')} required defaultValue=""><option value="">{t('Select driver', 'Choisir un chauffeur')}</option>{options?.drivers.map(driver => <option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></label></div>
      <div className="actions"><button className="button primary" disabled={busy}>{t('Create route', 'Créer la tournée')}</button><button className="button outline" type="button" onClick={() => compose(false)}>{t('Cancel', 'Annuler')}</button></div>
    </form>}
    <div className="split-layout">
      <section className="panel route-list"><div className="panel-head"><h2>{t('Routes', 'Tournées')} <span className="count">{routes.length}</span></h2></div>
        {loading && !routes.length ? <Busy /> : !routes.length ? <Empty title={t('No routes yet', 'Aucune tournée')} /> :
          routes.map(item => <button className={'route-list-button' + (route?.id === item.id ? ' selected' : '')} key={item.id}
            aria-pressed={route?.id === item.id} onClick={() => { select(item.id); setOrderId(''); setOverrideReason(''); setActionError(undefined) }}>
            <span><strong>{item.name}</strong><small>{displayDate(item.service_date, lang)} · {item.vehicle}</small></span><ChevronRight size={17} /></button>)}
      </section>
      {route && <section className="panel form-section">
        <div className="section-title"><div><h2>{route.name}</h2><p>{route.vehicle} · {route.driver} · {displayDate(route.service_date, lang)}</p></div><Badge status={route.status} /></div>
        {route.status === 'draft' && <form className="action-form" onSubmit={event => {
          event.preventDefault()
          void run(async () => { await api(routePath + '/stops', 'POST', { order_id: orderId }); setOrderId('') })
        }}><label className="field">{t('Unassigned delivery', 'Livraison sans tournée')}<select aria-label={t('Unassigned delivery', 'Livraison sans tournée')} value={orderId} required onChange={e => setOrderId(e.target.value)}>
          <option value="">{t('Select a delivery', 'Choisir une livraison')}</option>{unassigned.map(order => <option value={order.id} key={order.id}>{order.reference} · {order.city} · {order.recipient}</option>)}
        </select></label><button className="button outline" disabled={busy || !orderId}><Plus size={17} />{t('Add stop', 'Ajouter un arrêt')}</button></form>}
        {route.stops.length ? <ol className="stop-list">{route.stops.map((stop, index) => <li key={stop.id}>
          <span className="stop-number">{index + 1}</span><div className="stop-copy"><button className="row-link" onClick={() => openOrder(stop.order_id)}>{stop.reference} · {stop.recipient}</button>
            <span>{stop.street}, {stop.city} · {stop.loaded}/{stop.pieces} {t('loaded', 'chargés')} · {stop.delivered}/{stop.pieces} {t('verified', 'vérifiés')}</span></div>
          {route.status === 'draft' ? <div className="stop-tools">
            <button className="icon-button" aria-label={t('Move stop up', 'Monter l’arrêt')} disabled={busy || index === 0} onClick={() => void run(async () => { await api(routePath + '/stops/' + stop.id, 'PATCH', { direction: 'up' }) })}><ArrowUp size={17} /></button>
            <button className="icon-button" aria-label={t('Move stop down', 'Descendre l’arrêt')} disabled={busy || index === route.stops.length - 1} onClick={() => void run(async () => { await api(routePath + '/stops/' + stop.id, 'PATCH', { direction: 'down' }) })}><ArrowDown size={17} /></button>
            <button className="icon-button" aria-label={t('Remove stop', 'Retirer l’arrêt')} disabled={busy} onClick={() => void run(async () => { await api(routePath + '/stops/' + stop.order_id, 'DELETE') })}><X size={17} /></button>
            {routes.some(target => target.id !== route.id && target.status === 'draft') && <details className="stop-reassign">
              <summary className="text-button">{t('Reassign','Réaffecter')}</summary>
              <form className="action-form" onSubmit={e => {
                e.preventDefault()
                const target = new FormData(e.currentTarget).get('route_id')
                void run(async () => { await api(routePath + '/stops/' + stop.id + '/move','POST',{ route_id: target }) })
              }}>
                <label className="field">{t('Destination route','Tournée de destination')}<select name="route_id" required defaultValue="">
                  <option value="">{t('Select a draft','Choisir un brouillon')}</option>{routes.filter(target => target.id !== route.id && target.status === 'draft')
                    .map(target => <option key={target.id} value={target.id}>{target.name} · {displayDate(target.service_date,lang)}</option>)}</select></label>
                <button className="button outline" disabled={busy}>{t('Move stop','Déplacer l’arrêt')}</button>
              </form></details>}
          </div> : <Badge status={stop.status} />}
        </li>)}</ol> : <Empty title={t('No stops yet', 'Aucun arrêt')} />}
        {route.status === 'draft' && <>
          {marginWarning && <div className="inset"><strong>{t('Projected route profitability is below target', 'La rentabilité prévue de la tournée est sous l’objectif')}</strong>
            <p>{t('Estimated revenue', 'Revenus estimés')} {money(approvedPlan.data?.saved?.plan.revenue_cents ?? forecast.data?.expected_cents ?? 0, lang)}
              {' · '}{t('Estimated surplus', 'Excédent estimé')} {money(approvedPlan.data?.saved?.plan.margin_cents ?? forecast.data?.projected_surplus_cents ?? 0, lang)}</p>
            <label className="field">{t('Profitability override reason', 'Motif de la dérogation de rentabilité')}<input value={overrideReason} maxLength={500}
              onChange={e => setOverrideReason(e.target.value)}/></label></div>}
          <button className="button primary" disabled={busy || !route.stops.length ||
            Boolean(marginWarning && overrideReason.trim().length < 3)} onClick={() => void run(async () => {
            await api(routePath + '/publish', 'POST', overrideReason.trim() ? { profit_override_reason: overrideReason.trim() } : {})
            setOverrideReason('')
          })}>{t('Publish route', 'Publier la tournée')} <ArrowRight size={18} /></button>
        </>}
        {route.status === 'published' && route.stops.some(stop => stop.loaded < stop.pieces) && <details className="action-details">
          <summary>{t('Authorize departure with missing packages', 'Autoriser le départ avec des colis manquants')}</summary>
          <form className="section-form" onSubmit={e => {
            e.preventDefault()
            const reason = new FormData(e.currentTarget).get('reason')
            void run(async () => { await api(routePath + '/release', 'POST', { reason }) })
          }}>
            <label className="field">{t('Override reason', 'Motif de la dérogation')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Authorize departure', 'Autoriser le départ')}</button>
          </form>
        </details>}
      </section>}
    </div>
    <Suspense fallback={<Busy/>}><DispatchPlanner key={route?.id ?? 'no-route'} route={route} orders={orders} changed={change}/></Suspense>
  </>
}

export function CameraScanner({ detected }: { detected: (code: string) => void }) {
  const { t } = useLanguage()
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const frame = useRef(0)
  const generation = useRef(0)
  const [cameraState, setCameraState] = useState<'off' | 'opening' | 'on'>('off')
  const [error, setError] = useState<'secure' | 'permissions' | null>(null)
  type NativeDetector = { detect(source:HTMLVideoElement):Promise<{ rawValue:string }[]> }

  useEffect(() => () => {
    generation.current++
    cancelAnimationFrame(frame.current)
    stream.current?.getTracks().forEach(track => track.stop())
  }, [])

  function stop() {
    generation.current++
    cancelAnimationFrame(frame.current)
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    if (video.current) video.current.srcObject = null
    setCameraState('off')
  }

  async function start() {
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia) { setError('secure'); return }
    const current = ++generation.current
    setCameraState('opening')
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 } }, audio: false })
      if (current !== generation.current || !video.current) {
        media.getTracks().forEach(track => track.stop())
        return
      }
      stream.current = media
      const Native = (window as Window & { BarcodeDetector?:new(options:{formats:string[]})=>NativeDetector }).BarcodeDetector
      let native:NativeDetector|undefined
      try { if (Native) native=new Native({formats:['qr_code']}) } catch { /* The local decoder remains available. */ }
      const decoder = import('jsqr').catch(() => undefined)
      if (generation.current !== current || !video.current) return
      const element = video.current
      element.srcObject = media
      await element.play()
      if (generation.current !== current) return
      setCameraState('on')
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })
      let lastFrame = 0
      let sample = 0
      async function read(time: number) {
        if (generation.current !== current) return
        if (element.readyState >= 2 && element.videoWidth && time - lastFrame > (native ? 90 : 120)) {
          lastFrame = time
          let code:string|undefined
          if (native && (++sample % 4 || !context)) {
            try { code=(await native.detect(element)).find(item=>item.rawValue.startsWith('DOS1:'))?.rawValue }
            catch { native=undefined }
          } else if (context) {
            const width=Math.min(element.videoWidth,760)
            const height=Math.round(element.videoHeight*width/element.videoWidth)
            if (canvas.width!==width || canvas.height!==height) { canvas.width=width;canvas.height=height }
            context.drawImage(element,0,0,width,height)
            const pixels=context.getImageData(0,0,width,height)
            const decode=await decoder
            code=decode?.default(pixels.data,width,height,{ inversionAttempts:'dontInvert' })?.data
          }
          if (generation.current!==current) return
          if (code?.startsWith('DOS1:') && code.length<=100) {
            stop(); detected(code); return
          }
        }
        frame.current = requestAnimationFrame(read)
      }
      frame.current = requestAnimationFrame(read)
    } catch {
      if (generation.current === current) { stop(); setError('permissions') }
    }
  }
  return <div className="camera-box">
    <div className="camera-preview" hidden={cameraState === 'off'}><video ref={video} muted playsInline aria-label={t('Package scanner camera', 'Caméra du lecteur de colis')} /><span aria-hidden="true" /></div>
    {cameraState === 'off' ? <button className="button primary full large-action" onClick={() => void start()}><Camera size={23} />{t('Open camera', 'Ouvrir la caméra')}</button> :
      <button className="button outline full" onClick={stop}><X size={18} />{cameraState === 'opening' ? t('Cancel camera request', 'Annuler la demande de caméra') : t('Close camera', 'Fermer la caméra')}</button>}
    {error && <p role="alert" className="notice error">{error === 'secure' ? t('Camera access requires HTTPS on a phone. You can enter the package ID below.', 'La caméra exige HTTPS sur un téléphone. Vous pouvez saisir l’identifiant du colis ci-dessous.') :
      t('The camera is unavailable. Check permissions or enter the package ID below.', 'La caméra est indisponible. Vérifiez les autorisations ou saisissez l’identifiant ci-dessous.')}</p>}
  </div>
}

export function Driver({ accountId, scan, refresh, change, goScan }: {
  accountId: string; scan: boolean; refresh: number; change: () => void; goScan: () => void;
}) {
  const { t, lang, label } = useLanguage()
  const { data, loading, error } = useData<Route[]>('/routes', refresh, 15_000)
  const [cached, setCached] = useState<Route[]>([])
  const routes = data ?? cached
  useEffect(() => { void savedRoutes(accountId).then(setCached).catch(() => undefined) }, [accountId])
  useEffect(() => {
    if (data && !error) void cacheRoutes(accountId, data).catch(() => undefined)
    if (error instanceof RequestError && [401, 403].includes(error.status)) {
      setCached([])
      void clearDriverData(accountId).catch(() => undefined)
    }
  }, [accountId, data, error])
  const [selected, select] = useState('')
  const [mode, setMode] = useState<ScanMode>('load')
  const [code, setCode] = useState('')
  const [preview, setPreview] = useState<ScanPreview>()
  const [offlineCandidate, setOfflineCandidate] = useState(false)
  const [operationId, setOperationId] = useState('')
  const [result, setResult] = useState<ScanResult>()
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<unknown>()
  const [activeStop, setActiveStop] = useState('')
  const { entries, error: queueError, add: enqueue, remove: discard } = useDriverQueue(accountId, change)
  useEffect(() => { void import('jsqr').catch(() => undefined) }, [])
  const route = routes.find(route => route.id === selected) ??
    routes.find(route => route.service_date === localDate() && route.status !== 'completed') ??
    routes.find(route => route.status !== 'completed') ?? routes[0]
  const routePath = '/routes/' + route?.id
  const total = route?.stops.reduce((quantity, stop) => quantity + stop.pieces, 0) ?? 0
  const loaded = route?.stops.reduce((quantity, stop) => quantity + stop.loaded, 0) ?? 0
  const remaining = route?.stops.filter(stop => !['delivered', 'partial', 'failed'].includes(stop.status)).length ?? 0
  function reset() { setCode(''); setPreview(undefined); setResult(undefined); setActionError(undefined); setOfflineCandidate(false) }
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setActionError(undefined)
    try { await action() } catch (error) { setActionError(error) } finally { setBusy(false) }
  }
  function lookup(value: string) {
    const code = value.trim()
    if (!code || busy) return
    setCode(code); setPreview(undefined); setResult(undefined); setOfflineCandidate(false)
    void run(async () => {
      setOperationId(crypto.randomUUID())
      try {
        const piece = await api<ScanPreview>(routePath + '/scan/preview', 'POST', { code })
        setPreview(piece)
      } catch (error) {
        if (!(error instanceof RequestError) || error.code !== 'connection') throw error
        setOfflineCandidate(true)
      }
    })
  }
  async function queue() {
    if (!route) return
    try { await enqueue(routePath + '/scan', 'scan', { code, mode, operation_id: operationId, queue_actor: accountId }); reset() }
    catch { throw new RequestError('queue_unavailable') }
  }
  function confirm() {
    void run(async () => {
      try {
        const result = await api<ScanResult>(routePath + '/scan', 'POST', { code, mode, operation_id: operationId, queue_actor: accountId })
        setResult(result); setPreview(undefined); setCode(''); change()
      } catch (error) {
        if (!(error instanceof RequestError) || error.code !== 'connection') throw error
        await queue()
      }
    })
  }
  return <>
    <div className="page-title"><div><h1>{scan ? t('Scan package', 'Scanner un colis') : t('My routes', 'Mes tournées')}</h1>
      <p>{scan ? t('Scan and confirm package movements while stationary.', 'Scannez et confirmez les mouvements des colis à l’arrêt.') :
        t('Review assigned stops and check your load before departure.', 'Consultez vos arrêts et vérifiez le chargement avant le départ.')}</p></div></div>
    <ErrorNote error={actionError || queueError || (error instanceof RequestError && error.code === 'connection' && routes.length ? null : error)} />
    {entries.length > 0 && <section className="panel form-section stack-panel socket-queue" aria-label={t('Scan synchronization', 'Synchronisation des scans')}>
      <strong>{entries.filter(entry => entry.kind === 'scan' && !entry.error).length} {t('scans pending server verification', 'scans en attente de vérification serveur')}</strong>
      {entries.some(entry => entry.kind !== 'scan') && <span>{entries.filter(entry => entry.kind !== 'scan' && !entry.error).length} {
        t('delivery proofs and reports pending', 'preuves de livraison et signalements en attente')}</span>}
      {entries.filter(entry => entry.error).map(entry => <div className="definition" key={entry.operation_id}>
        <ErrorNote error={new RequestError(entry.error!)}/><button className="button outline" onClick={() => void discard(entry.operation_id).catch(() => setActionError(new RequestError('queue_unavailable')))}>
          {entry.kind === 'scan' ? t('Dismiss rejected scan', 'Masquer le scan refusé') : t('Dismiss rejected action', 'Masquer l’action refusée')}</button></div>)}
    </section>}
    {loading && !route ? <Busy /> : !route ? <section className="panel"><Empty title={t('No published routes', 'Aucune tournée publiée')} /></section> : <>
      <label className="field route-picker">{t('Assigned route', 'Tournée affectée')}<select value={route.id} disabled={busy} onChange={e => { select(e.target.value); setActiveStop(''); reset() }}>
        {routes.map(route => <option key={route.id} value={route.id}>{route.name} · {displayDate(route.service_date, lang)} · {route.vehicle}</option>)}</select></label>
      <DriverLocation key={route.id + ':' + route.status} routeId={route.id} active={route.status === 'in_progress' && Boolean(data)}/>
      {!scan && Boolean(route.logistics?.length) && <details className="panel form-section stack-panel">
        <summary>{t('Warehouse and pickup stops','Arrêts d’entrepôt et de ramassage')}</summary>
        <ol className="stop-list">{route.logistics?.map((stop,index) => <li key={stop.key}><span className="stop-number">{index + 1}</span>
          <div className="stop-copy"><strong>{stop.reference || t('Warehouse','Entrepôt')}</strong><span>{stop.kind === 'pickup' ?
            t('Retailer pickup','Ramassage chez le détaillant') : t('Warehouse stop','Arrêt à l’entrepôt')}</span></div>
          {stop.point && <a className="button outline" target="_blank" rel="noopener noreferrer"
            href={'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(stop.point.lat + ',' + stop.point.lng)}>
            {t('Directions','Itinéraire')}</a>}</li>)}</ol>
      </details>}
      {scan ? <section className="panel form-section scanner">
        <div className="section-title"><h2>{t('Scan mode', 'Mode de lecture')}</h2><Badge status={route.status} /></div>
        <div className="segmented" role="group" aria-label={t('Scan mode', 'Mode de lecture')}>
          {(['pickup', 'load', 'deliver'] as const).map(item => <button key={item} className={item === mode ? 'selected' : ''} disabled={busy} aria-pressed={item === mode}
            onClick={() => { setMode(item); reset() }}>{label(item)}</button>)}</div>
        <CameraScanner key={route.id + ':' + mode} detected={lookup} />
        <form className="action-form" onSubmit={e => { e.preventDefault(); lookup(code) }}>
          <label className="field">{t('Manual package ID', 'Identifiant du colis')}<input required maxLength={100} value={code} disabled={busy} placeholder="PKG-0000001-01"
            onChange={e => { setCode(e.target.value); setPreview(undefined); setResult(undefined); setOfflineCandidate(false) }} /></label>
          <button className="button outline" disabled={busy}>{t('Find package', 'Trouver le colis')}</button>
        </form>
        {preview && <div className="scan-result"><strong>{preview.reference}</strong><span>{preview.order_reference} · {preview.city}</span>
          <Badge status={preview.status} /><button className="button primary full" disabled={busy} onClick={confirm}>{t('Confirm', 'Confirmer')} · {label(mode)}</button></div>}
        {offlineCandidate && <div className="scan-result" role="status"><strong>{t('Server verification pending', 'Vérification serveur en attente')}</strong>
          <span>{t('Queue this scan and verify it when connectivity returns.', 'Mettez ce scan en file et vérifiez-le au retour de la connexion.')}</span>
          <button className="button primary" disabled={busy} onClick={() => void run(queue)}>{t('Queue scan', 'Mettre le scan en file')}</button></div>}
        {result && <Success>{result.reference} · {result.already_done ? t('Already recorded', 'Déjà enregistré') :
          mode === 'deliver' && route.requires_completion ? t('Verified for delivery', 'Vérifié pour la livraison') : label(result.status)}</Success>}
      </section> : <>
        <section className="panel form-section stack-panel driver-summary">
          <div className="section-title"><div><h2><Truck size={21} />{route.name}</h2><p>{route.vehicle} · {route.stops.length} {route.stops.length === 1 ? t('stop', 'arrêt') : t('stops', 'arrêts')}</p></div><Badge status={route.status} /></div>
          <div className="definition"><span>{t('Pieces loaded', 'Colis chargés')}</span><strong>{loaded} / {total}</strong></div>
          <div className="definition"><span>{t('Remaining stops', 'Arrêts restants')}</span><strong>{remaining}</strong></div>
          <progress value={loaded} max={total || 1} aria-label={t('Pieces loaded', 'Colis chargés')} />
          <div className="actions"><button className="button primary large-action" onClick={goScan}><ScanLine size={22}/>{t('Scan package', 'Scanner un colis')}</button>
            {route.status === 'published' && <button className="button outline large-action" disabled={busy} onClick={() => void run(async () => {
              await api(routePath + '/start', 'POST'); change()
            })}>{t('Start route', 'Commencer la tournée')} <ArrowRight size={18} /></button>}</div>
        </section>
        <section className="panel form-section"><h2><MapPin size={19}/>{t('Stops', 'Arrêts')}</h2><ol className="stop-list driver-stop-list">
          {route.stops.map((stop, index) => <li key={stop.id}><span className="stop-number">{index + 1}</span>
            <div className="stop-copy"><strong>{stop.recipient}</strong><span>{stop.street}{stop.unit && ', ' + stop.unit}, {stop.city}</span>
              <span>{stop.window && stop.window + ' · '}{stop.delivered}/{stop.pieces} {t('verified', 'vérifiés')}</span>{stop.instructions && <span>{stop.instructions}</span>}
              <Badge status={stop.status}/></div>
            <button className="button outline" aria-expanded={activeStop === stop.id} onClick={() => setActiveStop(activeStop === stop.id ? '' : stop.id)}>
              {t('Stop actions', 'Actions de l’arrêt')}</button>
            {activeStop === stop.id && <DriverStopActions stop={stop} route={route} changed={change} enqueue={enqueue}
              pending={entries.some(entry => !entry.error && entry.path === routePath + '/stops/' + stop.order_id + '/attempt')}/>}</li>)}
        </ol></section>
      </>}
    </>}
  </>
}
