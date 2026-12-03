/**
 * TelegramOnlyScreen — заглушка, если приложение открыли НЕ через Telegram
 * (прямая ссылка Vercel в обычном браузере). Без подписанного initData
 * бэкенд не авторизует ни один запрос, поэтому показываем понятный экран
 * с ссылкой на бота. Никаких запросов к API и кнопки админки здесь нет.
 */
const BOT_URL = import.meta.env.VITE_BOT_URL ?? ''

export default function TelegramOnlyScreen() {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="text-6xl">✈️</div>
      <h1 className="text-xl font-bold">Это приложение работает только внутри Telegram</h1>
      <p className="opacity-70 text-sm leading-relaxed">
        Откройте его через нашего бота — кнопка «Запустить» в чате.
      </p>
      {BOT_URL && (
        <a
          href={BOT_URL}
          className="rounded-full bg-indigo-500 px-6 py-3 font-semibold active:scale-95 transition"
        >
          Открыть бота
        </a>
      )}
    </div>
  )
}
