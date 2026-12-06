"""
schemas.py — Pydantic-модели для валидации данных API.

Pydantic-схемы отвечают на вопросы:
  - что принимает API (запросы),
  - что отдаёт API (ответы).
Они автоматически конвертируют типы и отбрасывают лишние поля.
"""
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


# ==========================================================================
# Пользователь
# ==========================================================================


# ==========================================================================
# Шаблоны
# ==========================================================================

class TemplateResponse(BaseModel):
    id: int
    name: str
    description: str | None
    preview_url: str | None
    source_video_url: str | None   # исходное («эталонное») видео для галереи
    reference_video_url: str | None  # референс-видео (повторяемый тренд)
    prompt: str                    # промпт, с которым шаблон уходит в AI API
    required_photos: int = 1       # сколько фото нужно загрузить пользователю
    price_credits: int = 1         # цена генерации в кредитах

    # Статистика качества/популярности для витрины и сортировки
    avg_rating: float | None = None      # средняя оценка 0..10 (None — оценок нет)
    ratings_count: int = 0               # сколько оценок поставлено
    generations_count: int = 0           # сколько раз шаблон запускали (популярность)

    model_config = ConfigDict(from_attributes=True)


# --------------------------------------------------------------------------
# Генерации
# --------------------------------------------------------------------------

class GenerationResponse(BaseModel):
    """Статус генерации. Фронтенд опрашивает этот эндпоинт раз в несколько секунд."""
    id: int
    status: str
    video_url: str | None
    error_message: str | None
    media_type: str = "video"   # 'video' или 'image' (text-to-image модели)
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class GenerationHistoryResponse(BaseModel):
    """GET /api/generations/my — одна запись в истории «Мои видео»."""
    id: int
    status: str                              # processing / completed / failed
    template_name: str | None = None         # название шаблона
    result_video_url: str | None             # готовое видео (или /uploads/... при mock)
    rating: int | None                       # оценка пользователя 0..10
    error_message: str | None
    media_type: str = "video"                # 'video' или 'image'
    price_paid: int = 0                      # сколько коинов списано (0 — ещё не списано)
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ==========================================================================
# Админка: схемы
# ==========================================================================

class MeResponse(BaseModel):
    """GET /api/me — профиль + служебные флаги для фронтенда."""
    id: int
    telegram_id: int
    username: str | None
    first_name: str | None
    credits: int
    is_admin: bool            # пользователь в списке ADMIN_TELEGRAM_IDS
    is_banned: bool           # заблокирован админом
    is_maintenance_mode: bool # включены ли техработы globally
    bot_username: str = ""    # имя бота без @ — для реферальных ссылок
    referrals_count: int = 0  # сколько друзей пригласил пользователь

    model_config = ConfigDict(from_attributes=True)


def _mask_key(key: str | None) -> str | None:
    """Маскирует API-ключ: 'sk-abcdef1234' -> 'sk-***1234'.

    "mock" — не секрет, а маркер бесплатного тестового режима, поэтому
    возвращается как есть: фронтенд по нему рисует бейдж «Mock (тест)».
    Пустой ключ -> None (фронтенд показывает бейдж общего ключа Kie.ai).
    """
    if not key:
        return None
    if key.strip().lower() == "mock":
        return "mock"
    return key[:3] + "***" + key[-4:] if len(key) > 8 else "***"


class TemplateAdmin(BaseModel):
    """GET /api/admin/templates — полный шаблон с маскированным api_key."""
    id: int
    name: str
    description: str | None
    fal_model_id: str
    prompt: str
    preview_url: str | None
    source_video_url: str | None
    reference_video_url: str | None
    ai_provider: str
    api_key: str | None            # отдаётся замаскированным
    required_photos: int
    price_credits: int
    cost_usd: float
    is_active: bool
    is_system: bool = False           # системный шаблон меню «ИИ» (не тренд)
    avg_rating: float | None = None   # средняя оценка пользователей 0..10 (None — нет оценок)
    ratings_count: int = 0            # сколько оценок поставлено
    total_generations: int = 0        # сколько раз шаблон запускали
    is_low_quality: bool = False      # >=3 оценок и средняя < 6.0


class TemplateUpsert(BaseModel):
    """POST/PUT /api/admin/templates — создание/редактирование.
    Все поля необязательны (в PUT обновляются только переданные).

    max_length повторяет лимиты VARCHAR в БД: иначе слишком длинное
    значение падает на Postgres с DataError -> 500 вместо понятной 422."""
    name: str | None = Field(default=None, max_length=128)
    description: str | None = None
    fal_model_id: str | None = Field(default=None, max_length=256)
    prompt: str | None = None
    preview_url: str | None = Field(default=None, max_length=512)
    source_video_url: str | None = Field(default=None, max_length=1024)
    reference_video_url: str | None = Field(default=None, max_length=1024)
    ai_provider: str | None = Field(default=None, max_length=64)
    api_key: str | None = Field(default=None, max_length=256)
    required_photos: int | None = None
    price_credits: int | None = None
    cost_usd: float | None = None
    is_active: bool | None = None
    # Только для системных шаблонов меню «ИИ» (вкл/выкл модели создаёт
    # системный шаблон до первой генерации). У трендовых не выставляется.
    is_system: bool | None = None


