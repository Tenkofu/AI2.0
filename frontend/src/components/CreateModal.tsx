/**
 * CreateModal.tsx — модальное окно создания видео.
 * Динамически рисует нужное число слотов загрузки (template.required_photos,
 * от 1 до 3). Кнопка «Создать» активна, когда все фото загружены
 * и хватает кредитов (price_credits).
 * Шаблоны с required_photos = 0 (text-to-video / text-to-image модели)
 * вместо слотов фото показывают обязательный ввод промпта.
 */
import { useRef, useState } from 'react'
import { haptic } from '../telegram'
import type { Template } from '../types'

interface Props {
  template: Template
  credits: number
  onClose: () => void
  onSubmit: (photos: File[], userPrompt?: string) => void
  /** Показ всплывающего уведомления на уровне приложения */
  notify?: (message: string) => void
}

/** Максимальный размер одного фото — 10 МБ (как на бэкенде) */
const MAX_PHOTO_MB = 10
/** Максимум символов промпта (лимит Kie.ai для text-to-image моделей) */
const MAX_PROMPT_LENGTH = 5000

export default function CreateModal({ template, credits, onClose, onSubmit, notify }: Props) {
  // Массив файлов длиной required_photos; null — слот ещё не заполнен
  const [photos, setPhotos] = useState<(File | null)[]>(
    Array(template.required_photos).fill(null),
  )
  const [previews, setPreviews] = useState<(string | null)[]>(
    Array(template.required_photos).fill(null),
  )
  // Промпт клиента — обязателен для шаблонов без фото
  const [userPrompt, setUserPrompt] = useState('')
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

  const allLoaded = photos.every((p) => p !== null)
  const enoughCredits = credits >= template.price_credits
  const canSubmit = promptOnly
    ? enoughCredits && userPrompt.trim().length > 0
    : allLoaded && enoughCredits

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

        {/* Цена шаблона */}
        <p className="text-sm text-center">
          Стоимость: <span className="font-semibold">✨ {template.price_credits}</span>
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

        {credits < template.price_credits && (
          <p className="text-sm text-amber-400 text-center">
            Недостаточно генераций: нужно {template.price_credits}, у вас {credits}. Пополните баланс.
          </p>
        )}

        <button
          disabled={!canSubmit}
          onClick={() => {
            haptic('medium')
            if (promptOnly) {
              onSubmit([], userPrompt.trim())
            } else {
              onSubmit(photos.filter((p): p is File => p !== null))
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
