"""
models.py — таблицы базы данных (ORM-модели SQLAlchemy).

Сущности:
  User           — пользователь Telegram, баланс, бан, статистика.
  Template       — шаблон трендового видео (настройки ИИ, цена, фото).
  Generation     — заявка на генерацию видео.
  AiLedger       — финансовый журнал ИИ-провайдеров (пополнения/расходы).
  SystemSettings — глобальные настройки (ключ-значение), напр. maintenance_mode.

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
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Оценка пользователя от 0 до 10 (None — пока не оценил)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Сколько кредитов было списано за эту генерацию (нужно для возврата при ошибке)
    price_paid: Mapped[int] = mapped_column(Integer, default=0)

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
