import { useRef, useState } from 'react'
import type { FormEvent, PointerEvent } from 'react'
import { Camera, Check, Mail, MapPin, Navigation, PenLine, Phone, X } from 'lucide-react'
import type { Route, RouteStop } from '../shared/domain.ts'
import type { Outcome } from '../shared/operations.ts'
import { chargeKinds, exceptionCodes, outcomes } from '../shared/operation-options.ts'
import { api, RequestError } from './client.ts'
import { ErrorNote, Success, useLanguage } from './ui.tsx'

export function StopLinks({ stop }: { stop: RouteStop }) {
  const { t } = useLanguage()
  const address = [stop.street, stop.unit, stop.city, 'QC', stop.postal_code].filter(Boolean).join(', ')
  const encoded = encodeURIComponent(address)
  return <div className="stop-links">
    {stop.phone && <a className="button outline compact" href={'tel:' + stop.phone.replace(/[^+\d]/g, '')}><Phone size={16}/>{t('Call', 'Appeler')}</a>}
    {stop.email && <a className="button outline compact" href={'mailto:' + stop.email}><Mail size={16}/>{t('Email', 'Courriel')}</a>}
    <details className="map-options"><summary className="button outline compact"><Navigation size={16}/>{t('Directions', 'Itinéraire')}</summary>
      <div>{[
        ['Google Maps', 'https://www.google.com/maps/dir/?api=1&destination=' + encoded],
        ['Apple Maps', 'https://maps.apple.com/?daddr=' + encoded],
        ['Waze', 'https://waze.com/ul?q=' + encoded + '&navigate=yes'],
      ].map(([name, url]) => <a key={name} className="text-button" href={url} rel="noopener noreferrer" target="_blank"><MapPin size={15}/>{name}</a>)}</div>
    </details>
  </div>
}

function Signature({ changed }: { changed: (value: string | null) => void }) {
  const { t } = useLanguage()
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const moved = useRef(false)
  function point(event: PointerEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return [(event.clientX - bounds.left) * 600 / bounds.width, (event.clientY - bounds.top) * 200 / bounds.height] as const
  }
  function start(event: PointerEvent<HTMLCanvasElement>) {
    const context = event.currentTarget.getContext('2d')
    if (!context || !event.isPrimary) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drawing.current = true
    context.lineWidth = 4; context.lineCap = 'round'; context.strokeStyle = '#111'
    context.beginPath()
    context.moveTo(...point(event))
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !event.isPrimary) return
    const context = event.currentTarget.getContext('2d')
    context?.lineTo(...point(event)); context?.stroke(); moved.current = true
  }
  function finish() {
    if (!drawing.current) return
    drawing.current = false
    if (moved.current && canvas.current) changed(canvas.current.toDataURL('image/png'))
  }
  return <div className="signature-field">
    <span><PenLine size={17}/>{t('Customer signature', 'Signature du client')}</span>
    <canvas ref={canvas} width={600} height={200} onPointerDown={start} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={finish} aria-label={t('Draw customer signature here', 'Tracez la signature du client ici')}/>
    <button className="button outline" type="button" onClick={() => {
      canvas.current?.getContext('2d')?.clearRect(0, 0, 600, 200); moved.current = false; changed(null)
    }}><X size={16}/>{t('Clear signature', 'Effacer la signature')}</button>
  </div>
}

async function compressPhoto(file: File) {
  if (file.size > 20_000_000 || !file.type.startsWith('image/')) throw new RequestError('invalid_proof')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d')
    if (!context || !canvas.width || !canvas.height) throw new RequestError('invalid_proof')
    context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', .76)
  } catch { throw new RequestError('invalid_proof') } finally { URL.revokeObjectURL(url) }
}

