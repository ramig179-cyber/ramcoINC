import { useState } from 'react'
import type { FormEvent } from 'react'
import type { BusinessProfile, Catalog, Inquiry, Retention, ServiceProfile } from '../shared/launch.ts'
import type { Rate,Service } from '../shared/domain.ts'
import { services } from '../shared/config.ts'
import { api,displayDate,RequestError,useData } from './client.ts'
import { AccountSessions } from './AuthControls.tsx'
import { ErrorNote,Success,useLanguage } from './ui.tsx'

type Settings = { profile:BusinessProfile;services:Catalog;rates:Record<Service,Rate>;retention:Retention;
  jobs:{ name:string;failures:number;last_success:string|null;next_attempt:string }[];
  security:{ kind:string;count:number;last_at:string }[];
  holds:{ order_id:string;reference:string;reason:string }[];
  privacy_actions:{ kind:string;items:number;reason:string;created_at:string }[];
}
type Lead = { id:string;kind:Inquiry['kind'];profile:Inquiry;state:string;created_at:string }
const fieldValue=(data:FormData,key:string)=>String(data.get(key)??'')
const localized=(data:FormData,key:string)=>({ en:fieldValue(data,key+'_en'),fr:fieldValue(data,key+'_fr') })
const retentionKeys:Record<keyof Retention,readonly [string,string]> = {
  proof_days:['Delivery photos and signatures','Photos et signatures de livraison'],
  lead_days:['Closed or approved inquiries','Demandes fermées ou approuvées'],
  audit_days:['Authentication security events','Événements de sécurité de connexion'],
  expired_tracking_days:['Expired or revoked tracking links','Liens de suivi expirés ou révoqués'],
  contact_days:['Closed order contact details','Coordonnées des commandes terminées'],
}

