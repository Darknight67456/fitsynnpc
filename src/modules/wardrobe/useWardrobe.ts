import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { ClothingItem } from '../../types'

export function useWardrobe() {
  const [items, setItems] = useState<ClothingItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)          // change this number to reload the list

  useEffect(() => {
    let cancelled = false
    supabase
      .from('clothing_items')
      .select('*')
      .eq('status', 'owned')
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) setError(error.message)
        else setItems(data as ClothingItem[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [tick])

  const reload = useCallback(() => {
    // After a failed load, show loading again instead of the old error.
    if (error) {
      setError('')
      setLoading(true)
    }
    setTick(t => t + 1)
  }, [error])

  return { items, loading, error, reload }
}
