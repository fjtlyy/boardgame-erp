'use client'

import { Controller, type Control } from 'react-hook-form'

import { Input } from '@/components/ui/input'
import { FieldShell } from '../FieldShell'

import type { NumberField } from '@/config/accessory-types'

export function NumberFieldRender({
  field,
  control,
  error,
}: {
  field: NumberField
  control: Control<Record<string, unknown>>
  error?: string
}) {
  return (
    <FieldShell field={field} error={error}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => (
          <div className="relative">
            <Input
              id={field.id}
              type="number"
              inputMode={field.integer ? 'numeric' : 'decimal'}
              placeholder={field.placeholder}
              min={field.min}
              max={field.max}
              step={field.step ?? (field.integer ? 1 : 'any')}
              aria-invalid={!!error || undefined}
              value={
                rhf.value === undefined || rhf.value === null
                  ? ''
                  : (rhf.value as number | string).toString()
              }
              onChange={(e) => {
                const v = e.target.value
                if (v === '') {
                  rhf.onChange(undefined)
                } else {
                  const n = field.integer ? parseInt(v, 10) : Number(v)
                  rhf.onChange(Number.isNaN(n) ? undefined : n)
                }
              }}
              onBlur={rhf.onBlur}
              className={field.unit ? 'pr-12' : undefined}
            />
            {field.unit && (
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                {field.unit}
              </span>
            )}
          </div>
        )}
      />
    </FieldShell>
  )
}
