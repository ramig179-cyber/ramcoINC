import { useState } from 'react'
import { Download, FileSpreadsheet } from 'lucide-react'
import type { Organization } from '../shared/domain.ts'
import type { ImportCell, ImportPreview, ImportSummary } from '../shared/import-format.ts'
import { api, displayDate, RequestError, useData } from './client.ts'
import { Empty, ErrorNote, Success, useLanguage } from './ui.tsx'

function csvRows(source: string) {
  const firstLine = source.split(/\r?\n/, 1)[0]
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ','
  const result: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < source.length; index++) {
    const character = source[index]
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { cell += '"'; index++ }
      else if (quoted || !cell) quoted = !quoted
      else throw new RequestError('import_file')
    } else if (!quoted && (character === '\n' || character === '\r' || character === delimiter)) {
      row.push(cell); cell = ''
      if (character !== delimiter) {
        result.push(row); row = []
        if (character === '\r' && source[index + 1] === '\n') index++
      }
    } else cell += character
  }
  if (quoted) throw new RequestError('import_file')
  if (cell || row.length) result.push([...row, cell])
  return result
}

async function fileRows(file: File): Promise<ImportCell[][]> {
  if (file.size > 2_000_000) throw new RequestError('import_size')
  if (/\.csv$/i.test(file.name)) return csvRows((await file.text()).replace(/^\uFEFF/, ''))
  if (!/\.xlsx$/i.test(file.name)) throw new RequestError('import_file')
  try {
    const { readSheet } = await import('read-excel-file/browser')
    const rows = await readSheet(file, 1)
    return rows.map(row => row.map(cell => cell instanceof Date ? cell.toISOString().slice(0, 10) : typeof cell === 'boolean' ? String(cell) : cell))
  } catch { throw new RequestError('import_file') }
}

