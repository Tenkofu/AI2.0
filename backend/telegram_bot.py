"""
telegram_bot.py — всё, что связано с Telegram.

Две задачи:
  1. Валидация initData из WebApp (подпись HMAC-SHA256 по токену бота).
  2. Заготовка aiogram-бота (для уведомлений; запускается отдельно, не мешает API).

Валидация initData по официальной документации:
  https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
"""
import hashlib
import hmac
import json
import logging
from dataclasses import dataclass
from urllib.parse import parse_qsl

from config import settings

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Валидация initData
# ---------------------------------------------------------------------------


@dataclass
class InitDataUser:
    """Распарованные данные пользователя из initData."""
    telegram_id: int
    username: str | None
    first_name: str | None
    auth_date: int  # unix-время авторизации (для проверки свежести)


class InitDataError(Exception):
    """initData не прошёл проверку: неверная подпись или устарел."""


def _parse_init_data(init_data: str) -> dict[str, str]:
    """
    initData — это urlencoded-строка вида 'key=value&key=value'. Парсим в dict.

    Значения обязательно URL-декодируются: Telegram подписывает именно
    ДЕКОДИРОВАННЫЕ значения — в официальном примере data-check-string поле
    user выглядит как {"id":279058397,"first_name":"Vladislav"}, а не как
    %7B%22id%22...%7D.
    """
    return dict(parse_qsl(init_data, keep_blank_values=True))


def validate_init_data(init_data: str, max_age_seconds: int = 24 * 3600) -> InitDataUser:
    """
    Проверяет подпись initData и возвращает данные пользователя.

    Алгоритм (из документации Telegram):
      1. secret_key = HMAC-SHA256(key="WebAppData", msg=bot_token)
      2. Из строки initData убрать параметр hash, отсортировать остальные
         по алфавиту и склеить обратно через '\\n'.
      3. expected_hash = HMAC-SHA256(key=secret_key, msg=склеенная_строка)
      4. Сравнить с присланным hash (сравнение в постоянном времени!).
    """
    if not settings.TELEGRAM_BOT_TOKEN:
        raise InitDataError("TELEGRAM_BOT_TOKEN не задан в .env")

    pairs = _parse_init_data(init_data)
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise InitDataError("В initData отсутствует hash")

    # 1. Вычисляем секретный ключ из токена бота
    secret_key = hmac.new(
        key=b"WebAppData",
        msg=settings.TELEGRAM_BOT_TOKEN.encode(),
        digestmod=hashlib.sha256,
    ).digest()

    # 2. Сортируем оставшиеся пары и склеиваем
    data_check_string = "\n".join(
        f"{k}={v}" for k, v in sorted(pairs.items())
    )

    # 3-4. Считываем ожидаемый hash и сравниваем безопасно
    expected_hash = hmac.new(
        key=secret_key,
        msg=data_check_string.encode(),
        digestmod=hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_hash, received_hash):
        raise InitDataError("Неверная подпись initData")

    # Проверяем свежесть: защита от повторного использования старых данных
    auth_date = int(pairs.get("auth_date", "0"))
    import time
    if time.time() - auth_date > max_age_seconds:
        raise InitDataError("initData устарел, обновите Mini App")

    # user внутри initData — это JSON-строка
    user_json = json.loads(pairs.get("user", "{}"))
    return InitDataUser(
        telegram_id=int(user_json["id"]),
        username=user_json.get("username"),
        first_name=user_json.get("first_name"),
        auth_date=auth_date,
    )


# ---------------------------------------------------------------------------
# Сессионные токены (упрощённая альтернатива JWT)
# ---------------------------------------------------------------------------

import base64


def create_session_token(telegram_id: int) -> str:
    """
    Создаёт токен вида '<telegram_id>.<подпись>'.

    Мы НЕ храним сессии в БД: токен подписан секретом из .env,
    поэтому подделать его без SESSION_SECRET невозможно.
    Для продакшена лучше взять библиотеку PyJWT — схема та же.
    """
    import time
    expires = int(time.time()) + 30 * 24 * 3600  # живёт 30 дней
    payload = f"{telegram_id}.{expires}"
    signature = hmac.new(
        key=settings.SESSION_SECRET.encode(),
        msg=payload.encode(),
        digestmod=hashlib.sha256,
    ).hexdigest()
    raw = f"{payload}.{signature}"
    return base64.urlsafe_b64encode(raw.encode()).decode()


