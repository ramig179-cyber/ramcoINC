import { defaultCatalog, emptyBusiness, emptyRetention } from '../shared/launch.ts'
import type { BusinessProfile, Catalog, Inquiry, PickupSite, RetailerProfile, Retention, ServiceProfile } from '../shared/launch.ts'
import { defaultRates } from '../shared/config.ts'
import type { Account, Rate, RateInput, Service } from '../shared/domain.ts'
import { inviteInTransaction } from './auth.ts'
import { one, rows, withActor } from './db.ts'
import type { Database, Queryable } from './db.ts'
import { ApiError, requireRole } from './errors.ts'

async function audit(tx: Queryable, actor: Account, kind: string, metadata: object = {}) {
  await tx.query('INSERT INTO admin_events(actor_id,kind,details) VALUES ($1,$2,$3)',[actor.id,kind,JSON.stringify(metadata)])
}
async function getProfile(db: Queryable) {
  return { ...emptyBusiness, ...(await one<{ public_profile: Partial<BusinessProfile> }>(db,'SELECT public_profile FROM launch_settings')).public_profile }
}
async function catalog(db: Queryable) {
  const configured = await rows<{ service: Service; active: boolean; profile: Omit<ServiceProfile,'active'> }>(db,'SELECT service,active,profile FROM launch_services')
  return { ...defaultCatalog, ...Object.fromEntries(configured.map(item => [item.service,{ ...item.profile,active:item.active }])) } as Catalog
}
export async function publicLaunch(db: Database, demo: boolean, workspaceOrigin?: string) {
  const profile = await getProfile(db)
  return { profile:{ ...profile,accept_inquiries:profile.accept_inquiries || demo }, services:await catalog(db),
    demo,workspace_origin:workspaceOrigin ?? '' }
}
export async function launchSettings(db: Database, actor: Account) {
  requireRole(actor,'admin')
  const profile = await getProfile(db)
  const configured = await rows<Rate>(db,'SELECT service,version,base_cents,included_pieces,extra_cents,promotion,volume_tiers FROM launch_default_rates')
  const { retention } = await one<{ retention: Partial<Retention> }>(db,'SELECT retention FROM launch_settings')
  return { profile,services:await catalog(db),rates:{ ...defaultRates,...Object.fromEntries(configured.map(rate => [rate.service,rate])) },
    retention:{ ...emptyRetention,...retention }, jobs:await rows(db,'SELECT name,failures,last_success,next_attempt FROM launch_job_health ORDER BY name'),
    security:await rows(db,`SELECT kind,count(*)::int AS count,max(created_at) AS last_at FROM security_events
      WHERE kind NOT IN ('by_account','by_client') AND created_at>now()-interval '7 days' GROUP BY kind ORDER BY count DESC,kind`),
    holds:await rows(db,`SELECT h.order_id,o.reference,h.reason,h.created_at FROM privacy_holds h
      JOIN orders o ON o.id=h.order_id ORDER BY h.created_at DESC LIMIT 100`),
    privacy_actions:await rows(db,'SELECT kind,items,reason,created_at FROM privacy_actions ORDER BY id DESC LIMIT 15'),
  }
}
export function saveBusiness(db: Database, actor: Account, form: BusinessProfile) {
  requireRole(actor,'admin')
  if (form.logo) {
    const content = Buffer.from(form.logo.slice(form.logo.indexOf(',')+1),'base64')
    const magic = form.logo.startsWith('data:image/png') ? '89504e470d0a1a0a' : 'ffd8ff'
    if (content.length < 20 || !content.subarray(0,8).toString('hex').startsWith(magic)) throw new ApiError(400,'invalid_logo')
  }
  return db.transaction(async tx => {
    await tx.query('UPDATE launch_settings SET public_profile=$1,updated_at=now()',[JSON.stringify(form)])
    await audit(tx,actor,'business_profile_changed')
    return form
  })
}
export function saveService(db: Database, actor: Account, service: Service, form: ServiceProfile) {
  requireRole(actor,'admin')
  const { active,...profile } = form
  return withActor(db,actor,async tx => {
    await tx.query(`INSERT INTO launch_services(service,active,profile) VALUES ($1,$2,$3)
      ON CONFLICT(service) DO UPDATE SET active=excluded.active,profile=excluded.profile`,[service,active,JSON.stringify(profile)])
    await audit(tx,actor,'service_catalogue_changed',{ service,active })
    return form
  })
}
export function saveDefaultRate(db: Database, actor: Account, service: Service, form: RateInput) {
  requireRole(actor,'admin')
  return withActor(db,actor,async tx => {
    const row = await one<Rate>(tx,`INSERT INTO launch_default_rates(service,version,base_cents,included_pieces,extra_cents,promotion,volume_tiers)
      VALUES ($1,1,$2,$3,$4,$5,$6) ON CONFLICT(service) DO UPDATE SET version=launch_default_rates.version+1,
      base_cents=excluded.base_cents,included_pieces=excluded.included_pieces,extra_cents=excluded.extra_cents,
      promotion=excluded.promotion,volume_tiers=excluded.volume_tiers RETURNING *`,
    [service,form.base_cents,form.included_pieces,form.extra_cents,form.promotion && JSON.stringify(form.promotion),JSON.stringify(form.volume_tiers)])
    await audit(tx,actor,'default_rate_changed',{ service,version:row.version })
    return row
  })
}

