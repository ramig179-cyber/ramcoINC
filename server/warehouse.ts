import type { z } from 'zod'
import type { InventoryPiece, InventoryRoute, Location, Movement, newLocation, warehouseOperation } from '../shared/operations.ts'
import { listAccounts } from './auth.ts'
import { movePiece, priorMovement } from './custody.ts'
import { one, rows, withActor } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { recordScan } from './dispatch.ts'
import { ApiError, requireRole } from './errors.ts'
import { appendEvent } from './orders.ts'

const pieceColumns = `p.id, p.reference, p.status, p.order_id, o.reference AS order_reference,
  o.status AS order_status, org.name AS organization, o.recipient, o.fulfillment_path,
  w.code AS location, p.location_id, s.route_id, site.name AS warehouse`
const pieceTables = `FROM packages p JOIN orders o ON o.id = p.order_id JOIN organizations org ON org.id = o.organization_id
  LEFT JOIN warehouse_locations w ON w.id = p.location_id LEFT JOIN warehouses site ON site.id=w.warehouse_id
  LEFT JOIN route_stops s ON s.order_id = o.id`
type InventoryRow = InventoryPiece & { order_status: string }

function publicInventory({ id, reference, status, order_id, order_reference, organization, recipient, fulfillment_path, location, location_id, route_id, warehouse }: InventoryRow): InventoryPiece {
  return { id, reference, status, order_id, order_reference, organization, recipient, fulfillment_path, location, location_id, route_id, warehouse }
}
export const mainWarehouse = '00000000-0000-4000-8000-000000000001'

async function findInventory(tx: Queryable, code: string, lock = false) {
  const piece = await one<InventoryRow>(tx, `SELECT ${pieceColumns} ${pieceTables}
    WHERE p.status <> 'voided' AND (p.scan_code = $1 OR p.reference = upper($1)) ${lock ? 'FOR UPDATE OF p' : ''}`, [code])
  if (!piece) throw new ApiError(404, 'wrong_piece')
  return piece
}

export function inventory(db: Database, actor: Actor, search: string, filter: 'incoming' | 'storage' | 'all', warehouse?: string) {
  requireRole(actor, 'admin', 'warehouse')
  return withActor(db, actor, async tx => {
    const pieces = await rows<InventoryRow>(tx, `SELECT ${pieceColumns} ${pieceTables}
      LEFT JOIN delivery_planning dp ON dp.order_id=o.id WHERE p.status <> 'voided'
      AND ($2 = 'all' OR ($2 = 'incoming' AND o.fulfillment_path = 'warehouse' AND p.status IN ('expected','picked_up','missing'))
      OR ($2 = 'storage' AND p.location_id IS NOT NULL))
      AND ($1 = '' OR p.scan_code = $1 OR strpos(lower(concat_ws(' ',p.reference,o.reference,o.external_reference,org.name,o.recipient,w.code)), lower($1)) > 0)
      AND ($3::uuid IS NULL OR coalesce(w.warehouse_id,(dp.profile->>'warehouse_id')::uuid,$4::uuid)=$3)
      ORDER BY o.created_at DESC, p.serial LIMIT 250`, [search, filter, warehouse ?? null, mainWarehouse])
    return pieces.map(publicInventory)
  })
}

export function warehouseLookups(db: Database, actor: Actor) {
  requireRole(actor, 'admin', 'warehouse')
  return withActor(db, actor, async tx => ({
    locations: await rows<Location>(tx, `SELECT l.id,l.code,l.name,l.warehouse_id,w.name AS warehouse
      FROM warehouse_locations l JOIN warehouses w ON w.id=l.warehouse_id WHERE l.active ORDER BY w.name,l.code`),
    warehouses: await rows<{ id: string; name: string }>(tx, 'SELECT id,name FROM warehouses ORDER BY name'),
    routes: await rows<InventoryRoute>(tx, `SELECT r.id, r.name, v.name AS vehicle, r.service_date::text,
      count(p.id) FILTER (WHERE p.status IN ('loaded','delivered'))::int AS loaded, count(p.id)::int AS pieces
      FROM routes r JOIN vehicles v ON v.id = r.vehicle_id JOIN route_stops s ON s.route_id = r.id
      JOIN packages p ON p.order_id = s.order_id AND p.status <> 'voided'
      WHERE r.status = 'published' GROUP BY r.id, v.name ORDER BY r.service_date, r.name`),
  }))
}

export function addLocation(db: Database, actor: Actor, form: z.infer<typeof newLocation>) {
  requireRole(actor, 'admin')
  return withActor(db, actor, async tx => {
    const location = await one<Location>(tx, `INSERT INTO warehouse_locations (code,name,warehouse_id)
      VALUES ($1,$2,$3) RETURNING id,code,name,warehouse_id`, [form.code, form.name, form.warehouse_id ?? mainWarehouse])
    await tx.query("INSERT INTO admin_events (actor_id, kind, details) VALUES ($1, 'warehouse_location_created', $2)",
      [actor.id, JSON.stringify(location)])
    return location
  })
}

export function previewInventory(db: Database, actor: Actor, code: string) {
  requireRole(actor, 'admin', 'warehouse')
  return withActor(db, actor, async tx => publicInventory(await findInventory(tx, code)))
}

