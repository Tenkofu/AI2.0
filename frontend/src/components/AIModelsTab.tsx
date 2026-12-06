/**
 * AIModelsTab.tsx — вкладка «ИИ»: каталог нейросетей для прямого
 * использования, без трендового шаблона. Модели и цены приходят
 * с бэкенда (GET /api/ai-models) — решает сервер, а не фронтенд.
 *
 * Фильтрация как на kie.ai: две строки чипов — «Поставщики» и
 * «Тип задачи». Выбор внутри группы работает как «или», между
 * группами — как «и»; пустой выбор = показывать все модели.
 */
import { useEffect, useMemo, useState } from 'react'
import { fetchAiModels } from '../api'
import { haptic } from '../telegram'
import type { AiModel } from '../types'

interface Props {
  /** Выбор модели: открывает модалку генерации */
  onSelect: (model: AiModel) => void
}

/** Тип задачи (как на Kie): выводится из kind + required_photos */
function taskType(m: AiModel): string {
  if (m.kind === 'video') return m.required_photos === 0 ? 'Text to Video' : 'Image to Video'
  return m.required_photos === 0 ? 'Text to Image' : 'Image to Image'
}

/** Цвет точки поставщика: стабильный по имени (хеш -> оттенок HSL) */
function providerDot(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  return `hsl(${h} 75% 60%)`
}

/** Цвет точки типа задачи: видео — индиго, картинки — янтарный */
const TASK_DOTS: Record<string, string> = {
  'Text to Video': 'hsl(239 84% 67%)',
  'Image to Video': 'hsl(239 84% 67%)',
  'Text to Image': 'hsl(38 92% 50%)',
  'Image to Image': 'hsl(38 92% 50%)',
}

/** Один чип фильтра (как на Kie): точка + название */
function FilterChip({
  selected,
  dot,
  onClick,
  label,
}: {
  selected: boolean
  dot?: string
  onClick: () => void
  label: string
}) {
  return (
    <button
      onClick={onClick}
      className={
        'flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition active:scale-95 ' +
        (selected ? 'bg-indigo-500 text-white' : 'bg-white/10 opacity-80')
      }
    >
      {dot && (
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot }} />
      )}
      {label}
    </button>
  )
}

export default function AIModelsTab({ onSelect }: Props) {
  const [models, setModels] = useState<AiModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Выбранные фильтры; пустое множество = фильтр не активен («все»)
  const [selProviders, setSelProviders] = useState<Set<string>>(new Set())
  const [selTasks, setSelTasks] = useState<Set<string>>(new Set())

  useEffect(() => {
    fetchAiModels()
      .then(setModels)
      .catch((e) => setError(e instanceof Error ? e.message : 'Ошибка загрузки'))
  }, [])

  /** Уникальные поставщики с числом моделей: по убыванию количества, затем по алфавиту */
  const providers = useMemo(() => {
    if (!models) return []
    const counts = new Map<string, number>()
    for (const m of models) counts.set(m.provider, (counts.get(m.provider) ?? 0) + 1)
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }))
  }, [models])

  /** Уникальные типы задач с числом моделей */
  const tasks = useMemo(() => {
    if (!models) return []
    const counts = new Map<string, number>()
    for (const m of models) {
      const t = taskType(m)
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }))
  }, [models])

  /** Модели после фильтров: «или» внутри группы, «и» между группами */
  const filtered = useMemo(() => {
    if (!models) return []
    return models.filter(
      (m) =>
        (selProviders.size === 0 || selProviders.has(m.provider)) &&
        (selTasks.size === 0 || selTasks.has(taskType(m))),
    )
  }, [models, selProviders, selTasks])

  function toggle(
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    value: string,
  ) {
    haptic('light')
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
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

  /** Подпись группы как на Kie: «(2/5)» при активном выборе, иначе «(5)» */
  const groupLabel = (name: string, selected: number, total: number) =>
    `${name} (${selected > 0 ? `${selected}/` : ''}${total})`

  return (
    <>
      <div className="pt-4 pb-2">
        <h1 className="text-lg font-bold">ИИ-модели</h1>
        <p className="mt-1 text-xs opacity-60">
          Выберите нейросеть и создайте своё — без готового тренда.
        </p>
      </div>

      {/* Фильтры как на kie.ai: поставщики и типы задач */}
      <div className="pb-2 space-y-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide opacity-60">
            {groupLabel('Поставщики', selProviders.size, providers.length)}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {providers.map((p) => (
              <FilterChip
                key={p.name}
                label={p.name}
                dot={providerDot(p.name)}
                selected={selProviders.has(p.name)}
                onClick={() => toggle(setSelProviders, p.name)}
              />
            ))}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide opacity-60">
            {groupLabel('Тип задачи', selTasks.size, tasks.length)}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {tasks.map((t) => (
              <FilterChip
                key={t.name}
                label={t.name}
                dot={TASK_DOTS[t.name]}
                selected={selTasks.has(t.name)}
                onClick={() => toggle(setSelTasks, t.name)}
              />
            ))}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="pt-6 text-sm opacity-60">
          Под выбранные фильтры ничего не подошло — снимите часть условий.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((m) => (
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
                    {taskType(m)}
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
                Использовать · 🪙 {m.default_price}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
