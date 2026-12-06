import { notFound } from 'next/navigation'
import { Boxes, Layers, Package } from 'lucide-react'
import { getAccessoryDef } from '@/config/accessoryConfig'
import { listAccessoryCodesWithPersistedSku } from '@/server/products'

import { AccessoryFormPanel } from './AccessoryFormPanel'

export const dynamic = 'force-dynamic'

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Layers,
  Package,
  Boxes,
}

export default async function AccessoryFormPage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  const { code } = await params
  const def = getAccessoryDef(code)
  if (!def) notFound()

  const registered = new Set(await listAccessoryCodesWithPersistedSku())
  if (!registered.has(code)) notFound()

  const Icon = (def.icon ? ICONS[def.icon] : undefined) ?? Boxes
  const fieldCount = def.sections.reduce((n, s) => n + s.fields.length, 0)

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 md:px-8 space-y-6">
      <header className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="size-12 rounded-lg bg-secondary text-secondary-foreground flex items-center justify-center">
            <Icon className="size-5" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{def.name}</h1>
            <p className="text-sm text-muted-foreground">
              <code className="font-mono text-xs">{def.code}</code>
              <span className="mx-2">·</span>
              {def.sections.length} 段落 / {fieldCount} 字段
              {def.description && (
                <>
                  <span className="mx-2">·</span>
                  {def.description}
                </>
              )}
            </p>
          </div>
        </div>
      </header>

      <AccessoryFormPanel accessoryCode={def.code} />
    </main>
  )
}
