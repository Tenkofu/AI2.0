"""
main.py — точка входа: приложение FastAPI и все HTTP-эндпоинты.

Основной сценарий:
  1. Фронтенд получает галерею:      GET  /api/templates
  2. Фронтенд отправляет фото:       POST /api/generate
     -> сервер сразу отвечает {"status": "processing", "task_id": ...}
  3. Фоновая задача ждёт AI API (1-3 минуты), затем:
       - списывает цену генерации в коинах с баланса,
       - отправляет готовое видео пользователю в Telegram (sendVideo).
  4. Фронтенд опрашивает статус:     GET  /api/generations/{task_id}

Запуск в разработке:
    uvicorn main:app --reload --port 8000
"""
import json
import logging
import math
import os
import shutil
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

import admin as admin_router_module
import ai_service
import content_filter
from content_filter import find_banned
from admin import get_maintenance_mode
from auth import get_current_user, get_current_user_or_bot
from config import settings
from database import SessionLocal, get_db, init_db
from telegram_bot import send_video_to_user
from models import AiLedger, ChatMessage, Generation, ReferenceFile, Template, User
from schemas import (
    AiModelResponse,
    ChatHistoryMessage,
    ChatHistoryResponse,
    ChatModelResponse,
    ChatRequest,
    ChatResponse,
    GenerationHistoryResponse,
    GenerationResponse,
    MeResponse,
    RateRequest,
    TemplateResponse,
)
from typing import Any

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)

# Папки для медиафайлов (создаются при старте).
# На Vercel файловая система read-only, кроме /tmp — там и храним загрузки
# (переопределяется переменной окружения UPLOAD_DIR).
UPLOAD_DIR = Path(
    os.getenv("UPLOAD_DIR")
    or ("/tmp/uploads" if os.getenv("VERCEL") else "uploads")
)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR = Path("static")                 # статика: референс-видео шаблонов и т.п.
REFERENCE_DIR = STATIC_DIR / "references"
REFERENCE_DIR.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------------
# Каталог ИИ для ПРЯМОГО использования (меню «ИИ» на фронтенде, GET /api/ai-models).
# Описания моделей, их Input-поля и валидация параметров — в direct_models.py.
# При генерации по model_id под модель автоматически создаётся СИСТЕМНЫЙ
# шаблон (is_system=True, скрыт из галереи трендов), а цена берётся из этого
# системного шаблона (админ может поменять в админке).
# ---------------------------------------------------------------------------
from direct_models import (  # noqa: E402
    CHAT_MODELS,
    DIRECT_AI_MODELS,
    PRICE_RULES,
    compute_price,
    validate_model_params,
)


# ---------------------------------------------------------------------------
# Демо-шаблоны: автоматически заполняют базу при ПЕРВОМ запуске
# (если таблица templates пуста)
# ---------------------------------------------------------------------------

DEMO_TEMPLATES = [
    {
        "name": "Кинематографичный портрет",
        "description": "Ваше фото оживает: лёгкое движение камеры, кинематографичный свет.",
        "fal_model_id": "kling-2.6/image-to-video",
        "prompt": "Cinematic slow zoom in on the person, soft dramatic lighting, film look",
        "preview_url": "https://example.com/previews/cinematic.jpg",
        "source_video_url": "https://example.com/sources/cinematic.mp4",
    },
    {
        "name": "Танец под музыку",
        "description": "Классический тренд: персонаж на фото начинает танцевать.",
        "fal_model_id": "kling-2.6/image-to-video",
        "prompt": "The person starts dancing energetically to upbeat music, smooth motion",
        "preview_url": "https://example.com/previews/dance.jpg",
        "source_video_url": "https://example.com/sources/dance.mp4",
    },
    {
        "name": "Драматичный поворот головы",
        "description": "Персонаж медленно поворачивается к камере, как в рекламе духов.",
        "fal_model_id": "kling-2.6/image-to-video",
        "prompt": "The person slowly turns their head toward the camera, elegant slow motion, perfume commercial style",
        "preview_url": "https://example.com/previews/turn.jpg",
        "source_video_url": "https://example.com/sources/turn.mp4",
    },
]


