/**
 * Header.tsx — верхняя панель: аватар, имя, баланс, «Админка», «Пополнить».
 */
import { getTgUser, haptic, shareApp } from '../telegram'

interface Props {
  credits: number
  isAdmin: boolean
  botUsername: string
  telegramId: number
  onTopUp: () => void
  onAdmin: () => void
}

export default function Header({ credits, isAdmin, botUsername, telegramId, onTopUp, onAdmin }: Props) {
  const user = getTgUser()
  const name =
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'Гость'

  return (
    <header className="sticky top-0 z-10 backdrop-blur bg-black/30">
      {/* Единый центрированный контейнер: на широких экранах кнопки
          выравниваются по краям сетки контента, а не разлетаются по монитору */}
      <div className="max-w-6xl mx-auto px-3 sm:px-6 flex items-center gap-3 py-3">
      {user?.photo_url ? (
        <img src={user.photo_url} alt="" className="w-10 h-10 rounded-full object-cover" />
      ) : (
        <div className="w-10 h-10 rounded-full bg-indigo-500 flex items-center justify-center text-lg font-bold">
          {name[0]}
        </div>
      )}

      {/* Имя и @username: на телефоне между аватаром и кнопками места нет,
          текст сжимался до одного символа — прячем его на узких экранах.
          Пустой flex-1 остаётся распоркой и прижимает кнопки вправо. */}
      <div className="flex-1 min-w-0">
        <p className="hidden font-semibold truncate sm:block">{name}</p>
        <p className="hidden text-xs opacity-60 truncate sm:block">@{user?.username ?? 'trend maker'}</p>
      </div>

      {/* Баланс коинов (1 коин = 1 кредит Kie.ai) */}
      <div
        className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-medium"
        title="Коины: 1 коин = 1 кредит Kie.ai"
      >
        <span>🪙</span>
        <span>{credits}</span>
      </div>

      {/* Кнопка «Поделиться» — персональная реферальная ссылка */}
      <button
        onClick={() => {
          haptic('light')
          shareApp(botUsername, telegramId)
        }}
        title="Поделиться с другом"
        className="rounded-full bg-white/10 w-9 h-9 text-base active:scale-95 transition"
      >
        🔗
      </button>

      {/* Кнопка «Админка» — только для админов */}
      {isAdmin && (
        <button
          onClick={() => {
            haptic('light')
            onAdmin()
          }}
          title="Админ-панель"
          className="rounded-full bg-white/10 w-9 h-9 text-base active:scale-95 transition"
        >
          ⚙️
        </button>
      )}

      <button
        onClick={() => {
          haptic('light')
          onTopUp()
        }}
        className="rounded-full bg-indigo-500 px-3 py-1.5 text-sm font-semibold active:scale-95 transition"
      >
        Пополнить
      </button>
      </div>
    </header>
  )
}
