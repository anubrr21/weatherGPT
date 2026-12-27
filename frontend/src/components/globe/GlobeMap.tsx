import { ArrowDownToLine, Compass, Expand, LoaderCircle, Minus, Plus, Shrink, Tornado } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { cycloneApi, gradeColor, type LiveStorm } from '../../lib/cyclones'
import { Globe, type Path } from '../../lib/globe/engine'
import { CITIES } from '../../lib/globe/cities'
import { CLOUD_BOX, cloudsAt, hasPicture, newestClouds, worldClouds } from '../../lib/globe/satellite'
import { severityColor } from '../../lib/lightning'
import { SCALES, compass, sampler, type FieldData, type FieldKey, type MapWarning } from '../../lib/maps'
import type { Place } from '../../lib/types'
import './globe.css'

export interface Marker {
  id: string
  lat: number
  lon: number
  node: ReactNode
}

interface Props {
  data: FieldData | null
  field: FieldKey | null
  frame: number
  moving: boolean
  cloudAt: number
  onClouds: (times: number[]) => void
  wantHistory: boolean
  warnings: MapWarning[]
  showWarnings: boolean
  place: Place | null
  lite: boolean
  markers?: Marker[]
  onDive: (at: { lat: number; lon: number }) => void
  onFail: () => void
}

interface Readout {
  lat: number
  lon: number
  lines: string[]
}

const HOME = { lat: 20.5, lon: 80, altitude: 1.45 }
const STEP = 3600000

const hue = (hex: string, alpha: number): Path['color'] => {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha]
}

const picture = async (url: string) => createImageBitmap(await (await fetch(url)).blob())

