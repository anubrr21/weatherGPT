import { SCALES, colorAt, sampler, type FieldData, type FieldKey } from '../maps'
import { LINE_FRAGMENT, LINE_VERTEX, SPHERE_FRAGMENT, SPHERE_VERTEX } from './shaders'

const RAD = Math.PI / 180
const FOV = 34
const FOCAL = 1 / Math.tan((FOV * RAD) / 2)
export const NEAREST = 0.045
export const FARTHEST = 4.2
const INDIA: Box = [60, 0, 104, 40]

export type Box = [number, number, number, number]
export type Vec3 = [number, number, number]

export interface Camera {
  lat: number
  lon: number
  altitude: number
}

export interface Screen {
  x: number
  y: number
  seen: boolean
}

export interface CloudFrame {
  pixels: Uint8Array
  width: number
  height: number
}

export interface Path {
  points: [number, number][]
  color: [number, number, number, number]
}

export const vector = (lat: number, lon: number): Vec3 => {
  const c = Math.cos(lat * RAD)
  return [c * Math.cos(lon * RAD), c * Math.sin(lon * RAD), Math.sin(lat * RAD)]
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))

const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180

export function sunAt(time: number): Vec3 {
  const days = time / 86400000 + 2440587.5 - 2451545
  const g = (357.529 + 0.98560028 * days) * RAD
  const l = (280.459 + 0.98564736 * days + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
  const tilt = 23.439 * RAD
  const right = Math.atan2(Math.cos(tilt) * Math.sin(l), Math.cos(l)) / RAD
  const lat = Math.asin(Math.sin(tilt) * Math.sin(l)) / RAD
  return vector(lat, wrap(right - (280.46061837 + 360.98564736629 * days)))
}

export function globeSupported() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return Boolean(gl)
  } catch {
    return false
  }
}

function build(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind) as WebGLShader
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader failed')
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'program failed')
  const spots = new Map<string, WebGLUniformLocation | null>()
  const at = (name: string) => {
    if (!spots.has(name)) spots.set(name, gl.getUniformLocation(program, name))
    return spots.get(name) ?? null
  }
  return { program, at }
}

const STRIDE = 11

export class Globe {
  camera: Camera = { lat: 14, lon: 60, altitude: 3.6 }
  onView: () => void = () => undefined
  onLost: () => void = () => undefined
  private gl: WebGL2RenderingContext
  private sphere
  private line
  private corners: WebGLBuffer
  private strip: WebGLBuffer
  private textures: WebGLTexture[] = []
  private fades = { india: 0, world: 0, near: 0, clouds: 0, field: 0, reveal: 0 }
  private ready = { india: false, world: false, near: false }
  private cloudsWanted = false
  private fieldWanted = false
  private data: FieldData | null = null
  private field: FieldKey | null = null
  private frame = 0
  private loaded = ''
  private cloudFrames: CloudFrame[] = []
  private cloudAt = 0
  private cloudLoaded = ''
  private cloudBox: Box = [55, -20, 145, 50]
  private wind = false
  private seeds: { lat: number; lon: number; age: number; life: number }[] = []
  private trail: { buffer: WebGLBuffer; vao: WebGLVertexArrayObject; count: number; slots: number; slot: number; tick: number; data: Float32Array } | null = null
  private paths: { buffer: WebGLBuffer; vao: WebGLVertexArrayObject; count: number; width: number }[] = []
  private ratio: number
  private readonly top: number
  private raf = 0
  private last = 0
  private slow = 0
  private dirty = true
  private awake = true
  private flight: { from: Camera; to: Camera; start: number; ms: number; lift: number; done?: () => void } | null = null
  private spin = { lat: 0, lon: 0 }
  private zoomTo: number | null = null
  private sun: Vec3 = sunAt(Date.now())
  private started = performance.now()
  private readonly still: boolean
  private readonly canvas: HTMLCanvasElement
  private readonly lite: boolean
  drift = true

