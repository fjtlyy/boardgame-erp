import { BoxTool } from './box-tool'

export const metadata = {
  title: 'HaoChi 刀线与 3D 预览 Studio V2',
}

export default function Box3dPage() {
  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 md:px-8 md:py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">
          HaoChi Die-Line Studio V2
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">盒型刀线与 3D 预览</h1>
        <p className="max-w-4xl text-muted-foreground">
          覆盖五大分类、14 套参数化结构模板（白卡盒、天地盒、抽屉盒、书型磁吸盒、FEFCO 0201/0427、棋板、模切筹码板、分隔片、说明书/骑马钉、腰封、吊牌等），
          实时生成分层 2D 刀线与 Three.js 3D 成型预览，支持 1:1 矢量 PDF（标注版 / 纯生产刀线版）、SVG、DXF、PNG 及自定义参数预设。
        </p>
      </header>
      <BoxTool />
    </main>
  )
}
