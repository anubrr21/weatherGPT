import { Capacitor } from '@capacitor/core'
import { useSyncExternalStore } from 'react'

interface InstallEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export type Device = 'ios' | 'android' | 'desktop'
export type InstallMethod = 'prompt' | 'ios' | 'open-safari' | 'open-chrome' | 'android-menu' | 'mac-dock' | null

const INSTALLED = 'weathergpt:installed'
const agent = navigator.userAgent
const touchMac = /Macintosh/.test(agent) && navigator.maxTouchPoints > 1

export const device: Device = /android/i.test(agent) ? 'android' : /iphone|ipad|ipod/i.test(agent) || touchMac ? 'ios' : 'desktop'

const embedded = /FBAN|FBAV|FB_IAB|Instagram|Line\/|; wv\)|Snapchat|LinkedInApp/i.test(agent)
const macSafari = device === 'desktop' && /Macintosh.*Version\/(\d+).*Safari/.test(agent) && !/Chrome|Chromium|Edg/.test(agent) && Number(/Version\/(\d+)/.exec(agent)?.[1]) >= 17

let offer: InstallEvent | null = null
let version = 0
const listeners = new Set<() => void>()

const changed = () => {
  version += 1
  listeners.forEach((fn) => fn())
}

const flag = (value?: '1' | null) => {
  try {
    if (value === undefined) return localStorage.getItem(INSTALLED) === '1'
    if (value) localStorage.setItem(INSTALLED, value)
    else localStorage.removeItem(INSTALLED)
  } catch {
    return false
  }
  return Boolean(value)
}

export const inApp = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true

export function watchInstall() {
  if (Capacitor.isNativePlatform()) return
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    offer = event as InstallEvent
    flag(null)
    changed()
  })
  window.addEventListener('appinstalled', () => {
    offer = null
    flag('1')
    changed()
  })
}

export function installMethod(): InstallMethod {
  if (Capacitor.isNativePlatform() || inApp()) return null
  if (offer) return 'prompt'
  if (embedded) return device === 'ios' ? 'open-safari' : device === 'android' ? 'open-chrome' : null
  if (device === 'ios') return 'ios'
  if (flag()) return null
  if (device === 'android') return 'android-menu'
  return macSafari ? 'mac-dock' : null
}

export async function runInstall(): Promise<boolean> {
  if (!offer) return false
  const current = offer
  offer = null
  try {
    await current.prompt()
    const { outcome } = await current.userChoice
    return outcome === 'accepted'
  } catch {
    return false
  } finally {
    changed()
  }
}

export function useInstallMethod(): InstallMethod {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => version,
  )
  return installMethod()
}

export const askToInstall = () => window.dispatchEvent(new Event('weathergpt:install'))