async def cleanup_stuck_generations() -> None:
    """
    Выполняется при старте: генерации, застрявшие в pending/processing
    (обычно после падения или рестарта сервера посреди фоновой задачи),
    помечаем failed и ВОЗВРАЩАЕМ пользователям списанные кредиты.
    Оставшиеся временные фото удаляем с диска.
    """
    async with SessionLocal() as db:
        stuck = (
            await db.execute(
                select(Generation).where(Generation.status.in_(("pending", "processing")))
            )
        ).scalars().all()
        for g in stuck:
            if g.price_paid > 0:
                await db.execute(
                    update(User)
                    .where(User.id == g.user_id)
                    .values(credits=User.credits + g.price_paid)
                )
            for p in (g.photo_path or "").split(";"):
                if p:
                    try:
                        Path(p).unlink(missing_ok=True)
                    except OSError:
                        logger.warning("Не удалось удалить временный файл %s", p)
            g.status = "failed"
            g.error_message = "Прервано перезапуском сервера, кредиты возвращены"
            g.photo_path = None
            logger.warning(
                "Зависшая генерация %s (user_id=%s): помечена failed, возвращено %s кредитов",
                g.id, g.user_id, g.price_paid,
            )
        if stuck:
            await db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Выполняется один раз при старте: создаём таблицы, чистим зависшие
    генерации (с возвратом кредитов) и наполняем галерею."""
    await init_db()
    await cleanup_stuck_generations()

    async with SessionLocal() as db:
        existing = (await db.execute(select(Template))).scalars().first()
        if existing is None:
            for tpl in DEMO_TEMPLATES:
                db.add(Template(**tpl))
            await db.commit()
            logger.info("Добавлены демо-шаблоны: %d шт.", len(DEMO_TEMPLATES))

    yield  # <-- пока приложение работает, выполнение "стоит" здесь


app = FastAPI(title="AI Video Mini App Backend", version="1.1.0", lifespan=lifespan)

# ---------------------------------------------------------------------------
# CORS: разрешаем фронтенду (Vite, порт 5173) делать запросы к этому API
# ---------------------------------------------------------------------------

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Раздаём папку uploads по HTTP (фото доступно по /uploads/<имя файла>)
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")

# Раздаём папку static по HTTP: референс-видео доступны по прямой ссылке,
# например /static/references/video_abc123.mp4
app.mount("/static", StaticFiles(directory="static"), name="static")

# Админ-роутер (все эндпоинты /api/admin/... защищены get_current_admin)
app.include_router(admin_router_module.router)


# ---------------------------------------------------------------------------
# Авторизация: все клиентские эндпоинты принимают подписанный initData
# Telegram в заголовке X-Telegram-Init-Data. Зависимость get_current_user
# (auth.py) проверяет HMAC-подпись, находит/создаёт пользователя в БД
# и возвращает 403 для забаненных. Голый telegram_id из query/form больше
# нигде не принимается.
# ---------------------------------------------------------------------------

MAX_PHOTO_BYTES = 10 * 1024 * 1024  # 10 МБ на одно фото


def _sniff_image_ext(header: bytes) -> str | None:
    """
    Определяет формат изображения по МАГИЧЕСКИМ БАЙТАМ.

    Имя файла и декларируемый content_type от клиента не используются —
    ими управляет отправитель (так, файл x.svg с content_type=image/jpeg
    мог бы сохраниться и раздаваться как image/svg+xml: XSS в origin бэкенда).
    """
    if header.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if header.startswith(b"RIFF") and header[8:12] == b"WEBP":
        return ".webp"
    return None


def _detect_media_type(url: str | None) -> str:
    """
    Тип результата по ссылке: 'image', если URL оканчивается расширением
    картинки (text-to-image модели отдают .jpg/.png/.webp/...), иначе 'video'.
    """
    if not url:
        return "video"
    path = url.split("?", 1)[0].split("#", 1)[0]
    return "image" if path.lower().endswith((".jpg", ".jpeg", ".png", ".webp", ".gif")) else "video"


# ---------------------------------------------------------------------------
# GET /api/templates — галерея шаблонов
# ---------------------------------------------------------------------------

@app.get("/api/templates", response_model=list[TemplateResponse])
async def list_templates(db: AsyncSession = Depends(get_db)):
    """
    Возвращает список активных шаблонов для галереи на фронтенде
    со статистикой качества/популярности:
      avg_rating        — средняя оценка 0..10 (None, если оценок нет)
      ratings_count     — число оценок
      generations_count — сколько раз шаблон запускали
    Системные шаблоны меню «ИИ» (is_system=True) в галерее не показываются.
    """
    templates = (
        await db.execute(
            select(Template).where(
                Template.is_active == True,  # noqa: E712
                Template.is_system == False,  # noqa: E712
            )
        )
    ).scalars().all()

    # Средний рейтинг и число оценок одним GROUP BY-запросом
    stats_rows = await db.execute(
        select(
            Generation.template_id,
            func.avg(Generation.rating).label("avg"),
            func.count().label("cnt"),
        )
        .where(Generation.rating.isnot(None))
        .group_by(Generation.template_id)
    )
    stats = {tid: (round(avg, 1), cnt) for tid, avg, cnt in stats_rows.all()}

    # Общее число генераций по каждому шаблону
    totals = await db.execute(
        select(Generation.template_id, func.count()).group_by(Generation.template_id)
    )
    total_map = dict(totals.all())

    return [
        TemplateResponse(
            id=t.id,
            name=t.name,
            description=t.description,
            preview_url=t.preview_url,
            source_video_url=t.source_video_url,
            reference_video_url=t.reference_video_url,
            prompt=t.prompt,
            required_photos=t.required_photos,
            price_credits=t.price_credits,
            avg_rating=stats.get(t.id, (None, 0))[0],
            ratings_count=stats.get(t.id, (None, 0))[1],
            generations_count=total_map.get(t.id, 0),
        )
        for t in templates
    ]


# ---------------------------------------------------------------------------
# GET /api/ai-models — каталог ИИ для прямого использования (меню «ИИ»)
# ---------------------------------------------------------------------------

@app.get("/api/ai-models", response_model=list[AiModelResponse])
async def list_ai_models(db: AsyncSession = Depends(get_db)):
    """
    Модели, доступные для генерации БЕЗ трендового шаблона (вкладка «ИИ»).
    Цена берётся из системного шаблона модели, если он уже создан
    (админ мог поменять цену в админке), иначе — из DIRECT_AI_MODELS.
    Модель, у которой все системные шаблоны выключены (is_active=False,
    вкл/выкл в админке), из каталога скрывается.
    """
    system_rows = (
        await db.execute(
            select(Template).where(
                Template.is_system == True,  # noqa: E712
                Template.fal_model_id.in_(DIRECT_AI_MODELS.keys()),
            )
        )
    ).scalars().all()

    # Цена — от первого АКТИВНОГО системного шаблона модели.
    system_prices = {}
    for t in system_rows:
        if t.is_active and t.fal_model_id not in system_prices:
            system_prices[t.fal_model_id] = t.price_credits
    # Модель скрыта, если ни один её системный шаблон не активен
    disabled_models = {t.fal_model_id for t in system_rows} - set(system_prices)

    def _default_params(info: dict[str, Any]) -> dict[str, Any]:
        # Значения полей по умолчанию — по ним считается цена карточки в меню «ИИ»
        return {
            f["name"]: f["default"]
            for f in info.get("fields", [])
            if f.get("default") is not None
        }

    return [
        AiModelResponse(
            model_id=model_id,
            name=info["name"],
            description=info["description"],
            kind=info["kind"],
            required_photos=info["required_photos"],
            price_credits=system_prices.get(model_id, info["price_credits"]),
            default_price=compute_price(
                model_id,
                _default_params(info),
                system_prices.get(model_id, info["price_credits"]),
            ),
            fields=info.get("fields", []),
            provider=info.get("ai_provider", ""),
            price_rules=PRICE_RULES.get(model_id, {}),
        )
        for model_id, info in DIRECT_AI_MODELS.items()
        if model_id not in disabled_models
    ]


# ---------------------------------------------------------------------------
# Чат: текстовые модели (вкладка «Чат»)
# ---------------------------------------------------------------------------

# Сколько дней хранится история чата (server-side), потом автоудаление
CHAT_RETENTION_DAYS = 14


async def cleanup_old_chat_messages(db: AsyncSession) -> None:
    """Удаляет реплики чата старше CHAT_RETENTION_DAYS (автоудаление по TTL)."""
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=CHAT_RETENTION_DAYS)
    await db.execute(delete(ChatMessage).where(ChatMessage.created_at < cutoff))


@app.get("/api/chat-models", response_model=list[ChatModelResponse])
async def list_chat_models():
    """Текстовые модели для вкладки «Чат» (каталог — CHAT_MODELS)."""
    return [
        ChatModelResponse(
            model_id=model_id,
            name=info["name"],
            description=info["description"],
            price_in=info["price_in"],
            price_out=info["price_out"],
        )
        for model_id, info in CHAT_MODELS.items()
    ]


@app.post("/api/chat", response_model=ChatResponse)
async def chat(
    req: ChatRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Синхронный запрос к текстовой модели Kie.ai.

    Стоимость НЕ фиксирована: Kie.ai биллит по токенам и возвращает
    credits_consumed за запрос — списываем его (округление вверх,
    минимум 1 коин). Если баланса не хватило на фактическую стоимость,
    списываем весь остаток (ответ всё равно возвращаем).
    """
    if req.model_id not in CHAT_MODELS:
        raise HTTPException(status_code=400, detail="Эта чат-модель недоступна")
    turns = [t for t in req.turns if t.text.strip()]
    if not turns or turns[-1].role != "user":
        raise HTTPException(status_code=400, detail="Последняя реплика должна быть от пользователя")
    if len(turns) > 40:
        raise HTTPException(status_code=400, detail="Слишком длинный диалог: максимум 40 реплик")
    user_turns_text = " ".join(t.text for t in turns if t.role == "user")
    if find_banned(user_turns_text):
        raise HTTPException(
            status_code=400,
            detail="Сообщение нарушает правила: откровенный контент 18+ запрещён",
        )
    if user.credits < 1:
        raise HTTPException(status_code=402, detail="Недостаточно коинов для чата")

    try:
        text, consumed = await ai_service.chat_completion(
            req.model_id,
            [{"role": t.role, "text": t.text} for t in turns],
            system=(
                ai_service.PSYCHOLOGIST_SYSTEM_PROMPT
                if req.mode == "psychologist"
                else None
            ),
        )
    except ai_service.AIServiceError as e:
        raise HTTPException(status_code=502, detail=str(e))

    charge = max(1, math.ceil(consumed))
    await db.execute(
        update(User)
        .where(User.id == user.id)
        .values(credits=User.credits - charge)
        .execution_options(synchronize_session=False)
    )
    db.add(AiLedger(
        ai_provider="Kie.ai",
        operation_type="expense",
        amount=charge * 0.005,
        description=f"Чат {CHAT_MODELS[req.model_id]['name']}: {consumed:.2f} кредитов Kie.ai",
    ))
    # Сохраняем пару «реплика пользователя + ответ модели» в историю (TTL 14 дней).
    # Только при успехе: при ошибке фронт откатывает свою реплику, дублей в БД нет.
    db.add(ChatMessage(
        user_id=user.id,
        mode=req.mode if req.mode in ("default", "psychologist") else "default",
        role="user",
        text=turns[-1].text,
    ))
    db.add(ChatMessage(
        user_id=user.id,
        mode=req.mode if req.mode in ("default", "psychologist") else "default",
        role="assistant",
        text=text,
        credits_used=charge,
    ))
    await cleanup_old_chat_messages(db)
    await db.commit()
    # Перечитываем баланс: UPDATE без synchronize_session не обновляет объект.
    # Баланс мог уйти в минус, если фактическая стоимость выше остатка —
    # отдаём как есть, следующее пополнение покроет разницу.
    await db.refresh(user)
    return ChatResponse(text=text, credits_used=charge, balance=user.credits)