  constructor(canvas: HTMLCanvasElement, lite: boolean) {
    this.canvas = canvas
    this.lite = lite
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('no webgl2')
    this.gl = gl
    this.still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    this.top = Math.min(window.devicePixelRatio || 1, lite ? 1.25 : 2)
    this.ratio = this.top
    this.sphere = build(gl, SPHERE_VERTEX, SPHERE_FRAGMENT)
    this.line = build(gl, LINE_VERTEX, LINE_FRAGMENT)
    this.corners = this.fill(new Float32Array([-1, -1, 3, -1, -1, 3]))
    this.strip = this.fill(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]))
    for (let i = 0; i < 9; i++) {
      this.textures.push(gl.createTexture())
      this.pixels(i, new Uint8Array([i === 0 ? 14 : 0, i === 0 ? 28 : 0, i === 0 ? 60 : 0, 255]))
    }
    canvas.addEventListener('webglcontextlost', this.lost)
    this.resize()
    this.raf = requestAnimationFrame(this.tick)
  }

  private lost = (event: Event) => {
    event.preventDefault()
    cancelAnimationFrame(this.raf)
    this.onLost()
  }

  private fill(data: Float32Array) {
    const buffer = this.gl.createBuffer()
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer)
    this.gl.bufferData(this.gl.ARRAY_BUFFER, data as Float32Array<ArrayBuffer>, this.gl.STATIC_DRAW)
    return buffer
  }

  private bind(unit: number) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit)
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.textures[unit])
  }

  private edges(repeat = false, mip = false) {
    const gl = this.gl
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  }

  private pixels(unit: number, data: Uint8Array, width = 1, height = 1) {
    this.bind(unit)
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, width, height, 0, this.gl.RGBA, this.gl.UNSIGNED_BYTE, data as Uint8Array<ArrayBuffer>)
    this.edges()
  }

  private picture(unit: number, image: TexImageSource, repeat: boolean) {
    this.bind(unit)
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGB, this.gl.RGB, this.gl.UNSIGNED_BYTE, image)
    this.gl.generateMipmap(this.gl.TEXTURE_2D)
    this.edges(repeat, true)
    const sharp = this.gl.getExtension('EXT_texture_filter_anisotropic')
    if (sharp && !this.lite) this.gl.texParameterf(this.gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 4)
    this.dirty = true
  }

  setEarth(image: TexImageSource) {
    this.picture(0, image, true)
  }

  setIndia(image: TexImageSource) {
    this.picture(1, image, false)
    this.ready.india = true
  }

  setLights(image: TexImageSource) {
    this.picture(2, image, true)
  }

  private single(unit: number, frame: CloudFrame, repeat: boolean) {
    const gl = this.gl
    this.bind(unit)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, frame.width, frame.height, 0, gl.RED, gl.UNSIGNED_BYTE, frame.pixels as Uint8Array<ArrayBuffer>)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    this.edges(repeat)
    this.dirty = true
  }

  setWorldClouds(frame: CloudFrame) {
    this.single(3, frame, true)
    this.ready.world = true
  }

  setCloudFrames(frames: CloudFrame[], box: Box) {
    this.cloudFrames = frames
    this.cloudBox = box
    this.cloudLoaded = ''
    this.ready.near = frames.length > 0
    this.dirty = true
  }

  setCloudAt(at: number) {
    this.cloudAt = at
    this.dirty = true
  }

  showClouds(on: boolean) {
    this.cloudsWanted = on
    this.dirty = true
  }

  setData(data: FieldData | null) {
    this.data = data
    this.loaded = ''
    this.dirty = true
  }

  setField(field: FieldKey | null, wind: boolean) {
    this.fieldWanted = field !== null
    if (field) this.field = field
    this.loaded = ''
    if (wind !== this.wind) this.seeds = []
    this.wind = wind && !this.still
    this.dirty = true
  }

  setFrame(frame: number, time: number) {
    this.frame = frame
    this.sun = sunAt(time)
    this.dirty = true
  }

  private loadField() {
    const { data, field } = this
    if (!data || !field) return
    const last = data.times.length - 1
    const low = clamp(Math.floor(this.frame), 0, last)
    const high = Math.min(last, low + 1)
    const key = `${field}:${low}`
    if (this.loaded === key) return
    const fresh = !this.loaded.startsWith(`${field}:`)
    this.loaded = key
    const gl = this.gl
    const scale = SCALES[field]
    const from = scale.stops[0][0]
    const to = scale.stops[scale.stops.length - 1][0]
    const values = data.fields[field === 'wind' ? 'speed' : field]
    ;[low, high].forEach((at, k) => {
      this.bind(6 + k)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, data.lons.length, data.lats.length, 0, gl.RED, gl.FLOAT, Float32Array.from(values[at], (v) => (v - from) / (to - from)))
      this.edges()
    })
    if (!fresh) return
    const ramp = new Uint8Array(256 * 4)
    for (let i = 0; i < 256; i++) colorAt(scale, from + ((to - from) * i) / 255).forEach((c, k) => (ramp[i * 4 + k] = c))
    this.pixels(8, ramp, 256, 1)
  }

  private loadClouds() {
    const count = this.cloudFrames.length
    if (!count) return
    const low = clamp(Math.floor(this.cloudAt), 0, count - 1)
    const high = Math.min(count - 1, low + 1)
    const key = `${count}:${low}`
    if (this.cloudLoaded === key) return
    this.cloudLoaded = key
    this.single(4, this.cloudFrames[low], false)
    this.single(5, this.cloudFrames[high], false)
  }

  private lineArray(buffer: WebGLBuffer) {
    const gl = this.gl
    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    const corner = gl.getAttribLocation(this.line.program, 'aCorner')
    gl.bindBuffer(gl.ARRAY_BUFFER, this.strip)
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    let offset = 0
    for (const [name, size] of [
      ['aFrom', 3],
      ['aTo', 3],
      ['aColor', 4],
      ['aBirth', 1],
    ] as const) {
      const spot = gl.getAttribLocation(this.line.program, name)
      gl.enableVertexAttribArray(spot)
      gl.vertexAttribPointer(spot, size, gl.FLOAT, false, STRIDE * 4, offset * 4)
      gl.vertexAttribDivisor(spot, 1)
      offset += size
    }
    gl.bindVertexArray(null)
    return vao
  }

  setPaths(groups: { width: number; paths: Path[] }[]) {
    const gl = this.gl
    this.paths.forEach((p) => {
      gl.deleteBuffer(p.buffer)
      gl.deleteVertexArray(p.vao)
    })
    this.paths = groups
      .filter((g) => g.paths.length)
      .map(({ width, paths }) => {
        const out: number[] = []
        for (const { points, color } of paths) {
          for (let i = 1; i < points.length; i++) {
            const [a, b] = [points[i - 1], points[i]]
            const pieces = Math.max(1, Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / 2.5))
            for (let k = 0; k < pieces; k++) {
              const mix = (f: number) => vector(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f).map((v) => v * 1.0012)
              out.push(...mix(k / pieces), ...mix((k + 1) / pieces), ...color, 0)
            }
          }
        }
        const buffer = this.fill(new Float32Array(out))
        return { buffer, vao: this.lineArray(buffer), count: out.length / STRIDE, width }
      })
    this.dirty = true
  }

  private blow(dt: number) {
    const { data } = this
    if (!data) return
    const gl = this.gl
    if (!this.trail) {
      const count = this.lite ? 380 : 1100
      const slots = this.lite ? 26 : 40
      const buffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      const all = new Float32Array(count * slots * STRIDE)
      for (let i = STRIDE - 1; i < all.length; i += STRIDE) all[i] = -1e6
      gl.bufferData(gl.ARRAY_BUFFER, all, gl.DYNAMIC_DRAW)
      this.trail = { buffer, vao: this.lineArray(buffer), count, slots, slot: 0, tick: 0, data: new Float32Array(count * STRIDE) }
    }
    const trail = this.trail
    const sample = sampler(data)
    const at = clamp(Math.round(this.frame), 0, data.times.length - 1)
    const u = data.fields.u[at]
    const v = data.fields.v[at]
    const north = data.lats[data.lats.length - 1]
    const east = data.lons[data.lons.length - 1]
    const reach = Math.min(60, (this.camera.altitude / FOCAL / RAD) * 1.35)
    const south = Math.max(data.lats[0], this.camera.lat - reach)
    const west = Math.max(data.lons[0], this.camera.lon - reach * 1.2)
    const tall = Math.max(1, Math.min(north, this.camera.lat + reach) - south)
    const wide = Math.max(1, Math.min(east, this.camera.lon + reach * 1.2) - west)
    const spawn = () => ({ lat: south + Math.random() * tall, lon: west + Math.random() * wide, age: 0, life: 50 + Math.random() * 110 })
    while (this.seeds.length < trail.count) this.seeds.push({ ...spawn(), age: Math.random() * 90 })
    const pace = 0.0042 * clamp(this.camera.altitude, 0.12, 1.6) * Math.min(dt * 60, 2.5)
    trail.tick += 1
    for (let k = 0; k < trail.count; k++) {
      const s = this.seeds[k]
      const pu = sample(u, s.lat, s.lon)
      const pv = sample(v, s.lat, s.lon)
      const o = k * STRIDE
      if (pu === null || pv === null || s.age > s.life) {
        this.seeds[k] = spawn()
        trail.data[o + 10] = -1e6
        continue
      }
      const from = vector(s.lat, s.lon)
      s.lat += pv * pace
      s.lon += (pu * pace) / Math.cos(s.lat * RAD)
      s.age += 1
      const to = vector(s.lat, s.lon)
      const strong = Math.min(1, Math.hypot(pu, pv) / 55)
      const inset = Math.min(s.lat - data.lats[0], north - s.lat, s.lon - data.lons[0], east - s.lon)
      const fade = clamp(inset / 3.5, 0, 1)
      trail.data.set([from[0] * 1.002, from[1] * 1.002, from[2] * 1.002, to[0] * 1.002, to[1] * 1.002, to[2] * 1.002, 1, 1 - strong * 0.12, 1 - strong * 0.4, (0.35 + 0.6 * strong) * fade, trail.tick], o)
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, trail.buffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, trail.slot * trail.count * STRIDE * 4, trail.data as Float32Array<ArrayBuffer>)
    trail.slot = (trail.slot + 1) % trail.slots
  }

  private basis() {
    const { lat, lon, altitude } = this.camera
    const n = vector(lat, lon)
    const right: Vec3 = [-Math.sin(lon * RAD), Math.cos(lon * RAD), 0]
    const north: Vec3 = [-Math.sin(lat * RAD) * Math.cos(lon * RAD), -Math.sin(lat * RAD) * Math.sin(lon * RAD), Math.cos(lat * RAD)]
    const tilt = 0.62 * (1 - clamp((altitude - 0.12) / 1.1, 0, 1)) ** 2
    const c = Math.cos(tilt)
    const s = Math.sin(tilt)
    const cam = n.map((v, i) => v + (v * c - north[i] * s) * altitude) as Vec3
    const fwd = n.map((v, i) => -(v * c - north[i] * s)) as Vec3
    const up = n.map((v, i) => v * s + north[i] * c) as Vec3
    return { cam, fwd, right, up }
  }

  project(lat: number, lon: number): Screen {
    const { cam, fwd, right, up } = this.basis()
    const p = vector(lat, lon)
    const v: Vec3 = [p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]]
    const z = dot(v, fwd)
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    const half = Math.min(w, h) / 2
    const x = w / 2 + ((dot(v, right) / z) * FOCAL * half)
    const y = h / 2 - (dot(v, up) / z) * FOCAL * half
    return { x, y, seen: z > 0 && dot(p, cam) > 1.004 && x > -40 && y > -40 && x < w + 40 && y < h + 40 }
  }

  pick(x: number, y: number): { lat: number; lon: number } | null {
    const { cam, fwd, right, up } = this.basis()
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    const half = Math.min(w, h) / 2
    const px = (x - w / 2) / half
    const py = (h / 2 - y) / half
    const d = fwd.map((f, i) => f * FOCAL + right[i] * px + up[i] * py) as Vec3
    const size = Math.hypot(...d)
    const dir = d.map((v) => v / size) as Vec3
    const b = dot(cam, dir)
    const disc = b * b - dot(cam, cam) + 1
    if (disc < 0) return null
    const t = -b - Math.sqrt(disc)
    const p = cam.map((v, i) => v + dir[i] * t) as Vec3
    return { lat: Math.asin(clamp(p[2], -1, 1)) / RAD, lon: Math.atan2(p[1], p[0]) / RAD }
  }

  pan(dx: number, dy: number) {
    this.halt()
    const half = Math.min(this.canvas.clientWidth, this.canvas.clientHeight) / 2
    const step = (this.camera.altitude / (FOCAL * half)) / RAD
    const lon = (-dx * step) / Math.max(0.25, Math.cos(this.camera.lat * RAD))
    const lat = dy * step
    this.camera.lat = clamp(this.camera.lat + lat, -80, 80)
    this.camera.lon = wrap(this.camera.lon + lon)
    this.dirty = true
    return { lat, lon }
  }

  fling(lat: number, lon: number) {
    if (!this.still) this.spin = { lat: clamp(lat, -60, 60), lon: clamp(lon, -90, 90) }
    this.dirty = true
  }

  zoom(factor: number, smooth = false) {
    this.drift = false
    this.flight = null
    const next = clamp((this.zoomTo ?? this.camera.altitude) * factor, NEAREST, FARTHEST)
    if (smooth) this.zoomTo = next
    else {
      this.zoomTo = null
      this.camera.altitude = next
    }
    this.dirty = true
  }

  halt() {
    this.drift = false
    this.flight = null
    this.zoomTo = null
    this.spin = { lat: 0, lon: 0 }
  }

  flyTo(to: Camera, ms = 2200, done?: () => void) {
    this.halt()
    const from = { ...this.camera }
    const lon = from.lon + wrap(to.lon - from.lon)
    const far = Math.hypot(to.lat - from.lat, lon - from.lon)
    if (this.still) ms = 1
    this.flight = { from, to: { ...to, lon }, start: performance.now(), ms, lift: far > 14 && Math.max(from.altitude, to.altitude) < 1 ? Math.min(1.1, far / 60) : 0, done }
    this.dirty = true
  }

  resize() {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    const ratio = Math.min(this.ratio, Math.sqrt((this.lite ? 0.7e6 : 2.6e6) / Math.max(1, w * h)))
    this.canvas.width = Math.max(1, Math.round(w * ratio))
    this.canvas.height = Math.max(1, Math.round(h * ratio))
    this.dirty = true
  }

  setAwake(on: boolean) {
    if (on === this.awake) return
    this.awake = on
    this.dirty = true
    this.last = 0
    cancelAnimationFrame(this.raf)
    if (on) this.raf = requestAnimationFrame(this.tick)
  }

  private move(now: number, dt: number) {
    if (this.flight) {
      const { from, to, start, ms, lift, done } = this.flight
      const f = clamp((now - start) / ms, 0, 1)
      const e = f < 0.5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2
      this.camera.lat = from.lat + (to.lat - from.lat) * e
      this.camera.lon = wrap(from.lon + (to.lon - from.lon) * e)
      this.camera.altitude = Math.exp(Math.log(from.altitude) * (1 - e) + Math.log(to.altitude) * e) + lift * Math.sin(Math.PI * e)
      if (f >= 1) {
        this.flight = null
        done?.()
      }
      return true
    }
    let moving = false
    if (this.zoomTo !== null) {
      this.camera.altitude += (this.zoomTo - this.camera.altitude) * (1 - Math.exp(-dt * 11))
      if (Math.abs(this.camera.altitude - this.zoomTo) < this.zoomTo * 0.002) this.zoomTo = null
      moving = true
    }
    if (Math.abs(this.spin.lat) + Math.abs(this.spin.lon) > 0.02) {
      this.camera.lat = clamp(this.camera.lat + this.spin.lat * dt, -80, 80)
      this.camera.lon = wrap(this.camera.lon + this.spin.lon * dt)
      const drag = Math.exp(-dt * 3.4)
      this.spin.lat *= drag
      this.spin.lon *= drag
      moving = true
    } else if (this.drift && !this.still) {
      this.camera.lon = wrap(this.camera.lon + dt * 1.1)
      moving = true
    }
    return moving
  }

  private ease(dt: number) {
    const f = this.fades
    let busy = false
    const go = (key: keyof typeof f, want: number, speed: number) => {
      if (f[key] === want) return
      const step = dt * speed
      f[key] = Math.abs(want - f[key]) <= step ? want : f[key] + Math.sign(want - f[key]) * step
      busy = true
    }
    go('reveal', 1, 1.4)
    go('india', this.ready.india ? 1 : 0, 1.5)
    go('world', this.ready.world ? 1 : 0, 1)
    go('near', this.ready.near ? 1 : 0, 1.2)
    go('clouds', this.cloudsWanted ? 1 : 0, 2.2)
    go('field', this.fieldWanted && this.data ? 1 : 0, 2.4)
    return busy
  }

  private tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick)
    const gap = this.last ? (now - this.last) / 1000 : 1 / 60
    this.last = now
    const dt = Math.min(gap, 0.1)
    const moving = this.move(now, dt)
    const fading = this.ease(dt)
    const blowing = this.wind && this.fades.field > 0 && Boolean(this.data)
    if (!moving && !fading && !blowing && !this.dirty) return
    if (moving || blowing) this.pace(gap)
    this.dirty = false
    this.draw(now, dt, blowing)
    this.onView()
  }

  private pace(gap: number) {
    this.slow = gap > 0.03 ? this.slow + 1 : Math.max(0, this.slow - 0.5)
    if (this.slow < 14 || this.ratio <= 0.6) return
    this.slow = 0
    this.ratio = Math.max(0.6, this.ratio * 0.82)
    this.resize()
  }

  private aim(at: (name: string) => WebGLUniformLocation | null, basis: ReturnType<Globe['basis']>) {
    const gl = this.gl
    const { width, height } = this.canvas
    const low = Math.min(width, height)
    gl.uniform3fv(at('uCam'), basis.cam)
    gl.uniform3fv(at('uFwd'), basis.fwd)
    gl.uniform3fv(at('uRight'), basis.right)
    gl.uniform3fv(at('uUp'), basis.up)
    gl.uniform1f(at('uFocal'), FOCAL)
    gl.uniform2f(at('uAspect'), low / width, low / height)
  }

  private draw(now: number, dt: number, blowing: boolean) {
    const gl = this.gl
    if (gl.isContextLost()) return
    const basis = this.basis()
    const { data } = this
    if (this.fades.field > 0) this.loadField()
    if (this.fades.clouds > 0) this.loadClouds()
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.disable(gl.BLEND)
    const s = this.sphere
    gl.useProgram(s.program)
    this.aim(s.at, basis)
    gl.uniform3fv(s.at('uSun'), this.sun)
    gl.uniform1f(s.at('uTime'), (now - this.started) / 1000)
    gl.uniform1f(s.at('uRich'), this.lite ? 0 : 1)
    gl.uniform1f(s.at('uReveal'), this.fades.reveal)
    ;['uEarth', 'uIndia', 'uLights', 'uWorldCloud', 'uCloudA', 'uCloudB', 'uFieldA', 'uFieldB', 'uPalette'].forEach((name, i) => {
      this.bind(i)
      gl.uniform1i(s.at(name), i)
    })
    gl.uniform1f(s.at('uIndiaOn'), this.fades.india)
    gl.uniform1f(s.at('uWorldOn'), this.fades.world)
    gl.uniform1f(s.at('uNearOn'), this.fades.near)
    gl.uniform1f(s.at('uCloudOn'), this.fades.clouds)
    gl.uniform1f(s.at('uCloudMix'), clamp(this.cloudAt - Math.floor(this.cloudAt), 0, 1))
    gl.uniform4fv(s.at('uIndiaBox'), INDIA)
    gl.uniform4fv(s.at('uCloudBox'), this.cloudBox)
    gl.uniform1f(s.at('uFieldOn'), data ? this.fades.field : 0)
    gl.uniform1f(s.at('uFieldMix'), clamp(this.frame - Math.floor(this.frame), 0, 1))
    if (data) {
      gl.uniform4f(s.at('uFieldBox'), data.lons[0], data.lats[0], data.lons[data.lons.length - 1], data.lats[data.lats.length - 1])
      gl.uniform2f(s.at('uFieldSize'), data.lons.length, data.lats.length)
    } else gl.uniform2f(s.at('uFieldSize'), 1, 1)
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners)
    const corner = gl.getAttribLocation(s.program, 'aCorner')
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    if (blowing) this.blow(dt)
    if (!this.paths.length && !blowing) return
    const l = this.line
    gl.useProgram(l.program)
    this.aim(l.at, basis)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.uniform2f(l.at('uPixel'), 2 / this.canvas.width, 2 / this.canvas.height)
    const thick = this.canvas.width / Math.max(1, this.canvas.clientWidth)
    if (blowing && this.trail) {
      gl.uniform1f(l.at('uWidth'), Math.max(0.8, 1.05 * thick))
      gl.uniform1f(l.at('uNow'), this.trail.tick)
      gl.uniform1f(l.at('uLife'), this.trail.slots)
      gl.bindVertexArray(this.trail.vao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.trail.count * this.trail.slots)
    }
    gl.uniform1f(l.at('uLife'), 0)
    for (const path of this.paths) {
      gl.uniform1f(l.at('uWidth'), path.width * thick)
      gl.bindVertexArray(path.vao)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, path.count)
    }
    gl.bindVertexArray(null)
  }

  destroy() {
    cancelAnimationFrame(this.raf)
    this.canvas.removeEventListener('webglcontextlost', this.lost)
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
