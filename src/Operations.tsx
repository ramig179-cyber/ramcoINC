import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertCircle, Camera, ClipboardList, Copy, ExternalLink, Link2, PackageCheck, PenLine, Search, Truck } from 'lucide-react'
import type { Order, OrderDetail, Organization, Package } from '../shared/domain.ts'
import type { Charge, Exception, InventoryPiece, OrderOperations as OperationData, ReturnRequest, TrackingStatus } from '../shared/operations.ts'
import { correctionStatuses, exceptionCodes } from '../shared/operation-options.ts'
import { api, displayDate, money, RequestError, useData } from './client.ts'
import { Badge, Brand, Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

function ExceptionLine({ item, actions }: { item: Exception; actions?: React.ReactNode }) {
  const { t, lang, label } = useLanguage()
  return <li><div><strong>{label(item.code)} · {item.reference}</strong>
    <span>{[item.package_reference, displayDate(item.created_at, lang, true)].filter(Boolean).join(' · ')}</span>
    {item.notes && <p>{item.notes}</p>}
    {item.resolved_at && <span>{t('Resolved', 'Résolue')} · {item.resolution}</span>}</div>{actions}</li>
}

function ReturnLine({ item, actions, open }: { item: ReturnRequest; actions?: React.ReactNode; open?: (id: string) => void }) {
  const { lang, label, t } = useLanguage()
  return <li><div><strong>{label(item.kind)} · {item.reference}</strong><Badge status={item.status}/>
    <span>{displayDate(item.created_at, lang, true)} · {item.reason}</span>
    <span>{item.packages.map(piece => piece.reference + (piece.received_at ? ' ✓' : '')).join(' · ')}</span>
    {item.decision && <p>{item.decision}</p>}
    {item.replacement_order_id && (open ? <button className="text-button" onClick={() => open(item.replacement_order_id!)}>
      {t('Replacement', 'Remplacement')} · {item.replacement_reference}</button> :
      <span>{t('Replacement', 'Remplacement')} · {item.replacement_reference}</span>)}</div>{actions}</li>
}

function ChargeLine({ item, actions }: { item: Charge; actions?: React.ReactNode }) {
  const { label, lang } = useLanguage()
  return <li><div><strong>{label(item.kind)} × {item.quantity} · {item.reference}</strong><Badge status={item.state}/>
    <span>{item.notes}</span>{item.amount_cents !== null && <span>{money(item.amount_cents, lang)}</span>}{item.decision && <span>{item.decision}</span>}
  </div>{actions}</li>
}

function eligiblePackages(pieces: Package[], requests: ReturnRequest[]) {
  const reserved = new Set(requests.filter(item => item.status !== 'rejected').flatMap(item => item.packages.map(piece => piece.id)))
  return pieces.filter(piece => piece.status === 'delivered' && !reserved.has(piece.id))
}

export function DeliveryOperations({ order, admin, refresh, changed, open }: {
  order: OrderDetail; admin: boolean; refresh: number; changed: () => void; open?: (id: string) => void;
}) {
  const { t, lang, label } = useLanguage()
  const { data, loading, error: loadError } = useData<OperationData>('/orders/' + order.id + '/operations', refresh, 15_000)
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [tracking, setTracking] = useState<{ token: string; expires_at: string }>()
  const [selected, select] = useState<string[]>([])
  const available = eligiblePackages(order.packages, data?.returns ?? [])
  const [attemptKey, setAttemptKey] = useState(() => crypto.randomUUID())
  const orderUrl = '/orders/' + order.id
  const publicUrl = tracking ? location.origin + '/track#' + tracking.token : ''
  async function run(action: () => Promise<unknown>, success = '') {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try { await action(); setNotice(success); changed() } catch (error) { setError(error) } finally { setBusy(false) }
  }
  function issue(renew = false) {
    void run(async () => setTracking(await api(orderUrl + '/tracking', 'POST', { renew })))
  }
  function returnRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    void run(async () => {
      await api(orderUrl + '/returns', 'POST', { operation_id: attemptKey, kind: values.get('kind'), reason: values.get('reason'), packages: selected })
      select([]); form.reset(); setAttemptKey(crypto.randomUUID())
    }, t('Request submitted for review.', 'Demande soumise pour examen.'))
  }
  return <>
    <ErrorNote error={error || loadError}/>{notice && <Success>{notice}</Success>}
    <div className="detail-grid timeline-panel">
      <section className="panel form-section">
        <h2><Link2 size={19}/>{t('Customer tracking', 'Suivi client')}</h2>
        {tracking ? <>
          <label className="field">{t('Private tracking link', 'Lien de suivi privé')}<input readOnly value={publicUrl} onFocus={e => e.target.select()}/></label>
          <p className="field-help">{t('Expires', 'Expire le')} {displayDate(tracking.expires_at, lang)}</p>
          <div className="actions">
            <button className="button outline" onClick={() => void navigator.clipboard.writeText(publicUrl).then(() => setNotice(t('Link copied.', 'Lien copié.')),
              () => setError(new RequestError('copy_failed')))}><Copy size={16}/>{t('Copy link', 'Copier le lien')}</button>
            <a className="button outline" href={publicUrl} target="_blank" rel="noopener"><ExternalLink size={16}/>{t('Open link', 'Ouvrir le lien')}</a>
            <button className="button outline" disabled={busy} onClick={() => void run(async () => {
              await api(orderUrl + '/tracking', 'DELETE'); setTracking(undefined)
            }, t('Tracking link revoked.', 'Lien de suivi révoqué.'))}>{t('Revoke link', 'Révoquer le lien')}</button>
          </div>
        </> : <button className="button outline" disabled={busy} onClick={() => issue()}>{t('Get tracking link', 'Obtenir le lien de suivi')}</button>}
      </section>
      {admin && <section className="panel form-section"><h2><ClipboardList size={18}/>{t('Administrative correction', 'Correction administrative')}</h2>
        <form className="section-form" onSubmit={e => {
          e.preventDefault()
          const form = e.currentTarget
          void run(async () => { await api(orderUrl + '/status', 'PATCH', Object.fromEntries(new FormData(form))); form.reset() }, t('Correction recorded.', 'Correction enregistrée.'))
        }}>
          <label className="field">{t('Corrected status', 'Statut corrigé')}<select name="status" required defaultValue="">
            <option value="">{t('Choose a status', 'Choisir un statut')}</option>{correctionStatuses.filter(status => status !== order.status).map(status => <option key={status} value={status}>{label(status)}</option>)}
          </select></label>
          <label className="field">{t('Correction reason', 'Motif de la correction')}<input name="reason" required minLength={3} maxLength={500}/></label>
          <button className="button outline" disabled={busy}>{t('Save correction', 'Enregistrer la correction')}</button>
        </form>
        <details className="action-details"><summary>{t('Report an exception', 'Signaler une exception')}</summary>
          <form className="section-form" onSubmit={e => {
            e.preventDefault()
            const form = e.currentTarget
            void run(async () => { await api(orderUrl + '/exception', 'POST', Object.fromEntries(new FormData(form))); form.reset() })
          }}>
            <label className="field">{t('Reason code', 'Code de motif')}<select name="code">{exceptionCodes.map(code => <option key={code} value={code}>{label(code)}</option>)}</select></label>
            <label className="field">{t('Notes', 'Notes')}<textarea name="notes" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Send report', 'Envoyer le signalement')}</button>
          </form>
        </details>
      </section>}
      <section className="panel form-section"><h2><Camera size={19}/>{t('Delivery proof and attempts', 'Preuves et tentatives de livraison')}</h2>
        {loading && !data ? <Busy/> : !data?.attempts.length ? <Empty title={t('No delivery attempts recorded', 'Aucune tentative de livraison enregistrée')}/> :
          <ul className="ops-list">{data.attempts.map(attempt => <li key={attempt.id}><div>
            <Badge status={attempt.outcome}/><span>{displayDate(attempt.created_at, lang, true)}{attempt.reason_code && ' · ' + label(attempt.reason_code)}</span>
            {attempt.notes && <p>{attempt.notes}</p>}{attempt.signer && <span><PenLine size={14}/> {attempt.signer}</span>}
            {attempt.proof_unavailable && <p>{t('Proof unavailable', 'Preuve indisponible')} · {attempt.proof_unavailable}</p>}
            <div className="proof-grid">{attempt.files.map(file => <a key={file.id} href={'/api/proofs/' + file.id} target="_blank" rel="noopener">
              <img loading="lazy" src={'/api/proofs/' + file.id} alt={file.kind === 'photo' ? t('Delivery picture', 'Photo de livraison') : t('Customer signature', 'Signature du client')}/>
              <span>{file.kind === 'photo' ? t('Delivery picture', 'Photo de livraison') : t('Customer signature', 'Signature du client')}</span></a>)}</div>
          </div></li>)}</ul>}
      </section>
      <section className="panel form-section"><h2><PackageCheck size={19}/>{t('Returns and exchanges', 'Retours et échanges')}</h2>
        {!data?.returns.length ? <Empty title={t('No return or exchange requests', 'Aucune demande de retour ou d’échange')}/> :
          <ul className="ops-list">{data.returns.map(item => <ReturnLine key={item.id} item={item} open={open}/>)}</ul>}
        {data && ['delivered', 'partial'].includes(order.status) && available.length > 0 && <details className="action-details">
          <summary>{t('Request a return or exchange', 'Demander un retour ou un échange')}</summary>
          <form className="section-form" onSubmit={returnRequest}>
            <label className="field">{t('Request type', 'Type de demande')}<select name="kind"><option value="return">{label('return')}</option><option value="exchange">{label('exchange')}</option></select></label>
            {available.map(piece => <label className="checkbox" key={piece.id}><input type="checkbox" checked={selected.includes(piece.id)}
              onChange={e => select(current => e.target.checked ? [...current, piece.id] : current.filter(id => id !== piece.id))}/>{piece.reference}</label>)}
            <label className="field">{t('Reason', 'Motif')}<textarea name="reason" minLength={3} maxLength={500} required/></label>
            <button className="button primary" disabled={busy || !selected.length}>{t('Submit request', 'Soumettre la demande')}</button>
          </form>
        </details>}
      </section>
      <section className="panel form-section"><h2><AlertCircle size={19}/>{t('Delivery exceptions and charges', 'Exceptions et frais de livraison')}</h2>
        {data?.exceptions.length || data?.charges.length ? <ul className="ops-list">
          {data.exceptions.map(item => <ExceptionLine key={item.id} item={item}/>)}
          {data.charges.filter(item => admin || item.state === 'approved').map(item => <ChargeLine key={item.id} item={item}/>)}
        </ul> : <Empty title={t('No exceptions or charges', 'Aucune exception ni frais')}/>}
      </section>
    </div>
  </>
}

