import { useSyncExternalStore } from 'react'

const KEY = 'weathergpt:sky-sound'
export const STRIKE = 'weathergpt:strike'

interface Mix {
  rain: number
  wind: number
}

let on = read()
const listeners = new Set<() => void>()
let context: AudioContext | null = null
let master: GainNode | null = null
let rainGain: GainNode | null = null
let rainTone: BiquadFilterNode | null = null
let windGain: GainNode | null = null
let noise: AudioBuffer | null = null
let sources: AudioScheduledSourceNode[] = []
let mix: Mix = { rain: 0, wind: 0 }
let preview = 0
let sleeper = 0

function read() {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    return false
  }
}

function makeNoise(ctx: AudioContext) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  const blend = ctx.sampleRate / 4
  let a = 0
  let b = 0
  let c = 0
  for (let i = 0; i < data.length; i++) {
    const white = Math.random() * 2 - 1
    a = 0.997 * a + white * 0.0296
    b = 0.985 * b + white * 0.0325
    c = 0.95 * c + white * 0.048
    data[i] = (a + b + c + white * 0.05) * 0.9
  }
  for (let i = 0; i < blend; i++) {
    const k = i / blend
    const end = data.length - blend + i
    data[end] = data[end] * Math.sqrt(1 - k) + data[i] * Math.sqrt(k)
  }
  return buffer
}

function start() {
  if (sources.length) return
  const ctx = (context ??= new AudioContext())
  noise ??= makeNoise(ctx)
  master = ctx.createGain()
  master.gain.value = 0.9
  master.connect(ctx.destination)

  const loopStart = 0.25
  const rain = ctx.createBufferSource()
  rain.buffer = noise
  rain.loop = true
  rain.loopStart = loopStart
  const thin = ctx.createBiquadFilter()
  thin.type = 'highpass'
  thin.frequency.value = 420
  rainTone = ctx.createBiquadFilter()
  rainTone.type = 'lowpass'
  rainTone.frequency.value = 5200
  rainGain = ctx.createGain()
  rainGain.gain.value = 0
  rain.connect(thin).connect(rainTone).connect(rainGain).connect(master)

  const wind = ctx.createBufferSource()
  wind.buffer = noise
  wind.loop = true
  wind.loopStart = loopStart
  wind.playbackRate.value = 0.55
  const howl = ctx.createBiquadFilter()
  howl.type = 'bandpass'
  howl.frequency.value = 330
  howl.Q.value = 0.9
  const sway = ctx.createOscillator()
  sway.frequency.value = 0.11
  const depth = ctx.createGain()
  depth.gain.value = 150
  sway.connect(depth).connect(howl.frequency)
  windGain = ctx.createGain()
  windGain.gain.value = 0
  wind.connect(howl).connect(windGain).connect(master)

  rain.start()
  wind.start(0, 1.3)
  sway.start()
  sources = [rain, wind, sway]
}

function stop() {
  sources.forEach((s) => s.stop())
  sources = []
  master?.disconnect()
  master = rainGain = windGain = null
  rainTone = null
}

function apply() {
  clearTimeout(sleeper)
  const { rain, wind } = mix
  const wanted = on && document.visibilityState === 'visible' && (rain > 0 || wind > 0)
  if (!wanted) {
    if (!context || !sources.length) return
    rainGain?.gain.setTargetAtTime(0, context.currentTime, 0.35)
    windGain?.gain.setTargetAtTime(0, context.currentTime, 0.35)
    sleeper = window.setTimeout(() => {
      stop()
      void context?.suspend()
    }, 1600)
    return
  }
  start()
  void context!.resume().catch(() => undefined)
  const now = context!.currentTime
  rainGain!.gain.setTargetAtTime(rain * 0.42, now, 0.6)
  rainTone!.frequency.setTargetAtTime(3200 + rain * 4200, now, 0.6)
  windGain!.gain.setTargetAtTime(wind * 0.5, now, 0.8)
}

export function setAmbience(next: Mix) {
  if (next.rain === mix.rain && next.wind === mix.wind) return
  mix = next
  if (!preview) apply()
}

export function strike(near: number) {
  if (!on || document.visibilityState !== 'visible') return
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([Math.round(30 + near * 50), 70, 25])
  thunder(near)
}

function thunder(near: number) {
  if (!context || context.state !== 'running' || !noise) return
  const at = context.currentTime + 0.25 + (1 - near) * 1.6
  const length = 2.6 + (1 - near) * 1.4
  const source = context.createBufferSource()
  source.buffer = noise
  source.loop = true
  source.playbackRate.value = 0.32 + near * 0.16
  const low = context.createBiquadFilter()
  low.type = 'lowpass'
  low.frequency.setValueAtTime(300 + near * 900, at)
  low.frequency.exponentialRampToValueAtTime(70, at + length)
  const gain = context.createGain()
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(0.5 + near * 0.4, at + 0.06)
  gain.gain.linearRampToValueAtTime(0.22, at + 0.35)
  gain.gain.linearRampToValueAtTime(0.42, at + 0.7)
  gain.gain.exponentialRampToValueAtTime(0.001, at + length)
  source.connect(low).connect(gain).connect(context.destination)
  source.start(at, Math.random() * 2)
  source.stop(at + length + 0.1)
}

export function setSkySound(next: boolean) {
  on = next
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off')
  } catch {
    on = next
  }
  listeners.forEach((l) => l())
  clearTimeout(preview)
  preview = 0
  if (next && mix.rain === 0 && mix.wind === 0) {
    const real = () => {
      preview = 0
      apply()
    }
    const saved = mix
    mix = { rain: 0.6, wind: 0.15 }
    apply()
    mix = saved
    preview = window.setTimeout(real, 3500)
  } else apply()
}

export const useSkySound = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => on,
  )

document.addEventListener('visibilitychange', () => !preview && apply())
document.addEventListener('pointerdown', () => on && context?.state !== 'running' && apply(), { passive: true })
