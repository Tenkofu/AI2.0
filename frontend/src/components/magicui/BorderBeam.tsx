/**
 * Magic UI: BorderBeam — бегущий световой луч по рамке контейнера.
 * https://magicui.design/docs/components/border-beam
 * Луч едет по периметру через offset-path: rect(); в старых WebView,
 * где offset-path не поддерживается, луч просто не виден (деградация тихая).
 */
import { motion } from 'motion/react'

export default function BorderBeam({
  size = 60,
  duration = 5,
  colorFrom = '#818cf8',
  colorTo = '#22d3ee',
  reverse = false,
}: {
  /** Толщина луча в px (квадрат со скруглением) */
  size?: number
  /** Время полного прохода по рамке, сек */
  duration?: number
  colorFrom?: string
  colorTo?: string
  /** Направление против часовой стрелки */
  reverse?: boolean
}) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
      <motion.div
        className="absolute rounded-full"
        style={{
          width: size,
          height: size,
          offsetPath: `rect(0 auto auto 0 round ${size}px)`,
          background: `linear-gradient(to right, transparent, ${colorFrom}, ${colorTo}, transparent)`,
        }}
        animate={{ offsetDistance: reverse ? ['100%', '0%'] : ['0%', '100%'] }}
        transition={{ repeat: Infinity, ease: 'linear', duration }}
      />
    </div>
  )
}