export async function submitInquiry(db: Database, demo: boolean, form: Inquiry) {
  const branding = await getProfile(db)
  if (!demo && !branding.accept_inquiries) throw new ApiError(403,'intake_closed')
  const body = JSON.stringify(form)
  await db.transaction(async tx => {
    if (await one(tx,`SELECT id FROM launch_inquiries WHERE kind=$1 AND profile=$2::jsonb
      AND created_at>now()-interval '10 minutes'`,[form.kind,body])) return
    await tx.query('INSERT INTO launch_inquiries(kind,profile) VALUES ($1,$2)',[form.kind,body])
  })
}
export function inbox(db: Database,actor: Account) {
  requireRole(actor,'admin')
  return rows(db,`SELECT id,kind,state,profile,organization_id,created_at,decided_at FROM launch_inquiries
    ORDER BY (state='new') DESC,created_at DESC LIMIT 150`)
}
export function reviewInquiry(db: Database,actor: Account,id: string,action: 'contacted' | 'approve' | 'closed', reason: string) {
  requireRole(actor,'admin')
  return db.transaction(async tx => {
    const entry = await one<{ state:string;kind:string;profile:Inquiry }>(tx,'SELECT state,kind,profile FROM launch_inquiries WHERE id=$1 FOR UPDATE',[id])
    if (!entry || ['closed','approved'].includes(entry.state)) throw new ApiError(409,'already_reviewed')
    if (action === 'approve' && entry.kind !== 'partner') throw new ApiError(400,'invalid_fields')
    let organization: string | undefined
    let token: string | undefined
    if (action === 'approve') {
      const profile=entry.profile
      const retail = await one<{ id:string }>(tx,'INSERT INTO organizations(name) VALUES ($1) RETURNING id',[profile.company])
      organization=retail.id
      const attributes: RetailerProfile = { business_name:profile.company,contact_name:profile.name,email:profile.email,phone:profile.phone,
        billing_address:'',website:'' }
      await tx.query('INSERT INTO retailer_profiles(organization_id,profile) VALUES ($1,$2)',[organization,JSON.stringify(attributes)])
      token = await inviteInTransaction(tx,actor,{ email:profile.email,name:profile.name,role:'retailer',organization_id:organization })
    }
    await tx.query('UPDATE launch_inquiries SET state=$2,organization_id=$3,decided_by=$4,decided_at=now() WHERE id=$1',
      [id,action === 'approve' ? 'approved' : action,organization ?? null,actor.id])
    await audit(tx,actor,'inquiry_reviewed',{ request:id,action,reason })
    return { organization_id:organization, token }
  })
}
export function retailerInfo(db: Database,actor: Account) {
  requireRole(actor,'retailer')
  return withActor(db,actor,async tx => {
    const entry = await one<{ profile:RetailerProfile }>(tx,'SELECT profile FROM retailer_profiles WHERE organization_id=$1',[actor.organization_id])
    const locations = await rows<{ id:string;profile:Omit<PickupSite,'id'|'active'>;active:boolean }>(tx,
      'SELECT id,profile,active FROM retailer_pickup_sites WHERE organization_id=$1 ORDER BY active DESC,created_at DESC LIMIT 100',[actor.organization_id])
    return { profile:entry?.profile ?? {business_name:actor.organization ?? '',contact_name:actor.name,email:actor.email,
      phone:'',billing_address:'',website:''}, sites:locations.map(item => ({ id:item.id,active:item.active,...item.profile })) }
  })
}
export function saveRetailerInfo(db: Database,actor: Account,form: RetailerProfile) {
  requireRole(actor,'retailer')
  return withActor(db,actor,async tx => {
    await tx.query(`INSERT INTO retailer_profiles(organization_id,profile) VALUES ($1,$2)
      ON CONFLICT(organization_id) DO UPDATE SET profile=excluded.profile,updated_at=now()`,[actor.organization_id,JSON.stringify(form)])
  })
}
export function savePickup(db: Database,actor: Account,form: Omit<PickupSite,'id'>,target?: string) {
  requireRole(actor,'retailer')
  const { active,...profile } = form
  return withActor(db,actor,async tx => {
    const record = target ? await one<{ id:string }>(tx,`UPDATE retailer_pickup_sites SET profile=$3,active=$4
      WHERE id=$1 AND organization_id=$2 RETURNING id`,[target,actor.organization_id,JSON.stringify(profile),active]) :
      await one<{ id:string }>(tx,'INSERT INTO retailer_pickup_sites(organization_id,profile,active) VALUES ($1,$2,$3) RETURNING id',
        [actor.organization_id,JSON.stringify(profile),active])
    if (!record) throw new ApiError(404,'not_found')
    return record
  })
}
export function saveRetention(db: Database,actor: Account,retention: Retention) {
  requireRole(actor,'admin')
  return db.transaction(async tx => {
    await tx.query('UPDATE launch_settings SET retention=$1,updated_at=now()',[JSON.stringify(retention)])
    await audit(tx,actor,'retention_policy_changed')
    return retention
  })
}
export function setPrivacyHold(db: Database,actor: Account,form: { order_id:string;reason:string;active:boolean }) {
  requireRole(actor,'admin')
  return db.transaction(async tx => {
    await tx.query('SELECT singleton FROM launch_settings FOR UPDATE')
    if (!await one(tx,'SELECT id FROM orders WHERE id=$1',[form.order_id])) throw new ApiError(404,'not_found')
    if (form.active) await tx.query(`INSERT INTO privacy_holds(order_id,reason,created_by) VALUES ($1,$2,$3)
      ON CONFLICT(order_id) DO UPDATE SET reason=excluded.reason,created_by=excluded.created_by`,[form.order_id,form.reason,actor.id])
    else await tx.query('DELETE FROM privacy_holds WHERE order_id=$1',[form.order_id])
    await audit(tx,actor,'privacy_hold_changed',{ order:form.order_id,reason:form.reason,active:form.active })
  })
}
const privacyPolicies = [
  { name:'proof_days',table:'proof_files',key:'id',conditions:`p.created_at<now()-make_interval(days=>$1) AND EXISTS (
    SELECT 1 FROM orders o WHERE o.id=p.order_id AND o.status IN ('delivered','partial','failed')
    AND o.updated_at<now()-make_interval(days=>$1)) AND NOT EXISTS (SELECT 1 FROM privacy_holds h WHERE h.order_id=p.order_id)` },
  { name:'lead_days',table:'launch_inquiries',key:'id',conditions:"p.state IN ('closed','approved') AND p.decided_at<now()-make_interval(days=>$1)" },
  { name:'audit_days',table:'security_events',key:'id',conditions:"p.created_at<now()-make_interval(days=>$1)" },
  { name:'expired_tracking_days',table:'tracking_links',key:'order_id',conditions:`COALESCE(p.revoked_at,p.expires_at)<now()-make_interval(days=>$1)
    AND NOT EXISTS (SELECT 1 FROM privacy_holds h WHERE h.order_id=p.order_id)` },
] as const
const redactable = `SELECT o.id FROM orders o WHERE o.contact_redacted_at IS NULL AND o.status IN ('delivered','partial','failed')
  AND o.updated_at < now()-make_interval(days=>$1)
  AND NOT EXISTS(SELECT 1 FROM privacy_holds h WHERE h.order_id=o.id)
  AND NOT EXISTS(SELECT 1 FROM return_requests r WHERE r.order_id=o.id AND r.status IN ('requested','approved'))
  AND NOT EXISTS(SELECT 1 FROM delivery_exceptions e WHERE e.order_id=o.id AND e.resolved_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM charge_proposals c WHERE c.order_id=o.id AND c.state='pending')
  AND NOT EXISTS(SELECT 1 FROM route_stops s JOIN routes r ON r.id=s.route_id WHERE s.order_id=o.id AND r.status<>'completed')
  ORDER BY o.updated_at,o.id LIMIT 1000`
