'use client'

import { Controller, type Control } from 'react-hook-form'

import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

import type { BooleanField, Field } from '@/config/accessory-types'

const SPAN_CLASS: Record<NonNullable<Field['span']>, string> = {
  3: 'col-span-12 sm:col-span-6 md:col-span-3',
  4: 'col-span-12 sm:col-span-6 md:col-span-4',
  6: 'col-span-12 md:col-span-6',
  8: 'col-span-12 md:col-span-8',
  12: 'col-span-12',
}

export function CheckboxFieldRender({
  field,
  control,
  error,
}: {
  field: BooleanField
  control: Control<Record<string, unknown>>
  error?: string
}) {
  return (
    <div className={cn('space-y-1.5', SPAN_CLASS[field.span ?? 12])}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => (
          <label className="flex items-center gap-2 h-9 px-3 rounded-md border bg-transparent cursor-pointer select-none">
            <Checkbox
              id={field.id}
              checked={Boolean(rhf.value)}
              onCheckedChange={(c) => rhf.onChange(Boolean(c))}
              aria-invalid={!!error || undefined}
            />
            <Label htmlFor={field.id} className="text-xs cursor-pointer m-0">
              {field.label}
              {field.required && <span className="text-destructive ml-0.5">*</span>}
            </Label>
          </label>
        )}
      />
      <div className="min-h-[16px] text-xs text-destructive leading-tight">{error ?? ''}</div>
      {field.description && !error && (
        <div className="text-xs text-muted-foreground -mt-1">{field.description}</div>
      )}
    </div>
  )
}
