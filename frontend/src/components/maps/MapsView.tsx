import { uiLocale } from '../../lib/i18n'
import { AlertTriangle, Cloud, CloudRain, Gauge, Globe2, Loader2, Map as MapIcon, Pause, Play, RefreshCw, Satellite, Thermometer, Wind } from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { globeSupported } from '../../lib/globe/engine'
import { severityColor } from '../../lib/lightning'
import { frameLabel, mapApi, type FieldData, type FieldKey, type WarningMap } from '../../lib/maps'
import { grouped as groupReports, kindOf, openReport, pinHtml, type SkyReport } from '../../lib/reports'
import type { Place } from '../../lib/types'
import '../reports/reports.css'
import FieldMap from './FieldMap'

const GlobeMap = lazy(() => import('../globe/GlobeMap'))
const MODE = 'weathergpt:map-mode'

const firstMode = (lite: boolean) => {
  if (!globeSupported()) return 'flat'
  try {
    return localStorage.getItem(MODE) ?? (lite ? 'flat' : 'globe')
  } catch {
    return 'globe'
  }
}

interface Props {
  place: Place | null
  online: boolean
  lite: boolean
  reports: SkyReport[]
}

const FIELDS: { key: FieldKey; label: string; icon: typeof Wind }[] = [
  { key: 'wind', label: 'Wind', icon: Wind },
  { key: 'temp', label: 'Temperature', icon: Thermometer },
  { key: 'rain', label: 'Rain', icon: CloudRain },
  { key: 'cloud', label: 'Clouds', icon: Cloud },
  { key: 'pressure', label: 'Pressure', icon: Gauge },
]

const SEVERITY_ORDER = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown']

