import { ArrowLeft, ArrowRight, BellRing, Check, CloudSun, Flag, Languages, Loader2, Map as MapIcon, MessageSquareText, Pause, Play, Sparkles, Volume2, VolumeX, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { LANGUAGES } from '../../lib/languages'
import { fetchAhead, narrate, primeNarrator, readMuted, stopNarration, writeMuted } from '../../lib/narrator'
import { ROLES } from '../../lib/profile'
import { ENGLISH, PARTS, STEPS, fillIn, firstOpening, readProgress, tourText, writeProgress, type PartId, type StepId, type TourStop, type TourText } from '../../lib/tour'
import type { Profile } from '../../lib/types'
import { LogoMark } from '../Logo'
import './tour.css'

type Screen = 'language' | 'welcome' | 'step' | 'end'

interface Props {
  language: string
  role: Profile['role']
  neural: boolean
  auto: boolean
  backRef: { current: (() => boolean) | null }
  onLanguage: (code: string) => void
  onRole: (role: Profile['role']) => void
  onGo: (stop: TourStop) => void
  onActive: (active: boolean) => void
  onAsk: () => void
}

const PART_ICONS = { weather: CloudSun, chat: MessageSquareText, explore: MapIcon, you: BellRing }
const CHOOSE = ['Choose your language', 'अपनी भाषा चुनें', 'আপনার ভাষা বেছে নিন', 'మీ భాషను ఎంచుకోండి', 'உங்கள் மொழியைத் தேர்ந்தெடுக்கவும்']

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function visible(selector: string) {
  for (const part of selector.split(',')) {
    for (const el of document.querySelectorAll<HTMLElement>(part.trim())) {
      const box = el.getBoundingClientRect()
      if (box.width > 4 && box.height > 4 && getComputedStyle(el).visibility !== 'hidden') return el
    }
  }
  return null
}

function scroller(el: HTMLElement) {
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(up).overflowY) && up.scrollHeight > up.clientHeight + 1) return up
  }
  return null
}

function reveal(el: HTMLElement) {
  const box = el.getBoundingClientRect()
  const parent = scroller(el)
  if (!parent) return
  const frame = parent.getBoundingClientRect()
  const phone = window.innerWidth < 700
  const spare = frame.height - Math.min(box.height, frame.height * 0.55)
  const wanted = frame.top + (phone ? Math.min(90, spare / 5) : spare / 2.6)
  parent.scrollTo({ top: parent.scrollTop + box.top - wanted, behavior: calm() ? 'auto' : 'smooth' })
}

function suggested(current: string) {
  const wanted = [current !== 'en' ? current : '', ...navigator.languages.map((l) => l.split('-')[0])]
  return wanted.find((code) => code && LANGUAGES.some((l) => l.code === code)) ?? 'en'
}

