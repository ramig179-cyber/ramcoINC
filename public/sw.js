/* global self, fetch, Response */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Delivery OS</title><main><h1>Delivery OS</h1><p>You are offline. Reconnect and reload.</p><p>Vous êtes hors ligne. Reconnectez-vous et rechargez la page.</p></main>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )))
})
