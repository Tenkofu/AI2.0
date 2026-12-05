"""
auth.py — аутентификация Telegram Mini App и работа с пользователем.

Официальная схема Telegram WebApp
(https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
  1. Фронтенд при КАЖДОМ запросе присылает строку Telegram.WebApp.initData
     в заголовке X-Telegram-Init-Data (или 'Authorization: tma <initData>').
  2. Бэкенд проверяет HMAC-SHA256-подпись строки по токену бота. Токен
     известен только бэкенду, поэтому подделать initData (id, username,
     start_param...) или подставить чужие данные невозможно: любое изменение
     полей ломает подпись.
  3. Зависимость get_current_user возвращает пользователя из БД:
     автосоздаёт его при первом визите (со стартовым балансом и реферальной
     привязкой из start_param), обновляет профиль, для забаненных — 403.

Отдельный доверенный канал — 'Authorization: internal <INTERNAL_API_TOKEN>'
для вызовов ИЗ бота (эндпоинты с зависимостью get_current_user_or_bot):
бот узнаёт telegram_id из самого Telegram и передаёт его в query-параметрах.
"""
import hashlib
import hmac
import json
import logging
import time
from dataclasses import dataclass
from urllib.parse import parse_qsl

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from config import settings
from database import get_db
from models import User

logger = logging.getLogger(__name__)

# Заголовок, в котором фронтенд присылает initData
INIT_DATA_HEADER = "X-Telegram-Init-Data"

# Сколько времени initData считается действительным (свежесть auth_date):
# Telegram обновляет строку при каждом открытии Mini App, поэтому данные
# старше суток — это повторная отправка чужого/старого снимка.
INIT_DATA_MAX_AGE = 24 * 3600


# ---------------------------------------------------------------------------
# Валидация initData
# ---------------------------------------------------------------------------


@dataclass
class InitDataUser:
    """Распарованные и проверенные данные пользователя из initData."""
    telegram_id: int
    username: str | None
    first_name: str | None
    last_name: str | None
    photo_url: str | None
    auth_date: int     # unix-время авторизации
    start_param: str | None  # параметр deep link ?startapp=... (напр. 'ref_<id>')


class InitDataError(Exception):
    """initData не прошёл проверку: неверная подпись, устарел или повреждён."""


def _reject(log_reason: str, user_message: str) -> None:
    """
    Единая точка отказа валидации: пишет в консоль сервера ТОЧНУЮ причину
    (в Vercel это Functions Logs — сразу видно, что именно не прошло) и
    бросает InitDataError, который эндпоинты переводят в HTTP 401.
    """
    logger.warning("InitData rejected: %s", log_reason)
    raise InitDataError(user_message)


def _parse_init_data(init_data: str) -> dict[str, str]:
    """
    initData — это urlencoded-строка вида 'key=value&key=value'. Парсим в dict.

    Значения обязательно URL-декодируются: Telegram подписывает именно
    ДЕКОДИРОВАННЫЕ значения — в официальном примере data-check-string поле
    user выглядит как {"id":279058397,"first_name":"Vladislav"}, а не как
    %7B%22id%22...%7D.
    """
    return dict(parse_qsl(init_data, keep_blank_values=True))


