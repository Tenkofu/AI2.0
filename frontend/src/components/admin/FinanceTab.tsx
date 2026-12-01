/**
 * FinanceTab.tsx — вкладка «Баланс ИИ»: карточки провайдеров,
 * форма пополнения и журнал транзакций.
 */
import { useCallback, useEffect, useState } from 'react'
import { createDeposit, fetchFinance } from '../../api'
import { haptic } from '../../telegram'
import type { FinanceResponse } from '../../types'

interface Props {
  telegramId: number
}

export default function FinanceTab({ telegramId }: Props) {
  const [data, setData] = useState<FinanceResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showDeposit, setShowDeposit] = useState(false)
  const [provider, setProvider] = useState('')
  const [amount, setAmount] = useState('')
  const [comment, setComment] = useState('')

  const load = useCallback(async () => {
    try {
      setData(await fetchFinance(telegramId))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки')
    }
  }, [telegramId])

  useEffect(() => {
    load()
  }, [load])

  async function saveDeposit() {
    if (!provider || !amount) return
    try {
      await createDeposit(telegramId, {
        ai_provider: provider,
        amount: Number(amount),
        description: comment,
      })
      setShowDeposit(false)
      setProvider(''); setAmount(''); setComment('')
      haptic('medium')
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка сохранения')
    }
  }

  if (!data) return error ? <p className="text-red-400 text-sm">{error}</p> : <p className="opacity-50 text-sm">Загрузка...</p>

  return (
    <div className="space-y-3">
      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {/* Карточки провайдеров */}
      {data.providers.length === 0 && (
        <p className="opacity-50 text-sm">Пополнений пока не было.</p>
      )}
      {data.providers.map((p) => (
        <div key={p.ai_provider} className="rounded-xl bg-white/5 p-3">
          <p className="font-semibold mb-1">{p.ai_provider}</p>
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div><p className="opacity-50">Остаток</p><p className="text-emerald-400 font-bold text-sm">${p.balance.toFixed(2)}</p></div>
            <div><p className="opacity-50">Пополнено</p><p className="font-bold text-sm">${p.total_deposited.toFixed(2)}</p></div>
            <div><p className="opacity-50">Израсходовано</p><p className="text-amber-400 font-bold text-sm">${p.total_spent.toFixed(2)}</p></div>
          </div>
        </div>
      ))}

      <button
        onClick={() => setShowDeposit(true)}
        className="w-full rounded-xl bg-indigo-500 py-3 font-bold active:scale-[0.98] transition"
      >
        + Записать пополнение
      </button>

      {/* Журнал транзакций */}
      <h3 className="font-semibold pt-2">Последние транзакции</h3>
      <div className="space-y-1">
        {data.recent_transactions.map((t) => (
          <div key={t.id} className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2 text-sm">
            <div className="min-w-0">
              <p className="truncate">
                <span className={t.operation_type === 'deposit' ? 'text-emerald-400' : 'text-amber-400'}>
                  {t.operation_type === 'deposit' ? '+' : '−'}
                </span>{' '}
                ${t.amount.toFixed(2)} · {t.ai_provider}
              </p>
              {t.description && <p className="text-xs opacity-50 truncate">{t.description}</p>}
            </div>
            <span className="text-xs opacity-40 whitespace-nowrap ml-2">
              {new Date(t.created_at).toLocaleDateString('ru-RU')}
            </span>
          </div>
        ))}
      </div>

      {/* Форма пополнения */}
      {showDeposit && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/70 p-4">
          <div className="fade-up w-full max-w-xs rounded-2xl bg-[#232e3c] p-4 space-y-3">
            <h3 className="font-bold">Пополнение баланса ИИ</h3>
            <input
              placeholder="ИИ-провайдер (напр. Kie.ai)"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
            />
            <input
              type="number" min={0} step={0.01}
              placeholder="Сумма, $"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
            />
            <input
              placeholder="Комментарий"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
            />
            <button
              onClick={saveDeposit}
              disabled={!provider || !amount}
              className={
                'w-full rounded-xl py-3 font-bold transition ' +
                (provider && amount ? 'bg-indigo-500 active:scale-[0.98]' : 'bg-white/10 opacity-50 cursor-not-allowed')
              }
            >
              Сохранить
            </button>
            <button
              onClick={() => setShowDeposit(false)}
              className="w-full rounded-xl bg-white/10 py-2 text-sm"
            >
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
