/**
 * TemplatesTab.tsx — вкладка «ИИ и Шаблоны».
 * Список шаблонов (вкл/выкл, редактировать, удалить) + форма создания/редактирования.
 * api_key приходит замаскированным ('sk-***1234'); маска при сохранении не отправляется.
 * Исключения: 'mock' (тест-режим) и пустое значение (общий KIE_API_KEY из .env) —
 * не секреты, по ним в списке рисуется бейдж режима.
 */
import { useCallback, useEffect, useState } from 'react'
import { createTemplate, deleteTemplate, fetchAdminTemplates, fetchReferenceSupport, updateTemplate, uploadVideo } from '../../api'
import { haptic } from '../../telegram'
import type { TemplateAdmin, TemplateUpsert } from '../../types'


/** Бейдж режима ключа для списка шаблонов: mock / общий Kie.ai; у своего ключа бейджа нет */
function keyModeBadge(apiKey: string | null): { label: string; className: string } | null {
  const key = (apiKey ?? '').trim().toLowerCase()
  if (key === 'mock') return { label: '🧪 Mock (тест)', className: 'bg-amber-500/20 text-amber-300' }
  if (!key) return { label: '🔑 Общий Kie.ai', className: 'bg-sky-500/20 text-sky-300' }
  return null
}

/** Пустая форма */
const EMPTY: TemplateUpsert = {
  name: '', fal_model_id: '', ai_provider: 'Kie.ai', api_key: '', prompt: '',
  reference_video_url: '', required_photos: 1, price_credits: 1, cost_usd: 0, is_active: true,
}

/**
 * Модели Kie.ai, которые умеет бэкенд (см. DEFAULT_MODEL_ID и ветки
 * _build_task_input в ai_service.py). Пункт «Другая модель» включает
 * текстовое поле для произвольного ID из документации Kie.ai.
 */
const KIE_MODEL_OPTIONS: { id: string; label: string; hint: string }[] = [
  {
    id: 'kling-2.6/image-to-video',
    label: 'Kling 2.6 — фото → видео (по умолчанию)',
    hint: 'Одно фото: персонаж или объект «оживает» по промпту. Пустое поле = эта модель.',
  },
  {
    id: 'kling-3.0/video',
    label: 'Kling 3.0 — 1–3 фото (элементы сцены)',
    hint: 'До 3 фото: именованные элементы (человек, машина...) в одном видео.',
  },
  {
    id: 'kling-2.6/motion-control',
    label: 'Kling 2.6 — Motion Control (по референс-видео)',
    hint: 'Повторяет движение из референс-видео тренда. Нужен загруженный референс.',
  },
]

/** Значение пункта «своя модель» в выпадающем меню */
const CUSTOM_MODEL = '__custom__'

