"""
schemas.py — Pydantic-модели для валидации данных API.

Pydantic-схемы отвечают на вопросы:
  - что принимает API (запросы),
  - что отдаёт API (ответы).
Они автоматически конвертируют типы и отбрасывают лишние поля.
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict


# --------------------------------------------------------------------------
# Авторизация
# --------------------------------------------------------------------------

class TelegramAuthRequest(BaseModel):
    """Фронтенд присылает строку initData из Telegram.WebApp.initData."""
    init_data: str


class TokenResponse(BaseModel):
    """Ответ на успешную авторизацию: токен сессии + данные пользователя."""
    token: str
    user: "UserResponse"


# --------------------------------------------------------------------------
# Пользователь
# --------------------------------------------------------------------------

class UserResponse(BaseModel):
    """Публичная информация о пользователе (то, что безопасно отдавать)."""
    id: int
    telegram_id: int
    username: str | None
    first_name: str | None
    credits: int

    # from_attributes=True разрешает создавать схему прямо из ORM-объекта:
    # UserResponse.model_validate(user_orm)
    model_config = ConfigDict(from_attributes=True)


# --------------------------------------------------------------------------
# Шаблоны
# --------------------------------------------------------------------------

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
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# --------------------------------------------------------------------------
# Разрешаем "вложенный" тип UserResponse внутри TokenResponse
# (ссылка вверх по файлу)
# --------------------------------------------------------------------------
TokenResponse.model_rebuild()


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
    avg_rating: float | None = None   # средняя оценка пользователей 0..10 (None — нет оценок)
    ratings_count: int = 0            # сколько оценок поставлено
    total_generations: int = 0        # сколько раз шаблон запускали
    is_low_quality: bool = False      # >=3 оценок и средняя < 6.0


class TemplateUpsert(BaseModel):
    """POST/PUT /api/admin/templates — создание/редактирование.
    Все поля необязательны (в PUT обновляются только переданные)."""
    name: str | None = None
    description: str | None = None
    fal_model_id: str | None = None
    prompt: str | None = None
    preview_url: str | None = None
    source_video_url: str | None = None
    reference_video_url: str | None = None
    ai_provider: str | None = None
    api_key: str | None = None
    required_photos: int | None = None
    price_credits: int | None = None
    cost_usd: float | None = None
    is_active: bool | None = None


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


class CreditsRequest(BaseModel):
    """POST /api/admin/users/{telegram_id}/credits."""
    amount: int          # может быть отрицательным (списание)
    reason: str = ""


class BanRequest(BaseModel):
    """POST /api/admin/users/{telegram_id}/ban."""
    banned: bool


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
