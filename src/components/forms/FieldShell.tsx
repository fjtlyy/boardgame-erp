'use client'

import { cn } from '@/lib/utils'
import { Label } from '@/components/ui/label'

import type { Field } from '@/config/accessoryConfig'

const SPAN_CLASS: Record<NonNullable<Field['span']>, string> = {
  3: 'col-span-12 sm:col-span-6 md:col-span-3',
  4: 'col-span-12 sm:col-span-6 md:col-span-4',
  6: 'col-span-12 md:col-span-6',
  8: 'col-span-12 md:col-span-8',
  12: 'col-span-12',
}

export function FieldShell({
  field,
  error,
  children,
}: {
  field: Field
  error?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('space-y-1.5', SPAN_CLASS[field.span ?? 12])}>
      <Label htmlFor={field.id} className="text-xs">
        {field.label}
        {field.required && <span className="text-destructive ml-0.5">*</span>}
      </Label>
      {children}
      <div className="min-h-[16px] text-xs text-destructive leading-tight">{error ?? ''}</div>
      {field.description && !error && (
        <div className="text-xs text-muted-foreground -mt-1">{field.description}</div>
      )}
    </div>
  )
}
