import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'

const base =
  'w-full rounded-2xl border border-ink/10 bg-white/75 px-3.5 py-2.5 text-sm text-ink backdrop-blur-sm transition placeholder:text-muted/70 focus:border-brand/40 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand/15'

export function Input({ label, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & { label?: ReactNode }) {
  return (
    <label className='block text-sm'>
      {label && <span className='mb-1.5 block font-medium text-ink/90'>{label}</span>}
      <input className={`${base} ${className}`} {...props} />
    </label>
  )
}

export function Select({ label, className = '', children, ...props }:
  SelectHTMLAttributes<HTMLSelectElement> & { label?: ReactNode; children: ReactNode }) {
  return (
    <label className='block text-sm'>
      {label && <span className='mb-1.5 block font-medium text-ink/90'>{label}</span>}
      <select className={`${base} ${className}`} {...props}>{children}</select>
    </label>
  )
}