class AiModelResponse(BaseModel):
    """GET /api/ai-models — модель ИИ для прямого использования (меню «ИИ»)."""
    model_id: str                     # ID модели Kie.ai (fal_model_id)
    name: str
    description: str
    kind: str                         # 'video' | 'image' — тип результата
    required_photos: int              # 0 — генерация только по промпту
    price_credits: int                # база цены в коинах (1 коин = 1 кредит Kie.ai)
    default_price: int = 1            # цена при параметрах по умолчанию (для карточки меню «ИИ»)
    provider: str = ""                # провайдер (напр. 'Kling', 'MiniMax')
    fields: list[dict[str, Any]] = []  # Input-поля модели для формы клиента
    # Множители цены от параметров: поле -> {значение: множитель}.
    # Клиент считает цену в реальном времени той же формулой, что и бэкенд.
    price_rules: dict[str, dict[str, float]] = {}


class LedgerEntry(BaseModel):
    """Запись финансового журнала."""
    id: int
    ai_provider: str
    operation_type: str
    amount: float
    description: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class FinanceSummary(BaseModel):
    """GET /api/admin/finance — сводка по одному ИИ-провайдеру."""
    ai_provider: str
    total_deposited: float
    total_spent: float
    balance: float


class FinanceResponse(BaseModel):
    """Полный ответ /api/admin/finance."""
    providers: list[FinanceSummary]
    recent_transactions: list[LedgerEntry]


class DepositRequest(BaseModel):
    """POST /api/admin/finance/deposit."""
    ai_provider: str
    amount: float
    description: str = ""


class UserAdmin(BaseModel):
    """GET /api/admin/users — пользователь с расширенной статистикой."""
    id: int
    telegram_id: int
    username: str | None
    first_name: str | None
    credits: int
    is_banned: bool
    total_spent: int
    generations_count: int
    referrals_count: int = 0
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AdminUserHistoryEntry(BaseModel):
    """GET /api/admin/users/{telegram_id}/history — одна генерация пользователя."""
    id: int
    status: str                       # pending / processing / completed / failed
    template_name: str | None = None  # название шаблона (None — шаблон удалён)
    media_type: str = "video"         # 'video' | 'image' | 'text'
    price_paid: int = 0               # сколько коинов списано
    rating: int | None = None         # оценка пользователя 0..10
    error_message: str | None = None
    result_video_url: str | None = None
    created_at: datetime


class CreditsRequest(BaseModel):
    """POST /api/admin/users/{telegram_id}/credits."""
    amount: int          # может быть отрицательным (списание)
    reason: str = ""


class BanRequest(BaseModel):
    """POST /api/admin/users/{telegram_id}/ban."""
    banned: bool


class ReferenceInitRequest(BaseModel):
    """POST /api/admin/reference-files/init — параметры чанковой загрузки видео."""
    filename: str
    content_type: str = "video/mp4"
    total_size: int   # байт
    total_chunks: int  # число частей, каждая <= ~3.5 МБ


class MaintenanceRequest(BaseModel):
    """POST /api/admin/maintenance."""
    enabled: bool


class RateRequest(BaseModel):
    """POST /api/generations/{id}/rate — оценка готового видео."""
    rating: int  # строго 0..10 (проверяется в эндпоинте)


class ErrorEntry(BaseModel):
    """GET /api/admin/errors — неудачная генерация."""
    id: int
    user_id: int
    template_id: int | None
    error_message: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class PriceCheckEntry(BaseModel):
    """GET /api/admin/price-check — сверка списания с пользователя vs расход Kie.ai."""
    id: int
    telegram_id: int
    template_name: str | None
    price_paid: int                    # коины, списанные с пользователя
    kie_credits: float                 # фактический расход кредитов Kie.ai
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ==========================================================================
# Чат (текстовые модели, вкладка «Чат»)
# ==========================================================================

class ChatTurn(BaseModel):
    """Одна реплика истории диалога."""
    role: str  # 'user' | 'assistant'
    text: str


class ChatRequest(BaseModel):
    """POST /api/chat — запрос к текстовой модели."""
    model_id: str
    turns: list[ChatTurn]  # вся история + последняя реплика пользователя
    # Режим: 'default' — обычный ассистент, 'psychologist' — «Собеседник/Психолог»
    mode: str = "default"


class ChatHistoryMessage(BaseModel):
    """Реплика из сохранённой истории чата."""
    role: str                       # 'user' | 'assistant'
    text: str
    credits_used: float = 0.0       # стоимость ответа в коинах (для assistant)
    created_at: datetime


class ChatHistoryResponse(BaseModel):
    """GET /api/chat-history — сохранённые диалоги по режимам (14 дней)."""
    default: list[ChatHistoryMessage]
    psychologist: list[ChatHistoryMessage]


class ChatModelResponse(BaseModel):
    """GET /api/chat-models — текстовая модель для вкладки «Чат»."""
    model_id: str
    name: str
    description: str
    price_in: float   # $ за 1M input-токенов
    price_out: float  # $ за 1M output-токенов


class ChatResponse(BaseModel):
    """Ответ модели на POST /api/chat."""
    text: str
    credits_used: int  # списано коинов (фактическая стоимость по Kie.ai)
    balance: int       # баланс после списания