function BilingualFields({ name,en,fr,data,maxLength,required=false }: {
  name:string;en:string;fr:string;data:{en:string;fr:string};maxLength:number;required?:boolean;
}) {
  const { t }=useLanguage()
  return <fieldset className="plain-fieldset"><legend>{t(en,fr)}</legend><div className="fields two">
    {(['en','fr'] as const).map(lang=><label key={lang} className="field">{lang==='en'?'English':'Français'}
      {maxLength>120 ? <textarea name={name+'_'+lang} defaultValue={data[lang]} maxLength={maxLength} required={required} rows={maxLength>2000 ? 5 : 2}/> :
        <input name={name+'_'+lang} defaultValue={data[lang]} maxLength={maxLength} required={required}/>}</label>)}
  </div></fieldset>
}
type Save = (event:FormEvent<HTMLFormElement>, action:(fields:FormData)=>Promise<unknown>)=>void
function BusinessFields({ profile,busy,save }: { profile:BusinessProfile;busy:boolean;save:Save }) {
  const { t }=useLanguage()
  const [logo,setLogo]=useState(profile.logo)
  const [error,setError]=useState<unknown>()
  return <form className="section-form" onSubmit={e=>save(e,async fields=>{
    await api('/system/business','PUT',{ name:fieldValue(fields,'name'),email:fieldValue(fields,'email'),phone:fieldValue(fields,'phone'),
      address:fieldValue(fields,'address'),logo,hours:localized(fields,'hours'),coverage:localized(fields,'coverage'),
      welcome:localized(fields,'welcome'),privacy:localized(fields,'privacy'),privacy_contact:fieldValue(fields,'privacy_contact'),
      accept_inquiries:fields.has('accept_inquiries') })
    window.dispatchEvent(new Event('delivery-brand-changed'))
  })}>
    <div className="fields two">{([
      ['name','Business name','Nom commercial','text',120],['email','Public email','Courriel public','email',254],
      ['phone','Public telephone','Téléphone public','tel',32],['address','Public address','Adresse publique','text',250],
      ['privacy_contact','Privacy contact email','Courriel du responsable de la confidentialité','email',254],
    ] as const).map(([key,en,fr,type,max])=><label key={key} className="field">{t(en,fr)}
      <input name={key} type={type} maxLength={max} defaultValue={profile[key]}/></label>)}</div>
    <label className="field">{t('Logo image','Image du logo')}<input type="file" accept="image/png,image/jpeg" onChange={e=>{
      const file=e.target.files?.[0];setError(undefined)
      if (!file) return
      if (file.size>145_000 || !['image/png','image/jpeg'].includes(file.type)) { setError(new RequestError('invalid_logo'));return }
      const reader=new FileReader()
      reader.onload=()=>setLogo(String(reader.result))
      reader.onerror=()=>setError(new RequestError('invalid_logo'))
      reader.readAsDataURL(file)
    }}/></label>
    <ErrorNote error={error}/>
    {logo && <div className="actions"><img className="brand-upload-preview" src={logo} alt={t('Logo preview','Aperçu du logo')}/>
      <button type="button" className="button outline" onClick={()=>setLogo('')}>{t('Clear logo','Effacer le logo')}</button></div>}
    <BilingualFields name="welcome" en="Homepage message" fr="Message d’accueil" data={profile.welcome} maxLength={650}/>
    <BilingualFields name="coverage" en="Delivery coverage" fr="Zone desservie" data={profile.coverage} maxLength={900}/>
    <BilingualFields name="hours" en="Operating hours" fr="Heures d’ouverture" data={profile.hours} maxLength={250}/>
    <BilingualFields name="privacy" en="Approved privacy notice" fr="Avis de confidentialité approuvé" data={profile.privacy} maxLength={8000}/>
    <label className="check-line"><input name="accept_inquiries" type="checkbox" defaultChecked={profile.accept_inquiries}/>
      {t('Accept public quote and partner requests','Accepter les demandes publiques de soumission et de partenariat')}</label>
    <button className="button primary" disabled={busy}>{t('Save business information','Enregistrer les renseignements commerciaux')}</button>
  </form>
}
function ServiceFields({ service,rate,config,busy,save }: { service:Service;rate:Rate;config:ServiceProfile;busy:boolean;save:Save }) {
  const { t,label }=useLanguage()
  return <details className="inset"><summary>{label(service)}</summary>
    <div className="detail-grid operations-grid">
      <form className="section-form" onSubmit={e=>save(e,async fields=>{
        await api('/system/services/'+service,'PUT',{active:fields.has('active'),name:localized(fields,'display'),description:localized(fields,'description')})
        window.dispatchEvent(new Event('delivery-brand-changed'))
      })}>
        <BilingualFields name="display" en="Service name" fr="Nom du service" data={config.name} maxLength={70} required/>
        <BilingualFields name="description" en="Public description" fr="Description publique" data={config.description} maxLength={500}/>
        <label className="check-line"><input type="checkbox" name="active" defaultChecked={config.active}/>{t('Available for new deliveries','Disponible pour les nouvelles livraisons')}</label>
        <button className="button outline" disabled={busy}>{t('Save service','Enregistrer le service')}</button>
      </form>
      <form className="section-form" onSubmit={e=>save(e,fields=>{
        const cents=(key:string)=>Math.round(Number(fieldValue(fields,key).replace(',','.'))*100)
        return api('/system/default-rates/'+service,'PUT',{ base_cents:cents('base'),included_pieces:Number(fieldValue(fields,'pieces')),
          extra_cents:cents('extra'), promotion:rate.promotion,volume_tiers:rate.volume_tiers })
      })}>
        <p>{t('Default rates in CAD apply to new deliveries without a retailer rate.','Les tarifs par défaut en CAD s’appliquent aux nouvelles livraisons sans tarif détaillant.')}</p>
        <label className="field">{t('Base price','Prix de base')}<input name="base" type="number" min="0" step=".01" required defaultValue={(rate.base_cents/100).toFixed(2)}/></label>
        <label className="field">{t('Included pieces','Colis inclus')}<input name="pieces" type="number" min="0" max="30" required defaultValue={rate.included_pieces}/></label>
        <label className="field">{t('Price per extra piece','Prix par colis supplémentaire')}<input name="extra" type="number" min="0" step=".01" required defaultValue={(rate.extra_cents/100).toFixed(2)}/></label>
        <button className="button outline" disabled={busy}>{t('Save default rate','Enregistrer le tarif par défaut')}</button>
      </form></div></details>
}

