/**
 * AIModelsTab.tsx — вкладка «ИИ»: каталог нейросетей для прямого
 * использования, без трендового шаблона. Модели и цены приходят
 * с бэкенда (GET /api/ai-models) — решает сервер, а не фронтенд.
 */
import { useEffect, useState } from 'react'
import { fetchAiModels } from '../api'
import { haptic } from '../telegram'
import type { AiModel } from '../types'

interface Props {
  /** Выбор модели: открывает модалку генерации */
  onSelect: (model: AiModel) => void
}

export default function AIModelsTab({ onSelect }: Props) {
  const [models, setModels] = useState<AiModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetchAiModels()
      .then(setModels)
      .catch((e) => setError(e instanceof Error ? e.message : 'Ошибка загрузки'))
  }, [])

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

  return (
    <>
      <div className="pt-4 pb-2">
        <h1 className="text-lg font-bold">ИИ-модели</h1>
        <p className="mt-1 text-xs opacity-60">
          Выберите нейросеть и создайте своё — без готового тренда.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {models.map((m) => (
          <div
            key={m.model_id}
            className="rounded-xl bg-white/5 p-4 flex flex-col max-w-[420px] w-full mx-auto"
          >
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 shrink-0 rounded-lg bg-indigo-500/20 flex items-center justify-center text-2xl">
                {m.kind === 'image' ? '🖼️' : '🎬'}
              </div>
              <div className="min-w-0">
                <p className="font-semibold text-sm truncate">{m.name}</p>
                <p className="text-[11px] opacity-60">
                  {m.kind === 'image' ? 'картинка' : 'видео'}
                  {m.required_photos === 0 ? ' · по описанию' : ' · по фото'}
                  {m.provider ? ` · ${m.provider}` : ''}
                </p>
              </div>
            </div>

            {m.description && (
              <p className="mt-2 text-xs leading-snug opacity-70 flex-1">{m.description}</p>
            )}

            <button
              onClick={() => {
                haptic('light')
                onSelect(m)
              }}
              className="mt-3 w-full rounded-lg bg-indigo-500 py-2 text-xs font-bold active:scale-95 transition"
            >
              Использовать · ✨ {m.price_credits}
            </button>
          </div>
        ))}
      </div>
    </>
  )
}
