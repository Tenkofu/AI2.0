"""
admin.py — роутер админ-панели: шаблоны, финансы ИИ, пользователи, техработы.

Все эндпоинты защищены dependency get_current_admin: запрос должен пройти
стандартную проверку Mini App (подписанный initData в заголовке
X-Telegram-Init-Data — см. auth.get_current_user), после чего полученный
telegram_id сверяется со списком ADMIN_TELEGRAM_IDS из .env. Иначе — 403.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

import uuid as uuid_module
import logging
from pathlib import Path

from auth import get_current_user
from config import settings
from database import get_db
import ai_service
from models import AiLedger, Generation, ReferenceFile, ReferenceFileChunk, SystemSettings, Template, User
from schemas import (
    AdminUserHistoryEntry,
    BanRequest,
    CreditsRequest,
    DepositRequest,
    ErrorEntry,
    FinanceResponse,
    FinanceSummary,
    LedgerEntry,
    MaintenanceRequest,
    PriceCheckEntry,
    ReferenceInitRequest,
    TemplateAdmin,
    TemplateUpsert,
    UserAdmin,
    _mask_key,
)

router = APIRouter(prefix="/api/admin", tags=["admin"])
logger = logging.getLogger(__name__)


def _db_error_400(exc: SQLAlchemyError) -> HTTPException:
    """Ошибку БД при сохранении шаблона превращаем в 400 с понятным текстом.

    Без этого Postgres (прод) отдаёт «немой» 500: например, значение длиннее
    лимита VARCHAR проходит локально на SQLite, но падает на проде."""
    logger.exception("Ошибка БД при сохранении шаблона")
    short = str(getattr(exc, "orig", exc)).strip().splitlines()[0][:200]
    return HTTPException(status_code=400, detail=f"Не удалось сохранить шаблон: {short}")

# ---------------------------------------------------------------------------
# Чанковая загрузка референс-видео (лимит тела запроса на Vercel — 4.5 МБ,
# поэтому файл идёт по частям и хранится в самой БД, а не на диске)
# ---------------------------------------------------------------------------

# Максимум одной части: с запасом ниже лимита Vercel (4.5 МБ)
MAX_CHUNK_BYTES = 3.5 * 1024 * 1024
# Максимальный размер видео целиком (клиент показывает столько же)
MAX_VIDEO_BYTES = 100 * 1024 * 1024
MAX_TOTAL_CHUNKS = 64

# Разрешённые расширения видеофайлов
ALLOWED_VIDEO_EXT = {".mp4", ".mov", ".webm"}

# Ключ в system_settings для глобального флага техработ
MAINTENANCE_KEY = "maintenance_mode"


# ---------------------------------------------------------------------------
# Безопасность: dependency, проверяющий права админа
# ---------------------------------------------------------------------------

async def get_current_admin(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Dependency админки:
      1. get_current_user — подписанный initData обязателен (401 при
         отсутствии/неверной подписи), пользователь находит/создаётся,
         забаненные отсекаются (403);
      2. сверяем telegram_id со списком ADMIN_TELEGRAM_IDS из .env
         -> 403, если не админ.
    """
    user = await get_current_user(request, db)

    if user.telegram_id not in settings.admin_ids_list:
        raise HTTPException(status_code=403, detail="Доступ только для администраторов")

    return user


# ---------------------------------------------------------------------------
# Вспомогательные функции для флага maintenance_mode
# ---------------------------------------------------------------------------

async def get_maintenance_mode(db: AsyncSession) -> bool:
    """Читает флаг техработ из system_settings."""
    row = await db.get(SystemSettings, MAINTENANCE_KEY)
    return bool(row and row.value == "true")


async def set_maintenance_mode(db: AsyncSession, enabled: bool) -> None:
    """Пишет флаг техработ (upsert)."""
    row = await db.get(SystemSettings, MAINTENANCE_KEY)
    if row is None:
        db.add(SystemSettings(key=MAINTENANCE_KEY, value=str(enabled).lower()))
    else:
        row.value = str(enabled).lower()
    await db.commit()


# ---------------------------------------------------------------------------
# Загрузка референс-видео (3 шага: init -> чанки -> finalize)
# ---------------------------------------------------------------------------