function Decision({ onSave, charge = false, caption, suggested }: {
  onSave: (data: { approved: boolean; reason: string; amount_cents?: number | null }) => Promise<void>
  charge?: boolean; caption: string; suggested?: number | null
}) {
  const { t } = useLanguage()
  const [approved, setApproved] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const values = new FormData(e.currentTarget)
    setBusy(true); setError(undefined)
    try {
      await onSave({ approved, reason: String(values.get('reason')),
        ...(charge ? { amount_cents: approved ? Math.round(Number(values.get('amount')) * 100) : null } : {}) })
    } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <details className="action-details review-form"><summary>{caption}</summary>
    <form className="section-form" onSubmit={submit}>
      <label className="field">{t('Decision', 'Décision')}<select value={approved ? 'approve' : 'reject'} onChange={e => setApproved(e.target.value === 'approve')}>
        <option value="approve">{t('Approve', 'Approuver')}</option><option value="reject">{t('Reject', 'Refuser')}</option></select></label>
      {charge && approved && <label className="field">{t('Approved amount (CAD)', 'Montant approuvé (CAD)')}<input name="amount" type="number" min="0" max="10000" step=".01" required
        defaultValue={suggested !== undefined && suggested !== null && suggested <= 1_000_000 ? suggested / 100 : ''}/></label>}
      <label className="field">{t('Decision reason', 'Motif de la décision')}<input name="reason" required minLength={3} maxLength={500}/></label>
      <ErrorNote error={error}/>
      <button className="button primary" disabled={busy}>{t('Save decision', 'Enregistrer la décision')}</button>
    </form>
  </details>
}

