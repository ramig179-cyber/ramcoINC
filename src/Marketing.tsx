import { useState } from 'react'
import { ArrowRight, ArrowUpRight, Box, MapPin, Truck } from 'lucide-react'
import type { BusinessProfile, Catalog } from '../shared/launch.ts'
import { api, RequestError } from './client.ts'
import { Brand, ErrorNote, Success, useLanguage } from './ui.tsx'

export type PublicLaunch = { profile:BusinessProfile; services:Catalog; demo:boolean; workspace_origin:string }
const paths = ['services','retailers','coverage','quote','partner','tracking','contact'] as const
type Section = typeof paths[number]
export function Marketing({ data, toggle }: { data?:PublicLaunch;toggle:()=>void }) {
  const { t,lang }=useLanguage()
  const route=location.pathname.split('/')[2] as Section | undefined
  const origin=data?.workspace_origin ?? ''
  const profile=data?.profile
  const pages:Record<Section,[string,string]> = {
    services:[t('Delivery services','Services de livraison'),'/business/services'],
    retailers:[t('Retailer partnerships','Partenariats détaillants'),'/business/retailers'],
    coverage:[t('Delivery coverage','Zone desservie'),'/business/coverage'],
    quote:[t('Request a quote','Demander une soumission'),'/business/quote'],
    partner:[t('Become a retail partner','Devenir partenaire détaillant'),'/business/partner'],
    tracking:[t('Track a delivery','Suivre une livraison'),'/business/tracking'],
    contact:[t('Contact','Contact'),'/business/contact'],
  }
  const [error,setError]=useState<unknown>()
  const [busy,setBusy]=useState(false)
  const [submitted,setSubmitted]=useState(false)
  const active = route && paths.includes(route) ? route : undefined
  const title=active ? pages[active][0] : profile?.name || t('Delivery services for retailers','Services de livraison pour les détaillants')
  const link=(page:Section)=>pages[page][1]
  return <div className="marketing">
    <a className="skip" href="#business-main">{t('Skip to content','Aller au contenu')}</a>
    <header className="marketing-nav">
      <a className="brand-button" href="/business"><Brand/></a>
      <nav aria-label={t('Business navigation','Navigation commerciale')}>
        {(['services','retailers','coverage','contact'] as const).map(page=><a key={page} href={link(page)} aria-current={active===page ? 'page' : undefined}>{pages[page][0]}</a>)}
      </nav>
      <div className="marketing-tools"><button type="button" className="button outline compact" onClick={toggle} aria-label={t('Switch to French','Passer à l’anglais')}>{lang==='en'?'FR':'EN'}</button>
        <a className="button outline compact" href={origin+'/'}>{t('Retailer login','Connexion détaillant')}</a></div>
    </header>
    <main id="business-main" className="marketing-main">
      <section className={'marketing-hero' + (active ? ' marketing-inner' : '')}>
        <div><h1>{title}</h1>
          {!active && <><p>{profile?.welcome[lang] || t('Arrange delivery, apply for a retailer account, or follow an existing shipment.',
            'Organisez une livraison, demandez un compte détaillant ou suivez une livraison en cours.')}</p>
            <div className="actions"><a className="button primary large-action" href={link('quote')}>{pages.quote[0]}<ArrowRight size={20}/></a>
              <a className="button outline large-action" href={link('tracking')}>{pages.tracking[0]}</a></div></>}
        </div>
        {!active && <div className="marketing-side"><Truck size={28}/><a href={link('services')}>{pages.services[0]} <ArrowUpRight size={17}/></a>
          <Box size={27}/><a href={link('retailers')}>{pages.retailers[0]} <ArrowUpRight size={17}/></a>
          <MapPin size={27}/><a href={link('coverage')}>{pages.coverage[0]} <ArrowUpRight size={17}/></a></div>}
      </section>
      {(active==='services' || !active) && <section className="marketing-section">
        {!active && <h2>{pages.services[0]}</h2>}
        <div className="marketing-services">{Object.entries(data?.services ?? {}).filter(([,item])=>item.active).map(([id,item])=>
          <article key={id}><h3>{item.name[lang]}</h3>{item.description[lang] && <p>{item.description[lang]}</p>}</article>)}</div>
        {active && <a className="button primary" href={link('quote')}>{pages.quote[0]} <ArrowRight size={17}/></a>}
      </section>}
      {active==='retailers' && <section className="marketing-section marketing-reading">
        <p>{t('Create deliveries, import multiple orders from Excel, print package labels and follow delivery progress from your retailer workspace.',
          'Créez des livraisons, importez des commandes Excel, imprimez les étiquettes et suivez les livraisons depuis votre espace détaillant.')}</p>
        <div className="actions"><a className="button primary" href={link('partner')}>{pages.partner[0]}</a><a className="button outline" href={origin+'/'}>{t('Retailer login','Connexion détaillant')}</a></div>
      </section>}
      {active==='coverage' && <section className="marketing-section marketing-reading">
        <p className="keep-lines">{profile?.coverage[lang] || t('Send the origin and destination postal codes to check availability.',
          'Indiquez les codes postaux de départ et de destination pour vérifier la disponibilité.')}</p>
        <a className="button outline" href={link('quote')}>{pages.quote[0]} <ArrowRight size={17}/></a>
      </section>}
      {active==='contact' && <section className="marketing-section marketing-reading">
        {profile?.email && <p><a href={'mailto:' + profile.email}>{profile.email}</a></p>}
        {profile?.phone && <p><a href={'tel:'+profile.phone.replace(/[^+\d]/g,'')}>{profile.phone}</a></p>}
        {profile?.address && <p className="keep-lines">{profile.address}</p>}
        {profile?.hours[lang] && <div><h2>{t('Operating hours','Heures d’ouverture')}</h2><p className="keep-lines">{profile.hours[lang]}</p></div>}
        {profile?.privacy[lang] && <div><h2>{t('Privacy','Confidentialité')}</h2><p className="keep-lines">{profile.privacy[lang]}</p>
          {profile.privacy_contact && <a href={'mailto:'+profile.privacy_contact}>{profile.privacy_contact}</a>}</div>}
        <a className="button outline" href={link('quote')}>{pages.quote[0]}</a>
      </section>}
      {active==='tracking' && <section className="marketing-section marketing-reading">
        <p>{t('Use the private tracking link or code supplied for your delivery.',
          'Utilisez le lien ou le code de suivi privé transmis pour votre livraison.')}</p>
        <ErrorNote error={error}/>
        <form className="section-form" onSubmit={event=>{
          event.preventDefault()
          const input=String(new FormData(event.currentTarget).get('tracking')??'').trim()
          const token=input.includes('#') ? input.split('#').at(-1)! : input
          if (!/^[\w-]{43}$/.test(token)) { setError(new RequestError('tracking_unavailable'));return }
          location.assign(origin+'/track#'+token)
        }}>
          <label className="field">{t('Private tracking link or code','Lien ou code de suivi privé')}
            <input name="tracking" autoComplete="off" required maxLength={320}/></label>
          <button className="button primary" disabled={!data}>{t('Open tracking','Ouvrir le suivi')}<ArrowRight size={18}/></button>
        </form>
      </section>}
      {(active==='quote' || active==='partner') && <section className="marketing-section marketing-reading">
        {data?.demo && <p>{t('Local preview. Use fictional contact details.','Aperçu local. Utilisez des coordonnées fictives.')}</p>}
        <ErrorNote error={error}/>
        {submitted ? <Success>{t('Your request was received.','Votre demande a été reçue.')}</Success> :
          !data?.profile.accept_inquiries ? <p>{t('Online requests are currently closed.','Les demandes en ligne sont actuellement fermées.')}</p> :
            <form className="section-form" onSubmit={event=>{
              event.preventDefault()
              const fields=new FormData(event.currentTarget)
              setError(undefined);setBusy(true)
              void api('/public/inquiries','POST',{ ...Object.fromEntries(fields),kind:active,language:lang,consent:fields.has('consent') })
                .then(()=>setSubmitted(true),setError).finally(()=>setBusy(false))
            }}>
              <div className="fields two"><label className="field">{t('Full name','Nom complet')}<input name="name" autoComplete="name" maxLength={100} required/></label>
                <label className="field">{t('Work email','Courriel professionnel')}<input name="email" autoComplete="email" type="email" required/></label>
                <label className="field">{t('Business name','Nom de l’entreprise')}<input name="company" autoComplete="organization" maxLength={120} required={active==='partner'}/></label>
                <label className="field">{t('Telephone','Téléphone')}<input name="phone" type="tel" autoComplete="tel" maxLength={32}/></label></div>
              <label className="field">{t('Cities or postal codes','Villes ou codes postaux')}<input name="area" maxLength={120}/></label>
              <label className="field">{t('Delivery needs','Besoins de livraison')}<textarea name="message" required maxLength={1500}
                placeholder={t('Describe the merchandise, approximate volume and delivery area.','Décrivez la marchandise, le volume approximatif et la zone desservie.')}/></label>
              <label hidden>{t('Leave blank','Laisser vide')}<input name="website" tabIndex={-1} autoComplete="off"/></label>
              {profile?.privacy[lang] && <details><summary>{t('Privacy information','Renseignements sur la confidentialité')}</summary>
                <p className="keep-lines">{profile.privacy[lang]}</p>{profile.privacy_contact && <a href={'mailto:'+profile.privacy_contact}>{profile.privacy_contact}</a>}</details>}
              <label className="check-line"><input name="consent" type="checkbox" required/>
                {t('You may use these details to respond to my request.','Vous pouvez utiliser ces renseignements pour répondre à ma demande.')}</label>
              <button className="button primary large-action" disabled={busy}>{t('Send request','Envoyer la demande')}<ArrowRight size={20}/></button>
            </form>}
      </section>}
    </main>
    <footer className="marketing-footer"><div><Brand/>{profile?.email && <a href={'mailto:'+profile.email}>{profile.email}</a>}</div>
      <nav aria-label={t('Business links','Liens commerciaux')}>{paths.map(page=><a key={page} href={link(page)}>{pages[page][0]}</a>)}</nav>
    </footer>
  </div>
}
