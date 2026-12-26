import { Check, CircleCheck, CloudRain, LoaderCircle, MapPin, ShieldCheck, ThumbsDown, ThumbsUp, Trash2, Users, X } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../lib/api'
import { KINDS, OPEN_REPORT, STANDINGS, distance, kindOf, minutesSince, reportApi, skyArt, type SkyKind, type SkyReport } from '../../lib/reports'
import type { Place } from '../../lib/types'
import './reports.css'

interface Props {
  reports: SkyReport[]
  place: Place | null
  online: boolean
  card: boolean
  onChanged: () => Promise<void>
}

type Stage = 'pick' | 'sending' | 'done'

const NEAR_KM = 25

const Art = ({ kind }: { kind: SkyKind }) => <span className="sky-art-box" dangerouslySetInnerHTML={{ __html: skyArt(kind) }} />

const buzz = (pattern: number | number[]) => {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    return
  }
}

const ago = (iso: string) => {
  const minutes = minutesSince(iso)
  return minutes < 2 ? 'just now' : `${minutes} min ago`
}

function whereAmI(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This device cannot share its location.'))
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (error) => reject(new Error(error.code === 1 ? 'Allow location for WeatherGPT, so your report goes to the right place.' : 'Could not find your location. Please try again.')),
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 120000 },
    )
  })
}

