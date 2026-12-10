import type { PackageStatus } from '../shared/domain.ts'
import { one } from './db.ts'
import type { Actor, Queryable } from './db.ts'
import { ApiError } from './errors.ts'
import { appendEvent } from './orders.ts'

type Piece = { id: string; order_id: string; status: PackageStatus; location_id: string | null }
type MovementInput = {
  operationId: string; kind: string; status: PackageStatus;
  locationId?: string | null; routeId?: string | null; reason?: string;
}

export async function priorMovement(tx: Queryable, pieceId: string, movement: MovementInput) {
  const previous = await one<{ package_id: string; kind: string; to_location: string | null; route_id: string | null; reason: string }>(
    tx, 'SELECT package_id, kind, to_location, route_id, reason FROM package_movements WHERE operation_id = $1', [movement.operationId])
  if (previous && (previous.package_id !== pieceId || previous.kind !== movement.kind ||
    previous.to_location !== (movement.locationId ?? null) || previous.route_id !== (movement.routeId ?? null) ||
    previous.reason !== (movement.reason ?? ''))) throw new ApiError(409, 'operation_conflict')
  return Boolean(previous)
}

export async function movePiece(tx: Queryable, actor: Actor, piece: Piece, movement: MovementInput) {
  await tx.query('UPDATE packages SET status = $2, location_id = $3 WHERE id = $1',
    [piece.id, movement.status, movement.locationId ?? null])
  await tx.query(`INSERT INTO package_movements
    (package_id, order_id, route_id, actor_id, operation_id, kind, from_status, to_status, from_location, to_location, reason)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [piece.id, piece.order_id, movement.routeId ?? null, actor.id, movement.operationId, movement.kind, piece.status,
    movement.status, piece.location_id, movement.locationId ?? null, movement.reason ?? ''])
  await appendEvent(tx, actor.id, piece.order_id, movement.kind, {
    packageId: piece.id, operationId: movement.operationId,
    details: { from: piece.status, to: movement.status, from_location: piece.location_id, to_location: movement.locationId,
      route_id: movement.routeId, reason: movement.reason },
  })
}
