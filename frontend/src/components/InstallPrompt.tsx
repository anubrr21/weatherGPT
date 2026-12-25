import { BellRing, Compass, Download, EllipsisVertical, MonitorDown, Share, SquarePlus, X } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { device, inApp, runInstall, useInstallMethod, type InstallMethod } from '../lib/install'
import { isNative, notificationPermission, requestNotificationPermission, sendTestPush } from '../lib/native'
import { linkWebPush, webPushSupported } from '../lib/webpush'
import './install.css'

type Sheet = 'install' | 'notify' | 'blocked' | 'linking' | 'done'

const DAY = 86_400_000
const LATER = { install: 'weathergpt:install-later', notify: 'weathergpt:notify-later' }

const snoozed = (key: string) => {
  try {
    return Number(localStorage.getItem(key) ?? 0) > Date.now()
  } catch {
    return false
  }
}

const snooze = (key: string, days: number) => {
  try {
    localStorage.setItem(key, String(Date.now() + days * DAY))
  } catch {
    return
  }
}

const STEPS: Record<Exclude<InstallMethod, 'prompt' | null>, ReactNode[]> = {
  ios: [
    <>
      Tap <Share size={15} aria-hidden /> <b>Share</b> in your browser. If you don't see it, tap <b>•••</b> first.
    </>,
    <>
      Scroll down and tap <SquarePlus size={15} aria-hidden /> <b>Add to Home Screen</b>.
    </>,
    <>
      Tap <b>Add</b>, then open WeatherGPT from your Home Screen.
    </>,
  ],
  'open-safari': [
    <>
      Open this app's menu and choose <Compass size={15} aria-hidden /> <b>Open in Safari</b> or <b>Open in browser</b>.
    </>,
    <>
      In Safari, tap <Share size={15} aria-hidden /> <b>Share</b>, then <b>Add to Home Screen</b>.
    </>,
  ],
  'open-chrome': [
    <>
      Tap <EllipsisVertical size={15} aria-hidden /> and choose <b>Open in Chrome</b> or <b>Open in browser</b>.
    </>,
    <>
      Then tap <b>Install app</b> when WeatherGPT offers it.
    </>,
  ],
  'android-menu': [
    <>
      Open the <EllipsisVertical size={15} aria-hidden /> <b>menu</b> in your browser.
    </>,
    <>
      Tap <b>Install app</b> or <b>Add to Home screen</b>.
    </>,
  ],
  'mac-dock': [
    <>
      In the menu bar, choose <b>File</b>, then <MonitorDown size={15} aria-hidden /> <b>Add to Dock</b>.
    </>,
    <>
      Click <b>Add</b>, then open WeatherGPT from your Dock.
    </>,
  ],
}

