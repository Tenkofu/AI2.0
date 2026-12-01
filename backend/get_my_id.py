"""
get_my_id.py — узнать свой числовой Telegram ID.

Как пользоваться:
  1. Открой чат со своим ботом в Telegram и отправь ему любое сообщение
     (например /start). Без этого у бота нет данных о тебе.
  2. Запусти:  python get_my_id.py
  3. Скрипт напечатает твой ID — впиши его в .env в ADMIN_TELEGRAM_IDS.
"""
import httpx

from config import settings


def main() -> None:
    if not settings.TELEGRAM_BOT_TOKEN:
        print("Ошибка: TELEGRAM_BOT_TOKEN не задан в .env")
        return

    response = httpx.get(
        f"https://api.telegram.org/bot{settings.TELEGRAM_BOT_TOKEN}/getUpdates"
    )
    data = response.json()

    if not data.get("ok"):
        print("Ошибка Telegram API:", data)
        return

    seen: set[int] = set()
    found = False
    for update in data["result"]:
        message = update.get("message") or update.get("edited_message") or {}
        chat = message.get("chat") or {}
        if chat.get("type") == "private" and chat.get("id") not in seen:
            seen.add(chat["id"])
            found = True
            username = chat.get("username") or "-"
            print(f"ID: {chat['id']}  (username: @{username}, имя: {chat.get('first_name', '')})")

    if not found:
        print("Сообщений боту не найдено. Отправь боту /start в Telegram и запусти скрипт снова.")


if __name__ == "__main__":
    main()
