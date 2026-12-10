import type { Rate, RateSnapshot, Service } from './domain.ts'

export const services = ['doorstep', 'room', 'white_glove'] as const
export const rolesForInvitation = ['retailer', 'driver', 'warehouse', 'finance'] as const
export const defaultRates: Record<Service, Rate> = {
  doorstep: { service: 'doorstep', version: 0, base_cents: 5000, included_pieces: 2, extra_cents: 500, promotion: null, volume_tiers: [] },
  room: { service: 'room', version: 0, base_cents: 6500, included_pieces: 2, extra_cents: 500, promotion: null, volume_tiers: [] },
  white_glove: { service: 'white_glove', version: 0, base_cents: 10000, included_pieces: 2, extra_cents: 1000, promotion: null, volume_tiers: [] },
}

export function snapshotRate(rate: Rate, today: string): RateSnapshot {
  const promotion = rate.promotion && rate.promotion.start <= today && rate.promotion.end >= today ? rate.promotion : null
  return {
    service: rate.service, version: rate.version,
    base_cents: promotion?.base_cents ?? rate.base_cents,
    included_pieces: rate.included_pieces,
    extra_cents: promotion?.extra_cents ?? rate.extra_cents,
    promotion_applied: Boolean(promotion),
    volume_tiers: rate.volume_tiers,
  }
}

export function calculatePrice(rate: RateSnapshot, pieces: number) {
  const subtotal = rate.base_cents + Math.max(0, pieces - rate.included_pieces) * rate.extra_cents
  const tier = rate.volume_tiers.filter(tier => tier.min_pieces <= pieces)
    .sort((a, b) => b.min_pieces - a.min_pieces)[0]
  return Math.round(subtotal * (10_000 - (tier?.discount_bps ?? 0)) / 10_000)
}

export function localDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

export const demoPassword = 'DeliveryDemo2026!'
export const demoAccounts = [
  { name: 'Alex Morgan', role: 'admin', email: 'admin@delivery.example' },
  { name: 'Camille Roy', role: 'retailer', email: 'camille@nordique.example' },
  { name: 'Jordan Lee', role: 'retailer', email: 'jordan@atelierrelais.example' },
  { name: 'Noah Tremblay', role: 'driver', email: 'driver@delivery.example' },
  { name: 'Charlie Nguyen', role: 'warehouse', email: 'warehouse@delivery.example' },
] as const
