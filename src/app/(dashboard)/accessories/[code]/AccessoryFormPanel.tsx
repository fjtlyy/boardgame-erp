'use client'

import { useState } from 'react'
import { CheckCircle2, ListTree } from 'lucide-react'

import { DynamicAccessoryForm } from '@/components/forms/DynamicAccessoryForm'
import {
  AccessoryValidationAlert,
  formatServerAccessoryErrors,
} from '@/components/forms/AccessoryValidationAlert'
import { invalidateDictionary } from '@/components/forms/useDictionary'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { validateAndPersistAccessoryValues } from '@/server/components'
import { toast } from 'sonner'

export function AccessoryFormPanel({ accessoryCode }: { accessoryCode: string }) {
  const [lastSaved, setLastSaved] = useState<Record<string, unknown> | null>(null)
  const [serverValidationOpen, setServerValidationOpen] = useState(false)
  const [serverValidationMessages, setServerValidationMessages] = useState<string[]>([])

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <AccessoryValidationAlert
        open={serverValidationOpen}
        title="校验未通过，无法保存"
        messages={serverValidationMessages}
        onClose={() => setServerValidationOpen(false)}
      />
      <DynamicAccessoryForm
        accessoryCode={accessoryCode}
        onSubmit={async (values) => {
          const r = await validateAndPersistAccessoryValues(accessoryCode, values)
          if (!r.ok) {
            setServerValidationMessages(formatServerAccessoryErrors(r.errors))
            setServerValidationOpen(true)
            return
          }
          for (const k of r.touchedDictKeys) invalidateDictionary(k)
          setLastSaved(r.values)
          toast.success('配件已保存（仅 demo，未写入订单）', {
            description: `字典写入 ${r.touchedDictKeys.length} 组：${r.touchedDictKeys.join(', ') || '（无）'}`,
          })
        }}
        submitLabel="校验并保存（demo）"
      />

      <aside className="space-y-4 lg:sticky lg:top-6 self-start">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <ListTree className="size-4" /> 输出预览
            </CardTitle>
            <CardDescription className="text-xs">
              仅显示通过校验的、可见字段；隐藏字段不会进入 JSONB
            </CardDescription>
          </CardHeader>
          <CardContent>
            {lastSaved ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs text-emerald-600">
                  <CheckCircle2 className="size-3.5" /> 校验通过
                </div>
                <pre className="text-xs bg-muted/50 p-3 rounded-md overflow-x-auto leading-relaxed max-h-[480px]">
                  {JSON.stringify(lastSaved, null, 2)}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">填表并提交后，这里显示干净的 JSONB 输出。</p>
            )}
          </CardContent>
        </Card>
      </aside>
    </div>
  )
}
