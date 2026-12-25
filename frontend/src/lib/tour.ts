import english from '../tour/en.json'
import { inApp } from './install'

export type TourText = typeof english
export type StepId = keyof TourText['steps']
export type PartId = keyof TourText['parts']
export type Panel = 'chat' | 'search' | 'profile' | 'bell'
export type TourView = 'weather' | 'work' | 'trip' | 'maps' | 'cyclones' | 'lightning' | 'accuracy'

export interface TourStop {
  view: TourView
  panel?: Panel
}

export interface Step extends TourStop {
  id: StepId
  part: PartId
  target: string
  instead?: string
  quick?: boolean
}

export const PARTS: PartId[] = ['weather', 'chat', 'explore', 'you']

export const STEPS: Step[] = [
  { id: 'place', part: 'weather', view: 'weather', target: '.topbar .place', quick: true },
  { id: 'search', part: 'weather', view: 'weather', panel: 'search', target: '.search-panel' },
  { id: 'now', part: 'weather', view: 'weather', target: '.hud', quick: true },
  { id: 'warnings', part: 'weather', view: 'weather', target: '.stage > .ribbon', quick: true },
  { id: 'briefing', part: 'weather', view: 'weather', target: '.insights' },
  { id: 'dial', part: 'weather', view: 'weather', target: '.dial', quick: true },
  { id: 'days', part: 'weather', view: 'weather', target: '.days' },
  { id: 'radar', part: 'weather', view: 'weather', target: '.radar' },
  { id: 'refresh', part: 'weather', view: 'weather', target: '.topbar [aria-label="Refresh"]' },
  { id: 'ask', part: 'chat', view: 'weather', target: '.ask-fab, .chat-dock', quick: true },
  { id: 'type', part: 'chat', view: 'weather', panel: 'chat', target: '.composer-box' },
  { id: 'mic', part: 'chat', view: 'weather', panel: 'chat', target: '.composer-box .mic', quick: true },
  { id: 'reply', part: 'chat', view: 'weather', panel: 'chat', target: '.chat-speak' },
  { id: 'language', part: 'chat', view: 'weather', panel: 'chat', target: '.lang-select', quick: true },
  { id: 'history', part: 'chat', view: 'weather', panel: 'chat', target: '.chat-head [aria-label="Chat history"]' },
  { id: 'tabs', part: 'explore', view: 'weather', target: '.views', quick: true },
  { id: 'trip', part: 'explore', view: 'trip', target: '.trip-form', quick: true },
  { id: 'modes', part: 'explore', view: 'trip', target: '.trip-modes' },
  { id: 'maps', part: 'explore', view: 'maps', target: '.map-fields', quick: true },
  { id: 'maptime', part: 'explore', view: 'maps', target: '.map-time', instead: '.map-fields' },
  { id: 'cyclones', part: 'explore', view: 'cyclones', target: '.cy-official, .cy-calm, .cy-head' },
  { id: 'lightning', part: 'explore', view: 'lightning', target: '.lt-hero, .cy-head' },
  { id: 'accuracy', part: 'explore', view: 'accuracy', target: '.acc-hero, .cy-head' },
  { id: 'bell', part: 'you', view: 'weather', panel: 'bell', target: '.bell-panel', quick: true },
  { id: 'profile', part: 'you', view: 'weather', target: '.topbar [aria-label="Your profile"]' },
  { id: 'role', part: 'you', view: 'weather', panel: 'profile', target: '[data-tour="role"]', quick: true },
  { id: 'work', part: 'you', view: 'work', target: '.views' },
  { id: 'saved', part: 'you', view: 'weather', panel: 'profile', target: '[data-tour="saved"]' },
  { id: 'notify', part: 'you', view: 'weather', panel: 'profile', target: '.notify-prefs', quick: true },
  { id: 'family', part: 'you', view: 'weather', panel: 'profile', target: '.family-phones' },
  { id: 'saver', part: 'you', view: 'weather', panel: 'profile', target: '.data-saver' },
]

const FILES = import.meta.glob<TourText>(['../tour/*.json', '!../tour/en.json'], { import: 'default' })

export const ENGLISH = english

export async function tourText(code: string): Promise<TourText> {
  const load = FILES[`../tour/${code}.json`]
  return load ? load() : english
}

export const fillIn = (text: string, values: Record<string, number>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''))

const KEY = 'weathergpt:tour'

export interface Progress {
  state: 'later' | 'paused' | 'done'
  steps?: StepId[]
  at?: number
  installed?: boolean
}

export function readProgress(): Progress | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Progress | null
    if (!saved || saved.state !== 'paused') return saved
    const known = Array.isArray(saved.steps) && saved.steps.length > 0 && saved.steps.every((id) => STEPS.some((s) => s.id === id))
    return known && typeof saved.at === 'number' && saved.at >= 0 && saved.at < saved.steps!.length ? saved : { ...saved, state: 'later' }
  } catch {
    return null
  }
}

export function writeProgress(progress: Omit<Progress, 'installed'>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...progress, installed: inApp() || Boolean(readProgress()?.installed) }))
  } catch {
    return
  }
}

export function firstOpening() {
  const saved = readProgress()
  if (!saved) return true
  return saved.state === 'later' && inApp() && !saved.installed
}

export const startTour = () => window.dispatchEvent(new Event('weathergpt:tour'))
