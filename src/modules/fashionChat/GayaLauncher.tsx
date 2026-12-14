import { useEffect, useRef } from 'react'
import GayaAvatar from './GayaAvatar'
import { GAYA_STRINGS, type GayaUiLang } from './gayaStrings'

interface GayaLauncherProps {
  open: boolean
  onOpen: () => void
  hasSuggestionBadge: boolean
  lang: GayaUiLang
}

/** Floating Gaya button: hides while the drawer is open, takes focus back on close, opens with `G`. */
export default function GayaLauncher({
  open,
  onOpen,
  hasSuggestionBadge,
  lang,
}: GayaLauncherProps) {
  const t = GAYA_STRINGS[lang]
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const wasOpenRef = useRef(open)

  useEffect(() => {
    if (wasOpenRef.current && !open) {
      btnRef.current?.focus()
    }
    wasOpenRef.current = open
  }, [open])

  // `G` opens Gaya, except while the user is typing in a field.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (open) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key.toLowerCase() !== 'g') return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      onOpen()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpen])

  if (open) return null

  return (
    <div
      className='group fixed right-6 z-30 flex items-center gap-2.5'
      style={{ bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))' }}
    >
      <span
        aria-hidden='true'
        className='pointer-events-none hidden select-none rounded-md border border-[var(--studio-hairline)] bg-[var(--studio-paper)] px-2.5 py-1 text-xs font-semibold text-[var(--studio-ink)] opacity-0 transition-opacity duration-150 md:inline-block md:group-hover:opacity-100 md:group-focus-within:opacity-100'
      >
        {t.launcherLabel}
      </span>

      <button
        ref={btnRef}
        id='studio-gaya-launcher'
        type='button'
        onClick={onOpen}
        aria-label={t.launcherAria}
        title={hasSuggestionBadge ? t.launcherBadgeTitle : `${t.launcherAria} (G)`}
        className='relative inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-full p-0 transition-transform duration-150 motion-safe:hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1F2A24]'
      >
        <GayaAvatar size={56} ring />

        {hasSuggestionBadge && (
          <span
            className='absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#2F8F5B]'
            aria-label={t.launcherBadgeTitle}
          />
        )}
      </button>
    </div>
  )
}
