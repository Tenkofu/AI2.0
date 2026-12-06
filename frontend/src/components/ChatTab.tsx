/**
 * ChatTab.tsx — вкладка «Чат» внутри Create:
 *   - верх: активная модель (название + описание), переключатель режимов
 *     «Собеседник» / «Психолог» (у каждого своя история диалога);
 *   - лента сообщений: реплики пользователя справа, ответы модели слева,
 *     под каждым ответом — сколько коинов списано за него;
 *   - диалоги хранятся на сервере 14 дней (затем автоудаление) и переживают
 *     перезапуск Mini App; localStorage — мгновенный кэш до ответа сервера;
 *   - поле ввода + кнопка отправки; ответ приходит синхронно (POST /api/chat);
 *   - стоимость по токенам: бэкенд списывает фактический credits_consumed
 *     Kie.ai (округление вверх, минимум 1 коин) и возвращает новый баланс.
 */
import { useEffect, useRef, useState } from 'react'
import { clearChatHistory, fetchChatHistory, fetchChatModels, sendChat } from '../api'
import { haptic } from '../telegram'
import type { ChatHistoryMessage, ChatModel, ChatTurn } from '../types'

interface Props {
  credits: number
  /** После списания коинов — обновить баланс в App */
  onBalanceSpent: () => void
  /** Всплывающее уведомление на уровне приложения */
  notify: (message: string) => void
}

type ChatMode = 'default' | 'psychologist'

/** История одного режима: реплики + стоимость ответов */
interface DialogState {
  turns: ChatTurn[]
  costs: Record<number, number> // индекс ответа -> коины
}

const EMPTY_DIALOG: DialogState = { turns: [], costs: {} }

/** Диалоги сохраняются в localStorage — мгновенный кэш, сервер хранит 14 дней */
const STORAGE_KEY = 'chat-history-v1'
const MAX_HEIGHT_PX = 120

/** Реплики сервера -> состояние диалога (стоимость — у ответов модели) */
function dialogFromServer(messages: ChatHistoryMessage[]): DialogState {
  const turns: ChatTurn[] = []
  const costs: Record<number, number> = {}
  for (const m of messages) {
    const i = turns.length
    turns.push({ role: m.role, text: m.text })
    if (m.role === 'assistant' && m.credits_used > 0) costs[i] = m.credits_used
  }
  return { turns, costs }
}

function loadState(): { mode: ChatMode; dialogs: Record<ChatMode, DialogState> } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as {
        mode?: ChatMode
        dialogs?: Partial<Record<ChatMode, DialogState>>
      }
      if (parsed.dialogs) {
        return {
          mode: parsed.mode === 'psychologist' ? 'psychologist' : 'default',
          dialogs: {
            default: parsed.dialogs.default ?? EMPTY_DIALOG,
            psychologist: parsed.dialogs.psychologist ?? EMPTY_DIALOG,
          },
        }
      }
    }
  } catch {
    // Повреждённый localStorage — начинаем с чистых диалогов
  }
  return { mode: 'default', dialogs: { default: EMPTY_DIALOG, psychologist: EMPTY_DIALOG } }
}

