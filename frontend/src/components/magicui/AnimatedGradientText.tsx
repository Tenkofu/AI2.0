/**
 * Magic UI: AnimatedGradientText — текст с переливающимся градиентом.
 * https://magicui.design/docs/components/animated-gradient-text
 * Анимация — чистый CSS (index.css, .animated-gradient-text).
 */
export default function AnimatedGradientText({
  children,
  className = '',
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span className={'animated-gradient-text ' + className}>{children}</span>
  )
}
