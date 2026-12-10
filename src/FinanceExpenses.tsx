import { useState } from 'react'
import type { FormEvent } from 'react'
import { Download, Plus } from 'lucide-react'
import type { Organization } from '../shared/domain.ts'
import type { Expense, FinanceRange, RecurringExpense } from '../shared/commercial.ts'
import { expenseCadences, expenseCategories, expenseScopes } from '../shared/commercial-options.ts'
import { commercialLabels } from '../shared/commercial-copy.ts'
import { localDate } from '../shared/config.ts'
import { api, money, RequestError, useData } from './client.ts'
import { cents, rangeQuery } from './InvoiceWorkspace.tsx'
import { Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

export type FinanceLookups = {
  retailers: Organization[]; trucks: { id: string; name: string }[]; routes: { id: string; name: string; date: string }[];
}

async function receiptData(file: File) {
  if (file.size > 2_000_000 || !['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) throw new RequestError('expense_receipt_invalid')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new RequestError('expense_receipt_invalid'))
    reader.readAsDataURL(file)
  })
}

export function FinanceExpenses({ lookups, range, refresh, reload }: {
  lookups: FinanceLookups; range: FinanceRange; refresh: number; reload: () => void;
}) {
  const { t, lang } = useLanguage()
  const [scope, setScope] = useState<Expense['scope']>('general')
  const [repeat, setRepeat] = useState(false)
  const [operation, setOperation] = useState(() => crypto.randomUUID())
  const [error, setError] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const data = useData<{ expenses: Expense[]; recurring: RecurringExpense[] }>('/commercial/expenses?' + rangeQuery(range), refresh)
  const label = (key: string) => commercialLabels[key]?.[lang === 'en' ? 0 : 1] ?? key
  async function run(action: () => Promise<unknown>, message: string) {
    if (busy) return
    setBusy(true); setError(undefined); setNotice('')
    try { await action(); reload(); setNotice(message) }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    void run(async () => {
      const attachment = values.get('receipt')
      const receipt = attachment instanceof File && attachment.size ? await receiptData(attachment) : null
      await api('/commercial/expenses', 'POST', { operation_id: operation, category: values.get('category'),
        amount_cents: cents(values.get('amount')), description: values.get('description'), expense_date: values.get('expense_date'),
        scope, route_id: values.get('route_id') || null, vehicle_id: values.get('vehicle_id') || null,
        source_reference: values.get('reference') || '', receipt,
        recurrence: repeat ? { cadence: values.get('cadence'), end_date: values.get('end_date') || null } : null,
      })
      setOperation(crypto.randomUUID()); form.reset(); setScope('general'); setRepeat(false)
    }, repeat ? t('Recurring expense saved.', 'Dépense récurrente enregistrée.') : t('Expense recorded.', 'Dépense enregistrée.'))
  }
  function stop(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault()
    const reason = new FormData(event.currentTarget).get('reason')
    void run(() => api(path, 'PATCH', { reason }), t('Expense history updated.', 'Historique des dépenses mis à jour.'))
  }
  return <div className="ops-stack">
    <ErrorNote error={error || data.error}/>{notice && <Success>{notice}</Success>}
    <form className="panel form-section" onSubmit={save}><h2>{t('Record an expense', 'Enregistrer une dépense')}</h2>
      <div className="fields two">
        <label className="field">{t('Category', 'Catégorie')}<select name="category">{expenseCategories.map(item => <option key={item} value={item}>{label(item)}</option>)}</select></label>
        <label className="field">{t('Expense date', 'Date de dépense')}<input type="date" name="expense_date" required defaultValue={localDate()}/></label>
        <label className="field">{t('Description', 'Description')}<input name="description" required maxLength={160}/></label>
        <label className="field">{t('Amount CAD', 'Montant CAD')}<input name="amount" required type="number" min=".01" step=".01"/></label>
        <label className="field">{t('Allocate to', 'Affecter à')}<select aria-label={t('Allocate to', 'Affecter à')} value={scope} onChange={e => setScope(e.target.value as Expense['scope'])}>
          {expenseScopes.map(item => <option value={item} key={item}>{label(item)}</option>)}</select></label>
        {scope === 'truck' && <label className="field">{t('Truck', 'Camion')}<select name="vehicle_id" required defaultValue="">
          <option value="">{t('Choose a truck', 'Choisir un camion')}</option>{lookups.trucks.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {scope === 'route' && <label className="field">{t('Route', 'Tournée')}<select name="route_id" required defaultValue="">
          <option value="">{t('Choose a route', 'Choisir une tournée')}</option>{lookups.routes.map(item => <option key={item.id} value={item.id}>{item.date} · {item.name}</option>)}</select></label>}
      </div>
      <label className="checkbox"><input type="checkbox" checked={repeat} onChange={e => setRepeat(e.target.checked)}/>{t('Repeat this expense', 'Répéter cette dépense')}</label>
      {repeat ? <div className="fields two">
        <label className="field">{t('Frequency', 'Fréquence')}<select name="cadence">{expenseCadences.map(item => <option key={item} value={item}>{label(item)}</option>)}</select></label>
        <label className="field">{t('End date (optional)', 'Date de fin (facultative)')}<input type="date" name="end_date"/></label>
      </div> : <div className="fields two">
        <label className="field">{t('Receipt reference', 'Référence du reçu')}<input name="reference" maxLength={100}/></label>
        <label className="field">{t('Receipt (PDF, PNG or JPEG)', 'Reçu (PDF, PNG ou JPEG)')}<input type="file" name="receipt" accept="application/pdf,image/png,image/jpeg"/></label>
      </div>}
      <button className="button primary" disabled={busy}><Plus size={17}/>{t('Save expense', 'Enregistrer la dépense')}</button>
    </form>
    <section className="panel form-section"><h2>{t('Expense ledger', 'Registre des dépenses')}</h2>
      {data.data?.expenses.length ? <ul className="ops-list">{data.data.expenses.map(item => <li key={item.id}>
        <div><strong>{item.description}</strong><span>{item.expense_date} · {label(item.category)} · {label(item.scope)}
          {item.voided_at && ' · ' + t('Voided', 'Annulée')}</span>{item.void_reason && <span>{item.void_reason}</span>}</div>
        <strong>{money(item.amount_cents, lang)}</strong>
        {item.has_receipt && <a className="button outline" href={'/api/commercial/expenses/' + item.id + '/receipt'}>
          <Download size={16}/>{t('Receipt', 'Reçu')}</a>}
        {!item.voided_at && <details className="action-details review-form"><summary>{t('Void expense', 'Annuler la dépense')}</summary>
          <form className="section-form" onSubmit={e => stop(e, '/commercial/expenses/' + item.id + '/void')}>
            <label className="field">{t('Reason', 'Motif')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Confirm void', 'Confirmer l’annulation')}</button>
          </form></details>}
      </li>)}</ul> : <Empty title={t('No expenses in this period', 'Aucune dépense dans cette période')}/>}
    </section>
    <section className="panel form-section"><div className="section-title"><h2>{t('Recurring expenses', 'Dépenses récurrentes')}</h2>
      <button className="button outline" disabled={busy} onClick={() => void run(async () => {
        const result = await api<{ posted: number }>('/commercial/recurring/post', 'POST')
        return result
      }, t('Due recurring expenses processed.', 'Dépenses récurrentes dues traitées.'))}>{t('Post due expenses', 'Comptabiliser les dépenses dues')}</button></div>
      {data.data?.recurring.length ? <ul className="ops-list">{data.data.recurring.map(item => <li key={item.id}><div><strong>{item.description}</strong>
        <span>{label(item.cadence)} · {item.active ? t('Next ', 'Suivante ') + item.next_date : t('Stopped', 'Arrêtée')}</span></div><strong>{money(item.amount_cents, lang)}</strong>
        {item.active && <details className="action-details review-form"><summary>{t('Stop recurrence', 'Arrêter la récurrence')}</summary>
          <form className="section-form" onSubmit={e => stop(e, '/commercial/recurring/' + item.id + '/stop')}>
            <label className="field">{t('Reason', 'Motif')}<input name="reason" required minLength={3} maxLength={500}/></label>
            <button className="button outline" disabled={busy}>{t('Stop future entries', 'Arrêter les prochaines écritures')}</button>
          </form></details>}
      </li>)}</ul> : <Empty title={t('No recurring expenses', 'Aucune dépense récurrente')}/>}
    </section>
  </div>
}
