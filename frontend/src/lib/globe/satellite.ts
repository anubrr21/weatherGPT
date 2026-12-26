import type { Box, CloudFrame } from './engine'

const WMS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.1.1&SRS=EPSG:4326&STYLES=&FORMAT=image/jpeg'
const TIMES = 'https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0'
const CLOUDS = 'Himawari_AHI_Band13_Clean_Infrared'
const WORLD = 'VIIRS_NOAA20_CorrectedReflectance_TrueColor'

export const CLOUD_BOX: Box = [58, -15, 138, 45]

const iso = (time: number) => new Date(time).toISOString().replace(/\.\d+Z$/, 'Z')

export function latestSlot(domain: string): number | null {
  const parts = domain.split(',').filter(Boolean)
  const last = parts[parts.length - 1]?.split('/')
  const time = last ? Date.parse(last[1] ?? last[0]) : NaN
  return Number.isFinite(time) ? time : null
}

export async function newestCloudTime(now = Date.now()): Promise<number> {
  const response = await fetch(`${TIMES}/${CLOUDS}/default/2km/all/${iso(now - 6 * 3600000)}--${iso(now)}.xml`)
  if (!response.ok) throw new Error(`satellite times ${response.status}`)
  const time = latestSlot(/<Domain>(.*?)<\/Domain>/.exec(await response.text())?.[1] ?? '')
  if (!time) throw new Error('no recent satellite picture')
  return time
}

async function read(url: string, width: number, height: number) {
  const response = await fetch(url)
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error(`satellite picture ${response.status}`)
  const image = await createImageBitmap(await response.blob())
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('no canvas')
  ctx.drawImage(image, 0, 0, width, height)
  image.close()
  return ctx.getImageData(0, 0, width, height).data
}

const soft = (low: number, high: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - low) / (high - low)))
  return t * t * (3 - 2 * t)
}

export function cloudiness(r: number, g: number, b: number) {
  const high = Math.max(r, g, b)
  const low = Math.min(r, g, b)
  if (high - low < 38) return soft(142, 205, (r + g + b) / 3) * 0.5
  if (r > 120 && r > b + 40) return g > 120 ? 0.92 : 1
  if (g > b + 30) return 0.84
  return g > 90 ? 0.56 + (1 - g / 255) * 0.16 : 0.74
}

export async function cloudsAt(time: number, lite: boolean): Promise<CloudFrame> {
  const width = lite ? 560 : 1040
  const height = Math.round((width * (CLOUD_BOX[3] - CLOUD_BOX[1])) / (CLOUD_BOX[2] - CLOUD_BOX[0]))
  const data = await read(`${WMS}&LAYERS=${CLOUDS}&BBOX=${CLOUD_BOX.join(',')}&WIDTH=${width}&HEIGHT=${height}&TIME=${iso(time)}`, width, height)
  const raw = new Float32Array(width * height)
  for (let i = 0; i < raw.length; i++) raw[i] = cloudiness(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])
  const pixels = new Uint8Array(raw.length)
  for (let y = 0; y < height; y++) {
    const up = Math.max(0, y - 1) * width
    const mid = y * width
    const down = Math.min(height - 1, y + 1) * width
    for (let x = 0; x < width; x++) {
      const l = Math.max(0, x - 1)
      const r = Math.min(width - 1, x + 1)
      const v = raw[mid + x] * 4 + (raw[mid + l] + raw[mid + r] + raw[up + x] + raw[down + x]) * 2 + raw[up + l] + raw[up + r] + raw[down + l] + raw[down + r]
      pixels[mid + x] = Math.round((v / 16) * 255)
    }
  }
  return { pixels, width, height }
}

const SLOT = 600000

export async function newestClouds(lite: boolean): Promise<{ time: number; frame: CloudFrame }> {
  let time = await newestCloudTime()
  for (let tries = 0; tries < 5; tries++, time -= SLOT) {
    const frame = await cloudsAt(time, lite).catch(() => null)
    if (frame && hasPicture(frame)) return { time, frame }
  }
  throw new Error('no recent satellite picture')
}

export function hasPicture({ pixels }: CloudFrame) {
  let seen = 0
  for (let i = 0; i < pixels.length; i += 7) if (pixels[i] > 20) seen++
  return seen > pixels.length / 7 / 50
}

export async function worldClouds(lite: boolean, now = Date.now()): Promise<CloudFrame> {
  const width = lite ? 720 : 1440
  const height = width / 2
  const day = iso(now - 30 * 3600000).slice(0, 10)
  const data = await read(`${WMS}&LAYERS=${WORLD}&BBOX=-180,-90,180,90&WIDTH=${width}&HEIGHT=${height}&TIME=${day}`, width, height)
  const pixels = new Uint8Array(width * height)
  for (let i = 0; i < pixels.length; i++) {
    const lat = 90 - (Math.floor(i / width) / height) * 180
    const r = data[i * 4]
    const g = data[i * 4 + 1]
    const b = data[i * 4 + 2]
    const spread = Math.max(r, g, b) - Math.min(r, g, b)
    pixels[i] = Math.round(soft(88, 215, Math.min(r, g, b)) * (1 - soft(28, 70, spread)) * (1 - soft(46, 60, lat)) * (1 - soft(62, 74, -lat)) * 215)
  }
  return { pixels, width, height }
}
