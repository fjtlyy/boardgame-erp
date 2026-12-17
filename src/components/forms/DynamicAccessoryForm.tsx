'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Controller, useForm, useWatch, type Control, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DialogFooter, DialogScrollBody } from '@/components/ui/dialog'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import {
  evalCondition,
  getAccessoryDefaults,
  getAccessorySchema,
  requireAccessoryDef,
  type Field,
  type Section,
} from '@/config/accessoryConfig'

import {
  AccessoryValidationAlert,
  collectReactHookFormErrors,
} from './AccessoryValidationAlert'
import { useDictionary } from './useDictionary'
import { AccessoryExtensionEditor } from './AccessoryExtensionEditor'
import { CheckboxFieldRender } from './fields/CheckboxFieldRender'
import { DatalistFieldRender } from './fields/DatalistFieldRender'
import { NumberFieldRender } from './fields/NumberFieldRender'
import { SelectFieldRender } from './fields/SelectFieldRender'
import { TextFieldRender, TextareaFieldRender } from './fields/TextFieldRender'
import { DieMatchHint } from '@/components/die-match-hint'

type Values = Record<string, unknown>

export type DynamicAccessoryFormProps = {
  accessoryCode: string
  defaultValues?: Values
  submitLabel?: string
  onCancel?: () => void
  onSubmit: (values: Values) => Promise<void> | void
  /** dialog：与外层 Dialog 配合，中间滚动、底部操作条固定 */
  layout?: 'page' | 'dialog'
}

export function DynamicAccessoryForm({
  accessoryCode,
  defaultValues,
  submitLabel = '保存配件',
  onCancel,
  onSubmit,
  layout = 'page',
}: DynamicAccessoryFormProps) {
  const def = useMemo(() => requireAccessoryDef(accessoryCode), [accessoryCode])
  const schema = useMemo(() => getAccessorySchema(accessoryCode), [accessoryCode])

  const initial = useMemo(() => {
    const base = getAccessoryDefaults(accessoryCode)
    const merged: Values = { ...base, ...(defaultValues ?? {}) }
    if (!Array.isArray(merged.extensions)) merged.extensions = []
    return merged
  }, [accessoryCode, defaultValues])

  const form = useForm<Values>({
    defaultValues: initial,
    resolver: zodResolver(schema) as Resolver<Values>,
    mode: 'onBlur',
  })

  /** 盒子盒型：字典按 usage 降序，空表单项时默认选使用最多的值 */
  const boxTypeDict = useDictionary(accessoryCode === 'box' ? 'box.boxType' : undefined)
  const boxTypeDefaultApplied = useRef(false)
  useEffect(() => {
    boxTypeDefaultApplied.current = false
  }, [accessoryCode])
  useEffect(() => {
    if (accessoryCode !== 'box') return
    if (boxTypeDefaultApplied.current) return
    if (boxTypeDict.length === 0) return
    const cur = form.getValues('boxType')
    if (cur !== undefined && cur !== null && String(cur).trim() !== '') {
      boxTypeDefaultApplied.current = true
      return
    }
    form.setValue('boxType', boxTypeDict[0]!.value, { shouldDirty: false, shouldValidate: false })
    boxTypeDefaultApplied.current = true
  }, [accessoryCode, boxTypeDict, form])

  const watchedValues = useWatch({ control: form.control })
  const formErrors = form.formState.errors
  const [clientValidationOpen, setClientValidationOpen] = useState(false)
  const [clientValidationMessages, setClientValidationMessages] = useState<string[]>([])

  return (
    <>
      <AccessoryValidationAlert
        open={clientValidationOpen}
        title="表单校验未通过"
        messages={clientValidationMessages}
        onClose={() => setClientValidationOpen(false)}
      />
      <form
        onSubmit={form.handleSubmit(
          async (vals) => {
            const cleaned = pruneHidden(def.sections, vals)
            await onSubmit(cleaned)
          },
          (errs) => {
            setClientValidationMessages(collectReactHookFormErrors(errs))
            setClientValidationOpen(true)
          },
        )}
        className={cn(
          layout === 'dialog' && 'flex min-h-0 flex-1 flex-col',
          layout === 'page' && 'space-y-6',
        )}
      >
        {layout === 'dialog' ? (
          <DialogScrollBody className="space-y-6">
            <FormFieldsBody
              accessoryCode={accessoryCode}
              def={def}
              control={form.control}
              watchedValues={watchedValues as Values}
              formErrors={formErrors}
            />
          </DialogScrollBody>
        ) : (
          <FormFieldsBody
            accessoryCode={accessoryCode}
            def={def}
            control={form.control}
            watchedValues={watchedValues as Values}
            formErrors={formErrors}
          />
        )}

        {layout === 'dialog' ? (
          <DialogFooter className="gap-2">
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                取消
              </Button>
            )}
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? '保存中...' : submitLabel}
            </Button>
          </DialogFooter>
        ) : (
          <div className="flex items-center justify-end gap-2 border-t bg-background/90 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                取消
              </Button>
            )}
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? '保存中...' : submitLabel}
            </Button>
          </div>
        )}
      </form>
    </>
  )
}

