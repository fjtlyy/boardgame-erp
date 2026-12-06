'use client'

import { Controller, type Control } from 'react-hook-form'

import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { FieldShell } from '../FieldShell'

import type { TextField, TextareaField } from '@/config/accessory-types'

export function TextFieldRender({
  field,
  control,
  error,
}: {
  field: TextField
  control: Control<Record<string, unknown>>
  error?: string
}) {
  return (
    <FieldShell field={field} error={error}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => (
          <Input
            id={field.id}
            placeholder={field.placeholder}
            maxLength={field.maxLength}
            minLength={field.minLength}
            aria-invalid={!!error || undefined}
            value={(rhf.value as string | undefined) ?? ''}
            onChange={(e) => rhf.onChange(e.target.value)}
            onBlur={rhf.onBlur}
          />
        )}
      />
    </FieldShell>
  )
}

export function TextareaFieldRender({
  field,
  control,
  error,
}: {
  field: TextareaField
  control: Control<Record<string, unknown>>
  error?: string
}) {
  return (
    <FieldShell field={field} error={error}>
      <Controller
        control={control}
        name={field.id}
        render={({ field: rhf }) => (
          <Textarea
            id={field.id}
            placeholder={field.placeholder}
            rows={field.rows ?? 3}
            maxLength={field.maxLength}
            aria-invalid={!!error || undefined}
            value={(rhf.value as string | undefined) ?? ''}
            onChange={(e) => rhf.onChange(e.target.value)}
            onBlur={rhf.onBlur}
          />
        )}
      />
    </FieldShell>
  )
}
