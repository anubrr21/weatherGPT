import { Capacitor } from '@capacitor/core'
import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import Intro from './components/Intro.tsx'
import { setUiLanguage } from './lib/i18n.ts'
import { watchInstall } from './lib/install.ts'

watchInstall()

const PhoneSim = lazy(() => import('./phone/PhoneSim.tsx'))
const simulator = window.location.pathname.replace(/\/+$/, '') === '/phone'

const chosen = () => {
  try {
    return String(JSON.parse(localStorage.getItem('weathergpt:v1') ?? '{}').language ?? 'en')
  } catch {
    return 'en'
  }
}

if (!simulator) await Promise.race([setUiLanguage(chosen()), new Promise((done) => setTimeout(done, 1500))])

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {simulator ? (
      <Suspense fallback={null}>
        <PhoneSim />
      </Suspense>
    ) : (
      <>
        <App />
        <Intro />
      </>
    )}
  </StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD && !Capacitor.isNativePlatform()) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined))
}
