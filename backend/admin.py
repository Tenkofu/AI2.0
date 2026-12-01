"""
admin.py — роутер админ-панели: шаблоны, финансы ИИ, пользователи, техработы.

Все эндпоинты защищены dependency get_current_admin: запрос должен пройти ту
же проверку, что и клиентские (подписанный initData, сессионный токен из
POST /api/auth или internal-токен бота — см. auth.resolve_user_id), и
полученный telegram_id должен быть в списке ADMIN_TELEGRAM_IDS из .env.
Иначе — 403.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

import uuid as uuid_module
from pathlib import Path

from auth import resolve_user_id
from config import settings
from database import get_db
from models import AiLedger, Generation, SystemSettings, Template, User
from schemas import (
    BanRequest,
    CreditsRequest,
    DepositRequest,
    ErrorEntry,
    FinanceResponse,
    FinanceSummary,
    LedgerEntry,
    MaintenanceRequest,
    TemplateAdmin,
    TemplateUpsert,
    UserAdmin,
    _mask_key,
)

router = APIRouter(prefix="/api/admin", tags=["admin"])

# Папка для загруженных админом референс-видео (создаётся при старте в main.py)
REFERENCE_DIR = Path("static") / "references"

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
      1. telegram_id берётся ТОЛЬКО из проверенной авторизации
         (initData / сессионный токен / internal-токен бота) — 401, если её нет;
      2. сверяем со списком ADMIN_TELEGRAM_IDS из .env -> 403, если не админ;
      3. находим пользователя в БД -> 404, если отсутствует.
    """
    telegram_id = await resolve_user_id(request)

    if telegram_id not in settings.admin_ids_list:
        raise HTTPException(status_code=403, detail="Доступ только для администраторов")

    user = (
        await db.execute(select(User).where(User.telegram_id == telegram_id))
    ).scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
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
# Загрузка референс-видео
# ---------------------------------------------------------------------------

@router.post("/upload-video")
async def admin_upload_video(
    video: UploadFile,
    _admin: User = Depends(get_current_admin),
):
    """
    Принимает видеофайл (.mp4 / .mov / .webm), сохраняет в static/references/
    под уникальным именем и возвращает URL для подстановки в шаблон:
        {"video_url": "/static/references/<uuid>.mp4"}

    Файл доступен по прямой ссылке через mount /static в main.py.
    """
    ext = Path(video.filename or "").suffix.lower()
    if ext not in ALLOWED_VIDEO_EXT:
        raise HTTPException(
            status_code=400,
            detail=f"Поддерживаются только форматы: {', '.join(sorted(ALLOWED_VIDEO_EXT))}",
        )

    file_name = f"{uuid_module.uuid4().hex}{ext}"
    file_path = REFERENCE_DIR / file_name
    with file_path.open("wb") as f:
        # Копируем по частям, чтобы большие видео не держать в памяти
        while chunk := await video.read(1024 * 1024):
            f.write(chunk)

    return {"video_url": f"/static/references/{file_name}"}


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
    await db.commit()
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

    await db.commit()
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
