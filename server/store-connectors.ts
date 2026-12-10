import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { connectorInput, StoreConnector, storeProviders } from '../shared/automation.ts'
import { orderInput } from '../shared/domain.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { insertOrder } from './orders.ts'

type Provider = typeof storeProviders[number]
type PrivateConnector = StoreConnector & { secret: string }
type Envelope = { provider: Provider; signature: string; source: string; topic: string; receipt: string }
type ImportResult = { result: string; order_id?: string | null }
const text = z.string().nullish().transform(value => value?.trim() ?? '')
const shopId = z.union([z.string().regex(/^[\w-]{1,70}$/), z.number().int().positive().safe().transform(String)])
const address = z.object({
  first_name: text, last_name: text, name: text, address1: text, address2: text, address_1: text, address_2: text,
  phone: text, email: text, city: text, zip: text, postcode: text, country: text, country_code: text,
  province: text, province_code: text, state: text,
})
const storeOrder = z.object({
  id: shopId, shipping_address: address.nullish(), shipping: address.nullish(), billing: address.nullish(),
  billing_address: address.nullish(), email: text, phone: text, note: text, customer_note: text,
  shipping_lines: z.array(z.object({ code: text, method_id: text, title: text, method_title: text })).max(20).default([]),
  line_items: z.array(z.object({ sku: text, product_id: shopId.nullish(), name: text, title: text,
    quantity: z.number().int().min(1).max(30) })).min(1).max(30),
})

function owned(actor: Actor, organization?: string) {
  requireRole(actor, 'retailer', 'admin')
  const tenant = actor.role === 'retailer' ? actor.organization_id : organization
  if (!tenant || (organization && tenant !== organization)) throw new ApiError(404, 'not_found')
  return tenant
}
export function listStores(db: Database, actor: Actor, organization?: string) {
  const tenant = owned(actor, organization)
  return withActor(db, actor, async tx => ({
    connectors: await rows<StoreConnector>(tx, `SELECT id,organization_id,provider,name,profile,active
      FROM store_connectors WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 100`, [tenant]),
    activity: await rows(tx, `SELECT a.id,a.connector_id,c.name,a.external_id,a.order_id,a.result,a.created_at FROM store_activity a
      JOIN store_connectors c ON c.id=a.connector_id WHERE c.organization_id=$1 ORDER BY a.created_at DESC LIMIT 100`, [tenant]),
  }))
}
export async function saveStore(db: Database, actor: Actor, organization: string | undefined, form: z.infer<typeof connectorInput>, id?: string) {
  const tenant = owned(actor, organization)
  const secret = randomBytes(32).toString('base64url')
  return db.transaction(async tx => {
    if (!await one(tx, 'SELECT id FROM organizations WHERE id=$1', [tenant])) throw new ApiError(404, 'not_found')
    const saved = id ? await one<{ id: string }>(tx, `UPDATE store_connectors SET name=$4,profile=$5 WHERE id=$1 AND organization_id=$2
      AND provider=$3 AND active RETURNING id`, [id, tenant, form.provider, form.name, JSON.stringify(form.profile)]) :
      await one<{ id: string }>(tx, 'INSERT INTO store_connectors(organization_id,provider,name,profile,secret) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [tenant, form.provider, form.name, JSON.stringify(form.profile), secret])
    if (!saved) throw new ApiError(404, 'not_found')
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'store_connector_saved',$2)",
      [actor.id, JSON.stringify({ connector_id: saved.id, organization_id: tenant, provider: form.provider })])
    return { id: saved.id, ...(id ? {} : { signing_secret: secret }) }
  })
}
export function revokeStore(db: Database, actor: Actor, organization: string | undefined, id: string) {
  const tenant = owned(actor, organization)
  return db.transaction(async tx => {
    if (!await one(tx, 'UPDATE store_connectors SET active=false WHERE id=$1 AND organization_id=$2 RETURNING id', [id, tenant])) {
      throw new ApiError(404, 'not_found')
    }
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'store_connector_revoked',$2)",
      [actor.id, JSON.stringify({ connector_id: id, organization_id: tenant })])
  })
}

