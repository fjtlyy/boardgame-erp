'use client'

import { useId, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function TagInput({
  value,
  onChange,
  placeholder = '回车 / 逗号 添加',
  suggestions,
  className,
}: {
  value: string[]
  onChange: (next: string[]) => void
  placeholder?: string
  suggestions?: string[]
  className?: string
}) {
  const [draft, setDraft] = useState('')
  const listId = useId()

  function commit(raw: string) {
    const v = raw.trim()
    if (!v) return
    if (value.includes(v)) {
      setDraft('')
      return
    }
    onChange([...value, v])
    setDraft('')
  }

  function remove(t: string) {
    onChange(value.filter((x) => x !== t))
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      commit(draft)
    } else if (e.key === 'Backspace' && draft === '' && value.length) {
      onChange(value.slice(0, -1))
    }
  }

  return (
    <div
      className={cn(
        'flex flex-wrap gap-1.5 items-center min-h-9 border rounded-md px-2 py-1 bg-transparent',
        'focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]',
        className,
      )}
    >
      {value.map((t) => (
        <Badge key={t} variant="secondary" className="gap-1">
          {t}
          <button
            type="button"
            onClick={() => remove(t)}
            className="hover:text-destructive"
            aria-label={`移除 ${t}`}
          >
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      <Input
        list={listId}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => commit(draft)}
        placeholder={value.length === 0 ? placeholder : ''}
        className="border-0 shadow-none focus-visible:ring-0 focus-visible:border-0 px-0 h-7 flex-1 min-w-[8ch]"
        autoComplete="off"
      />
      {suggestions && suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      )}
    </div>
  )
}
