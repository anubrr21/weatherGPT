import { clientId } from './live'

const BASE = import.meta.env.VITE_API_BASE ?? ''
const KEY = 'weathergpt:heard'
const DAY = 864e5
export const OPEN_FEEDBACK = 'weathergpt:feedback'
export const ASK_AFTER_MS = 150000
export const ASK_AFTER_STEPS = 4

export const TAGS = ['Easy to use', 'Good information', 'Looks great', 'The chat assistant', 'Something is wrong', 'Something is missing', 'Too slow', 'Hard to understand']
export const MOODS = ['', 'Not good', 'Could be better', "It's okay", 'Good', 'Love it']

interface Heard {
  sent?: number
  asked?: number
  times?: number
}

function heard(): Heard {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

function keep(next: Heard) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...heard(), ...next }))
  } catch {
    return
  }
}

export function mayAsk(now = Date.now()) {
  const past = heard()
  return !((past.sent ?? 0) > now - 120 * DAY) && !((past.asked ?? 0) > now - 21 * DAY) && (past.times ?? 0) < 3
}

export const asked = () => keep({ asked: Date.now(), times: (heard().times ?? 0) + 1 })

export const openFeedback = () => window.dispatchEvent(new Event(OPEN_FEEDBACK))

export async function sendFeedback(body: { stars: number; text: string; tags: string[]; email: string; page: string; language: string }) {
  const response = await fetch(`${BASE}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId(), ...body }) }).catch(() => null)
  if (!response) throw new Error('Could not send. Check your internet and try again.')
  if (response.status === 429) throw new Error('Thank you! That is a lot of feedback for one hour. Please try again later.')
  if (response.status === 422) throw new Error('Please check the email address.')
  if (!response.ok) throw new Error('Could not send right now. Please try again in a minute.')
  keep({ sent: Date.now() })
}
