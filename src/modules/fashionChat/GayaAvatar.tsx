import { useState } from 'react'

export type GayaAvatarSize = 24 | 28 | 40 | 56
export type GayaAvatarStatus = 'online' | 'thinking' | 'offline'

interface GayaAvatarProps {
  size: GayaAvatarSize
  ring?: boolean
  status?: GayaAvatarStatus
  className?: string
}

const PRIMARY_SRC = '/gaya/gaya-avatar-tudung.svg'
const FALLBACK_SRC = '/gaya/gaya-avatar-tudung-64.png'

const STATUS_COLOR: Record<GayaAvatarStatus, string> = {
  online: '#2F8F5B',
  thinking: '#C98A2B',
  offline: '#9A958C',
}

/**
 * Reusable circular Gaya tudung avatar with SVG -> 64px PNG fallback,
 * optional 3px dark-pine ring (#1F2A24), and reduced-motion-safe status dot.
 */
export default function GayaAvatar({
  size,
  ring = false,
  status,
  className = '',
}: GayaAvatarProps) {
  const [src, setSrc] = useState(PRIMARY_SRC)

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
      style={{
        width: size,
        height: size,
        boxShadow: ring ? '0 0 0 3px #1F2A24' : undefined,
      }}
    >
      <img
        src={src}
        alt=''
        width={size}
        height={size}
        decoding='async'
        onError={() => {
          if (src !== FALLBACK_SRC) setSrc(FALLBACK_SRC)
        }}
        className='block h-full w-full rounded-full object-cover'
      />

      {status && (
        <span
          aria-hidden='true'
          className={`absolute bottom-0 right-0 block rounded-full border-2 border-white ${
            status === 'thinking' ? 'motion-safe:animate-pulse' : ''
          }`}
          style={{
            width: 8,
            height: 8,
            boxSizing: 'content-box',
            backgroundColor: STATUS_COLOR[status],
          }}
        />
      )}
    </span>
  )
}
