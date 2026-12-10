import type { Point } from '../shared/automation.ts'

export type Leg = { km: number; minutes: number }
export type RoutingProvider = { mode: 'approximate' | 'road'; matrix(points: Point[]): Promise<(Leg | null)[][]> }
export function proximity(a: Point, b: Point) {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)))
}
export const localRouting: RoutingProvider = {
  mode: 'approximate',
  async matrix(points) {
    return points.map(a => points.map(b => {
      const km = proximity(a, b) * 1.25
      return { km, minutes: km * 60 / 35 }
    }))
  },
}
export function roadRouting(config: string): RoutingProvider {
  const endpoint = new URL(config)
  const privateLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (!(endpoint.protocol === 'https:' || (privateLoopback && endpoint.protocol === 'http:')) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Invalid ROUTING_OSRM_URL')
  return {
    mode: 'road',
    async matrix(points) {
      if (points.length < 2) return points.map(() => [{ km: 0, minutes: 0 }])
      const coordinates = points.map(point => point.lng.toFixed(5) + ',' + point.lat.toFixed(5)).join(';')
      const url = endpoint.href.replace(/\/$/, '') + '/table/v1/driving/' + coordinates + '?annotations=duration,distance'
      const response = await fetch(url, { signal: AbortSignal.timeout(4500), redirect: 'error' })
      if (!response.ok) throw new Error('No routing matrix')
      const { code, distances, durations } = await response.json()
      if (code !== 'Ok' || !Array.isArray(distances) || !Array.isArray(durations) || distances.length !== points.length ||
          durations.length !== points.length) throw new Error('Invalid routing matrix')
      return points.map((_, row) => points.map((_, column) => {
        const m = distances[row]?.[column]
        const sec = durations[row]?.[column]
        return Number.isFinite(m) && Number.isFinite(sec) && m >= 0 && sec >= 0 ? { km: m / 1000, minutes: sec / 60 } : null
      }))
    },
  }
}