function ChargeDecision({ item, changed }: { item: Charge; changed: () => void }) {
  const { t } = useLanguage()
  const { data } = useData<{ suggested_cents: number | null }>('/commercial/charges/' + item.id + '/suggested')
  return <Decision caption={t('Review charge', 'Examiner les frais')} charge suggested={data?.suggested_cents}
    onSave={async decision => { await api('/charges/' + item.id, 'PATCH', decision); changed() }}/>
}

function Resolution({ id, changed }: { id: string; changed: () => void }) {
  const { t } = useLanguage()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  return <details className="action-details review-form"><summary>{t('Resolve exception', 'Résoudre l’exception')}</summary>
    <form className="section-form" onSubmit={e => {
      e.preventDefault()
      setBusy(true); setError(undefined)
      void api('/exceptions/' + id, 'PATCH', Object.fromEntries(new FormData(e.currentTarget))).then(changed, setError).finally(() => setBusy(false))
    }}><label className="field">{t('Resolution reason', 'Motif de la résolution')}<input name="reason" required minLength={3} maxLength={500}/></label>
      <ErrorNote error={error}/><button className="button outline" disabled={busy}>{t('Record resolution', 'Enregistrer la résolution')}</button>
    </form>
  </details>
}

export function Returns({ admin, refresh, changed, open }: { admin: boolean; refresh: number; changed: () => void; open?: (id: string) => void }) {
  const { t } = useLanguage()
  const { data, loading, error } = useData<ReturnRequest[]>('/returns', refresh, 12_000)
  return <>
    <div className="page-title"><div><h1>{t('Returns and exchanges', 'Retours et échanges')}</h1><p>{t('Track requests, replacement orders and received pieces.', 'Suivez les demandes, les remplacements et les colis reçus.')}</p></div></div>
    <ErrorNote error={error}/>
    <section className="panel form-section">{loading && !data ? <Busy/> : !data?.length ? <Empty title={t('No requests yet', 'Aucune demande')}/> :
      <ul className="ops-list">{data.map(item => <ReturnLine key={item.id} item={item} open={open} actions={admin && item.status === 'requested' &&
        <Decision caption={t('Review request', 'Examiner la demande')} onSave={async decision => { await api('/returns/' + item.id, 'PATCH', decision); changed() }}/>} />)}</ul>}
    </section>
  </>
}

