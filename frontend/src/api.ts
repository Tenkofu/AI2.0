/**
 * api.ts — все запросы к бэкенду в одном модуле.
 * Базовый URL берётся из VITE_API_URL (файл frontend/.env).
 *
 * Авторизация (официальная схема Telegram Mini App):
 *   КАЖДЫЙ запрос уходит с заголовком X-Telegram-Init-Data, в котором
 *   лежит подписанная строка Telegram.WebApp.initData. Бэкенд проверяет
 *   HMAC-подпись по токену бота при каждом вызове (auth.get_current_user) —
 *   подделать её или действовать от чужого имени невозможно.
 *   Вне Telegram (заглушка вместо приложения) запросы не отправляются.
 */
import type {
  AdminUserHistoryEntry,
  AiModel,
  ChatModel,
  ChatHistoryResponse,
  ChatResponse,
  ChatTurn,
  ErrorEntry,
  PriceCheckEntry,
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

/**
 * Заголовки авторизации: подписанный initData Telegram.
 * Отправляем ДВУМЯ способами сразу — бэкенд примет любой из них:
 *   1. X-Telegram-Init-Data — основной канал;
 *   2. Authorization: tma <initData> — вариант из спецификации TWA
 *      (некоторые прокси/клиенты надёжнее пропускают стандартный заголовок).
 * Бэкенд проверяет подпись на каждом запросе (401, если нет/устарел).
 */
function authHeaders(): Record<string, string> {
  const initData = getInitData()
  if (!initData) return {}
  return {
    'X-Telegram-Init-Data': initData,
    Authorization: `tma ${initData}`,
  }
}

/** Единая обработка ошибок FastAPI ({"detail": "..."}) */
async function parseError(res: Response): Promise<never> {
  const err = await res.json().catch(() => ({ detail: `Ошибка ${res.status}` }))
  throw new Error(err.detail ?? `Ошибка ${res.status}`)
}

// ======================= Пользовательские =======================

/** GET /api/me — профиль, баланс и флаги (is_admin, техработы, имя бота) */
export async function fetchMe(): Promise<Me> {
  const res = await fetch(`${API_URL}/api/me`, { headers: authHeaders() })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function fetchTemplates(): Promise<Template[]> {
  const res = await fetch(`${API_URL}/api/templates`)
  if (!res.ok) return parseError(res)
  return res.json()
}

/** GET /api/ai-models — каталог ИИ для прямого использования (вкладка «ИИ») */
export async function fetchAiModels(): Promise<AiModel[]> {
  const res = await fetch(`${API_URL}/api/ai-models`)
  if (!res.ok) return parseError(res)
  return res.json()
}

/**
 * POST /api/generate — запуск генерации.
 * Либо по трендовому шаблону (templateId), либо напрямую по модели ИИ
 * (aiModelId — ID из /api/ai-models, тогда templateId игнорируется).
 * Все файлы добавляются в FormData под одним именем 'photo' —
 * так их ждёт FastAPI (list[UploadFile]).
 * userPrompt — промпт клиента для моделей без фото (required_photos = 0);
 * для фото-моделей не отправляется.
 * modelParams — параметры модели из формы вкладки «ИИ» (Input-поля Kie.ai);
 * уходят одной JSON-строкой в поле model_params.
 */
export async function generateVideo(
  templateId: number | null,
  photos: File[],
  userPrompt?: string,
  aiModelId?: string,
  modelParams?: Record<string, unknown>,
): Promise<GenerateResponse> {
  const form = new FormData()
  if (aiModelId) {
    form.append('model_id', aiModelId)
  } else {
    form.append('template_id', String(templateId))
  }
  for (const photo of photos) form.append('photo', photo)
  const prompt = (userPrompt ?? '').trim()
  if (prompt) form.append('user_prompt', prompt)
  if (modelParams && Object.keys(modelParams).length > 0) {
    form.append('model_params', JSON.stringify(modelParams))
  }

  const res = await fetch(`${API_URL}/api/generate`, {
    method: 'POST',
    headers: authHeaders(), // Content-Type выставит браузер (multipart boundary)
    body: form,
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function fetchGenerationStatus(taskId: string): Promise<GenerationStatus> {
  const res = await fetch(`${API_URL}/api/generations/${taskId}`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/** GET /api/generations/my — история «Мои видео» */
export async function fetchMyGenerations(): Promise<GenerationHistory[]> {
  const res = await fetch(`${API_URL}/api/generations/my`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/** POST /api/generations/{id}/rate — оценка готового видео 0..10 */
export async function rateGeneration(generationId: number, rating: number): Promise<void> {
  const res = await fetch(`${API_URL}/api/generations/${generationId}/rate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ rating }),
  })
  if (!res.ok) return parseError(res)
}

// ======================= Админка =======================

// --- Шаблоны ---

/**
 * Чанковая загрузка референс-видео: лимит тела запроса на Vercel — 4.5 МБ,
 * поэтому файл режется на части по 3 МБ (с запасом) и отправляется
 * последовательно: init -> чанки -> finalize. Возвращает АБСОЛЮТНУЮ ссылку
 * https://<домен>/api/reference-files/<id> — файл хранится в БД.
 * onProgress оповещает о прогрессе (отправлено байт / всего).
 */
const VIDEO_CHUNK_SIZE = 3 * 1024 * 1024

export async function uploadVideo(
  file: File,
  onProgress?: (sent: number, total: number) => void,
): Promise<string> {
  const totalChunks = Math.max(1, Math.ceil(file.size / VIDEO_CHUNK_SIZE))

  const init = await fetch(`${API_URL}/api/admin/reference-files/init`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({
      filename: file.name,
      content_type: file.type || 'video/mp4',
      total_size: file.size,
      total_chunks: totalChunks,
    }),
  })
  if (!init.ok) return parseError(init)
  const { id } = (await init.json()) as { id: string }

  for (let index = 0; index < totalChunks; index++) {
    const part = file.slice(index * VIDEO_CHUNK_SIZE, (index + 1) * VIDEO_CHUNK_SIZE)
    const res = await fetch(`${API_URL}/api/admin/reference-files/${id}/chunks/${index}`, {
      method: 'PUT',
      headers: authHeaders(), // сырое тело — Content-Type не нужен
      body: part,
    })
    if (!res.ok) return parseError(res)
    onProgress?.(Math.min((index + 1) * VIDEO_CHUNK_SIZE, file.size), file.size)
  }

  const fin = await fetch(`${API_URL}/api/admin/reference-files/${id}/finalize`, {
    method: 'POST',
    headers: authHeaders(),
  })
  if (!fin.ok) return parseError(fin)
  const { video_url } = (await fin.json()) as { video_url: string }
  return video_url
}

export async function fetchAdminTemplates(): Promise<TemplateAdmin[]> {
  const res = await fetch(`${API_URL}/api/admin/templates`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/**
 * GET /api/admin/models/reference-support — использует ли модель референс-видео.
 * Решает бэкенд (ai_service.supports_reference_video) — та же логика,
 * что и при сборке запроса к Kie.ai, поэтому UI не может разойтись с генерацией.
 */
export async function fetchReferenceSupport(modelId: string): Promise<boolean> {
  const res = await fetch(
    `${API_URL}/api/admin/models/reference-support?model_id=${encodeURIComponent(modelId)}`,
    { headers: authHeaders() },
  )
  if (!res.ok) return parseError(res)
  const data = (await res.json()) as { supports_reference_video: boolean }
  return data.supports_reference_video
}

export async function createTemplate(body: TemplateUpsert): Promise<TemplateAdmin> {
  const res = await fetch(`${API_URL}/api/admin/templates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function updateTemplate(id: number, body: TemplateUpsert): Promise<TemplateAdmin> {
  const res = await fetch(`${API_URL}/api/admin/templates/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function deleteTemplate(id: number): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/templates/${id}`, {
    method: 'DELETE',
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
}

// --- Финансы ---
export async function fetchFinance(): Promise<FinanceResponse> {
  const res = await fetch(`${API_URL}/api/admin/finance`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function createDeposit(body: {
  ai_provider: string
  amount: number
  description: string
}): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/finance/deposit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  })
  if (!res.ok) return parseError(res)
}

// --- Пользователи ---
export async function fetchAdminUsers(search?: string): Promise<UserAdmin[]> {
  const q = search ? `?search=${encodeURIComponent(search)}` : ''
  const res = await fetch(`${API_URL}/api/admin/users${q}`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

export async function changeCredits(targetTelegramId: number, amount: number): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/users/${targetTelegramId}/credits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ amount, reason: 'admin panel' }),
  })
  if (!res.ok) return parseError(res)
}

export async function setBan(targetTelegramId: number, banned: boolean): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/users/${targetTelegramId}/ban`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ banned }),
  })
  if (!res.ok) return parseError(res)
}

/**
 * GET /api/admin/users/{telegram_id}/history — история использования:
 * последние генерации пользователя (что, когда, статус, цена, оценка).
 */
export async function fetchUserHistory(targetTelegramId: number, limit = 50): Promise<AdminUserHistoryEntry[]> {
  const res = await fetch(`${API_URL}/api/admin/users/${targetTelegramId}/history?limit=${limit}`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

// --- Техработы и ошибки ---
export async function setMaintenance(enabled: boolean): Promise<void> {
  const res = await fetch(`${API_URL}/api/admin/maintenance`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ enabled }),
  })
  if (!res.ok) return parseError(res)
}

export async function fetchErrors(): Promise<ErrorEntry[]> {
  const res = await fetch(`${API_URL}/api/admin/errors`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/**
 * GET /api/admin/price-check — сверка списаний: сколько коинов сняли
 * с пользователя и сколько кредитов реально ушло с аккаунта Kie.ai.
 * Недоплата (kie_credits > price_paid) — цена шаблона ниже себестоимости.
 */
export async function fetchPriceCheck(): Promise<PriceCheckEntry[]> {
  const res = await fetch(`${API_URL}/api/admin/price-check`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/** GET /api/chat-models — каталог текстовых моделей для вкладки «Чат» */
export async function fetchChatModels(): Promise<ChatModel[]> {
  const res = await fetch(`${API_URL}/api/chat-models`)
  if (!res.ok) return parseError(res)
  return res.json()
}

/** POST /api/chat-clear — удалить сохранённый диалог одного режима на сервере */
export async function clearChatHistory(mode: 'default' | 'psychologist'): Promise<void> {
  const res = await fetch(`${API_URL}/api/chat-clear?mode=${mode}`, {
    method: 'POST',
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
}

/**
 * GET /api/chat-history — диалоги вкладки «Чат», сохранённые на сервере.
 * Сервер хранит их 14 дней, затем удаляет автоматически.
 */
export async function fetchChatHistory(): Promise<ChatHistoryResponse> {
  const res = await fetch(`${API_URL}/api/chat-history`, {
    headers: authHeaders(),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}

/**
 * POST /api/chat — реплика в текстовую модель (синхронно).
 * turns — вся история диалога (user/assistant); mode — 'default' или
 * 'psychologist' («Собеседник/Психолог»); стоимость списывается
 * по фактическому credits_consumed Kie.ai, ответ содержит новый баланс.
 */
export async function sendChat(
  modelId: string,
  turns: ChatTurn[],
  mode: 'default' | 'psychologist' = 'default',
): Promise<ChatResponse> {
  const res = await fetch(`${API_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ model_id: modelId, turns, mode }),
  })
  if (!res.ok) return parseError(res)
  return res.json()
}
