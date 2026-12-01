/**
 * TemplatesTab.tsx — вкладка «ИИ и Шаблоны».
 * Список шаблонов (вкл/выкл, редактировать, удалить) + форма создания/редактирования.
 * api_key приходит замаскированным ('sk-***1234'); маска при сохранении не отправляется.
 * Исключения: 'mock' (тест-режим) и пустое значение (общий KIE_API_KEY из .env) —
 * не секреты, по ним в списке рисуется бейдж режима.
 */
import { useCallback, useEffect, useState } from 'react'
import { createTemplate, deleteTemplate, fetchAdminTemplates, updateTemplate, uploadVideo } from '../../api'
import { haptic } from '../../telegram'
import type { TemplateAdmin, TemplateUpsert } from '../../types'

interface Props {
  telegramId: number
}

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

export default function TemplatesTab({ telegramId }: Props) {
  const [templates, setTemplates] = useState<TemplateAdmin[]>([])
  const [editing, setEditing] = useState<TemplateAdmin | null>(null)
  const [form, setForm] = useState<TemplateUpsert>(EMPTY)
  const [showForm, setShowForm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uploadingVideo, setUploadingVideo] = useState(false)

  const load = useCallback(async () => {
    try {
      setTemplates(await fetchAdminTemplates(telegramId))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки')
    }
  }, [telegramId])

  useEffect(() => {
    load()
  }, [load])

  /** Открыть форму редактирования / создания */
  function openForm(t?: TemplateAdmin) {
    if (t) {
      setEditing(t)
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
    }
    setShowForm(true)
  }

  /**
   * Загрузка видеофайла с устройства: сразу отправляем на бэкенд,
   * получаем ссылку /static/references/... и подставляем в форму.
   */
  async function handleVideoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingVideo(true)
    setError(null)
    try {
      const url = await uploadVideo(telegramId, file)
      setForm((f) => ({ ...f, reference_video_url: url }))
      haptic('success' as never)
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
      if (editing) await updateTemplate(telegramId, editing.id, body)
      else await createTemplate(telegramId, body)
      setShowForm(false)
      haptic('success' as never)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка сохранения')
    }
  }

  async function remove(t: TemplateAdmin) {
    if (!confirm(`Удалить шаблон «${t.name}»?`)) return
    try {
      await deleteTemplate(telegramId, t.id)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка удаления')
    }
  }

  async function toggleActive(t: TemplateAdmin) {
    try {
      await updateTemplate(telegramId, t.id, { is_active: !t.is_active })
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

            {/* ID модели Kie.ai: пусто -> kling-2.6/image-to-video на бэкенде */}
            <label className="block">
              <span className="text-xs opacity-60">ID модели Kie.ai (необязательно)</span>
              <input
                type="text"
                value={form.fal_model_id ?? ''}
                onChange={(e) => setForm({ ...form, fal_model_id: e.target.value })}
                placeholder="kling-2.6/image-to-video"
                className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
              />
              <span className="mt-1 block text-xs opacity-40">
                kling-2.6/image-to-video — по 1 фото · kling-3.0/video — 1–3 фото объекта ·
                kling-2.6/motion-control — по референс-видео. Пусто = kling-2.6/image-to-video
              </span>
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

            {/* Загрузчик референс-видео: файл с устройства + предпросмотр */}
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
                  {uploadingVideo ? 'Загрузка...' : 'Загрузить файл'}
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
