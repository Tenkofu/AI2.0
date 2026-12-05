/**
 * CreateModal.tsx — модальное окно создания видео.
 * Динамически рисует нужное число слотов загрузки (template.required_photos,
 * от 1 до 3). Кнопка «Создать» активна, когда все фото загружены
 * и хватает кредитов (price_credits).
 * Шаблоны с required_photos = 0 (text-to-video / text-to-image модели)
 * вместо слотов фото показывают обязательный ввод промпта.
 * Для прямого использования ИИ (вкладка «ИИ») рисует Input-поля модели
 * (fields): dropdown / сегментированные кнопки / тумблеры / числа / текст,
 * и показывает СТОИМОСТЬ В РЕАЛЬНОМ ВРЕМЕНИ: цена пересчитывается на ходу
 * при смене параметров (price_rules — те же множители, что на бэкенде).
 */
import { useMemo, useRef, useState } from 'react'
import { haptic } from '../telegram'
import type { ModelFieldDef, Template } from '../types'

interface Props {
  template: Template
  credits: number
  onClose: () => void
  onSubmit: (photos: File[], userPrompt?: string, params?: Record<string, unknown>) => void
  /** Input-поля модели ИИ (вкладка «ИИ»); для трендовых шаблонов не задаётся */
  fields?: ModelFieldDef[]
  /** Множители цены от параметров (как на бэкенде); для трендовых не задаётся */
  priceRules?: Record<string, Record<string, number>>
  /** Показ всплывающего уведомления на уровне приложения */
  notify?: (message: string) => void
}

/** Максимальный размер одного фото — 10 МБ (как на бэкенде) */
const MAX_PHOTO_MB = 10
/** Максимум символов промпта (лимит Kie.ai для text-to-image моделей) */
const MAX_PROMPT_LENGTH = 5000

/** Значения формы из default полей модели (null/undefined — не заполняем) */
function defaultParams(fields: ModelFieldDef[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields ?? []) {
    if (f.default !== null && f.default !== undefined) out[f.name] = f.default
  }
  return out
}