export function SystemSettings({ shortcuts }: { shortcuts:{ label:string;open:()=>void }[] }) {
  const { t,lang }=useLanguage()
  const [refresh,setRefresh]=useState(0)
  const [tab,setTab]=useState<'business'|'inbox'|'privacy'|'health'>('business')
  const [error,setError]=useState<unknown>()
  const [notice,setNotice]=useState(false)
  const [busy,setBusy]=useState(false)
  const [result,setResult]=useState<Record<string,number>>()
  const [confirmRetention,setConfirmRetention]=useState(false)
  const [invitation,setInvitation]=useState('')
  const data=useData<Settings>('/system/settings',refresh)
  const inbox=useData<Lead[]>(tab==='inbox'?'/system/inquiries':null,refresh,20_000)
  const names={ business:t('Business & pricing','Entreprise et tarifs'),inbox:t('Inquiries','Demandes'),
    privacy:t('Data retention','Conservation'),health:t('Security & jobs','Sécurité et tâches') }
  const options=Object.keys(names) as (keyof typeof names)[]
  const save:Save=(event,action)=>{
    event.preventDefault()
    if (busy) return
    const fields=new FormData(event.currentTarget)
    setError(undefined);setNotice(false);setBusy(true)
    void Promise.resolve().then(()=>action(fields)).then(()=>{
      setRefresh(value=>value+1);setNotice(true)
    },setError).finally(()=>setBusy(false))
  }
  const system=data.data
  return <>
    <div className="page-title"><div><h1>{t('System settings','Paramètres système')}</h1>
      <p>{t('Configure the business site, onboarding, account security and retention.','Configurez le site commercial, l’intégration, la sécurité et la conservation.')}</p></div>
      <a className="button outline" href="/business" target="_blank" rel="noopener noreferrer">{t('Open business website','Ouvrir le site commercial')}</a></div>
    <div className="segmented launch-tabs" role="group" aria-label={t('System settings section','Section des paramètres système')}>
      {options.map(key=><button key={key} className={tab===key?'selected':''} aria-pressed={tab===key} onClick={()=>{setTab(key);setNotice(false);setError(undefined)}}>{names[key]}</button>)}
    </div>
    <ErrorNote error={error||data.error||inbox.error}/>
    {notice && <Success>{t('Saved.','Enregistré.')}</Success>}
    {tab==='business' && system && <>
      <div className="panel form-section stack-panel"><h2>{t('Business website and branding','Site commercial et image de marque')}</h2>
        <BusinessFields profile={system.profile} busy={busy} save={save}/></div>
      <div className="panel form-section stack-panel"><h2>{t('Delivery services and default pricing','Services de livraison et tarifs par défaut')}</h2>
        {services.map(service=><ServiceFields key={service} service={service} rate={system.rates[service]} config={system.services[service]} busy={busy} save={save}/>)}</div>
      <div className="panel form-section stack-panel"><h2>{t('Operational settings','Paramètres opérationnels')}</h2>
        <div className="actions">{shortcuts.map(item=><button key={item.label} className="button outline" onClick={item.open}>{item.label}</button>)}</div></div>
    </>}
    {tab==='inbox' && <section className="panel form-section stack-panel"><h2>{t('Quote and partner requests','Demandes de soumission et de partenariat')}</h2>
      {invitation && <div className="inset stack-panel"><label className="field">{t('Approved retailer invitation link','Lien d’invitation du détaillant approuvé')}
        <input readOnly value={invitation} onFocus={e=>e.target.select()}/></label>
        <p>{t('Share this single-use link with the verified retailer. It expires in 48 hours.',
          'Remettez ce lien à usage unique au détaillant vérifié. Il expire après 48 heures.')}</p>
        <button className="button outline" onClick={()=>setInvitation('')}>{t('Hide invitation','Masquer l’invitation')}</button></div>}
      {!inbox.data?.length && <p>{t('No public requests received.','Aucune demande publique reçue.')}</p>}
      {inbox.data?.map(lead=><details className="inset" key={lead.id}><summary>{lead.profile.company || lead.profile.name}{' · '}
        {lead.kind==='partner' ? t('Partner application','Demande de partenariat') : t('Quote request','Demande de soumission')}{' · '}
        {lead.state==='new'?t('New','Nouvelle'):lead.state==='approved'?t('Approved','Approuvée'):lead.state==='closed'?t('Closed','Fermée'):t('Contacted','Contactée')}</summary>
        <p>{lead.profile.name} · {lead.profile.email} · {lead.profile.phone}</p>
        <p>{lead.profile.area} · {displayDate(lead.created_at,lang)}</p><p className="keep-lines">{lead.profile.message}</p>
        {['new','contacted'].includes(lead.state) && <form className="section-form" onSubmit={e=>save(e,async fields=>{
          const record=await api<{ token?:string }>('/system/inquiries/'+lead.id,'PATCH',{action:fields.get('action'),reason:fields.get('reason')})
          setInvitation(record.token?location.origin+'/invite#'+record.token:'')
        })}>
          <label className="field">{t('Decision','Décision')}<select name="action" aria-label={t('Decision','Décision')}>
            <option value="contacted">{t('Mark contacted','Marquer comme contactée')}</option>
            {lead.kind==='partner'&&<option value="approve">{t('Approve and create retailer invitation','Approuver et créer l’invitation')}</option>}
            <option value="closed">{t('Close request','Fermer la demande')}</option></select></label>
          <label className="field">{t('Decision reason','Motif de la décision')}<input name="reason" required maxLength={250}/></label>
          <button className="button outline" disabled={busy}>{t('Save decision','Enregistrer la décision')}</button>
        </form>}
      </details>)}</section>}
    {tab==='privacy' && system && <section className="panel form-section stack-panel"><h2>{t('Retention and legal holds','Conservation et suspensions légales')}</h2>
      <p>{t('Enter approved retention periods in days. Zero disables the rule. Each run reviews or removes up to 1,000 eligible records per category.',
        'Saisissez les durées de conservation approuvées en jours. Zéro désactive la règle. Chaque opération examine ou retire jusqu’à 1 000 dossiers admissibles par catégorie.')}</p>
      <form className="section-form" onSubmit={e=>save(e,fields=>api('/system/retention','PUT',Object.fromEntries(
        Object.keys(retentionKeys).map(key=>[key,Number(fields.get(key))]))))}>
        <div className="fields two">{(Object.keys(retentionKeys) as (keyof Retention)[]).map(key=>
          <label className="field" key={key}>{t(...retentionKeys[key])}<input name={key} type="number" min="0" max="3650" required defaultValue={system.retention[key]}/></label>)}</div>
        <button className="button outline" disabled={busy}>{t('Save retention periods','Enregistrer les durées')}</button>
      </form>
      <form className="section-form" onSubmit={e=>save(e,async fields=>{
        setResult(await api('/system/retention/run','POST',{preview:fields.get('mode')!=='apply',reason:fields.get('reason'),confirmed:confirmRetention}))
        setConfirmRetention(false)
      })}>
        <label className="field">{t('Operation','Opération')}<select name="mode"><option value="preview">{t('Preview eligible records','Prévisualiser les dossiers')}</option>
          {confirmRetention && <option value="apply">{t('Remove eligible records permanently','Supprimer définitivement les dossiers admissibles')}</option>}</select></label>
        <label className="field">{t('Reason for permanent removal','Motif de la suppression définitive')}<input name="reason" maxLength={300}/></label>
        <label className="check-line"><input type="checkbox" checked={confirmRetention} onChange={e=>setConfirmRetention(e.target.checked)}/>
          {t('Allow permanent removal for this run','Autoriser la suppression définitive pour cette opération')}</label>
        <button className="button outline" disabled={busy}>{t('Run retention operation','Exécuter l’opération de conservation')}</button>
      </form>
      {result&&<dl>{(Object.keys(retentionKeys) as (keyof Retention)[]).map(key=><div key={key} className="definition"><dt>{t(...retentionKeys[key])}</dt><dd>{result[key]}</dd></div>)}</dl>}
      <form className="section-form" onSubmit={e=>save(e,fields=>api('/system/retention/hold','POST',{order_id:fields.get('order'),reason:fields.get('reason'),active:fields.get('operation')==='hold'}))}>
        <label className="field">{t('Order UUID','UUID de la commande')}<input name="order" required placeholder="00000000-0000-4000-8000-000000000000"/></label>
        <label className="field">{t('Hold action','Action de suspension')}<select name="operation"><option value="hold">{t('Place hold','Placer une suspension')}</option>
          <option value="release">{t('Release hold','Lever la suspension')}</option></select></label>
        <label className="field">{t('Reason','Motif')}<input name="reason" required maxLength={300}/></label>
        <button className="button outline" disabled={busy}>{t('Save hold','Enregistrer la suspension')}</button></form>
      {system.holds.map(item=><div className="definition" key={item.order_id}><span>{item.reference} · {item.order_id}</span><strong>{item.reason}</strong></div>)}
    </section>}
    {tab==='health' && system && <>
      <section className="panel form-section stack-panel"><h2>{t('Background jobs','Tâches en arrière-plan')}</h2>
        <ul className="ops-list">{system.jobs.map(job=><li key={job.name}><div><strong>{job.name}</strong>
          <span>{t('Failures','Échecs')} {job.failures} · {t('Last success','Dernière réussite')} {job.last_success?displayDate(job.last_success,lang,true):'—'}</span></div></li>)}</ul>
        <h2>{t('Account security in the past seven days','Sécurité des comptes sur les sept derniers jours')}</h2>
        <ul className="ops-list">{system.security.map(event=><li key={event.kind}><div><strong>{event.kind}</strong>
          <span>{event.count} · {displayDate(event.last_at,lang,true)}</span></div></li>)}</ul></section>
      <AccountSessions/>
    </>}
  </>
}