export function Exceptions({ refresh, changed, open }: { refresh: number; changed: () => void; open: (id: string) => void }) {
  const { t, lang } = useLanguage()
  const [auditOpen, setAuditOpen] = useState(false)
  const { data, loading, error } = useData<{ exceptions: Exception[]; charges: Charge[];
    delayed: { id: string; reference: string; route: string; service_date: string }[] }>('/exceptions', refresh, 12_000)
  return <>
    <div className="page-title"><div><h1>{t('Delivery exceptions', 'Exceptions de livraison')}</h1>
      <p>{t('Review incidents, delayed stops and driver-submitted charges.', 'Examinez les incidents, les retards et les frais soumis par les chauffeurs.')}</p></div></div>
    <ErrorNote error={error}/>
    {loading && !data ? <Busy/> : data && <div className="ops-stack">
      <section className="panel form-section"><h2><AlertCircle size={19}/>{t('Reported issues', 'Incidents signalés')}</h2>
        {data.exceptions.length ? <ul className="ops-list">{data.exceptions.map(item => <ExceptionLine key={item.id} item={item} actions={<div className="actions">
          <button className="button outline" onClick={() => open(item.order_id)}>{t('Open order', 'Ouvrir la commande')}</button>
          {!item.resolved_at && <Resolution id={item.id} changed={changed}/>}</div>}/>)}</ul> : <Empty title={t('No reported issues', 'Aucun incident signalé')}/>}
      </section>
      <section className="panel form-section"><h2><Truck size={19}/>{t('Overdue stops', 'Arrêts en retard')}</h2>
        {data.delayed.length ? <ul className="ops-list">{data.delayed.map(stop => <li key={stop.id}>
          <div><strong>{stop.reference}</strong><span>{stop.route} · {displayDate(stop.service_date, lang)}</span></div>
          <button className="button outline" onClick={() => open(stop.id)}>{t('Open order', 'Ouvrir la commande')}</button></li>)}</ul> :
          <Empty title={t('No overdue stops', 'Aucun arrêt en retard')}/>}
      </section>
      <section className="panel form-section"><h2>{t('Additional charges', 'Frais supplémentaires')}</h2>
        {data.charges.length ? <ul className="ops-list">{data.charges.map(item => <ChargeLine key={item.id} item={item} actions={item.state === 'pending' &&
          <ChargeDecision item={item} changed={changed}/>} />)}</ul> :
          <Empty title={t('No charge proposals', 'Aucune proposition de frais')}/>}
      </section>
      <details className="panel form-section optional" onToggle={e => setAuditOpen(e.currentTarget.open)}>
        <summary>{t('Administrative audit history', 'Historique des actions administratives')}</summary>
        {auditOpen && <Audit refresh={refresh}/>}
      </details>
    </div>}
  </>
}

