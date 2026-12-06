/**
 * MyVideos.tsx — вкладка «Мои видео»: история генераций сеткой карточек.
 *
 *  - сетка 2 колонки: превью результата (или заглушка ошибки/ожидания),
 *    статус-точка, название шаблона, статус, коины и срок хранения;
 *  - тап по готовой карточке открывает полноэкранный просмотр:
 *    плеер/картинка + скачать, поделиться, оценить 0..10;
 *  - пока есть генерации в processing — автообновление статуса раз в 5 с;
 *  - при ошибке кредиты возвращаются автоматически (бэкенд), в карточке — «Возврат»;
 *  - результаты хранятся на сервере 14 дней (в карточке — «до ДД.ММ»).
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

/** Срок хранения результатов на сервере (в днях) — для подписи «до ДД.ММ» */
const RETENTION_DAYS = 14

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

/** «до 19.12» — последний день хранения результата */
function retentionDate(gen: GenerationHistory): string {
  const d = new Date(gen.created_at)
  d.setDate(d.getDate() + RETENTION_DAYS)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  return `до ${dd}.${mm}`
}

export default function MyVideos({ telegramId, botUsername = '', refreshKey = 0 }: Props) {
  const [items, setItems] = useState<GenerationHistory[]>([])
  const [error, setError] = useState<string | null>(null)
  const [rated, setRated] = useState<Record<number, number>>({}) // id -> поставленная оценка
  const [openId, setOpenId] = useState<number | null>(null) // развернутая карточка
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

  /** Тап по карточке: готовую — развернуть, остальные не реагируют */
  function openCard(gen: GenerationHistory) {
    if (gen.status !== 'completed' || !gen.result_video_url) return
    haptic('light')
    setOpenId(gen.id)
  }

  const opened = items.find((g) => g.id === openId) ?? null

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
    <div className="space-y-3 pb-24">
      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {/* Сетка карточек истории */}
      <div className="grid grid-cols-2 gap-3">
        {items.map((gen) => {
          const isImage = gen.media_type === 'image'
          const ready = gen.status === 'completed' && gen.result_video_url
          return (
            <div key={gen.id}>
              {/* Превью-плитка */}
              <button
                onClick={() => openCard(gen)}
                className={
                  'relative block w-full overflow-hidden rounded-2xl bg-white/5 text-left transition ' +
                  (ready ? 'active:scale-[0.97]' : 'cursor-default')
                }
                style={{ aspectRatio: '4 / 5' }}
              >
                {/* Статус-точка */}
                <span
                  className={
                    'absolute left-2 top-2 z-10 h-2.5 w-2.5 rounded-full ' +
                    (gen.status === 'completed'
                      ? 'bg-emerald-400'
                      : gen.status === 'processing'
                        ? 'animate-pulse bg-amber-400'
                        : 'bg-red-400')
                  }
                />

                {/* Содержимое плитки по статусу */}
                {ready ? (
                  isImage ? (
                    <img
                      src={videoSrc(gen.result_video_url!)}
                      alt={gen.template_name ?? 'Результат генерации'}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <video
                      src={videoSrc(gen.result_video_url!)}
                      muted
                      playsInline
                      preload="metadata"
                      className="h-full w-full object-cover"
                    />
                  )
                ) : gen.status === 'processing' ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-white/5">
                    <div className="h-7 w-7 animate-spin rounded-full border-2 border-indigo-400 border-t-transparent" />
                    <p className="px-2 text-center text-[11px] leading-snug opacity-70">
                      Генерация идёт
                    </p>
                  </div>
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-6 rounded-2xl bg-gradient-to-b from-red-950/60 to-red-900/30">
                    <p className="text-lg font-bold text-red-300">Ошибка</p>
                    <p className="px-3 text-center text-[13px] leading-snug text-red-300/90">
                      Генерация не удалась
                    </p>
                  </div>
                )}
              </button>

              {/* Название + статус */}
              <div className="mt-1.5 flex items-baseline justify-between gap-1">
                <p className="truncate text-[13px] font-bold">
                  {gen.template_name ?? `Генерация #${gen.id}`}
                </p>
                <span
                  className={
                    'shrink-0 text-[12px] font-bold ' +
                    (gen.status === 'completed'
                      ? 'text-emerald-400'
                      : gen.status === 'processing'
                        ? 'text-indigo-300'
                        : 'text-red-400')
                  }
                >
                  {gen.status === 'completed'
                    ? 'Готово'
                    : gen.status === 'processing'
                      ? 'В работе'
                      : 'Ошибка'}
                </span>
              </div>

              {/* Коины + срок хранения / возврат */}
              <div className="mt-0.5 flex items-center justify-between text-[12px] font-bold">
                <span className="inline-flex items-center gap-1 text-amber-200">
                  <span className="inline-block h-3 w-3 rounded-full bg-gradient-to-br from-amber-300 to-amber-500" />
                  {gen.price_paid}
                </span>
                {gen.status === 'failed' ? (
                  <span className="text-white">Возврат</span>
                ) : (
                  <span className="opacity-80">{retentionDate(gen)}</span>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {items.length > 0 && (
        <p className="pt-2 text-center text-sm opacity-50">Это вся история</p>
      )}

      {/* Полноэкранный просмотр готовой генерации */}
      {opened && opened.result_video_url && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/95 p-4 pb-24">
          <div className="flex items-center justify-between pb-3">
            <p className="truncate text-sm font-semibold">{opened.template_name}</p>
            <button
              onClick={() => {
                haptic('light')
                setOpenId(null)
              }}
              className="shrink-0 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold active:scale-95 transition"
            >
              Закрыть
            </button>
          </div>

          <div className="flex flex-1 items-center justify-center overflow-hidden">
            {opened.media_type === 'image' ? (
              <img
                src={videoSrc(opened.result_video_url)}
                alt={opened.template_name ?? 'Результат генерации'}
                className="max-h-full max-w-full rounded-xl object-contain"
              />
            ) : (
              <video
                src={videoSrc(opened.result_video_url)}
                controls
                autoPlay
                playsInline
                className="max-h-full max-w-full rounded-xl"
              />
            )}
          </div>

          <div className="flex gap-2 pt-3">
            <button
              onClick={() =>
                download(
                  opened.result_video_url!,
                  downloadName(opened, opened.media_type === 'image'),
                )
              }
              className="flex-1 rounded-lg bg-white/10 py-2.5 text-xs font-semibold active:scale-95 transition"
            >
              Скачать в галерею
            </button>
            <button
              onClick={share}
              className="flex-1 rounded-lg bg-white/10 py-2.5 text-xs font-semibold active:scale-95 transition"
            >
              Поделиться
            </button>
          </div>

          {/* Оценка 0..10 */}
          {opened.rating === null && rated[opened.id] === undefined ? (
            <div className="pt-3">
              <p className="mb-1 text-[11px] opacity-60">Оцените результат от 0 до 10</p>
              <div className="grid grid-cols-11 gap-1">
                {Array.from({ length: 11 }, (_, v) => (
                  <button
                    key={v}
                    onClick={() => rate(opened, v)}
                    className="rounded-md bg-white/10 py-1.5 text-[11px] font-semibold active:scale-90 transition"
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="pt-3 text-[11px] text-emerald-400">
              Спасибо за оценку: {rated[opened.id] ?? opened.rating}/10
            </p>
          )}
        </div>
      )}
    </div>
  )
}
