/**
 * TemplatesTab.tsx — вкладка «ИИ и Шаблоны».
 * Список шаблонов (вкл/выкл, редактировать, удалить) + форма создания/редактирования.
 * api_key приходит замаскированным ('sk-***1234'); маска при сохранении не отправляется.
 * Исключения: 'mock' (тест-режим) и пустое значение (общий KIE_API_KEY из .env) —
 * не секреты, по ним в списке рисуется бейдж режима.
 */
import { useCallback, useEffect, useState } from 'react'
import { createTemplate, deleteTemplate, fetchAdminTemplates, fetchAiModels, fetchReferenceSupport, updateTemplate, uploadVideo } from '../../api'
import { CUSTOM_PROVIDER, MODEL_CATALOG, providerForModel, resolveModelInfo } from '../../modelCatalog'
import { haptic } from '../../telegram'
import type { AiModel, TemplateAdmin, TemplateUpsert } from '../../types'


/** Бейдж режима ключа для списка шаблонов: mock / общий Kie.ai; у своего ключа бейджа нет */
function keyModeBadge(apiKey: string | null): { label: string; className: string } | null {
  const key = (apiKey ?? '').trim().toLowerCase()
  if (key === 'mock') return { label: '🧪 Mock (тест)', className: 'bg-amber-500/20 text-amber-300' }
  if (!key) return { label: '🔑 Общий Kie.ai', className: 'bg-sky-500/20 text-sky-300' }
  return null
}

/** Переключатель вкл/выкл (как у техработ в «Пользователях») */
function ToggleSwitch({ on, accent = 'bg-emerald-500' }: { on: boolean; accent?: string }) {
  return (
    <span className={'relative w-12 h-7 rounded-full transition ' + (on ? accent : 'bg-white/20')}>
      <span
        className={'absolute top-1 w-5 h-5 rounded-full bg-white transition-all ' + (on ? 'left-6' : 'left-1')}
      />
    </span>
  )
}

/** Пустая форма */
const EMPTY: TemplateUpsert = {
  name: '', fal_model_id: '', ai_provider: 'Kie.ai', api_key: '', prompt: '',
  reference_video_url: '', required_photos: 1, price_credits: 1, cost_usd: 0, is_active: true,
}