def validate_init_data(init_data: str, max_age_seconds: int = INIT_DATA_MAX_AGE) -> InitDataUser:
    """
    Проверяет подпись initData по официальной спецификации Telegram.

    Алгоритм (из документации Telegram):
      1. secret_key = HMAC-SHA256(key="WebAppData", msg=bot_token)
      2. Из строки initData убрать параметр hash, отсортировать остальные
         пары по алфавиту и склеить через '\\n' в data_check_string.
      3. expected_hash = HMAC-SHA256(key=secret_key, msg=data_check_string)
      4. Сравнить с присланным hash (сравнение в постоянном времени!).
    Дополнительно: auth_date не старше max_age_seconds, поле user — корректный
    JSON с id. При любой проблеме бросает InitDataError (эндпоинты переводят
    это в HTTP 401).
    """
    if not init_data or not init_data.strip():
        _reject("initData is empty", "initData пуст")
    if not settings.TELEGRAM_BOT_TOKEN:
        _reject(
            "BOT_TOKEN is not configured (TELEGRAM_BOT_TOKEN пуст на сервере)",
            "TELEGRAM_BOT_TOKEN не задан на сервере",
        )

    pairs = _parse_init_data(init_data)
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        _reject("hash is missing in initData", "В initData отсутствует hash")

    # 1. Секретный ключ из токена бота
    secret_key = hmac.new(
        key=b"WebAppData",
        msg=settings.TELEGRAM_BOT_TOKEN.encode(),
        digestmod=hashlib.sha256,
    ).digest()

    # 2. data-check-string: пары без hash, отсортированные по алфавиту, через \n
    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))

    # 3-4. Ожидаемый hash и безопасное сравнение
    expected_hash = hmac.new(
        key=secret_key,
        msg=data_check_string.encode(),
        digestmod=hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_hash, received_hash):
        # Самая частая причина: на сервере токен ДРУГОГО бота (не того, из
        # которого открыт Mini App). bot_id — число до ':' в токене: сверьте
        # его с ботом, указанным в настройках Mini App у @BotFather.
        bot_id = settings.TELEGRAM_BOT_TOKEN.split(":", 1)[0]
        _reject(
            f"Invalid HMAC hash (bot_id на сервере={bot_id} — токен того же бота?)",
            "Неверная подпись initData",
        )

    # Свежесть: защита от повторного использования старых данных
    raw_auth_date = pairs.get("auth_date", "")
    auth_date = int(raw_auth_date) if raw_auth_date.isdigit() else 0
    if auth_date <= 0:
        _reject("auth_date is missing", "В initData нет auth_date")
    age = int(time.time() - auth_date)
    if age > max_age_seconds:
        _reject(
            f"auth_date expired (возраст {age}с > лимита {max_age_seconds}с)",
            "initData устарел, переоткройте Mini App",
        )

    # user внутри initData — это JSON-строка
    try:
        user_json = json.loads(pairs.get("user", "{}"))
    except json.JSONDecodeError as exc:
        _reject(f"user field is broken (JSON: {exc})", "Поле user повреждено")
    if not isinstance(user_json, dict) or "id" not in user_json:
        _reject("user field is missing", "В initData нет данных пользователя")

    return InitDataUser(
        telegram_id=int(user_json["id"]),
        username=user_json.get("username"),
        first_name=user_json.get("first_name"),
        last_name=user_json.get("last_name"),
        photo_url=user_json.get("photo_url"),
        auth_date=auth_date,
        start_param=pairs.get("start_param") or None,
    )


def extract_init_data(request: Request) -> str:
    """
    Достаёт строку initData из запроса. Порядок источников:
      1. X-Telegram-Init-Data — основной заголовок (использует фронтенд);
      2. Authorization: tma <initData> — альтернатива из спецификации TWA;
      3. Authorization: init <initData> — совместимость со старым клиентом.
    """
    header = request.headers.get(INIT_DATA_HEADER)
    if header:
        return header.strip()

    auth = request.headers.get("Authorization", "")
    for scheme in ("tma ", "init "):
        if auth.startswith(scheme):
            return auth[len(scheme):].strip()
    return ""


def _referred_by_from_start_param(start_param: str | None) -> int | None:
    """'ref_<telegram_id>' -> telegram_id пригласившего, иначе None."""
    if not start_param:
        return None
    tail = start_param[len("ref_"):] if start_param.startswith("ref_") else ""
    return int(tail) if tail.isdigit() else None


# ---------------------------------------------------------------------------
# Пользователь: поиск / автосоздание / обновление профиля
# ---------------------------------------------------------------------------


async def get_or_create_user(
    db: AsyncSession,
    telegram_id: int,
    profile: InitDataUser | None = None,
    referred_by: int | None = None,
) -> User:
    """
    Возвращает пользователя из БД; при первом визите создаёт со стартовым
    балансом settings.STARTING_CREDITS.

    profile (InitDataUser из проверенного initData) — при создании заполняет
    username/first_name, при существующем пользователе обновляет их, если
    Telegram прислал новые значения.

    Реферальная система: если пользователь НОВЫЙ и передан referred_by
    (из start_param='ref_<id>' Mini App или deep link бота), то:
      - ID пригласившего записывается в user.referred_by;
      - у пригласившего увеличивается referrals_count;
      - если REFERRAL_BONUS_CREDITS > 0 — оба получают бонус.
    Проверки: пригласивший существует и не совпадает с новичком.
    """
    user = (
        await db.execute(select(User).where(User.telegram_id == telegram_id))
    ).scalar_one_or_none()

    if user is None:
        user = User(
            telegram_id=telegram_id,
            credits=settings.STARTING_CREDITS,
            username=profile.username if profile else None,
            first_name=profile.first_name if profile else None,
        )

        # --- Обработка реферального перехода ---------------------------
        if referred_by is not None and referred_by != telegram_id:
            referrer = (
                await db.execute(select(User).where(User.telegram_id == referred_by))
            ).scalar_one_or_none()
            if referrer is not None:
                user.referred_by = referrer.telegram_id
                bonus = settings.REFERRAL_BONUS_CREDITS
                # Атомарные инкременты: параллельные переходы не затрут друг друга
                if bonus > 0:
                    await db.execute(
                        update(User)
                        .where(User.id == referrer.id)
                        .values(
                            referrals_count=User.referrals_count + 1,
                            credits=User.credits + bonus,
                        )
                    )
                    user.credits += bonus
                else:
                    await db.execute(
                        update(User)
                        .where(User.id == referrer.id)
                        .values(referrals_count=User.referrals_count + 1)
                    )
            else:
                logger.warning("Реферер %s не найден — переход без бонуса", referred_by)

        db.add(user)
        try:
            await db.commit()
        except IntegrityError:
            # Гонка: параллельный запрос успел создать этого пользователя раньше.
            # Откатываем транзакцию целиком (вместе с бонусами) и работаем с ним.
            await db.rollback()
            user = (
                await db.execute(select(User).where(User.telegram_id == telegram_id))
            ).scalar_one()
        else:
            await db.refresh(user)
        return user

    # Существующий пользователь: обновляем профиль, если Telegram прислал новые данные
    if profile is not None and (
        user.username != profile.username or user.first_name != profile.first_name
    ):
        user.username = profile.username
        user.first_name = profile.first_name
        await db.commit()
        await db.refresh(user)

    return user


