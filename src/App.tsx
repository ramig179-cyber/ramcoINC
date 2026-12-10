import { lazy, Suspense, useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { AlertCircle, ArrowRight, Bell, Box, ClipboardList, Ellipsis, FileSpreadsheet, Globe2, LayoutDashboard, LogOut, MapPin, PackageCheck, Plus,
  Receipt, RotateCcw, ScanLine, Search, Settings2, ShieldCheck, Tag, Truck, UserRound, Webhook, WifiOff } from 'lucide-react'
import { demoAccounts } from '../shared/config.ts'
import type { Account, Language, OrderDetail, Role } from '../shared/domain.ts'
import { api, bindRequestAccount, RequestError, useData } from './client.ts'
import { Dispatch, Driver } from './Dispatch.tsx'
import { Finance } from './Finance.tsx'
import { Integrations } from './Integrations.tsx'
import { OrderForm, Orders, OrderView } from './Orders.tsx'
import { Imports } from './ImportOrders.tsx'
import { Exceptions, GlobalSearch, Returns, Tracking } from './Operations.tsx'
import { Access, Pricing } from './Settings.tsx'
import { Brand, Busy, BusinessContext, ErrorNote, LanguageContext, Success, useLanguage } from './ui.tsx'
import { Warehouse } from './Warehouse.tsx'
import { clearDriverData, resumeDriver } from './offline.ts'
import { LiveTrucks } from './LiveTrucks.tsx'
import { AccountSessions, AdminVerification, PasswordReset, type LoginChallenge } from './AuthControls.tsx'
import type { PublicLaunch } from './Marketing.tsx'
const Notifications = lazy(async () => ({ default: (await import('./Notifications.tsx')).Notifications }))
const Marketing = lazy(async () => ({ default:(await import('./Marketing.tsx')).Marketing }))
const SystemSettings = lazy(async () => ({ default:(await import('./SystemSettings.tsx')).SystemSettings }))
const RetailerSetup = lazy(async () => ({ default:(await import('./RetailerSetup.tsx')).RetailerSetup }))

type Page = 'overview' | 'orders' | 'new' | 'detail' | 'edit' | 'dispatch' | 'pricing' | 'access' | 'driver' | 'scan' | 'warehouse' |
  'returns' | 'exceptions' | 'search' | 'imports' | 'finance' | 'integrations' | 'notifications' | 'system' | 'retailer-setup' | 'account'

const home: Record<Role, Page> = { admin: 'overview', retailer: 'overview', driver: 'driver', warehouse: 'warehouse', finance: 'finance' }

function LanguageButton({ toggle }: { toggle: () => void }) {
  const { lang, t } = useLanguage()
  return <button className="button outline compact language" onClick={toggle} aria-label={t('Switch to French', 'Passer à l’anglais')}>
    <Globe2 size={16} />{lang === 'en' ? 'FR' : 'EN'}</button>
}

function Login({ demo, toggle, signedIn }: { demo: boolean; toggle: () => void; signedIn: (account: Account) => void }) {
  const { t, label } = useLanguage()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const [invitation, setInvitation] = useState(() => location.pathname === '/invite' ? location.hash.slice(1) : '')
  const [redeemed, setRedeemed] = useState(false)
  const [challenge,setChallenge]=useState<LoginChallenge>()
  useEffect(() => {
    if (invitation) history.replaceState(null, '', '/invite')
  }, [invitation])
  async function signIn(email: string, password?: string) {
    if (busy) return
    setBusy(true); setError(undefined)
    try {
      const result=await api<Account|LoginChallenge>(password===undefined?'/demo/login':'/login','POST',{email,password})
      if ('challenge' in result) { setChallenge(result);setPassword('') }
      else signedIn(result)
    }
    catch (error) { setError(error) } finally { setBusy(false) }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!invitation) { await signIn(email, password); return }
    setBusy(true); setError(undefined)
    try {
      await api('/invitations/redeem', 'POST', { token: invitation, password })
      setInvitation(''); setPassword(''); setRedeemed(true); history.replaceState(null, '', '/')
    } catch (error) { setError(error) } finally { setBusy(false) }
  }
  return <div className="login-layout">
    <section className="login-content"><header className="login-top"><Brand /><LanguageButton toggle={toggle} /></header>
      <div className="login-card">
        {challenge ? <AdminVerification flow={challenge} accept={signedIn} back={()=>setChallenge(undefined)}/> : <>
        <h1>{invitation ? t('Set your password', 'Créez votre mot de passe') : t('Sign in', 'Connexion')}</h1>
        <p>{invitation ? t('This invitation links your account to its assigned role.', 'Cette invitation lie votre compte au rôle attribué.') :
          t('Open your Delivery OS workspace.', 'Ouvrez votre espace Delivery OS.')}</p>
        <form className="section-form" onSubmit={submit}>
          {!invitation && <label className="field">{t('Email address', 'Adresse courriel')}<input autoComplete="username" type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>}
          <label className="field">{t('Password', 'Mot de passe')}<input type="password" autoComplete={invitation ? 'new-password' : 'current-password'} value={password}
            minLength={invitation ? 12 : undefined} maxLength={128} onChange={e => setPassword(e.target.value)} required /></label>
          {invitation && <p className="field-help">{t('Use at least 12 characters.', 'Utilisez au moins 12 caractères.')}</p>}
          {redeemed && <Success>{t('Account created. Sign in with the email on your invitation.', 'Compte créé. Connectez-vous avec le courriel de votre invitation.')}</Success>}
          <ErrorNote error={error} />
          <button className="button primary full large-action" disabled={busy}>{busy ? t('Please wait…', 'Veuillez patienter…') :
            invitation ? t('Activate account', 'Activer le compte') : t('Sign in', 'Se connecter')}<ArrowRight size={18}/></button>
        </form>
        {!invitation && <div className="login-links"><a className="text-button" href="/reset">{t('Forgot password?','Mot de passe oublié?')}</a>
          <a className="text-button" href="/business">{t('Business website','Site commercial')}</a></div>}
        {demo && !invitation && <section className="demo-accounts">
          <h2>{t('Demo accounts', 'Comptes de démonstration')}</h2>
          <div className="demo-grid">{demoAccounts.map(item => <button key={item.email} className="demo-user" disabled={busy}
            onClick={() => void signIn(item.email)}>
            <span><strong>{item.email.startsWith('camille') ? 'Maison Nordique' : item.email.startsWith('jordan') ? 'Atelier Relais' : label(item.role)}</strong>
              <small>{item.name}</small></span><ArrowRight size={16} />
          </button>)}</div>
        </section>}
        </>}
      </div>
    </section>
    <aside className="login-visual"><div className="login-visual-grid" aria-hidden="true">
      <div className="visual-route"><span><MapPin /></span><i /><span><Truck /></span><i /><span><PackageCheck /></span></div>
    </div><div className="login-visual-copy"><h2>{t('Local delivery operations', 'Opérations de livraison locale')}</h2><p>{t('Orders, dispatch, and package tracking in one workspace.', 'Commandes, répartition et suivi des colis au même endroit.')}</p></div></aside>
  </div>
}

