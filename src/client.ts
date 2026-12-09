import { useEffect, useState } from 'react'
import type { Language } from '../shared/domain.ts'

export class RequestError extends Error {
  code: string
  fields: string[]
  constructor(code: string, fields: string[] = []) {
    super(code)
    this.code = code
    this.fields = fields
  }
}

export async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api' + path, {
      method, credentials: 'same-origin',
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data ?? {}) }),
    })
  } catch {
    throw new RequestError('connection')
  }
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new RequestError(result.code ?? 'server_error', result.fields)
  return result as T
}

export function useData<T>(path: string | null, refresh = 0, pollMs = 0) {
  const [response, setResponse] = useState<{ path: string; data: T }>()
  const [error, setError] = useState<unknown>()
  const [loading, setLoading] = useState(Boolean(path))
  useEffect(() => {
    let active = true
    let inFlight = false
    if (!path) {
      setResponse(undefined)
      setError(undefined)
      setLoading(false)
      return
    }
    const endpoint = path
    setLoading(true)
    setError(undefined)
    async function load() {
      if (inFlight) return
      inFlight = true
      try {
        const result = await api<T>(endpoint)
        if (active) { setResponse({ path: endpoint, data: result }); setError(undefined) }
      } catch (error) {
        if (active) setError(error)
      } finally {
        inFlight = false
        if (active) setLoading(false)
      }
    }
    void load()
    const timer = pollMs ? window.setInterval(load, pollMs) : undefined
    return () => { active = false; window.clearInterval(timer) }
  }, [path, refresh, pollMs])
  return { data: response?.path === path ? response.data : undefined, error, loading }
}

export const money = (cents: number, lang: Language) =>
  new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', { style: 'currency', currency: 'CAD' }).format(cents / 100)

export function displayDate(date: string, lang: Language, time = false) {
  const value = date.length === 10 ? date + 'T12:00:00-05:00' : date
  return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: 'America/Toronto',
    dateStyle: 'medium', ...(time ? { timeStyle: 'short' } : {}) }).format(new Date(value))
}