export default function InstallPrompt({ ready, hidden }: { ready: boolean; hidden: boolean }) {
  const method = useInstallMethod()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const [settled, setSettled] = useState(false)
  const [offered, setOffered] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (isNative || !ready) return
    let wait = 0
    const poll = window.setInterval(() => {
      if (document.querySelector('.intro')) return
      clearInterval(poll)
      wait = window.setTimeout(() => setSettled(true), device === 'android' && !inApp() ? 3500 : 1500)
    }, 300)
    return () => {
      clearInterval(poll)
      clearTimeout(wait)
    }
  }, [ready])

  useEffect(() => {
    if (!settled || offered || hidden) return
    if (method && !snoozed(LATER.install)) {
      setOffered(true)
      setSheet('install')
      return
    }
    if (!webPushSupported() || snoozed(LATER.notify)) return
    let stale = false
    notificationPermission().then((permission) => {
      if (stale || permission === 'granted' || permission === 'unsupported') return
      if (permission === 'denied' && !inApp()) return
      setOffered(true)
      setSheet(permission === 'denied' ? 'blocked' : 'notify')
    })
    return () => {
      stale = true
    }
  }, [settled, offered, hidden, method])

  useEffect(() => {
    const open = () => {
      setOffered(true)
      setProblem(null)
      setSheet('install')
    }
    window.addEventListener('weathergpt:install', open)
    return () => window.removeEventListener('weathergpt:install', open)
  }, [])

  const close = useCallback(() => {
    if (sheet === 'install') snooze(LATER.install, 3)
    if (sheet === 'notify' || sheet === 'blocked') snooze(LATER.notify, 3)
    setSheet(null)
  }, [sheet])

  useEffect(() => {
    if (!sheet) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet, close])

  useEffect(() => {
    if (sheet !== 'done') return
    const id = window.setTimeout(() => setSheet(null), 8000)
    return () => clearTimeout(id)
  }, [sheet])

  if (!sheet || hidden || (sheet === 'install' && !method)) return null

  const install = async () => {
    const accepted = await runInstall()
    if (!accepted) snooze(LATER.install, 3)
    setSheet(null)
  }

  const allow = async () => {
    setBusy(true)
    setProblem(null)
    try {
      const permission = await requestNotificationPermission()
      if (permission !== 'granted') {
        snooze(LATER.notify, 3)
        setSheet(permission === 'denied' ? 'blocked' : null)
        return
      }
      const linked = linkWebPush().then(async (ok) => {
        if (!ok) throw new Error('not linked')
        window.setTimeout(() => sendTestPush().catch(() => undefined), 4000)
      })
      const slow = window.setTimeout(() => {
        setBusy(false)
        setSheet((now) => (now === 'notify' ? 'linking' : now))
      }, 6000)
      try {
        await linked
        setSheet((now) => (now === 'notify' || now === 'linking' ? 'done' : now))
      } finally {
        clearTimeout(slow)
      }
    } catch {
      setSheet((now) => (now === 'linking' ? 'notify' : now))
      setProblem('Something went wrong. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  const steps = sheet === 'install' && method && method !== 'prompt' ? STEPS[method] : null
  const copy = {
    install: {
      title: 'Get the WeatherGPT app',
      text:
        device === 'ios'
          ? 'Add it to your Home Screen to get rain and warning alerts on your iPhone or iPad.'
          : 'Opens in one tap, works offline, and warns you before bad weather arrives.',
    },
    notify: { title: 'Get warned before the weather hits', text: 'Official IMD and NDMA warnings, rain about to start and a morning briefing for your places, even when the app is closed.' },
    blocked: { title: 'Notifications are blocked', text: 'You will miss weather warnings for your places. To turn them on:' },
    linking: { title: 'Almost there', text: 'Your browser is finishing the setup. You can keep using the app, and a test notification will arrive shortly.' },
    done: { title: 'Notifications are on', text: 'A test one arrives in a few seconds. You can choose what you get in your profile.' },
  }[sheet]

  const settings =
    device === 'ios'
      ? ['Open the iPhone Settings app and tap Notifications.', 'Choose WeatherGPT and turn on Allow Notifications.']
      : device === 'android'
        ? ['Hold the WeatherGPT icon and tap App info.', 'Tap Notifications and turn them on.']
        : ['Open the site settings from the icon beside the address, or the app menu.', 'Set Notifications to Allow, then reload WeatherGPT.']

  return (
    <section className={`install-sheet ${sheet}`} role="dialog" aria-labelledby="install-title" aria-describedby="install-text">
      <img src="/icons/icon-192.png" width={64} height={64} alt="" />
      <div className="install-copy" aria-live="polite">
        <h2 id="install-title">{copy.title}</h2>
        <p id="install-text">{copy.text}</p>
      </div>
      <button className="icon-btn install-close" onClick={close} aria-label="Close">
        <X size={16} />
      </button>
      {(steps || sheet === 'blocked') && (
        <ol>
          {(steps ?? settings).map((step, i) => (
            <li key={i}>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      )}
      {problem && (
        <p className="install-problem" role="alert">
          {problem}
        </p>
      )}
      {sheet !== 'done' && sheet !== 'linking' && (
        <div className="install-row">
          <button className="install-later" onClick={close}>
            {steps || sheet === 'blocked' ? 'Got it' : 'Not now'}
          </button>
          {sheet === 'install' && method === 'prompt' && (
            <button className="install-go" onClick={install}>
              <Download size={16} /> Install app
            </button>
          )}
          {sheet === 'notify' && (
            <button className="install-go" onClick={allow} disabled={busy}>
              <BellRing size={16} /> {busy ? 'Turning on…' : 'Turn on alerts'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