export default function MapsView({ place, online, lite, reports }: Props) {
  const [data, setData] = useState<FieldData | null>(null)
  const [warnings, setWarnings] = useState<WarningMap | null>(null)
  const [field, setField] = useState<FieldKey>('wind')
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [showWarnings, setShowWarnings] = useState(true)
  const [particles, setParticles] = useState(!lite)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mode, setModeState] = useState(() => firstMode(lite))
  const [broken, setBroken] = useState(() => !globeSupported())
  const [live, setLive] = useState(() => !document.querySelector('.tour'))
  const [focus, setFocus] = useState<{ lat: number; lon: number } | null>(null)
  const [cloudTimes, setCloudTimes] = useState<number[]>([])
  const [cloudFrame, setCloudFrame] = useState(0)
  const [history, setHistory] = useState(false)
  const globe = mode === 'globe' && !broken
  const showLive = globe && live

  const setMode = (next: string) => {
    setModeState(next)
    setFocus(null)
    setPlaying(false)
    try {
      localStorage.setItem(MODE, next)
    } catch {
      return
    }
  }

  const load = useCallback(async () => {
    if (!online) return
    setLoading(true)
    setError(null)
    try {
      const [fields, alerts] = await Promise.all([mapApi.fields(), mapApi.warnings().catch(() => null)])
      setData(Array.isArray(fields.times) && fields.fields ? fields : null)
      setWarnings(alerts && Array.isArray(alerts.warnings) ? alerts : null)
      const now = Date.now()
      const nearest = fields.times.reduce((best, t, k) => (Math.abs(new Date(t).getTime() - now) < Math.abs(new Date(fields.times[best]).getTime() - now) ? k : best), 0)
      setFrame(nearest)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [online])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!playing || !data || showLive) return
    const id = window.setInterval(() => setFrame((f) => (f + 1) % data.times.length), 900)
    return () => window.clearInterval(id)
  }, [playing, data, showLive])

  useEffect(() => {
    if (!playing || !showLive || cloudTimes.length < 2) return
    const last = cloudTimes.length - 1
    let raf = 0
    let before = performance.now()
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - before) / 1000)
      before = now
      setCloudFrame((f) => (f >= last + 0.9 ? 0 : f + dt * 1.25))
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, showLive, cloudTimes.length])

  const grouped = useMemo(() => {
    if (!warnings) return []
    return [...warnings.warnings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity ?? 'Unknown') - SEVERITY_ORDER.indexOf(b.severity ?? 'Unknown') || a.event.localeCompare(b.event))
  }, [warnings])

  const markers = useMemo(
    () =>
      groupReports(reports, 0.8).map((g) => ({
        id: String(g.top.id),
        lat: g.lat,
        lon: g.lon,
        node: <button aria-label={kindOf(g.top.kind).says} onClick={() => openReport(g.top.id)} dangerouslySetInnerHTML={{ __html: pinHtml(g) }} />,
      })),
    [reports],
  )

  const hoursAhead = data ? Math.round((new Date(data.times[frame]).getTime() - Date.now()) / 3600000) : 0

  return (
    <div className="cy maps">
      <header className="trip-head cy-head">
        <h1>Weather map</h1>
        <p>India's wind, temperature, rain, cloud and pressure for the next 48 hours, with every live official warning drawn where it applies.</p>
        <button className="icon-btn glass" onClick={load} disabled={loading || !online} aria-label="Refresh map">
          {loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
        </button>
      </header>

      {!online && <p className="trip-error">The weather map needs a connection.</p>}
      {error && <p className="trip-error">{error}</p>}

      {!broken && (
        <div className="map-mode" role="radiogroup" aria-label="Map type">
          <button role="radio" aria-checked={globe} className={globe ? 'on' : ''} onClick={() => setMode('globe')}>
            <Globe2 size={15} /> 3D globe
          </button>
          <button role="radio" aria-checked={!globe} className={globe ? '' : 'on'} onClick={() => setMode('flat')}>
            <MapIcon size={15} /> Flat map
          </button>
        </div>
      )}

      <div className="chips map-fields" role="radiogroup" aria-label="Map layer">
        {globe && (
          <button role="radio" aria-checked={live} className={live ? 'on' : ''} onClick={() => setLive(true)}>
            <Satellite size={14} /> Live clouds
          </button>
        )}
        {FIELDS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            role="radio"
            aria-checked={!showLive && field === key}
            className={!showLive && field === key ? 'on' : ''}
            onClick={() => {
              setField(key)
              setLive(false)
            }}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {globe ? (
        <Suspense fallback={<div className="globe globe-canvas" />}>
          <GlobeMap
            data={data}
            field={live ? null : field}
            frame={frame}
            moving={particles}
            cloudAt={Math.min(cloudFrame, Math.max(0, cloudTimes.length - 1))}
            onClouds={(times) => {
              setCloudTimes(times)
              setCloudFrame(times.length - 1)
            }}
            wantHistory={history}
            warnings={warnings?.warnings ?? []}
            showWarnings={showWarnings}
            place={place}
            lite={lite}
            markers={markers}
            onDive={(at) => {
              setPlaying(false)
              setModeState('flat')
              setLive(false)
              setFocus(at)
            }}
            onFail={() => setBroken(true)}
          />
        </Suspense>
      ) : (
        <div className={focus ? 'map-land' : ''}>
          <FieldMap data={data} field={field} frame={frame} particles={particles && field === 'wind'} warnings={warnings?.warnings ?? []} showWarnings={showWarnings} place={place} focus={focus} reports={reports} />
        </div>
      )}

      {showLive && cloudTimes.length > 0 && (
        <div className="map-time">
          <button
            className="icon-btn glass"
            onClick={() => {
              setHistory(true)
              setPlaying((p) => !p)
            }}
            aria-label={playing ? 'Pause' : 'Play the last hours'}
          >
            {playing && cloudTimes.length < 2 ? <Loader2 size={16} className="spin" /> : playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(1, cloudTimes.length - 1)}
            step={0.01}
            value={cloudTimes.length > 1 ? Math.min(cloudFrame, cloudTimes.length - 1) : 1}
            onPointerDown={() => setHistory(true)}
            onChange={(e) => {
              setPlaying(false)
              setCloudFrame(Number(e.target.value))
            }}
            aria-label="Satellite time"
          />
          <span>
            <b>{frameLabel(new Date(cloudTimes[Math.min(cloudTimes.length - 1, Math.round(cloudFrame))]).toISOString())}</b>
            <small>satellite picture</small>
          </span>
        </div>
      )}

      {data && !showLive && (
        <div className="map-time">
          <button className="icon-btn glass" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Play forecast'}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <input type="range" min={0} max={data.times.length - 1} value={frame} onChange={(e) => setFrame(Number(e.target.value))} aria-label="Forecast time" />
          <span>
            <b>{frameLabel(data.times[frame])}</b>
            <small>{hoursAhead === 0 ? 'now' : hoursAhead > 0 ? `in ${hoursAhead} h` : `${-hoursAhead} h ago`}</small>
          </span>
        </div>
      )}

      <div className="chips">
        <label className="switch">
          <input type="checkbox" checked={showWarnings} onChange={(e) => setShowWarnings(e.target.checked)} />
          <span>Official warnings</span>
        </label>
        {field === 'wind' && !showLive && (
          <label className="switch">
            <input type="checkbox" checked={particles} onChange={(e) => setParticles(e.target.checked)} />
            <span>Moving wind</span>
          </label>
        )}
      </div>
      {showLive && <p className="trip-source">Clouds over Asia from the Himawari weather satellite, a new picture every 10 minutes. Clouds elsewhere are from the previous day. Images: NASA GIBS and JMA.</p>}
      {data && !showLive && <p className="trip-source">{data.source}. Hover or tap the map for values. Generated {new Date(data.generated).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}.</p>}

      {warnings && (
        <section className="trip-card">
          <h3>
            <AlertTriangle size={15} /> {warnings.count} official warning{warnings.count === 1 ? '' : 's'} in force across India
          </h3>
          <div className="map-counts">
            {warnings.by_event.map(([event, count]) => (
              <span key={event}>
                <b>{count}</b> {event}
              </span>
            ))}
          </div>
          <ul className="lt-warnings">
            {grouped.map((w) => (
              <li key={w.id}>
                <div className="map-warning">
                  <i style={{ background: severityColor(w.severity) }} />
                  <span>
                    <b>
                      {w.event} · {w.areas.join(', ').slice(0, 120)}
                    </b>
                    <small>
                      {w.severity} · {(w.issuer ?? '').replace(/^.*\(/, '').replace(/\)$/, '')}
                      {w.expires ? ` · until ${frameLabel(w.expires)}` : ''}
                    </small>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="trip-source">NDMA SACHET common alerting feed: IMD, Central Water Commission and state disaster management authorities, each drawn with its own warning polygon.</p>
        </section>
      )}
    </div>
  )
}
