/* global self, fetch, caches, URL, Response */
const shell = 'delivery-os-shell-v5'
const offline = () => new Response(
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Delivery OS</title><main><h1>Delivery OS</h1><p>You are offline. Reconnect and reload.</p><p>Vous êtes hors ligne. Reconnectez-vous et rechargez la page.</p></main>',
  { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
)
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
async function prepare() {
  const cache = await caches.open(shell)
  const response = await fetch('/', { cache: 'no-cache', credentials: 'omit' })
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return
  const page = await response.clone().text()
  const assets = [...new Set([...page.matchAll(/["'](\/assets\/[\w.-]+\.(?:js|css))["']/g)].map(match => match[1]))]
  if (!assets.length) return
  await cache.addAll([...assets, '/icon.svg', '/manifest.webmanifest', '/apple-touch-icon.png'])
  await cache.put('/', response)
  for (const key of await caches.keys()) if (key.startsWith('delivery-os-shell-') && key !== shell) await caches.delete(key)
}
self.addEventListener('message', event => {
  if (event.data === 'prepare-offline-shell') event.waitUntil(prepare().catch(() => undefined))
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(async () => url.pathname === '/' ? (await caches.match('/')) ?? offline() : offline()))
  } else if (/^\/assets\/[\w.-]+\.(?:js|css)$/.test(url.pathname) || ['/icon.svg','/manifest.webmanifest','/apple-touch-icon.png'].includes(url.pathname)) {
    event.respondWith(fetch(event.request).then(async response => {
      if (response.ok) {
        const cached = response.clone()
        await caches.open(shell).then(cache => cache.put(event.request, cached)).catch(() => undefined)
      }
      return response
    }).catch(async () => (await caches.match(event.request)) ?? Response.error()))
  }
})
