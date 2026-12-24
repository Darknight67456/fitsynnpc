import type { HTMLAttributes } from 'react'

export default function Card({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`glass-card p-5 sm:p-6 ${className}`} {...props} />
  )
}