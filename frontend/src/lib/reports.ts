import { useCallback, useEffect, useState } from 'react'
import { clientId } from './live'

const BASE = import.meta.env.VITE_API_BASE ?? ''
const POLL = 90000
export const OPEN_REPORT = 'weathergpt:sky-open'
export const SKY_CHANGED = 'weathergpt:sky'

export type SkyKind = 'drizzle' | 'rain' | 'heavy' | 'thunder' | 'hail' | 'flood' | 'fog' | 'wind' | 'clear'
export type Standing = 'new' | 'likely' | 'confirmed' | 'doubtful' | 'doubted'

export interface SkyReport {
  id: number
  kind: SkyKind
  lat: number
  lon: number
  place: string | null
  at: string
  until: string
  yes: number
  no: number
  standing: Standing
  mine: boolean
  voted: boolean | null
}

export const KINDS: { kind: SkyKind; label: string; says: string; asks: string; color: string }[] = [
  { kind: 'drizzle', label: 'Light rain', says: 'Light rain reported', asks: 'Is there light rain near you?', color: '#8fd3ff' },
  { kind: 'rain', label: 'Rain', says: 'Rain reported', asks: 'Is it raining near you?', color: '#4aa8ff' },
  { kind: 'heavy', label: 'Heavy rain', says: 'Heavy rain reported', asks: 'Is it raining heavily near you?', color: '#5b6dff' },
  { kind: 'thunder', label: 'Thunder', says: 'Thunder reported', asks: 'Can you hear thunder near you?', color: '#ffd166' },
  { kind: 'hail', label: 'Hail', says: 'Hail reported', asks: 'Is hail falling near you?', color: '#d6ecff' },
  { kind: 'flood', label: 'Water on roads', says: 'Water on roads reported', asks: 'Is there water on the roads near you?', color: '#2bc4b6' },
  { kind: 'fog', label: 'Thick fog', says: 'Thick fog reported', asks: 'Is there thick fog near you?', color: '#b9c4d6' },
  { kind: 'wind', label: 'Strong wind', says: 'Strong wind reported', asks: 'Is the wind strong near you?', color: '#7fe3c4' },
  { kind: 'clear', label: 'Dry, no rain', says: 'Dry weather reported', asks: 'Is it dry near you?', color: '#ffb35c' },
]

export const kindOf = (kind: SkyKind) => KINDS.find((k) => k.kind === kind) ?? KINDS[1]

export const STANDINGS: Record<Standing, string> = {
  new: 'Not confirmed yet',
  likely: 'Matches the forecast',
  confirmed: 'Confirmed by people nearby',
  doubtful: 'Does not match the forecast yet',
  doubted: 'People nearby disagree',
}

export function distance(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

export const minutesSince = (iso: string, now = Date.now()) => Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000))

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))).detail
    throw new Error(typeof detail === 'string' ? detail : 'Could not reach WeatherGPT. Please try again.')
  }
  return response.json() as Promise<T>
}

export const reportApi = {
  list: () => call<{ reports: SkyReport[] }>(`/api/sky?client_id=${clientId()}`).then((r) => r.reports),
  add: (kind: SkyKind, lat: number, lon: number, place: string | null) => call<{ id: number }>('/api/sky', { client_id: clientId(), kind, lat, lon, place }),
  vote: (id: number, agrees: boolean, lat: number, lon: number) => call(`/api/sky/${id}/vote`, { client_id: clientId(), agrees, lat, lon }),
  remove: (id: number) => call(`/api/sky/${id}/remove`, { client_id: clientId() }),
}

