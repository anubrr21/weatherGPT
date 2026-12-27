import { Capacitor, registerPlugin } from '@capacitor/core'
import { tr } from './i18n'
import type { Place } from './types'

interface WidgetBridge {
  update(options: { place: string; lat: number; lon: number; api: string; lang: string; labels: Record<string, string> }): Promise<void>
  status(): Promise<{ placed: number; canAdd: boolean }>
  add(): Promise<{ asked: boolean }>
}

const bridge = registerPlugin<WidgetBridge>('WeatherWidget')

export const hasWidget = Capacitor.getPlatform() === 'android'

const labels = (): Record<string, string> => ({
  clear: tr('Clear sky'),
  partly: tr('Partly cloudy'),
  cloud: tr('Cloudy'),
  fog: tr('Fog'),
  drizzle: tr('Drizzle'),
  rain: tr('Rain'),
  storm: tr('Thunderstorm'),
  snow: tr('Snow'),
  feels: tr('Feels like'),
  updated: tr('Updated'),
  warning: tr('Official warning'),
  setup: tr('Tap to choose your place'),
  waiting: tr('Waiting for the internet'),
})

export function updateWidget(place: Place, lang: string) {
  const api = import.meta.env.VITE_API_BASE
  if (!hasWidget || !api) return
  bridge.update({ place: place.name, lat: place.lat, lon: place.lon, api, lang, labels: labels() }).catch(() => undefined)
}

export const widgetStatus = () => bridge.status().catch(() => ({ placed: 0, canAdd: false }))
export const addWidget = () => bridge.add().catch(() => ({ asked: false }))
