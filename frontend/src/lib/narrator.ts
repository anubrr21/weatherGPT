import { languageByCode } from './languages'
import { speak, stopSpeaking } from './voice'

const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='
const MUTED = 'weathergpt:tour-muted'

export type Clip = string

export interface Narration {
  onStart: () => void
  onProgress: (part: number) => void
  onEnd: () => void
  onFail: () => void
}

let player: HTMLAudioElement | null = null
let turn = 0
let live = false
let frame = 0

const audio = () => (player ??= new Audio())

const address = (code: string, clip: Clip) => `/tour/${code}/${clip}.mp3`

export function readMuted() {
  try {
    return localStorage.getItem(MUTED) === '1'
  } catch {
    return false
  }
}

export function writeMuted(muted: boolean) {
  try {
    localStorage.setItem(MUTED, muted ? '1' : '0')
  } catch {
    return
  }
}

export function primeNarrator() {
  const el = audio()
  if (!el.paused) return
  el.src = SILENCE
  el.play().catch(() => undefined)
}

export function fetchAhead(code: string, clip: Clip) {
  fetch(address(code, clip)).catch(() => undefined)
}

export function stopNarration() {
  turn += 1
  cancelAnimationFrame(frame)
  if (live) stopSpeaking()
  live = false
  if (player) {
    player.onended = null
    player.onerror = null
    player.pause()
  }
}

export function narrate(code: string, clip: Clip, words: string, neural: boolean, cb: Narration) {
  stopSpeaking()
  stopNarration()
  const mine = turn
  const el = audio()
  let backup = false

  const fallback = () => {
    if (backup || mine !== turn) return
    backup = true
    cancelAnimationFrame(frame)
    live = true
    let failed = false
    let begun = false
    const lang = languageByCode(code)
    void speak(words, lang.speech, lang.code, neural, {
      onStart: () => {
        begun = true
        if (mine === turn) cb.onStart()
      },
      onEnd: () => {
        if (mine !== turn || failed || !begun) return
        live = false
        cb.onEnd()
      },
      onError: () => {
        failed = true
        if (mine === turn) cb.onFail()
      },
    })
  }

  const watch = () => {
    if (mine !== turn) return
    if (el.duration > 0 && Number.isFinite(el.duration)) cb.onProgress(el.currentTime / el.duration)
    frame = requestAnimationFrame(watch)
  }

  el.onerror = fallback
  el.onended = () => {
    if (mine !== turn) return
    cancelAnimationFrame(frame)
    cb.onProgress(1)
    cb.onEnd()
  }
  el.src = address(code, clip)
  el.play()
    .then(() => {
      if (mine !== turn) return
      cb.onStart()
      watch()
    })
    .catch((error: Error) => {
      if (mine !== turn) return
      if (error.name === 'NotAllowedError') cb.onFail()
      else fallback()
    })
}
