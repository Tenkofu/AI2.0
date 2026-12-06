"""
models.py — таблицы базы данных (ORM-модели SQLAlchemy).

Сущности:
  User           — пользователь Telegram, баланс, бан, статистика.
  Template       — шаблон трендового видео (настройки ИИ, цена, фото).
  Generation     — заявка на генерацию видео.
  AiLedger       — финансовый журнал ИИ-провайдеров (пополнения/расходы).
  SystemSettings — глобальные настройки (ключ-значение), напр. maintenance_mode.
  ReferenceFile  — референс-видео админа, хранится в БД (+ ReferenceFileChunk).

ВАЖНО (SQLite): Base.metadata.create_all создаёт только НОВЫЕ таблицы.
Недостающие колонки в существующих таблицах добавляет авто-мигратор
в database.py (ALTER TABLE ADD COLUMN) — см. NEW_COLUMNS там же.
"""
from datetime import datetime, timezone

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    """Текущее время в UTC (наивный datetime — так проще для SQLite)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    """Базовый класс всех моделей."""
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    telegram_id: Mapped[int] = mapped_column(BigInteger, unique=True, index=True)

    username: Mapped[str | None] = mapped_column(String(64), nullable=True)
    first_name: Mapped[str | None] = mapped_column(String(128), nullable=True)

    credits: Mapped[int] = mapped_column(Integer, default=0)

    # --- Новое для админки -------------------------------------------
    is_banned: Mapped[bool] = mapped_column(Boolean, default=False)
    total_spent: Mapped[int] = mapped_column(Integer, default=0)  # всего потрачено кредитов

    # --- Реферальная система ------------------------------------------
    referred_by: Mapped[int | None] = mapped_column(BigInteger, nullable=True)  # telegram_id пригласившего
    referrals_count: Mapped[int] = mapped_column(Integer, default=0)            # сколько друзей пригласил

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    generations: Mapped[list["Generation"]] = relationship(back_populates="user")


class Template(Base):
    __tablename__ = "templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    # ID модели Kie.ai (например "kling-2.6/image-to-video",
    # "kling-3.0/video", "kling-2.6/motion-control")
    fal_model_id: Mapped[str] = mapped_column(String(256), default="")

    # Промпт, который уходит в ИИ вместе с фото пользователя
    prompt: Mapped[str] = mapped_column(Text, default="")

    # URL превью и исходного («эталонного») видео для галереи
    preview_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    source_video_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    reference_video_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)

    # --- Новое для админки -------------------------------------------
    ai_provider: Mapped[str] = mapped_column(String(64), default="Kie.ai")
    api_key: Mapped[str | None] = mapped_column(String(256), nullable=True)  # ключ конкретного ИИ/шаблона
    required_photos: Mapped[int] = mapped_column(Integer, default=1)         # сколько фото нужно: 1..3
    price_credits: Mapped[int] = mapped_column(Integer, default=1)           # цена для пользователя
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0)              # себестоимость генерации, $
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

    # Системный шаблон для ПРЯМОГО использования ИИ (меню «ИИ» на фронтенде):
    # создаётся автоматически при первой генерации по model_id, в галерее
    # трендов (/api/templates) не показывается. Цена можно менять в админке.
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)

    generations: Mapped[list["Generation"]] = relationship(back_populates="template")


class Generation(Base):
    """Одна попытка сгенерировать видео."""
    __tablename__ = "generations"

    id: Mapped[int] = mapped_column(primary_key=True)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    template_id: Mapped[int] = mapped_column(ForeignKey("templates.id"))

    # pending -> processing -> completed / failed
    status: Mapped[str] = mapped_column(String(16), default="pending")

    photo_path: Mapped[str | None] = mapped_column(String(512), nullable=True)
    fal_request_id: Mapped[str | None] = mapped_column(String(256), nullable=True)
    video_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    result_video_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)  # ссылка на готовый ролик (дубль video_url для фронтенда)
    # Тип результата: 'video' или 'image' (text-to-image модели отдают картинку)
    media_type: Mapped[str] = mapped_column(String(8), default="video")
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Оценка пользователя от 0 до 10 (None — пока не оценил)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Сколько кредитов было списано за эту генерацию (нужно для возврата при ошибке)
    price_paid: Mapped[int] = mapped_column(Integer, default=0)

    # Фактический расход кредитов Kie.ai на задачу (None — провайдер не отдал цифру).
    # Для сверки в админке: списание с пользователя vs реальный расход на аккаунте Kie.
    kie_credits: Mapped[float | None] = mapped_column(Float, nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    user: Mapped["User"] = relationship(back_populates="generations")
    template: Mapped["Template"] = relationship(back_populates="generations")


class AiLedger(Base):
    """Финансовый журнал ИИ: пополнения балансов провайдеров и расходы на генерации."""
    __tablename__ = "ai_ledger"

    id: Mapped[int] = mapped_column(primary_key=True)

    ai_provider: Mapped[str] = mapped_column(String(64), index=True)  # "Kie.ai", "Kling", ...
    operation_type: Mapped[str] = mapped_column(String(16))           # 'deposit' | 'expense'
    amount: Mapped[float] = mapped_column(Float, default=0.0)         # сумма в $
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class SystemSettings(Base):
    """Глобальные настройки ключ-значение (например maintenance_mode = 'true')."""
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(String(256), default="")


class ChatMessage(Base):
    """
    Реплика вкладки «Чат» (режимы default / psychologist).

    Хранится 14 дней: cleanup_old_chat_messages() в main.py удаляет записи
    старше CHAT_RETENTION_DAYS при каждом обращении к чат-эндпоинтам.
    """
    __tablename__ = "chat_messages"

    id: Mapped[int] = mapped_column(primary_key=True)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    mode: Mapped[str] = mapped_column(String(16), default="default")  # 'default' | 'psychologist'
    role: Mapped[str] = mapped_column(String(16))                     # 'user' | 'assistant'
    text: Mapped[str] = mapped_column(Text)
    credits_used: Mapped[float] = mapped_column(Float, default=0.0)   # только для assistant
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)


class ReferenceFile(Base):
    """
    Референс-видео, загруженное админом через чанковую загрузку.

    Хранится в самой БД (BYTEA), а не на диске: файловая система Vercel
    эфемерна, а лимит тела запроса (4.5 МБ) не пропускает видео целиком —
    поэтому файл приходит по частям (reference_file_chunks) и склеивается
    в data при финализации. Раздаётся через GET /api/reference-files/{id}
    (см. main.py) — Kie.ai скачивает файл с этой публичной ссылки сам.
    """
    __tablename__ = "reference_files"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)  # uuid4 hex
    filename: Mapped[str] = mapped_column(String(255), default="video.mp4")
    content_type: Mapped[str] = mapped_column(String(100), default="video/mp4")
    ext: Mapped[str] = mapped_column(String(8), default=".mp4")

    total_chunks: Mapped[int] = mapped_column(Integer, default=0)
    total_size: Mapped[int] = mapped_column(BigInteger, default=0)

    # Заполняется при финализации (склейка чанков); до этого NULL
    data: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)


class ReferenceFileChunk(Base):
    """Одна часть (chunk) загружаемого референс-видео."""
    __tablename__ = "reference_file_chunks"

    file_id: Mapped[str] = mapped_column(ForeignKey("reference_files.id"), primary_key=True)
    idx: Mapped[int] = mapped_column(Integer, primary_key=True)
    chunk: Mapped[bytes] = mapped_column(LargeBinary)
