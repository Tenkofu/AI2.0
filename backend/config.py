"""
config.py — центральное место, где хранятся все настройки приложения.

Почему так: ни один другой файл не должен читать .env напрямую.
Здесь мы один раз создаём объект `settings`, и все модули импортируют его.
"""
from functools import lru_cache
import re

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """
    Pydantic-settings автоматически:
      1) читает файл .env,
      2) проверяет типы значений,
      3) подставляет значения по умолчанию, если переменной нет.
    Имена полей = имена переменных в .env.
    """

    # --- Секреты и ключи -----------------------------------------------
    TELEGRAM_BOT_TOKEN: str = ""          # токен бота от @BotFather
    TELEGRAM_BOT_USERNAME: str = ""       # username бота (для ссылок «Поделиться»), напр. my_ai_video_bot
    FAL_API_KEY: str = ""                 # ключ API fal.ai (устаревший, оставлен для совместимости)
    KIE_API_KEY: str = ""                 # общий ключ Kie.ai для всех шаблонов без своего api_key

    # --- Бизнес-настройки ------------------------------------------------
    STARTING_CREDITS: int = 1             # стартовый баланс нового пользователя
    ADMIN_TELEGRAM_IDS: str = ""          # Telegram ID админов через запятую

    # Имя бота без @ — для реферальных ссылок вида
    # https://t.me/<BOT_USERNAME>?start=ref_<telegram_id>
    BOT_USERNAME: str = ""

    # Бонус приглашённому/пригласившему за реферальный переход (0 = выключено)
    REFERRAL_BONUS_CREDITS: int = 0

    # Внутренний токен для доверенных вызовов бота к API
    # (заголовок 'Authorization: internal <token>'). Пустая строка = отключено.
    # Сгенерировать: python -c "import secrets; print(secrets.token_hex(32))"
    INTERNAL_API_TOKEN: str = ""

    # --- Инфраструктура ---------------------------------------------------
    CORS_ORIGINS: str = "http://localhost:5173"  # адреса фронтенда через запятую
    DATABASE_URL: str = "sqlite+aiosqlite:///./app.db"
    API_BASE_URL: str = "http://localhost:8000"  # адрес API для бота (telegram_bot.py)

    # Режим разработки: приложение открывается в обычном браузере без Telegram.
    # Запросы без initData работают под dev-пользователем — первым ID из
    # ADMIN_TELEGRAM_IDS (чтобы была доступна и админка). ВНИМАНИЕ: включать
    # только на своей машине, на проде этот флаг должен оставаться выключенным.
    DEV_AUTH_BYPASS: bool = False

    model_config = SettingsConfigDict(
        env_file=".env",       # откуда читать переменные
        env_file_encoding="utf-8",
        extra="ignore",        # не падать, если в .env есть лишние переменные
    )

    @field_validator(
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_BOT_USERNAME",
        "BOT_USERNAME",
        "INTERNAL_API_TOKEN",
        "KIE_API_KEY",
        "FAL_API_KEY",
        mode="before",
    )
    @classmethod
    def _strip_secrets(cls, value: object) -> object:
        """Срезаем случайные пробелы/переносы строк по краям значения:
        при вставке в панель Vercel рядом с токеном легко прихватить
        пробел или \\n — и HMAC-подпись initData перестанет сходиться."""
        return value.strip() if isinstance(value, str) else value

    @property
    def cors_origins_list(self) -> list[str]:
        """CORS_ORIGINS 'a,b,c' -> список. Слэши в конце отрезаются:
        браузер присылает Origin без них, и FastAPI сравнивает строки точно."""
        return [
            o.strip().rstrip("/")
            for o in self.CORS_ORIGINS.split(",")
            if o.strip()
        ]

    @property
    def admin_ids_list(self) -> list[int]:
        """'123, 456' / '123\\n456' / '123;456' -> [123, 456].

        Разделители: запятая, точка с запятой, пробелы и переносы строк —
        на случай, если при вставке в панель Vercel ID слиплись или уехали
        на новую строку. Пустые/нечисловые значения игнорируем."""
        result: list[int] = []
        for chunk in re.split(r"[,;\s]+", self.ADMIN_TELEGRAM_IDS.strip()):
            if chunk.isdigit():
                result.append(int(chunk))
        return result

    @property
    def bot_username(self) -> str:
        """Имя бота: сначала BOT_USERNAME, для совместимости — старая переменная."""
        return (self.BOT_USERNAME or self.TELEGRAM_BOT_USERNAME).replace("@", "").strip()


@lru_cache  # кэшируем: Settings создаётся только один раз за жизнь приложения
def get_settings() -> Settings:
    return Settings()


# Единый экземпляр настроек для импорта во всех модулях
settings = get_settings()
