'use client'

import { useId } from 'react'
import { Controller, type Control } from 'react-hook-form'
import { Sparkles } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { FieldShell } from '../FieldShell'
import { useDictionary } from '../useDictionary'

import type { DatalistField } from '@/config/accessory-types'

export function DatalistFieldRender({
  field,
  control,
  error,
}: {
  field: DatalistField
  control: Control<Record<string, unknown>>
  error?: string
}) {
  const listId = useId()
  const items = useDictionary(field.dictKey)

  return (
    <FieldShell field={field} error={error}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => {
          const value = (rhf.value as string | undefined) ?? ''
          const isNewValue =
            value.trim() !== '' && !items.some((it) => it.value.toLowerCase() === value.toLowerCase())
          return (
            <div className="relative">
              <Input
                id={field.id}
                list={listId}
                placeholder={field.placeholder}
                maxLength={field.maxLength}
                aria-invalid={!!error || undefined}
                value={value}
                onChange={(e) => rhf.onChange(e.target.value)}
                onBlur={rhf.onBlur}
                autoComplete="off"
                className={isNewValue ? 'pr-7' : undefined}
              />
              <datalist id={listId}>
                {items.map((it) => (
                  <option key={it.value} value={it.value}>
                    {it.label ?? `${it.value}（用过 ${it.usageCount} 次）`}
                  </option>
                ))}
              </datalist>
              {isNewValue && (
                <Sparkles
                  aria-label="新值，提交后将自动加入字典"
                  className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 size-3.5 text-amber-500"
                />
              )}
            </div>
          )
        }}
      />
    </FieldShell>
  )
}