def _public_base_url(request: Request) -> str | None:
    """
    Публичный базовый адрес API (https://ai20-seven.vercel.app).

    На Vercel реальный хост приходит в заголовках прокси
    (x-forwarded-host / x-forwarded-proto). При локальной загрузке
    (localhost) ссылка на файл из интернета не работает — возвращаем None,
    а вызывающий код подставит API_BASE_URL (адрес прода для бота).
    """
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    if not host:
        host = (request.headers.get("host") or "").split(",")[0].strip()
    if not host:
        return None
    if host.startswith(("localhost", "127.0.0.1", "[::1]")):
        return None
    return f"{proto or 'https'}://{host}"


def _reference_file_url(request: Request, file_id: str) -> str:
    """Абсолютная ссылка на раздачу файла: Kie.ai и <video> требуют http(s)."""
    base = _public_base_url(request) or settings.API_BASE_URL.rstrip("/")
    return f"{base}/api/reference-files/{file_id}"


@router.get("/models/reference-support")
async def admin_model_reference_support(
    model_id: str = Query(..., description="ID модели Kie.ai"),
    _admin: User = Depends(get_current_admin),
):
    """
    Поддерживает ли модель референс-видео. Решает ai_service.supports_reference_video —
    та же логика, что и при сборке запроса к Kie.ai, поэтому UI не разойдётся
    с реальным поведением генерации.
    """
    return {
        "model_id": model_id,
        "supports_reference_video": ai_service.supports_reference_video(model_id),
    }


