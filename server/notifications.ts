import type { z } from 'zod'
import { notificationChannels, notificationKinds, type NotificationChannel, type NotificationKind, type preferenceInput, type templateInput } from '../shared/automation.ts'
import { one, rows } from './db.ts'
import type { Actor, Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'
import { notificationTracking } from './tracking.ts'

type Preference = z.infer<typeof preferenceInput>
type Template = z.infer<typeof templateInput>
const defaults: Preference = { channels: [], events: [...notificationKinds], language: 'en', simulate_failures: 0 }
const subjects: Record<NotificationKind, [string, string]> = {
  confirmation: ['Delivery order received', 'Commande de livraison reçue'],
  scheduled: ['Delivery scheduled', 'Livraison planifiée'],
  reminder: ['Delivery reminder', 'Rappel de livraison'],
  out_for_delivery: ['Your delivery is on the way', 'Votre livraison est en route'],
  approaching: ['Your delivery is approaching', 'Votre livraison approche'],
  completed: ['Delivery completed', 'Livraison terminée'],
  failed: ['Delivery update', 'Mise à jour de la livraison'],
}
const templateDefaults: Template[] = notificationKinds.flatMap(kind => notificationChannels.flatMap(channel =>
  (['en', 'fr'] as const).map((language, index) => ({
    kind, channel, language, subject: subjects[kind][index],
    body: language === 'en' ? subjects[kind][index] + '. Reference {{reference}}. Track or respond: {{tracking_url}}' :
      subjects[kind][index] + '. Référence {{reference}}. Suivre ou répondre : {{tracking_url}}',
  }))))

export type NotificationMessage = { id: string; channel: NotificationChannel; recipient: string; subject: string; body: string; attempt: number }
export type NotificationProvider = { send(message: NotificationMessage): Promise<'sent' | 'simulated' | 'temporary_failure' | 'provider_rejected'> }

export function notificationRelay(config: string, token: string): NotificationProvider {
  const endpoint = new URL(config)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash) throw new Error('Invalid notification relay URL')
  return {
    async send({ id, channel, recipient, subject, body }) {
      const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Idempotency-Key': id },
        body: JSON.stringify({ id, channel, recipient, subject, body }) })
      return response.ok ? 'sent' : response.status === 429 || response.status >= 500 ? 'temporary_failure' : 'provider_rejected'
    },
  }
}

function retailerScope(actor: Actor, organization: string) {
  requireRole(actor, 'admin', 'retailer')
  if (actor.role === 'retailer' && actor.organization_id !== organization) throw new ApiError(404, 'not_found')
}
export async function preferences(db: Database, actor: Actor, organization: string, form?: Preference) {
  retailerScope(actor, organization)
  if (!await one(db, 'SELECT 1 FROM organizations WHERE id=$1', [organization])) throw new ApiError(404, 'not_found')
  if (!form) return (await one<{ profile: Preference }>(db, 'SELECT profile FROM notification_preferences WHERE organization_id=$1', [organization]))?.profile ?? defaults
  const actual = actor.role === 'admin' ? form : { ...form, simulate_failures: 0 }
  await db.transaction(async tx => {
    await tx.query(`INSERT INTO notification_preferences(organization_id,profile) VALUES ($1,$2)
      ON CONFLICT(organization_id) DO UPDATE SET profile=excluded.profile,updated_at=now()`, [organization, JSON.stringify(actual)])
    await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'notification_preferences_changed',$2)",
      [actor.id, JSON.stringify({ organization_id: organization, channels: actual.channels, events: actual.events })])
  })
  return actual
}
export async function notificationTemplates(db: Database, actor: Actor, form?: Template) {
  requireRole(actor, 'admin')
  if (form) {
    if (!form.body.includes('{{tracking_url}}')) throw new ApiError(400, 'tracking_template_required')
    await db.transaction(async tx => {
      await tx.query(`INSERT INTO notification_templates(kind,channel,language,subject,body) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(kind,channel,language) DO UPDATE SET subject=excluded.subject,body=excluded.body`,
      [form.kind, form.channel, form.language, form.subject, form.body])
      await tx.query("INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,'notification_template_changed',$2)",
        [actor.id, JSON.stringify({ kind: form.kind, channel: form.channel, language: form.language })])
    })
  }
  const saved = await rows<Template>(db, 'SELECT kind,channel,language,subject,body FROM notification_templates')
  return templateDefaults.map(item => saved.find(value => value.kind === item.kind && value.channel === item.channel && value.language === item.language) ?? item)
}
export function notificationHistory(db: Database, actor: Actor) {
  requireRole(actor, 'admin')
  return db.transaction(async tx => ({
    notifications: await rows(tx, `SELECT n.id,o.reference,n.kind,n.channel,n.language,n.state,n.attempts,n.created_at,n.next_at,
      coalesce((SELECT json_agg(json_build_object('result',a.result,'created_at',a.created_at) ORDER BY a.id)
        FROM notification_attempts a WHERE a.delivery_id=n.id),'[]'::json) AS history
      FROM notification_deliveries n JOIN orders o ON o.id=n.order_id ORDER BY n.created_at DESC LIMIT 100`),
    responses: await rows(tx, `SELECT d.id,o.id AS order_id,o.reference,d.kind,d.service_date::text,d.requested_date::text,d.created_at
      FROM delivery_responses d JOIN orders o ON o.id=d.order_id ORDER BY d.created_at DESC LIMIT 100`),
  }))
}

