/**
 * CreateTab.tsx — экран «Create» (как студия на kie.ai):
 *   - категории (фото / видео / чат; аудио — заглушка «скоро»);
 *   - сетка моделей с ценами, выбранная подсвечена;
 *   - форма: слоты фото (если модели нужны), промпт, Input-поля модели;
 *   - живая цена (пересчёт от параметров, те же правила, что на бэкенде);
 *   - «Сгенерировать» -> POST /api/generate -> экран ожидания.
 * Заменяет прежний каталог-список AIModelsTab (модалка CreateModal не
 * используется: всё творится прямо на вкладке).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchAiModels, generateVideo } from '../api'
import { haptic } from '../telegram'
import ChatTab from './ChatTab'
import ModelFields from './ModelFields'
import AnimatedGradientText from './magicui/AnimatedGradientText'
import BlurFade from './magicui/BlurFade'
import BorderBeam from './magicui/BorderBeam'
import ShimmerButton from './magicui/ShimmerButton'
import type { AiModel, GenerationHistory } from '../types'

interface Props {
  credits: number
  /** Последние генерации для блока «Последние результаты» */
  history: GenerationHistory[]
  /** Успешный запуск: передаём task_id, App переключается на экран ожидания */
  onSubmitted: (taskId: string) => void
  /** Всплывающее уведомление на уровне приложения */
  notify: (message: string) => void
  /** Баланс изменился вне генерации (чат) — обновить в App */
  onBalanceSpent: () => void
}

/** Максимальный размер одного фото — 10 МБ (как на бэкенде) */
const MAX_PHOTO_MB = 10
const MAX_PROMPT_LENGTH = 5000

type Category = 'image' | 'video' | 'chat'

/** Значения формы из default полей модели */
function defaultParams(fields: AiModel['fields']): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    if (f.default !== null && f.default !== undefined) out[f.name] = f.default
  }
  return out
}

/** Иконка модели: по провайдеру, иначе по типу результата */
function modelIcon(m: AiModel): string {
  const p = m.provider.toLowerCase()
  if (p.includes('google')) return '🍌'
  if (p.includes('kling')) return '🎥'
  if (p.includes('seedream') || p.includes('seedance')) return '🌊'
  if (p.includes('minimax')) return '🐙'
  if (p.includes('wan')) return '🐾'
  if (p.includes('grok')) return '⚡'
  if (p.includes('pixverse')) return '🎨'
  if (p.includes('veo')) return '🎬'
  return m.kind === 'image' ? '🖼️' : '🎬'
}

