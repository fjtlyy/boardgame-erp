import { CostTool } from './cost-tool'

export const metadata = {
  title: '成本计算器',
}

export default function CardCostPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8 md:px-8 md:py-10 space-y-6">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Tools</p>
        <h1 className="text-3xl font-semibold tracking-tight">成本计算器</h1>
        <p className="text-muted-foreground max-w-2xl">
          卡牌按对开机拼版估算纸张、印刷、上油与分切。盒子按厘米尺寸展开为平方米，估算天地盒与白卡盒材料，以及可选的烫金、UV。
        </p>
      </header>
      <CostTool />
    </main>
  )
}