function FormFieldsBody({
  accessoryCode,
  def,
  control,
  watchedValues,
  formErrors,
}: {
  accessoryCode: string
  def: { sections: ReadonlyArray<Section> }
  control: Control<Values>
  watchedValues: Values
  formErrors: Record<string, { message?: string } | undefined>
}) {
  return (
    <>
      {def.sections.map((section) => {
        const visible = evalCondition(section.showIf, watchedValues)
        if (!visible) return null
        return (
          <SectionCard
            accessoryCode={accessoryCode}
            key={section.id}
            section={section}
            control={control}
            values={watchedValues}
            errors={formErrors}
          />
        )
      })}

      <Controller
        name="extensions"
        control={control}
        render={({ field }) => (
          <AccessoryExtensionEditor
            value={field.value as never}
            onChange={(next) => field.onChange(next)}
          />
        )}
      />
    </>
  )
}

function SectionCard({
  accessoryCode,
  section,
  control,
  values,
  errors,
}: {
  accessoryCode: string
  section: Section
  control: Control<Values>
  values: Values
  errors: Record<string, { message?: string } | undefined>
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{section.title}</CardTitle>
        {section.description && <CardDescription>{section.description}</CardDescription>}
      </CardHeader>
      <Separator />
      <CardContent className="pt-6">
        <div className="grid grid-cols-12 gap-x-4 gap-y-1">
          {section.fields.map((field) => {
            const visible = evalCondition(field.showIf, values)
            if (!visible) return null
            const error = errors[field.id]?.message
            return <FieldRouter key={field.id} accessoryCode={accessoryCode} field={field} control={control} error={error} value={values[field.id]} />
          })}
        </div>
      </CardContent>
    </Card>
  )
}

function FieldRouter({
  accessoryCode,
  field,
  control,
  error,
  value,
}: {
  accessoryCode: string
  field: Field
  control: Control<Values>
  error?: string
  value?: unknown
}) {
  switch (field.kind) {
    case 'text': {
      const rendered = <TextFieldRender field={field} control={control} error={error} />
      // 卡牌尺寸输入即时提示已有刀模（绿色可用 / 黄色前后最接近）
      if (accessoryCode === 'card' && field.id === 'sizeMm') {
        return (
          <div className="col-span-12 md:col-span-6 space-y-1.5">
            {rendered}
            <DieMatchHint sizeText={typeof value === 'string' ? value : ''} />
          </div>
        )
      }
      return rendered
    }
    case 'textarea':
      return <TextareaFieldRender field={field} control={control} error={error} />
    case 'number':
      return <NumberFieldRender field={field} control={control} error={error} />
    case 'select':
      return <SelectFieldRender field={field} control={control} error={error} />
    case 'datalist':
      return <DatalistFieldRender field={field} control={control} error={error} />
    case 'boolean':
      return <CheckboxFieldRender field={field} control={control} error={error} />
  }
}

/** 把 showIf 当前为 false 的字段从 values 中删掉（避免污染 JSONB）；保留 extensions / sku */
function pruneHidden(sections: ReadonlyArray<Section>, values: Values): Values {
  const out: Values = {}
  for (const section of sections) {
    const sectionVisible = evalCondition(section.showIf, values)
    if (!sectionVisible) continue
    for (const field of section.fields) {
      const visible = evalCondition(field.showIf, values)
      if (!visible) continue
      const v = values[field.id]
      if (v !== undefined && v !== null && v !== '') {
        out[field.id] = v
      }
    }
  }
  const ext = values.extensions
  if (Array.isArray(ext) && ext.length > 0) {
    out.extensions = ext
  }
  const sku = values.sku
  if (typeof sku === 'string' && sku.trim()) {
    out.sku = sku.trim()
  }
  return out
}
