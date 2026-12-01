/**
 * AdminPanel.tsx — админ-панель с 4 вкладками, адаптирована под мобильный экран.
 * Вкладки: Шаблоны / Баланс ИИ / Пользователи / Лог ошибок.
 */
import { useState } from 'react'
import { haptic } from '../../telegram'
import TemplatesTab from './TemplatesTab'
import FinanceTab from './FinanceTab'
import UsersTab from './UsersTab'
import ErrorsTab from './ErrorsTab'

interface Props {
  telegramId: number
  onBack: () => void
}

const TABS = [
  { key: 'templates', label: 'ИИ и Шаблоны' },
  { key: 'finance', label: 'Баланс ИИ' },
  { key: 'users', label: 'Пользователи' },
  { key: 'errors', label: 'Лог ошибок' },
] as const

type TabKey = (typeof TABS)[number]['key']

export default function AdminPanel({ telegramId, onBack }: Props) {
  const [tab, setTab] = useState<TabKey>('templates')

  return (
    <div className="min-h-full">
      {/* Шапка админки */}
      <header className="sticky top-0 z-10 flex items-center gap-3 px-4 py-3 backdrop-blur bg-black/40">
        <button
          onClick={() => {
            haptic('light')
            onBack()
          }}
          className="rounded-full bg-white/10 w-9 h-9 active:scale-95 transition"
        >
          ←
        </button>
        <h1 className="font-bold">Админ-панель</h1>
      </header>

      {/* Переключатель вкладок */}
      <div className="sticky top-[60px] z-10 flex gap-1 px-3 py-2 bg-[#17212b]/95 backdrop-blur overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => {
              haptic('light')
              setTab(t.key)
            }}
            className={
              'whitespace-nowrap rounded-full px-3 py-1.5 text-sm transition ' +
              (tab === t.key ? 'bg-indigo-500 font-semibold' : 'bg-white/10 opacity-70')
            }
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Содержимое вкладки */}
      <div className="p-3">
        {tab === 'templates' && <TemplatesTab telegramId={telegramId} />}
        {tab === 'finance' && <FinanceTab telegramId={telegramId} />}
        {tab === 'users' && <UsersTab telegramId={telegramId} />}
        {tab === 'errors' && <ErrorsTab telegramId={telegramId} />}
      </div>
    </div>
  )
}
