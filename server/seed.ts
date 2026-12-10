import { randomUUID } from 'node:crypto'
import { localDate } from '../shared/domain.ts'
import type { OrderInput } from '../shared/domain.ts'
import { listAccounts } from './auth.ts'
import { one } from './db.ts'
import type { Database } from './db.ts'
import { assignOrder, commitScan, createRoute, dispatchOptions, publishRoute, startRoute } from './dispatch.ts'
import { createOrder } from './orders.ts'

export async function seedOrders(db: Database) {
  const existing = await one(db, "SELECT 1 FROM admin_events WHERE kind = 'demo_seed_complete'")
  if (existing || await one(db, 'SELECT 1 FROM orders LIMIT 1')) return
  const accounts = await listAccounts(db)
  const admin = accounts.find(account => account.role === 'admin')!
  const driver = accounts.find(account => account.role === 'driver')!
  const retailers = accounts.filter(account => account.role === 'retailer')
  const today = localDate()
  const yesterday = localDate(new Date(Date.now() - 86_400_000))
  const samples = [
    ['Nadia Gagnon', 'Montréal', 'H2T 2S8', 'Oak dining table', 'room', 3],
    ['Julien Pelletier', 'Laval', 'H7N 2B3', 'Sectional sofa', 'white_glove', 4],
    ['Samira Haddad', 'Longueuil', 'J4K 2T4', 'Washer and dryer', 'doorstep', 2],
    ['Émile Bouchard', 'Montréal', 'H2Y 1C6', 'Platform bed', 'room', 2],
    ['Maya Chen', 'Brossard', 'J4W 1M9', 'Bookcase', 'doorstep', 1],
    ['Amélie Nguyen', 'Montréal', 'H3K 1Y7', 'Modular sofa', 'white_glove', 3],
    ['Thomas Roy', 'Laval', 'H7M 1T1', 'Kitchen island', 'room', 2],
    ['Éloïse Dubois', 'Montréal', 'H4C 1J2', 'Console table', 'doorstep', 1],
  ] as const
  const orders = []
  for (const [index, [recipient, city, postal_code, description, service, billable_pieces]] of samples.entries()) {
    const retailer = retailers[index % retailers.length]
    const order: OrderInput = {
      recipient, city, postal_code, description, service, billable_pieces,
      external_reference: 'DEMO-' + (1040 + index), pickup: retailer.organization! + ' — Demo showroom',
      phone: '514-555-01' + String(20 + index), email: '', street: (100 + index * 10) + ' rue Exemple',
      unit: index % 3 === 0 ? '302' : '', delivery_date: index === 0 ? yesterday : today, window: '09:00–12:00',
      instructions: index === 0 ? 'Use the side entrance' : '', handling: billable_pieces > 2 ? 'Two-person lift' : '',
    }
    orders.push(await createOrder(db, retailer, undefined, randomUUID(), order))
  }
  const { vehicles } = await dispatchOptions(db, admin)
  const previous = await createRoute(db, admin, { name: 'Montréal Centre', service_date: yesterday, vehicle_id: vehicles[0].id, driver_id: driver.id }, false)
  await assignOrder(db, admin, previous.id, orders[0].id)
  await publishRoute(db, admin, previous.id)
  for (const piece of orders[0].packages) await commitScan(db, driver, previous.id, { code: piece.scan_code, mode: 'load', operation_id: randomUUID() })
  await startRoute(db, driver, previous.id)
  for (const piece of orders[0].packages) await commitScan(db, driver, previous.id, { code: piece.scan_code, mode: 'deliver', operation_id: randomUUID() })
  const current = await createRoute(db, admin, { name: 'North Shore', service_date: today, vehicle_id: vehicles[0].id, driver_id: driver.id })
  await assignOrder(db, admin, current.id, orders[1].id)
  await assignOrder(db, admin, current.id, orders[2].id)
  await publishRoute(db, admin, current.id)
  await db.query("INSERT INTO admin_events (actor_id, kind) VALUES ($1, 'demo_seed_complete')", [admin.id])
}
