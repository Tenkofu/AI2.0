/**
 * ModelFields.tsx — рендер Input-полей модели ИИ (форма как на kie.ai):
 * dropdown / сегментированные кнопки / тумблеры / числа / текст.
 * Общий для модалки создания (CreateModal) и экрана Create (CreateTab).
 */
import { haptic } from '../telegram'
import type { ModelFieldDef } from '../types'

interface Props {
  fields: ModelFieldDef[]
  /** Текущие значения полей (name -> value) */
  params: Record<string, unknown>
  /** Смена значения одного поля */
  onChange: (name: string, value: unknown) => void
}

export default function ModelFields({ fields, params, onChange }: Props) {
  function renderField(f: ModelFieldDef) {
    const value = params[f.name]
    const isSegmented = f.type === 'select' && f.ui === 'segmented'
    return (
      <div key={f.name} className="space-y-1">
        <span className="text-xs opacity-60">{f.label}</span>
        {isSegmented ? (
          <div className="flex flex-wrap gap-1.5">
            {(f.options ?? []).map((opt) => (
              <button
                key={opt}
                onClick={() => { haptic('light'); onChange(f.name, opt) }}
                className={
                  'rounded-lg px-3 py-1.5 text-sm transition ' +
                  (value === opt
                    ? 'bg-indigo-500 font-semibold'
                    : 'bg-white/10 opacity-70')
                }
              >
                {opt}
              </button>
            ))}
          </div>
        ) : f.type === 'select' ? (
          <select
            value={String(value ?? '')}
            onChange={(e) => { haptic('light'); onChange(f.name, e.target.value) }}
            className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none"
          >
            {(f.options ?? []).map((opt) => (
              <option key={opt} value={opt} className="bg-[#232e3c]">{opt}</option>
            ))}
          </select>
        ) : f.type === 'boolean' ? (
          <button
            onClick={() => { haptic('light'); onChange(f.name, !value) }}
            className={
              'flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm transition ' +
              (value ? 'bg-indigo-500/40' : 'bg-white/10 opacity-70')
            }
          >
            <span>{value ? 'Включено' : 'Выключено'}</span>
            <span
              className={
                'relative h-5 w-9 rounded-full transition ' + (value ? 'bg-indigo-400' : 'bg-white/20')
              }
            >
              <span
                className={
                  'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ' +
                  (value ? 'left-[18px]' : 'left-0.5')
                }
              />
            </span>
          </button>
        ) : f.type === 'number' ? (
          <input
            type="number"
            inputMode="numeric"
            value={value === undefined || value === null ? '' : String(value)}
            min={f.min}
            max={f.max}
            step={f.integer ? 1 : 'any'}
            placeholder={f.placeholder}
            onChange={(e) => {
              const raw = e.target.value
              if (raw === '') { onChange(f.name, undefined); return }
              const num = f.integer ? parseInt(raw, 10) : parseFloat(raw)
              onChange(f.name, Number.isNaN(num) ? undefined : num)
            }}
            className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none placeholder:opacity-40"
          />
        ) : (
          <div>
            <input
              type="text"
              value={typeof value === 'string' ? value : ''}
              maxLength={f.char_limit}
              placeholder={f.placeholder}
              onChange={(e) => onChange(f.name, e.target.value)}
              className="w-full rounded-lg bg-white/10 px-3 py-2 text-sm outline-none placeholder:opacity-40"
            />
            {f.char_limit && (
              <span className="mt-1 block text-right text-xs opacity-40">
                {String(value ?? '').length}/{f.char_limit}
              </span>
            )}
          </div>
        )}
        {f.hint && <span className="block text-xs leading-snug opacity-50">{f.hint}</span>}
      </div>
    )
  }

  return <>{fields.map(renderField)}</>
}
