import { useState } from 'react'
import type { FormEvent } from 'react'
import { Download, MapPin, Plus } from 'lucide-react'
import type { PickupSite,RetailerProfile } from '../shared/launch.ts'
import { api,useData } from './client.ts'
import { AccountSessions } from './AuthControls.tsx'
import { ErrorNote,Success,useLanguage } from './ui.tsx'

export function RetailerSetup({ create,imports,orders }: { create:()=>void;imports:()=>void;orders:()=>void }) {
  const { t,lang }=useLanguage()
  const [refresh,update]=useState(0)
  const [pick,setPick]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState<unknown>()
  const [saved,setSaved]=useState(false)
  const data=useData<{profile:RetailerProfile;sites:PickupSite[]}>('/retailer/profile',refresh)
  const location=data.data?.sites.find(item=>item.id===pick)
  function save(e:FormEvent<HTMLFormElement>,action:(fields:FormData)=>Promise<unknown>) {
    e.preventDefault()
    if (busy) return
    const fields=new FormData(e.currentTarget)
    setBusy(true);setError(undefined);setSaved(false)
    void action(fields).then(()=>{update(value=>value+1);setSaved(true)},setError).finally(()=>setBusy(false))
  }
  return <>
    <div className="page-title"><div><h1>{t('Retailer setup','Configuration détaillant')}</h1>
      <p>{t('Set up your business and pickup details, then create your first delivery.','Configurez votre entreprise et le ramassage, puis créez votre première livraison.')}</p></div></div>
    <section className="panel form-section stack-panel"><h2>{t('Getting started','Premiers pas')}</h2>
      <ol className="retailer-steps">
        <li><button className="text-button" onClick={create}>{t('Create a delivery','Créer une livraison')}</button>
          <p>{t('Enter the recipient, pickup location, service and number of packages.','Indiquez le destinataire, le lieu de ramassage, le service et le nombre de colis.')}</p></li>
        <li><button className="text-button" onClick={imports}>{t('Import Excel orders','Importer des commandes Excel')}</button>
          <p>{t('Use the sample columns, check validation results, then confirm the import.','Utilisez les colonnes de l’exemple, vérifiez la validation, puis confirmez l’importation.')}</p>
          <a className="button outline compact" href={'/api/imports/template.xlsx?lang='+lang} download><Download size={17}/>{t('Download Excel template','Télécharger le modèle Excel')}</a></li>
        <li><button className="text-button" onClick={orders}>{t('Print labels and share tracking','Imprimer les étiquettes et partager le suivi')}</button>
          <p>{t('Open the delivery, print one 4×6 label per package at actual size, and copy its private tracking link.',
            'Ouvrez la livraison, imprimez une étiquette 4×6 par colis à taille réelle et copiez son lien de suivi privé.')}</p></li>
      </ol>
    </section>
    <ErrorNote error={error||data.error}/>{saved && <Success>{t('Saved.','Enregistré.')}</Success>}
    {data.data && <div className="detail-grid operations-grid">
      <section className="panel form-section stack-panel"><h2>{t('Business information','Renseignements commerciaux')}</h2>
        <form className="section-form" onSubmit={e=>save(e,fields=>api('/retailer/profile','PUT',Object.fromEntries(fields)))}>
          {([['business_name','Business name','Nom commercial','text',120],['contact_name','Contact name','Nom du contact','text',100],
            ['email','Contact email','Courriel de contact','email',254],['phone','Contact telephone','Téléphone de contact','tel',32],
            ['billing_address','Billing address','Adresse de facturation','text',240],['website','Business website (HTTPS)','Site commercial (HTTPS)','url',180],
          ] as const).map(([name,en,fr,type,max])=><label className="field" key={name}>{t(en,fr)}<input name={name} type={type} maxLength={max}
            required={name==='business_name'} defaultValue={data.data?.profile[name]}/></label>)}
          <button className="button primary" disabled={busy}>{t('Save business details','Enregistrer les renseignements')}</button>
        </form></section>
      <section className="panel form-section stack-panel"><h2><MapPin size={18}/> {t('Pickup locations','Lieux de ramassage')}</h2>
        <label className="field">{t('Pickup location to edit','Lieu de ramassage à modifier')}<select value={pick} onChange={e=>setPick(e.target.value)}>
          <option value="">{t('New pickup location','Nouveau lieu de ramassage')}</option>{data.data.sites.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <form key={pick} className="section-form" onSubmit={e=>save(e,async fields=>{
          const result=await api<{id:string}>('/retailer/pickups'+(pick?'/'+pick:''),pick?'PUT':'POST',{...Object.fromEntries(fields),active:fields.has('active')})
          setPick(result.id)
        })}>
          {([['name','Location name','Nom du lieu',80],['address','Street address','Adresse',180],['city','City','Ville',80],
            ['postal_code','Postal code','Code postal',12],['instructions','Pickup instructions','Consignes de ramassage',300],
          ] as const).map(([name,en,fr,max])=><label className="field" key={name}>{t(en,fr)}<input name={name} maxLength={max}
            required={name!=='instructions'} defaultValue={location?.[name]}/></label>)}
          <label className="check-line"><input type="checkbox" name="active" defaultChecked={location?.active??true}/>
            {t('Available when creating orders','Disponible lors de la création des commandes')}</label>
          <button className="button outline" disabled={busy}><Plus size={16}/>{t('Save pickup location','Enregistrer le lieu')}</button>
        </form></section>
    </div>}
    <AccountSessions/>
  </>
}
