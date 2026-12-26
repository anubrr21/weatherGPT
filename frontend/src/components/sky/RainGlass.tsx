import { useEffect, useRef } from 'react'

interface Runner {
  x: number
  y: number
  r: number
  speed: number
  pause: number
}

function bead(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stretch = 1) {
  const g = ctx.createRadialGradient(x - r * 0.3, y + r * 0.45, r * 0.05, x, y, r)
  g.addColorStop(0, 'rgba(255,255,255,0.5)')
  g.addColorStop(0.45, 'rgba(205,224,255,0.13)')
  g.addColorStop(0.85, 'rgba(10,20,44,0.26)')
  g.addColorStop(1, 'rgba(10,20,44,0)')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.ellipse(x, y, r, r * stretch, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,0.72)'
  ctx.beginPath()
  ctx.arc(x - r * 0.3, y - r * 0.36 * stretch, Math.max(0.5, r * 0.16), 0, Math.PI * 2)
  ctx.fill()
}

export default function RainGlass({ amount }: { amount: number }) {
  const holder = useRef<HTMLCanvasElement>(null)
  const level = useRef(amount)
  level.current = amount
  const active = amount > 0.02

  useEffect(() => {
    const canvas = holder.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !active) return
    const glass = document.createElement('canvas')
    const wet = glass.getContext('2d')
    if (!wet) return
    let w = 0
    let h = 0
    let runners: Runner[] = []
    let raf = 0
    let last = 0
    let owed = 0

    const spawn = (first = false): Runner => ({ x: Math.random() * w, y: first ? Math.random() * h * 0.8 : -10, r: 3.4 + Math.random() * 3.4, speed: 50 + Math.random() * 150, pause: Math.random() * (first ? 2 : 5) })

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      w = canvas.clientWidth
      h = canvas.clientHeight
      for (const [c, target] of [
        [canvas, ctx],
        [glass, wet],
      ] as const) {
        c.width = Math.max(1, w * dpr)
        c.height = Math.max(1, h * dpr)
        target.setTransform(dpr, 0, 0, dpr, 0, 0)
      }
      const start = Math.round(((w * h) / 5200) * level.current)
      for (let i = 0; i < start; i++) bead(wet, Math.random() * w, Math.random() * h, 0.8 + Math.random() ** 3 * 3.4)
      runners = Array.from({ length: Math.min(14, Math.max(3, Math.round(w / 90))) }, () => spawn(true))
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (now - last < 30) return
      const dt = Math.min((now - last) / 1000, 0.06)
      last = now
      owed += dt * ((w * h) / 21000) * level.current
      while (owed > 1) {
        owed -= 1
        bead(wet, Math.random() * w, Math.random() * h, 0.8 + Math.random() ** 3 * 3.2)
      }
      ctx.clearRect(0, 0, w, h)
      const moving = Math.ceil(runners.length * Math.min(1, level.current + 0.25))
      for (let i = 0; i < moving; i++) {
        const d = runners[i]
        if (d.pause > 0) {
          d.pause -= dt
        } else {
          const from = d.y
          d.y += d.speed * dt
          d.x += Math.sin(d.y / 23 + i) * 0.35
          wet.globalCompositeOperation = 'destination-out'
          wet.lineCap = 'round'
          wet.lineWidth = d.r * 1.9
          wet.beginPath()
          wet.moveTo(d.x, from - d.r)
          wet.lineTo(d.x, d.y)
          wet.stroke()
          wet.globalCompositeOperation = 'source-over'
          if (Math.random() < 0.16) bead(wet, d.x + (Math.random() - 0.5) * 2, from - d.r * 2.4, 0.7 + Math.random() * 1.1)
          if (Math.random() < 0.006) d.pause = 0.3 + Math.random() * 1.6
          if (d.y > h + 14) runners[i] = spawn()
        }
      }
      ctx.drawImage(glass, 0, 0, w, h)
      for (let i = 0; i < moving; i++) if (runners[i].y > -8) bead(ctx, runners[i].x, runners[i].y, runners[i].r, runners[i].pause > 0 ? 1.05 : 1.35)
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [active])

  return <canvas ref={holder} className={`rain-glass ${active ? 'on' : ''}`} aria-hidden="true" />
}