export async function movements(db: Database, actor: Actor, pieceId: string) {
  requireRole(actor, 'admin', 'warehouse')
  const entries = await withActor(db, actor, async tx => {
    if (!await one(tx, 'SELECT id FROM packages WHERE id = $1', [pieceId])) throw new ApiError(404, 'not_found')
    return rows<Movement>(tx, `SELECT m.id::int, m.kind, m.from_status, m.to_status, f.code AS from_location,
      t.code AS to_location, m.reason, m.created_at, m.actor_id AS actor FROM package_movements m
      LEFT JOIN warehouse_locations f ON f.id = m.from_location LEFT JOIN warehouse_locations t ON t.id = m.to_location
      WHERE m.package_id = $1 ORDER BY m.id DESC`, [pieceId])
  })
  const names = new Map((await listAccounts(db)).map(account => [account.id, account.name]))
  return entries.map(entry => ({ ...entry, actor: names.get(entry.actor) ?? entry.actor }))
}

export function inventoryOperation(db: Database, actor: Actor, form: z.infer<typeof warehouseOperation>) {
  requireRole(actor, 'admin', 'warehouse')
  return withActor(db, actor, async tx => {
    if (form.mode === 'load') {
      if (!form.route_id) throw new ApiError(400, 'choose_route')
      const result = await recordScan(tx, actor, form.route_id, { mode: 'load', operation_id: form.operation_id, code: form.code })
      return { piece: publicInventory(await findInventory(tx, form.code)), already_done: result.already_done }
    }
    const piece = await findInventory(tx, form.code, true)
    const defaultLocation = { receive: 'RECEIVING', receive_return: 'RETURNS', damage: 'QUARANTINE' }[form.mode as 'receive' | 'receive_return' | 'damage']
    const target = form.location_id || defaultLocation ? await one<Location>(tx,
      'SELECT id, code, name FROM warehouse_locations WHERE active AND (id = $1 OR ($1 IS NULL AND code = $2 AND warehouse_id=$3))',
      [form.location_id, defaultLocation ?? null, form.warehouse_id ?? mainWarehouse]) : undefined
    const locationId = form.mode === 'missing' ? null : target?.id
    if (form.mode !== 'missing' && !locationId) throw new ApiError(400, 'choose_location')
    const status = {
      receive: 'received', putaway: 'stored', transfer: piece.status, receive_return: 'returned', damage: 'damaged', missing: 'missing',
    }[form.mode] as InventoryPiece['status']
    const movement = { operationId: form.operation_id, kind: 'warehouse_' + form.mode, status, locationId, reason: form.reason }
    if (await priorMovement(tx, piece.id, movement) || (piece.status === status && piece.location_id === (locationId ?? null))) {
      return { piece: publicInventory(piece), already_done: true }
    }
    const preDeparture = ['accepted', 'scheduled'].includes(piece.order_status)
    const inWarehouse = Boolean(piece.location_id)
    if (form.mode === 'receive' && (!preDeparture || piece.fulfillment_path !== 'warehouse' || !['expected', 'picked_up', 'missing'].includes(piece.status))) {
      throw new ApiError(409, 'custody_locked')
    }
    if ((form.mode === 'putaway' && !['received', 'stored'].includes(piece.status)) || (form.mode === 'transfer' && !inWarehouse)) {
      throw new ApiError(409, 'custody_locked')
    }
    if (form.mode === 'missing' || form.mode === 'damage') {
      if (!preDeparture || ['delivered', 'returned'].includes(piece.status) || form.reason.length < 3) throw new ApiError(409, 'custody_reason')
      await tx.query(`INSERT INTO delivery_exceptions (order_id, package_id, route_id, actor_id, code, notes)
        VALUES ($1,$2,$3,$4,$5,$6)`, [piece.order_id, piece.id, piece.route_id, actor.id, status, form.reason])
    }
    if (form.mode === 'receive_return') await receiveReturnItem(tx, actor, piece)
    await movePiece(tx, actor, piece, movement)
    return { piece: publicInventory(await findInventory(tx, form.code)), already_done: false }
  })
}

async function receiveReturnItem(tx: Queryable, actor: Actor, piece: InventoryRow) {
  const pending = await one<{ id: string }>(tx, `SELECT r.id FROM return_requests r JOIN return_items i ON i.request_id = r.id
    WHERE i.package_id = $1 AND i.received_at IS NULL AND r.status = 'approved' FOR UPDATE OF r, i`, [piece.id])
  if (!pending && !(piece.status !== 'delivered' && ['partial', 'failed'].includes(piece.order_status))) {
    throw new ApiError(409, 'return_approval_required')
  }
  if (!pending) return
  await tx.query('UPDATE return_items SET received_at = now() WHERE request_id = $1 AND package_id = $2', [pending.id, piece.id])
  if (!await one(tx, 'SELECT package_id FROM return_items WHERE request_id = $1 AND received_at IS NULL', [pending.id])) {
    await tx.query("UPDATE return_requests SET status = 'received' WHERE id = $1", [pending.id])
    await appendEvent(tx, actor.id, piece.order_id, 'return_received', { details: { request_id: pending.id } })
  }
}
