import { BoxTool } from './box-tool'

export const metadata = {
  title: '盒型刀线与 3D 预览',
}

export default function Box3dPage() {
  return (
    <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 md:px-8 md:py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Tools</p>
        <h1 className="text-3xl font-semibold tracking-tight">盒型刀线与 3D 预览</h1>
        <p className="max-w-3xl text-muted-foreground">
          选择双插盒、扣底盒、飞机盒、天地盒或卡牌并填写成品尺寸，自动生成带尺寸标注的刀线图，
          再用 Three.js / WebGL 做 3D 实物预览，可下载固定公司信息的 1:1 PDF、SVG、DXF 和 PNG 发给工厂核对。
        </p>
      </header>
      <BoxTool />
    </main>
  )
}
