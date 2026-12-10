import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { id, orderInput } from '../shared/domain.ts'
import type { OrderInput } from '../shared/domain.ts'
import type { ImportSummary } from '../shared/import-format.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent, insertOrder, resolveOrganization } from './orders.ts'

export const importInput = z.object({
  organization_id: id.optional(),
  rows: z.array(z.array(z.union([z.string().max(600), z.number(), z.null()])).max(32)).min(2).max(251),
})
type ImportEntry = {
  row: number; reference: string; recipient: string; city: string; issues: string[]; order: OrderInput | null; requestId: string;
}
const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
const columns: Record<string, keyof OrderInput> = {
  external_reference: 'external_reference', reference: 'external_reference', recipient: 'recipient', destinataire: 'recipient',
  phone: 'phone', telephone: 'phone', email: 'email', courriel: 'email', street: 'street', adresse: 'street', unit: 'unit', unite: 'unit',
  city: 'city', ville: 'city', postal_code: 'postal_code', code_postal: 'postal_code', pickup: 'pickup', ramassage: 'pickup',
  description: 'description', service: 'service', billable_pieces: 'billable_pieces', pieces: 'billable_pieces',
  delivery_date: 'delivery_date', date_livraison: 'delivery_date', window: 'window', plage_horaire: 'window',
  instructions: 'instructions', handling: 'handling', manutention: 'handling', fulfillment_path: 'fulfillment_path', parcours: 'fulfillment_path',
}
const needed = ['external_reference', 'recipient', 'street', 'city', 'postal_code', 'pickup', 'description', 'service', 'billable_pieces']
const serviceAlias: Record<string, string> = {
  doorstep: 'doorstep', 'au seuil': 'doorstep', room: 'room', 'room of choice': 'room', 'piece au choix': 'room',
  white_glove: 'white_glove', 'white glove': 'white_glove', 'service haut de gamme': 'white_glove',
}

export function previewImport(db: Database, actor: Actor, form: z.infer<typeof importInput>) {
  requireRole(actor, 'admin', 'retailer')
  const organizationId = resolveOrganization(actor, form.organization_id)
  const [header, ...values] = form.rows
  const fields = header.map(cell => columns[normalize(String(cell ?? '')).replace(/\s+/g, '_')])
  const mapped = fields.filter(Boolean)
  if (new Set(mapped).size !== mapped.length || needed.some(field => !mapped.includes(field as keyof OrderInput))) {
    throw new ApiError(400, 'import_headers')
  }
  return withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT id FROM organizations WHERE id = $1', [organizationId])) throw new ApiError(404, 'not_found')
    const seen = new Set<string>()
    const entries: ImportEntry[] = []
    for (const [offset, row] of values.entries()) {
      if (row.every(cell => cell == null || String(cell).trim() === '')) continue
      const raw = Object.fromEntries(fields.flatMap((field, index) => field ? [[field, String(row[index] ?? '').trim()]] : []))
      const reference = raw.external_reference ?? ''
      const parsed = orderInput.safeParse({
        ...raw, external_reference: reference, unit: raw.unit ?? '', phone: raw.phone ?? '', email: raw.email ?? '',
        window: raw.window ?? '', instructions: raw.instructions ?? '', handling: raw.handling ?? '',
        delivery_date: raw.delivery_date || null, billable_pieces: Number(raw.billable_pieces),
        service: serviceAlias[normalize(raw.service ?? '')], fulfillment_path: raw.fulfillment_path ?
          ({ direct: 'direct', warehouse: 'warehouse', entrepot: 'warehouse' })[normalize(raw.fulfillment_path)] ?? raw.fulfillment_path : 'direct',
      })
      const issues = parsed.success ? [] : parsed.error.issues.map(issue => String(issue.path[0] ?? 'invalid_fields'))
      if (!reference) issues.push('external_reference')
      if (row.some(cell => typeof cell === 'string' && /^\s*=/.test(cell))) issues.push('import_formula')
      const key = reference.toLowerCase()
      if (key && (seen.has(key) || await one(tx, 'SELECT id FROM orders WHERE organization_id = $1 AND lower(external_reference) = $2 LIMIT 1', [organizationId, key]))) {
        issues.push('import_duplicate')
      }
      if (key) seen.add(key)
      entries.push({ row: offset + 2, reference, recipient: raw.recipient ?? '', city: raw.city ?? '',
        issues: [...new Set(issues)], order: parsed.success && !issues.length ? parsed.data : null, requestId: randomUUID() })
    }
    if (!entries.length) throw new ApiError(400, 'import_empty')
    const job = await one<{ id: string }>(tx, 'INSERT INTO order_imports (organization_id, actor_id, entries) VALUES ($1,$2,$3) RETURNING id',
      [organizationId, actor.id, JSON.stringify(entries)])
    return { ...job, entries: entries.map(({ row, reference, recipient, city, issues, order }) =>
      ({ row, reference, recipient, city, issues, pieces: order?.billable_pieces, service: order?.service })) }
  })
}

export function confirmImport(db: Database, actor: Actor, jobId: string) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, async tx => {
    const job = await one<{ organization_id: string; entries: ImportEntry[]; summary: ImportSummary | null; fresh: boolean }>(tx,
      "SELECT organization_id, entries, summary, created_at > now() - interval '24 hours' AS fresh FROM order_imports WHERE id = $1 FOR UPDATE", [jobId])
    if (!job) throw new ApiError(404, 'not_found')
    if (job.summary) return job.summary
    if (!job.fresh) throw new ApiError(409, 'import_expired')
    const summary: ImportSummary = { created: [], skipped: [] }
    for (const entry of job.entries) {
      if (!entry.order) {
        summary.skipped.push({ row: entry.row, issue: entry.issues[0] ?? 'invalid_fields' })
        continue
      }
      if (await one(tx, 'SELECT id FROM orders WHERE organization_id = $1 AND lower(external_reference) = $2 LIMIT 1',
        [job.organization_id, entry.reference.toLowerCase()])) {
        summary.skipped.push({ row: entry.row, issue: 'import_duplicate' })
        continue
      }
      const order = await insertOrder(tx, actor, job.organization_id, entry.requestId, entry.order)
      await appendEvent(tx, actor.id, order.id, 'imported', { details: { import_id: jobId, row: entry.row } })
      summary.created.push({ row: entry.row, ...order })
    }
    await tx.query("UPDATE order_imports SET confirmed_at = now(), summary = $2, entries = '[]' WHERE id = $1", [jobId, JSON.stringify(summary)])
    return summary
  })
}

export function importHistory(db: Database, actor: Actor) {
  requireRole(actor, 'admin', 'retailer')
  return withActor(db, actor, tx => rows(tx,
    'SELECT id, created_at, confirmed_at, summary FROM order_imports WHERE confirmed_at IS NOT NULL ORDER BY created_at DESC LIMIT 30'))
}
