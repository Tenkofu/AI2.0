/**
 * GeneratingScreen.tsx — экран ожидания генерации.
 * Пока бэкенд работает (mock: 5 секунд; реальный Kie.ai: 1-3 минуты),
 * показываем анимацию и подсказку. Статус опрашивается раз в 5 секунд.
 */
import { useEffect } from 'react'
import { fetchGenerationStatus } from '../api'
import { haptic } from '../telegram'
import type { GenerationStatus } from '../types'

interface Props {
  taskId: string
  telegramId: number
  onDone: (result: GenerationStatus) => void
  onBack: () => void
}

export default function GeneratingScreen({ taskId, telegramId, onDone, onBack }: Props) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>

    async function poll() {
      try {
        const status = await fetchGenerationStatus(taskId, telegramId)
        if (status.status === 'completed' || status.status === 'failed') {
          haptic('medium')
          onDone(status)
          return
        }
      } catch {
        // сеть моргнула — попробуем ещё раз на следующем тике
      }
      timer = setTimeout(poll, 5000) // опрос раз в 5 секунд
    }

    poll()
    return () => clearTimeout(timer)
  }, [taskId, telegramId, onDone])

  return (
    <div className="h-full flex flex-col items-center justify-center gap-6 p-8 text-center">
      {/* Анимация: два вращающихся кольца */}
      <div className="relative w-28 h-28">
        <div className="magic-ring absolute inset-0 rounded-full border-4 border-indigo-500 border-t-transparent" />
        <div
          className="magic-ring absolute inset-3 rounded-full border-4 border-fuchsia-400 border-b-transparent"
          style={{ animationDirection: 'reverse' }}
        />
        <div className="absolute inset-0 flex items-center justify-center text-3xl">✨</div>
      </div>

      <div>
        <h2 className="text-xl font-bold mb-2">Магия началась!</h2>
        <p className="opacity-70 text-sm leading-relaxed">
          Генерация займет 1–2 минуты.
          <br />
          Можете закрыть приложение — бот пришлет готовое видео вам в личные сообщения.
        </p>
      </div>

      <button
        onClick={() => {
          haptic('light')
          onBack()
        }}
        className="rounded-full bg-white/10 px-6 py-3 font-semibold active:scale-95 transition"
      >
        Вернуться в галерею
      </button>
    </div>
  )
}
