import { Check, LoaderCircle, MessageSquareHeart, Send, X } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ASK_AFTER_MS, ASK_AFTER_STEPS, MOODS, OPEN_FEEDBACK, TAGS, asked, mayAsk, openFeedback, sendFeedback } from '../../lib/feedback'
import '../reports/reports.css'
import './feedback.css'

const STAR = 'm12 2.6 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z'
const BUSY = '.search-overlay, .sky-layer, .tour, .tour-pill, .chat-open, .install-sheet, .intro, .bell-panel, .globe.full, dialog[open]'
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/

export function FeedbackLink() {
  return (
    <p className="fb-foot">
      <button onClick={openFeedback}>
        <MessageSquareHeart size={15} /> Give feedback
      </button>
    </p>
  )
}

export default function Feedback({ page, questions, language, quiet }: { page: string; questions: number; language: string; quiet: boolean }) {
  const [open, setOpen] = useState<'page' | 'ask' | null>(null)
  const [stars, setStars] = useState(0)
  const [hover, setHover] = useState(0)
  const [tags, setTags] = useState<string[]>([])
  const [text, setText] = useState('')
  const [reply, setReply] = useState(false)
  const [email, setEmail] = useState('')
  const [state, setState] = useState<'write' | 'sending' | 'done'>('write')
  const [error, setError] = useState<string | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const [started] = useState(() => Date.now())
  const steps = useRef(0)
  const ready = useRef<() => boolean>(() => false)

  useEffect(() => {
    if (!document.querySelector('.tour')) steps.current += 1
  }, [page, questions])

  useEffect(() => {
    ready.current = () =>
      !quiet && !open && navigator.onLine && steps.current >= ASK_AFTER_STEPS && Date.now() - started > ASK_AFTER_MS && mayAsk() && !document.querySelector(BUSY) && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '')
  })

  useEffect(() => {
    let left = 0
    const show = (how: 'page' | 'ask') => {
      setState((s) => (s === 'done' ? 'write' : s))
      setError(null)
      setOpen(how)
    }
    const ask = () => {
      if (!ready.current()) return
      asked()
      show('ask')
    }
    const byHand = () => show('page')
    const leaving = (e: MouseEvent) => {
      if (!e.relatedTarget && e.clientY <= 4) ask()
    }
    const back = () => {
      if (document.hidden) left = Date.now()
      else if (left && Date.now() - left > 4000 && window.matchMedia('(pointer: coarse)').matches) window.setTimeout(ask, 600)
    }
    window.addEventListener(OPEN_FEEDBACK, byHand)
    document.addEventListener('mouseout', leaving)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener(OPEN_FEEDBACK, byHand)
      document.removeEventListener('mouseout', leaving)
      document.removeEventListener('visibilitychange', back)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    sheet.current?.focus()
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
      if (e.key !== 'Tab' || !sheet.current) return
      const all = [...sheet.current.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, input')]
      const edge = e.shiftKey ? all[0] : all[all.length - 1]
      if (document.activeElement === edge || document.activeElement === sheet.current) {
        e.preventDefault()
        ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
      }
    }
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('keydown', keys)
      before?.focus?.()
    }
  }, [open])

  useEffect(() => {
    if (state !== 'done' || !open) return
    const id = window.setTimeout(() => setOpen(null), 3200)
    return () => window.clearTimeout(id)
  }, [state, open])

  const pick = (n: number) => {
    setStars(n)
    setError(null)
    try {
      navigator.vibrate?.(8)
    } catch {
      return
    }
  }

  const send = async () => {
    if (reply && !EMAIL.test(email.trim())) return setError('Please check the email address.')
    setState('sending')
    setError(null)
    try {
      await sendFeedback({ stars, text, tags, email: reply ? email.trim() : '', page, language })
      setState('done')
      setStars(0)
      setTags([])
      setText('')
      setReply(false)
      setEmail('')
    } catch (e) {
      setState('write')
      setError(e instanceof Error ? e.message : 'Could not send right now. Please try again in a minute.')
    }
  }

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="sky-layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
          <motion.div
            ref={sheet}
            tabIndex={-1}
            className="sky-sheet fb-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="fb-title"
            initial={{ y: 60, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 60, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 340, damping: 32 }}
          >
            <button className="icon-btn sky-close" onClick={() => setOpen(null)} aria-label="Close">
              <X size={17} />
            </button>
            {state === 'done' ? (
              <div className="fb-ok" role="status">
                <motion.span initial={{ scale: 0.3 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 16 }}>
                  <Check size={34} />
                </motion.span>
                <h2 id="fb-title">Thank you. We read every one.</h2>
                <p className="sky-lead">Your words decide what gets better next.</p>
              </div>
            ) : (
              <>
                <h2 id="fb-title">{open === 'ask' ? 'Before you go, how was it?' : 'How is WeatherGPT for you?'}</h2>
                <p className="sky-lead">{open === 'ask' ? 'It takes ten seconds and helps us improve WeatherGPT.' : 'Give it stars, then tell us what to fix or add.'}</p>
                <div
                  ref={row}
                  className="fb-stars"
                  role="radiogroup"
                  aria-label="Your rating"
                  onPointerLeave={() => setHover(0)}
                  onKeyDown={(e) => {
                    if (!/^Arrow/.test(e.key)) return
                    e.preventDefault()
                    const next = Math.max(1, Math.min(5, stars + (/Right|Up/.test(e.key) ? 1 : -1)))
                    pick(next)
                    row.current?.querySelectorAll('button')[next - 1]?.focus()
                  }}
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      role="radio"
                      aria-checked={stars === n}
                      aria-label={`${n} of 5`}
                      tabIndex={stars === n || (!stars && n === 1) ? 0 : -1}
                      className={n <= (hover || stars) ? 'on' : ''}
                      onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(n)}
                      onClick={() => pick(n)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d={STAR} />
                      </svg>
                    </button>
                  ))}
                </div>
                <p className="fb-mood" aria-live="polite">
                  {MOODS[stars]}
                </p>
                {stars > 0 && (
                  <motion.div className="fb-rest" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
                    <div className="chips">
                      {TAGS.map((t) => (
                        <button key={t} className={tags.includes(t) ? 'on' : ''} aria-pressed={tags.includes(t)} onClick={() => setTags((all) => (all.includes(t) ? all.filter((x) => x !== t) : [...all, t]))}>
                          {t}
                        </button>
                      ))}
                    </div>
                    <label>
                      <span>Tell us more</span>
                      <textarea value={text} rows={3} maxLength={2000} placeholder="What worked, what didn't, what you wish it had" onChange={(e) => setText(e.target.value)} />
                    </label>
                    <label className="fb-check">
                      <input type="checkbox" checked={reply} onChange={(e) => {
                          setReply(e.target.checked)
                          setError(null)
                        }} />
                      <span>You may email me back about this</span>
                    </label>
                    {reply && <input type="email" inputMode="email" autoComplete="email" maxLength={160} value={email} placeholder="Your email address" aria-label="Your email address" onChange={(e) => {
                          setEmail(e.target.value)
                          setError(null)
                        }} />}
                    {error && (
                      <p className="sky-error" role="alert">
                        {error}
                      </p>
                    )}
                    <button className="sky-main" disabled={state === 'sending'} onClick={() => void send()}>
                      {state === 'sending' ? <LoaderCircle size={16} className="spin" /> : <Send size={16} />} Send feedback
                    </button>
                    <p className="sky-privacy">Please don't write phone numbers or passwords here.</p>
                  </motion.div>
                )}
                {open === 'ask' && (
                  <button className="fb-later" onClick={() => setOpen(null)}>
                    Not now
                  </button>
                )}
              </>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}