export default function CreateModal({ template, credits, onClose, onSubmit, fields, priceRules, notify }: Props) {
  // Массив файлов длиной required_photos; null — слот ещё не заполнен
  const [photos, setPhotos] = useState<(File | null)[]>(
    Array(template.required_photos).fill(null),
  )
  const [previews, setPreviews] = useState<(string | null)[]>(
    Array(template.required_photos).fill(null),
  )
  // Промпт клиента — обязателен для шаблонов без фото
  const [userPrompt, setUserPrompt] = useState('')
  // Параметры модели «ИИ» (Input-поля Kie.ai), стартуют из default полей
  const [params, setParams] = useState<Record<string, unknown>>(() => defaultParams(fields))
  const fileInputRef = useRef<HTMLInputElement>(null)
  const activeSlot = useRef<number>(0)

  /** Шаблон без фото: генерация только по текстовому описанию */
  const promptOnly = template.required_photos === 0

  /** Обработка выбора файла для конкретного слота */
  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    // Проверка размера до отправки — мгновенная подсказка вместо ошибки сервера
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) {
      notify?.(`Фото слишком большое (${Math.round(file.size / 1024 / 1024)} МБ). Максимум ${MAX_PHOTO_MB} МБ.`)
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

  // Живая цена: база * множители выбранных параметров — та же формула,
  // что и на бэкенде (compute_price в direct_models.py), поэтому
  // показанная цена = цена списания.
  const price = useMemo(() => {
    let factor = 1
    for (const [fieldName, values] of Object.entries(priceRules ?? {})) {
      const value = params[fieldName]
      if (value === undefined) continue
      factor *= values[String(value)] ?? 1
    }
    return Math.max(1, Math.ceil(template.price_credits * factor))
  }, [priceRules, params, template.price_credits])

  const allLoaded = photos.every((p) => p !== null)
  const enoughCredits = credits >= price
  const canSubmit = promptOnly
    ? enoughCredits && userPrompt.trim().length > 0
    : allLoaded && enoughCredits

  /** Значение одного Input-поля модели */
  function setParam(name: string, value: unknown) {
    setParams((prev) => ({ ...prev, [name]: value }))
  }

  /** Отрисовка одного Input-поля модели (как форма на kie.ai) */
  function renderField(f: ModelFieldDef) {
    const value = params[f.name]
    const isSegmented = f.type === 'select' && f.ui === 'segmented'
    return (
      <div key={f.name} className="space-y-1">
        <span className="text-xs opacity-60">{f.label}</span>
        {isSegmented ? (
          <div className="flex flex-wrap gap-1.5">
            {(f.options ?? []).map((opt) => (
              <button
                key={opt}
                onClick={() => { haptic('light'); setParam(f.name, opt) }}
                className={
                  'rounded-lg px-3 py-1.5 text-sm transition ' +
                  (value === opt
                    ? 'bg-indigo-500 font-semibold'
                    : 'bg-white/10 opacity-70')
                }
              >
                {opt}
              </button>
            ))}
          </div>
        ) : f.type === 'select' ? (
          <select
            value={String(value ?? '')}
            onChange={(e) => { haptic('light'); setParam(f.name, e.target.value) }}
            className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
          >
            {(f.options ?? []).map((opt) => (
              <option key={opt} value={opt} className="bg-[#232e3c]">{opt}</option>
            ))}
          </select>
        ) : f.type === 'boolean' ? (
          <button
            onClick={() => { haptic('light'); setParam(f.name, !value) }}
            className={
              'flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm transition ' +
              (value ? 'bg-indigo-500/40' : 'bg-white/10 opacity-70')
            }
          >
            <span>{value ? 'Включено' : 'Выключено'}</span>
            <span
              className={
                'relative h-5 w-9 rounded-full transition ' + (value ? 'bg-indigo-400' : 'bg-white/20')
              }
            >
              <span
                className={
                  'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ' +
                  (value ? 'left-[18px]' : 'left-0.5')
                }
              />
            </span>
          </button>
        ) : f.type === 'number' ? (
          <input
            type="number"
            inputMode="numeric"
            value={value === undefined || value === null ? '' : String(value)}
            min={f.min}
            max={f.max}
            step={f.integer ? 1 : 'any'}
            placeholder={f.placeholder}
            onChange={(e) => {
              const raw = e.target.value
              if (raw === '') { setParam(f.name, undefined); return }
              const num = f.integer ? parseInt(raw, 10) : parseFloat(raw)
              setParam(f.name, Number.isNaN(num) ? undefined : num)
            }}
            className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none placeholder:opacity-40"
          />
        ) : (
          <div>
            <input
              type="text"
              value={typeof value === 'string' ? value : ''}
              maxLength={f.char_limit}
              placeholder={f.placeholder}
              onChange={(e) => setParam(f.name, e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none placeholder:opacity-40"
            />
            {f.char_limit && (
              <span className="mt-1 block text-right text-xs opacity-40">
                {String(value ?? '').length}/{f.char_limit}
              </span>
            )}
          </div>
        )}
        {f.hint && <span className="block text-xs leading-snug opacity-50">{f.hint}</span>}
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-20 flex items-end sm:items-center justify-center bg-black/70 p-3">
      <div className="fade-up w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl bg-[#232e3c] p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">{template.name}</h2>
          <button onClick={onClose} className="rounded-full bg-white/10 w-8 h-8">✕</button>
        </div>

        {/* Предпросмотр тренда: приоритет у референс-видео */}
        {(template.reference_video_url || template.source_video_url) && (
          <video
            src={
              (template.reference_video_url || template.source_video_url)!.startsWith('http')
                ? (template.reference_video_url || template.source_video_url)!
                : `${import.meta.env.VITE_API_URL ?? 'http://localhost:8000'}${template.reference_video_url || template.source_video_url}`
            }
            className="w-full aspect-[9/16] max-h-[40vh] rounded-xl object-cover"
            autoPlay muted loop playsInline preload="metadata"
          />
        )}
        {template.description && <p className="text-sm opacity-70">{template.description}</p>}

        {/* Цена: для моделей «ИИ» пересчитывается при смене параметров.
            Финальная цена сверяется с фактическим списанием Kie.ai
            (creditsConsumed) — см. фоновую задачу бэкенда */}
        <p className="text-sm text-center">
          Стоимость: <span className="font-semibold">🪙 {price}</span>
          <span className="block text-xs opacity-40">
            {Object.keys(priceRules ?? {}).length > 0
              ? 'зависит от выбранных параметров; итог — по факту списания Kie.ai'
              : 'итог — по факту списания Kie.ai'}
          </span>
        </p>

        {/* Памятка для лучшего результата — только для фото-шаблонов */}
        {!promptOnly && (
          <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300">
            💡 Для лучшего результата загрузите чёткие фото при хорошем освещении:
            лицо целиком, без очков и головных уборов, объект — крупным планом.
          </p>
        )}

        {/* Шаблоны «только текст»: ввод промпта вместо слотов фото */}
        {promptOnly ? (
          <label className="block">
            <span className="text-xs opacity-60">Промпт — опишите, что нужно сгенерировать</span>
            <textarea
              rows={4}
              value={userPrompt}
              maxLength={MAX_PROMPT_LENGTH}
              onChange={(e) => setUserPrompt(e.target.value)}
              placeholder="Например: неоновый киберпанк-портрет девушки под дождём, крупный план, кинематографичный свет"
              className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none resize-none"
            />
            <span className="mt-1 block text-right text-xs opacity-40">
              {userPrompt.trim().length}/{MAX_PROMPT_LENGTH}
            </span>
          </label>
        ) : (
        <>
        {/* Динамические слоты загрузки фото */}
        <div className="space-y-2">
          {photos.map((_, i) => (
            <button
              key={i}
              onClick={() => openPicker(i)}
              className="w-full rounded-xl border-2 border-dashed border-white/20 p-3 flex items-center gap-3 active:scale-[0.99] transition"
            >
              {previews[i] ? (
                <img src={previews[i]!} alt="" className="w-16 h-16 rounded-lg object-cover" />
              ) : (
                <div className="w-16 h-16 rounded-lg bg-white/5 flex items-center justify-center text-2xl">
                  📷
                </div>
              )}
              <span className="text-sm opacity-80 text-left">
                {i === 0 ? `Фото ${i + 1} (обязательно)` : `Фото ${i + 1}`}
                {previews[i] && <span className="block text-xs text-emerald-400">загружено</span>}
              </span>
            </button>
          ))}
        </div>

        {/* Скрытый input: accept ограничивает выбор изображениями */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />
        </>
        )}

        {/* Input-поля модели ИИ (вкладка «ИИ») */}
        {fields && fields.length > 0 && (
          <div className="space-y-3 rounded-xl bg-white/5 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide opacity-60">
                Параметры модели
              </span>
              <button
                onClick={() => { haptic('light'); setParams(defaultParams(fields)) }}
                className="rounded-lg bg-white/10 px-2 py-1 text-xs opacity-70"
              >
                Сбросить
              </button>
            </div>
            {fields.map(renderField)}
          </div>
        )}

        {credits < price && (
          <p className="text-sm text-amber-400 text-center">
            Недостаточно коинов: нужно {price}, у вас {credits}. Пополните баланс.
          </p>
        )}

        <button
          disabled={!canSubmit}
          onClick={() => {
            haptic('medium')
            const cleaned = Object.fromEntries(
              Object.entries(params).filter(([, v]) => v !== undefined),
            )
            if (promptOnly) {
              onSubmit([], userPrompt.trim(), cleaned)
            } else {
              onSubmit(photos.filter((p): p is File => p !== null), undefined, cleaned)
            }
          }}
          className={
            'w-full rounded-xl py-3 font-bold transition ' +
            (canSubmit
              ? 'bg-indigo-500 active:scale-[0.98]'
              : 'bg-white/10 opacity-50 cursor-not-allowed')
          }
        >
          {promptOnly ? 'Создать' : 'Создать видео'}
        </button>
      </div>
    </div>
  )
}
