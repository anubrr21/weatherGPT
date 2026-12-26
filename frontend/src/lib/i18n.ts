import { Fragment, createElement, isValidElement, useSyncExternalStore, type ReactNode } from 'react'

type Dictionary = Record<string, string>

interface Pattern {
  test: RegExp
  order: number[]
  out: string
}

const FILES = import.meta.glob<Dictionary>('../locales/*.json', { import: 'default' })
const NUMBER = /\d+(?:[.,:]\d+)*/g
const LETTERS = /\p{L}{2}/u
const LIMIT = 4000
const DATE_WORD = /\b(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat|Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec|am|pm)\b/g

let current = 'en'
let words: Map<string, string> | null = null
let patterns: Pattern[] = []
let answers = new Map<string, string>()
const listeners = new Set<() => void>()

const fill = (template: string, values: string[]) => template.replace(/\{(\d+)\}/g, (all, i: string) => values[Number(i)] ?? all)
const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function build(dictionary: Dictionary) {
  words = new Map(Object.entries(dictionary))
  patterns = []
  for (const [key, out] of words) {
    if (!key.includes('{0}')) continue
    const order: number[] = []
    const body = key
      .split(/(\{\d+\})/)
      .map((part) => {
        const slot = part.match(/^\{(\d+)\}$/)
        if (!slot) return plain(part)
        order.push(Number(slot[1]))
        return '(.+?)'
      })
      .join('')
    const fixed = key.replace(/\{\d+\}/g, '')
    if (LETTERS.test(fixed) && fixed.trim().length > 3) patterns.push({ test: new RegExp(`^${body}$`, 's'), order, out })
  }
  patterns.sort((a, b) => b.test.source.length - a.test.source.length)
}

function find(text: string, deep: boolean): string | null {
  const exact = words!.get(text)
  if (exact !== undefined) return exact
  const numbers: string[] = []
  const shape = text.replace(NUMBER, (n) => `{${numbers.push(n) - 1}}`)
  if (numbers.length) {
    const hit = words!.get(shape)
    if (hit !== undefined) return fill(hit, numbers)
  }
  const bare = text.replace(DATE_WORD, '')
  if (bare !== text && !/\p{L}/u.test(bare)) return text.replace(DATE_WORD, (word) => words!.get(word) ?? words!.get(word.slice(0, 3)) ?? word)
  if (!deep) return null
  if (text.length < 400) {
    for (const { test, order, out } of patterns) {
      const match = test.exec(text)
      if (!match) continue
      const values: string[] = []
      order.forEach((slot, i) => (values[slot] = lookup(match[i + 1], false) ?? match[i + 1]))
      return fill(out, values)
    }
  }
  for (const mark of [' · ', '\n', ' | ', '. ']) {
    if (!text.includes(mark)) continue
    const parts = text.split(mark)
    const done = parts.map((part, i) => {
      if (!LETTERS.test(part)) return part
      const whole = mark === '. ' && i < parts.length - 1 ? lookup(`${part}.`, true)?.replace(/[.।۔]$/, '') : null
      return whole ?? lookup(part, true)
    })
    if (done.some((part, i) => part !== null && part !== parts[i])) return done.map((part, i) => part ?? parts[i]).join(mark)
  }
  const list = text.split(/(, and |, | and )/)
  if (list.length > 1 && list.length < 14) {
    const done = list.map((part, i) => (i % 2 ? (part === ', ' ? part : (words!.get('{0} and {1}') ?? '{0}, {1}').replace(/\{\d\}/g, '')) : lookup(part, false)))
    if (done.every((part) => part !== null)) return done.join('')
  }
  return null
}

function lookup(text: string, deep: boolean): string | null {
  const trimmed = text.trim()
  if (!LETTERS.test(trimmed)) return null
  const lead = trimmed.match(/^(?:[·,(–-]\s*)+/)?.[0] ?? ''
  const inner = lead ? lookup(trimmed.slice(lead.length), deep) : null
  const found = find(trimmed, deep) ?? (inner === null ? null : lead + inner)
  return found === null ? null : text.replace(trimmed, () => found)
}

const MEASURE = /[-−+]?\d[\d.,:]*(?:\s?[–-]\s?[-−]?\d[\d.,:]*)?\s?(?:°C?|%|[A-Za-zµ][A-Za-z/³²]*)/g
const flow = (text: string) => (current === 'ur' ? text.replace(MEASURE, (m) => `\u2066${m}\u2069`) : text)

export function tr(text: string): string {
  if (!words || !text) return text
  const kept = answers.get(text)
  if (kept !== undefined) return kept
  const found = lookup(text, true)
  if (found === null && import.meta.env.VITE_COLLECT) ((window as unknown as { __missing: Set<string> }).__missing ??= new Set()).add(text)
  if (answers.size > LIMIT) answers = new Map()
  const out = found === null ? text : flow(found)
  answers.set(text, out)
  return out
}

export function ts<T>(value: T): T {
  return typeof value === 'string' ? (tr(value) as T) : value
}

export function tx(template: string, values: unknown[]): string
export function tx(template: string, values: ReactNode[]): ReactNode
export function tx(template: string, values: unknown[]): ReactNode {
  const whole = words?.get(template.trim())
  const out = whole === undefined ? template : template.replace(template.trim(), () => whole)
  if (words && whole === undefined && import.meta.env.VITE_COLLECT) ((window as unknown as { __missing: Set<string> }).__missing ??= new Set()).add(template)
  if (!values.some((v) => isValidElement(v) || Array.isArray(v))) return flow(out.replace(/\{(\d+)\}/g, (_, i: string) => shown(values[Number(i)])).replace(/[\u2066\u2069]/g, ''))
  return createElement(Fragment, null, ...out.split(/(\{\d+\})/).map((part) => (/^\{\d+\}$/.test(part) ? (values[Number(part.slice(1, -1))] as ReactNode) : part)))
}

const shown = (value: unknown) => (value === null || value === undefined || typeof value === 'boolean' ? '' : String(value))

export function tip<T>(value: T): T {
  if (!words || typeof value !== 'string') return value
  return value
    .split(/(<[^>]+>)/)
    .map((part) => (part.startsWith('<') ? part : tr(part)))
    .join('') as T
}

export const uiLanguage = () => current
const DATES = new Map<string, string>()

export function uiLocale() {
  let locale = DATES.get(current)
  if (!locale) {
    locale = current !== 'en' && Intl.DateTimeFormat.supportedLocalesOf([current]).length ? `${current}-IN-u-nu-latn` : 'en-IN'
    DATES.set(current, locale)
  }
  return locale
}

export async function setUiLanguage(code: string) {
  const load = FILES[`../locales/${code}.json`] as (() => Promise<Dictionary>) | undefined
  const next = load ? code : 'en'
  if (next === current && (next === 'en' || words)) return
  const dictionary = load ? await load().catch(() => null) : null
  if (load && !dictionary) return
  current = next
  answers = new Map()
  if (dictionary) build(dictionary)
  else {
    words = null
    patterns = []
  }
  document.documentElement.lang = next
  document.documentElement.dir = next === 'ur' ? 'rtl' : 'ltr'
  listeners.forEach((l) => l())
}

export const useUiLanguage = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => current,
  )