export default function CreateTab({ credits, history, onSubmitted, notify, onBalanceSpent }: Props) {
  const [models, setModels] = useState<AiModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [category, setCategory] = useState<Category>('image')
  const [modelId, setModelId] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [params, setParams] = useState<Record<string, unknown>>({})
  const [submitting, setSubmitting] = useState(false)

  // Фото-слоты: length = required_photos активной модели; null — слот пуст
  const [photos, setPhotos] = useState<(File | null)[]>([])
  const [previews, setPreviews] = useState<(string | null)[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activeSlot = useRef(0)

  useEffect(() => {
    fetchAiModels()
      .then((list) => {
        setModels(list)
        // По умолчанию — первая модель выбранной категории
        const first = list.find((m) => m.kind === 'image')
        if (first) selectModel(first)
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Ошибка загрузки'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const active = useMemo(
    () => models?.find((m) => m.model_id === modelId) ?? null,
    [models, modelId],
  )

  const categoryModels = useMemo(
    () => (models ?? []).filter((m) => m.kind === category),
    [models, category],
  )

  /** Выбор модели: сброс формы под её требования */
  function selectModel(m: AiModel) {
    haptic('light')
    setModelId(m.model_id)
    setParams(defaultParams(m.fields))
    setPrompt('')
    setPhotos(Array(m.required_photos).fill(null))
    setPreviews(Array(m.required_photos).fill(null))
  }

  function switchCategory(cat: Category) {
    haptic('light')
    setCategory(cat)
    if (cat === 'chat') return // в чате модель не выбирается
    const list = models ?? []
    const next = list.find((m) => m.model_id === modelId)
    if (!next || next.kind !== cat) {
      const first = list.find((m) => m.kind === cat)
      if (first) selectModel(first)
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) {
      notify(`Фото слишком большое (${Math.round(file.size / 1024 / 1024)} МБ). Максимум ${MAX_PHOTO_MB} МБ.`)
      haptic('heavy')
      e.target.value = ''
      return
    }
    const slot = activeSlot.current
    setPhotos((prev) => prev.map((p, i) => (i === slot ? file : p)))
    setPreviews((prev) => prev.map((p, i) => (i === slot ? URL.createObjectURL(file) : p)))
    haptic('light')
  }

  function openPicker(slot: number) {
    activeSlot.current = slot
    fileInputRef.current?.click()
  }

  /** Живая цена: база * множители выбранных параметров — та же формула,
   *  что и на бэкенде (compute_price), поэтому показ = цена списания */
  const price = useMemo(() => {
    if (!active) return 0
    let factor = 1
    for (const [fieldName, values] of Object.entries(active.price_rules ?? {})) {
      const value = params[fieldName]
      if (value === undefined) continue
      factor *= values[String(value)] ?? 1
    }
    return Math.max(1, Math.ceil(active.price_credits * factor))
  }, [active, params])

  const photosLoaded = photos.every((p) => p !== null)
  const canSubmit =
    !!active &&
    !submitting &&
    credits >= price &&
    photosLoaded &&
    prompt.trim().length > 0

  async function submit() {
    if (!active || !canSubmit) return
    setSubmitting(true)
    try {
      const res = await generateVideo(
        null,
        photos.filter((p): p is File => p !== null),
        prompt.trim(),
        active.model_id,
        Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined)),
      )
      haptic('medium')
      onSubmitted(res.task_id)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Неизвестная ошибка')
      haptic('heavy')
    } finally {
      setSubmitting(false)
    }
  }

  if (error) {
    return <p className="pt-6 text-sm text-red-400">{error}</p>
  }

  if (models === null) {
    return (
      <div className="pt-8 flex justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-indigo-400 animate-spin" />
      </div>
    )
  }

  const recent = history.slice(0, 3)

  return (
    <div className="pt-4 space-y-4">
      <h1 className="text-lg font-bold">
        <AnimatedGradientText>Create</AnimatedGradientText>
      </h1>

      {/* Категории: фото / видео / чат; аудио пока не поддерживается бэкендом */}
      <div className="flex rounded-xl bg-white/5 p-1">
        {([
          ['image', 'Фото', true],
          ['video', 'Видео', true],
          ['audio', 'Аудио', false],
          ['chat', 'Чат', true],
        ] as const).map(([key, label, enabled]) => (
          <button
            key={key}
            disabled={!enabled}
            onClick={() => switchCategory(key as Category)}
            className={
              'flex-1 rounded-lg py-2 text-sm font-semibold transition ' +
              (category === key
                ? 'bg-indigo-500'
                : enabled
                  ? 'opacity-60'
                  : 'opacity-25 cursor-not-allowed')
            }
          >
            {label}
          </button>
        ))}
      </div>

      {/* Вкладка «Чат»: текстовые модели вместо генерации */}
      {category === 'chat' && (
        <ChatTab credits={credits} onBalanceSpent={onBalanceSpent} notify={notify} />
      )}

      {/* Активная модель (с бегущим лучом по рамке — Magic UI BorderBeam) */}
      {category !== 'chat' && active && (
        <div className="relative rounded-xl bg-white/5 p-3 flex items-center gap-3">
          <BorderBeam size={40} duration={4} />
          <div className="w-10 h-10 shrink-0 rounded-lg bg-indigo-500/20 flex items-center justify-center text-xl">
            {modelIcon(active)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-semibold uppercase tracking-wide opacity-50">
              Активная модель
            </p>
            <p className="font-semibold text-sm truncate">{active.name}</p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/10 px-2.5 py-1 text-xs whitespace-nowrap text-amber-200/80">
            🪙 <span className="font-semibold text-amber-200">{price}</span>
          </span>
        </div>
      )}

      {/* Сетка моделей категории (каскадное появление — Magic UI BlurFade) */}
      {category !== 'chat' && (
      <div className="grid grid-cols-2 gap-2">
        {categoryModels.map((m, i) => {
          const selected = m.model_id === modelId
          return (
            <BlurFade key={m.model_id} delay={Math.min(i * 0.04, 0.3)} className="h-full">
            <button
              onClick={() => selectModel(m)}
              className={
                'flex h-full w-full flex-col rounded-xl p-3 text-left transition active:scale-[0.98] ' +
                (selected
                  ? 'bg-indigo-500/30 ring-1 ring-indigo-400'
                  : 'bg-white/5')
              }
            >
              <div className="flex items-start gap-2">
                <span className="text-lg leading-none mt-0.5">{modelIcon(m)}</span>
                <div className="min-w-0">
                  <p className="font-semibold text-xs leading-tight">{m.name}</p>
                  <p className="mt-0.5 text-[11px] leading-snug opacity-50 line-clamp-2">
                    {m.description}
                  </p>
                </div>
              </div>
              <span className="mt-auto pt-2 inline-flex items-center gap-1 self-start rounded-full bg-amber-400/10 px-2 py-0.5 text-[11px] text-amber-200/80">
                🪙 <span className="font-semibold text-amber-200">{m.default_price}</span>
              </span>
            </button>
            </BlurFade>
          )
        })}
      </div>
      )}

      {/* Форма активной модели */}
      {category !== 'chat' && active && (
        <div className="space-y-4 rounded-xl bg-white/5 p-3">
          {/* Слоты фото (если модели нужны) */}
          {photos.length > 0 && (
            <div className="space-y-2">
              {photos.map((_, i) => (
                <button
                  key={i}
                  onClick={() => openPicker(i)}
                  className="w-full rounded-xl border-2 border-dashed border-white/20 p-3 flex items-center gap-3 active:scale-[0.99] transition"
                >
                  {previews[i] ? (
                    <img src={previews[i]!} alt="" className="w-14 h-14 rounded-lg object-cover" />
                  ) : (
                    <div className="w-14 h-14 rounded-lg bg-white/5 flex items-center justify-center text-xl">
                      +
                    </div>
                  )}
                  <span className="text-sm opacity-80 text-left">
                    {`Фото ${i + 1} (обязательно)`}
                    {previews[i] && <span className="block text-xs text-emerald-400">загружено</span>}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Промпт: обязателен для всех прямых моделей */}
          <label className="block">
            <span className="text-xs opacity-60">
              {photos.length > 0
                ? 'Промпт — опишите, что сделать с фото'
                : 'Промпт — опишите, что нужно сгенерировать'}
            </span>
            <textarea
              rows={4}
              value={prompt}
              maxLength={MAX_PROMPT_LENGTH}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                photos.length > 0
                  ? 'Например: смени материал платья на прозрачное стекло, сохрани позу и свет'
                  : 'Опишите, что должно быть на результате'
              }
              className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none resize-none"
            />
          </label>

          {/* Input-поля модели (параметры Kie.ai) */}
          {active.fields.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide opacity-60">
                  Параметры модели
                </span>
                <button
                  onClick={() => { haptic('light'); setParams(defaultParams(active.fields)) }}
                  className="rounded-lg bg-white/10 px-2 py-1 text-xs opacity-70"
                >
                  Сбросить
                </button>
              </div>
              <ModelFields
                fields={active.fields}
                params={params}
                onChange={(name, value) => setParams((prev) => ({ ...prev, [name]: value }))}
              />
            </div>
          )}

          {credits < price && (
            <p className="text-sm text-amber-400">
              Недостаточно коинов: нужно {price}, у вас {credits}.
            </p>
          )}

          {/* Кнопка генерации с живой ценой (Magic UI ShimmerButton) */}
          <ShimmerButton
            disabled={!canSubmit}
            onClick={submit}
            className={
              'w-full py-3 transition ' +
              (canSubmit ? 'active:scale-[0.98]' : 'opacity-50 cursor-not-allowed')
            }
          >
            <span>{submitting ? 'Отправляем...' : 'Сгенерировать'}</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold">
              🪙 {price}
            </span>
          </ShimmerButton>
        </div>
      )}

      {/* Скрытый input: accept ограничивает выбор изображениями */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Последние результаты (в чате не показываем) */}
      {category !== 'chat' && recent.length > 0 && (
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide opacity-60">
            Последние результаты
          </p>
          <div className="mt-2 space-y-2">
            {recent.map((h) => (
              <div key={h.id} className="rounded-xl bg-white/5 p-3 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold min-w-0 truncate">
                  {h.template_name ?? `Генерация #${h.id}`}
                </p>
                <span
                  className={
                    'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
                    (h.status === 'completed'
                      ? 'bg-emerald-500/30 text-emerald-300'
                      : h.status === 'processing'
                        ? 'bg-indigo-500/30 text-indigo-300'
                        : 'bg-red-500/30 text-red-300')
                  }
                >
                  {h.status === 'completed' ? 'готово' : h.status === 'processing' ? 'генерация...' : 'ошибка'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