export default function SkyReports({ reports, place, online, card, onChanged }: Props) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<number | null>(null)
  const [kind, setKind] = useState<SkyKind | null>(null)
  const [stage, setStage] = useState<Stage>('pick')
  const [made, setMade] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [voting, setVoting] = useState<number | null>(null)
  const [, tick] = useState(0)
  const sheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 60000)
    const show = (e: Event) => {
      setDetail((e as CustomEvent<number>).detail)
      setError(null)
    }
    window.addEventListener(OPEN_REPORT, show)
    return () => {
      clearInterval(id)
      window.removeEventListener(OPEN_REPORT, show)
    }
  }, [])

  const close = () => {
    setOpen(false)
    setDetail(null)
    setError(null)
  }

  const showing = open || detail !== null

  useEffect(() => {
    if (!showing) return
    const back = document.activeElement as HTMLElement | null
    sheet.current?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      if (e.key !== 'Tab' || !sheet.current) return
      const all = [...sheet.current.querySelectorAll<HTMLElement>('button:not(:disabled)')]
      const edge = e.shiftKey ? all[0] : all[all.length - 1]
      if (document.activeElement === edge || document.activeElement === sheet.current) {
        e.preventDefault()
        ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      back?.focus?.()
    }
  }, [showing])

  const near = place
    ? reports
        .map((r) => ({ ...r, km: distance(place.lat, place.lon, r.lat, r.lon) }))
        .filter((r) => r.km <= NEAR_KM)
        .sort((a, b) => a.km - b.km)
    : []
  const mine = reports.find((r) => r.mine)
  const question = near.find((r) => !r.mine && r.voted === null && r.standing !== 'doubted')
  const people = near.filter((r) => !r.mine).length

  const send = async () => {
    if (!kind) return
    setStage('sending')
    setError(null)
    try {
      const at = await whereAmI()
      const name = await api.reverse(at.lat, at.lon).then((p) => p.name).catch(() => null)
      const { id } = await reportApi.add(kind, at.lat, at.lon, name)
      setMade(id)
      setStage('done')
      buzz([18, 60, 26])
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
      setStage('pick')
    }
  }

  const answer = async (report: SkyReport, agrees: boolean) => {
    setVoting(report.id)
    setError(null)
    try {
      const at = await whereAmI()
      await reportApi.vote(report.id, agrees, at.lat, at.lon)
      buzz(14)
      await onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setVoting(null)
    }
  }

  const remove = async (id: number) => {
    try {
      await reportApi.remove(id)
      await onChanged()
      close()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const shown = detail === null ? null : reports.find((r) => r.id === detail)

  const votes = (report: SkyReport) => (
    <span className="sky-votes">
      <button onClick={() => answer(report, true)} disabled={voting !== null} className={report.voted === true ? 'on' : ''}>
        {voting === report.id ? <LoaderCircle size={14} className="spin" /> : <ThumbsUp size={14} />} Yes
      </button>
      <button onClick={() => answer(report, false)} disabled={voting !== null} className={report.voted === false ? 'on' : ''}>
        <ThumbsDown size={14} /> No
      </button>
    </span>
  )

  return (
    <>
      {card && (
        <section className="sky-card" aria-label="Weather reports from people">
          <span className="sky-card-art">
            <Art kind={near[0]?.kind ?? mine?.kind ?? 'rain'} />
          </span>
          <div className="sky-card-text">
            {question ? (
              <>
                <b>{kindOf(question.kind).asks}</b>
                <small>
                  Someone {question.km < 1.5 ? 'close to you' : `${Math.round(question.km)} km away`} reported it {ago(question.at)}
                </small>
              </>
            ) : (
              <>
                <b>What is it like outside?</b>
                <small>{people > 0 ? `${people} reports near ${place?.name}` : 'Tell people near you in one tap'}</small>
              </>
            )}
            {error && !showing && <small className="sky-error">{error}</small>}
          </div>
          {question ? (
            votes(question)
          ) : (
            <button
              className="sky-tell"
              disabled={!online}
              onClick={() => {
                setKind(null)
                setStage('pick')
                setError(null)
                setOpen(true)
              }}
            >
              <CloudRain size={16} /> Report
            </button>
          )}
          {question && (
            <button
              className="sky-own"
              disabled={!online}
              onClick={() => {
                setKind(null)
                setStage('pick')
                setOpen(true)
              }}
            >
              Report something else
            </button>
          )}
        </section>
      )}

      {createPortal(
        <AnimatePresence>
          {showing && (
            <motion.div className="sky-layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={(e) => e.target === e.currentTarget && close()}>
              <motion.div
                ref={sheet}
                tabIndex={-1}
                className="sky-sheet"
                role="dialog"
                aria-modal="true"
                aria-labelledby="sky-title"
                initial={{ y: 60, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: 60, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 340, damping: 32 }}
              >
                <button className="icon-btn sky-close" onClick={close} aria-label="Close">
                  <X size={17} />
                </button>
                {detail !== null ? (
                  shown ? (
                    <div className="sky-detail" style={{ '--sky': kindOf(shown.kind).color } as React.CSSProperties}>
                      <span className="sky-big">
                        <Art kind={shown.kind} />
                      </span>
                      <h2 id="sky-title">{kindOf(shown.kind).says}</h2>
                      <p>
                        <MapPin size={14} /> {shown.place ?? 'Near this spot'} · {ago(shown.at)}
                      </p>
                      <p className={`sky-standing ${shown.standing}`}>
                        {shown.standing === 'confirmed' ? <CircleCheck size={15} /> : <ShieldCheck size={15} />} {STANDINGS[shown.standing]}
                      </p>
                      <p className="sky-count">
                        <ThumbsUp size={13} /> {shown.yes} <ThumbsDown size={13} /> {shown.no}
                      </p>
                      {shown.mine ? (
                        <button className="sky-remove" onClick={() => remove(shown.id)}>
                          <Trash2 size={15} /> Remove my report
                        </button>
                      ) : (
                        <div className="sky-ask">
                          <b>{kindOf(shown.kind).asks}</b>
                          {votes(shown)}
                        </div>
                      )}
                    </div>
                  ) : (
                    <h2 id="sky-title">This report has ended</h2>
                  )
                ) : stage === 'done' && kind ? (
                  <div className="sky-detail done" style={{ '--sky': kindOf(kind).color } as React.CSSProperties}>
                    <span className="sky-big sent">
                      <Art kind={kind} />
                      <i />
                      <i />
                      <i />
                    </span>
                    <h2 id="sky-title">Thank you!</h2>
                    <p>People near you can see your report on the map now. It goes away by itself.</p>
                    <button className="sky-main" onClick={close}>
                      <Check size={16} /> Done
                    </button>
                    {made && (
                      <button className="sky-remove" onClick={() => remove(made)}>
                        Undo
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <h2 id="sky-title">What is happening outside?</h2>
                    <p className="sky-lead">Choose what you see right now, where you are.</p>
                    <div className="sky-kinds" role="radiogroup" aria-labelledby="sky-title">
                      {KINDS.map((k, i) => (
                        <motion.button
                          key={k.kind}
                          role="radio"
                          aria-checked={kind === k.kind}
                          className={kind === k.kind ? 'on' : ''}
                          style={{ '--sky': k.color } as React.CSSProperties}
                          initial={{ opacity: 0, y: 14 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: i * 0.028 }}
                          onClick={() => {
                            setKind(k.kind)
                            buzz(8)
                          }}
                        >
                          <Art kind={k.kind} />
                          {k.label}
                        </motion.button>
                      ))}
                    </div>
                    {error && (
                      <p className="sky-error" role="alert">
                        {error}
                      </p>
                    )}
                    <button className="sky-main" disabled={!kind || stage === 'sending' || !online} onClick={send}>
                      {stage === 'sending' ? <LoaderCircle size={16} className="spin" /> : <Users size={16} />} {stage === 'sending' ? 'Finding your place…' : 'Tell people near me'}
                    </button>
                    <p className="sky-privacy">Your name is never shown, and your place is rounded to about 1 km. In danger, call 112.</p>
                  </>
                )}
                {detail !== null && error && (
                  <p className="sky-error" role="alert">
                    {error}
                  </p>
                )}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  )
}
