/**
 * Magic UI: BlurFade — плавное появление (blur + сдвиг вверх) при входе
 * в вьюпорт. https://magicui.design/docs/components/blur-fade
 * Анимируется один раз (once), чтобы не дёргать список при скролле.
 */
import { motion } from 'motion/react'

export default function BlurFade({
  children,
  delay = 0,
  className = '',
}: {
  children: React.ReactNode
  /** Задержка, сек — для каскада карточек */
  delay?: number
  className?: string
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12, filter: 'blur(6px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, margin: '-40px' }}
      transition={{ delay, duration: 0.5, ease: 'easeOut' }}
      className={className}
    >
      {children}
    </motion.div>
  )
}
