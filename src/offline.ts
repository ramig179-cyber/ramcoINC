import { useEffect, useRef, useState } from 'react'
import type { Account, Route, ScanMode } from '../shared/domain.ts'
import { api, RequestError } from './client.ts'

type QueuedAction = {
  operation_id: string; account: string; path: string; kind: 'scan' | 'attempt' | 'exception';
  body: Record<string, unknown>; created: number; error?: string;
}
type LegacyScan = { operation_id: string; account: string; route: string; mode: ScanMode; code: string; created: number; error?: string }
type Envelope = { id: string; expires: number; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
type Scope = { account: string; tab: string; key: string; expires: number }
const offlineKey = 'delivery-offline-driver'
const shift = 12 * 60 * 60_000
let database: Promise<IDBDatabase> | undefined
function storage() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('delivery-os-scans', 2)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('scans')) request.result.createObjectStore('scans', { keyPath: 'operation_id' })
      request.result.createObjectStore('sealed', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return database
}
async function transaction<T>(table: 'sealed' | 'scans', mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await storage()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(table, mode)
    const request = action(tx.objectStore(table))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}
function readScope(): Scope | undefined {
  try { return JSON.parse(sessionStorage.getItem(offlineKey) ?? 'null') ?? undefined } catch { return undefined }
}
async function deleteSealed(id: string) {
  await transaction('sealed', 'readwrite', store => store.delete(id))
}
export async function clearDriverData(account?: string) {
  const scope = readScope()
  if (scope && (!account || scope.account === account)) sessionStorage.removeItem(offlineKey)
  const records = await transaction('sealed', 'readonly', store => store.getAll() as IDBRequest<Envelope[]>)
  await Promise.all(records.filter(item => item.expires <= Date.now() || (!account || scope?.account === account) && item.id.startsWith(scope?.tab + ':'))
    .map(item => deleteSealed(item.id)))
  if (!account) return
  const old = await transaction('scans', 'readonly', store => store.getAll() as IDBRequest<LegacyScan[]>)
  await Promise.all(old.filter(item => item.account === account).map(item => transaction('scans', 'readwrite', store => store.delete(item.operation_id))))
}
async function scopeFor(account: string) {
  const saved = readScope()
  if (saved?.account === account && saved.expires > Date.now()) return saved
  if (saved) await clearDriverData(saved.account)
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const current: Scope = { account, tab: crypto.randomUUID(), key: btoa(String.fromCharCode(...bytes)), expires: Date.now() + shift }
  sessionStorage.setItem(offlineKey, JSON.stringify(current))
  return current
}
async function keyFor(scope: Scope) {
  return crypto.subtle.importKey('raw', Uint8Array.from(atob(scope.key), value => value.charCodeAt(0)), 'AES-GCM', false, ['encrypt','decrypt'])
}
async function save(scope: Scope, suffix: string, value: unknown) {
  const id = scope.tab + ':' + suffix
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await keyFor(scope)
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, key,
    new TextEncoder().encode(JSON.stringify(value)))
  if (readScope()?.tab !== scope.tab || scope.expires <= Date.now()) return
  await transaction('sealed', 'readwrite', store => store.put({ id, iv, data, expires: scope.expires } satisfies Envelope))
}
async function unwrap<T>(scope: Scope, item: Envelope): Promise<T | undefined> {
  if (item.expires <= Date.now() || scope.expires <= Date.now()) return
  try {
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: item.iv, additionalData: new TextEncoder().encode(item.id) },
      await keyFor(scope), item.data)
    return JSON.parse(new TextDecoder().decode(data)) as T
  } catch { return undefined }
}

export function resumeDriver(): Account | undefined {
  const scope = readScope()
  if (scope && scope.expires > Date.now()) return { id: scope.account, name: 'Driver', role: 'driver', active: true,
    email: '', organization: null, organization_id: null }
}
export async function savedRoutes(account: string) {
  const scope = readScope()
  if (scope?.account !== account) return []
  const item = await transaction('sealed', 'readonly', store => store.get(scope.tab + ':routes') as IDBRequest<Envelope | undefined>)
  return item ? (await unwrap<Route[]>(scope, item)) ?? [] : []
}
export async function cacheRoutes(account: string, routes: Route[]) {
  const scope = await scopeFor(account)
  const active = routes.filter(route => ['published','in_progress'].includes(route.status))
  if (!active.length) await deleteSealed(scope.tab + ':routes')
  else await save(scope, 'routes', active.map(route => ({ ...route, stops: route.stops
    .filter(stop => !['delivered','failed','partial'].includes(stop.status))
    .map(stop => ({ ...stop, email: '', phone: '' })) })))
}

