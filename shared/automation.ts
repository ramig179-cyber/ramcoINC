import { z } from 'zod'
import { date, id, services } from './domain.ts'
import { merchandiseTypes, notificationChannels, notificationKinds } from './automation-options.ts'
export { merchandiseTypes, notificationChannels, notificationKinds } from './automation-options.ts'

export const pointInput = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })
export type Point = z.infer<typeof pointInput>
const title = z.string().trim().min(1).max(80)
const positive = (max: number) => z.number().positive().max(max)
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export const zoneInput = z.object({
  name: title, prefixes: z.array(z.string().trim().toUpperCase().regex(/^[A-Z]\d[A-Z]$/)).min(1).max(100),
  point: pointInput, warehouse_id: id.nullable(),
})
export const warehouseInput = z.object({ name: title, point: pointInput.nullable() })
export const vehicleInput = z.object({
  type: title, pieces: z.number().int().min(1).max(2000), weight_kg: positive(100000),
  volume_m3: positive(1000), length_cm: positive(3000), width_cm: positive(500), height_cm: positive(500),
  merchandise: z.array(z.enum(merchandiseTypes)).min(1).max(5), max_minutes: z.number().int().min(30).max(1200),
})
const packageInput = z.object({ quantity: z.number().int().min(1).max(30), weight_kg: positive(5000),
  length_cm: positive(3000), width_cm: positive(500), height_cm: positive(500) })
export const planningInput = z.object({
  point: pointInput.nullable(), pickup_point: pointInput.nullable(), warehouse_id: id.nullable(),
  merchandise: z.enum(merchandiseTypes), service_minutes: z.number().int().min(1).max(240),
  pickup_minutes: z.number().int().min(1).max(240), packages: z.array(packageInput).max(30),
  window_start: clock.nullable(), window_end: clock.nullable(),
}).refine(value => (!value.window_start && !value.window_end) ||
  Boolean(value.window_start && value.window_end && value.window_start < value.window_end))
export const planInput = z.object({
  service_date: date, departure: clock, warehouse_id: id.nullable(),
  order_ids: z.array(id).max(60).refine(values => new Set(values).size === values.length),
  include_unassigned: z.boolean().default(false), optimize: z.boolean().default(true),
  review_token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})
export const routeLocationInput = pointInput.extend({ accuracy: z.number().min(0).max(10000) })
export const responseInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('confirm'), date }),
  z.object({ kind: z.literal('reschedule'), date, requested_date: date }),
])
export type VehicleProfile = z.infer<typeof vehicleInput>
export type DeliveryProfile = z.infer<typeof planningInput>
export type Zone = z.infer<typeof zoneInput> & { id: string }
export type WarehouseSite = z.infer<typeof warehouseInput> & { id: string }
export type RoutePlanInput = z.infer<typeof planInput>
export type PlanStop = {
  key: string; order_id?: string; reference: string; point: Point | null; estimate: boolean;
  kind: 'warehouse' | 'pickup' | 'delivery'; arrival: number | null; service_minutes: number;
}
export type PlanWarning = 'missing_coordinates' | 'approximate_coordinates' | 'capacity_unknown' | 'truck_overload' |
  'time_conflict' | 'route_duration' | 'below_target' | 'pickup_unknown' | 'window_unknown' | 'provider_unavailable'
export type RoutePlan = {
  mode: 'approximate' | 'road'; stops: PlanStop[]; order_ids: string[]; warnings: PlanWarning[];
  distance_km: number | null; minutes: number | null; pieces: number; weight_kg: number; volume_m3: number;
  revenue_cents: number; expense_cents: number; margin_cents: number;
  review_token?: string;
}

export type NotificationKind = typeof notificationKinds[number]
export type NotificationChannel = typeof notificationChannels[number]
export const preferenceInput = z.object({
  channels: z.array(z.enum(notificationChannels)).max(2), events: z.array(z.enum(notificationKinds)).max(7),
  language: z.enum(['en','fr']), simulate_failures: z.number().int().min(0).max(2).default(0),
})
export const templateInput = z.object({
  kind: z.enum(notificationKinds), channel: z.enum(notificationChannels), language: z.enum(['en','fr']),
  subject: z.string().trim().max(160), body: z.string().trim().min(1).max(2500),
})
export const storeProviders = ['shopify','woocommerce'] as const
export const storeProfileInput = z.object({
  source: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/).max(150),
  pickup: title, fulfillment_path: z.enum(['direct','warehouse']),
  products: z.record(z.string().min(1).max(80), z.enum(services)),
  shipping: z.record(z.string().min(1).max(80), z.enum(services)),
})
export const connectorInput = z.object({ name: title, provider: z.enum(storeProviders), profile: storeProfileInput })
export type StoreConnector = z.infer<typeof connectorInput> & { id: string; organization_id: string; active: boolean }
