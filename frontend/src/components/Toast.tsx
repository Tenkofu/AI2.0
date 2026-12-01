/**
 * Toast.tsx — всплывающее уведомление внизу экрана.
 * Само исчезает через `duration` мс. Используется для ошибок и подсказок
 * (например, «файл больше 10 МБ»).
 */
import { useEffect } from 'react'

interface Props {
  message: string | null
  /** цвет: error (красный) | info (тёмный) */
  kind?: 'error' | 'info'
  duration?: number
  onDone?: () => void
}

export default function Toast({ message, kind = 'error', duration = 3500, onDone }: Props) {
  useEffect(() => {
    if (!message || !onDone) return
    const t = setTimeout(onDone, duration)
    return () => clearTimeout(t)
  }, [message, duration, onDone])

  if (!message) return null

  return (
    <div
      className={
        'fade-up fixed bottom-20 inset-x-4 z-50 rounded-xl px-4 py-3 text-sm text-center shadow-lg ' +
        (kind === 'error' ? 'bg-red-500/90' : 'bg-black/85')
      }
      role="status"
    >
      {message}
    </div>
  )
}