function Audit({ refresh }: { refresh: number }) {
  const { t, lang, label } = useLanguage()
  const { data, error, loading } = useData<{ number: number; actor: string; kind: string; details: Record<string, unknown>; created_at: string }[]>('/audit', refresh)
  return <>
    <ErrorNote error={error}/>
    {loading && !data ? <Busy/> : !data?.length ? <Empty title={t('No administrative activity recorded', 'Aucune activité administrative enregistrée')}/> :
      <ol className="timeline">{data.map(event => <li key={event.number}>
        <div><strong>{label(event.kind)}</strong><span> · {event.actor}</span>
          {typeof event.details.name === 'string' && <p>{event.details.name}</p>}</div>
        <time>{displayDate(event.created_at, lang, true)}</time>
      </li>)}</ol>}
  </>
}

export function GlobalSearch({ open }: { open: (id: string) => void }) {
  const { t } = useLanguage()
  const [query, setQuery] = useState('')
  const { data, loading, error } = useData<{ orders: Order[]; pieces: InventoryPiece[]; retailers: Organization[] }>(
    query.trim().length > 1 ? '/search?q=' + encodeURIComponent(query.trim()) : null)
  return <>
    <div className="page-title"><div><h1>{t('Global search', 'Recherche globale')}</h1><p>{t('Find orders, packages, retailers and customers.', 'Trouvez des commandes, des colis, des détaillants et des clients.')}</p></div></div>
    <label className="search inventory-search route-picker"><Search size={18}/><input value={query} maxLength={120} onChange={e => setQuery(e.target.value)}
      aria-label={t('Search all records', 'Rechercher dans tous les dossiers')} placeholder={t('Enter at least two characters', 'Saisissez au moins deux caractères')}/></label>
    <ErrorNote error={error}/>
    {loading ? <Busy/> : data && <div className="ops-stack">
      {([
        [t('Orders and customers', 'Commandes et clients'), data.orders.map(order => ({ key: order.id, title: order.reference + ' · ' + order.recipient, sub: order.organization, order: order.id }))],
        [t('Packages', 'Colis'), data.pieces.map(piece => ({ key: piece.id, title: piece.reference, sub: piece.order_reference + ' · ' + piece.organization, order: piece.order_id }))],
        [t('Retailers', 'Détaillants'), data.retailers.map(retailer => ({ key: retailer.id, title: retailer.name, sub: '', order: '' }))],
      ] as const).map(([title, items]) => <section className="panel form-section" key={title}><h2>{title}</h2>
        {items.length ? <ul className="ops-list">{items.map(item => <li key={item.key}><div><strong>{item.title}</strong>{item.sub && <span>{item.sub}</span>}</div>
          {item.order && <button className="button outline" onClick={() => open(item.order)}>{t('Open order', 'Ouvrir la commande')}</button>}</li>)}</ul> :
          <Empty title={t('No matches', 'Aucun résultat')}/>}
      </section>)}
    </div>}
  </>
}

