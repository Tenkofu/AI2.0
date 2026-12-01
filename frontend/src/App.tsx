/**
 * App.tsx — корневой компонент: маршрутизация экранов и общее состояние.
 *
 * Экраны: 'gallery' -> 'creating' (модалка) -> 'generating' -> 'result'
 *         'admin' — админ-панель (только для is_admin)
 * Данные: профиль (с флагами) и шаблоны подтягиваются с бэкенда при старте.
 */
import { useCallback, useEffect, useState } from 'react'
import Header from './components/Header'
import CreateModal from './components/CreateModal'
import GeneratingScreen from './components/GeneratingScreen'
import TopUpModal from './components/TopUpModal'
import Toast from './components/Toast'
import MyVideos from './components/MyVideos'
import AdminPanel from './components/admin/AdminPanel'
import { fetchMe, fetchMyGenerations, fetchTemplates, generateVideo } from './api'
import { getReferrerId, getTelegramId, haptic, hapticSelection, initTelegram, isTelegram } from './telegram'
import type { GenerationHistory, GenerationStatus, Me, Template } from './types'

type Screen = 'gallery' | 'generating' | 'result' | 'admin'
type Tab = 'trends' | 'my'
/** Варианты сортировки трендов */
type SortKey = 'default' | 'popular' | 'best' | 'worst'

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'default', label: 'Новые' },
  { key: 'popular', label: 'Самый повторяемый' },
  { key: 'best', label: 'Высокий рейтинг' },
  { key: 'worst', label: 'Низкий рейтинг' },
]

/** Сортирует шаблоны по выбранному варианту (не мутирует исходный массив) */
function sortTemplates(list: Template[], key: SortKey): Template[] {
  const sorted = [...list]
  switch (key) {
    case 'popular':
      return sorted.sort((a, b) => b.generations_count - a.generations_count)
    case 'best':
      // шаблоны без оценок — в конец
      return sorted.sort((a, b) => (b.avg_rating ?? -1) - (a.avg_rating ?? -1))
    case 'worst':
      return sorted.sort((a, b) => (a.avg_rating ?? 11) - (b.avg_rating ?? 11))
    default:
      return sorted // порядок бэкенда (по id) — «Новые»
  }
}

