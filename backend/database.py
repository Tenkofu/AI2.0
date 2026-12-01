"""
database.py — подключение к базе данных.

Схема работы:
  - SQLAlchemy "async engine" — пул соединений с SQLite.
  - Каждому запросу выдаётся своя сессия (зависимость get_db).
  - init_db() при старте: создаёт новые таблицы И добавляет недостающие
    колонки в существующие (лёгкий авто-мигратор через ALTER TABLE).

Важно про SQLite: Base.metadata.create_all НЕ меняет существующие таблицы,
поэтому мигратор ниже обязателен — иначе после добавления колонок в models.py
старый app.db продолжит работать со старой схемой.
"""
import os

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from config import settings
from models import Base

# Движок: один на всё приложение. URL — из DATABASE_URL (.env или переменные
# окружения Vercel). На Vercel файловая система read-only: дефолтный SQLite
# переезжает в /tmp (эфемерное хранилище инстанса).
_db_url = settings.DATABASE_URL
if os.getenv("VERCEL") and _db_url.startswith("sqlite"):
    _db_url = "sqlite+aiosqlite:////tmp/app.db"

engine = create_async_engine(
    _db_url,
    echo=False,  # True — показывать SQL в консоли (удобно для отладки)
)

SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


# ---------------------------------------------------------------------------
# Авто-мигратор: недостающие колонки для СУЩЕСТВУЮЩИХ таблиц.
# Формат: {имя_таблицы: {имя_колонки: "SQL-определение колонки"}}.
# Определение должно совпадать с models.py, но БЕЗ nullable/unique-модификаторов,
# которые ALTER TABLE в SQLite добавить не может.
# ---------------------------------------------------------------------------

NEW_COLUMNS: dict[str, dict[str, str]] = {
    "users": {
        "is_banned": "INTEGER DEFAULT 0",
        "total_spent": "INTEGER DEFAULT 0",
        "referred_by": "INTEGER",
        "referrals_count": "INTEGER DEFAULT 0",
    },
    "templates": {
        "ai_provider": "VARCHAR(64) DEFAULT 'Kie.ai'",
        "api_key": "VARCHAR(256)",
        "reference_video_url": "VARCHAR(1024)",
        "required_photos": "INTEGER DEFAULT 1",
        "price_credits": "INTEGER DEFAULT 1",
        "cost_usd": "FLOAT DEFAULT 0.0",
        # prompt и is_active уже существовали в прошлой версии схемы
    },
    "generations": {
        "price_paid": "INTEGER DEFAULT 0",
        "rating": "INTEGER",
        "result_video_url": "VARCHAR(1024)",
    },
}


async def init_db() -> None:
    """
    Вызывается один раз при старте (lifespan в main.py):
      1. create_all — создаёт отсутствующие таблицы (ai_ledger, system_settings и т.д.).
      2. Мигратор — добавляет недостающие колонки в существующие таблицы.
    """
    async with engine.begin() as conn:
        # 1. Новые таблицы
        await conn.run_sync(Base.metadata.create_all)

        # 2. Недостающие колонки в существующих таблицах
        for table, columns in NEW_COLUMNS.items():
            # PRAGMA table_info возвращает список колонок таблицы
            rows = await conn.execute(text(f"PRAGMA table_info({table})"))
            existing = {row[1] for row in rows.fetchall()}

            for col_name, col_ddl in columns.items():
                if col_name not in existing:
                    await conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_ddl}"))
                    print(f"[migrate] {table}: добавлена колонка {col_name}")

        # 3. Дата-миграция fal.ai -> Kie.ai: ID моделей вида 'fal-ai/...' у Kie.ai
        #    не работают — заменяем их на дефолтную модель Kie.ai.
        #    Идемпотентно: после первого запуска подходящих строк не остаётся.
        result = await conn.execute(
            text(
                "UPDATE templates SET fal_model_id = 'kling-2.6/image-to-video' "
                "WHERE fal_model_id LIKE 'fal-ai/%'"
            )
        )
        if result.rowcount:
            print(
                f"[migrate] templates: {result.rowcount} ID моделей 'fal-ai/...' "
                "заменено на 'kling-2.6/image-to-video' (проверьте шаблоны в админке)"
            )


async def get_db():
    """FastAPI-зависимость: сессия БД на время запроса, гарантированно закрывается."""
    async with SessionLocal() as session:
        yield session