function Workspace({ account, demo, toggle, signedOut }: { account: Account; demo: boolean; toggle: () => void; signedOut: () => void }) {
  const { t, label } = useLanguage()
  const [page, setPage] = useState<Page>(home[account.role])
  const [orderId, setOrderId] = useState('')
  const [editing, setEditing] = useState<OrderDetail>()
  const [justCreated, setJustCreated] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState<unknown>()
  const [online, setOnline] = useState(navigator.onLine)
  const [moreOpen, setMoreOpen] = useState(false)
  const navigation = account.role === 'admin' ? [
    { page: 'overview', name: t('Overview', 'Aperçu'), icon: LayoutDashboard },
    { page: 'orders', name: t('Deliveries', 'Livraisons'), icon: ClipboardList },
    { page: 'dispatch', name: t('Dispatch', 'Répartition'), icon: Truck },
    { page: 'warehouse', name: t('Warehouse', 'Entrepôt'), icon: Box },
    { page: 'finance', name: t('Finance', 'Finances'), icon: Receipt },
    { page: 'returns', name: t('Returns', 'Retours'), icon: RotateCcw, secondary: true },
    { page: 'exceptions', name: t('Exceptions', 'Exceptions'), icon: AlertCircle, secondary: true },
    { page: 'search', name: t('Search', 'Recherche'), icon: Search, secondary: true },
    { page: 'imports', name: t('Import', 'Importer'), icon: FileSpreadsheet, secondary: true },
    { page: 'pricing', name: t('Pricing', 'Tarifs'), icon: Tag, secondary: true },
    { page: 'integrations', name: t('Integrations', 'Intégrations'), icon: Webhook, secondary: true },
    { page: 'notifications', name: t('Notifications', 'Notifications'), icon: Bell, secondary: true },
    { page: 'access', name: t('Access', 'Accès'), icon: ShieldCheck, secondary: true },
    { page: 'system', name: t('System settings', 'Paramètres système'), icon: Settings2, secondary: true },
  ] as const : account.role === 'retailer' ? [
    { page: 'overview', name: t('Overview', 'Aperçu'), icon: LayoutDashboard },
    { page: 'orders', name: t('Deliveries', 'Livraisons'), icon: ClipboardList },
    { page: 'new', name: t('New delivery', 'Nouvelle livraison'), icon: Plus },
    { page: 'imports', name: t('Import', 'Importer'), icon: FileSpreadsheet },
    { page: 'returns', name: t('Returns', 'Retours'), icon: RotateCcw },
    { page: 'finance', name: t('Invoices', 'Factures'), icon: Receipt, secondary: true },
    { page: 'integrations', name: t('Integrations', 'Intégrations'), icon: Webhook, secondary: true },
    { page: 'notifications', name: t('Notifications', 'Notifications'), icon: Bell, secondary: true },
    { page: 'retailer-setup', name: t('Retailer setup', 'Configuration détaillant'), icon: Settings2, secondary: true },
  ] as const : account.role === 'driver' ? [
    { page: 'driver', name: t('My routes', 'Mes tournées'), icon: Truck },
    { page: 'scan', name: t('Scan', 'Scanner'), icon: ScanLine },
    { page: 'account', name: t('My account','Mon compte'), icon: UserRound },
  ] as const : account.role === 'finance' ? [{ page: 'finance', name: t('Finance', 'Finances'), icon: Receipt },
    { page:'account',name:t('My account','Mon compte'),icon:UserRound }] as const :
    [{ page: 'warehouse', name: t('Warehouse', 'Entrepôt'), icon: Box },
    { page: 'returns', name: t('Returns', 'Retours'), icon: RotateCcw },
    { page:'account',name:t('My account','Mon compte'),icon:UserRound }] as const
  const change = () => setRefresh(value => value + 1)
  const navigate = (destination: Page) => {
    setJustCreated(false); setPage(destination); setMoreOpen(false)
    window.scrollTo(0, 0)
  }
  const getOrder = (id: string) => { setOrderId(id); navigate('detail') }
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update); window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  useEffect(() => {
    if (account.role !== 'retailer' && account.role !== 'admin' || !('EventSource' in window)) return
    const events = new EventSource('/api/orders/events?account=' + account.id)
    const update = () => setRefresh(value => value + 1)
    events.addEventListener('orders', update)
    return () => { events.close() }
  }, [account.id, account.role])
  async function logout() {
    try {
      await api('/logout', 'POST')
      if (account.role === 'driver') await clearDriverData(account.id).catch(() => undefined)
      signedOut()
    } catch (error) {
      if (account.role === 'driver' && error instanceof RequestError && error.code === 'connection') {
        sessionStorage.setItem('delivery-sign-out-pending', '1')
        await clearDriverData(account.id).catch(() => undefined)
        signedOut()
      } else setError(error)
    }
  }
  const selection = ['detail', 'edit'].includes(page) ? 'orders' : page
  let content: ReactNode
  switch (page) {
    case 'overview': case 'orders':
      content = <><Orders key={page} account={account} list={page === 'orders'} refresh={refresh} openOrder={getOrder}
        create={() => navigate('new')} seeAll={() => navigate('orders')} dispatch={() => navigate('dispatch')} />
        {page === 'overview' && account.role === 'admin' && <LiveTrucks/>}</>
      break
    case 'new': case 'edit':
      content = <OrderForm key={page} account={account} order={page === 'edit' ? editing : undefined}
        back={() => navigate(page === 'edit' ? 'detail' : 'orders')} saved={(id, created) => { getOrder(id); setJustCreated(created); change() }} />
      break
    case 'detail':
      content = <OrderView key={orderId} id={orderId} account={account} refresh={refresh} justCreated={justCreated} changed={change} open={getOrder}
        back={() => navigate('orders')} edit={order => { setEditing(order); navigate('edit') }} />
      break
    case 'dispatch': content = <Dispatch refresh={refresh} change={change} openOrder={getOrder} />; break
    case 'pricing': content = <Pricing />; break
    case 'access': content = <Access account={account} />; break
    case 'driver': case 'scan': content = <Driver accountId={account.id} scan={page === 'scan'} refresh={refresh} change={change} goScan={() => navigate('scan')} />; break
    case 'warehouse': content = <Warehouse admin={account.role === 'admin'} refresh={refresh} changed={change}/>; break
    case 'returns': content = <Returns admin={account.role === 'admin'} refresh={refresh} changed={change} open={account.role === 'warehouse' ? undefined : getOrder}/>; break
    case 'exceptions': content = <Exceptions refresh={refresh} changed={change} open={getOrder}/>; break
    case 'search': content = <GlobalSearch open={getOrder}/>; break
    case 'imports': content = <Imports admin={account.role === 'admin'} refresh={refresh} changed={change} open={getOrder}/>; break
    case 'finance': content = <Finance account={account}/>; break
    case 'integrations': content = <Integrations account={account}/>; break
    case 'notifications': content = <Suspense fallback={<Busy/>}><Notifications account={account} openOrder={getOrder} demo={demo}/></Suspense>; break
    case 'system': {
      const shortcuts = [
        { label:t('Retailer pricing and promotions','Tarifs et promotions détaillants'),open:()=>navigate('pricing') },
        { label:t('Taxes, payment terms and profitability','Taxes, paiement et rentabilité'),open:()=>navigate('finance') },
        { label:t('Delivery zones and truck capacities','Zones et capacités des camions'),open:()=>navigate('dispatch') },
        { label:t('Warehouse locations','Emplacements d’entrepôt'),open:()=>navigate('warehouse') },
        { label:t('Notification templates','Modèles de notification'),open:()=>navigate('notifications') },
        { label:t('Employee permissions','Autorisations du personnel'),open:()=>navigate('access') },
      ]
      content=<Suspense fallback={<Busy/>}><SystemSettings shortcuts={shortcuts}/></Suspense>;break
    }
    case 'retailer-setup': content=<Suspense fallback={<Busy/>}><RetailerSetup create={()=>navigate('new')} imports={()=>navigate('imports')}
      orders={()=>navigate('orders')}/></Suspense>;break
    case 'account': content=<AccountSessions/>;break
  }
  return <div className="workspace">
    <a className="skip" href="#main">{t('Skip to content', 'Aller au contenu')}</a>
    <aside className="sidebar"><button className="brand-button" onClick={() => navigate(home[account.role])}><Brand /></button>
      <div className="workspace-label"><span className="workspace-icon"><Box size={17} /></span><div><strong>{account.organization ?? t('Delivery workspace', 'Espace livraison')}</strong><span>{label(account.role)}</span></div></div>
      <nav aria-label={t('Workspace navigation', 'Navigation de l’espace')}>{navigation.map(item =>
        <button className={[item.page === selection && 'nav-active', 'secondary' in item && 'nav-secondary'].filter(Boolean).join(' ')}
          aria-current={item.page === selection ? 'page' : undefined} key={item.page}
          onClick={() => navigate(item.page)}><item.icon size={19} /> <span>{item.name}</span></button>)}
        {navigation.some(item => 'secondary' in item) && <><button className="nav-more" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><Ellipsis size={19}/>{t('More', 'Plus')}</button>
          {moreOpen && <div className="nav-more-panel">{navigation.filter(item => 'secondary' in item).map(item =>
            <button key={item.page} onClick={() => navigate(item.page)}><item.icon size={18}/>{item.name}</button>)}</div>}</>}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-profile"><div className="avatar">{account.name.split(' ').slice(0, 2).map(part => part[0]).join('')}</div><div><strong>{account.name}</strong><span>{label(account.role)}</span></div></div>
        <button className="text-button sign-out" onClick={() => void logout()}><LogOut size={17} />{t('Sign out', 'Se déconnecter')}</button>
      </div>
    </aside>
    <div className="main-column">
      <header className="topbar"><div className="desktop-crumb">{t('Workspace', 'Espace de travail')} <span>/</span> <strong>{navigation.find(item => item.page === selection)?.name ?? t('Deliveries', 'Livraisons')}</strong></div>
        <div className="mobile-brand"><Brand /></div><div className="topbar-tools">{demo && <span className="demo-pill"><span className="dot" />{t('Demo mode', 'Mode démo')}</span>}<LanguageButton toggle={toggle} />
          <button className="icon-button mobile-logout" onClick={() => void logout()} aria-label={t('Sign out', 'Se déconnecter')}><LogOut size={18} /></button></div>
      </header>
      <main className="content" id="main">
        {!online && <div className="notice error" role="status"><WifiOff size={17} />{account.role === 'driver' ?
          t('Offline. Reconnect to verify queued scans, delivery proof and reports.', 'Hors ligne. Reconnectez-vous pour vérifier les scans, preuves et signalements en attente.') :
          t('Offline. Reconnect before saving.', 'Hors ligne. Reconnectez-vous avant d’enregistrer.')}</div>}
        <ErrorNote error={error} />{content}
      </main>
    </div>
  </div>
}