export function DriverStopActions({ stop, route, changed, enqueue, pending }: { stop: RouteStop; route: Route; changed: () => void;
  enqueue: (path: string, kind: 'attempt' | 'exception', body: Record<string, unknown>) => Promise<void>; pending: boolean }) {
  const { t, label } = useLanguage()
  const [outcome, setOutcome] = useState<Outcome>('delivered')
  const [photos, setPhotos] = useState<string[]>([])
  const [signature, setSignature] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [message, setMessage] = useState('')
  const attemptId = useRef(crypto.randomUUID())
  const chargeId = useRef(crypto.randomUUID())
  const exceptionId = useRef(crypto.randomUUID())
  const routePath = '/routes/' + route.id + '/stops/' + stop.order_id
  const terminal = ['delivered', 'partial', 'failed'].includes(stop.status)
  const canComplete = outcome === 'delivered' ? stop.delivered === stop.pieces : outcome === 'partial' ?
    stop.delivered > 0 && stop.delivered < stop.pieces : stop.delivered === 0
  async function run(action: () => Promise<unknown>, success: string) {
    if (busy) return
    setBusy(true); setError(undefined); setMessage('')
    try { await action(); if (success) setMessage(success); changed() } catch (error) { setError(error) } finally { setBusy(false) }
  }
  async function submit(kind: 'attempt' | 'exception', values: Record<string, unknown>) {
    const path = routePath + '/' + kind
    try {
      await api(path, 'POST', values)
      setMessage(kind === 'attempt' ? t('Delivery attempt saved.', 'Tentative de livraison enregistrée.') : t('Exception reported.', 'Exception signalée.'))
    } catch (error) {
      if (!(error instanceof RequestError) || (error.code!=='connection' && error.status!==429 && error.status<500)) throw error
      await enqueue(path, kind, values)
      setMessage(t('Saved on this device. Awaiting server verification.', 'Enregistré sur cet appareil. Vérification serveur en attente.'))
    }
  }
  function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void run(async () => {
      await submit('attempt', {
      operation_id: attemptId.current, outcome, photos, signature: outcome === 'failed' ? null : signature,
      reason_code: form.get('reason_code') || null, signer: form.get('signer') || '',
      proof_unavailable: form.get('proof_unavailable') || '', notes: form.get('notes') || '',
      })
      attemptId.current = crypto.randomUUID()
      setPhotos([]); setSignature(null)
    }, '')
  }
  return <section className="stop-actions">
    <StopLinks stop={stop} />
    <ErrorNote error={error}/>{message && <Success>{message}</Success>}
    {route.status === 'in_progress' && !terminal && <details className="action-details">
      <summary>{t('Complete stop or report failed delivery', 'Terminer l’arrêt ou signaler un échec')}</summary>
      <form className="section-form" onSubmit={complete}>
        <label className="field">{t('Delivery outcome', 'Résultat de la livraison')}
          <select value={outcome} onChange={e => setOutcome(e.target.value as Outcome)}>{outcomes.map(item => <option key={item} value={item}>{label(item)}</option>)}</select></label>
        <p className="field-help">{stop.delivered}/{stop.pieces} {t('packages verified for delivery.', 'colis vérifiés pour la livraison.')}</p>
        {outcome !== 'delivered' && <label className="field">{t('Reason code', 'Code de motif')}<select name="reason_code" required defaultValue=""><option value="">{t('Choose a reason', 'Choisir un motif')}</option>
          {exceptionCodes.map(code => <option value={code} key={code}>{label(code)}</option>)}</select></label>}
        <label className="field photo-field"><span><Camera size={17}/>{t('Delivery picture', 'Photo de livraison')}</span>
          <input type="file" accept="image/*" capture="environment" disabled={reading || photos.length >= 3} onChange={e => {
            const file = e.target.files?.[0]
            if (!file) return
            e.target.value = ''
            setReading(true); setError(undefined)
            void compressPhoto(file).then(photo => setPhotos(current => [...current, photo]), setError).finally(() => setReading(false))
          }}/></label>
        {photos.length > 0 && <div className="proof-grid">{photos.map((photo, index) => <div className="proof-capture" key={index}>
          <img className="proof-thumbnail" src={photo} alt={t('Delivery photo preview', 'Aperçu de la photo de livraison')}/>
          <button className="button outline" type="button" onClick={() => setPhotos(current => current.filter((_, i) => i !== index))}>{t('Remove photo', 'Retirer la photo')}</button>
        </div>)}</div>}
        {outcome !== 'failed' && <><Signature key={attemptId.current} changed={setSignature}/>
          <label className="field">{t('Signer name', 'Nom du signataire')}<input name="signer" maxLength={100} required={Boolean(signature)}/></label></>}
        {outcome === 'delivered' && (!photos.length || !signature) && <label className="field">{t('Reason proof is unavailable', 'Motif de l’absence de preuve')}
          <input name="proof_unavailable" required maxLength={500}/></label>}
        <label className="field">{t('Delivery notes', 'Notes de livraison')}<textarea name="notes" maxLength={500}/></label>
        {pending && <p role="status">{t('Delivery outcome is awaiting verification.', 'Le résultat de livraison attend la vérification.')}</p>}
        <button className="button primary large-action" disabled={busy || reading || pending || (navigator.onLine && !canComplete)}>
          <Check size={19}/>{navigator.onLine ? t('Confirm delivery outcome', 'Confirmer le résultat de livraison') :
            t('Queue delivery outcome', 'Mettre le résultat de livraison en file')}</button>
      </form>
    </details>}
    {route.status !== 'completed' && <details className="action-details"><summary>{t('Report an exception', 'Signaler une exception')}</summary>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        const form = e.currentTarget
        void run(async () => {
          await submit('exception', { ...Object.fromEntries(new FormData(form)), operation_id: exceptionId.current })
          exceptionId.current = crypto.randomUUID(); form.reset()
        }, '')
      }}>
        <label className="field">{t('Reason code', 'Code de motif')}<select name="code" required>{exceptionCodes.map(code => <option value={code} key={code}>{label(code)}</option>)}</select></label>
        <label className="field">{t('Notes', 'Notes')}<textarea name="notes" minLength={3} maxLength={500} required/></label>
        <button className="button outline" disabled={busy}>{t('Send report', 'Envoyer le signalement')}</button>
      </form>
    </details>}
    {route.status !== 'published' && <details className="action-details"><summary>{t('Propose an additional charge', 'Proposer des frais supplémentaires')}</summary>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        const form = e.currentTarget
        const values = new FormData(form)
        void run(async () => {
          await api(routePath + '/charge', 'POST', { operation_id: chargeId.current, kind: values.get('kind'), quantity: Number(values.get('quantity')), notes: values.get('notes') })
          chargeId.current = crypto.randomUUID(); form.reset()
        }, t('Charge sent for approval.', 'Frais soumis à l’approbation.'))
      }}>
        <label className="field">{t('Charge type', 'Type de frais')}<select name="kind">{chargeKinds.map(kind => <option key={kind} value={kind}>{label(kind)}</option>)}</select></label>
        <label className="field">{t('Quantity or minutes', 'Quantité ou minutes')}<input type="number" name="quantity" min="1" max="600" defaultValue="1" required/></label>
        <label className="field">{t('Reason', 'Motif')}<textarea name="notes" required minLength={3} maxLength={500}/></label>
        <button className="button outline" disabled={busy}>{t('Submit charge', 'Soumettre les frais')}</button>
      </form>
    </details>}
  </section>
}
