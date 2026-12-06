import { PackTool } from './pack-tool'

export const metadata = {
  title: '装箱装托',
}

export default function PackPage() {
  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 md:px-8 md:py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Tools</p>
        <h1 className="text-3xl font-semibold tracking-tight">装箱装托</h1>
        <p className="max-w-2xl text-muted-foreground">
          按产品尺寸和数量给出外箱方案，选定后再计算托板摆法。尺寸可以手填，也可以从订单里的盒子外尺寸带入。
        </p>
      </header>
      <PackTool />
    </main>
  )
}