const statusKind: Partial<Record<string, NotificationKind>> = {
  accepted: 'confirmation', route_published: 'scheduled', out_for_delivery: 'out_for_delivery',
  delivered: 'completed', partial: 'failed', failed: 'failed',
}
type Source = { order_id: string; date: string | null; event_date?: string | null; kind: string; number?: string; profile: Preference | null; phone: string; email: string }
async function enqueue(tx: Queryable, item: Source, kind: NotificationKind, source: string) {
  const profile = item.profile
  if (!profile?.events.includes(kind)) return
  for (const channel of new Set(profile.channels)) {
    if (!(channel === 'sms' ? item.phone : item.email)) continue
    await tx.query(`INSERT INTO notification_deliveries(order_id,source,kind,channel,language) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(order_id,channel,source) DO NOTHING`, [item.order_id, source, kind, channel, profile.language])
  }
}
async function stage(db: Database) {
  await db.transaction(async tx => {
    const events = await rows<Source>(tx, `SELECT n.event_number::text AS number,n.order_id,n.kind,
      o.phone,o.email,p.profile,coalesce(r.service_date,o.delivery_date)::text AS date,e.details->>'service_date' AS event_date
      FROM notification_outbox n JOIN order_events e ON e.number=n.event_number JOIN orders o ON o.id=n.order_id
      LEFT JOIN notification_preferences p ON p.organization_id=o.organization_id LEFT JOIN route_stops s ON s.order_id=o.id
      LEFT JOIN routes r ON r.id=s.route_id WHERE n.processed_at IS NULL ORDER BY n.event_number LIMIT 200 FOR UPDATE OF n SKIP LOCKED`)
    for (const item of events) {
      const kind = statusKind[item.kind]
      if (kind && (kind !== 'scheduled' || (item.date && (!item.event_date || item.event_date === item.date)))) {
        await enqueue(tx, item, kind, kind === 'scheduled' ? 'scheduled:' + item.date : kind)
      }
    }
    if (events.length) await tx.query('UPDATE notification_outbox SET processed_at=now() WHERE event_number=ANY($1::bigint[])',
      [events.map(item => item.number)])
    const timed = await rows<Source>(tx, `SELECT o.id AS order_id,o.phone,o.email,p.profile,r.service_date::text AS date,
      CASE WHEN o.status='scheduled' THEN 'reminder' ELSE 'approaching' END AS kind
      FROM routes r JOIN route_stops s ON s.route_id=r.id JOIN orders o ON o.id=s.order_id
      JOIN notification_preferences p ON p.organization_id=o.organization_id
      LEFT JOIN route_locations l ON l.route_id=r.id AND l.eta_order_id=o.id
      WHERE (r.status='published' AND o.status='scheduled' AND r.service_date=(now() AT TIME ZONE 'America/Toronto')::date+1)
      OR (o.status='out_for_delivery' AND l.eta_at BETWEEN now() AND now()+interval '15 minutes' AND
        l.updated_at > now()-interval '2 minutes' AND s.position=(SELECT min(rs.position) FROM route_stops rs
          JOIN orders os ON os.id=rs.order_id WHERE rs.route_id=r.id AND os.status='out_for_delivery'))`)
    for (const item of timed) await enqueue(tx, item, item.kind as NotificationKind, item.kind + ':' + item.date)
  })
}