export function runRetention(db: Database,actor: Account,preview: boolean,reason: string) {
  requireRole(actor,'admin')
  return db.transaction(async tx => {
    const { retention } = await one<{ retention: Partial<Retention> }>(tx,'SELECT retention FROM launch_settings FOR UPDATE')
    const result: Record<string,number> = {}
    for (const { name,table,key,conditions } of privacyPolicies) {
      const days=retention[name]
      if (!days) { result[name]=0; continue }
      const selection='SELECT ' + key + ' FROM ' + table + ' p WHERE ' + conditions + ' ORDER BY ' + key + ' LIMIT 1000'
      if (preview) {
        result[name]=(await one<{ count:number }>(tx,'SELECT count(*)::int AS count FROM ('+selection+') AS selected',[days])).count
      } else {
        const removed=await tx.query('DELETE FROM '+table+' WHERE '+key+' IN ('+selection+')',[days])
        result[name]=removed.affectedRows ?? 0
        await tx.query('INSERT INTO privacy_actions(actor_id,kind,items,reason) VALUES ($1,$2,$3,$4)',[actor.id,name,result[name],reason])
      }
    }
    result.contact_days=0
    if (retention.contact_days && preview) {
      result.contact_days=(await one<{count:number}>(tx,'SELECT count(*)::int AS count FROM ('+redactable+') AS selected',[retention.contact_days])).count
    } else if (retention.contact_days) {
      const changed=await rows<{id:string}>(tx,`UPDATE orders SET recipient='—',phone='',email='',street='',unit='',
        city='',postal_code='',instructions='',contact_redacted_at=now() WHERE id IN (${redactable}) RETURNING id`,[retention.contact_days])
      if (changed.length) await tx.query('UPDATE tracking_links SET revoked_at=now() WHERE order_id=ANY($1::uuid[]) AND revoked_at IS NULL',
        [changed.map(item=>item.id)])
      result.contact_days=changed.length
      await tx.query("INSERT INTO privacy_actions(actor_id,kind,items,reason) VALUES ($1,'contact_days',$2,$3)",[actor.id,changed.length,reason])
    }
    return result
  })
}

export async function ensureService(tx: Queryable, service: Service) {
  if ((await one<{ active:boolean }>(tx,'SELECT active FROM launch_services WHERE service=$1',[service]))?.active === false) {
    throw new ApiError(409,'service_disabled')
  }
}