def verify_session_token(token: str) -> int | None:
    """Возвращает telegram_id, если токен валиден и не просрочен, иначе None."""
    try:
        raw = base64.urlsafe_b64decode(token.encode()).decode()
        telegram_id_str, expires_str, signature = raw.split(".")
        payload = f"{telegram_id_str}.{expires_str}"
        expected = hmac.new(
            key=settings.SESSION_SECRET.encode(),
            msg=payload.encode(),
            digestmod=hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected, signature):
            return None
        import time
        if time.time() > int(expires_str):
            return None
        return int(telegram_id_str)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Отправка готового видео пользователю (Telegram Bot API, метод sendVideo)
# ---------------------------------------------------------------------------

TELEGRAM_API_URL = "https://api.telegram.org"


async def send_video_to_user(
    telegram_id: int,
    video_url: str,
    caption: str = "Ваше видео готово!",
    generation_id: int | None = None,
) -> bool:
    """
    Отправляет готовый ролик в личные сообщения пользователю.

    К сообщению прикрепляется InlineKeyboardMarkup:
      - «Поделиться с другом» — t.me/share/url с текстом и ссылкой на бота;
      - кнопки быстрой оценки (callback rate:<generation_id>:<1..5>), а также
        «Оценить в приложении» (открывает Mini App для оценки 0..10).

    Использует простой HTTP-вызов метода sendVideo (aiogram не обязателен).
    Telegram умеет отправлять видео по URL: передаём ссылку в параметре 'video'.

    Args:
        telegram_id:   ID чата с пользователем (совпадает с его telegram_id).
        video_url:     публичная ссылка на mp4-файл.
        caption:       подпись под видео.
        generation_id: ID генерации — нужен для кнопок оценки.

    Returns:
        True, если Telegram принял сообщение; False при любой ошибке
        (ошибку логируем, но не роняем фоновую задачу).
    """
    import httpx  # локальный импорт, чтобы файл можно было читать без зависимостей

    if not settings.TELEGRAM_BOT_TOKEN:
        logger.warning("TELEGRAM_BOT_TOKEN не задан — видео не отправлено")
        return False

    # Inline-клавиатура: поделиться (персональная ref-ссылка) + быстрая оценка
    bot_username = settings.bot_username
    ref_link = f"https://t.me/{bot_username}?start=ref_{telegram_id}"
    share_url = (
        "https://t.me/share/url?url=" + ref_link
        + "&text=%D0%A1%D0%BC%D0%BE%D1%82%D1%80%D0%B8%2C%20%D0%BA%D0%B0%D0%BA%D0%BE%D0%B5%20"
        "%D0%B2%D0%B8%D0%B4%D0%B5%D0%BE%20%D1%8F%20%D1%81%D0%B4%D0%B5%D0%BB%D0%B0%D0%BB%20"
        "%D1%87%D0%B5%D1%80%D0%B5%D0%B7%20%D0%98%D0%98%21"  # «Смотри, какое видео я сделал через ИИ!»
    )
    keyboard: dict = {
        "inline_keyboard": [
            [{"text": "Поделиться с другом", "url": share_url}],
            [{"text": "Оценить в приложении", "url": f"https://t.me/{bot_username}"}],
        ]
    }
    if generation_id is not None:
        # Ряд быстрых оценок 1..5: обработка callback_query — в run_bot()
        keyboard["inline_keyboard"].insert(
            1,
            [
                {"text": str(score), "callback_data": f"rate:{generation_id}:{score}"}
                for score in range(1, 6)
            ],
        )

    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(
                f"{TELEGRAM_API_URL}/bot{settings.TELEGRAM_BOT_TOKEN}/sendVideo",
                json={
                    "chat_id": telegram_id,
                    "video": video_url,   # Telegram скачает видео по ссылке сам
                    "caption": caption,
                    "reply_markup": keyboard,
                },
            )
            data = response.json()
            if not data.get("ok"):
                # Частая причина: пользователь не нажал Start у бота —
                # бот не может писать первым.
                logger.error("sendVideo отклонён Telegram: %s", data)
                return False
            return True
    except Exception:
        logger.exception("Ошибка при отправке видео в Telegram")
        return False


