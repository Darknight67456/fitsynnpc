import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import Button from './Button'
import BrandLogo from './BrandLogo'

const LINKS = [
  { to: '/', label: 'Wardrobe' },
  { to: '/catalog', label: 'Catalog' },
  { to: '/outfits', label: 'Outfits' },
  { to: '/stylist', label: 'Stylist' },
  { to: '/colors', label: 'Colors' },
  { to: '/insights', label: 'Insights' },
  { to: '/visualizer', label: 'Try-on' },
  { to: '/size', label: 'Size' },
]

export default function Navbar() {
  const [open, setOpen] = useState(false)
  const link = ({ isActive }: { isActive: boolean }) =>
    `rounded-full px-3.5 py-1.5 text-sm font-medium transition-all duration-200 hover:-translate-y-0.5 ${
      isActive
        ? 'nav-pill-active bg-brand text-white shadow-[0_6px_16px_-4px_rgba(31,46,39,0.5)]'
        : 'text-ink/80 hover:bg-white/75 hover:text-ink'
    }`

  return (
    <header className='sticky top-3 z-20 mx-auto max-w-6xl px-4 sm:px-6'>
      <div className='relative flex items-center justify-between rounded-full border border-white/75 bg-white/65 px-4 py-2 shadow-[0_8px_32px_-12px_rgba(25,24,22,0.12)] backdrop-blur-xl'>
        <BrandLogo className='h-9 w-9 rounded-full' />
        <button
          className='rounded-full border border-ink/15 bg-white/75 px-3.5 py-1.5 text-sm font-medium text-ink transition hover:bg-white md:hidden'
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls='main-nav'
        >
          {open ? 'Close' : 'Menu'}
        </button>
        <nav
          id='main-nav'
          aria-label='Main'
          className={`${
            open ? 'flex' : 'hidden'
          } absolute left-0 right-0 top-[calc(100%+0.5rem)] flex-col gap-1 rounded-3xl border border-white/75 bg-white/90 p-3 shadow-[0_12px_32px_-12px_rgba(25,24,22,0.15)] backdrop-blur-xl md:static md:flex md:w-auto md:flex-row md:items-center md:gap-1 md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none`}
        >
          {LINKS.map(l => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.to === '/'}
              className={link}
              onClick={() => setOpen(false)}
            >
              {l.label}
            </NavLink>
          ))}
          <div className='mt-2 md:ml-2 md:mt-0'>
            <Button variant='secondary' onClick={() => supabase.auth.signOut()}>
              Log out
            </Button>
          </div>
        </nav>
      </div>
    </header>
  )
}