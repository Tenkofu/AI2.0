/**
 * api.ts — все запросы к бэкенду в одном модуле.
 * Базовый URL берётся из VITE_API_URL (файл frontend/.env).
 *
 * Авторизация:
 *  - внутри Telegram: один раз обмениваем подписанный initData на сессионный
 *    токен (POST /api/auth) и ходим с заголовком 'Authorization: token ...';
 *  - вне Telegram (mock-режим на ПК): initData нет — бэкенд в dev-режиме
 *    (ALLOW_UNSAFE_AUTH=true) примет telegram_id из query-параметра.
 */
import type {
  ErrorEntry,
  FinanceResponse,
  GenerateResponse,
  GenerationHistory,
  GenerationStatus,
  Me,
  Template,
  TemplateAdmin,
  TemplateUpsert,
  UserAdmin,
} from './types'
import { getInitData } from './telegram'

// Vite подставляет переменные окружения с префиксом VITE_ в import.meta.env.
// Пустое значение или отсутствие переменной (прод на Vercel, где .env не
// деплоится) = относительные пути: запросы уходят на тот же домен, в dev их
// проксирует Vite, в проде — rewrites из vercel.json на сервис backend.
const API_URL = import.meta.env.VITE_API_URL ?? ''

// Бесплатный ngrok подмешивает в ответы страницу-предупреждение «Visit Site»,
// из-за которой fetch получает HTML вместо JSON. Заголовок ниже отключает её
// для всех запросов приложения (бэкенд этот заголовок просто игнорирует).
const rawFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const headers = new Headers(init?.headers)
  headers.set('ngrok-skip-browser-warning', '1')
  return rawFetch(input, { ...init, headers })
}

// --- Сессия: обмен initData на токен --------------------------------------

let sessionToken: string | null = null
let authPromise: Promise<Record<string, string>> | null = null

/**
 * Заголовки авторизации. При первом вызове пытаемся получить токен
 * по initData (одна попытка на все параллельные запросы).
 * Если initData нет (открыто вне Telegram) — возвращаем пустые заголовки:
 * сработает dev-fallback бэкенда по ?telegram_id=...
 */