const sign = (secret: string, body: Buffer) => createHmac('sha256', secret).update(body).digest()
function verified(connector: PrivateConnector, envelope: Envelope, body: Buffer) {
  if (connector.provider !== envelope.provider || connector.profile.source !== envelope.source.toLowerCase() ||
      envelope.topic !== (connector.provider === 'shopify' ? 'orders/create' : 'order.created') ||
      !/^[\w.:-]{1,120}$/.test(envelope.receipt) || !/^[A-Za-z0-9+/]{43}=$/.test(envelope.signature)) return false
  return timingSafeEqual(sign(connector.secret, body), Buffer.from(envelope.signature, 'base64'))
}
function mapOrder(connector: PrivateConnector, body: z.infer<typeof storeOrder>) {
  const shipping = body.shipping_address ?? body.shipping
  const billing = body.billing_address ?? body.billing
  if (!shipping || !['ca','canada'].includes((shipping.country_code || shipping.country).toLowerCase())) return
  if (!['qc','quebec','québec'].includes((shipping.province_code || shipping.state || shipping.province).toLowerCase())) return
  const profile = connector.profile
  const productServices = new Set(body.line_items.flatMap(item => {
    const key = item.sku || item.product_id
    return key && Object.hasOwn(profile.products, key) ? [profile.products[key]] : []
  }))
  const shippingServices = new Set(body.shipping_lines.flatMap(line => {
    const key = line.code || line.method_id || line.title || line.method_title
    return Object.hasOwn(profile.shipping, key) ? [profile.shipping[key]] : []
  }))
  const mapped = shippingServices.size ? shippingServices : productServices
  if (mapped.size !== 1) throw new ApiError(400, 'store_mapping_required')
  const service = [...mapped][0]
  return orderInput.safeParse({
    external_reference: connector.provider + ':' + body.id, recipient: shipping.name || [shipping.first_name, shipping.last_name].join(' ').trim(),
    phone: shipping.phone || body.phone || billing?.phone || '', email: body.email || shipping.email || billing?.email || '',
    street: shipping.address1 || shipping.address_1, unit: shipping.address2 || shipping.address_2, city: shipping.city,
    postal_code: shipping.zip || shipping.postcode, pickup: profile.pickup, delivery_date: null, window: '', service,
    description: body.line_items.map(item => item.quantity + ' × ' + (item.title || item.name || item.sku || item.product_id)).join(', ').slice(0, 180),
    billable_pieces: body.line_items.reduce((quantity, item) => quantity + item.quantity, 0),
    instructions: (body.note || body.customer_note).slice(0, 500), handling: '', fulfillment_path: profile.fulfillment_path,
  }).data
}

export async function ingestStore(db: Database, id: string, envelope: Envelope, body: Buffer): Promise<ImportResult> {
  return db.transaction(async tx => {
    const connector = await one<PrivateConnector>(tx, 'SELECT * FROM store_connectors WHERE id=$1 AND active FOR UPDATE', [id])
    if (!connector || !verified(connector, envelope, body)) throw new ApiError(403, 'store_signature_invalid')
    const previous = await one<ImportResult>(tx, 'SELECT result,order_id FROM store_activity WHERE connector_id=$1 AND receipt=$2',
      [id, envelope.receipt])
    if (previous) return previous.order_id ? { ...previous, result: 'duplicate' } : previous
    let parsed: ReturnType<typeof storeOrder.safeParse>
    try { parsed = storeOrder.safeParse(JSON.parse(body.toString('utf8'))) }
    catch { parsed = storeOrder.safeParse(null) }
    const external = parsed.data?.id
    let result = 'invalid_order'
    let orderId: string | null = null
    if (parsed.success) {
      const identity = [connector.organization_id, connector.provider, connector.profile.source, external]
      const duplicate = await one<{ order_id: string }>(tx, `SELECT order_id FROM store_imported_orders
        WHERE organization_id=$1 AND provider=$2 AND source=$3 AND external_id=$4`, identity)
      if (duplicate) { result = 'duplicate'; orderId = duplicate.order_id }
      else {
        let form: ReturnType<typeof mapOrder>
        try { form = mapOrder(connector, parsed.data) } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'store_mapping_required') throw error
          result = error.code
        }
        if (form) {
          const actor = await one<Actor>(tx, `SELECT a.id,m.role,m.organization_id FROM accounts a JOIN memberships m ON m.account_id=a.id
            WHERE a.active AND m.role='retailer' AND m.organization_id=$1 ORDER BY a.id LIMIT 1`, [connector.organization_id])
          if (!actor) result = 'retailer_unavailable'
          else {
            const order = await insertOrder(tx, actor, connector.organization_id, randomUUID(), form)
            await tx.query('INSERT INTO store_imported_orders(organization_id,provider,source,external_id,order_id) VALUES ($1,$2,$3,$4,$5)',
              [...identity, order.id])
            result = 'imported'; orderId = order.id
          }
        }
      }
    }
    await tx.query('INSERT INTO store_activity(connector_id,receipt,external_id,order_id,result) VALUES ($1,$2,$3,$4,$5)',
      [id, envelope.receipt, external ?? null, orderId, result])
    return { result, order_id: orderId }
  })
}

export async function simulateStore(db: Database, actor: Actor, organization: string | undefined, id: string, payload: unknown, receipt: string) {
  const tenant = owned(actor, organization)
  const connector = await one<PrivateConnector>(db, 'SELECT * FROM store_connectors WHERE id=$1 AND organization_id=$2 AND active', [id, tenant])
  if (!connector) throw new ApiError(404, 'not_found')
  const body = Buffer.from(JSON.stringify(payload))
  return ingestStore(db, id, {
    provider: connector.provider, signature: sign(connector.secret, body).toString('base64'),
    source: connector.profile.source, topic: connector.provider === 'shopify' ? 'orders/create' : 'order.created', receipt,
  }, body)
}
