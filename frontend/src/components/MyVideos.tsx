/**
 * MyVideos.tsx — вкладка «Мои видео»: история генераций.
 *
 *  - processing: плавная анимация ожидания, автообновление статуса раз в 5 с;
 *  - completed: видеоплеер + действия (скачать, поделиться, оценить 0..10);
 *  - failed: текст ошибки.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { rateGeneration, fetchMyGenerations } from '../api'
import { haptic, shareApp, tg } from '../telegram'
import type { GenerationHistory } from '../types'

interface Props {
  telegramId: number
  botUsername?: string
  /** Меняется, когда списываются/возвращаются кредиты — чтобы перезагрузить список */
  refreshKey?: number
}

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000'

/** Полный URL видео: относительный путь превращаем в адрес бэкенда */
function videoSrc(url: string): string {
  return url.startsWith('http') ? url : `${API_URL}${url}`
}

/** Имя файла для скачивания: расширение берём из ссылки результата */
function downloadName(gen: GenerationHistory, isImage: boolean): string {
  if (!isImage) return `ai_video_${gen.id}.mp4`
  const m = gen.result_video_url?.match(/\.(jpe?g|png|webp|gif)(?:\?|#|$)/i)
  const ext = (m?.[1] ?? 'png').toLowerCase()
  return `ai_image_${gen.id}.${ext === 'jpeg' ? 'jpg' : ext}`
}

export default function MyVideos({ telegramId, botUsername = '', refreshKey = 0 }: Props) {
  const [items, setItems] = useState<GenerationHistory[]>([])
  const [error, setError] = useState<string | null>(null)
  const [rated, setRated] = useState<Record<number, number>>({}) // id -> поставленная оценка
  const timers = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(async () => {
    try {
      setItems(await fetchMyGenerations())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load, refreshKey])

  // Пока есть генерации в processing — опрашиваем статус раз в 5 секунд
  useEffect(() => {
    const hasProcessing = items.some((i) => i.status === 'processing')
    if (hasProcessing) {
      timers.current = setInterval(load, 5000)
    }
    return () => {
      if (timers.current) clearInterval(timers.current)
      timers.current = null
    }
  }, [items, load])

  /** Скачивание: нативный downloadFile -> openLink -> обычная ссылка */
  function download(url: string, name: string) {
    haptic('light')
    const full = videoSrc(url)
    // 1) Нативный метод Telegram (сохраняет в галерею на мобильных)
    const anyTg = tg as unknown as {
      downloadFile?: (p: { url: string; file_name: string }) => void
      openLink?: (url: string) => void
    }
    if (anyTg?.downloadFile) {
      try {
        anyTg.downloadFile({ url: full, file_name: name })
        return
      } catch {
        /* клиент Telegram не поддерживает — пробуем дальше */
      }
    }
    // 2) Открыть ссылку средствами Telegram/браузера
    if (anyTg?.openLink) {
      anyTg.openLink(full)
      return
    }
    // 3) Фолбэк для обычного браузера
    const a = document.createElement('a')
    a.href = full
    a.download = name
    a.target = '_blank'
    a.rel = 'noopener'
    a.click()
  }

  /** Поделиться готовым видео с персональной реферальной ссылкой */
  function share() {
    haptic('light')
    shareApp(botUsername, telegramId)
  }

  /** Оценка 0..10 с тактильным подтверждением */
  async function rate(gen: GenerationHistory, value: number) {
    haptic('light')
    try {
      await rateGeneration(gen.id, value)
      setRated((r) => ({ ...r, [gen.id]: value }))
      tg?.HapticFeedback?.notificationOccurred('success')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить оценку')
      tg?.HapticFeedback?.notificationOccurred('error')
    }
  }

  if (items.length === 0 && !error) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <div className="text-5xl">🎬</div>
        <p className="opacity-70 text-sm">Здесь появятся ваши видео.</p>
        <p className="opacity-50 text-xs">Выберите тренд в галерее и создайте первое!</p>
      </div>
    )
  }

  return (
    <div className="space-y-3 px-4 pb-24">
      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {items.map((gen) => {
        const videoUrl = gen.result_video_url
        const isImage = gen.media_type === 'image'
        return (
          <div key={gen.id} className="rounded-xl bg-white/5 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-sm">{gen.template_name ?? `Генерация #${gen.id}`}</p>
              <span
                className={
                  'rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
                  (gen.status === 'completed'
                    ? 'bg-emerald-500/30 text-emerald-300'
                    : gen.status === 'processing'
                      ? 'bg-indigo-500/30 text-indigo-300'
                      : 'bg-red-500/30 text-red-300')
                }
              >
                {gen.status === 'completed'
                  ? 'готово'
                  : gen.status === 'processing'
                    ? 'генерация...'
                    : 'ошибка'}
              </span>
            </div>

            {/* В ожидании: анимация */}
            {gen.status === 'processing' && (
              <div className="flex items-center gap-3 py-4">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-indigo-400 border-t-transparent" />
                <p className="text-xs opacity-70">Магия началась! Обычно это занимает 1-2 минуты.</p>
              </div>
            )}

            {/* Ошибка */}
            {gen.status === 'failed' && (
              <p className="text-xs text-red-300">{gen.error_message ?? 'Генерация не удалась'}</p>
            )}

            {/* Готово: плеер/картинка + панель действий */}
            {gen.status === 'completed' && videoUrl && (
              <>
                {isImage ? (
                  <img
                    src={videoSrc(videoUrl)}
                    alt={gen.template_name ?? 'Результат генерации'}
                    className="w-full rounded-lg"
                  />
                ) : (
                  <video
                    src={videoSrc(videoUrl)}
                    controls
                    playsInline
                    className="w-full rounded-lg"
                  />
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => download(videoUrl, downloadName(gen, isImage))}
                    className="flex-1 rounded-lg bg-white/10 py-2 text-xs font-semibold active:scale-95 transition"
                  >
                    Скачать в галерею
                  </button>
                  <button
                    onClick={share}
                    className="flex-1 rounded-lg bg-white/10 py-2 text-xs font-semibold active:scale-95 transition"
                  >
                    Поделиться
                  </button>
                </div>

                {/* Оценка 0..10 */}
                {gen.rating === null && rated[gen.id] === undefined ? (
                  <div className="pt-1">
                    <p className="mb-1 text-[11px] opacity-60">Оцените результат от 0 до 10</p>
                    <div className="grid grid-cols-11 gap-1">
                      {Array.from({ length: 11 }, (_, v) => (
                        <button
                          key={v}
                          onClick={() => rate(gen, v)}
                          className="rounded-md bg-white/10 py-1.5 text-[11px] font-semibold active:scale-90 transition"
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-emerald-400">
                    Спасибо за оценку: {rated[gen.id] ?? gen.rating}/10
                  </p>
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
