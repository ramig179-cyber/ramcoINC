import { one } from './db.ts'
import type { Actor, Database } from './db.ts'
import { postRecurringExpenses } from './expenses.ts'
import { prepareBillingCycles } from './invoices.ts'
import { deliverWebhooks } from './webhooks.ts'
import { processNotifications, type NotificationProvider } from './notifications.ts'

export function startCommercialJobs(db: Database, origins: string[], origin: string, provider?: NotificationProvider) {
  let current: Promise<void> | undefined
  let lastFinance = 0
  const tick = () => {
    if (current) return
    current = (async () => {
      const now = Date.now()
      if (now - lastFinance >= 60_000) {
        lastFinance = now
        const actor = await one<Actor>(db, `SELECT a.id,m.role,m.organization_id FROM accounts a JOIN memberships m ON m.account_id=a.id
          WHERE a.active AND m.role='admin' ORDER BY a.id LIMIT 1`)
        if (actor) {
          await postRecurringExpenses(db, actor)
          await prepareBillingCycles(db, actor)
        }
      }
    })().catch(error => { console.error('Commercial schedule failed:', error instanceof Error ? error.name : 'unknown') })
      .then(async () => { await deliverWebhooks(db, origins, 5) })
      .catch(error => { console.error('Webhook schedule failed:', error instanceof Error ? error.name : 'unknown') })
      .then(async () => {
        await db.query("DELETE FROM route_locations WHERE updated_at < now()-interval '10 minutes'")
        await processNotifications(db, origin, provider)
      })
      .catch(error => { console.error('Automation schedule failed:', error instanceof Error ? error.name : 'unknown') })
      .finally(() => { current = undefined })
  }
  tick()
  const interval = setInterval(tick, 5_000)
  return async () => { clearInterval(interval); await current }
}
