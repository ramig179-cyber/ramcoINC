import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './style.css'

createRoot(document.getElementById('root')!).render(<App />)
if (import.meta.env.PROD && location.pathname==='/' && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js').then(async () => {
    const registration = await navigator.serviceWorker.ready
    registration.active?.postMessage('prepare-offline-shell')
  }).catch(() => undefined)
}