export default function Tour({ language, role, neural, auto, backRef, onLanguage, onRole, onGo, onActive, onAsk }: Props) {
  const [screen, setScreen] = useState<Screen | null>(null)
  const [text, setText] = useState<TourText>(ENGLISH)
  const [textCode, setTextCode] = useState('en')
  const [loading, setLoading] = useState<string | null>(null)
  const [steps, setSteps] = useState<StepId[]>([])
  const [at, setAt] = useState(0)
  const [fresh, setFresh] = useState(false)
  const [paused, setPaused] = useState(() => readProgress()?.state === 'paused')
  const [muted, setMuted] = useState(readMuted)
  const [holding, setHolding] = useState(false)
  const [voice, setVoice] = useState<'idle' | 'loading' | 'playing' | 'failed'>('idle')
  const [said, setSaid] = useState(1)
  const layer = useRef<HTMLDivElement>(null)
  const hole = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLElement>(null)
  const spot = useRef<HTMLElement | null>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  const go = useRef(onGo)
  go.current = onGo

  const step = screen === 'step' ? STEPS.find((s) => s.id === steps[at]) : undefined
  const open = screen !== null

  const loadText = useCallback(async (code: string) => {
    try {
      setText(await tourText(code))
      setTextCode(code)
    } catch {
      setText(ENGLISH)
      setTextCode('en')
    }
  }, [])

  const hush = useCallback(() => {
    stopNarration()
    setVoice('idle')
    setSaid(1)
  }, [])

  useEffect(() => {
    if (!auto || !firstOpening()) {
      onActive(false)
      return
    }
    const poll = window.setInterval(() => {
      if (document.querySelector('.intro')) return
      clearInterval(poll)
      setFresh(true)
      setScreen('language')
    }, 250)
    return () => clearInterval(poll)
  }, [])

  useEffect(() => {
    const start = async () => {
      primeNarrator()
      await loadText(language)
      setHolding(false)
      setFresh(false)
      setScreen('welcome')
    }
    window.addEventListener('weathergpt:tour', start)
    return () => window.removeEventListener('weathergpt:tour', start)
  }, [language, loadText])

  useEffect(() => {
    if (paused) void loadText(language)
  }, [paused, language, loadText])

  useEffect(() => {
    if (!open) return
    returnTo.current = document.activeElement as HTMLElement | null
    onActive(true)
    return () => {
      onActive(false)
      if (returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true })
    }
  }, [open])

  const leave = useCallback(() => {
    hush()
    setScreen(null)
    go.current({ view: 'weather' })
  }, [hush])

  const pause = useCallback(() => {
    if (screen === 'step') {
      writeProgress({ state: 'paused', steps, at })
      setPaused(true)
    } else if (screen !== 'end' && readProgress()?.state !== 'paused') {
      const done = readProgress()?.state === 'done'
      writeProgress({ state: done ? 'done' : 'later' })
    }
    leave()
  }, [screen, steps, at, leave])

  useEffect(() => {
    backRef.current = open
      ? () => {
          pause()
          return true
        }
      : null
    return () => {
      backRef.current = null
    }
  }, [open, pause, backRef])

  const begin = (ids: StepId[], from = 0) => {
    hush()
    setSteps(ids)
    setAt(from)
    setPaused(false)
    setScreen('step')
    writeProgress({ state: 'paused', steps: ids, at: from })
  }

  const move = (to: number) => {
    hush()
    setAt(to)
    writeProgress({ state: 'paused', steps, at: to })
  }

  const finish = () => {
    hush()
    writeProgress({ state: 'done' })
    setPaused(false)
    setScreen('end')
    go.current({ view: 'weather' })
  }

  const resume = () => {
    primeNarrator()
    setHolding(false)
    const saved = readProgress()
    if (saved?.state === 'paused' && saved.steps) begin(saved.steps, saved.at)
    else setPaused(false)
  }

  const choose = async (code: string) => {
    primeNarrator()
    setLoading(code)
    onLanguage(code)
    await loadText(code)
    setLoading(null)
    setScreen('welcome')
  }

  const advance = useRef<() => void>(() => undefined)
  advance.current = () => {
    if (screen !== 'step' || step?.id === 'role') return
    if (at + 1 < steps.length) move(at + 1)
    else finish()
  }

  const clip = screen === 'welcome' ? 'hello' : screen === 'step' ? steps[at] : screen === 'end' ? 'end' : null
  const quietWelcome = screen === 'welcome' && !fresh

  useEffect(() => {
    if (!clip || muted || holding || quietWelcome) return
    const words = clip === 'hello' ? [text.ui.hello, text.ui.intro] : clip === 'end' ? [text.ui.done, text.ui.doneText] : text.steps[clip]
    let next = 0
    const begin = window.setTimeout(() => {
      setVoice('loading')
      narrate(textCode, clip, words.join('. '), neural, {
        onStart: () => setVoice('playing'),
        onProgress: (part) => setSaid(Math.round(part * 200) / 200),
        onEnd: () => {
          setVoice('idle')
          setSaid(1)
          next = window.setTimeout(() => advance.current(), 1100)
        },
        onFail: () => {
          setVoice('failed')
          setSaid(1)
        },
      })
    }, 450)
    const upcoming = steps[at + 1]
    if (screen === 'step' && upcoming) fetchAhead(textCode, upcoming)
    return () => {
      clearTimeout(begin)
      clearTimeout(next)
      hush()
    }
  }, [clip, muted, holding, quietWelcome, textCode])

  useEffect(() => {
    if (!open) return
    const hidden = () => document.hidden && setHolding(true)
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [open])

  useEffect(() => {
    spot.current = null
    if (!step) return
    go.current(step.id === 'work' && role === 'general' ? { view: 'weather' } : { view: step.view, panel: step.panel })
    let stale = false
    let tries = 0
    let settle = 0
    const look = () => {
      if (stale) return
      const exact = visible(step.target)
      const el = exact ?? (step.instead && tries > 25 ? visible(step.instead) : null)
      if (!exact && tries++ < 200) settle = window.setTimeout(look, 100)
      if (!el || el === spot.current) return
      reveal(el)
      spot.current = el
      if (!exact) return
      settle = window.setTimeout(() => {
        const now = visible(step.target)
        if (stale || !now) return
        spot.current = now
        const box = now.getBoundingClientRect()
        if (box.top < 0 || box.top > window.innerHeight * 0.6) reveal(now)
      }, 900)
    }
    settle = window.setTimeout(look, 60)
    return () => {
      stale = true
      clearTimeout(settle)
    }
  }, [step?.id])

  useLayoutEffect(() => {
    if (!open) return
    let frame = 0
    let last = ''
    const follow = () => {
      frame = requestAnimationFrame(follow)
      const box = card.current
      if (!box || !hole.current || !layer.current) return
      const w = window.innerWidth
      const h = window.innerHeight
      const phone = w < 700
      const cw = box.offsetWidth
      const ch = box.offsetHeight
      let r: { l: number; t: number; w: number; h: number } | null = null
      if (spot.current?.isConnected) {
        const b = spot.current.getBoundingClientRect()
        const l = Math.max(6, b.left - 7)
        const t = Math.max(6, b.top - 7)
        const right = Math.min(w - 6, b.right + 7)
        const bottom = Math.min(h - 6, b.bottom + 7)
        if (right - l > 8 && bottom - t > 8) r = { l, t, w: right - l, h: Math.min(bottom - t, h * 0.62) }
      }
      const now = [r && [r.l, r.t, r.w, r.h].map(Math.round), w, h, cw, ch].join()
      if (now === last) return
      last = now
      layer.current.classList.toggle('bare', !r)
      let x = (w - cw) / 2
      let y = (h - ch) / 2
      if (r && spot.current) {
        Object.assign(hole.current.style, {
          left: `${r.l}px`,
          top: `${r.t}px`,
          width: `${r.w}px`,
          height: `${r.h}px`,
          borderRadius: `${Math.min(26, (parseFloat(getComputedStyle(spot.current).borderRadius) || 10) + 7)}px`,
        })
        const under = h - r.t - r.h
        const gap = 14
        if (h < 520 && w > h) {
          x = r.l + r.w / 2 > w / 2 ? 12 : w - cw - 12
        } else if (!phone && w - r.l - r.w > cw + 40 && r.h > 120) {
          x = r.l + r.w + gap
          y = r.t + (r.h - ch) / 2
        } else if (!phone && r.l > cw + 40 && r.h > 120) {
          x = r.l - cw - gap
          y = r.t + (r.h - ch) / 2
        } else {
          x = r.l + r.w / 2 - cw / 2
          if (under > ch + gap + 10) y = r.t + r.h + gap
          else if (r.t > ch + gap + 10) y = r.t - ch - gap
          else y = under >= r.t ? h - ch - 12 : 12
        }
      }
      x = Math.max(12, Math.min(w - cw - 12, x))
      y = Math.max(12, Math.min(h - ch - 12, y))
      box.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
    }
    follow()
    return () => cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (open) card.current?.focus({ preventScroll: true })
  }, [open, screen, at])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      pause()
    }
    if (screen === 'step' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      const forward = (e.key === 'ArrowRight') !== (textCode === 'ur')
      if (forward) at + 1 < steps.length ? move(at + 1) : finish()
      else if (at > 0) move(at - 1)
    }
    if (e.key === 'Tab') {
      const all = [...(card.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
      if (!all.length) return
      const first = all[0]
      const final = all[all.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === card.current)) {
        e.preventDefault()
        final.focus()
      } else if (!e.shiftKey && document.activeElement === final) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  const ui = text.ui

  if (!open) {
    if (!paused) return null
    const saved = readProgress()
    if (saved?.state !== 'paused') return null
    return (
      <div className="tour-pill" dir={textCode === 'ur' ? 'rtl' : 'ltr'} lang={textCode}>
        <button onClick={resume}>
          <Play size={14} /> {ui.carry} <small>{fillIn(ui.of, { a: (saved.at ?? 0) + 1, b: saved.steps?.length ?? 0 })}</small>
        </button>
        <button
          aria-label={ui.end}
          onClick={() => {
            writeProgress({ state: 'done' })
            setPaused(false)
          }}
        >
          <X size={15} />
        </button>
      </div>
    )
  }

  const follow = (title: string, words: string) => {
    if (said >= 1 || voice !== 'playing') return words
    const reached = said * (title.length + words.length) - title.length
    let passed = 0
    return words.split(/(\s+)/).map((word, i) => {
      const from = passed
      passed += word.length
      return (
        <span key={i} className={from <= reached ? 'said' : 'unsaid'}>
          {word}
        </span>
      )
    })
  }

  const voiceButtons = (
    <div className="tour-voice">
      <button
        aria-pressed={!muted}
        className={muted ? 'off' : ''}
        onClick={() => {
          primeNarrator()
          writeMuted(!muted)
          setMuted(!muted)
          setHolding(false)
        }}
      >
        {muted || voice === 'failed' ? <VolumeX size={15} /> : voice === 'loading' ? <Loader2 size={15} className="spin" /> : <Volume2 size={15} />} {ui.voice}
      </button>
      {!muted && (
        <button
          onClick={() => {
            if (holding) primeNarrator()
            setHolding(!holding)
          }}
        >
          {holding ? <Play size={14} /> : <Pause size={14} />} {holding ? ui.play : ui.hold}
        </button>
      )}
    </div>
  )

  const saved = readProgress()
  const first = suggested(language)
  const partOf = (id: StepId) => STEPS.find((s) => s.id === id)!.part
  const inPart = step ? steps.filter((id) => partOf(id) === step.part) : []
  const nextPart = step ? steps.findIndex((id, i) => i > at && partOf(id) !== step.part) : -1
  const PartIcon = step ? PART_ICONS[step.part] : CloudSun
  const names: Record<string, string> = text.roles

  return createPortal(
    <div ref={layer} className="tour bare" onKeyDown={onKeyDown}>
      <div ref={hole} className="tour-hole" />
      <section
        ref={card}
        className={`tour-card ${screen} ${voice === 'playing' ? 'speaking' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        tabIndex={-1}
        lang={screen === 'language' ? undefined : textCode}
        dir={screen !== 'language' && textCode === 'ur' ? 'rtl' : 'ltr'}
      >
        {screen === 'language' && (
          <>
            <LogoMark size={64} />
            <h2 id="tour-title">{CHOOSE[0]}</h2>
            <p className="tour-choose">{CHOOSE.slice(1).join(' · ')}</p>
            <div className="tour-languages">
              {[...LANGUAGES].sort((a, b) => Number(b.code === first) - Number(a.code === first)).map((l) => (
                <button key={l.code} lang={l.code} className={l.code === first ? 'on' : ''} disabled={loading !== null} onClick={() => void choose(l.code)}>
                  <b>{l.native}</b>
                  <small>{l.english}</small>
                  {loading === l.code && <Loader2 size={15} className="spin" />}
                </button>
              ))}
            </div>
          </>
        )}

        {screen === 'welcome' && (
          <>
            <LogoMark size={64} />
            <h2 id="tour-title">{fresh ? ui.hello : ui.again}</h2>
            <p>{follow(ui.hello, ui.intro)}</p>
            {fresh && voiceButtons}
            {saved?.state === 'paused' && (
              <button className="tour-main" onClick={resume}>
                <Play size={16} /> {fillIn(ui.resume, { n: (saved.at ?? 0) + 1 })}
              </button>
            )}
            <div className="tour-pick">
              <button className={saved?.state === 'paused' ? '' : 'main'} onClick={() => begin(STEPS.filter((s) => s.quick).map((s) => s.id))}>
                <Flag size={18} />
                <b>{ui.quick}</b>
                <small>{fillIn(ui.stops, { n: STEPS.filter((s) => s.quick).length })}</small>
              </button>
              <button onClick={() => begin(STEPS.map((s) => s.id))}>
                <Sparkles size={18} />
                <b>{ui.all}</b>
                <small>{fillIn(ui.stops, { n: STEPS.length })}</small>
              </button>
            </div>
            <p className="tour-or">{ui.one}</p>
            <div className="tour-parts">
              {PARTS.map((id: PartId) => {
                const Icon = PART_ICONS[id]
                return (
                  <button key={id} onClick={() => begin(STEPS.filter((s) => s.part === id).map((s) => s.id))}>
                    <Icon size={16} /> {text.parts[id]}
                  </button>
                )
              })}
            </div>
            <footer>
              <button className="tour-quiet" onClick={() => setScreen('language')}>
                <Languages size={15} /> {ui.language}
              </button>
              <button className="tour-quiet" onClick={pause}>
                {fresh ? ui.alone : ui.close}
              </button>
            </footer>
          </>
        )}

        {screen === 'step' && step && (
          <>
            <header>
              <LogoMark size={40} />
              <div>
                <small>
                  <PartIcon size={12} /> {text.parts[step.part]} · {fillIn(ui.of, { a: inPart.indexOf(step.id) + 1, b: inPart.length })}
                </small>
                <h2 id="tour-title">{text.steps[step.id][0]}</h2>
              </div>
              <button className="icon-btn" onClick={pause} aria-label={ui.pause} title={ui.pause}>
                <X size={17} />
              </button>
            </header>
            <p>{follow(text.steps[step.id][0], text.steps[step.id][1])}</p>
            {step.id === 'role' && (
              <div className="tour-roles">
                {ROLES.map((r) => (
                  <button key={r.id} className={r.id === role ? 'on' : ''} aria-pressed={r.id === role} onClick={() => onRole(r.id)}>
                    {names[r.id] ?? r.label}
                  </button>
                ))}
              </div>
            )}
            <div className="tour-line" role="img" aria-label={fillIn(ui.of, { a: at + 1, b: steps.length })}>
              <i style={{ width: `${((at + 1) / steps.length) * 100}%` }} />
            </div>
            <div className="tour-extra">
              {voiceButtons}
              {nextPart > at + 1 && (
                <button className="tour-quiet" onClick={() => move(nextPart)}>
                  {ui.skip}
                </button>
              )}
            </div>
            <footer>
              {at > 0 && (
                <button className="tour-back" onClick={() => move(at - 1)}>
                  <ArrowLeft size={16} /> {ui.back}
                </button>
              )}
              <button className="tour-main" onClick={() => (at + 1 < steps.length ? move(at + 1) : finish())}>
                {at + 1 < steps.length ? ui.next : ui.finish} {at + 1 < steps.length ? <ArrowRight size={16} /> : <Check size={16} />}
              </button>
            </footer>
          </>
        )}

        {screen === 'end' && (
          <>
            <LogoMark size={72} />
            <h2 id="tour-title">{ui.done}</h2>
            <p>{follow(ui.done, ui.doneText)}</p>
            <button
              className="tour-main"
              onClick={() => {
                leave()
                onAsk()
              }}
            >
              <MessageSquareText size={16} /> {ui.ask}
            </button>
            <footer>
              <button
                className="tour-quiet"
                onClick={() => {
                  setFresh(false)
                  setScreen('welcome')
                }}
              >
                <Flag size={15} /> {ui.more}
              </button>
              <button className="tour-quiet" onClick={leave}>
                {ui.close}
              </button>
            </footer>
          </>
        )}
      </section>
    </div>,
    document.body,
  )
}