export function App() {
  const tracking = location.pathname === '/track'
  const marketing = /^\/business(?:\/|$)/.test(location.pathname)
  const reset = location.pathname === '/reset'
  const privateWorkspace = !(tracking || marketing || reset)
  const [lang, setLang] = useState<Language>(() => localStorage.getItem('delivery-lang') === 'fr' ? 'fr' : 'en')
  const [session, setSession] = useState<Account | null | undefined>(undefined)
  const [error, setError] = useState<unknown>()
  const [configRefresh, refreshConfig] = useState(0)
  const [brandRefresh,refreshBrand]=useState(0)
  const { data: config } = useData<{ demo: boolean }>(privateWorkspace ? '/config' : null, configRefresh)
  const { data: publicData }=useData<PublicLaunch>('/public/profile',brandRefresh+configRefresh)
  const signedIn = (account: Account) => {
    const saved = resumeDriver()
    if (saved && saved.id !== account.id) void clearDriverData(saved.id).catch(() => undefined)
    sessionStorage.removeItem('delivery-sign-out-pending')
    bindRequestAccount(account.id); setError(undefined); setSession(account)
  }
  useEffect(() => {
    if (!privateWorkspace) return
    let active = true
    async function restore() {
      try {
        if (sessionStorage.getItem('delivery-sign-out-pending')) {
          await api('/logout', 'POST')
          sessionStorage.removeItem('delivery-sign-out-pending')
        }
        const account = await api<Account>('/session')
        if (active) signedIn(account)
      } catch (error) {
        if (!active) return
        if (error instanceof RequestError && error.code === 'connection') {
          const saved = resumeDriver()
          if (saved && !sessionStorage.getItem('delivery-sign-out-pending')) {
            bindRequestAccount(saved.id); setSession(saved); return
          }
        }
        const saved = resumeDriver()
        if (saved) void clearDriverData(saved.id).catch(() => undefined)
        if (!(error instanceof RequestError && error.code === 'sign_in_required')) setError(error)
        bindRequestAccount(null); setSession(null)
      }
    }
    void restore()
    const reconnect = () => { refreshConfig(value => value + 1); void restore() }
    window.addEventListener('online', reconnect)
    return () => { active = false; window.removeEventListener('online', reconnect) }
  }, [privateWorkspace])
  useEffect(()=>{
    const update=()=>refreshBrand(value=>value+1)
    window.addEventListener('delivery-brand-changed',update)
    return ()=>window.removeEventListener('delivery-brand-changed',update)
  },[])
  useEffect(() => { document.documentElement.lang = lang; localStorage.setItem('delivery-lang', lang) }, [lang])
  const toggle = () => setLang(lang === 'en' ? 'fr' : 'en')
  return <LanguageContext.Provider value={lang}><BusinessContext.Provider value={publicData ?? {}}>
    {marketing ? <Suspense fallback={<Busy/>}><Marketing data={publicData} toggle={toggle}/></Suspense> :
      reset ? <PasswordReset toggle={toggle}/> : tracking ? <Tracking toggle={toggle}/> : session === undefined ? <Busy /> : session ?
      <Workspace key={session.id} account={session} demo={Boolean(config?.demo)} toggle={toggle} signedOut={() => { bindRequestAccount(null); setSession(null) }} /> :
      <><ErrorNote error={error} /><Login demo={Boolean(config?.demo)} signedIn={signedIn} toggle={toggle} /></>}
  </BusinessContext.Provider></LanguageContext.Provider>
}
