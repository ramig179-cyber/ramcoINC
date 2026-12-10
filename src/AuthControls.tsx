import { useState } from 'react'
import { KeyRound, ShieldCheck } from 'lucide-react'
import type { Account } from '../shared/domain.ts'
import { api, displayDate, useData } from './client.ts'
import { Brand, ErrorNote, Success, useLanguage } from './ui.tsx'

export type LoginChallenge = { challenge:string; next:'mfa'|'enroll' }
type AccountWithCodes = Account & { recovery_codes?:string[] }
export function AdminVerification({ flow,accept,back }: {
  flow:LoginChallenge;accept:(account:Account)=>void;back:()=>void;
}) {
  const { t }=useLanguage()
  const [setup,setSetup]=useState<{ secret:string;qr:string }>()
  const [recovery,setRecovery]=useState<AccountWithCodes>()
  const [error,setError]=useState<unknown>()
  const [busy,setBusy]=useState(false)
  const [confirmed,setConfirmed]=useState(false)
  async function run(action:()=>Promise<void>) {
    setBusy(true); setError(undefined)
    try { await action() } catch(error) { setError(error) } finally { setBusy(false) }
  }
  return <>
    <h1>{recovery ? t('Save your recovery codes','Conservez vos codes de secours') :
      t('Administrator verification','Vérification administrateur')}</h1>
    <ErrorNote error={error}/>
    {recovery ? <div className="section-form">
      <p>{t('Save these codes somewhere secure. Each code can be used once with your password.',
        'Conservez ces codes dans un endroit sûr. Chaque code peut être utilisé une fois avec votre mot de passe.')}</p>
      <ul className="recovery-grid">{recovery.recovery_codes?.map(value => <li key={value}><code>{value}</code></li>)}</ul>
      <label className="check-line"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
        {t('I saved my recovery codes','J’ai enregistré mes codes de secours')}</label>
      <button className="button primary" disabled={!confirmed} onClick={()=>accept(recovery)}>{t('Open workspace','Ouvrir l’espace')}</button>
    </div> : flow.next==='enroll' && !setup ? <form className="section-form" onSubmit={event => {
      event.preventDefault()
      const enrollment=new FormData(event.currentTarget).get('enrollment')
      void run(async () => {
        const info=await api<{ secret:string;uri:string }>('/auth/mfa/enroll','POST',{ challenge:flow.challenge,enrollment })
        const qr=await (await import('qrcode')).toDataURL(info.uri,{ width:190,margin:2 })
        setSetup({ secret:info.secret,qr })
      })
    }}>
      <p>{t('Enter the one-time enrollment key from your deployment administrator.',
        'Saisissez la clé d’inscription à usage unique remise par l’administrateur du déploiement.')}</p>
      <label className="field">{t('Enrollment key','Clé d’inscription')}<input name="enrollment" type="password" autoComplete="off" required maxLength={43}/></label>
      <button className="button primary" disabled={busy}>{t('Set up authenticator','Configurer l’application')}</button>
    </form> : <form className="section-form" onSubmit={event => {
      event.preventDefault()
      const code=new FormData(event.currentTarget).get('code')
      void run(async () => {
        const account=await api<AccountWithCodes>('/auth/mfa/verify','POST',{challenge:flow.challenge,code})
        if (account.recovery_codes?.length) setRecovery(account)
        else accept(account)
      })
    }}>
      {setup && <div className="inset stack-panel">
        <p>{t('Scan the QR code with your authenticator or enter the setup key manually.',
          'Scannez le code QR avec l’application d’authentification ou saisissez la clé manuellement.')}</p>
        <img width="190" height="190" src={setup.qr} alt={t('Authenticator setup QR code','Code QR de configuration')}/>
        <label className="field">{t('Setup key','Clé de configuration')}<input readOnly value={setup.secret} onFocus={e=>e.target.select()}/></label>
      </div>}
      <label className="field">{setup ? t('Six-digit verification code','Code de vérification à six chiffres') :
        t('Authenticator or recovery code','Code d’authentification ou de secours')}
        <input name="code" autoComplete="one-time-code" inputMode={setup ? 'numeric' : 'text'} required minLength={6} maxLength={40}/></label>
      <button className="button primary" disabled={busy}><ShieldCheck size={18}/>{t('Verify','Vérifier')}</button>
    </form>}
    {!recovery && <button className="text-button" onClick={back}>{t('Back to sign-in','Retour à la connexion')}</button>}
  </>
}

