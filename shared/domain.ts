import { z } from 'zod'
import { rolesForInvitation, services } from './config.ts'
export { calculatePrice, defaultRates, demoAccounts, demoPassword, localDate, services, snapshotRate } from './config.ts'

export type Service = typeof services[number]
export type Role = 'admin' | 'retailer' | 'driver' | 'warehouse' | 'finance'
export type OrderStatus = 'accepted' | 'scheduled' | 'out_for_delivery' | 'delivered' | 'partial' | 'failed'
export type PackageStatus = 'expected' | 'picked_up' | 'received' | 'stored' | 'loaded' | 'delivered' | 'voided' | 'damaged' | 'missing' | 'returned'
export type RouteStatus = 'draft' | 'published' | 'in_progress' | 'completed'
export type ScanMode = 'pickup' | 'load' | 'deliver'
export type Language = 'en' | 'fr'
export type Organization = { id: string; name: string }
export type Account = { id: string; name: string; email: string; role: Role; organization_id: string | null; organization: string | null; active: boolean }

export const date = z.iso.date()
export const id = z.uuid()
const text = (max: number) => z.string().trim().max(max)
const required = (max: number) => text(max).min(1)
export const emailAddress = z.email().max(254).trim().toLowerCase()
export const orderInput = z.object({
  external_reference: text(80),
  recipient: required(100),
  phone: text(25).refine(value => !value || (value.replace(/\D/g, '').length >= 10 && /^[+0-9 ().-]+$/.test(value))),
  email: z.union([emailAddress, z.literal('')]),
  street: required(120),
  unit: text(30),
  city: required(80),
  postal_code: required(7).toUpperCase().transform(value => value.replace(/\s/g, ''))
    .refine(value => /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/.test(value))
    .transform(value => value.slice(0, 3) + ' ' + value.slice(3)),
  pickup: required(120),
  delivery_date: date.nullable(),
  window: text(70),
  service: z.enum(services),
  description: required(180),
  billable_pieces: z.number().int().min(1).max(30),
  instructions: text(500),
  handling: text(120),
  fulfillment_path: z.enum(['direct', 'warehouse']).optional(),
}).refine(value => value.phone || value.email, { path: ['phone'] })
export type OrderInput = z.infer<typeof orderInput>
export const newOrder = z.object({ organization_id: id.optional(), request_id: id, order: orderInput })
export const editOrder = z.object({ version: z.number().int().positive(), order: orderInput })
export type Package = { id: string; serial: number; reference: string; scan_code: string; status: PackageStatus }
export type OrderEvent = {
  number: number
  kind: string
  created_at: string
  details: Record<string, unknown>
  package_reference: string | null
  actor: string | null
}
export type Order = OrderInput & {
  id: string
  organization_id: string
  organization: string
  reference: string
  status: OrderStatus
  price_cents: number
  version: number
  created_at: string
  updated_at: string
  route_status: RouteStatus | null
  fulfillment_path: 'direct' | 'warehouse'
}
export type OrderDetail = Order & { packages: Package[]; events: OrderEvent[] }
export type RouteStop = {
  id: string
  order_id: string
  position: number
  reference: string
  recipient: string
  street: string
  unit: string
  city: string
  postal_code: string
  status: OrderStatus
  pieces: number
  loaded: number
  delivered: number
  window: string
  instructions: string
  phone: string
  email: string
}
export type Route = {
  id: string
  name: string
  service_date: string
  logistics?: { key: string; kind: 'warehouse' | 'pickup'; reference: string; point: { lat: number; lng: number } | null; arrival: number | null }[]
  vehicle_id: string
  driver_id: string
  driver: string
  vehicle: string
  status: RouteStatus
  requires_completion: boolean
  stops: RouteStop[]
}
export type DispatchOptions = { drivers: { id: string; name: string }[]; vehicles: { id: string; name: string }[] }
export type ScanPreview = Pick<Package, 'id' | 'reference' | 'status'> & { order_reference: string; city: string; order_id: string }
export type ScanResult = ScanPreview & { already_done: boolean }
export const scanInput = z.object({ code: required(100), mode: z.enum(['pickup', 'load', 'deliver']), operation_id: id, queue_actor: id.optional() })
export const routeInput = z.object({ name: required(80), service_date: date, vehicle_id: id, driver_id: id })

const cents = z.number().int().min(0).max(1_000_000)
const promotion = z.object({ base_cents: cents, extra_cents: cents, start: date, end: date })
  .refine(value => value.start <= value.end, { path: ['end'] })
export const rateInput = z.object({
  base_cents: cents,
  included_pieces: z.number().int().min(0).max(30),
  extra_cents: cents,
  promotion: promotion.nullable(),
  volume_tiers: z.array(z.object({
    min_pieces: z.number().int().min(1).max(30),
    discount_bps: z.number().int().min(0).max(10_000),
  })).max(10).refine(values => new Set(values.map(value => value.min_pieces)).size === values.length),
})
export type RateInput = z.infer<typeof rateInput>
export type Rate = RateInput & { service: Service; version: number }
export type RateSnapshot = {
  service: Service
  version: number
  base_cents: number
  included_pieces: number
  extra_cents: number
  promotion_applied: boolean
  volume_tiers: RateInput['volume_tiers']
}
export const inviteInput = z.object({
  name: required(100),
  email: emailAddress,
  role: z.enum(rolesForInvitation),
  organization_id: id.nullable(),
}).refine(value => (value.role === 'retailer') === Boolean(value.organization_id))
export const passwordInput = z.string().min(12).max(128)
