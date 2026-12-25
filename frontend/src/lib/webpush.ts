import { Capacitor } from '@capacitor/core'
import { device } from './install'
import { clientId } from './live'

const BASE = import.meta.env.VITE_API_BASE ?? ''
const CONFIG = 'weathergpt-config'

let active = false
let running: Promise<boolean> | null = null

export const webPushActive = () => active

export const webPushSupported = () => !Capacitor.isNativePlatform() && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

function toBytes(key: string) {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '='))
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0))
}

function sameKey(current: ArrayBuffer | null, wanted: Uint8Array) {
  if (!current) return false
  const bytes = new Uint8Array(current)
  return bytes.length === wanted.length && bytes.every((b, i) => b === wanted[i])
}

const workerReady = () =>
  Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('The app is still setting up. Try again in a moment.')), 15000))])

async function link(): Promise<boolean> {
  const registration = await workerReady()
  const response = await fetch(`${BASE}/api/push/key`)
  const { key } = (await response.json()) as { key: string | null }
  if (!response.ok || !key) throw new Error('Notifications are not available right now.')
  const wanted = toBytes(key)
  let subscription = await registration.pushManager.getSubscription()
  if (subscription && !sameKey(subscription.options.applicationServerKey, wanted)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted })
  const { endpoint, keys } = subscription.toJSON()
  const saved = await fetch(`${BASE}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId(), endpoint, keys, platform: device }),
  })
  if (!saved.ok) throw new Error('This browser could not be linked for notifications.')
  await caches
    .open(CONFIG)
    .then((cache) => cache.put('/push-config', new Response(JSON.stringify({ api: BASE, client_id: clientId(), key, platform: device }))))
    .catch(() => undefined)
  active = true
  return true
}

export function linkWebPush(): Promise<boolean> {
  if (!webPushSupported() || Notification.permission !== 'granted') return Promise.resolve(false)
  if (active) return Promise.resolve(true)
  running ??= link().finally(() => {
    running = null
  })
  return running
}

export function keepWebPush() {
  const delays = [5_000, 30_000, 120_000, 600_000]
  let timer = 0
  let stopped = false
  const attempt = (n: number) => {
    linkWebPush().catch(() => {
      if (!stopped && n < delays.length) timer = window.setTimeout(() => attempt(n + 1), delays[n])
    })
  }
  attempt(0)
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
