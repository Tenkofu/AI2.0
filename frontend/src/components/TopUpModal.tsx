/**
 * TopUpModal.tsx — заглушка пополнения баланса.
 * В будущем здесь будет Telegram Stars / платежный провайдер.
 */
interface Props {
  onClose: () => void
}

const PACKAGES = [
  { credits: 5, price: '99 ★' },
  { credits: 20, price: '299 ★' },
  { credits: 50, price: '599 ★' },
]

// Русские формы слова «коин»: 1 коин, 2 коина, 5 коинов
function coinWord(n: number): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return 'коин'
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'коина'
  return 'коинов'
}

export default function TopUpModal({ onClose }: Props) {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/70 p-4">
      <div className="fade-up w-full max-w-xs rounded-2xl bg-[#232e3c] p-5 space-y-4">
        <h2 className="text-lg font-bold text-center">Пополнение баланса</h2>
        <p className="text-sm opacity-60 text-center">
          Оплата через Telegram Stars (скоро)
        </p>

        <div className="space-y-2">
          {PACKAGES.map((p) => (
            <button
              key={p.credits}
              disabled
              className="w-full flex justify-between rounded-xl bg-white/10 px-4 py-3 opacity-50 cursor-not-allowed"
            >
              <span>🪙 {p.credits} {coinWord(p.credits)}</span>
              <span>{p.price}</span>
            </button>
          ))}
        </div>

        <button
          onClick={onClose}
          className="w-full rounded-xl bg-indigo-500 py-3 font-bold active:scale-[0.98] transition"
        >
          Понятно
        </button>
      </div>
    </div>
  )
}
