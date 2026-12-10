import { useEffect, useRef, useState } from 'react'
import { MapPin, Radio } from 'lucide-react'
import type { Point } from '../shared/automation.ts'
import { api, displayDate, RequestError, useData } from './client.ts'
import { ErrorNote, useLanguage } from './ui.tsx'

type TruckLocation = Point & { id: string; name: string; vehicle: string; driver: string; accuracy: number; updated_at: string }
export function LiveTrucks() {
  const { t, lang } = useLanguage()
  const { data = [], error } = useData<TruckLocation[]>('/gps/active', 0, 10_000)
  return <section className="panel form-section stack-panel">
    <h2><MapPin size={19}/>{t('Live truck locations', 'Positions des camions en direct')}</h2>
    <ErrorNote error={error}/>
    {data.length ? <ul className="ops-list">{data.map(truck => <li key={truck.id}>
      <div><strong>{truck.vehicle} · {truck.name}</strong><span>{truck.driver} · {displayDate(truck.updated_at, lang, true)}
        {' · '}{t('Accuracy', 'Précision')} ±{Math.round(truck.accuracy)} m</span>
        <span>{truck.lat.toFixed(5)}, {truck.lng.toFixed(5)}</span></div>
      <a className="button outline" href={'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(truck.lat + ',' + truck.lng)}
        target="_blank" rel="noopener noreferrer">{t('Open map', 'Ouvrir la carte')}</a></li>)}</ul> :
      <p>{t('No active driver is currently sharing a recent location.', 'Aucun chauffeur actif ne partage une position récente.')}</p>}
  </section>
}
export function DriverLocation({ routeId, active }: { routeId: string; active: boolean }) {
  const { t } = useLanguage()
  const [enabled, setEnabled] = useState(false)
  const [error, setError] = useState<unknown>()
  const [shared, setShared] = useState(false)
  const current = useRef<Promise<unknown> | undefined>(undefined)
  const { data } = useData<{ gps_seconds: number }>(active ? '/gps/settings' : null, 0, 30_000)
  const seconds = data?.gps_seconds ?? 30
  const path = '/routes/' + routeId + '/location'
  useEffect(() => {
    if (!enabled || !active) return
    let watch: number | undefined
    let live = true
    let last = 0
    function pause() {
      if (watch !== undefined) navigator.geolocation.clearWatch(watch)
      watch = undefined
    }
    function update() {
      pause()
      if (document.visibilityState !== 'visible' || !navigator.onLine) return
      if (!navigator.geolocation) { setError(new RequestError('location_unavailable')); return }
      watch = navigator.geolocation.watchPosition(position => {
        const now = Date.now()
        if (!live || document.visibilityState !== 'visible' || current.current || now - last < seconds * 1000) return
        last = now
        const { latitude: lat, longitude: lng, accuracy } = position.coords
        current.current = api(path, 'POST', { lat, lng, accuracy }).then(() => {
          if (live) { setShared(true); setError(undefined) }
        }, error => {
          if (live) {
            setError(error)
            if (error instanceof RequestError && [401, 403, 404].includes(error.status)) setEnabled(false)
          }
        }).finally(() => { current.current = undefined })
      }, () => {
        if (live) { setError(new RequestError('location_unavailable')); setEnabled(false) }
      }, { maximumAge: Math.min(seconds * 1000, 15_000), timeout: 15_000 })
    }
    update()
    const timer = window.setInterval(update, seconds * 1000)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('online', update)
    window.addEventListener('offline', pause)
    return () => {
      live = false
      pause()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('online', update)
      window.removeEventListener('offline', pause)
    }
  }, [active, enabled, path, seconds])
  if (!active) return null
  async function stop() {
    setEnabled(false); setShared(false)
    await current.current
    try { await api(path, 'DELETE') } catch (error) { setError(error) }
  }
  return <section className="panel form-section stack-panel">
    <div className="section-title"><div><h2><Radio size={18}/>{t('Share route location', 'Partager la position de la tournée')}</h2>
      <p>{t('Share with dispatch while this route is active and this page is visible. iPhone background tracking is unavailable.',
        'Partagez avec la répartition pendant la tournée, lorsque cette page est visible. Le suivi en arrière-plan sur iPhone est indisponible.')}</p></div>
      <button className="button outline" onClick={() => enabled ? void stop() : (setError(undefined), setEnabled(true))}>
        {enabled ? t('Stop sharing', 'Arrêter le partage') : t('Start sharing', 'Partager ma position')}</button></div>
    {enabled && <span role="status">{shared ? t('Sharing in the foreground', 'Partage au premier plan') : t('Waiting for GPS', 'En attente du GPS')}</span>}
    <ErrorNote error={error}/>
  </section>
}
