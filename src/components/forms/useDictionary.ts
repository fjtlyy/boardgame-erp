'use client'

import { useEffect, useState } from 'react'

export type DictionaryEntry = { value: string; label: string | null; usageCount: number }

const cache = new Map<string, Promise<DictionaryEntry[]>>()

async function fetchGroup(groupKey: string): Promise<DictionaryEntry[]> {
  const res = await fetch(`/api/dictionary?group=${encodeURIComponent(groupKey)}`, {
    cache: 'no-store',
  })
  if (!res.ok) return []
  const data = (await res.json()) as { ok: boolean; items?: DictionaryEntry[] }
  return data.items ?? []
}

export function useDictionary(groupKey: string | undefined) {
  const [items, setItems] = useState<DictionaryEntry[]>([])

  useEffect(() => {
    if (!groupKey) return
    let alive = true
    let p = cache.get(groupKey)
    if (!p) {
      p = fetchGroup(groupKey)
      cache.set(groupKey, p)
    }
    p.then((data) => {
      if (alive) setItems(data)
    })
    return () => {
      alive = false
    }
  }, [groupKey])

  return items
}

/** 让某个 group 失效（提交后调用，让下一次拉取拿到新值） */
export function invalidateDictionary(groupKey: string) {
  cache.delete(groupKey)
}