function authHeaders(): Promise<Record<string, string>> {
  if (sessionToken) return Promise.resolve({ Authorization: `token ${sessionToken}` })
  if (!getInitData()) return Promise.resolve({})
  if (authPromise) return authPromise

  const promise = (async () => {
    try {
      const res = await fetch(`${API_URL}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ init_data: getInitData() }),
      })
      if (res.ok) {
        sessionToken = ((await res.json()) as { token: string }).token
      }
    } catch {
      // сеть моргнула — следующий запрос попробует снова
    } finally {
      authPromise = null
    }
    const headers: Record<string, string> = {}
    if (sessionToken) headers.Authorization = `token ${sessionToken}`
    return headers
  })()
  authPromise = promise
  return promise
}

/** Добавляет ?telegram_id=... к админ-запросам (dev-fallback без Telegram) */
function adminUrl(path: string, telegramId: number): string {
  return `${API_URL}${path}?telegram_id=${telegramId}`
}

/** Единая обработка ошибок FastAPI ({"detail": "..."}) */
async function parseError(res: Response): Promise<never> {
  const err = await res.json().catch(() => ({ detail: `Ошибка ${res.status}` }))
  throw new Error(err.detail ?? `Ошибка ${res.status}`)
}

// ======================= Пользовательские =======================

export async function fetchMe(telegramId: number, ref?: number): Promise<Me> {
  const q = ref ? `&ref=${ref}` : ''
  const res = await fetch(`${API_URL}/api/me?telegram_id=${telegramId}${q}`, {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function fetchTemplates(): Promise<Template[]> {
  const res = await fetch(`${API_URL}/api/templates`)
  if (!res.ok) return parseError(res)
  return res.json()
}

/**
 * POST /api/generate — фото (одно или несколько) на генерацию.
 * Все файлы добавляются в FormData под одним именем 'photo' —
 * так их ждёт FastAPI (list[UploadFile] = File(...)).
 */
export async function generateVideo(
  telegramId: number,
  templateId: number,
  photos: File[],
): Promise<GenerateResponse> {
  const form = new FormData()
  form.append('telegram_id', String(telegramId))
  form.append('template_id', String(templateId))
  for (const photo of photos) form.append('photo', photo)

  const res = await fetch(`${API_URL}/api/generate`, {
    method: 'POST',
    headers: await authHeaders(), // Content-Type выставит браузер (multipart boundary)
    body: form,
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function fetchGenerationStatus(
  taskId: string,
  telegramId: number,
): Promise<GenerationStatus> {
  const res = await fetch(`${API_URL}/api/generations/${taskId}?telegram_id=${telegramId}`, {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/** GET /api/generations/my — история «Мои видео» */
export async function fetchMyGenerations(telegramId: number): Promise<GenerationHistory[]> {
  const res = await fetch(`${API_URL}/api/generations/my?telegram_id=${telegramId}`, {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/** POST /api/generations/{id}/rate — оценка готового видео 0..10 */
export async function rateGeneration(
  telegramId: number,
  generationId: number,
  rating: number,
): Promise<void> {
  const res = await fetch(`${API_URL}/api/generations/${generationId}/rate?telegram_id=${telegramId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ rating }),
  })
  if (!res.ok) return parseError(res)
}

// ======================= Админка =======================

// --- Шаблоны ---

/**
 * POST /api/admin/upload-video — загрузка референс-видео (multipart, поле 'video').
 * Бэкенд сохраняет файл в static/references/ и возвращает {"video_url": "/static/references/..."}.
 */
export async function uploadVideo(telegramId: number, file: File): Promise<string> {
  const form = new FormData()
  form.append('video', file)
  const res = await fetch(adminUrl('/api/admin/upload-video', telegramId), {
    method: 'POST',
    headers: await authHeaders(),
    body: form,
  })
  if (!res.ok) return parseError(res)
  const data = (await res.json()) as { video_url: string }
  return data.video_url
}

export async function fetchAdminTemplates(telegramId: number): Promise<TemplateAdmin[]> {
  const res = await fetch(adminUrl('/api/admin/templates', telegramId), {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function createTemplate(telegramId: number, body: TemplateUpsert): Promise<TemplateAdmin> {
  const res = await fetch(adminUrl('/api/admin/templates', telegramId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function updateTemplate(
  telegramId: number,
  id: number,
  body: TemplateUpsert,
): Promise<TemplateAdmin> {
  const res = await fetch(adminUrl(`/api/admin/templates/${id}`, telegramId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function deleteTemplate(telegramId: number, id: number): Promise<void> {
  const res = await fetch(adminUrl(`/api/admin/templates/${id}`, telegramId), {
    method: 'DELETE',
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
}

// --- Финансы ---
export async function fetchFinance(telegramId: number): Promise<FinanceResponse> {
  const res = await fetch(adminUrl('/api/admin/finance', telegramId), {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function createDeposit(
  telegramId: number,
  body: { ai_provider: string; amount: number; description: string },
): Promise<void> {
  const res = await fetch(adminUrl('/api/admin/finance/deposit', telegramId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
}

// --- Пользователи ---
export async function fetchAdminUsers(telegramId: number, search?: string): Promise<UserAdmin[]> {
  const q = search ? `&search=${encodeURIComponent(search)}` : ''
  const res = await fetch(adminUrl('/api/admin/users', telegramId) + q, {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function changeCredits(
  telegramId: number,
  targetTelegramId: number,
  amount: number,
): Promise<void> {
  const res = await fetch(adminUrl(`/api/admin/users/${targetTelegramId}/credits`, telegramId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ amount, reason: 'admin panel' }),
  })
  if (!res.ok) return parseError(res)
}

export async function setBan(
  telegramId: number,
  targetTelegramId: number,
  banned: boolean,
): Promise<void> {
  const res = await fetch(adminUrl(`/api/admin/users/${targetTelegramId}/ban`, telegramId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ banned }),
  })
  if (!res.ok) return parseError(res)
}

// --- Техработы и ошибки ---
export async function setMaintenance(telegramId: number, enabled: boolean): Promise<void> {
  const res = await fetch(adminUrl('/api/admin/maintenance', telegramId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ enabled }),
  })
  if (!res.ok) return parseError(res)
}

export async function fetchErrors(telegramId: number): Promise<ErrorEntry[]> {
  const res = await fetch(adminUrl('/api/admin/errors', telegramId), {
    headers: await authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}