@router.post("/reference-files/init")
async def admin_reference_init(
    body: ReferenceInitRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """
    Шаг 1: регистрация загрузки. Создаёт запись файла и возвращает
    {"id": "<uuid>", "chunk_size": <макс. размер части>}.
    """
    ext = Path(body.filename or "").suffix.lower()
    if ext not in ALLOWED_VIDEO_EXT:
        raise HTTPException(
            status_code=400,
            detail=f"Поддерживаются только форматы: {', '.join(sorted(ALLOWED_VIDEO_EXT))}",
        )
    if body.total_size <= 0 or body.total_size > MAX_VIDEO_BYTES:
        raise HTTPException(
            status_code=400,
            detail=f"Размер видео должен быть от 1 Б до {MAX_VIDEO_BYTES // (1024 * 1024)} МБ",
        )
    if body.total_chunks < 1 or body.total_chunks > MAX_TOTAL_CHUNKS:
        raise HTTPException(status_code=400, detail="Недопустимое число частей")

    rf = ReferenceFile(
        id=uuid_module.uuid4().hex,
        filename=Path(body.filename).name[:255] or f"video{ext}",
        content_type=(body.content_type or "video/mp4").split(";")[0][:100],
        ext=ext,
        total_chunks=body.total_chunks,
        total_size=body.total_size,
    )
    db.add(rf)
    await db.commit()
    return {"id": rf.id, "chunk_size": int(MAX_CHUNK_BYTES)}


@router.put("/reference-files/{file_id}/chunks/{index}")
async def admin_reference_chunk(
    file_id: str,
    index: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """
    Шаг 2: приём одной части (сырое тело запроса, без JSON).
    Повторная отправка той же части безопасна (перезапишется).
    """
    rf = await db.get(ReferenceFile, file_id)
    if rf is None:
        raise HTTPException(status_code=404, detail="Загрузка не найдена")
    if rf.data is not None:
        raise HTTPException(status_code=409, detail="Файл уже финализирован")
    if not 0 <= index < rf.total_chunks:
        raise HTTPException(status_code=400, detail="Номер части вне диапазона")

    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="Пустая часть")
    if len(data) > MAX_CHUNK_BYTES:
        raise HTTPException(status_code=413, detail=f"Часть больше {int(MAX_CHUNK_BYTES / 1024 / 1024)} МБ")

    existing = await db.get(ReferenceFileChunk, {"file_id": file_id, "idx": index})
    if existing is not None:
        existing.chunk = data
    else:
        db.add(ReferenceFileChunk(file_id=file_id, idx=index, chunk=data))
    await db.commit()
    return {"received": index + 1, "total": rf.total_chunks}


@router.post("/reference-files/{file_id}/finalize")
async def admin_reference_finalize(
    file_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """
    Шаг 3: склеивает части в один blob, проверяет размер и возвращает
    {"video_url": "https://<домен>/api/reference-files/<id>"} для поля шаблона.
    Повторный вызов возвращает ту же ссылку (идемпотентно).
    """
    rf = await db.get(ReferenceFile, file_id)
    if rf is None:
        raise HTTPException(status_code=404, detail="Загрузка не найдена")

    if rf.data is None:
        chunks = (
            await db.execute(
                select(ReferenceFileChunk)
                .where(ReferenceFileChunk.file_id == file_id)
                .order_by(ReferenceFileChunk.idx)
            )
        ).scalars().all()
        if len(chunks) != rf.total_chunks:
            raise HTTPException(
                status_code=400,
                detail=f"Загружено {len(chunks)} из {rf.total_chunks} частей",
            )
        data = b"".join(c.chunk for c in chunks)
        if len(data) != rf.total_size:
            raise HTTPException(
                status_code=400,
                detail=f"Размер не совпал: получено {len(data)}, ожидалось {rf.total_size}",
            )
        rf.data = data
        await db.commit()

        # Части больше не нужны — освобождаем место в БД
        await db.execute(
            ReferenceFileChunk.__table__.delete().where(ReferenceFileChunk.file_id == file_id)
        )
        await db.commit()

    return {"video_url": _reference_file_url(request, rf.id), "size": len(rf.data)}


# ---------------------------------------------------------------------------
# Шаблоны
# ---------------------------------------------------------------------------

def _user_admin(u: User, generations_count: int) -> UserAdmin:
    """Собирает UserAdmin вручную: ORM-объект не содержит generations_count."""
    return UserAdmin(
        id=u.id,
        telegram_id=u.telegram_id,
        username=u.username,
        first_name=u.first_name,
        credits=u.credits,
        is_banned=u.is_banned,
        total_spent=u.total_spent,
        generations_count=generations_count,
        referrals_count=u.referrals_count,
        created_at=u.created_at,
    )


async def _count_generations(db: AsyncSession, user_id: int) -> int:
    """Число генераций пользователя."""
    result = await db.execute(
        select(func.count()).select_from(Generation).where(Generation.user_id == user_id)
    )
    return int(result.scalar_one())


def _template_to_admin(t: Template) -> dict:
    """ORM-объект -> dict с маскированным api_key."""
    data = {
        "id": t.id, "name": t.name, "description": t.description,
        "fal_model_id": t.fal_model_id, "prompt": t.prompt,
        "preview_url": t.preview_url, "source_video_url": t.source_video_url,
        "reference_video_url": t.reference_video_url, "ai_provider": t.ai_provider,
        "api_key": _mask_key(t.api_key), "required_photos": t.required_photos,
        "price_credits": t.price_credits, "cost_usd": t.cost_usd, "is_active": t.is_active,
        "is_system": bool(t.is_system),
    }
    return data


@router.get("/templates", response_model=list[TemplateAdmin])
async def admin_list_templates(
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Все шаблоны, включая выключенные. api_key маскируется.

    Для каждого шаблона считаем качество по оценкам пользователей (0..10):
      avg_rating        — средняя оценка (1 знак), None если оценок нет
      ratings_count     — число поставленных оценок
      total_generations — всего запусков шаблона
      is_low_quality    — >=3 оценок и средняя < 6.0 (проверить промпт!)
    """
    templates = (await db.execute(select(Template).order_by(Template.id))).scalars().all()

    # Средний рейтинг и число оценок одним GROUP BY-запросом
    avgs = await db.execute(
        select(
            Generation.template_id,
            func.avg(Generation.rating).label("avg"),
            func.count().label("cnt"),
        )
        .where(Generation.rating.isnot(None))
        .group_by(Generation.template_id)
    )
    stats = {tid: (round(avg, 1), cnt) for tid, avg, cnt in avgs.all()}

    # Общее число запусков каждого шаблона
    totals = await db.execute(
        select(Generation.template_id, func.count().label("total"))
        .group_by(Generation.template_id)
    )
    total_map = {tid: total for tid, total in totals.all()}

    result = []
    for t in templates:
        data = _template_to_admin(t)
        avg, cnt = stats.get(t.id, (None, 0))
        data["avg_rating"] = avg
        data["ratings_count"] = cnt
        data["total_generations"] = total_map.get(t.id, 0)
        data["is_low_quality"] = avg is not None and cnt >= 3 and avg < 6.0
        result.append(data)
    return result


@router.post("/templates", response_model=TemplateAdmin, status_code=201)
async def admin_create_template(
    body: TemplateUpsert,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Создание шаблона. Незаполненные поля берутся из дефолтов модели."""
    data = body.model_dump(exclude_none=True)
    if "name" not in data:
        raise HTTPException(status_code=400, detail="Поле name обязательно")
    template = Template(**data)
    db.add(template)
    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise _db_error_400(exc) from exc
    await db.refresh(template)
    return _template_to_admin(template)


@router.put("/templates/{template_id}", response_model=TemplateAdmin)
async def admin_update_template(
    template_id: int,
    body: TemplateUpsert,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Редактирование шаблона. Обновляются только переданные поля.

    Особый случай api_key: в GET он приходит замаскированным ('sk-***1234').
    Если админ вернул маску без изменений — ключ не трогаем; если прислал
    новое значение — перезаписываем."""
    template = await db.get(Template, template_id)
    if template is None:
        raise HTTPException(status_code=404, detail="Шаблон не найден")

    data = body.model_dump(exclude_none=True)
    new_key = data.pop("api_key", None)
    if new_key is not None and "***" not in new_key:  # маску игнорируем
        template.api_key = new_key

    for field, value in data.items():
        setattr(template, field, value)

    try:
        await db.commit()
    except SQLAlchemyError as exc:
        await db.rollback()
        raise _db_error_400(exc) from exc
    await db.refresh(template)
    return _template_to_admin(template)


@router.delete("/templates/{template_id}", status_code=204)
async def admin_delete_template(
    template_id: int,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Удаление шаблона. Генерации, ссылающиеся на него, остаются в истории
    (template_id станет «висячим» — для SQLite это допустимо)."""
    template = await db.get(Template, template_id)
    if template is None:
        raise HTTPException(status_code=404, detail="Шаблон не найден")
    await db.delete(template)
    await db.commit()


# ---------------------------------------------------------------------------
# Финансы ИИ (ai_ledger)
# ---------------------------------------------------------------------------

@router.get("/finance", response_model=FinanceResponse)
async def admin_finance(
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Сводка по каждому провайдеру + последние 20 транзакций."""
    rows = (
        await db.execute(
            select(
                AiLedger.ai_provider,
                AiLedger.operation_type,
                func.sum(AiLedger.amount).label("total"),
            ).group_by(AiLedger.ai_provider, AiLedger.operation_type)
        )
    ).all()

    # Собираем сводку: {провайдер: {"deposit": x, "expense": y}}
    agg: dict[str, dict[str, float]] = {}
    for provider, op_type, total in rows:
        agg.setdefault(provider, {})[op_type] = float(total)

    providers = [
        FinanceSummary(
            ai_provider=p,
            total_deposited=v.get("deposit", 0.0),
            total_spent=v.get("expense", 0.0),
            balance=v.get("deposit", 0.0) - v.get("expense", 0.0),
        )
        for p, v in sorted(agg.items())
    ]

    transactions = (
        await db.execute(
            select(AiLedger).order_by(AiLedger.created_at.desc()).limit(20)
        )
    ).scalars().all()

    return FinanceResponse(
        providers=providers,
        recent_transactions=[LedgerEntry.model_validate(t) for t in transactions],
    )


@router.post("/finance/deposit", response_model=LedgerEntry, status_code=201)
async def admin_deposit(
    body: DepositRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Ручное пополнение баланса ИИ-провайдера."""
    entry = AiLedger(
        ai_provider=body.ai_provider,
        operation_type="deposit",
        amount=body.amount,
        description=body.description or f"Ручное пополнение (админ {_admin.telegram_id})",
    )
    db.add(entry)
    await db.commit()
    await db.refresh(entry)
    return entry


# ---------------------------------------------------------------------------
# Пользователи
# ---------------------------------------------------------------------------

@router.get("/users", response_model=list[UserAdmin])
async def admin_users(
    search: str | None = Query(None, description="Поиск по telegram_id или username"),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Список пользователей с балансом, числом генераций и статусом бана."""
    query = select(User)

    if search:
        # Если поисковая строка — число, ищем и по telegram_id
        conditions = [User.username.ilike(f"%{search}%")]
        if search.isdigit():
            conditions.append(User.telegram_id == int(search))
        query = query.where(or_(*conditions))

    query = query.order_by(User.created_at.desc()).limit(100)
    users = (await db.execute(query)).scalars().all()

    result: list[UserAdmin] = []
    for u in users:
        count = await _count_generations(db, u.id)
        result.append(_user_admin(u, count))
    return result


@router.post("/users/{telegram_id}/credits", response_model=UserAdmin)
async def admin_change_credits(
    telegram_id: int,
    body: CreditsRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Начислить (положительный amount) или списать (отрицательный) кредиты.
    Баланс не может уйти в минус — тогда 400."""
    user = (
        await db.execute(select(User).where(User.telegram_id == telegram_id))
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    if user.credits + body.amount < 0:
        raise HTTPException(status_code=400, detail="Баланс не может стать отрицательным")

    user.credits += body.amount
    await db.commit()
    await db.refresh(user)
    return _user_admin(user, await _count_generations(db, user.id))


@router.post("/users/{telegram_id}/ban", response_model=UserAdmin)
async def admin_ban_user(
    telegram_id: int,
    body: BanRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Установить/снять бан."""
    user = (
        await db.execute(select(User).where(User.telegram_id == telegram_id))
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    user.is_banned = body.banned
    await db.commit()
    await db.refresh(user)
    return _user_admin(user, await _count_generations(db, user.id))


@router.get("/users/{telegram_id}/history", response_model=list[AdminUserHistoryEntry])
async def admin_user_history(
    telegram_id: int,
    limit: int = Query(50, ge=1, le=200, description="Сколько последних генераций вернуть"),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """История использования: последние генерации пользователя (новые сверху).

    Открывается в админке по клику на карточку пользователя: что запускал,
    когда, статус, сколько коинов списано, оценка и ошибка (если была).
    """
    user = (
        await db.execute(select(User).where(User.telegram_id == telegram_id))
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    # Имя шаблона подтягиваем join'ом (outerjoin: шаблон могли удалить)
    rows = (
        await db.execute(
            select(Generation, Template.name)
            .outerjoin(Template, Generation.template_id == Template.id)
            .where(Generation.user_id == user.id)
            .order_by(Generation.created_at.desc())
            .limit(limit)
        )
    ).all()

    return [
        AdminUserHistoryEntry(
            id=g.id,
            status=g.status,
            template_name=name,
            media_type=g.media_type,
            price_paid=g.price_paid,
            rating=g.rating,
            error_message=g.error_message,
            result_video_url=g.result_video_url or g.video_url,
            created_at=g.created_at,
        )
        for g, name in rows
    ]


# ---------------------------------------------------------------------------
# Техработы и ошибки
# ---------------------------------------------------------------------------

@router.post("/maintenance")
async def admin_maintenance(
    body: MaintenanceRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Включить/выключить глобальный режим техработ."""
    await set_maintenance_mode(db, body.enabled)
    return {"maintenance_mode": body.enabled}


@router.get("/errors", response_model=list[ErrorEntry])
async def admin_errors(
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """Последние 20 неудачных генераций с текстами ошибок."""
    result = await db.execute(
        select(Generation)
        .where(Generation.status == "failed")
        .order_by(Generation.created_at.desc())
        .limit(20)
    )
    return result.scalars().all()


@router.get("/price-check", response_model=list[PriceCheckEntry])
async def admin_price_check(
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    """
    Сверка списаний: последние 50 успешных генераций с известным расходом
    Kie.ai. Сопоставляем, сколько коинов списано с пользователя (price_paid)
    и сколько кредитов реально ушло с аккаунта Kie.ai (kie_credits):
    недоплата означает, что цена шаблона ниже себестоимости модели.
    """
    result = await db.execute(
        select(Generation, User.telegram_id, Template.name)
        .join(User, Generation.user_id == User.id)
        .join(Template, Generation.template_id == Template.id, isouter=True)
        .where(Generation.kie_credits.isnot(None))
        .order_by(Generation.created_at.desc(), Generation.id.desc())
        .limit(50)
    )
    return [
        PriceCheckEntry(
            id=g.id,
            telegram_id=tid,
            template_name=name,
            price_paid=g.price_paid,
            kie_credits=g.kie_credits,
            created_at=g.created_at,
        )
        for g, tid, name in result.all()
    ]