export default function GlobeMap({ data, field, frame, moving, cloudAt, onClouds, wantHistory, warnings, showWarnings, place, lite, markers = [], onDive, onFail }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const pins = useRef<HTMLDivElement>(null)
  const globe = useRef<Globe | null>(null)
  const readoutAt = useRef<Readout | null>(null)
  const shown = useRef(frame)
  const [readout, setReadout] = useState<Readout | null>(null)
  const [storms, setStorms] = useState<LiveStorm[]>([])
  const [full, setFull] = useState(false)
  const [loading, setLoading] = useState(true)
  const [latest, setLatest] = useState<number | null>(null)
  const [diving, setDiving] = useState(false)
  readoutAt.current = readout

  const layout = useCallback(() => {
    const g = globe.current
    const host = pins.current
    if (!g || !host) return
    const taken: [number, number, number][] = []
    for (const el of host.children as HTMLCollectionOf<HTMLElement>) {
      const at = g.project(Number(el.dataset.lat), Number(el.dataset.lon))
      const rank = Number(el.dataset.rank ?? 0)
      let show = at.seen
      const wide = (el.textContent?.length ?? 6) * 7 + 26
      const free = !taken.some(([x, y, w]) => at.x < x + w && x < at.x + wide && Math.abs(y - at.y) < 21)
      if (show && rank) show = g.camera.altitude < [9, 2.6, 1.5, 0.75][rank] && free
      else if (el.dataset.label) el.classList.toggle('bare', !free || (el.dataset.label === 'past' && g.camera.altitude > 0.9))
      if (show && !el.classList.contains('bare') && !el.dataset.quiet) taken.push([at.x, at.y, wide])
      el.style.opacity = show ? '1' : '0'
      el.style.visibility = show ? 'visible' : 'hidden'
      el.style.transform = `translate3d(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px, 0)`
    }
  }, [])

  useEffect(() => {
    const surface = canvas.current
    const holder = box.current
    if (!surface || !holder) return
    let g: Globe
    let gone = false
    try {
      g = new Globe(surface, lite)
    } catch {
      onFail()
      return
    }
    globe.current = g
    g.onView = layout
    g.onLost = onFail
    if (import.meta.env.DEV || localStorage.getItem('weathergpt:debug')) (window as unknown as { __globe: Globe }).__globe = g
    const load = async () => {
      try {
        g.setEarth(await picture('/globe/earth-small.webp'))
        if (gone) return
        setLoading(false)
        g.flyTo(HOME, 2600)
        const [lights, india] = await Promise.all([picture('/globe/lights.webp'), picture('/globe/india.webp')])
        if (gone) return
        g.setLights(lights)
        g.setIndia(india)
        if (!lite) {
          const earth = await picture('/globe/earth.webp')
          if (!gone) g.setEarth(earth)
        }
      } catch {
        if (!gone) onFail()
      }
    }
    void load()
    const sized = new ResizeObserver(() => {
      g.resize()
      layout()
    })
    sized.observe(surface)
    let near = true
    const wake = () => g.setAwake(near && document.visibilityState === 'visible')
    const watcher = new IntersectionObserver(([entry]) => {
      near = entry.isIntersecting
      wake()
    })
    watcher.observe(surface)
    document.addEventListener('visibilitychange', wake)
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      g.zoom(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0014)), true)
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => {
      gone = true
      sized.disconnect()
      watcher.disconnect()
      document.removeEventListener('visibilitychange', wake)
      surface.removeEventListener('wheel', wheel)
      g.destroy()
      globe.current = null
    }
  }, [])

  useEffect(() => {
    let gone = false
    worldClouds(lite)
      .then((frame) => !gone && globe.current?.setWorldClouds(frame))
      .catch(() => undefined)
    newestClouds(lite)
      .then(({ time, frame }) => {
        if (gone) return
        globe.current?.setCloudFrames([frame], CLOUD_BOX)
        onClouds([time])
        setLatest(time)
      })
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [])

  useEffect(() => {
    if (!wantHistory || !latest) return
    let gone = false
    const times = Array.from({ length: lite ? 4 : 7 }, (_, i) => latest - ((lite ? 3 : 6) - i) * STEP)
    Promise.allSettled(times.map((t) => cloudsAt(t, lite))).then((all) => {
      if (gone) return
      const good = all.flatMap((r, i) => (r.status === 'fulfilled' && hasPicture(r.value) ? [{ time: times[i], frame: r.value }] : []))
      if (good.length < 2) return
      globe.current?.setCloudFrames(good.map((x) => x.frame), CLOUD_BOX)
      onClouds(good.map((x) => x.time))
    })
    return () => {
      gone = true
    }
  }, [wantHistory, latest])

  useEffect(() => {
    globe.current?.setCloudAt(cloudAt)
  }, [cloudAt])

  useEffect(() => {
    globe.current?.setData(data)
  }, [data])

  useEffect(() => {
    globe.current?.showClouds(field === null)
    globe.current?.setField(field, moving && field === 'wind')
    setReadout(null)
  }, [field, moving])

  useEffect(() => {
    const g = globe.current
    if (!g) return
    const time = (at: number) => {
      if (!data || field === null) return Date.now()
      const low = Math.min(data.times.length - 1, Math.max(0, Math.floor(at)))
      return new Date(data.times[low]).getTime() + (at - low) * data.hours_per_frame * STEP
    }
    const from = shown.current
    const gap = Math.abs(frame - from)
    if (gap > 1.01 || gap === 0) {
      shown.current = frame
      g.setFrame(frame, time(frame))
      return
    }
    const start = performance.now()
    let raf = requestAnimationFrame(function step(now) {
      const f = Math.min(1, Math.max(0, (now - start) / 880))
      shown.current = from + (frame - from) * f
      g.setFrame(shown.current, time(shown.current))
      if (f < 1) raf = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(raf)
  }, [frame, data, field])

  useEffect(() => {
    let gone = false
    cycloneApi
      .live(place?.lat ?? 17, place?.lon ?? 82)
      .then((live) => !gone && setStorms([...(live.active ?? []), ...(live.recent ?? [])].filter((s) => s.track?.length > 1)))
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [])

  const paths = useMemo(() => {
    const zones: Path[] = []
    if (showWarnings)
      for (const w of warnings) {
        const color = hue(severityColor(w.severity), 0.9)
        for (const ring of w.rings) {
          const points: [number, number][] = []
          for (const [lon, lat] of ring) {
            const last = points[points.length - 1]
            if (!last || Math.abs(last[0] - lat) + Math.abs(last[1] - lon) > 0.06) points.push([lat, lon])
          }
          if (points.length > 2) zones.push({ points: [...points, points[0]], color })
        }
      }
    const tracks: Path[] = storms.flatMap((s) =>
      s.track.slice(1).map((fix, i): Path => ({ points: [[s.track[i].lat, s.track[i].lon], [fix.lat, fix.lon]], color: hue(gradeColor(fix.grade?.level), s.current ? (fix.forecast ? 0.6 : 1) : 0.55) })),
    )
    return [
      { width: 1.3, paths: zones },
      { width: 2.6, paths: tracks },
    ]
  }, [warnings, showWarnings, storms])

  useEffect(() => {
    globe.current?.setPaths(paths)
  }, [paths])

  useEffect(layout, [layout, storms, markers, place?.lat, place?.lon, readout])

  useEffect(() => {
    if (!full) return
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false)
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [full])

  const touches = useRef(new Map<number, { x: number; y: number }>())
  const motion = useRef({ moved: 0, lat: 0, lon: 0, at: 0, tap: 0 })

  const read = (x: number, y: number) => {
    const at = globe.current?.pick(x, y)
    if (!at) return setReadout(null)
    const sample = data ? sampler(data) : null
    const k = data ? Math.min(Math.round(shown.current), data.times.length - 1) : 0
    const value = (key: keyof FieldData['fields']) => (data && sample ? sample(data.fields[key][k], at.lat, at.lon) : null)
    const temp = value('temp')
    const place = `${Math.abs(at.lat).toFixed(1)}°${at.lat < 0 ? 'S' : 'N'} ${Math.abs(at.lon).toFixed(1)}°${at.lon < 0 ? 'W' : 'E'}`
    setReadout({
      ...at,
      lines:
        temp === null
          ? [place]
          : [`${temp.toFixed(1)} °C`, `Wind ${Math.round(value('speed') ?? 0)} km/h from ${compass(value('u') ?? 0, value('v') ?? 0)}`, `Rain ${(value('rain') ?? 0).toFixed(1)} mm / 3 h`, `Cloud ${Math.round(value('cloud') ?? 0)}% · ${Math.round(value('pressure') ?? 0)} hPa`, place],
    })
  }

  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    motion.current = { ...motion.current, moved: touches.current.size > 1 ? 99 : 0, lat: 0, lon: 0, at: performance.now() }
    globe.current?.halt()
  }

  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const last = touches.current.get(e.pointerId)
    const g = globe.current
    if (!last || !g) return
    const next = { x: e.clientX, y: e.clientY }
    const m = motion.current
    if (touches.current.size === 1) {
      m.moved += Math.abs(next.x - last.x) + Math.abs(next.y - last.y)
      if (m.moved < 5) return
      const now = performance.now()
      const dt = Math.max(0.004, (now - m.at) / 1000)
      const step = g.pan(next.x - last.x, next.y - last.y)
      m.lat = m.lat * 0.6 + (step.lat / dt) * 0.4
      m.lon = m.lon * 0.6 + (step.lon / dt) * 0.4
      m.at = now
    } else {
      const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1]
      if (other) {
        const before = Math.hypot(last.x - other.x, last.y - other.y)
        const after = Math.hypot(next.x - other.x, next.y - other.y)
        g.pan((next.x - last.x) / 2, (next.y - last.y) / 2)
        if (before > 10 && after > 10) g.zoom(before / after)
      }
    }
    touches.current.set(e.pointerId, next)
  }

  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!touches.current.delete(e.pointerId)) return
    const m = motion.current
    const g = globe.current
    if (!g || touches.current.size) return
    const now = performance.now()
    if (m.moved < 5) {
      const rect = e.currentTarget.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (now - m.tap < 320) {
        const at = g.pick(x, y)
        if (at) g.flyTo({ ...at, altitude: Math.max(0.06, g.camera.altitude * 0.42) }, 900)
        setReadout(null)
      } else read(x, y)
      m.tap = now
    } else if (m.moved !== 99 && now - m.at < 90) g.fling(m.lat, m.lon)
  }

  const dive = () => {
    const g = globe.current
    if (!g || diving) return
    const at = place ? { lat: place.lat, lon: place.lon } : { lat: g.camera.lat, lon: g.camera.lon }
    setReadout(null)
    setDiving(true)
    g.flyTo({ ...at, altitude: 0.05 }, 2900, () => {
      setDiving(false)
      setFull(false)
      onDive(at)
    })
  }

  const scale = field ? SCALES[field] : null
  const span = scale ? scale.stops[scale.stops.length - 1][0] - scale.stops[0][0] : 1

  return (
    <div ref={box} className={`globe ${full ? 'full' : ''} ${diving ? 'diving' : ''}`}>
      <canvas
        ref={canvas}
        className="globe-canvas"
        tabIndex={0}
        role="img"
        aria-label="3D globe. Drag to turn it, pinch or scroll to zoom, tap for values."
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={(e) => {
          const g = globe.current
          const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key]
          if (g && step) {
            e.preventDefault()
            g.pan(step[0], step[1])
          } else if (e.key === '+' || e.key === '=') g?.zoom(0.7, true)
          else if (e.key === '-') g?.zoom(1.4, true)
        }}
      />
      <div ref={pins} className="globe-pins">
        {place && (
          <span className="globe-home" data-lat={place.lat} data-lon={place.lon}>
            <i />
            <b>{place.name}</b>
          </span>
        )}
        {storms.map((s) => (
          <span key={s.id} className={`globe-storm ${s.current ? 'live' : ''}`} data-label={s.current ? 'live' : 'past'} data-lat={s.now.lat} data-lon={s.now.lon} style={{ color: gradeColor(s.now.grade?.level ?? s.peak?.level) }}>
            <Tornado size={17} />
            <b>{s.name ?? 'Storm'}</b>
          </span>
        ))}
        {markers.map((m) => (
          <span key={m.id} className="globe-marker" data-quiet="1" data-lat={m.lat} data-lon={m.lon}>
            {m.node}
          </span>
        ))}
        {readout && (
          <span className="globe-readout" data-quiet="1" data-lat={readout.lat} data-lon={readout.lon}>
            <i />
            <span className="field-readout">
              {readout.lines.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </span>
          </span>
        )}
        {CITIES.map(([name, lat, lon, rank]) => (
          <span key={name} className="globe-city" data-lat={lat} data-lon={lon} data-rank={rank}>
            {name}
          </span>
        ))}
      </div>

      {loading && (
        <div className="globe-loading">
          <LoaderCircle size={22} className="spin" />
        </div>
      )}

      <div className="globe-tools">
        <button className="icon-btn glass" onClick={() => setFull(!full)} aria-label={full ? 'Leave full screen' : 'Full screen'}>
          {full ? <Shrink size={16} /> : <Expand size={16} />}
        </button>
        <button className="icon-btn glass" onClick={() => globe.current?.zoom(0.6, true)} aria-label="Zoom in">
          <Plus size={17} />
        </button>
        <button className="icon-btn glass" onClick={() => globe.current?.zoom(1.6, true)} aria-label="Zoom out">
          <Minus size={17} />
        </button>
        <button className="icon-btn glass" onClick={() => globe.current?.flyTo(HOME)} aria-label="Back to India">
          <Compass size={16} />
        </button>
      </div>

      <button className="globe-dive" onClick={dive} disabled={diving}>
        <ArrowDownToLine size={15} /> {place ? 'Dive to my place' : 'Dive down'}
      </button>

      {scale && (
        <div className="field-legend">
          <b>
            {scale.label} ({scale.unit})
          </b>
          <i style={{ background: `linear-gradient(90deg, ${scale.stops.map(([v, c]) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0.35, c[3] / 255)}) ${((v - scale.stops[0][0]) / span) * 100}%`).join(', ')})` }} />
          <span>
            {scale.ticks.map((t) => (
              <small key={t} style={{ left: `${((t - scale.stops[0][0]) / span) * 100}%` }}>
                {t}
              </small>
            ))}
          </span>
        </div>
      )}
    </div>
  )
}
