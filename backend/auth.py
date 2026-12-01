"""
auth.py — проверка авторизации входящих запросов.

Приоритет источников telegram_id:
  1. 'Authorization: init <initData>'    — подписанные данные Telegram WebApp
     (HMAC-SHA256 по токену бота, подделка невозможна);
  2. 'Authorization: token <token>'      — сессионный токен, выданный
     POST /api/auth после проверки initData;
  3. 'Authorization: internal <secret>'  — доверенные вызовы бота к API
     (общий секрет INTERNAL_API_TOKEN из .env);
  4. голый telegram_id из query/form — ТОЛЬКО при ALLOW_UNSAFE_AUTH=True
     (локальная разработка; по умолчанию выключен).
"""
import hmac

from fastapi import HTTPException, Request

from config import settings
from telegram_bot import validate_init_data, verify_session_token


async def resolve_user_id(request: Request, telegram_id: int | None = None) -> int:
    """
    Возвращает проверенный telegram_id или бросает HTTP 401.
    Используется и клиентскими эндпоинтами, и зависимостью get_current_admin.
    """
    auth = request.headers.get("Authorization", "")

    # 3. Доверенные вызовы бота: общий секрет из .env (сравнение в постоянном времени)
    if auth.startswith("internal "):
        if settings.INTERNAL_API_TOKEN and hmac.compare_digest(
            auth[len("internal "):], settings.INTERNAL_API_TOKEN
        ):
            if telegram_id is not None:
                return telegram_id
        raise HTTPException(status_code=401, detail="Неверный внутренний токен")

    # 1. Подписанные данные WebApp
    if auth.startswith("init "):
        try:
            user = validate_init_data(auth[len("init "):])
            return user.telegram_id
        except Exception as exc:
            raise HTTPException(status_code=401, detail=f"Неверная авторизация: {exc}") from exc

    # 2. Сессионный токен, выданный POST /api/auth
    if auth.startswith("token "):
        tg_id = verify_session_token(auth[len("token "):])
        if tg_id is None:
            raise HTTPException(status_code=401, detail="Сессия недействительна, перезайдите")
        return tg_id

    # 4. Dev-fallback: только для локальной разработки
    if settings.ALLOW_UNSAFE_AUTH and telegram_id is not None:
        return telegram_id

    raise HTTPException(status_code=401, detail="Требуется авторизация через Telegram")