export default function ChatTab({ credits, onBalanceSpent, notify }: Props) {
  const [model, setModel] = useState<ChatModel | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const initial = useRef(loadState())
  /** Режим: 'default' — обычный ассистент, 'psychologist' — «Собеседник/Психолог» */
  const [mode, setMode] = useState<ChatMode>(initial.current.mode)
  /** У каждого режима своя история — переключение её не теряет */
  const [dialogs, setDialogs] = useState<Record<ChatMode, DialogState>>(initial.current.dialogs)
  const dialog = dialogs[mode]
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  /** Пользователь уже действовал в этой сессии — серверную историю не подмешиваем */
  const activityRef = useRef(false)

  useEffect(() => {
    fetchChatModels()
      .then((list) => setModel(list[0] ?? null))
      .catch((e) => setLoadError(e instanceof Error ? e.message : 'Ошибка загрузки'))
    // Подтягиваем историю с сервера (хранилище на 14 дней). Если пользователь
    // уже отправил сообщение или очистил диалог — не перезаписываем его действия.
    fetchChatHistory()
      .then((history) => {
        if (activityRef.current) return
        setDialogs((prev) => ({
          default:
            history.default.length > 0 ? dialogFromServer(history.default) : prev.default,
          psychologist:
            history.psychologist.length > 0
              ? dialogFromServer(history.psychologist)
              : prev.psychologist,
        }))
      })
      .catch(() => {
        // Сервер недоступен — остаёмся на localStorage-кэше
      })
  }, [])

  // Сохраняем диалоги при каждом изменении
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, dialogs }))
    } catch {
      // localStorage мог быть переполнен — история просто не сохранится
    }
  }, [mode, dialogs])

  // Автопрокрутка к последнему сообщению
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [dialog.turns, sending])

  const canSend =
    !!model && !sending && input.trim().length > 0 && credits >= 1

  /** Смена режима: просто переключаемся — у каждого режима своя сохранённая история */
  function switchMode(next: ChatMode) {
    if (mode === next) return
    haptic('light')
    setMode(next)
  }

  /** Очистить диалог текущего режима: на сервере и локально */
  function clearDialog() {
    haptic('light')
    activityRef.current = true
    setDialogs((prev) => ({ ...prev, [mode]: EMPTY_DIALOG }))
    clearChatHistory(mode).catch(() => {
      // Не блокируем UI: локально диалог уже очищен, сервер почистим позже
    })
  }

  /** Авторазмер textarea: растёт по содержимому до ~5 строк */
  function autoResize(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value)
    const el = e.target
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`
  }

  async function submit() {
    if (!model || !canSend) return
    const text = input.trim()
    const history = [...dialog.turns, { role: 'user' as const, text }]
    activityRef.current = true
    setDialogs((prev) => ({ ...prev, [mode]: { ...prev[mode], turns: history } }))
    setInput('')
    if (inputRef.current) inputRef.current.style.height = 'auto'
    setSending(true)
    try {
      const res = await sendChat(model.model_id, history, mode)
      haptic('success')
      setDialogs((prev) => ({
        ...prev,
        [mode]: {
          turns: [...history, { role: 'assistant', text: res.text }],
          costs: { ...prev[mode].costs, [history.length]: res.credits_used },
        },
      }))
      onBalanceSpent()
    } catch (e) {
      // Реплика не сохранена на сервере — убираем её из ленты и возвращаем
      // в поле ввода, чтобы исправить и отправить заново без дублей.
      setDialogs((prev) => ({
        ...prev,
        [mode]: {
          ...prev[mode],
          turns: prev[mode].turns.slice(0, -1),
        },
      }))
      setInput(text)
      if (inputRef.current) {
        const el = inputRef.current
        el.style.height = 'auto'
        el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`
      }
      notify(e instanceof Error ? e.message : 'Неизвестная ошибка')
      haptic('error')
    } finally {
      setSending(false)
    }
  }

  if (loadError) {
    return <p className="pt-6 text-sm text-red-400">{loadError}</p>
  }

  if (!model) {
    return (
      <div className="pt-8 flex justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-indigo-400 animate-spin" />
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* Активная модель */}
      <div className="rounded-xl bg-white/5 p-3">
        <p className="text-[10px] font-semibold uppercase tracking-wide opacity-50">
          Активная модель
        </p>
        <p className="font-semibold text-sm">{model.name}</p>
        <p className="mt-0.5 text-[11px] leading-snug opacity-50">{model.description}</p>
        <p className="mt-1.5 text-[11px] leading-snug opacity-60">
          Одно сообщение — примерно 1–2 коина. Точная стоимость видна под каждым ответом.
        </p>
      </div>

      {/* Режим диалога: обычный чат или «Собеседник/Психолог» */}
      <div className="flex rounded-xl bg-white/5 p-1">
        {([
          ['default', 'Собеседник'],
          ['psychologist', 'Психолог'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => switchMode(key)}
            className={
              'flex-1 rounded-lg py-2 text-sm font-semibold transition ' +
              (mode === key ? 'bg-indigo-500' : 'opacity-60')
            }
          >
            {label}
          </button>
        ))}
      </div>

      {/* Дисклеймер режима «Психолог»: показываем, пока диалог не начат */}
      {mode === 'psychologist' && dialog.turns.length === 0 && (
        <div className="rounded-xl bg-amber-400/10 p-3 text-[11px] leading-snug text-amber-200/90">
          <p className="font-semibold">Режим «Собеседник / Психолог»</p>
          <p className="mt-1">
            Этот режим настроен для бережного диалога и помощи в разборе ваших мыслей и эмоций.
            Пожалуйста, помните: отвечает нейросеть, а не живой специалист. Ответы ИИ носят
            информационный характер и не являются медицинской или психологической помощью.
            При тяжёлых состояниях обратитесь к квалифицированному врачу или на горячую линию
            психологической помощи (в РФ — единый номер 112).
          </p>
        </div>
      )}

      {/* Лента сообщений */}
      {dialog.turns.length > 0 && (
        <div className="space-y-2">
          <button
            onClick={clearDialog}
            className="mx-auto block rounded-lg bg-white/5 px-3 py-1 text-[11px] opacity-50 active:scale-95 transition"
          >
            Очистить диалог
          </button>
          {dialog.turns.map((t, i) =>
            t.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-500 px-3 py-2 text-sm">
                  {t.text}
                </p>
              </div>
            ) : (
              <div key={i} className="flex flex-col items-start gap-0.5">
                <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-bl-sm bg-white/10 px-3 py-2 text-sm">
                  {t.text}
                </p>
                {dialog.costs[i] !== undefined && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-200/80">
                    🪙 <span className="font-semibold text-amber-200">{dialog.costs[i]}</span> за ответ
                  </span>
                )}
              </div>
            ),
          )}
        </div>
      )}

      {dialog.turns.length === 0 && (
        <p className="rounded-xl bg-white/5 p-3 text-sm opacity-60">
          Задайте вопрос — модель ответит здесь. Диалог помнит контекст: можно уточнять.
        </p>
      )}

      {sending && (
        <div className="flex justify-start">
          <div className="rounded-2xl rounded-bl-sm bg-white/10 px-4 py-3">
            <div className="flex gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-white/60 animate-bounce" />
              <span className="w-1.5 h-1.5 rounded-full bg-white/60 animate-bounce [animation-delay:0.15s]" />
              <span className="w-1.5 h-1.5 rounded-full bg-white/60 animate-bounce [animation-delay:0.3s]" />
            </div>
          </div>
        </div>
      )}

      {credits < 1 && (
        <p className="text-sm text-amber-400">
          Недостаточно коинов для чата — пополните баланс.
        </p>
      )}

      <div ref={bottomRef} />

      {/* Поле ввода */}
      <div className="flex items-end gap-2">
        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          maxLength={4000}
          onChange={autoResize}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
          placeholder="Сообщение..."
          className="flex-1 resize-none rounded-xl bg-white/10 px-3 py-2.5 text-sm outline-none"
        />
        <button
          disabled={!canSend}
          onClick={submit}
          className={
            'shrink-0 rounded-xl bg-indigo-500 px-4 py-2.5 text-sm font-bold transition active:scale-95 ' +
            (canSend ? '' : 'opacity-40 cursor-not-allowed')
          }
        >
          {sending ? '...' : 'Отправить'}
        </button>
      </div>
    </div>
  )
}