export function PasswordReset({ toggle }: { toggle:()=>void }) {
  const { t,lang }=useLanguage()
  const [token]=useState(()=>{
    const value=location.hash.slice(1)
    if (value) history.replaceState(null,'','/reset')
    return value
  })
  const [saved,setSaved]=useState(false)
  const [error,setError]=useState<unknown>()
  const [busy,setBusy]=useState(false)
  const cfg=useData<{ self_service_reset:boolean }>('/config')
  return <div className="tracking-layout"><header className="topbar"><Brand/><button className="button outline" onClick={toggle}>{lang==='en' ? 'FR' : 'EN'}</button></header>
    <main className="tracking-content"><div className="page-title"><h1>{t('Password recovery','Récupération du mot de passe')}</h1></div>
      <section className="panel form-section stack-panel"><ErrorNote error={error}/>
        {saved ? <Success>{token ? t('Password updated. Sign in with your new password.','Mot de passe mis à jour. Connectez-vous avec le nouveau mot de passe.') :
          t('If your account is eligible, you will receive a reset link.','Si votre compte est admissible, vous recevrez un lien de réinitialisation.')}</Success> :
          <form className="section-form" onSubmit={event=>{
            event.preventDefault()
            const data=new FormData(event.currentTarget)
            setBusy(true);setError(undefined)
            void (token ? api('/auth/reset/finish','POST',{token,password:data.get('password')}) :
              api('/auth/reset/request','POST',{email:data.get('email'),language:lang})).then(()=>setSaved(true),setError).finally(()=>setBusy(false))
          }}>
            {token ? <label className="field">{t('New password','Nouveau mot de passe')}<input name="password" type="password" required minLength={12} maxLength={128} autoComplete="new-password"/></label> :
              <><label className="field">{t('Email address','Adresse courriel')}<input name="email" type="email" required autoComplete="email"/></label>
                {cfg.data && !cfg.data.self_service_reset && <p>{t('Contact your administrator for a verified recovery link.',
                  'Communiquez avec votre administrateur pour obtenir un lien de récupération vérifié.')}</p>}</>}
            <button className="button primary" disabled={busy}>{token ? t('Save password','Enregistrer le mot de passe') : t('Request reset link','Demander un lien')}</button>
          </form>}
        <a href="/" className="text-button">{t('Return to sign-in','Retour à la connexion')}</a>
      </section></main>
  </div>
}

type Session = { id:string;created_at:string;last_seen_at:string;expires_at:string;current:boolean }
export function AccountSessions() {
  const { t,lang }=useLanguage()
  const [refresh,setRefresh]=useState(0)
  const [error,setError]=useState<unknown>()
  const [notice,setNotice]=useState(false)
  const [busy,setBusy]=useState(false)
  const sessions=useData<Session[]>('/auth/sessions',refresh)
  function revoke(id?:string) {
    setError(undefined);setBusy(true);setNotice(false)
    void api('/auth/sessions'+(id ? '/' + id : ''),'DELETE').then(()=>{
      setRefresh(value=>value+1);setNotice(true)
    },setError).finally(()=>setBusy(false))
  }
  return <section className="panel form-section stack-panel">
    <h2><KeyRound size={19}/> {t('Sign-in sessions','Sessions de connexion')}</h2>
    <ErrorNote error={error || sessions.error}/>
    {notice && <Success>{t('Selected sessions signed out.','Sessions sélectionnées déconnectées.')}</Success>}
    <ul className="ops-list">{sessions.data?.map(item=><li key={item.id}><div>
      <strong>{item.current ? t('This browser','Ce navigateur') : t('Other session','Autre session')}</strong>
      <span>{t('Last active','Dernière activité')} · {displayDate(item.last_seen_at,lang,true)}</span></div>
      {!item.current && <button className="button outline" disabled={busy} onClick={()=>revoke(item.id)}>{t('Revoke session','Révoquer la session')}</button>}</li>)}</ul>
    <button className="button outline" disabled={busy || !sessions.data?.some(item=>!item.current)} onClick={()=>revoke()}>
      {t('Sign out other sessions','Déconnecter les autres sessions')}</button>
  </section>
}