export function Imports({ admin, refresh, changed, open }: { admin: boolean; refresh: number; changed: () => void; open: (id: string) => void }) {
  const { t, lang, label } = useLanguage()
  const { data: organizations = [] } = useData<Organization[]>(admin ? '/organizations' : null)
  const { data: history = [] } = useData<{ id: string; confirmed_at: string; summary: ImportSummary }[]>('/imports', refresh)
  const [organization, setOrganization] = useState('')
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<ImportPreview>()
  const [result, setResult] = useState<ImportSummary>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const valid = preview?.entries.filter(item => !item.issues.length).length ?? 0
  const issueLabel = (issue: string) => ({
    import_duplicate: t('Duplicate reference', 'Référence en double'),
    import_formula: t('Replace formulas with values', 'Remplacez les formules par des valeurs'),
    recipient: t('Recipient', 'Destinataire'), street: t('Street address', 'Adresse'), external_reference: t('Retailer reference', 'Référence détaillant'),
    unit: t('Unit', 'Unité'), city: t('City', 'Ville'), postal_code: t('Postal code', 'Code postal'),
    phone: t('Phone or email', 'Téléphone ou courriel'), email: t('Email', 'Courriel'), pickup: t('Pickup location', 'Lieu de ramassage'),
    billable_pieces: t('Number of pieces', 'Nombre de colis'), description: t('Item description', 'Description des articles'),
    delivery_date: t('Requested date', 'Date demandée'), service: t('Delivery service', 'Service de livraison'),
    fulfillment_path: t('Delivery path', 'Parcours de livraison'), window: t('Delivery window', 'Plage horaire'),
    handling: t('Handling', 'Manutention'), instructions: t('Instructions', 'Consignes'),
  })[issue] ?? t('Invalid data', 'Données invalides')
  async function run(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(undefined)
    try { await operation() } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <>
    <div className="page-title"><div><h1>{t('Import deliveries', 'Importer des livraisons')}</h1>
      <p>{t('Preview and validate an Excel or CSV file before creating orders.', 'Prévisualisez et validez un fichier Excel ou CSV avant de créer les commandes.')}</p></div>
      <a className="button outline" href={'/api/imports/template.xlsx?lang=' + lang}><Download size={18}/>{t('Excel template', 'Modèle Excel')}</a></div>
    <ErrorNote error={error}/>
    <section className="panel form-section"><h2><FileSpreadsheet size={19}/>{t('Upload orders', 'Téléverser les commandes')}</h2>
      <p className="field-help">{t('Use the first worksheet, up to 250 orders. Enter one unique retailer reference per row.', 'Utilisez la première feuille, jusqu’à 250 commandes. Saisissez une référence détaillant unique par ligne.')}</p>
      <form className="section-form" onSubmit={e => {
        e.preventDefault()
        if (!file) return
        void run(async () => {
          const rows = await fileRows(file)
          if (rows.length < 2) throw new RequestError('import_empty')
          if (rows.length > 251) throw new RequestError('import_size')
          setResult(undefined); setPreview(await api('/imports/preview', 'POST', { organization_id: organization || undefined, rows }))
        })
      }}>
        {admin && <label className="field">{t('Retailer', 'Détaillant')}<select required value={organization} onChange={e => { setOrganization(e.target.value); setPreview(undefined); setResult(undefined) }}>
          <option value="">{t('Choose a retailer', 'Choisir un détaillant')}</option>{organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
        </select></label>}
        <label className="field">{t('Excel or CSV file', 'Fichier Excel ou CSV')}<input type="file" accept=".xlsx,.csv" required
          onChange={e => { setFile(e.target.files?.[0]); setPreview(undefined); setResult(undefined) }}/></label>
        <button className="button primary" disabled={busy || !file}>{t('Validate and preview', 'Valider et prévisualiser')}</button>
      </form>
    </section>
    {preview && !result && <section className="panel form-section timeline-panel">
      <h2>{t('Import preview', 'Aperçu de l’importation')}</h2>
      <p>{valid} {t('ready', 'prêtes')} · {preview.entries.length - valid} {t('with issues', 'avec erreurs')}</p>
      <ul className="ops-list">{preview.entries.map(item => <li key={item.row}><div>
        <strong>{t('Row', 'Ligne')} {item.row} · {item.reference || '—'}</strong><span>{[item.recipient, item.city, item.pieces, item.service && label(item.service)].filter(Boolean).join(' · ')}</span>
        {item.issues.length > 0 && <span>{item.issues.map(issueLabel).join(', ')}</span>}</div>
        <strong>{item.issues.length ? t('Skipped', 'Ignorée') : t('Ready', 'Prête')}</strong></li>)}</ul>
      <button className="button primary" disabled={busy || !valid} onClick={() => void run(async () => {
        setResult(await api('/imports/' + preview.id + '/confirm', 'POST')); changed()
      })}>{t('Confirm import', 'Confirmer l’importation')}</button>
    </section>}
    {result && <section className="panel form-section timeline-panel"><Success>{result.created.length} {t('orders created', 'commandes créées')} · {result.skipped.length} {t('rows skipped', 'lignes ignorées')}</Success>
      {result.created.map(order => <button className="text-button" key={order.id} onClick={() => open(order.id)}>{order.reference}</button>)}
      {result.skipped.map(item => <p key={item.row}>{t('Row', 'Ligne')} {item.row} · {issueLabel(item.issue)}</p>)}
    </section>}
    <section className="panel form-section timeline-panel"><h2>{t('Import history', 'Historique des importations')}</h2>
      {history.length ? <ul className="ops-list">{history.map(item => <li key={item.id}><div><strong>{displayDate(item.confirmed_at, lang, true)}</strong>
        <span>{item.summary.created.length} {t('created', 'créées')} · {item.summary.skipped.length} {t('skipped', 'ignorées')}</span></div></li>)}</ul> :
        <Empty title={t('No confirmed imports yet', 'Aucune importation confirmée')}/>}
    </section>
  </>
}
