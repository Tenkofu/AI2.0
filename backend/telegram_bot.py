"""
telegram_bot.py — Telegram-бот: уведомления и минимальный long-polling.

Валидация initData из WebApp (подпись HMAC-SHA256 по токену бота) живет
в auth.py — это часть авторизации API, а не логика бота.
"""
import logging

from config import settings

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Отправка готового видео пользователю (Telegram Bot API, метод sendVideo)
# ---------------------------------------------------------------------------

TELEGRAM_API_URL = "https://api.telegram.org"


async def send_video_to_user(
    telegram_id: int,
    video_url: str,
    caption: str = "Ваше видео готово!",
    generation_id: int | None = None,
    media_type: str = "video",
) -> bool:
    """
    Отправляет готовый ролик или картинку в личные сообщения пользователю.

    К сообщению прикрепляется InlineKeyboardMarkup:
      - «Поделиться с другом» — t.me/share/url с текстом и ссылкой на бота;
      - кнопки быстрой оценки (callback rate:<generation_id>:<1..5>), а также
        «Оценить в приложении» (открывает Mini App для оценки 0..10).

    Использует простые HTTP-вызовы Bot API (aiogram не обязателен):
      media_type == 'image' -> sendPhoto, иначе sendVideo.
    Telegram умеет отправлять медиа по URL: передаём ссылку как есть.

    Args:
        telegram_id:   ID чата с пользователем (совпадает с его telegram_id).
        video_url:     публичная ссылка на mp4-файл или картинку.
        caption:       подпись под медиа.
        generation_id: ID генерации — нужен для кнопок оценки.
        media_type:    'video' (по умолчанию) или 'image'.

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
        method = "sendPhoto" if media_type == "image" else "sendVideo"
        media_field = "photo" if media_type == "image" else "video"
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(
                f"{TELEGRAM_API_URL}/bot{settings.TELEGRAM_BOT_TOKEN}/{method}",
                json={
                    "chat_id": telegram_id,
                    media_field: video_url,  # Telegram скачает медиа по ссылке сам
                    "caption": caption,
                    "reply_markup": keyboard,
                },
            )
            data = response.json()
            if not data.get("ok"):
                # Частая причина: пользователь не нажал Start у бота —
                # бот не может писать первым.
                logger.error("%s отклонён Telegram: %s", method, data)
                return False
            return True
    except Exception:
        logger.exception("Ошибка при отправке медиа в Telegram")
        return False


# ---------------------------------------------------------------------------
# aiogram-бот (опционально, запускается отдельным процессом: python telegram_bot.py)
# ---------------------------------------------------------------------------

def internal_headers() -> dict[str, str]:
    """
    Заголовок авторизации для вызовов API бэкенда ботом: бот узнаёт
    telegram_id из Telegram (подделка невозможна), а API проверяет общий
    секрет INTERNAL_API_TOKEN из .env (см. auth.get_current_user_or_bot).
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
