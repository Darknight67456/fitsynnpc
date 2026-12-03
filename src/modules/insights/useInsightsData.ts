import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { WearRow, InsightItemRow } from '../../lib/insightsApi'

// Pieces you are thinking of buying (status = 'considering').
export function useCandidates() {
  const [candidates, setCandidates] = useState<InsightItemRow[]>([])
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    supabase.from('clothing_items').select('*').eq('status', 'considering').order('created_at', { ascending: false })
      .then(({ data }) => {
        if (cancelled) return
        setCandidates((data ?? []) as InsightItemRow[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [tick])

  const reload = useCallback(() => setTick(t => t + 1), [])
  return { candidates, loading, reload }
}

// The dated wear log for the last 400 days (Module 1's "I wore this" entries).
export function useWearRows() {
  const [wears, setWears] = useState<WearRow[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const since = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10)
    supabase.from('wear_log').select('item_id, worn_on').gte('worn_on', since).limit(5000)
      .then(({ data }) => {
        if (cancelled) return
        setWears((data ?? []) as WearRow[])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  return { wears, loading }
}