export function useSkyReports(online: boolean) {
  const [reports, setReports] = useState<SkyReport[]>([])

  const refresh = useCallback(async () => {
    if (!online) return
    try {
      const next = await reportApi.list()
      if (Array.isArray(next)) setReports((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      return
    }
  }, [online])

  useEffect(() => {
    let soon = 0
    const later = () => {
      clearTimeout(soon)
      soon = window.setTimeout(refresh, 300 + Math.random() * 1200)
    }
    const visible = () => document.visibilityState === 'visible' && void refresh()
    void refresh()
    const id = window.setInterval(visible, POLL)
    window.addEventListener(SKY_CHANGED, later)
    document.addEventListener('visibilitychange', visible)
    return () => {
      clearInterval(id)
      clearTimeout(soon)
      window.removeEventListener(SKY_CHANGED, later)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refresh])

  return { reports, refresh }
}

export interface Group {
  top: SkyReport
  count: number
  lat: number
  lon: number
}

const WEIGHT: Record<SkyKind, number> = { flood: 9, hail: 8, thunder: 7, heavy: 6, rain: 5, wind: 4, fog: 3, drizzle: 2, clear: 1 }

export function grouped(reports: SkyReport[], cell: number): Group[] {
  const cells = new Map<string, SkyReport[]>()
  for (const r of reports) {
    const key = `${Math.floor(r.lat / cell)}:${Math.floor(r.lon / cell)}`
    cells.set(key, [...(cells.get(key) ?? []), r])
  }
  return [...cells.values()].map((all) => {
    const top = all.reduce((a, b) => (WEIGHT[b.kind] > WEIGHT[a.kind] ? b : a))
    return { top, count: all.length, lat: top.lat, lon: top.lon }
  })
}

const CLOUD = '<path class="sky-cloud" d="M10.5 22.5a6 6 0 0 1-.6-11.97 8.2 8.2 0 0 1 15.7 1.9 5.1 5.1 0 0 1-.7 10.07z"/>'
const drops = (xs: number[], cls = 'sky-drop') => xs.map((x, i) => `<path class="${cls}" style="animation-delay:${(i * 0.23).toFixed(2)}s" d="M${x} 24.5l-1.4 4.4"/>`).join('')

const ART: Record<SkyKind, string> = {
  drizzle: CLOUD + drops([13, 20]),
  rain: CLOUD + drops([11.5, 17, 22.5]),
  heavy: CLOUD + drops([10, 14, 18, 22, 26]),
  thunder: `${CLOUD}<path class="sky-bolt" d="M18.6 19.5l-4.4 6.4h3.6l-1.5 5.4 5.4-7.2h-3.7l2.2-4.6z"/>`,
  hail: CLOUD + [12, 18, 24].map((x, i) => `<circle class="sky-stone" style="animation-delay:${i * 0.25}s" cx="${x}" cy="26" r="1.9"/>`).join(''),
  flood: '<path class="sky-home" d="M9 18l9-7.5 9 7.5v6H9z"/><path class="sky-wave" d="M2 25q4-3 8 0t8 0 8 0 8 0"/><path class="sky-wave two" d="M2 30q4-3 8 0t8 0 8 0 8 0"/>',
  fog: '<path class="sky-mist" d="M6 12h20"/><path class="sky-mist two" d="M10 18h20"/><path class="sky-mist" d="M5 24h18"/><path class="sky-mist two" d="M12 30h16"/>',
  wind: '<path class="sky-gust" d="M4 14h17a4 4 0 1 0-4-4"/><path class="sky-gust two" d="M4 20h23a4 4 0 1 1-4 4"/><path class="sky-gust" d="M7 26h9"/>',
  clear: `<circle class="sky-sun" cx="18" cy="18" r="6"/><g class="sky-rays">${Array.from({ length: 8 }, (_, i) => `<path d="M18 6.5v-3" transform="rotate(${i * 45} 18 18)"/>`).join('')}</g>`,
}

export const skyArt = (kind: SkyKind) => `<svg class="sky-art ${kind}" viewBox="0 0 36 36" aria-hidden="true">${ART[kind] ?? ART.rain}</svg>`

export function pinHtml({ top, count }: Group) {
  const { color } = kindOf(top.kind)
  return `<span class="sky-pin ${top.standing}" style="--sky:${color}">${skyArt(top.kind)}${count > 1 ? `<em>${count}</em>` : ''}</span>`
}

export const openReport = (id: number) => window.dispatchEvent(new CustomEvent(OPEN_REPORT, { detail: id }))
