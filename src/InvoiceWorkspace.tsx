import { useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowLeft, Download, FileText, Plus, X } from 'lucide-react'
import type { Account, Organization } from '../shared/domain.ts'
import type { BillableItem, FinanceRange, InvoiceDetail, InvoiceSummary, Statement } from '../shared/commercial.ts'
import { commercialLabels, invoiceLineTitle } from '../shared/commercial-copy.ts'
import { paymentMethods } from '../shared/commercial-options.ts'
import { localDate } from '../shared/config.ts'
import { api, displayDate, money, useData } from './client.ts'
import { Busy, Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

export const cents = (value: FormDataEntryValue | null) => Math.round(Number(value) * 100)
export const rangeQuery = (range: FinanceRange) => 'start=' + range.start + '&end=' + range.end
type ManualLine = { id: string; title_en: string; title_fr: string; quantity: string; unit: string; gst: boolean; qst: boolean }
const labelFor = (kind: string, lang: 'en' | 'fr') => commercialLabels[kind]?.[lang === 'en' ? 0 : 1] ?? kind

function DraftInvoice({ retailers, range, selected, saved }: {
  retailers: Organization[]; range: FinanceRange; selected: string; saved: (id: string) => void;
}) {
  const { t, lang } = useLanguage()
  const [organization, setOrganization] = useState(selected || retailers[0]?.id || '')
  const [dates, setDates] = useState(range)
  const [automatic, setAutomatic] = useState(true)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [manual, setManual] = useState<ManualLine[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [request] = useState(() => crypto.randomUUID())
  const billable = useData<BillableItem[]>(organization && dates.start && dates.end && dates.end >= dates.start ?
    '/commercial/billable?organization=' + organization + '&' + rangeQuery(dates) : null)
  function edit(id: string, changes: Partial<ManualLine>) {
    setManual(items => items.map(item => item.id === id ? { ...item, ...changes } : item))
  }
  function toggle(item: BillableItem) {
    setChosen(previous => {
      const next = new Set(previous)
      if (next.has(item.source_id)) next.delete(item.source_id)
      else next.add(item.source_id)
      return next
    })
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const items = (billable.data ?? []).filter(item => chosen.has(item.source_id))
      const draft = await api<{ id: string }>('/commercial/invoices', 'POST', {
        ...dates, organization_id: organization, request_id: request, include_eligible: automatic,
        order_ids: items.filter(item => item.kind === 'order').map(item => item.source_id),
        charge_ids: items.filter(item => item.kind === 'charge').map(item => item.source_id),
        manual_lines: manual.map(item => ({ title_en: item.title_en, title_fr: item.title_fr, quantity: Number(item.quantity),
          unit_cents: Math.round(Number(item.unit) * 100), gst_taxable: item.gst, qst_taxable: item.qst })),
      })
      saved(draft.id)
    } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <form className="panel form-section" onSubmit={submit}>
    <h2>{t('Create an invoice draft', 'Créer un brouillon de facture')}</h2>
    <label className="field">{t('Retailer', 'Détaillant')}<select required aria-label={t('Retailer', 'Détaillant')} value={organization}
      onChange={e => { setOrganization(e.target.value); setChosen(new Set()) }}><option value="">{t('Choose a retailer', 'Choisir un détaillant')}</option>
      {retailers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <div className="fields two">
      <label className="field">{t('Billing period start', 'Début de la période')}<input type="date" required value={dates.start} onChange={e => {
        setDates({ ...dates, start: e.target.value }); setChosen(new Set())
      }}/></label>
      <label className="field">{t('Billing period end', 'Fin de la période')}<input type="date" required min={dates.start} value={dates.end} onChange={e => {
        setDates({ ...dates, end: e.target.value }); setChosen(new Set())
      }}/></label>
    </div>
    <label className="checkbox"><input type="checkbox" checked={automatic} onChange={e => setAutomatic(e.target.checked)}/>
      {t('Include all eligible deliveries and charges', 'Inclure toutes les livraisons et tous les frais admissibles')}</label>
    <ErrorNote error={billable.error}/>
    {billable.data?.length ? <ul className="ops-list billable-list">{billable.data.map(item => <li key={item.source_id}>
      <div><strong>{item.reference}</strong><span>{item.billable_on} · {labelFor(item.extra_kind ?? item.service, lang)}</span></div>
      <strong>{money(item.price_cents, lang)}</strong>
      {!automatic && <label className="checkbox"><input type="checkbox" checked={chosen.has(item.source_id)} onChange={() => toggle(item)}/>
        {t('Include', 'Inclure')}</label>}
    </li>)}</ul> : <p className="field-help">{t('Eligible unbilled items will appear here.', 'Les éléments admissibles non facturés s’afficheront ici.')}</p>}
    {manual.map(item => <section className="inset" key={item.id}>
      <div className="fields two full">
        <label className="field">{t('English line description', 'Description en anglais')}<input required value={item.title_en} maxLength={140} onChange={e => edit(item.id, { title_en: e.target.value })}/></label>
        <label className="field">{t('French line description', 'Description en français')}<input required value={item.title_fr} maxLength={140} onChange={e => edit(item.id, { title_fr: e.target.value })}/></label>
        <label className="field">{t('Quantity', 'Quantité')}<input type="number" min="1" max="1000" required value={item.quantity} onChange={e => edit(item.id, { quantity: e.target.value })}/></label>
        <label className="field">{t('Unit price CAD', 'Prix unitaire CAD')}<input type="number" min=".01" step=".01" required value={item.unit} onChange={e => edit(item.id, { unit: e.target.value })}/></label>
      </div>
      <div className="actions"><label className="checkbox"><input type="checkbox" checked={item.gst} onChange={e => edit(item.id, { gst: e.target.checked })}/>{t('GST applies', 'TPS applicable')}</label>
        <label className="checkbox"><input type="checkbox" checked={item.qst} onChange={e => edit(item.id, { qst: e.target.checked })}/>{t('QST applies', 'TVQ applicable')}</label>
        <button className="button outline" type="button" onClick={() => setManual(items => items.filter(row => row.id !== item.id))}><X size={16}/>{t('Remove line', 'Retirer la ligne')}</button></div>
    </section>)}
    <ErrorNote error={error}/>
    <div className="actions">
      <button className="button outline" type="button" disabled={manual.length >= 50} onClick={() =>
        setManual(items => [...items, { id: crypto.randomUUID(), title_en: '', title_fr: '', quantity: '1', unit: '', gst: true, qst: true }])}>
        <Plus size={16}/>{t('Add manual line', 'Ajouter une ligne manuelle')}</button>
      <button className="button primary" disabled={busy || !organization}>{t('Save draft', 'Enregistrer le brouillon')}</button>
    </div>
  </form>
}

function InvoicePage({ id, staff, refresh, reload, back }: {
  id: string; staff: boolean; refresh: number; reload: () => void; back: () => void;
}) {
  const { t, lang } = useLanguage()
  const endpoint = '/commercial/invoices/' + id
  const { data: invoice, error: loadError, loading } = useData<InvoiceDetail>(endpoint, refresh)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [entryId, setEntryId] = useState(() => crypto.randomUUID())
  const [creditId, setCreditId] = useState(() => crypto.randomUUID())
  async function run(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try { await action(); reload(); setNotice(t('Record saved.', 'Écriture enregistrée.')) }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  function postPayment(e: FormEvent<HTMLFormElement>, kind: 'payment' | 'refund') {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    void run(async () => {
      await api(endpoint + '/payments', 'POST', { kind, operation_id: entryId, amount_cents: cents(data.get('amount')),
        method: data.get('method'), posted_date: data.get('date'), reference: data.get('reference'), notes: data.get('notes') })
      setEntryId(crypto.randomUUID()); form.reset()
    })
  }
  const paymentForm = (kind: 'payment' | 'refund', maximum: number) => <details className="action-details">
    <summary>{kind === 'payment' ? t('Record payment', 'Enregistrer un paiement') : t('Record refund', 'Enregistrer un remboursement')}</summary>
    <form className="section-form" onSubmit={e => postPayment(e, kind)}>
      <div className="fields two"><label className="field">{t('Amount CAD', 'Montant CAD')}<input name="amount" type="number" required min=".01" max={maximum / 100} step=".01"/></label>
        <label className="field">{t('Payment method', 'Mode de paiement')}<select name="method">{paymentMethods.map(method =>
          <option value={method} key={method}>{labelFor(method, lang)}</option>)}</select></label>
        <label className="field">{t('Posting date', 'Date d’écriture')}<input type="date" name="date" required min={invoice?.issue_date ?? undefined} max={localDate()} defaultValue={localDate()}/></label>
        <label className="field">{t('Reference', 'Référence')}<input name="reference" maxLength={100}/></label></div>
      <label className="field">{t('Notes or reason', 'Notes ou motif')}<textarea name="notes" maxLength={500} required={kind === 'refund'} minLength={kind === 'refund' ? 3 : undefined}/></label>
      <button className="button primary" disabled={busy}>{kind === 'payment' ? t('Save payment', 'Enregistrer le paiement') : t('Save refund', 'Enregistrer le remboursement')}</button>
    </form>
  </details>
  if (!invoice) return <><button className="text-button" onClick={back}><ArrowLeft size={17}/>{t('Back to invoices', 'Retour aux factures')}</button>
    <ErrorNote error={loadError}/>{loading && <Busy/>}</>
  const canCredit = invoice.subtotal_cents - invoice.credits.reduce((sum, credit) => sum + credit.subtotal_cents, 0)
  return <div className="ops-stack">
    <button className="text-button" onClick={back}><ArrowLeft size={17}/>{t('Back to invoices', 'Retour aux factures')}</button>
    <ErrorNote error={error || loadError}/>{notice && <Success>{notice}</Success>}
    <section className="panel form-section"><div className="section-title"><div>
      <h2>{invoice.number ?? labelFor(invoice.status, lang)} · {invoice.retailer}</h2>
      <p>{invoice.period_start} – {invoice.period_end}{invoice.due_date && ' · ' + t('Due ', 'Échéance ') + displayDate(invoice.due_date, lang)}</p>
    </div><a className="button outline" href={'/api' + endpoint + '/document.pdf'} target="_blank" rel="noopener">
      <Download size={17}/>{t('Invoice PDF', 'Facture PDF')}</a></div>
      <ul className="ops-list">{invoice.lines.map((line, index) => <li key={index}>
        <div><strong>{invoiceLineTitle(line, lang)}</strong><span>{line.order_reference} {line.rate_version !== null &&
          ' · ' + t('Rate version ', 'Version du tarif ') + line.rate_version} · {line.quantity} × {money(line.unit_cents, lang)}</span></div>
        <strong>{money(line.amount_cents, lang)}</strong>
      </li>)}</ul>
      <div className="definition"><span>{t('Subtotal', 'Sous-total')}</span><strong>{money(invoice.subtotal_cents, lang)}</strong></div>
      <div className="definition"><span>{t('GST', 'TPS')}</span><strong>{money(invoice.gst_cents, lang)}</strong></div>
      <div className="definition"><span>{t('QST', 'TVQ')}</span><strong>{money(invoice.qst_cents, lang)}</strong></div>
      <div className="definition total"><span>{t('Original invoice total', 'Total initial de la facture')}</span><strong>{money(invoice.total_cents, lang)}</strong></div>
      {invoice.status === 'issued' && <>
        <div className="definition"><span>{t('Credits', 'Crédits')}</span><strong>{money(invoice.credit_cents, lang)}</strong></div>
        <div className="definition"><span>{t('Payments net of refunds', 'Paiements nets des remboursements')}</span><strong>{money(invoice.paid_cents, lang)}</strong></div>
        <div className="definition total"><span>{t('Outstanding balance', 'Solde à payer')}</span><strong>{money(invoice.balance_cents, lang)}</strong></div>
      </>}
      {staff && (invoice.status === 'draft' || invoice.status === 'approved') && <>
        <div className="actions"><button className="button primary" disabled={busy} onClick={() => void run(() => api(endpoint, 'PATCH',
          { action: invoice.status === 'draft' ? 'approve' : 'issue' }))}>
          {invoice.status === 'draft' ? t('Approve draft', 'Approuver le brouillon') : t('Issue invoice', 'Émettre la facture')}</button></div>
        <details className="action-details"><summary>{t('Cancel draft and release its deliveries', 'Annuler le brouillon et libérer les livraisons')}</summary>
          <form className="section-form" onSubmit={e => {
            e.preventDefault()
            const reason = new FormData(e.currentTarget).get('reason')
            void run(() => api(endpoint, 'PATCH', { action: 'cancel', reason }))
          }}><label className="field">{t('Reason', 'Motif')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Confirm cancellation', 'Confirmer l’annulation')}</button></form>
        </details>
      </>}
    </section>
    {invoice.status === 'issued' && <section className="panel form-section"><h2>{t('Payments, credits and refunds', 'Paiements, crédits et remboursements')}</h2>
      <ul className="ops-list">
        {invoice.credits.map(credit => <li key={credit.id}><div><strong>{credit.number}</strong><span>{credit.posted_date} · {credit.reason}</span></div>
          <strong>{money(credit.total_cents, lang)}</strong><a className="button outline" href={'/api' + endpoint + '/document.pdf?credit=' + credit.id} target="_blank" rel="noopener">
            <Download size={16}/>{t('Credit note PDF', 'Note de crédit PDF')}</a></li>)}
        {invoice.payments.map(item => <li key={item.id}><div><strong>{labelFor(item.kind, lang)} · {labelFor(item.method, lang)}</strong>
          <span>{[item.posted_date, item.reference, item.notes].filter(Boolean).join(' · ')}</span></div><strong>{money(item.amount_cents, lang)}</strong></li>)}
      </ul>
      {staff && <>
        {invoice.balance_cents > 0 && paymentForm('payment', invoice.balance_cents)}
        {canCredit > 0 && <details className="action-details"><summary>{t('Issue a credit note', 'Émettre une note de crédit')}</summary>
          <form className="section-form" onSubmit={e => {
            e.preventDefault()
            const form = e.currentTarget
            const values = new FormData(form)
            void run(async () => {
              await api(endpoint + '/credits', 'POST', { operation_id: creditId, subtotal_cents: cents(values.get('subtotal')), reason: values.get('reason') })
              setCreditId(crypto.randomUUID()); form.reset()
            })
          }}>
            <label className="field">{t('Credit before taxes (CAD)', 'Crédit avant taxes (CAD)')}<input type="number" name="subtotal" min=".01" step=".01" max={canCredit / 100} required/></label>
            <label className="field">{t('Reason', 'Motif')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Confirm credit note', 'Confirmer la note de crédit')}</button>
          </form>
        </details>}
        {invoice.refundable_cents > 0 && paymentForm('refund', invoice.refundable_cents)}
      </>}
      {!invoice.credits.length && !invoice.payments.length && <Empty title={t('No payment activity recorded', 'Aucune activité de paiement')}/>}
    </section>}
  </div>
}

function AccountStatement({ organization, range, refresh, open }: { organization: string; range: FinanceRange; refresh: number; open: (id: string) => void }) {
  const { t, lang } = useLanguage()
  const path = '/commercial/statements/' + organization
  const { data, error, loading } = useData<Statement>(path + '?' + rangeQuery(range), refresh)
  return <section className="panel form-section"><div className="section-title"><h2>{t('Account statement', 'Relevé de compte')}</h2>
    <a className="button outline" href={'/api' + path + '/statement.csv?' + rangeQuery(range) + '&lang=' + lang}><Download size={16}/>{t('CSV statement', 'Relevé CSV')}</a></div>
    <ErrorNote error={error}/>{loading && !data ? <Busy/> : data && <>
      <div className="definition"><span>{t('Opening balance', 'Solde d’ouverture')}</span><strong>{money(data.opening_cents, lang)}</strong></div>
      <ul className="ops-list">{data.entries.map((entry, index) => <li key={index}>
        <div><button className="row-link" onClick={() => open(entry.invoice_id)}>{labelFor(entry.kind, lang)} · {entry.reference}</button>
          <span>{entry.date} · {t('Balance', 'Solde')} {money(entry.balance_cents, lang)}</span></div><strong>{money(entry.amount_cents, lang)}</strong>
      </li>)}</ul>
      <div className="definition total"><span>{t('Closing balance', 'Solde de clôture')}</span><strong>{money(data.closing_cents, lang)}</strong></div>
    </>}
  </section>
}

export function InvoiceWorkspace({ account, retailers, range, refresh, reload }: {
  account: Account; retailers: Organization[]; range: FinanceRange; refresh: number; reload: () => void;
}) {
  const { t, lang } = useLanguage()
  const staff = account.role === 'admin' || account.role === 'finance'
  const [organization, setOrganization] = useState(account.organization_id ?? '')
  const [selected, setSelected] = useState('')
  const [creating, setCreating] = useState(false)
  const [statement, setStatement] = useState(false)
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const list = useData<InvoiceSummary[]>(selected ? null : '/commercial/invoices' + (organization ? '?organization=' + organization : ''), refresh)
  if (selected) return <InvoicePage key={selected} id={selected} staff={staff} refresh={refresh} reload={reload} back={() => setSelected('')}/>
  return <div className="ops-stack">
    <section className="panel form-section">
      <div className="section-title"><h2><FileText size={19}/>{t('Invoices', 'Factures')}</h2>
        {staff && <div className="actions"><button className="button primary" onClick={() => setCreating(!creating)}>
          <Plus size={16}/>{t('New invoice', 'Nouvelle facture')}</button>
          <button className="button outline" disabled={busy} onClick={() => {
            setBusy(true); setError(undefined); setNotice('')
            void api<{ created: string[] }>('/commercial/cycles/prepare', 'POST').then(result => {
              setNotice(result.created.length + ' ' + t('drafts prepared', 'brouillons préparés')); reload()
            }, setError).finally(() => setBusy(false))
          }}>{t('Prepare due drafts', 'Préparer les brouillons dus')}</button></div>}
      </div>
      {staff && <label className="field">{t('Filter by retailer', 'Filtrer par détaillant')}<select value={organization} onChange={e => setOrganization(e.target.value)}>
        <option value="">{t('All retailers', 'Tous les détaillants')}</option>{retailers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <ErrorNote error={list.error || error}/>{notice && <Success>{notice}</Success>}
      {organization && <button className="button outline" aria-expanded={statement} onClick={() => setStatement(!statement)}>
        {t('Account statement', 'Relevé de compte')}</button>}
      {list.loading && !list.data ? <Busy /> : list.data?.length ? <ul className="ops-list">{list.data.map(invoice => <li key={invoice.id}>
        <div><button className="row-link" onClick={() => setSelected(invoice.id)}>{invoice.number ?? labelFor(invoice.status, lang)} · {invoice.retailer}</button>
          <span>{invoice.period_start} – {invoice.period_end} · {invoice.overdue ? t('Overdue', 'En retard') : labelFor(invoice.status, lang)}</span></div>
        <div><strong>{money(invoice.total_cents, lang)}</strong>{invoice.status === 'issued' && <span>{t('Due', 'Solde')} {money(invoice.balance_cents, lang)}</span>}</div>
      </li>)}</ul> : <Empty title={t('No invoices yet', 'Aucune facture')}/>}
    </section>
    {creating && staff && <DraftInvoice retailers={retailers} range={range} selected={organization} saved={id => { reload(); setCreating(false); setSelected(id) }}/>}
    {statement && organization && <AccountStatement organization={organization} range={range} refresh={refresh} open={setSelected}/>}
  </div>
}
