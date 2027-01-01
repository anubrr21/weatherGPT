import { useEffect } from 'react'
import { STRIKE, setAmbience, strike } from '../../lib/ambience'
import { skyIsLight, skyIsPale, type SkyState } from '../../lib/sky'
import RainGlass from './RainGlass'

const step = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 10) / 10

export default function SkyLife({ sky, lite, quiet }: { sky: SkyState | null; lite: boolean; quiet: boolean }) {
  const still = lite || window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const rain = sky && !sky.snow ? step(sky.rain) : 0
  const wind = sky ? step((sky.windSpeed - 18) / 45) : 0

  const light = sky ? skyIsLight(sky) : false
  const pale = sky ? skyIsPale(sky) : false

  useEffect(() => {
    document.documentElement.classList.toggle('lit-sky', light)
    document.documentElement.classList.toggle('pale-sky', pale)
    return () => document.documentElement.classList.remove('lit-sky', 'pale-sky')
  }, [light, pale])

  useEffect(() => {
    setAmbience(quiet ? { rain: 0, wind: 0 } : { rain, wind })
  }, [rain, wind, quiet])

  useEffect(() => {
    if (quiet) return
    const hit = (e: Event) => strike((e as CustomEvent<number>).detail)
    window.addEventListener(STRIKE, hit)
    return () => window.removeEventListener(STRIKE, hit)
  }, [quiet])

  useEffect(() => () => setAmbience({ rain: 0, wind: 0 }), [])

  return still ? null : <RainGlass amount={quiet ? 0 : rain} />
}
