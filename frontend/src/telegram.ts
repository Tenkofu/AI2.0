/**
 * telegram.ts — обёртка над window.Telegram.WebApp.
 *
 * Всё общение с Telegram собрано в одном месте. Если приложение открыто
 * в обычном браузере (не в Telegram), объект WebApp отсутствует — тогда
 * включается MOCK-режим: подставляется тестовый пользователь, а вызовы
 * Telegram API просто игнорируются. Так верстку можно тестировать на ПК.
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

/** Приложение открыто внутри Telegram? */
export const isTelegram = Boolean(tg?.initData)

/**
 * MOCK-пользователь для тестирования в обычном браузере.
 * ID владельца проекта — чтобы в mock-режиме была доступна админка.
 * В Telegram этот объект не используется: там берётся initDataUnsafe.user.
 */
const MOCK_USER: TgUser = {
  id: 343768592,
  first_name: 'Test',
  username: 'mock_user',
}

/** Данные пользователя Telegram (или mock, если открыто на ПК) */
export function getTgUser(): TgUser {
  return tg?.initDataUnsafe?.user ?? MOCK_USER
}

/** initData — строка для авторизации на бэкенде (пустая в mock-режиме) */
export function getInitData(): string {
  return tg?.initData ?? ''
}

/**
 * start_param из deep link вида ?startapp=ref_<id> (или startapp-параметра).
 * Возвращает telegram_id пригласившего или null.
 */
export function getReferrerId(): number | null {
  const raw = tg?.initDataUnsafe?.start_param
  if (!raw) return null
  const m = raw.match(/^ref_(\d+)$/)
  return m ? Number(m[1]) : null
}

/** Инициализация: разворачиваем на весь экран и сообщаем Telegram, что готовы */
export function initTelegram(): void {
  tg?.ready()
  tg?.expand()
}

/** Тактильный отклик (лёгкая вибрация) — безопасно работает и вне Telegram */
export function haptic(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  tg?.HapticFeedback?.impactOccurred(style)
}

/** Отклик выбора (переключение фильтров/чипсов) — selectionChanged в Telegram */
export function hapticSelection(): void {
  tg?.HapticFeedback?.selectionChanged()
}

/**
 * telegram_id для запросов к бэкенду.
 * MOCK-режим: фиксированный 999999 — заведётся тестовый пользователь с 1 генерацией.
 */
export function getTelegramId(): number {
  return getTgUser().id
}

/**
 * Открывает нативный диалог шаринга Telegram с персональной реферальной
 * ссылкой пользователя: https://t.me/<bot>?start=ref_<telegramId>.
 * Вне Telegram открывает то же самое в новой вкладке браузера.
 */
export function shareApp(botUsername: string, telegramId: number): void {
  const refLink = `https://t.me/${botUsername || 'your_bot'}?start=ref_${telegramId}`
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