type Pending = Template & { id: string; order_id: string; attempts: number; reference: string; date: string | null;
  source: string; status: string; phone: string; email: string; window: string; profile: Preference | null }
export async function processNotifications(db: Database, origin: string, provider?: NotificationProvider, count = 16) {
  await stage(db)
  for (let index = 0; index < count; index++) {
    const prepared = await db.transaction(async tx => {
      const item = await one<Pending>(tx, `SELECT n.id,n.order_id,n.kind,n.channel,n.language,n.attempts,n.source,o.status,
        o.reference,o.phone,o.email,o."window",p.profile,t.subject,t.body,coalesce(r.service_date,o.delivery_date)::text AS date
        FROM notification_deliveries n JOIN orders o ON o.id=n.order_id
        LEFT JOIN notification_preferences p ON p.organization_id=o.organization_id
        LEFT JOIN notification_templates t ON (t.kind,t.channel,t.language)=(n.kind,n.channel,n.language)
        LEFT JOIN route_stops s ON s.order_id=o.id LEFT JOIN routes r ON r.id=s.route_id
        WHERE n.state IN ('pending','retry') AND n.next_at<=now() ORDER BY n.next_at,n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED`)
      if (!item) return
      const recipient = item.channel === 'sms' ? item.phone : item.email
      const enabled = item.profile?.channels.includes(item.channel) && item.profile.events.includes(item.kind)
      const stale = (['scheduled','reminder','approaching'].includes(item.kind) && !item.source.endsWith(':' + item.date)) ||
        (['scheduled','reminder'].includes(item.kind) && item.status !== 'scheduled') ||
        (['out_for_delivery','approaching'].includes(item.kind) && item.status !== 'out_for_delivery') ||
        (item.kind === 'completed' && item.status !== 'delivered') || (item.kind === 'failed' && !['partial','failed'].includes(item.status))
      const token = enabled && recipient && !stale ? await notificationTracking(tx, item.order_id) : null
      if (!token) {
        await tx.query("UPDATE notification_deliveries SET state='cancelled' WHERE id=$1", [item.id])
        await tx.query('INSERT INTO notification_attempts(delivery_id,result) VALUES ($1,$2)',
          [item.id, stale ? 'schedule_changed' : enabled && recipient ? 'tracking_unavailable' : 'preference_or_contact_changed'])
        return { cancelled: true } as const
      }
      const template = item.body ? item : templateDefaults.find(entry =>
        entry.kind === item.kind && entry.channel === item.channel && entry.language === item.language)!
      const replacements: Record<string, string> = {
        reference: item.reference, date: item.date ?? '', window: item.window,
        tracking_url: origin + '/track#' + token,
      }
      const render = (text: string) => text.replace(/\{\{(reference|date|window|tracking_url)\}\}/g, (_, key) => replacements[key])
      const attempt = item.attempts + 1
      await tx.query("UPDATE notification_deliveries SET attempts=$2,next_at=now()+interval '2 minutes' WHERE id=$1", [item.id, attempt])
      return { message: { id: item.id, channel: item.channel, recipient, subject: render(template.subject), body: render(template.body), attempt },
        failures: item.profile?.simulate_failures ?? 0 }
    })
    if (!prepared) break
    if ('cancelled' in prepared) continue
    const { message } = prepared
    const result = provider ? await provider.send(message).catch(() => 'temporary_failure' as const) :
      message.attempt <= prepared.failures ? 'temporary_failure' : 'simulated'
    const state = result === 'temporary_failure' ? message.attempt < 5 ? 'retry' : 'failed' : result === 'provider_rejected' ? 'failed' : result
    await db.transaction(async tx => {
      await tx.query('UPDATE notification_deliveries SET state=$2,next_at=now()+make_interval(secs=>$3) WHERE id=$1 AND attempts=$4',
        [message.id, state, (2 ** message.attempt) * 15, message.attempt])
      await tx.query('INSERT INTO notification_attempts(delivery_id,result) VALUES ($1,$2)', [message.id, result])
    })
  }
}
