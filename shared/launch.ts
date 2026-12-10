import { z } from 'zod'
import { emailAddress, id, services } from './domain.ts'
const text = (max: number) => z.string().trim().max(max)
const required = (max: number) => text(max).min(1)
const email = z.union([emailAddress,z.literal('')])
const phone = text(32).refine(value => !value || /^[+()\d .-]{7,32}$/.test(value))
const localized = (max: number) => z.object({ en:text(max),fr:text(max) })
export const businessInput = z.object({
  name:text(120),email,phone,address:text(250),logo:z.string().max(200_000).refine(value => !value ||
    /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)),
  hours:localized(250),coverage:localized(900),welcome:localized(650),privacy:localized(8000),
  privacy_contact:email,accept_inquiries:z.boolean(),
}).refine(value => !value.accept_inquiries || Boolean(value.name && value.privacy.en && value.privacy.fr && value.privacy_contact), {
  path:['accept_inquiries'],
})
export const serviceInput = z.object({ active:z.boolean(), name:z.object({en:required(70),fr:required(70)}), description:localized(500) })
export const siteInput = z.object({ name:required(80),address:required(180),city:required(80),postal_code:required(12),
  instructions:text(300),active:z.boolean() })
export const retailerProfileInput = z.object({ business_name:required(120),contact_name:text(100),
  email,phone,billing_address:text(240),website:text(180).refine(value => {
    if (!value) return true
    try { const url=new URL(value); return url.protocol==='https:' && !url.username && !url.password } catch { return false }
  }) })
export const inquiryInput = z.object({
  kind:z.enum(['quote','partner']),name:required(100),email:emailAddress,company:text(120),phone,area:text(120),
  message:required(1500),consent:z.literal(true),website:z.literal('').optional(),language:z.enum(['en','fr']),
}).refine(value => value.kind!=='partner' || Boolean(value.company), { path:['company'] })
export const inquiryDecision = z.object({ action:z.enum(['contacted','approve','closed']), reason:required(250) })
export const retentionInput = z.object({
  proof_days:z.number().int().min(0).max(3650),lead_days:z.number().int().min(0).max(3650),audit_days:z.number().int().min(0).max(3650),
  expired_tracking_days:z.number().int().min(0).max(3650),
  contact_days:z.number().int().min(0).max(3650).default(0),
})
export const retentionRun = z.object({ preview:z.boolean(),reason:text(300),confirmed:z.boolean().default(false) })
  .refine(value => value.preview || (value.confirmed && value.reason.length >= 10), { path:['reason'] })
export const holdInput = z.object({ order_id:id,reason:required(300),active:z.boolean() })
export type BusinessProfile = z.infer<typeof businessInput>
export type ServiceProfile = z.infer<typeof serviceInput>
export type RetailerProfile = z.infer<typeof retailerProfileInput>
export type PickupSite = z.infer<typeof siteInput> & { id:string }
export type Inquiry = z.infer<typeof inquiryInput>
export type Retention = z.infer<typeof retentionInput>
export type Catalog = Record<typeof services[number],ServiceProfile>
export const emptyBusiness:BusinessProfile = { name:'',email:'',phone:'',address:'',logo:'',
  hours:{en:'',fr:''},coverage:{en:'',fr:''},welcome:{en:'',fr:''},privacy:{en:'',fr:''},privacy_contact:'',accept_inquiries:false }
export const emptyRetention:Retention = { proof_days:0,lead_days:0,audit_days:0,expired_tracking_days:0,contact_days:0 }
export const defaultCatalog:Catalog = {
  doorstep:{ active:true,name:{en:'Doorstep',fr:'Livraison à la porte'},
    description:{en:'Delivery to the entrance.',fr:'Livraison à l’entrée.'} },
  room:{ active:true,name:{en:'Room of choice',fr:'Pièce au choix'},
    description:{en:'Delivery to the room you select.',fr:'Livraison dans la pièce choisie.'} },
  white_glove:{ active:true,name:{en:'White glove',fr:'Service avec gants blancs'},
    description:{en:'In-home delivery with a higher level of handling.',fr:'Livraison à domicile avec une manutention soignée.'} },
}
