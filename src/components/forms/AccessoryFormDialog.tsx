'use client'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DynamicAccessoryForm } from '@/components/forms/DynamicAccessoryForm'
import { getAccessoryDef } from '@/config/accessoryConfig'

/**
 * 通用：弹出某个配件的动态表单。提交后通过 onSave 回调，取消通过 onCancel。
 *
 * 可被 BomBuilder（订单 BOM 入口）或 ProductDialog（商品下属配件）复用。
 */
export function AccessoryFormDialog({
  accessoryCode,
  defaultValues,
  onSave,
  onCancel,
}: {
  accessoryCode: string
  defaultValues?: Record<string, unknown>
  onSave: (values: Record<string, unknown>) => void
  onCancel: () => void
}) {
  const def = getAccessoryDef(accessoryCode)
  const isEdit = !!defaultValues
  const kindLabel =
    typeof defaultValues?.kindLabel === 'string' ? defaultValues.kindLabel.trim() : ''
  const accessoryLabel = def?.name ?? accessoryCode
  const isCustomWithKind = accessoryCode === 'custom' && !!kindLabel

  return (
    <Dialog open={true} onOpenChange={(v) => !v && onCancel()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle asChild>
            <div className="space-y-1.5 text-left">
              <div className="text-xl font-semibold tracking-tight">
                {isEdit ? '编辑配件' : '新增配件'}
              </div>
              <div className="text-sm font-normal leading-snug text-muted-foreground">
                {isEdit ? (
                  isCustomWithKind ? (
                    <>
                      自定义种类：
                      <span className="font-medium text-foreground">{kindLabel}</span>
                      <span className="text-muted-foreground"> · </span>
                      <span className="text-foreground/90">{kindLabel} 详情</span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-foreground">{accessoryLabel}</span>
                      <span className="text-muted-foreground"> · </span>
                      规格详情
                    </>
                  )
                ) : (
                  <>
                    类型：
                    <span className="font-medium text-foreground">{accessoryLabel}</span>
                  </>
                )}
              </div>
            </div>
          </DialogTitle>
          <DialogDescription>
            字段由 <code className="rounded bg-muted/80 px-1 py-0.5 font-mono text-xs">accessoryConfig</code>{' '}
            驱动；当前不可见的字段不会写入 JSONB。
          </DialogDescription>
        </DialogHeader>
        <DynamicAccessoryForm
          layout="dialog"
          accessoryCode={accessoryCode}
          defaultValues={defaultValues}
          submitLabel={isEdit ? '更新' : '加入清单'}
          onCancel={onCancel}
          onSubmit={(values) => {
            onSave(values)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