export function useDriverQueue(account: string, changed: () => void) {
  const [entries, setEntries] = useState<QueuedAction[]>([])
  const [error, setError] = useState<unknown>()
  const notify = useRef(changed)
  notify.current = changed
  const working = useRef(false)
  async function load() {
    const scope = readScope()
    const old = await transaction('scans', 'readonly', store => store.getAll() as IDBRequest<LegacyScan[]>)
    const relevant = old.filter(entry => entry.account === account)
    if (relevant.length && (scope || navigator.onLine)) {
      const owner = scope?.account === account && scope.expires > Date.now() ? scope : navigator.onLine ? await scopeFor(account) : undefined
      if (owner) for (const old of relevant) {
        if (old.created + shift > Date.now()) await save(owner, old.operation_id, {
          operation_id: old.operation_id, account, path: '/routes/' + old.route + '/scan', kind: 'scan',
          body: { code: old.code, mode: old.mode, operation_id: old.operation_id, queue_actor: account },
          created: old.created, error: old.error,
        } satisfies QueuedAction)
        await transaction('scans', 'readwrite', store => store.delete(old.operation_id))
      }
    }
    const current = readScope()
    if (!current || current.account !== account) return []
    const all = await transaction('sealed', 'readonly', store => store.getAll() as IDBRequest<Envelope[]>)
    if (current.expires <= Date.now()) { await clearDriverData(account); return [] }
    await Promise.all(all.filter(item => item.expires <= Date.now()).map(item => deleteSealed(item.id)))
    const own = all.filter(item => item.id.startsWith(current.tab + ':') && !item.id.endsWith(':routes') && item.expires > Date.now())
    const decoded = await Promise.all(own.map(item => unwrap<QueuedAction>(current, item)))
    return decoded.filter(entry => entry?.account === account).filter(entry => entry !== undefined).sort((a,b) => a.created - b.created)
  }
  async function add(path: string, kind: QueuedAction['kind'], body: Record<string, unknown>) {
    const scope = readScope()
    if (scope?.account !== account || scope.expires <= Date.now()) throw new RequestError('queue_unavailable')
    const operation_id = String(body.operation_id)
    const queued = await load()
    if (queued.length >= 90) throw new RequestError('queue_full')
    await save(scope, operation_id, { account, operation_id, path, kind, body, created: Date.now() } satisfies QueuedAction)
    setEntries(await load())
  }
  async function remove(id: string) {
    const scope = readScope()
    if (scope?.account !== account) return
    const entry = (await load()).find(entry => entry.operation_id === id && entry.error)
    if (!entry) return
    await deleteSealed(scope.tab + ':' + id)
    setEntries(await load())
  }
  useEffect(() => {
    let active = true
    async function sync() {
      if (working.current) return
      working.current = true
      try {
        const queued = await load()
        if (active) setEntries(queued)
        const scope = readScope()
        if (!navigator.onLine || scope?.account !== account) return
        let changed = false
        for (const action of queued.filter(entry => !entry.error)) {
          if (!active || readScope()?.tab !== scope.tab) break
          try {
            await api(action.path, 'POST', action.body)
            await deleteSealed(scope.tab + ':' + action.operation_id)
            changed = true
          } catch (error) {
            if (!(error instanceof RequestError) || [0, 401, 429].includes(error.status) || error.status >= 500) break
            await save(scope, action.operation_id, { ...action, body: {}, error: error.code })
          }
        }
        if (active) {
          setEntries(await load())
          if (changed) notify.current()
        }
      } catch {
        if (active) setError(new RequestError('queue_unavailable'))
      } finally { working.current = false }
    }
    void sync()
    const timer = window.setInterval(sync, 4_000)
    window.addEventListener('online', sync)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('online', sync) }
  }, [account])
  return { entries, error, add, remove }
}
