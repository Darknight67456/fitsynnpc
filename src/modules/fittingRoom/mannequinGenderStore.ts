import { useSyncExternalStore } from 'react'
export type MannequinGender = 'female' | 'male'

// Women's or men's clothes in the fitting room's clothes list (catalog gender filter).
const GENDER_KEY = 'fitsync.mannequinGender'
const listeners = new Set<() => void>()

function read(): MannequinGender {
  try {
    return localStorage.getItem(GENDER_KEY) === 'male' ? 'male' : 'female'
  } catch {
    return 'female'
  }
}

let current: MannequinGender = read()

export function setMannequinGender(next: MannequinGender) {
  current = next
  try {
    localStorage.setItem(GENDER_KEY, next)
  } catch {
    // Storage blocked: the choice still applies for this visit.
  }
  listeners.forEach(fn => fn())
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useSelectedMannequinGender(): MannequinGender {
  return useSyncExternalStore(subscribe, () => current, () => current)
}