export default function App() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [me, setMe] = useState<Me | null>(null)
  const [screen, setScreen] = useState<Screen>('gallery')
  const [selected, setSelected] = useState<Template | null>(null)
  const [showTopUp, setShowTopUp] = useState(false)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [result, setResult] = useState<GenerationStatus | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [tab, setTab] = useState<Tab>('trends')
  const [history, setHistory] = useState<GenerationHistory[]>([])
  const [toast, setToast] = useState<string | null>(null)
  const [sortBy, setSortBy] = useState<SortKey>('default')

  const telegramId = getTelegramId()

  // Инициализация Telegram: expand + ready (один раз при монтировании)
  useEffect(() => {
    initTelegram()
  }, [])

  // Первичная загрузка: профиль (is_admin, техработы, баланс) и галерея.
  // ref — telegram_id пригласившего из deep link, учитывается только при регистрации.
  useEffect(() => {
    fetchTemplates().then(setTemplates).catch(console.error)
    fetchMe(telegramId, getReferrerId() ?? undefined).then(setMe).catch(console.error)
  }, [telegramId])

  const refreshMe = useCallback(
    () => fetchMe(telegramId).then(setMe).catch(console.error),
    [telegramId],
  )

  // История «Мои видео»: нужна для вкладки и для бейджика «генерируется»
  const refreshHistory = useCallback(
    () =>
      fetchMyGenerations(telegramId)
        .then(setHistory)
        .catch(console.error),
    [telegramId],
  )

  useEffect(() => {
    refreshHistory()
  }, [refreshHistory])

  /** Отправка фото (одного или нескольких) на генерацию */
  const handleSubmit = useCallback(
    async (photos: File[]) => {
      if (!selected) return
      setSubmitting(true)
      setToast(null)
      try {
        const res = await generateVideo(telegramId, selected.id, photos)
        setTaskId(res.task_id)
        setSelected(null)
        setScreen('generating')
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Неизвестная ошибка'
        setToast(msg) // всплывающее уведомление (429, 402, 400 и т.д.)
      } finally {
        setSubmitting(false)
        refreshHistory() // обновить бейджик «генерируется»
      }
    },
    [selected, telegramId],
  )

  /** Генерация завершилась */
  const handleDone = useCallback(
    async (status: GenerationStatus) => {
      setResult(status)
      setScreen('result')
      refreshMe() // баланс изменился (списан 1 или возвращены кредиты)
    },
    [refreshMe],
  )

  // --- Полноэкранный блок техработ (не для админов) -----------------------
  if (me?.is_maintenance_mode && !me.is_admin && screen !== 'admin') {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="text-6xl">🛠️</div>
        <h1 className="text-xl font-bold">Сервис временно приостановлен</h1>
        <p className="opacity-70 text-sm leading-relaxed">
          Идут техническое обслуживание.
          <br />
          Скоро вернемся!
        </p>
        <button
          onClick={() => window.location.reload()}
          className="rounded-full bg-white/10 px-6 py-3 font-semibold active:scale-95 transition"
        >
          Проверить снова
        </button>
      </div>
    )
  }

  // --- Экран админ-панели ---------------------------------------------------
  if (screen === 'admin' && me?.is_admin) {
    return <AdminPanel telegramId={telegramId} onBack={() => setScreen('gallery')} />
  }

  // --- Экран ожидания -------------------------------------------------------
  if (screen === 'generating' && taskId) {
    return (
      <GeneratingScreen
        taskId={taskId}
        telegramId={telegramId}
        onDone={handleDone}
        onBack={() => setScreen('gallery')}
      />
    )
  }

  // --- Экран результата -----------------------------------------------------
  if (screen === 'result' && result) {
    const ok = result.status === 'completed'
    return (
      <div className="h-full flex flex-col items-center justify-center gap-5 p-8 text-center">
        <div className="text-6xl">{ok ? '🎉' : '😕'}</div>
        <h2 className="text-xl font-bold">{ok ? 'Видео готово!' : 'Не получилось'}</h2>
        <p className="opacity-70 text-sm">
          {ok
            ? 'Мы отправили его вам в личные сообщения Telegram.'
            : result.error_message ?? 'Попробуйте ещё раз позже.'}
        </p>
        {ok && result.video_url && (
          <video src={result.video_url} controls className="w-full max-w-xs rounded-xl" />
        )}
        <button
          onClick={() => {
            haptic('light')
            setScreen('gallery')
          }}
          className="rounded-full bg-indigo-500 px-6 py-3 font-semibold active:scale-95 transition"
        >
          В галерею
        </button>
      </div>
    )
  }

  const credits = me?.credits ?? 0

  // --- Главный экран: галерея ------------------------------------------------
  return (
    <div className="min-h-full pb-8">
      <Header
        credits={credits}
        isAdmin={me?.is_admin ?? false}
        botUsername={me?.bot_username ?? ''}
        telegramId={telegramId}
        onTopUp={() => setShowTopUp(true)}
        onAdmin={() => setScreen('admin')}
      />

      {/* Единый центрированный контейнер: на ПК всё выравнивается по одной сетке */}
      <div className="max-w-6xl mx-auto px-3 sm:px-6">
        {!isTelegram && (
          <p className="mt-2 rounded-lg bg-amber-500/20 px-3 py-2 text-xs text-amber-300">
            Mock-режим: приложение открыто вне Telegram, используется тестовый пользователь.
          </p>
        )}

        {me?.is_admin && me.is_maintenance_mode && (
          <p className="mt-2 rounded-lg bg-red-500/20 px-3 py-2 text-xs text-red-300">
            Включён режим техработ — пользователи не могут генерировать.
          </p>
        )}

        {/* Навигация: Тренды / Мои видео (с бейджем, если что-то генерируется) */}
        <div className="mt-4 flex rounded-xl bg-white/5 p-1">
          {([
            ['trends', 'Тренды'],
            ['my', 'Мои видео'],
          ] as const).map(([key, label]) => {
            const processingCount = history.filter((h) => h.status === 'processing').length
            return (
              <button
                key={key}
                onClick={() => {
                  haptic('light')
                  setTab(key)
                  if (key === 'my') refreshHistory()
                }}
                className={
                  'relative flex-1 rounded-lg py-2 text-sm font-semibold transition ' +
                  (tab === key ? 'bg-indigo-500' : 'opacity-60')
                }
              >
                {label}
                {key === 'my' && processingCount > 0 && (
                  <span className="absolute -top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-black">
                    {processingCount}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {tab === 'trends' ? (
          <>
            {/* Заголовок + панель сортировки (чипсы скроллятся горизонтально на мобильных) */}
            <div className="pt-4 pb-2 flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="text-lg font-bold">Тренды недели 🔥</h1>
              <div className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {SORT_OPTIONS.map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => {
                      hapticSelection()
                      setSortBy(key)
                    }}
                    className={
                      'shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition active:scale-95 ' +
                      (sortBy === key
                        ? 'bg-indigo-500 text-white'
                        : 'bg-white/10 opacity-70')
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Адаптивная сетка: 2 колонки на смартфоне, 3 на планшете, 4 на ПК;
                карточка не шире 300px и всегда вертикальная (9:16) */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 lg:gap-5">
              {sortTemplates(templates, sortBy).map((tpl) => {
                // Приоритет: референс-видео тренда, затем старое исходное видео
                const videoUrl = tpl.reference_video_url || tpl.source_video_url
                return (
                  <div
                    key={tpl.id}
                    className="relative w-full max-w-[300px] mx-auto overflow-hidden rounded-xl aspect-[9/16] max-h-[380px] bg-white/5"
                  >
                    {videoUrl ? (
                      <video
                        src={videoUrl.startsWith('http') ? videoUrl : `${import.meta.env.VITE_API_URL ?? 'http://localhost:8000'}${videoUrl}`}
                        className="absolute inset-0 w-full h-full object-cover"
                        autoPlay loop muted playsInline preload="metadata"
                      />
                    ) : (
                      <div className="absolute inset-0 flex items-center justify-center text-4xl">🎬</div>
                    )}

                    {/* Бейдж рейтинга: оценка или «Новый» */}
                    <div className="absolute top-2 left-2 rounded-full bg-black/60 backdrop-blur px-2 py-0.5 text-[11px] font-bold">
                      {tpl.avg_rating !== null
                        ? `⭐ ${tpl.avg_rating}`
                        : '🆕 Новый'}
                    </div>

                    {/* Счётчик повторов (популярность) */}
                    <div className="absolute top-2 right-2 rounded-full bg-black/60 backdrop-blur px-2 py-0.5 text-[11px] font-semibold">
                      🔥 {tpl.generations_count}
                    </div>

                    {/* Название, описание и кнопка повтора тренда */}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2 pt-8 text-left">
                      <p className="text-sm font-semibold">{tpl.name}</p>
                      {tpl.description && (
                        <p className="mt-0.5 text-[11px] leading-snug opacity-70 line-clamp-2">
                          {tpl.description}
                        </p>
                      )}
                      <button
                        onClick={() => {
                          haptic('light')
                          setSelected(tpl)
                        }}
                        className="mt-1.5 w-full rounded-lg bg-indigo-500 py-1.5 text-xs font-bold active:scale-95 transition"
                      >
                        Повторить тренд · ✨ {tpl.price_credits}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        ) : (
          <MyVideos telegramId={telegramId} botUsername={me?.bot_username ?? ''} refreshKey={history.length} />
        )}
      </div>

      {/* Модалки */}
      {selected && (
        <CreateModal
          template={selected}
          credits={credits}
          onClose={() => setSelected(null)}
          onSubmit={handleSubmit}
          notify={(msg) => {
            setToast(msg)
            haptic('heavy')
          }}
        />
      )}
      {showTopUp && <TopUpModal onClose={() => setShowTopUp(false)} />}

      {/* Всплывающие уведомления */}
      <Toast message={toast} onDone={() => setToast(null)} />
      {submitting && (
        <p className="fixed bottom-4 inset-x-4 rounded-lg bg-black/70 px-3 py-2 text-sm text-center">
          Отправляем фото...
        </p>
      )}
    </div>
  )
}
