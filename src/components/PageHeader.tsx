import type { ReactNode } from 'react'

export default function PageHeader({ title, subtitle, children }: {
  title: string
  subtitle?: string
  children?: ReactNode
}) {
  return (
    <div
      className='mb-6 flex flex-wrap items-end justify-between gap-3'
      style={{ animation: 'fade-up 0.35s cubic-bezier(0.22, 1, 0.36, 1) both' }}
    >
      <div>
        <h1 className='text-2xl font-bold tracking-tight text-ink sm:text-3xl'>{title}</h1>
        {subtitle && <p className='mt-1 text-sm text-muted'>{subtitle}</p>}
      </div>
      {children && <div className='flex flex-wrap items-center gap-2'>{children}</div>}
    </div>
  )
}