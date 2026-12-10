import { useEffect, useRef, useState } from 'react'
import type { ScanMode } from '../shared/domain.ts'
import { api, RequestError } from './client.ts'

type QueuedScan = {
  operation_id: string; account: string; route: string; mode: ScanMode; code: string; created: number; error?: string;
}
let database: Promise<IDBDatabase> | undefined
function storage() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('delivery-os-scans', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('scans', { keyPath: 'operation_id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return database
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await storage()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('scans', mode)
    const request = action(tx.objectStore('scans'))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export function useScanQueue(account: string, changed: () => void) {
  const [entries, setEntries] = useState<QueuedScan[]>([])
  const [error, setError] = useState<unknown>()
  const notify = useRef(changed)
  notify.current = changed
  const working = useRef(false)
  async function load() {
    const all = await transaction('readonly', store => store.getAll() as IDBRequest<QueuedScan[]>)
    return all.filter(scan => scan.account === account).sort((a, b) => a.created - b.created)
  }
  async function add(route: string, mode: ScanMode, code: string, operationId: string) {
    const entry = { operation_id: operationId, account, route, mode, code, created: Date.now() }
    await transaction('readwrite', store => store.put(entry))
    setEntries(await load())
  }
  async function remove(id: string) {
    const scan = (await load()).find(entry => entry.operation_id === id && entry.error)
    if (!scan) return
    await transaction('readwrite', store => store.delete(id))
    setEntries(await load())
  }
  useEffect(() => {
    let active = true
    async function sync() {
      if (working.current) return
      working.current = true
      try {
        const scans = await load()
        if (active) setEntries(scans)
        if (!navigator.onLine) return
        for (const scan of scans.filter(entry => !entry.error)) {
          if (!active) break
          try {
            await api('/routes/' + scan.route + '/scan', 'POST', {
              code: scan.code, mode: scan.mode, operation_id: scan.operation_id, queue_actor: account,
            })
            await transaction('readwrite', store => store.delete(scan.operation_id))
            if (active) notify.current()
          } catch (error) {
            if (!(error instanceof RequestError) || [0, 401, 429].includes(error.status) || error.status >= 500) break
            await transaction('readwrite', store => store.put({ ...scan, error: error.code }))
          }
        }
        if (active) setEntries(await load())
      } catch {
        if (active) setError(new RequestError('queue_unavailable'))
      } finally { working.current = false }
    }
    void sync()
    const timer = window.setInterval(sync, 4_000)
    window.addEventListener('online', sync)
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('online', sync) }
    // The queue is isolated by account. Its notification callback stays current in the ref.
  }, [account])
  return { entries, error, add, remove }
}
