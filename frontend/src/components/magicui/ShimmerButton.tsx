/**
 * Magic UI: ShimmerButton — кнопка с вращающимся бликом (conic shimmer).
 * https://magicui.design/docs/components/shimmer-button
 * Ключевые кадры — в index.css (.shimmer-button / .shimmer-button-beam).
 * Совместима с обычной кнопкой: прокидывает disabled/onClick/className.
 */
import type { ButtonHTMLAttributes } from 'react'

export default function ShimmerButton({
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={
        'shimmer-button relative overflow-hidden rounded-xl px-4 py-3 font-bold text-white ' +
        className
      }
    >
      <span className="shimmer-button-beam" aria-hidden />
      <span className="relative z-10 flex w-full items-center justify-between gap-2">
        {children}
      </span>
    </button>
  )
}
