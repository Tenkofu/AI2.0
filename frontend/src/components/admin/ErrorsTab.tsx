/**
 * ErrorsTab.tsx — вкладка «Лог ошибок»: последние 20 упавших генераций.
 * Показывает ID пользователя/шаблона, время и текст ошибки от AI API —
 * чтобы быстро находить проблемные промпты и ключи.
 */
import { useEffect, useState } from 'react'
import { fetchErrors } from '../../api'
import type { ErrorEntry } from '../../types'

interface Props {
  telegramId: number
}

export default function ErrorsTab({ telegramId }: Props) {
  const [errors, setErrors] = useState<ErrorEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetchErrors(telegramId)
      .then(setErrors)
      .catch((e) => setError(e instanceof Error ? e.message : 'Ошибка загрузки'))
  }, [telegramId])

  if (error) return <p className="text-red-400 text-sm">{error}</p>
  if (!errors) return <p className="opacity-50 text-sm">Загрузка...</p>
  if (errors.length === 0) return <p className="opacity-50 text-sm">Ошибок нет — всё работает.</p>

  return (
    <div className="space-y-2">
      {errors.map((e) => (
        <div key={e.id} className="rounded-xl bg-red-500/10 p-3 space-y-1">
          <div className="flex justify-between text-xs">
            <span className="font-semibold text-red-300">Генерация #{e.id}</span>
            <span className="opacity-50">
              {new Date(e.created_at).toLocaleString('ru-RU')}
            </span>
          </div>
          <p className="text-xs opacity-70">
            Пользователь: {e.user_id} · Шаблон: {e.template_id ?? '—'}
          </p>
          <p className="text-sm break-words">{e.error_message ?? 'Без описания'}</p>
        </div>
      ))}
    </div>
  )
}