@app.post("/api/chat-clear")
async def chat_clear(
    mode: str = "default",
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Удалить сохранённый диалог одного режима («Очистить диалог» во фронте)."""
    if mode not in ("default", "psychologist"):
        raise HTTPException(status_code=400, detail="Недопустимый режим")
    await db.execute(
        delete(ChatMessage).where(
            ChatMessage.user_id == user.id,
            ChatMessage.mode == mode,
        )
    )
    await db.commit()
    return {"status": "ok"}


@app.get("/api/chat-history", response_model=ChatHistoryResponse)
async def chat_history(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Сохранённые диалоги вкладки «Чат» по режимам (последние 40 реплик на режим).
    Записи старше CHAT_RETENTION_DAYS удаляются на лету (автоудаление 14 дней).
    """
    await cleanup_old_chat_messages(db)
    await db.commit()

    result = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.user_id == user.id)
        .order_by(ChatMessage.id.desc())
        .limit(80)  # 40 реплик x 2 режима — из них собираем последние по каждому
    )
    rows = list(result.scalars().all())
    by_mode: dict[str, list[ChatMessage]] = {"default": [], "psychologist": []}
    for msg in reversed(rows):  # старые -> новые
        if msg.mode in by_mode and len(by_mode[msg.mode]) < 40:
            by_mode[msg.mode].append(msg)

    return ChatHistoryResponse(
        default=[
            ChatHistoryMessage(
                role=m.role, text=m.text, credits_used=m.credits_used, created_at=m.created_at,
            )
            for m in by_mode["default"]
        ],
        psychologist=[
            ChatHistoryMessage(
                role=m.role, text=m.text, credits_used=m.credits_used, created_at=m.created_at,
            )
            for m in by_mode["psychologist"]
        ],
    )


