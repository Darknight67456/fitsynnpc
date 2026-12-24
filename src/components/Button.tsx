import type { ButtonHTMLAttributes } from 'react'

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost'

const styles: Record<Variant, string> = {
  primary:
    'btn-sheen bg-brand text-white shadow-[0_8px_20px_-6px_rgba(31,46,39,0.5)] hover:bg-brand-dark hover:shadow-[0_12px_26px_-6px_rgba(31,46,39,0.6)]',
  secondary:
    'border border-ink/10 bg-white/75 backdrop-blur-md text-ink hover:bg-white hover:shadow-[0_6px_16px_-8px_rgba(25,24,22,0.2)]',
  danger: 'bg-red-600 text-white hover:bg-red-700',
  ghost: 'hover:bg-white/60',
}

export default function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      className={`rounded-full px-5 py-2 text-sm font-semibold transition-all duration-200 ease-out hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 ${styles[variant]} ${className}`}
      {...props}
    />
  )
}