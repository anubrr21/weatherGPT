const SHELL = 'weathergpt-shell-v2'
const FONTS = 'weathergpt-fonts-v1'
const CONFIG = 'weathergpt-config'

const saveShell = async () => {
  const cache = await caches.open(SHELL)
  const page = await fetch('/', { cache: 'reload' })
  if (!page.ok) throw new Error('shell unavailable')
  const html = await page.clone().text()
  await cache.put('/index.html', page)
  const assets = [...new Set(html.match(/\/assets\/[^"'\s)]+/g) ?? [])]
  await cache.addAll([...assets, '/favicon.svg', '/icons/icon-192.png', '/icons/badge-96.png'])
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    saveShell()
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => ![SHELL, FONTS, CONFIG].includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

const cacheFirst = (request, bucket) =>
  caches.match(request).then(
    (hit) =>
      hit ||
      fetch(request).then((response) => {
        if (response.ok || response.type === 'opaque') {
          const copy = response.clone()
          caches.open(bucket).then((cache) => cache.put(request, copy))
        }
        return response
      }),
  )

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(request, FONTS))
    return
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) return
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(SHELL).then((cache) => cache.put('/index.html', copy))
          }
          return response
        })
        .catch(() => caches.match('/index.html')),
    )
    return
  }
  if (url.pathname.startsWith('/assets/')) event.respondWith(cacheFirst(request, SHELL))
})

const RAIN = ['rain_soon', 'storm', 'heavy_rain']

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data?.json() ?? {}
  } catch {
    data = { body: event.data?.text() }
  }
  const urgent = data.severity === 'Severe' || data.severity === 'Extreme'
  const actions = data.notice_id ? [{ action: 'ask', title: 'Ask WeatherGPT' }] : []
  if (RAIN.includes(data.kind)) actions.push({ action: 'radar', title: 'Radar' })
  event.waitUntil(
    self.registration
      .showNotification(data.title || 'WeatherGPT', {
        body: data.body || 'Open the app for the latest weather.',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        tag: data.notice_id ? `notice-${data.notice_id}` : 'weathergpt',
        renotify: true,
        requireInteraction: urgent,
        vibrate: urgent ? [300, 120, 300, 120, 300] : [180],
        timestamp: Date.now(),
        actions,
        data,
      })
      .then(() => (data.notice_id ? self.navigator.setAppBadge?.() : undefined))
      .catch(() => undefined),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = { ...event.notification.data, action: event.action || 'open' }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const target = windows.find((w) => w.visibilityState === 'visible') ?? windows[0]
      if (target) {
        await target.focus().catch(() => undefined)
        target.postMessage({ type: 'notice-tap', data })
        return
      }
      const query = new URLSearchParams()
      if (data.notice_id) {
        for (const key of ['notice_id', 'alert_id', 'kind', 'severity', 'title', 'body', 'place', 'lat', 'lon', 'action']) {
          if (data[key] !== undefined && data[key] !== null) query.set(key, String(data[key]))
        }
      }
      await self.clients.openWindow(query.size ? `/?${query}` : '/')
    })(),
  )
})

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const saved = await caches.open(CONFIG).then((cache) => cache.match('/push-config'))
      if (!saved) return
      const { api, client_id, key, platform } = await saved.json()
      const subscription = event.newSubscription ?? (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
      const { endpoint, keys } = subscription.toJSON()
      await fetch(`${api}/api/push/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id, endpoint, keys, platform }),
      })
    })(),
  )
})
