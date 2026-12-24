import type { ReactNode } from 'react'

export default function Modal({ open, title, onClose, children }: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
}) {
  if (!open) return null
  return (
    <div
      className='fixed inset-0 z-50 flex items-center justify-center bg-ink/25 p-4 backdrop-blur-sm transition-opacity'
      onClick={onClose}
    >
      <div
        className='w-full max-w-md rounded-3xl border border-white/80 bg-white/85 p-6 shadow-[0_24px_60px_-15px_rgba(31,46,39,0.22)] backdrop-blur-xl'
        style={{ animation: 'fade-up 0.28s cubic-bezier(0.22, 1, 0.36, 1) both' }}
        onClick={e => e.stopPropagation()}
      >
        <div className='mb-4 flex items-center justify-between'>
          <h2 className='text-lg font-bold tracking-tight text-ink'>{title}</h2>
          <button
            className='flex h-8 w-8 items-center justify-center rounded-full text-muted transition hover:bg-ink/5 hover:text-ink'
            onClick={onClose}
            aria-label='Close'
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}