export default function TemplatesTab() {
  const [templates, setTemplates] = useState<TemplateAdmin[]>([])
  const [editing, setEditing] = useState<TemplateAdmin | null>(null)
  const [form, setForm] = useState<TemplateUpsert>(EMPTY)
  const [showForm, setShowForm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  /**
   * Поддерживает ли выбранная модель референс-видео — спрашиваем бэкенд
   * (ai_service.supports_reference_video). Блок «Референс-видео» в форме
   * показывается только для таких моделей, администратору не нужно гадать.
   * Стартуем false: модель по умолчанию (kling-2.6/image-to-video) референс
   * не использует; эффект ниже уточняет флаг при смене модели.
   */
  const [refSupported, setRefSupported] = useState(false)
  /** «Другая модель»: показываем текстовое поле вместо выпадающего списка */
  const [customModel, setCustomModel] = useState(false)

  // При смене модели уточняем на бэкенде, нужен ли референс-видео.
  // Дебаунс 400 мс — чтобы не дёргать API на каждом символе «Другой модели».
  useEffect(() => {
    const modelId = (form.fal_model_id ?? '').trim()
    if (!modelId) {
      setRefSupported(false)
      return
    }
    const timer = setTimeout(() => {
      fetchReferenceSupport(modelId)
        .then(setRefSupported)
        .catch(() => setRefSupported(true)) // сеть упала — лучше показать блок, чем спрятать
    }, 400)
    return () => clearTimeout(timer)
  }, [form.fal_model_id])

  const load = useCallback(async () => {
    try {
      setTemplates(await fetchAdminTemplates())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** Открыть форму редактирования / создания */
  function openForm(t?: TemplateAdmin) {
    if (t) {
      setEditing(t)
      // ID нет в списке известных моделей -> сразу режим «Другая модель»
      setCustomModel(
        Boolean(t.fal_model_id) &&
        !KIE_MODEL_OPTIONS.some((m) => m.id === t.fal_model_id),
      )
      setForm({
        name: t.name, description: t.description, ai_provider: t.ai_provider,
        fal_model_id: t.fal_model_id,
        api_key: t.api_key ?? '', prompt: t.prompt,
        reference_video_url: t.reference_video_url ?? '', source_video_url: t.source_video_url ?? '',
        preview_url: t.preview_url ?? '', required_photos: t.required_photos,
        price_credits: t.price_credits, cost_usd: t.cost_usd, is_active: t.is_active,
      })
    } else {
      setEditing(null)
      setForm(EMPTY)
      setCustomModel(false)
    }
    setShowForm(true)
  }

  /**
   * Загрузка видеофайла с устройства: файл уходит по частям (лимит Vercel
   * 4.5 МБ на запрос), бэкенд склеивает и хранит в БД, возвращает
   * постоянную ссылку /api/reference-files/<id> — подставляем в форму.
   */
  async function handleVideoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingVideo(true)
    setUploadProgress(0)
    setError(null)
    try {
      const url = await uploadVideo(file, (sent, total) =>
        setUploadProgress(Math.round((sent / total) * 100)),
      )
      setForm((f) => ({ ...f, reference_video_url: url }))
      haptic('success')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки видео')
    } finally {
      setUploadingVideo(false)
      e.target.value = '' // позволяем выбрать тот же файл повторно
    }
  }

  /** Сохранение: маску api_key не отправляем — бэкенд сохранит старый ключ */
  async function save() {
    try {
      const body: TemplateUpsert = { ...form }
      if (body.api_key?.includes('***')) delete body.api_key
      if (editing) await updateTemplate(editing.id, body)
      else await createTemplate(body)
      setShowForm(false)
      await load()
      haptic('success')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка сохранения')
    }
  }

  async function remove(t: TemplateAdmin) {
    if (!confirm(`Удалить шаблон «${t.name}»?`)) return
    try {
      await deleteTemplate(t.id)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка удаления')
    }
  }

  async function toggleActive(t: TemplateAdmin) {
    try {
      await updateTemplate(t.id, { is_active: !t.is_active })
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    }
  }

  return (
    <div className="space-y-3">
      <button
        onClick={() => openForm()}
        className="w-full rounded-xl bg-indigo-500 py-3 font-bold active:scale-[0.98] transition"
      >
        + Новый шаблон
      </button>

      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {templates.map((t) => (
        <div key={t.id} className="rounded-xl bg-white/5 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">{t.name}</p>
            {/* Переключатель активности */}
            <button
              onClick={() => toggleActive(t)}
              className={
                'rounded-full px-3 py-1 text-xs font-semibold ' +
                (t.is_active ? 'bg-emerald-500/30 text-emerald-300' : 'bg-white/10 opacity-60')
              }
            >
              {t.is_active ? 'активен' : 'выключен'}
            </button>
          </div>
          <p className="text-xs opacity-60">
            {t.ai_provider}
            {keyModeBadge(t.api_key) && (
              <span
                className={
                  'mx-1.5 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ' +
                  keyModeBadge(t.api_key)!.className
                }
              >
                {keyModeBadge(t.api_key)!.label}
              </span>
            )}
            · {t.required_photos} фото · ✨{t.price_credits} · ${t.cost_usd} · 🎬 {t.total_generations}
          </p>

          {/* Бейдж качества: зелёный/серый при нормальном рейтинге, красный при низком */}
          {t.avg_rating !== null ? (
            t.is_low_quality ? (
              <p className="rounded-lg bg-red-500/25 px-2 py-1 text-xs text-red-300">
                ⚠️ Низкий рейтинг ({t.avg_rating} из 10, {t.ratings_count} оценок) — проверьте промпт
              </p>
            ) : (
              <p className="text-xs text-amber-300">⭐ {t.avg_rating} ({t.ratings_count} оценок)</p>
            )
          ) : (
            <p className="text-xs opacity-40">Оценок пока нет · 🎬 {t.total_generations} генераций</p>
          )}

          <div className="flex gap-2">
            <button
              onClick={() => openForm(t)}
              className="flex-1 rounded-lg bg-white/10 py-2 text-sm active:scale-95 transition"
            >
              Редактировать
            </button>
            <button
              onClick={() => remove(t)}
              className="flex-1 rounded-lg bg-red-500/30 py-2 text-sm active:scale-95 transition"
            >
              Удалить
            </button>
          </div>
        </div>
      ))}

      {/* Форма создания/редактирования */}
      {showForm && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 p-2">
          <div className="fade-up w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-[#232e3c] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold">{editing ? 'Редактирование' : 'Новый шаблон'}</h3>
              <button onClick={() => setShowForm(false)} className="rounded-full bg-white/10 w-8 h-8">✕</button>
            </div>

            {([
              ['name', 'Название', 'text'],
              ['ai_provider', 'Название ИИ (провайдера)', 'text'],
              ['preview_url', 'URL превью', 'text'],
              ['source_video_url', 'URL исходного видео', 'text'],
            ] as const).map(([field, label, type]) => (
              <label key={field} className="block">
                <span className="text-xs opacity-60">{label}</span>
                <input
                  type={type}
                  value={(form[field] as string) ?? ''}
                  onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                  className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                />
              </label>
            ))}

            {/* Модель Kie.ai: выпадающий список известных моделей бэкенда;
                «Другая модель» открывает текстовое поле для произвольного ID */}
            <label className="block">
              <span className="text-xs opacity-60">Модель Kie.ai</span>
              <select
                value={
                  customModel
                    ? CUSTOM_MODEL
                    : form.fal_model_id || KIE_MODEL_OPTIONS[0].id
                }
                onChange={(e) => {
                  const v = e.target.value
                  if (v === CUSTOM_MODEL) {
                    setCustomModel(true)
                  } else {
                    setCustomModel(false)
                    setForm({ ...form, fal_model_id: v })
                  }
                }}
                className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
              >
                {KIE_MODEL_OPTIONS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value={CUSTOM_MODEL}>Другая модель — ввести ID вручную</option>
              </select>
              {customModel ? (
                <input
                  type="text"
                  value={form.fal_model_id ?? ''}
                  onChange={(e) => setForm({ ...form, fal_model_id: e.target.value })}
                  placeholder="точный ID модели из документации Kie.ai"
                  className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                />
              ) : (
                <span className="mt-1 block text-xs opacity-40">
                  {KIE_MODEL_OPTIONS.find(
                    (m) => m.id === (form.fal_model_id ?? ''),
                  )?.hint ?? KIE_MODEL_OPTIONS[0].hint}
                </span>
              )}
            </label>

            {/* API-ключ необязателен: пусто -> общий KIE_API_KEY из .env; "mock" -> тестовый режим */}
            <label className="block">
              <span className="text-xs opacity-60">API-ключ (необязательно)</span>
              <input
                type="text"
                value={form.api_key ?? ''}
                onChange={(e) => setForm({ ...form, api_key: e.target.value })}
                placeholder="пусто — общий ключ Kie.ai · mock — тест"
                className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
              />
              <span className="mt-1 block text-xs opacity-40">
                Оставьте пустым, чтобы использовать общий KIE_API_KEY из .env (или введите mock для бесплатного теста)
              </span>
            </label>

            {/* Описание тренда — его видит клиент на карточке */}
            <label className="block">
              <span className="text-xs opacity-60">Описание тренда (видит клиент)</span>
              <textarea
                rows={3}
                value={form.description ?? ''}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Например: это ИИ-тренд из Reels, где игрушечная машинка «оживает» и превращается в настоящую при проезде через тоннель"
                className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none resize-none"
              />
            </label>

            {/* Загрузчик референс-видео: только для моделей, которые реально
                используют референс (спрашиваем бэкенд, см. refSupported) */}
            {refSupported && (
            <div className="rounded-xl bg-white/5 p-3 space-y-2">
              <span className="text-xs opacity-60">Референс-видео тренда</span>
              {form.reference_video_url && (
                <video
                  src={form.reference_video_url.startsWith('http')
                    ? form.reference_video_url
                    : `${import.meta.env.VITE_API_URL ?? 'http://localhost:8000'}${form.reference_video_url}`}
                  controls
                  muted
                  playsInline
                  className="w-full rounded-lg"
                />
              )}
              <div className="flex items-center gap-2">
                <label className="flex-1 cursor-pointer rounded-lg bg-indigo-500/80 px-3 py-2 text-center text-sm font-semibold active:scale-95 transition">
                  {uploadingVideo ? `Загрузка... ${uploadProgress}%` : 'Загрузить файл'}
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime,video/webm"
                    className="hidden"
                    onChange={handleVideoUpload}
                    disabled={uploadingVideo}
                  />
                </label>
              </div>
              <label className="block">
                <span className="text-xs opacity-60">...или вставьте внешнюю ссылку</span>
                <input
                  type="text"
                  value={form.reference_video_url ?? ''}
                  onChange={(e) => setForm({ ...form, reference_video_url: e.target.value })}
                  placeholder="https://... или /static/references/..."
                  className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                />
              </label>
            </div>
            )}

            <label className="block">
              <span className="text-xs opacity-60">Промпт</span>
              <textarea
                rows={3}
                value={form.prompt ?? ''}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none resize-none"
              />
            </label>

            <div className="grid grid-cols-3 gap-2">
              <label className="block">
                <span className="text-xs opacity-60">Фото</span>
                <select
                  value={form.required_photos}
                  onChange={(e) => setForm({ ...form, required_photos: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
                >
                  {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="text-xs opacity-60">Цена ✨</span>
                <input
                  type="number" min={1}
                  value={form.price_credits ?? 1}
                  onChange={(e) => setForm({ ...form, price_credits: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
                />
              </label>
              <label className="block">
                <span className="text-xs opacity-60">Себестоим. $</span>
                <input
                  type="number" min={0} step={0.01}
                  value={form.cost_usd ?? 0}
                  onChange={(e) => setForm({ ...form, cost_usd: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
                />
              </label>
            </div>

            <button
              onClick={save}
              className="w-full rounded-xl bg-indigo-500 py-3 font-bold active:scale-[0.98] transition"
            >
              Сохранить
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
