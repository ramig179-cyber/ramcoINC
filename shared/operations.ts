import { z } from 'zod'
import { id } from './domain.ts'
import type { OrderStatus, PackageStatus } from './domain.ts'
import { chargeKinds, correctionStatuses, exceptionCodes, outcomes, warehouseModes } from './operation-options.ts'
export type WarehouseMode = typeof warehouseModes[number]
export type Outcome = typeof outcomes[number]
export type ExceptionCode = typeof exceptionCodes[number]
export const note = z.string().trim().min(3).max(500)
export const optionalNote = z.string().trim().max(500).default('')
const operation = { operation_id: id }
const decision = { approved: z.boolean(), reason: note }

export const warehouseOperation = z.object({
  ...operation, code: z.string().trim().min(1).max(100), mode: z.enum(warehouseModes),
  location_id: id.nullable(), route_id: id.nullable(), warehouse_id: id.optional(), reason: optionalNote,
})
export type WarehouseOperation = z.input<typeof warehouseOperation>
export const newLocation = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,23}$/),
  name: z.string().trim().min(1).max(80),
  warehouse_id: id.optional(),
})
export const attemptInput = z.object({
  ...operation, outcome: z.enum(outcomes), reason_code: z.enum(exceptionCodes).nullable(), notes: optionalNote,
  signer: z.string().trim().max(100).default(''), proof_unavailable: optionalNote,
  photo: z.string().max(2_000_000).nullable().default(null),
  photos: z.array(z.string().max(2_000_000)).max(3).default([]),
  signature: z.string().max(240_000).nullable(),
}).superRefine((value, ctx) => {
  if (value.outcome !== 'delivered' && !value.reason_code) ctx.addIssue({ code: 'custom', path: ['reason_code'], message: 'required' })
  if (value.signature && !value.signer) ctx.addIssue({ code: 'custom', path: ['signer'], message: 'required' })
  if (value.photo && value.photos.length >= 3) ctx.addIssue({ code: 'custom', path: ['photos'], message: 'maximum' })
  if (value.outcome === 'delivered' && ((!value.photo && !value.photos.length) || !value.signature) && !value.proof_unavailable) {
    ctx.addIssue({ code: 'custom', path: ['proof_unavailable'], message: 'required' })
  }
})
export const exceptionInput = z.object({ code: z.enum(exceptionCodes), notes: note, operation_id: id.optional() })
export const chargeInput = z.object({
  ...operation, kind: z.enum(chargeKinds), quantity: z.number().int().min(1).max(600), notes: note,
})
export const chargeReview = z.object({ ...decision, amount_cents: z.number().int().min(0).max(1_000_000).nullable() })
  .refine(value => value.approved === (value.amount_cents !== null), { path: ['amount_cents'] })
export const returnInput = z.object({
  ...operation, kind: z.enum(['return', 'exchange']), reason: note,
  packages: z.array(id).min(1).max(30).refine(items => new Set(items).size === items.length),
})
export const returnReview = z.object(decision)
export const correctionInput = z.object({ status: z.enum(correctionStatuses), reason: note })

export type Location = { id: string; code: string; name: string; warehouse_id?: string; warehouse?: string }
export type InventoryPiece = {
  id: string; reference: string; status: PackageStatus; order_id: string; order_reference: string;
  organization: string; recipient: string; fulfillment_path: 'direct' | 'warehouse'; location: string | null;
  location_id: string | null; route_id: string | null; warehouse?: string | null;
}
export type Movement = {
  id: number; kind: string; from_status: PackageStatus; to_status: PackageStatus; from_location: string | null;
  to_location: string | null; reason: string; created_at: string; actor: string;
}
export type InventoryRoute = {
  id: string; name: string; vehicle: string; service_date: string; loaded: number; pieces: number;
}
export type Proof = { id: string; kind: 'photo' | 'signature' }
export type Attempt = {
  id: string; outcome: Outcome; reason_code: ExceptionCode | null; notes: string; signer: string;
  proof_unavailable: string; created_at: string; files: Proof[];
}
export type Exception = {
  id: string; order_id: string; reference: string; package_reference: string | null; code: ExceptionCode;
  notes: string; created_at: string; resolved_at: string | null; resolution: string | null;
}
export type Charge = {
  id: string; order_id: string; reference: string; kind: typeof chargeKinds[number]; quantity: number; notes: string;
  state: 'pending' | 'approved' | 'rejected'; amount_cents: number | null; decision: string | null; created_at: string;
}
export type ReturnRequest = {
  id: string; order_id: string; reference: string; kind: 'return' | 'exchange'; reason: string;
  status: 'requested' | 'approved' | 'rejected' | 'received'; decision: string | null; created_at: string;
  replacement_order_id: string | null; replacement_reference: string | null;
  packages: { id: string; reference: string; received_at: string | null }[];
}
export type OrderOperations = { attempts: Attempt[]; exceptions: Exception[]; returns: ReturnRequest[]; charges: Charge[] }
export type TrackingStatus = {
  reference: string; status: OrderStatus; date: string | null; window: string; updated_at: string;
  events: { kind: OrderStatus; created_at: string }[];
  eta_at?: string; eta_mode?: 'approximate' | 'road'; response?: string | null; can_respond?: boolean;
}
