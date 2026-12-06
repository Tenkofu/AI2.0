/**
 * ErrorsTab.tsx — вкладка «Лог ошибок»:
 *  1. Сверка списаний — последние 50 успешных генераций с известным расходом
 *     Kie.ai: сколько коинов списано с пользователя (price_paid) и сколько
 *     кредитов реально ушло с аккаунта Kie.ai (kie_credits). Недоплата
 *     (Kie потратил больше, чем списали) подсвечена красным — сигнал поднять
 *     цену шаблона, иначе пользователь генерирует дешевле себестоимости.
 *  2. Лог ошибок — последние 20 упавших генераций: ID пользователя/шаблона,
 *     время и текст ошибки от AI API.
 */
import { useEffect, useState } from 'react'
import { fetchErrors, fetchPriceCheck } from '../../api'
import type { ErrorEntry, PriceCheckEntry } from '../../types'

/** Курс для наглядности: 1 коин = 1 кредит Kie.ai */
export default function ErrorsTab() {
  const [errors, setErrors] = useState<ErrorEntry[] | null>(null)
  const [checks, setChecks] = useState<PriceCheckEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    Promise.all([fetchErrors(), fetchPriceCheck()])
      .then(([e, c]) => {
        setErrors(e)
        setChecks(c)
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Ошибка загрузки'))
  }, [])

  if (error) return <p className="text-red-400 text-sm">{error}</p>
  if (!errors || !checks) return <p className="opacity-50 text-sm">Загрузка...</p>

  const underpaid = checks.filter((c) => c.kie_credits > c.price_paid)
  const totalDebt = underpaid.reduce((s, c) => s + (c.kie_credits - c.price_paid), 0)

  return (
    <div className="space-y-6">
      {/* --- Сверка списаний: пользователь vs Kie.ai --- */}
      <section className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-sm font-bold">Сверка списаний (коины vs Kie.ai)</h3>
          {underpaid.length > 0 && (
            <span className="text-[11px] font-semibold text-red-400">
              недоплат: {underpaid.length} · долг {Math.ceil(totalDebt)} коинов
            </span>
          )}
        </div>

        {checks.length === 0 ? (
          <p className="opacity-50 text-sm">
            Данных пока нет — сверка появляется после первых генераций.
          </p>
        ) : (
          <div className="space-y-1.5">
            {checks.map((c) => {
              const delta = c.price_paid - c.kie_credits // >0 переплата, <0 недоплата
              const underpaidRow = delta < 0
              return (
                <div
                  key={c.id}
                  className={
                    'rounded-xl p-2.5 text-xs ' +
                    (underpaidRow ? 'bg-red-500/10' : 'bg-white/5')
                  }
                >
                  <div className="flex justify-between gap-2">
                    <span className="truncate font-semibold">
                      #{c.id} · {c.template_name ?? 'без шаблона'}
                    </span>
                    <span className="shrink-0 opacity-50">
                      {new Date(c.created_at).toLocaleString('ru-RU')}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="opacity-70">user {c.telegram_id}</span>
                    <span
                      className={
                        'font-semibold ' + (underpaidRow ? 'text-red-400' : 'text-emerald-400')
                      }
                    >
                      списано {c.price_paid} · Kie {Math.round(c.kie_credits * 100) / 100} ·{' '}
                      {underpaidRow ? 'недоплата' : 'ок'} {Math.abs(Math.round(delta * 100) / 100)}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* --- Лог ошибок --- */}
      <section className="space-y-2">
        <h3 className="text-sm font-bold">Лог ошибок</h3>
        {errors.length === 0 ? (
          <p className="opacity-50 text-sm">Ошибок нет — всё работает.</p>
        ) : (
          errors.map((e) => (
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
          ))
        )}
      </section>
    </div>
  )
}