# ---------------------------------------------------------------------------
# aiogram-бот (опционально, запускается отдельным процессом: python telegram_bot.py)
# ---------------------------------------------------------------------------

def internal_headers() -> dict[str, str]:
    """
    Заголовок авторизации для вызовов API бэкенда ботом: бот узнаёт
    telegram_id из Telegram (подделка невозможна), а API проверяет общий
    секрет INTERNAL_API_TOKEN из .env (см. auth.resolve_user_id).
    """
    return {"Authorization": f"internal {settings.INTERNAL_API_TOKEN}"}


def run_bot() -> None:
    """
    Минимальный бот: /start — приветствие и ссылка на Mini App.
    Отсюда же удобно слать уведомления «видео готово».

    Чтобы запускать уведомления из API, создайте Bot instance:
        from aiogram import Bot
        bot = Bot(settings.TELEGRAM_BOT_TOKEN)
        await bot.send_message(chat_id, "Ваше видео готово!")
    """
    import asyncio
    import logging

    from aiogram import Bot, Dispatcher, F
    from aiogram.filters import CommandObject, CommandStart
    from aiogram.types import Message

    logging.basicConfig(level=logging.INFO)

    async def _main() -> None:
        bot = Bot(token=settings.TELEGRAM_BOT_TOKEN)
        dp = Dispatcher()

        @dp.message(CommandStart())
        async def start_handler(message: Message, command: CommandObject | None = None) -> None:
            # Deep link вида /start ref_<telegram_id>: регистрируем реферальный
            # переход через API бэкенда (вся логика и проверки — там).
            ref_id: int | None = None
            if command and command.args and command.args.startswith("ref_"):
                tail = command.args[4:]
                if tail.isdigit():
                    ref_id = int(tail)
            try:
                params = f"telegram_id={message.from_user.id}"
                if ref_id is not None:
                    params += f"&ref={ref_id}"
                async with httpx.AsyncClient(timeout=10) as http:
                    await http.get(
                        f"{settings.API_BASE_URL}/api/me?{params}",
                        headers=internal_headers(),
                    )
            except Exception:
                logger.exception("Не удалось зарегистрировать пользователя через API")

            await message.answer(
                "Привет! Открой Mini App, чтобы создать видео с твоим фото.\n"
                "Кнопка запуска приложения настраивается в @BotFather "
                "(Bot Settings -> Menu Button)."
            )

        # Заготовка: ловим любые текстовые сообщения
        @dp.message(F.text)
        async def echo_handler(message: Message) -> None:
            await message.answer("Открой Mini App через кнопку меню, чтобы начать!")

        # Обработка быстрых оценок с кнопок под готовым видео:
        # callback_data имеет вид 'rate:<generation_id>:<score 1..5>'.
        # Оценку записываем через API бэкенда (там вся валидация).
        @dp.callback_query(F.data.startswith("rate:"))
        async def rate_handler(callback) -> None:
            import httpx

            _, gen_id, score = callback.data.split(":")
            try:
                async with httpx.AsyncClient(timeout=10) as http:
                    resp = await http.post(
                        f"{settings.API_BASE_URL}/api/generations/{gen_id}/rate"
                        f"?telegram_id={callback.from_user.id}",
                        headers=internal_headers(),
                        json={"rating": int(score)},
                    )
                if resp.status_code == 200:
                    await callback.answer("Спасибо за оценку!")
                else:
                    detail = resp.json().get("detail", "Не удалось сохранить оценку")
                    await callback.answer(detail, show_alert=True)
            except Exception:
                logger.exception("Ошибка записи оценки из бота")
                await callback.answer("Ошибка, попробуйте позже", show_alert=True)

        await dp.start_polling(bot)

    asyncio.run(_main())


if __name__ == "__main__":
    run_bot()
