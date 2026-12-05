/**
 * UsersTab.tsx — вкладка «Пользователи»: toggle техработ, поиск, карточки
 * с кнопками +/− кредитов и баном.
 */
import { useCallback, useEffect, useState } from 'react'
import { changeCredits, fetchAdminUsers, fetchUserHistory, setBan, setMaintenance } from '../../api'
import { haptic } from '../../telegram'
import type { AdminUserHistoryEntry, UserAdmin } from '../../types'

/** Человекочитаемые подписи статусов генерации */
const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  pending: { label: 'в очереди', className: 'text-amber-300' },
  processing: { label: 'в работе', className: 'text-sky-300' },
  completed: { label: 'готово', className: 'text-emerald-300' },
  failed: { label: 'ошибка', className: 'text-red-400' },
}

const MEDIA_LABELS: Record<string, string> = {
  video: 'видео',
  image: 'картинка',
  text: 'текст',
}

export default function UsersTab() {
  const [users, setUsers] = useState<UserAdmin[]>([])
  const [search, setSearch] = useState('')
  const [maintenance, setMaintenanceState] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // id пользователя, для которого открыто поле ввода кредитов (+ значение)
  const [creditInput, setCreditInput] = useState<{ id: number; value: string } | null>(null)
  // telegram_id пользователя с раскрытой историей + её данные
  const [historyOpenId, setHistoryOpenId] = useState<number | null>(null)
  const [history, setHistory] = useState<AdminUserHistoryEntry[] | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)

  const load = useCallback(async () => {
    try {
      setUsers(await fetchAdminUsers(search || undefined))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки')
    }
  }, [search])

  useEffect(() => {
    load()
  }, [load])

  async function toggleMaintenance() {
    const next = !maintenance
    setMaintenanceState(next) // оптимистично
    haptic('medium')
    try {
      await setMaintenance(next)
    } catch (e) {
      setMaintenanceState(!next)
      setError(e instanceof Error ? e.message : 'Ошибка')
    }
  }

  async function applyCredits(target: number, amount: number) {
    try {
      await changeCredits(target, amount)
      setCreditInput(null)
      haptic('light')
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    }
  }

  async function toggleBan(u: UserAdmin) {
    try {
      await setBan(u.telegram_id, !u.is_banned)
      haptic('medium')
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    }
  }

  /** Раскрыть/скрыть историю использования: загрузка ленивая, по первому клику */
  async function toggleHistory(u: UserAdmin) {
    haptic('light')
    if (historyOpenId === u.telegram_id) {
      setHistoryOpenId(null)
      setHistory(null)
      return
    }
    setHistoryOpenId(u.telegram_id)
    setHistory(null)
    setHistoryLoading(true)
    try {
      setHistory(await fetchUserHistory(u.telegram_id))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка загрузки истории')
      setHistoryOpenId(null)
    } finally {
      setHistoryLoading(false)
    }
  }

  return (
    <div className="space-y-3">
      {error && <p className="rounded-lg bg-red-500/80 px-3 py-2 text-sm">{error}</p>}

      {/* Toggle техработ */}
      <button
        onClick={toggleMaintenance}
        className={
          'w-full flex items-center justify-between rounded-xl p-4 transition ' +
          (maintenance ? 'bg-red-500/30' : 'bg-white/5')
        }
      >
        <span className="text-sm font-semibold text-left">
          Приостановить работу приложения
          <span className="block text-xs opacity-60 font-normal">Режим техработ для всех, кроме админов</span>
        </span>
        <span
          className={
            'relative w-12 h-7 rounded-full transition ' + (maintenance ? 'bg-red-500' : 'bg-white/20')
          }
        >
          <span
            className={
              'absolute top-1 w-5 h-5 rounded-full bg-white transition-all ' +
              (maintenance ? 'left-6' : 'left-1')
            }
          />
        </span>
      </button>

      {/* Поиск */}
      <input
        placeholder="Поиск по ID или @username"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
      />

      {/* Карточки пользователей */}
      {users.map((u) => (
        <div key={u.id} className={'rounded-xl p-3 space-y-2 ' + (u.is_banned ? 'bg-red-500/10' : 'bg-white/5')}>
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <p className="font-semibold truncate">
                {u.first_name ?? 'Без имени'}
                {u.is_banned && <span className="ml-2 text-xs text-red-400">БАН</span>}
              </p>
              <p className="text-xs opacity-60 truncate">
                {u.username ? `@${u.username} · ` : ''}ID {u.telegram_id}
              </p>
            </div>
            <div className="text-right text-xs">
              <p title="Коины: 1 коин = 1 кредит Kie.ai">🪙 <span className="font-bold text-sm">{u.credits}</span></p>
              <p className="opacity-50">{u.generations_count} генер.</p>
              <p className="opacity-50">👥 {u.referrals_count} друзья</p>
            </div>
          </div>

          {/* Ввод количества кредитов */}
          {creditInput?.id === u.id && (
            <div className="flex gap-2">
              <input
                type="number"
                placeholder="Кол-во (можно −5)"
                value={creditInput.value}
                onChange={(e) => setCreditInput({ id: u.id, value: e.target.value })}
                className="flex-1 rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
              />
              <button
                onClick={() => applyCredits(u.telegram_id, Number(creditInput.value))}
                disabled={!creditInput.value}
                className="rounded-lg bg-emerald-500 px-3 text-sm font-semibold"
              >
                OK
              </button>
            </div>
          )}

          <div className="flex gap-2">
            <button
              onClick={() => setCreditInput(creditInput?.id === u.id ? null : { id: u.id, value: '' })}
              className="flex-1 rounded-lg bg-white/10 py-2 text-sm active:scale-95 transition"
            >
              ± Кредиты
            </button>
            <button
              onClick={() => toggleBan(u)}
              className={
                'flex-1 rounded-lg py-2 text-sm active:scale-95 transition ' +
                (u.is_banned ? 'bg-emerald-500/30' : 'bg-red-500/30')
              }
            >
              {u.is_banned ? 'Разбанить' : 'Забанить'}
            </button>
          </div>

          {/* История использования: раскрывается по клику */}
          <button
            onClick={() => toggleHistory(u)}
            className="w-full rounded-lg bg-white/5 py-2 text-sm opacity-80 active:scale-95 transition"
          >
            {historyOpenId === u.telegram_id ? 'Скрыть историю' : 'История использования'}
          </button>

          {historyOpenId === u.telegram_id && (
            <div className="space-y-1.5">
              {historyLoading && <p className="text-xs opacity-50">Загрузка...</p>}
              {!historyLoading && history?.length === 0 && (
                <p className="text-xs opacity-50">Генераций пока нет</p>
              )}
              {!historyLoading &&
                history?.map((h) => {
                  const st = STATUS_LABELS[h.status] ?? { label: h.status, className: 'opacity-60' }
                  return (
                    <div key={h.id} className="rounded-lg bg-black/20 px-2.5 py-2 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate">
                          {h.template_name ?? 'Шаблон удалён'}
                        </span>
                        <span className={'shrink-0 ' + st.className}>{st.label}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 opacity-50">
                        <span>
                          {new Date(h.created_at).toLocaleDateString('ru-RU')}{' '}
                          {new Date(h.created_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                          {MEDIA_LABELS[h.media_type] ? ` · ${MEDIA_LABELS[h.media_type]}` : ''}
                        </span>
                        <span className="shrink-0">
                          🪙 {h.price_paid}
                          {h.rating !== null ? ` · ⭐ ${h.rating}` : ''}
                        </span>
                      </div>
                      {h.error_message && (
                        <p className="text-red-400 truncate" title={h.error_message}>{h.error_message}</p>
                      )}
                    </div>
                  )
                })}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
