/**
 * telegram.ts — обёртка над window.Telegram.WebApp.
 *
 * Всё общение с Telegram собрано в одном месте. Приложение работает
 * ТОЛЬКО внутри Telegram: если initData пустой (сайт открыли напрямую
 * в браузере), App показывает экран-заглушку, а API-клиент не отправляет
 * ни одного запроса — авторизоваться без подписанного initData нельзя.
 */

interface TgUser {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  photo_url?: string
}

interface WebApp {
  initData: string
  initDataUnsafe: { user?: TgUser; start_param?: string }
  ready(): void
  expand(): void
  themeParams: Record<string, string>
  openTelegramLink?(url: string): void
  HapticFeedback?: {
    impactOccurred(style: 'light' | 'medium' | 'heavy'): void
    notificationOccurred(type: 'error' | 'success' | 'warning'): void
    selectionChanged(): void
  }
}

declare global {
  interface Window {
    Telegram?: { WebApp?: WebApp }
  }
}

export const tg = window.Telegram?.WebApp

/** initData — подписанная строка для авторизации на бэкенде (пустая вне Telegram) */
export function getInitData(): string {
  return tg?.initData ?? ''
}

/** Данные пользователя Telegram — только для отображения (аватар, имя) */
export function getTgUser(): TgUser | null {
  return tg?.initDataUnsafe?.user ?? null
}

/** Инициализация: разворачиваем на весь экран и сообщаем Telegram, что готовы */
export function initTelegram(): void {
  tg?.ready()
  tg?.expand()
}

/**
 * Ждём появления непустого initData.
 *
 * В Telegram Desktop / Web строка initData иногда заполняется не мгновенно в
 * момент монтирования React, поэтому опрашиваем window.Telegram?.WebApp
 * каждые intervalMs, но не дольше timeoutMs. Вне Telegram (или если initData
 * так и не пришёл) возвращается пустая строка — тогда App показывает
 * экран-заглушку и не отправляет ни одного запроса к API.
 */
export function waitForTelegramInitData(
  timeoutMs = 2000,
  intervalMs = 100,
): Promise<string> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const tick = () => {
      const webApp = window.Telegram?.WebApp
      if (webApp) {
        // Сообщаем Telegram о готовности сразу, как только SDK доступен
        webApp.ready()
        webApp.expand()
      }
      const initData = webApp?.initData ?? ''
      if (initData) {
        resolve(initData)
        return
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve('')
        return
      }
      window.setTimeout(tick, intervalMs)
    }
    tick()
  })
}

/**
 * Тактильный отклик — безопасно работает и вне Telegram.
 * 'success' / 'warning' / 'error' уходят в notificationOccurred (событие),
 * остальные — в impactOccurred (сила удара). Любая ошибка Telegram
 * (неизвестный стиль, старый клиент) глушится: вибрация не должна ломать
 * логику приложения.
 */
export type HapticStyle = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error'

export function haptic(style: HapticStyle = 'light'): void {
  const hf = tg?.HapticFeedback
  if (!hf) return
  try {
    if (style === 'success' || style === 'warning' || style === 'error') {
      hf.notificationOccurred(style)
    } else {
      hf.impactOccurred(style)
    }
  } catch {
    // Игнорируем: тактильный отклик не критичен
  }
}

/** Отклик выбора (переключение фильтров/чипсов) — selectionChanged в Telegram */
export function hapticSelection(): void {
  tg?.HapticFeedback?.selectionChanged()
}

/**
 * Открывает нативный диалог шаринга Telegram с персональной реферальной
 * ссылкой пользователя: https://t.me/<bot>?start=ref_<telegramId>.
 * Пока профиль не загружен (telegramId = 0), шарим просто ссылку на бота.
 */
export function shareApp(botUsername: string, telegramId: number): void {
  const bot = botUsername || 'your_bot'
  const refLink =
    telegramId > 0
      ? `https://t.me/${bot}?start=ref_${telegramId}`
      : `https://t.me/${bot}`
  const text = encodeURIComponent(
    'Смотри, какое видео я сгенерировал через ИИ! Попробуй повторить тренд 👇',
  )
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${text}`
  if (tg?.openTelegramLink) {
    tg.openTelegramLink(shareUrl)
  } else {
    window.open(shareUrl, '_blank')
  }
}