# ---------------------------------------------------------------------------
# FastAPI-зависимости
# ---------------------------------------------------------------------------


async def get_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Стандартная зависимость клиентских эндпоинтов Mini App.

      - нет initData в запросе        -> 401 Unauthorized;
      - подпись неверна / устарел     -> 401 Unauthorized;
      - пользователь забанен          -> 403 Forbidden;
      - иначе — пользователь из БД (создаётся при первом визите).

    Исключение: DEV_AUTH_BYPASS=True (локальная разработка в обычном
    браузере, где Telegram SDK недоступен) — запросы без initData работают
    под dev-пользователем: первым ID из ADMIN_TELEGRAM_IDS, чтобы была
    доступна и админка. На проде флаг выключен, там это не действует.
    """
    init_data = extract_init_data(request)
    if not init_data:
        if settings.DEV_AUTH_BYPASS:
            dev_id = (
                settings.admin_ids_list[0]
                if settings.admin_ids_list
                else 900000001
            )
            logger.warning(
                "DEV_AUTH_BYPASS: запрос без initData — работаем как "
                "dev-пользователь %s (флаг только для локальной разработки!)",
                dev_id,
            )
            return await get_or_create_user(db, dev_id)
        logger.warning(
            "Auth rejected: initData is empty — в запросе нет ни заголовка %s, "
            "ни Authorization: tma <initData> (фронтенд отправил запрос до "
            "появления initData?)",
            INIT_DATA_HEADER,
        )
        raise HTTPException(
            status_code=401,
            detail="Требуется авторизация через Telegram Mini App",
        )

    try:
        user_data = validate_init_data(init_data)
    except InitDataError as exc:
        raise HTTPException(status_code=401, detail=f"Неверная авторизация: {exc}") from exc

    user = await get_or_create_user(
        db,
        user_data.telegram_id,
        profile=user_data,
        referred_by=_referred_by_from_start_param(user_data.start_param),
    )

    if user.is_banned:
        raise HTTPException(status_code=403, detail="Ваш аккаунт заблокирован")

    return user


async def _user_from_internal_token(request: Request, db: AsyncSession) -> User | None:
    """
    Доверенные вызовы бота: 'Authorization: internal <INTERNAL_API_TOKEN>'.
    Бот узнаёт telegram_id от самого Telegram, поэтому передаёт его в query
    (плюс ref для реферальной регистрации на /start).
    Возвращает None, если заголовок не internal (запрос от обычного клиента).
    """
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("internal "):
        return None

    token = auth[len("internal "):].strip()
    if not settings.INTERNAL_API_TOKEN or not hmac.compare_digest(
        token, settings.INTERNAL_API_TOKEN
    ):
        raise HTTPException(status_code=401, detail="Неверный внутренний токен")

    raw_id = request.query_params.get("telegram_id", "")
    if not raw_id.isdigit():
        raise HTTPException(
            status_code=401,
            detail="internal-вызов требует telegram_id в query-параметрах",
        )

    raw_ref = request.query_params.get("ref", "")
    referred_by = int(raw_ref) if raw_ref.isdigit() else None
    return await get_or_create_user(db, int(raw_id), referred_by=referred_by)


async def get_current_user_or_bot(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Для эндпоинтов, в которые стучатся и Mini App, и бот
    (сейчас: GET /api/me, POST /api/generations/{id}/rate).
    Сначала пробуем internal-токен бота, иначе — стандартная проверка initData.
    """
    bot_user = await _user_from_internal_token(request, db)
    if bot_user is not None:
        return bot_user
    return await get_current_user(request, db)
