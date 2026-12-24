import { Outlet } from 'react-router-dom'
import Navbar from './Navbar'

export default function Layout() {
  return (
    <>
      <div className='ambient-orbs' aria-hidden='true'>
        <div className='ambient-orb-peach' />
        <div className='ambient-orb-mist' />
        <div className='ambient-orb-sand' />
      </div>
      <Navbar />
      <main className='mx-auto max-w-6xl px-4 py-6 sm:px-6'>
        <Outlet />
      </main>
    </>
  )
}