'use client'

import { Controller, type Control } from 'react-hook-form'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { FieldShell } from '../FieldShell'

import type { SelectField } from '@/config/accessory-types'

export function SelectFieldRender({
  field,
  control,
  error,
}: {
  field: SelectField<string>
  control: Control<Record<string, unknown>>
  error?: string
}) {
  return (
    <FieldShell field={field} error={error}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => (
          <Select value={(rhf.value as string | undefined) ?? ''} onValueChange={rhf.onChange}>
            <SelectTrigger
              id={field.id}
              aria-invalid={!!error || undefined}
              className="w-full"
            >
              <SelectValue placeholder={field.placeholder ?? '请选择'} />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  <div className="flex flex-col">
                    <span>{opt.label}</span>
                    {opt.description && (
                      <span className="text-xs text-muted-foreground">{opt.description}</span>
                    )}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
    </FieldShell>
  )
}