# ---------------------------------------------------------------------------
# POST /api/generate — загрузка фото и запуск генерации
# ---------------------------------------------------------------------------

@app.post("/api/generate")
async def generate(
    background_tasks: BackgroundTasks,
    user: User = Depends(get_current_user),
    template_id: int | None = Form(None),  # трендовый шаблон (галерея «Тренды»)
    model_id: str | None = Form(None),     # прямое использование ИИ (меню «ИИ»)
    photos: list[UploadFile] | None = File(None, alias="photo"),  # 0-3 фото, поле 'photo'
    user_prompt: str | None = Form(None),  # промпт клиента (обязателен для шаблонов без фото)
    model_params: str | None = Form(None),  # параметры модели «ИИ» (JSON со вкладки «ИИ»)
    db: AsyncSession = Depends(get_db),
):
    """
    Запуск генерации одним из двух способов:
      - template_id — повтор трендового шаблона (галерея «Тренды»);
      - model_id    — прямое использование ИИ из меню «ИИ» (ID из
        /api/ai-models, напр. 'minimax-h3/text-to-image'). Под модель
        автоматически создаётся/переиспользуется системный шаблон.

    Вместе с ними приходят фото пользователя (если модель работает с фото)
    и промпт клиента (обязателен для моделей без фото, required_photos=0).

    Авторизация: заголовок X-Telegram-Init-Data с подписанным initData
    (зависимость get_current_user: проверка подписи, поиск/создание
    пользователя, 401/403 для неавторизованных и забаненных).

    Возвращает СРАЗУ, не дожидаясь генерации:
        {"status": "processing", "task_id": "<id генерации>"}

    Проверки перед запуском: авторизация, техработы (админ проходит всегда),
    баланс >= цены шаблона, количество фото = template.required_photos
    (0 — генерация только по тексту), непустой итоговый промпт,
    MIME-тип и размер каждого фото (<= 10 МБ), отсутствие активной генерации.
    Кредиты списываются сразу; при ошибке ИИ возвращаются фоновой задачей.
    """
    tg_id = user.telegram_id

    # 1. Режим техработ: админы проходят всегда
    is_admin = tg_id in settings.admin_ids_list
    if not is_admin and await get_maintenance_mode(db):
        raise HTTPException(status_code=503, detail="Технические работы")

    # 2. Rate limit: не более одной активной генерации на пользователя
    active = (
        await db.execute(
            select(Generation).where(
                Generation.user_id == user.id,
                Generation.status.in_(("pending", "processing")),
            )
        )
    ).scalars().first()
    if active is not None:
        raise HTTPException(status_code=429, detail="Дождитесь завершения текущей генерации")

    # 3. Шаблон: трендовый по id ИЛИ системный шаблон модели ИИ.
    #    Для model_id шаблон создаётся при первом запуске и переиспользуется
    #    дальше (в т.ч. чтобы админ мог менять его цену в админке).
    if template_id is None and model_id is None:
        raise HTTPException(
            status_code=400,
            detail="Не указано, что генерировать: template_id или model_id",
        )
    if model_id is not None:
        model_id = model_id.strip()
        if model_id not in DIRECT_AI_MODELS:
            raise HTTPException(
                status_code=400,
                detail="Эта модель недоступна для прямого использования",
            )
        template = (
            await db.execute(
                select(Template).where(
                    Template.is_system == True,  # noqa: E712
                    Template.fal_model_id == model_id,
                )
            )
        ).scalars().first()
        if template is None:
            info = DIRECT_AI_MODELS[model_id]
            template = Template(
                name=info["name"],
                description=info["description"],
                fal_model_id=model_id,
                prompt="",
                required_photos=info["required_photos"],
                price_credits=info["price_credits"],
                cost_usd=info.get("cost_usd", 0.0),
                ai_provider=info.get("ai_provider", "Kie.ai"),
                is_active=True,
                is_system=True,
            )
            db.add(template)
            await db.flush()  # нужен template.id; commit — вместе с генерацией ниже
        elif not template.is_active:
            # Модель выключена в админке (вкл/выкл) — не генерируем
            raise HTTPException(
                status_code=400,
                detail="Эта модель временно отключена администратором",
            )
    else:
        template = (
            await db.execute(select(Template).where(Template.id == template_id))
        ).scalar_one_or_none()
        if template is None:
            raise HTTPException(status_code=404, detail="Шаблон не найден")
        if not template.is_active:
            # Трендовый шаблон выключен в админке — не генерируем
            raise HTTPException(
                status_code=400,
                detail="Этот шаблон временно отключён администратором",
            )

    # 3.5. Параметры модели (вкладка «ИИ»): JSON клиента -> валидация по схеме.
    #      Неизвестные/пустые поля отбрасываются, неверные типы/значения — 400.
    model_params_raw = model_params  # JSON-строка из формы; ниже перезаписываем dict'ом
    model_params: dict = {}
    if model_id is not None and model_params_raw:
        try:
            parsed = json.loads(model_params_raw)
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=400, detail="Параметры модели заданы неверно"
            )
        if not isinstance(parsed, dict):
            raise HTTPException(
                status_code=400, detail="Параметры модели заданы неверно"
            )
        try:
            model_params = validate_model_params(model_id, parsed)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # 4. Промпт: приоритет у введённого клиентом (шаблоны «только текст»),
    #    иначе — промпт и описание шаблона, как раньше
    prompt = (user_prompt or "").strip()
    if len(prompt) > 5000:
        raise HTTPException(
            status_code=400,
            detail="Промпт слишком длинный: максимум 5000 символов",
        )
    # У отдельных моделей свой лимит промпта (напр. Kling — 2500 символов)
    if model_id is not None:
        prompt_limit = DIRECT_AI_MODELS[model_id].get("prompt_limit", 5000)
        if len(prompt) > prompt_limit:
            raise HTTPException(
                status_code=400,
                detail=f"Промпт слишком длинный: максимум {prompt_limit} символов для этой модели",
            )
    if not prompt:
        prompt = f"{template.prompt}. {template.description or ''}".strip()
    # Фолбэк-формула при пустых промпте и описании шаблона даёт точку —
    # отправлять её в модель бессмысленно, просим клиента описать запрос.
    if not prompt or prompt == ".":
        raise HTTPException(
            status_code=400,
            detail="Опишите, что нужно сгенерировать, в поле промпта",
        )

    # 4a. Фильтр 18+: промпт и текстовые параметры (напр. negative_prompt)
    #     проверяются по стоп-словам (см. content_filter.py)
    for text_to_check in [prompt, *(
        v for v in (model_params or {}).values() if isinstance(v, str)
    )]:
        if find_banned(text_to_check):
            raise HTTPException(
                status_code=400,
                detail="Промпт нарушает правила: откровенный контент 18+ запрещён. "
                       "Переформулируйте запрос без подобных описаний",
            )

    # 5. Количество фото должно совпадать с template.required_photos
    #    (0 — шаблон без фото, генерирует из текста)
    photo_list = photos or []
    if len(photo_list) != template.required_photos:
        raise HTTPException(
            status_code=400,
            detail=f"Для этого шаблона нужно {template.required_photos} фото, получено {len(photo_list)}",
        )

    # 6. Цена: для прямых моделей ИИ зависит от параметров (duration,
    #    resolution, sound, mode — см. PRICE_RULES в direct_models.py);
    #    база — цена системного шаблона (админ меняет в админке).
    #    Клиент показывает ровно эту же формулу до запуска.
    if model_id is not None:
        price = compute_price(model_id, model_params, template.price_credits)
    else:
        price = template.price_credits
    if user.credits < price:
        raise HTTPException(
            status_code=402,
            detail=f"Недостаточно коинов: нужно {price}, на балансе {user.credits}.",
        )

    # 7. Проверка СОДЕРЖИМОГО фото (магические байты) и размера (<= 10 МБ),
    #    сохранение в uploads/ под расширением, определённым по содержимому
    saved_paths: list[str] = []
    for photo in photo_list:
        header = await photo.read(12)
        ext = _sniff_image_ext(header)
        if ext is None:
            raise HTTPException(
                status_code=400,
                detail="Поддерживаются только изображения JPEG, PNG и WebP",
            )
        # Читаем файл чанками: не даём загрузить больше 10 МБ
        photo_path = UPLOAD_DIR / f"{uuid.uuid4().hex}{ext}"
        size = len(header)
        with photo_path.open("wb") as f:
            f.write(header)
            while chunk := await photo.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_PHOTO_BYTES:
                    f.close()
                    photo_path.unlink(missing_ok=True)
                    raise HTTPException(
                        status_code=400,
                        detail="Фото слишком большое: максимум 10 МБ на файл",
                    )
                f.write(chunk)
        saved_paths.append(str(photo_path))

    # 8. Списание цены: атомарный условный UPDATE — кредиты списываются только
    #    если их хватает, параллельные запросы не могут уйти в минус.
    #    Вместе с INSERT генерации ниже уходит в один commit: либо всё, либо ничего.
    result = await db.execute(
        update(User)
        .where(User.id == user.id, User.credits >= price)
        .values(credits=User.credits - price)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        raise HTTPException(
            status_code=402,
            detail=f"Недостаточно коинов: нужно {price}, на балансе {user.credits}.",
        )
    # ВАЖНО: user.credits в сессии НЕ трогаем. synchronize_session=auto после
    # UPDATE сам синхронизирует ORM-объект; ручная правка делала его dirty,
    # и commit уходил в БД ВТОРЫМ списанием (баланс уменьшался вдвое).

    generation = Generation(
        user_id=user.id,
        template_id=template.id,
        status="processing",
        photo_path=";".join(saved_paths),  # несколько фото через ';'
        price_paid=price,
    )
    db.add(generation)
    await db.commit()
    await db.refresh(generation)

    # 9. Фоновая задача + мгновенный ответ фронтенду.
    #    Промпт берём УЖЕ вычисленный выше (user_prompt клиента имеет приоритет),
    #    а не композицию из шаблона — иначе промпт клиента молча терялся.
    background_tasks.add_task(
        process_generation,
        generation_id=generation.id,
        telegram_id=tg_id,
        template_id=template.id,
        prompt=prompt,
        cost_usd=template.cost_usd,
        ai_provider=template.ai_provider,
        model_params=model_params,
    )

    return {"status": "processing", "task_id": str(generation.id)}


# ---------------------------------------------------------------------------
# Фоновая задача: генерация видео + списание баланса + отправка в Telegram
# ---------------------------------------------------------------------------

async def process_generation(
    generation_id: int,
    telegram_id: int,
    template_id: int,
    prompt: str,
    cost_usd: float,
    ai_provider: str,
    model_params: dict | None = None,
) -> None:
    """
    Выполняется В ФОНЕ после ответа клиенту.

    Шаги:
      1. Берём из БД запись о генерации, шаблон (api_key, провайдер,
         референс-видео) и пути ко всем фото пользователя.
      2. Ждём ответа AI API (mock: 5 секунд; реальный Kie.ai: 1-3 минуты).
      3. При успехе: сохраняем video_url, увеличиваем total_spent пользователя,
         пишем расход в ai_ledger (себестоимость cost_usd),
         отправляем видео пользователю методом sendVideo.
      4. При ошибке: помечаем generation как failed, сохраняем текст ошибки
         и АВТОМАТИЧЕСКИ возвращаем списанные кредиты (price_paid).
    """
    # Фоновая задача живёт вне HTTP-запроса, поэтому открывает свою сессию БД
    async with SessionLocal() as db:
        generation = await db.get(Generation, generation_id)
        if generation is None:
            logger.error("Фоновая задача: generation %s не найдена", generation_id)
            return

        # Шаблон нужен для api_key, провайдера и референс-видео.
        # Ключ передаём как есть (может быть пустым/None): выбор режима
        # ("mock" -> свой ключ -> общий KIE_API_KEY из .env) делает ai_service.
        template = await db.get(Template, template_id)
        api_key = template.api_key if template else None
        reference_video_url = template.reference_video_url if template else None

        # В generation.photo_path несколько фото хранятся через ';'
        photo_paths = [p for p in (generation.photo_path or "").split(";") if p]

        try:
            # --- 1. Генерация через AI API --------------------------------
            video_url, credits_consumed = await ai_service.generate_video(
                image_paths=photo_paths,
                prompt=prompt,
                api_key=api_key,
                ai_provider=ai_provider,
                reference_video_url=reference_video_url,
                model_id=template.fal_model_id if template else None,
                extra_params=model_params,
            )

            # --- 2. Фиксируем успех: total_spent + расход в ai_ledger ------
            generation.status = "completed"
            generation.video_url = video_url
            generation.result_video_url = video_url  # ссылка для фронтенда
            # text-to-image модели возвращают картинку — фиксируем тип,
            # чтобы фронтенд показал <img>, а бот sendPhoto
            media_type = _detect_media_type(video_url)
            generation.media_type = media_type
            # Фактический расход Kie.ai — для сверки списаний в админке
            generation.kie_credits = credits_consumed

            # Атомарный инкремент: параллельные операции не затрут друг друга
            await db.execute(
                update(User)
                .where(User.id == generation.user_id)
                .values(total_spent=User.total_spent + generation.price_paid)
            )
            logger.info(
                "Генерация оплачена: generation=%s, user_id=%s, списано=%s",
                generation.id, generation.user_id, generation.price_paid,
            )

            # Сверка с фактическим списанием Kie.ai (1 коин = 1 кредит Kie).
            # Оценка цены на клиенте может отличаться от реального расхода
            # (непредсказуемая длительность, тарифы Kie) — корректируем баланс:
            # переплата возвращается, недоплата доснимается (баланс может уйти
            # в минус — пользователь уже потратил кредиты Kie).
            if credits_consumed is not None:
                delta = generation.price_paid - credits_consumed
                delta_int = int(round(delta))
                if delta_int != 0:
                    await db.execute(
                        update(User)
                        .where(User.id == generation.user_id)
                        .values(credits=User.credits + delta_int)
                    )
                    logger.info(
                        "Сверка цены generation=%s: списано %s коинов, Kie израсходовал "
                        "%s кредитов, баланс скорректирован на %+.2f коина",
                        generation.id, generation.price_paid, credits_consumed, delta,
                    )

            # Расход в ai_ledger: по возможности фактический расход Kie.ai
            # (1 кредит Kie = $0.005), иначе заявленная себестоимость шаблона
            actual_cost_usd = (
                round(credits_consumed * 0.005, 4)
                if credits_consumed is not None else cost_usd
            )
            if actual_cost_usd > 0:
                db.add(
                    AiLedger(
                        ai_provider=ai_provider,
                        operation_type="expense",
                        amount=actual_cost_usd,
                        description=(
                            f"Генерация #{generation.id} (user {telegram_id}), "
                            f"факт Kie: {credits_consumed} кр."
                            if credits_consumed is not None
                            else f"Генерация #{generation.id} (user {telegram_id})"
                        ),
                    )
                )

            await db.commit()

            # --- 3. Отправляем готовое видео в Telegram --------------------
            sent = await send_video_to_user(
                telegram_id=telegram_id,
                video_url=video_url,
                caption="Ваше видео готово!" if media_type == "video" else "Ваша картинка готова!",
                generation_id=generation.id,
                media_type=media_type,
            )
            if not sent:
                # Видео есть в БД — фронтенд заберёт его через /api/generations/{id},
                # но пользователю стоит напомнить нажать Start у бота.
                logger.warning(
                    "Видео для telegram_id=%s готово, но не доставлено в Telegram "
                    "(вероятно, пользователь не нажал Start у бота)",
                    telegram_id,
                )

        except ai_service.AIServiceError as exc:
            # Ошибка AI API: failed + текст ошибки + АВТОМАТИЧЕСКИЙ возврат кредитов
            generation.status = "failed"
            generation.error_message = str(exc)

            if generation.price_paid > 0:
                # Атомарный возврат: параллельные операции не затрут друг друга
                await db.execute(
                    update(User)
                    .where(User.id == generation.user_id)
                    .values(credits=User.credits + generation.price_paid)
                )
                logger.info(
                    "Возврат %s коинов пользователю user_id=%s из-за ошибки ИИ",
                    generation.price_paid, generation.user_id,
                )

            await db.commit()
            logger.error("Генерация %s не удалась: %s", generation_id, exc)

        finally:
            # Личные фото пользователя больше не нужны — удаляем с диска
            # сразу после завершения фоновой задачи (успех или ошибка).
            for p in photo_paths:
                try:
                    Path(p).unlink(missing_ok=True)
                except OSError:
                    logger.warning("Не удалось удалить временный файл %s", p)
            generation.photo_path = None
            await db.commit()


# ---------------------------------------------------------------------------
# GET /api/generations/my — история «Мои видео» (от новых к старым)
# ---------------------------------------------------------------------------

@app.get("/api/generations/my", response_model=list[GenerationHistoryResponse])
async def my_generations(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Все генерации пользователя + название шаблона для карточек."""
    result = await db.execute(
        select(Generation, Template.name)
        .join(Template, Generation.template_id == Template.id, isouter=True)
        .join(User, Generation.user_id == User.id)
        .where(User.telegram_id == user.telegram_id)
        .order_by(Generation.created_at.desc(), Generation.id.desc())
    )
    return [
        GenerationHistoryResponse(
            id=g.id,
            status=g.status,
            template_name=name,
            result_video_url=g.result_video_url or g.video_url,
            rating=g.rating,
            error_message=g.error_message,
            media_type=g.media_type or "video",
            price_paid=g.price_paid,
            created_at=g.created_at,
        )
        for g, name in result.all()
    ]


# ---------------------------------------------------------------------------
# POST /api/generations/{id}/rate — оценка готового видео от 0 до 10
# ---------------------------------------------------------------------------

@app.post("/api/generations/{generation_id}/rate")
async def rate_generation(
    generation_id: int,
    body: RateRequest,
    user: User = Depends(get_current_user_or_bot),
    db: AsyncSession = Depends(get_db),
):
    """Ставит оценку 0..10; генерация должна принадлежать текущему пользователю.

    get_current_user_or_bot: оценка приходит и из Mini App (initData),
    и из бота (inline-кнопки под видео, internal-токен)."""
    if not 0 <= body.rating <= 10:
        raise HTTPException(status_code=422, detail="Оценка должна быть от 0 до 10")

    tg_id = user.telegram_id
    generation = (
        await db.execute(
            select(Generation).where(
                Generation.id == generation_id,
                Generation.user_id == (select(User.id).where(User.telegram_id == tg_id)).scalar_subquery(),
            )
        )
    ).scalar_one_or_none()
    if generation is None:
        raise HTTPException(status_code=404, detail="Генерация не найдена")
    if generation.status != "completed":
        raise HTTPException(status_code=400, detail="Оценивать можно только готовое видео")

    generation.rating = body.rating
    await db.commit()
    return {"status": "ok", "rating": generation.rating}


# ---------------------------------------------------------------------------
# GET /api/generations/{task_id} — статус генерации (поллинг с фронтенда)
# ---------------------------------------------------------------------------

@app.get("/api/generations/{generation_id}", response_model=GenerationResponse)
async def get_generation(
    generation_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Статус генерации (поллинг с фронтенда). Владелец определяется по
    проверенной подписи initData: чужие генерации недоступны, даже если
    знать их task_id.
    """
    generation = (
        await db.execute(
            select(Generation).where(
                Generation.id == generation_id,
                Generation.user_id == (select(User.id).where(User.telegram_id == user.telegram_id)).scalar_subquery(),
            )
        )
    ).scalar_one_or_none()
    if generation is None:
        raise HTTPException(status_code=404, detail="Генерация не найдена")
    return generation


# ---------------------------------------------------------------------------
# Прочие эндпоинты
# ---------------------------------------------------------------------------

@app.get("/api/me", response_model=MeResponse)
async def me(
    user: User = Depends(get_current_user_or_bot),
    db: AsyncSession = Depends(get_db),
):
    """
    Профиль + служебные флаги для фронтенда. Пользователь находит/создаёт
    зависимость get_current_user_or_bot (initData из заголовка; для бота —
    internal-токен, реферальная привязка из query-параметра ref).

    Реферальный переход клиента учитывается по start_param='ref_<id>' из
    подписанного initData (deep link вида ?startapp=ref_<id>) — подделать
    его без токена бота нельзя.

      is_admin            — ID есть в ADMIN_TELEGRAM_IDS из .env
      is_banned           — пользователь заблокирован (для клиентов — 403)
      is_maintenance_mode — включены ли техработы (показать баннер)
      bot_username        — имя бота без @ для реферальных ссылок
      referrals_count     — сколько друзей пригласил пользователь
    """
    maintenance = await get_maintenance_mode(db)
    return MeResponse(
        id=user.id,
        telegram_id=user.telegram_id,
        username=user.username,
        first_name=user.first_name,
        credits=user.credits,
        is_admin=user.telegram_id in settings.admin_ids_list,
        is_banned=user.is_banned,
        is_maintenance_mode=maintenance,
        bot_username=settings.bot_username,
        referrals_count=user.referrals_count,
    )


# ---------------------------------------------------------------------------
# GET /api/reference-files/{id} — раздача загруженных админом референс-видео.
# Публичный (без авторизации): по этой ссылке файл скачивает Kie.ai
# (см. ai_service._upload_file_kie: http-ссылки не требуют загрузки в хранилище)
# и играет <video> в админке. Имя файла — неугадываемый uuid.
# ---------------------------------------------------------------------------

@app.get("/api/reference-files/{file_id}")
async def get_reference_file(file_id: str, db: AsyncSession = Depends(get_db)):
    rf = await db.get(ReferenceFile, file_id)
    if rf is None or rf.data is None:
        raise HTTPException(status_code=404, detail="Файл не найден")
    return Response(
        content=rf.data,
        media_type=rf.content_type or "video/mp4",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@app.get("/api/health")
async def health():
    """Проверка живости сервиса — удобно для мониторинга."""
    return {"status": "ok", "time": datetime.now(timezone.utc).isoformat()}