export function Tracking({ toggle }: { toggle: () => void }) {
  const { t, lang, label } = useLanguage()
  const [token, setToken] = useState(() => location.hash.slice(1))
  const [data, setData] = useState<TrackingStatus>()
  const [error, setError] = useState<unknown>()
  const [loading, setLoading] = useState(true)
  const [responding, setResponding] = useState(false)
  const [reschedule, setReschedule] = useState(false)
  useEffect(() => {
    const updateToken = () => setToken(location.hash.slice(1))
    window.addEventListener('hashchange', updateToken)
    return () => window.removeEventListener('hashchange', updateToken)
  }, [])
  useEffect(() => {
    let active = true
    setData(undefined); setLoading(true)
    async function load() {
      try {
        if (!/^[\w-]{43}$/.test(token)) throw new RequestError('tracking_unavailable')
        const result = await api<TrackingStatus>('/tracking/lookup', 'POST', { token })
        if (active) { setData(result); setError(undefined) }
      } catch (error) {
        if (active) {
          if (error instanceof RequestError && error.code === 'tracking_unavailable') setData(undefined)
          setError(error)
        }
      } finally { if (active) setLoading(false) }
    }
    void load()
    const interval = window.setInterval(load, 15_000)
    return () => { active = false; window.clearInterval(interval) }
  }, [token])
  async function respond(kind: 'confirm' | 'reschedule', requested_date?: string) {
    if (!data?.date || responding) return
    setResponding(true); setError(undefined)
    try {
      await api('/tracking/respond','POST',{ token, response: { kind, date: data.date, requested_date } })
      setData({ ...data, response: kind }); setReschedule(false)
    } catch (error) { setError(error) } finally { setResponding(false) }
  }
  return <div className="tracking-layout"><header className="topbar"><Brand/><button className="button outline" onClick={toggle}>{lang === 'en' ? 'FR' : 'EN'}</button></header>
    <main className="tracking-content"><div className="page-title"><div><h1>{t('Track your delivery', 'Suivre votre livraison')}</h1>
      {data && <p>{data.reference}</p>}</div></div><ErrorNote error={error}/>
      {loading ? <Busy/> : data && <section className="panel form-section"><h2>{t('Current status', 'Statut actuel')} <Badge status={data.status}/></h2>
        <div className="definition"><span>{t('Scheduled date', 'Date prévue')}</span><strong>{data.date ? displayDate(data.date, lang) : t('To be scheduled', 'À planifier')}</strong></div>
        <div className="definition"><span>{t('Delivery window', 'Plage horaire')}</span><strong>{data.window || t('To be confirmed', 'À confirmer')}</strong></div>
        {data.eta_at && <div className="definition"><span>{data.eta_mode === 'road' ?
          t('Estimated arrival', 'Arrivée estimée') : t('Approximate arrival', 'Arrivée approximative')}</span>
          <strong>{displayDate(data.eta_at, lang, true)}</strong></div>}
        {data.can_respond && data.date && <div className="section-form">
          {data.response && <p role="status">{data.response === 'confirm' ? t('Delivery date confirmed.', 'Date de livraison confirmée.') :
            t('Reschedule request received. Your appointment remains scheduled until dispatch confirms a change.',
              'Demande de report reçue. Le rendez-vous reste prévu jusqu’à la confirmation de la répartition.')}</p>}
          <div className="actions">
            <button className="button primary" disabled={responding || data.response === 'confirm'} onClick={() => void respond('confirm')}>
              {t('Confirm delivery date','Confirmer la date de livraison')}</button>
            <button className="button outline" disabled={responding} onClick={() => setReschedule(!reschedule)}>
              {t('Request a different date','Demander une autre date')}</button></div>
          {reschedule && <form className="action-form" onSubmit={e => {
            e.preventDefault()
            void respond('reschedule', String(new FormData(e.currentTarget).get('date')))
          }}><label className="field">{t('Preferred date','Date souhaitée')}<input name="date" type="date" required/></label>
            <button className="button outline" disabled={responding}>{t('Send request','Envoyer la demande')}</button></form>}
        </div>}
        <ol className="timeline">{data.events.map((event, index) => <li key={event.created_at + index}><strong>{label(event.kind)}</strong>
          <time>{displayDate(event.created_at, lang, true)}</time></li>)}</ol>
      </section>}
    </main>
  </div>
}