export default function TemplatesTab() {
  const [templates, setTemplates] = useState<TemplateAdmin[]>([])
  /** Каталог меню «ИИ» (/api/ai-models) — модели без системного шаблона тоже управляются */
  const [aiModels, setAiModels] = useState<AiModel[]>([])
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
  /**
   * Выбранный провайдер каталога (ключ из MODEL_CATALOG или CUSTOM_PROVIDER —
   * «Другая — ввести ID вручную»). Сам ID модели хранится в form.fal_model_id,
   * каталог — только удобный двухуровневый выбор над ним.
   */
  const [providerKey, setProviderKey] = useState<string>(MODEL_CATALOG[0].key)

  /** Провайдер и выбранная в нём модель — производные для рендера формы */
  const provider = MODEL_CATALOG.find((p) => p.key === providerKey) ?? null
  const selectedModel = provider
    ? provider.models.find((m) => m.id === (form.fal_model_id ?? '').trim()) ?? provider.models[0]
    : null

  /**
   * Параметры выбранной модели: kind (video/image) и лимит фото (0 —
   * работает только по тексту). Для «Другой модели» выводим их из ID
   * (text-to-image / text-to-video в ID → без фото), см. resolveModelInfo.
   */
  const modelInfo = provider && selectedModel ? selectedModel : resolveModelInfo(form.fal_model_id ?? '')

  // Шаблон «только текст»: селект «Фото» скрыт, required_photos принудительно 0.
  // При возврате на фото-модель клэмпим обратно в 1..maxPhotos этой модели.
  useEffect(() => {
    const max = modelInfo.maxPhotos
    if (max === 0) {
      if (form.required_photos !== 0) setForm((f) => ({ ...f, required_photos: 0 }))
    } else if (!form.required_photos || form.required_photos < 1 || form.required_photos > max) {
      setForm((f) => ({ ...f, required_photos: Math.min(Math.max(1, f.required_photos ?? 1), max) }))
    }
    // Реагируем только на смену лимита фото выбранной модели
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelInfo.maxPhotos])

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
      const [tpls, models] = await Promise.all([fetchAdminTemplates(), fetchAiModels()])
      setTemplates(tpls)
      setAiModels(models)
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
      // ID есть в каталоге -> его провайдер; нет -> режим «Другая модель»
      const prov = t.fal_model_id ? providerForModel(t.fal_model_id) : MODEL_CATALOG[0]
      setProviderKey(prov ? prov.key : CUSTOM_PROVIDER)
      setCustomModel(Boolean(t.fal_model_id) && !prov)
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
      setProviderKey(MODEL_CATALOG[0].key)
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

  /**
   * Строка раздела «Модели ИИ»: модель каталога меню «ИИ» и её системный
   * шаблон (если уже создан — после первой генерации или правки цены).
   */
  interface ModelRow {
    modelId: string
    name: string
    provider: string
    price: number
    active: boolean
    template: TemplateAdmin | null
    inMenu: boolean // true — модель из каталога DIRECT_AI_MODELS
  }

  /** Вкл/выкл модели ИИ. Для ещё не использовавшейся модели создаём
   *  системный шаблон сразу в нужном состоянии. */
  async function toggleModel(row: ModelRow) {
    haptic('light')
    const next = !row.active
    try {
      if (row.template) {
        await updateTemplate(row.template.id, { is_active: next })
      } else {
        const info = aiModels.find((m) => m.model_id === row.modelId)
        await createTemplate({
          name: info?.name ?? row.name,
          fal_model_id: row.modelId,
          ai_provider: info?.provider ?? row.provider,
          description: info?.description ?? undefined,
          required_photos: info?.required_photos ?? 0,
          price_credits: info?.price_credits ?? 1,
          is_system: true,
          is_active: next,
        })
      }
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    }
  }

  // Раздел «Модели ИИ»: модели каталога меню «ИИ» + их системные шаблоны.
  // Выключенные модели /api/ai-models не отдаёт — добираем их из шаблонов.
  const systemByModelId = new Map(
    templates.filter((t) => t.is_system).map((t) => [t.fal_model_id, t] as const),
  )
  const modelRows: ModelRow[] = [
    ...aiModels.map((m) => {
      const tpl = systemByModelId.get(m.model_id) ?? null
      return {
        modelId: m.model_id,
        name: tpl?.name ?? m.name,
        provider: m.provider,
        price: tpl?.price_credits ?? m.price_credits,
        active: tpl ? tpl.is_active : true,
        template: tpl,
        inMenu: true,
      }
    }),
    ...templates
      .filter((t) => t.is_system && !aiModels.some((m) => m.model_id === t.fal_model_id))
      .map((t) => ({
        modelId: t.fal_model_id,
        name: t.name,
        provider: t.ai_provider,
        price: t.price_credits,
        active: t.is_active,
        template: t,
        inMenu: false,
      })),
  ]
  const trendTemplates = templates.filter((t) => !t.is_system)

  return (
    <div className="space-y-3">
      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {/* === Модели ИИ: каталог меню «ИИ» — вкл/выкл и цена === */}
      <section className="space-y-2">
        <div>
          <h2 className="font-bold">Модели ИИ</h2>
          <p className="text-xs opacity-50">
            Каталог меню «ИИ»: переключатель скрывает модель от пользователей, «Цена и ключ» — правка цены
          </p>
        </div>

        {modelRows.map((row) => (
          <div key={row.modelId} className="rounded-xl bg-white/5 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold truncate">{row.name}</p>
                <p className="text-xs opacity-60 truncate">
                  {row.provider} · 🪙{row.price} · 🎬 {row.template?.total_generations ?? 0}
                  {!row.inMenu && ' · вне каталога'}
                </p>
              </div>
              {/* Переключатель вкл/выкл модели */}
              <button onClick={() => toggleModel(row)} className="flex shrink-0 items-center gap-2">
                <span className="text-xs opacity-60">{row.active ? 'вкл' : 'выкл'}</span>
                <ToggleSwitch on={row.active} />
              </button>
            </div>

            {row.template && keyModeBadge(row.template.api_key) && (
              <span
                className={
                  'inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ' +
                  keyModeBadge(row.template.api_key)!.className
                }
              >
                {keyModeBadge(row.template.api_key)!.label}
              </span>
            )}
            {!row.active && (
              <p className="text-xs opacity-50">Модель скрыта из меню «ИИ»</p>
            )}

            {/* Системного шаблона ещё нет (моделью не пользовались) — править нечего */}
            {row.template && (
              <button
                onClick={() => openForm(row.template!)}
                className="w-full rounded-lg bg-white/10 py-2 text-sm active:scale-95 transition"
              >
                Цена и ключ
              </button>
            )}
          </div>
        ))}
      </section>

      {/* === Шаблоны трендов === */}
      <section className="space-y-2">
        <div>
          <h2 className="font-bold">Шаблоны трендов</h2>
          <p className="text-xs opacity-50">Галерея «Тренды» на главном экране</p>
        </div>

        <button
          onClick={() => openForm()}
          className="w-full rounded-xl bg-indigo-500 py-3 font-bold active:scale-[0.98] transition"
        >
          + Новый шаблон
        </button>

        {trendTemplates.map((t) => (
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
              · {t.required_photos === 0 ? 'без фото' : `${t.required_photos} фото`} · 🪙{t.price_credits} · ${t.cost_usd} · 🎬 {t.total_generations}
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
      </section>

      {/* Форма создания/редактирования */}
      {showForm && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/70 p-2">
          <div className="fade-up w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-[#232e3c] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold">
                {editing?.is_system ? 'Модель ИИ' : editing ? 'Редактирование' : 'Новый шаблон'}
              </h3>
              <button onClick={() => setShowForm(false)} className="rounded-full bg-white/10 w-8 h-8">✕</button>
            </div>

            {/* Системная модель меню «ИИ»: правим только название, цену и ключ */}
            {editing?.is_system && (
              <>
                <p className="rounded-lg bg-fuchsia-500/10 px-3 py-2 text-xs text-fuchsia-300">
                  Системная модель меню «ИИ». Вкл/выкл — переключателем в списке.
                </p>
                <label className="block">
                  <span className="text-xs opacity-60">Название</span>
                  <input
                    type="text"
                    value={form.name ?? ''}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                  />
                </label>
                <label className="block">
                  <span className="text-xs opacity-60">Цена 🪙 (1 коин = 1 кредит Kie)</span>
                  <input
                    type="number" min={1}
                    value={form.price_credits ?? 1}
                    onChange={(e) => setForm({ ...form, price_credits: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                  />
                </label>
              </>
            )}

            {!editing?.is_system && (<>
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

            {/* Провайдер → модель: двухуровневый выбор как в Kie.ai.
                Каталог — только удобство над form.fal_model_id; «Другая»
                открывает текстовое поле для произвольного ID из docs.kie.ai */}
            <label className="block">
              <span className="text-xs opacity-60">Провайдер (генерация через Kie.ai)</span>
              <select
                value={providerKey}
                onChange={(e) => {
                  const k = e.target.value
                  setProviderKey(k)
                  if (k === CUSTOM_PROVIDER) {
                    setCustomModel(true)
                  } else {
                    setCustomModel(false)
                    const prov = MODEL_CATALOG.find((p) => p.key === k)
                    if (prov) {
                      setForm((f) => ({
                        ...f,
                        fal_model_id: prov.models[0].id,
                        ai_provider: prov.aiProviderName,
                      }))
                    }
                  }
                }}
                className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
              >
                {MODEL_CATALOG.map((p) => (
                  <option key={p.key} value={p.key}>{p.name}</option>
                ))}
                <option value={CUSTOM_PROVIDER}>Другая — ввести ID вручную</option>
              </select>
            </label>

            {provider && selectedModel && (
              <label className="block">
                <span className="text-xs opacity-60">Модель</span>
                <select
                  value={selectedModel.id}
                  onChange={(e) => setForm({ ...form, fal_model_id: e.target.value })}
                  className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
                >
                  {provider.models.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
                <span className="mt-1 block text-xs opacity-40">{selectedModel.hint}</span>
              </label>
            )}

            {customModel && (
              <label className="block">
                <span className="text-xs opacity-60">ID модели (из документации Kie.ai)</span>
                <input
                  type="text"
                  value={form.fal_model_id ?? ''}
                  onChange={(e) => setForm({ ...form, fal_model_id: e.target.value })}
                  placeholder="точный ID модели, например minimax-h3/text-to-image"
                  className="mt-1 w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
                />
                <span className="mt-1 block text-xs opacity-40">
                  ID с text-to-image / text-to-video работают без фото — клиент введёт промпт
                </span>
              </label>
            )}

            {/* Модель без фото (text-to-image / text-to-video): пояснение вместо селекта «Фото» */}
            {modelInfo.maxPhotos === 0 && (
              <p className="rounded-lg bg-sky-500/10 px-3 py-2 text-xs leading-relaxed text-sky-300">
                Эта модель генерирует без фото — пользователь введёт свой промпт.
                Поле «Фото» скрыто, шаблон сохранится с 0 обязательных фото.
              </p>
            )}
            </>)}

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

            {!editing?.is_system && (<>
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

            <div className={modelInfo.maxPhotos > 0 ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-2 gap-2'}>
              {modelInfo.maxPhotos > 0 && (
                <label className="block">
                  <span className="text-xs opacity-60">Фото</span>
                  <select
                    value={form.required_photos}
                    onChange={(e) => setForm({ ...form, required_photos: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg bg-white/10 px-2 py-2 text-sm outline-none"
                  >
                    {Array.from({ length: modelInfo.maxPhotos }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                  {modelInfo.maxPhotos > 1 && (
                    <span className="mt-1 block text-xs opacity-40">
                      максимум {modelInfo.maxPhotos} для этой модели
                    </span>
                  )}
                </label>
              )}
              <label className="block">
                <span className="text-xs opacity-60">Цена 🪙 (1 коин = 1 кредит Kie)</span>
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
            </>)}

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
