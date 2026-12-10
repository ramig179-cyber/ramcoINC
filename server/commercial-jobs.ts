import { one } from './db.ts'
import type { Actor, Database } from './db.ts'
import { postRecurringExpenses } from './expenses.ts'
import { prepareBillingCycles } from './invoices.ts'
import { deliverWebhooks } from './webhooks.ts'
import { processNotifications, type NotificationProvider } from './notifications.ts'
import { dispatchAuthMail, type SecurityConfig } from './account-security.ts'
import { log, monitoredJob } from './monitoring.ts'

export function startCommercialJobs(db: Database, origins: string[], origin: string, provider?: NotificationProvider, security?: SecurityConfig) {
  let current: Promise<void> | undefined
  const tick = () => {
    if (current) return
    current = (async () => {
      await monitoredJob(db,'billing',60,async () => {
        const actor = await one<Actor>(db, "SELECT a.id,m.role,m.organization_id FROM accounts a JOIN memberships m ON m.account_id=a.id WHERE a.active AND m.role='admin' ORDER BY a.id LIMIT 1")
        if (actor) {
          await postRecurringExpenses(db,actor)
          await prepareBillingCycles(db,actor)
        }
      })
      await monitoredJob(db,'webhooks',5,() => deliverWebhooks(db,origins,5))
      await monitoredJob(db,'notifications',5,() => processNotifications(db,origin,provider))
      if (security?.mail) await monitoredJob(db,'account_mail',10,() => dispatchAuthMail(db,security))
      await monitoredJob(db,'cleanup',60,async () => {
        await db.exec("DELETE FROM route_locations WHERE updated_at<now()-interval '10 minutes'; DELETE FROM sessions WHERE expires_at<=now() OR last_seen_at<now()-interval '2 hours'; DELETE FROM own_mfa_challenges WHERE expires_at<=now(); DELETE FROM password_resets WHERE expires_at<now()-interval '1 day'; DELETE FROM security_events WHERE kind IN ('by_account','by_client') AND created_at<now()-interval '1 day';")
      })
    })().catch(() => log('job_runner_failed',{},'error')).finally(() => { current=undefined })
  }
  tick()
  const interval = setInterval(tick,5_000)
  return async () => { clearInterval(interval); await current }
}
