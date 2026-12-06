/**
 * types.ts — типы данных бэкенда (повторяют Pydantic-схемы из backend/schemas.py).
 */

// GET /api/templates -> TemplateResponse (публичная схема)
export interface Template {
  id: number
  name: string
  description: string | null
  preview_url: string | null
  source_video_url: string | null
  reference_video_url: string | null   // референс-видео повторяемого тренда
  prompt: string
  required_photos: number
  price_credits: number
  avg_rating: number | null      // средняя оценка 0..10 (null — оценок нет)
  ratings_count: number          // сколько оценок поставлено
  generations_count: number      // сколько раз шаблон повторяли (популярность)
}

// GET /api/me -> MeResponse (с флагами админки)
export interface Me {
  id: number
  telegram_id: number
  username: string | null
  first_name: string | null
  credits: number
  is_admin: boolean
  is_banned: boolean
  is_maintenance_mode: boolean
  bot_username: string       // имя бота без @ — для реферальных ссылок
  referrals_count: number    // сколько друзей пригласил пользователь
}

// POST /api/generate -> {"status": "processing", "task_id": "..."}
export interface GenerateResponse {
  status: string
  task_id: string
}

// GET /api/generations/{task_id}
export interface GenerationStatus {
  id: number
  status: 'processing' | 'completed' | 'failed'
  video_url: string | null
  error_message: string | null
  media_type?: 'video' | 'image'   // text-to-image модели отдают картинку
  created_at: string
}

// GET /api/generations/my — запись истории «Мои видео»
export interface GenerationHistory {
  id: number
  status: 'processing' | 'completed' | 'failed'
  template_name: string | null
  result_video_url: string | null
  rating: number | null
  error_message: string | null
  media_type?: 'video' | 'image'  // text-to-image модели отдают картинку
  price_paid: number              // сколько коинов списано за генерацию
  created_at: string
}

// ======================= Админка =======================

// GET /api/admin/templates
export interface TemplateAdmin {
  id: number
  name: string
  description: string | null
  fal_model_id: string
  prompt: string
  preview_url: string | null
  source_video_url: string | null
  reference_video_url: string | null
  ai_provider: string
  api_key: string | null      // приходит замаскированным: 'sk-***1234'
  required_photos: number
  price_credits: number
  cost_usd: number
  is_active: boolean
  is_system: boolean          // системный шаблон меню «ИИ» (не тренд)
  avg_rating: number | null   // средняя оценка пользователей 0..10
  ratings_count: number       // сколько оценок поставлено
  total_generations: number   // всего запусков шаблона
  is_low_quality: boolean     // >=3 оценок и средняя < 6.0
}

// Описание одного Input-поля модели (как форма на kie.ai)
export interface ModelFieldDef {
  name: string                // имя поля в input задачи createTask
  label: string               // подпись на русском
  type: 'select' | 'boolean' | 'number' | 'text'
  options?: string[]          // допустимые значения для select
  default?: string | number | boolean | null
  ui?: 'select' | 'segmented' // segmented — кнопки-чипсы вместо dropdown
  hint?: string               // серая подсказка под полем
  required?: boolean
  min?: number                // для number
  max?: number
  integer?: boolean
  placeholder?: string        // для text
  char_limit?: number         // максимум символов для text
}

// GET /api/ai-models — модель ИИ для прямого использования (вкладка «ИИ»)
export interface AiModel {
  model_id: string            // ID модели Kie.ai (fal_model_id)
  name: string
  description: string
  kind: 'video' | 'image'     // тип результата генерации
  required_photos: number     // 0 — генерация только по промпту
  price_credits: number       // база цены в коинах (1 коин = 1 кредит Kie.ai)
  default_price: number       // цена при параметрах по умолчанию (карточка меню «ИИ»)
  provider: string            // провайдер (напр. 'Kling', 'MiniMax')
  fields: ModelFieldDef[]     // Input-поля для формы генерации
  // Множители цены от параметров: поле -> {значение: множитель}
  price_rules: Record<string, Record<string, number>>
}

// POST/PUT /api/admin/templates — все поля необязательны
export type TemplateUpsert = Partial<Omit<TemplateAdmin, 'id'>>

// GET /api/admin/finance
export interface FinanceSummary {
  ai_provider: string
  total_deposited: number
  total_spent: number
  balance: number
}

export interface LedgerEntry {
  id: number
  ai_provider: string
  operation_type: 'deposit' | 'expense'
  amount: number
  description: string | null
  created_at: string
}

export interface FinanceResponse {
  providers: FinanceSummary[]
  recent_transactions: LedgerEntry[]
}

// GET /api/admin/users
export interface UserAdmin {
  id: number
  telegram_id: number
  username: string | null
  first_name: string | null
  credits: number
  is_banned: boolean
  total_spent: number
  generations_count: number
  referrals_count: number
  created_at: string
}

// GET /api/admin/users/{telegram_id}/history — генерация в истории пользователя
export interface AdminUserHistoryEntry {
  id: number
  status: string                    // pending / processing / completed / failed
  template_name: string | null      // null — шаблон удалён
  media_type: string                // 'video' | 'image' | 'text'
  price_paid: number                // сколько коинов списано
  rating: number | null             // оценка 0..10
  error_message: string | null
  result_video_url: string | null
  created_at: string
}

// GET /api/admin/errors
export interface ErrorEntry {
  id: number
  user_id: number
  template_id: number | null
  error_message: string | null
  created_at: string
}

// GET /api/admin/price-check — сверка списания с пользователем vs расход Kie.ai
export interface PriceCheckEntry {
  id: number
  telegram_id: number
  template_name: string | null
  price_paid: number
  kie_credits: number
  created_at: string
}

// GET /api/chat-models — текстовая модель для вкладки «Чат»
export interface ChatModel {
  model_id: string
  name: string
  description: string
  price_in: number            // $ за 1M input-токенов
  price_out: number           // $ за 1M output-токенов
}

// POST /api/chat
export interface ChatTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface ChatResponse {
  text: string
  credits_used: number        // фактически списанные коины (по credits_consumed Kie.ai)
  balance: number             // баланс после списания
}

// GET /api/chat-history — диалоги, хранящиеся на сервере (автоудаление через 14 дней)
export interface ChatHistoryMessage {
  role: 'user' | 'assistant'
  text: string
  credits_used: number
  created_at: string
}

export interface ChatHistoryResponse {
  default: ChatHistoryMessage[]
  psychologist: ChatHistoryMessage[]
}
