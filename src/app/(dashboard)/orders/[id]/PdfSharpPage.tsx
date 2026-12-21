'use client'
import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { clampComparePage, planCanvasRender } from '@/lib/compare-sharp'

export type SharpPageMeta = {
  status: 'loading' | 'ready' | 'fallback'
  numPages: number | null
  /** 当前页宽高比 w/h，供批注层定位页面盒；未知为 null。 */
  aspect: number | null
  /** 实际显示页（请求页超过总页数时夹边）。 */
  actualPage: number
  /** 画布像素上限封顶，清晰度不再随倍率提升。 */
  capped: boolean
}

const LOADING_META: SharpPageMeta = { status: 'loading', numPages: null, aspect: null, actualPage: 1, capped: false }

// 文档缓存：左右/叠加切换、重开弹窗不重复加载；最多留 4 份，超出销毁最旧。
const docCache = new Map<string, Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }>>()
function loadDocument(fileId: string): Promise<{ doc: PDFDocumentProxy; destroy: () => Promise<void> }> {
  const hit = docCache.get(fileId)
  if (hit) return hit
  const promise = (async () => {
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc =
      new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
    pdfjs.GlobalWorkerOptions.rendererSrc =
      new URL('pdfjs-dist/build/pdf.renderer.min.mjs', import.meta.url).toString()
    const task = pdfjs.getDocument({
      url: `/api/order-files/${fileId}/download`,
      withCredentials: true,
      rangeChunkSize: 262_144,
      disableAutoFetch: true,
      disableStream: true,
    })
    return { doc: await task.promise, destroy: () => task.destroy() }
  })()
  docCache.set(fileId, promise)
  promise.catch(() => docCache.delete(fileId))
  while (docCache.size > 4) {
    const oldest = docCache.keys().next().value as string
    const evicted = docCache.get(oldest)
    docCache.delete(oldest)
    void evicted?.then((d) => d.destroy()).catch(() => {})
  }
  return promise
}

/**
 * 对比弹窗的高清页渲染：pdf.js 只渲染当前页，缩放停止后（防抖）
 * 按当前倍率重绘矢量内容到画布，400%/800% 仍锐利（类似 Acrobat）。
 * 缩放过程中父级变换层先行缩放旧画布，不卡顿，停稳后换高清图。
 * 文件走现有鉴权下载接口，Range 分段 + 关闭自动预取，大文件只拉当前页所需分段。
 * 加载/渲染失败（非 PDF 兼容 .ai、图片、损坏等）上报 fallback，
 * 父级回退内嵌 iframe 预览并明示。
 */
export function PdfSharpPage({ fileId, page, viewScale, onMeta, style }: {
  fileId: string
  page: number
  viewScale: number
  onMeta: (meta: SharpPageMeta) => void
  style?: React.CSSProperties
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [loaded, setLoaded] = useState<{ fileId: string; doc: PDFDocumentProxy } | null>(null)
  const doc = loaded?.fileId === fileId ? loaded.doc : null
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [renderedFileId, setRenderedFileId] = useState<string | null>(null)
  const onMetaRef = useRef(onMeta)
  useEffect(() => { onMetaRef.current = onMeta }, [onMeta])

  // 窗格尺寸（画布 backing 分辨率按它算）
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setSize((s) => (Math.abs(s.w - r.width) > 1 || Math.abs(s.h - r.height) > 1 ? { w: r.width, h: r.height } : s))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 加载文档（只拉结构与当前页分段，不全量下载）
  useEffect(() => {
    let cancelled = false
    onMetaRef.current(LOADING_META)
    loadDocument(fileId)
      .then(({ doc: loadedDoc }) => {
        if (cancelled) return
        setLoaded({ fileId, doc: loadedDoc })
        onMetaRef.current({ ...LOADING_META, numPages: loadedDoc.numPages })
      })
      .catch(() => {
        if (!cancelled) onMetaRef.current({ ...LOADING_META, status: 'fallback' })
      })
    return () => { cancelled = true }
  }, [fileId])

  // 渲染当前页：倍率/页码/尺寸变化后防抖重绘，旧渲染任务取消
  useEffect(() => {
    if (!doc || size.w < 10 || size.h < 10) return
    let cancelled = false
    let task: RenderTask | null = null
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const actualPage = clampComparePage(page, doc.numPages)
          const pdfPage = await doc.getPage(actualPage)
          if (cancelled) return
          const base = pdfPage.getViewport({ scale: 1 })
          const plan = planCanvasRender({
            paneW: size.w,
            paneH: size.h,
            pageW: base.width,
            pageH: base.height,
            viewScale,
            dpr: window.devicePixelRatio || 1,
          })
          const canvas = canvasRef.current
          if (!canvas) return
          canvas.width = plan.width
          canvas.height = plan.height
          task = pdfPage.render({ canvas, viewport: pdfPage.getViewport({ scale: plan.viewportScale }) })
          await task.promise
          if (cancelled) return
          setRenderedFileId(fileId)
          onMetaRef.current({
            status: 'ready',
            numPages: doc.numPages,
            aspect: base.width / base.height,
            actualPage,
            capped: plan.capped,
          })
        } catch (e) {
          if (cancelled) return
          // 取消是正常换页/换倍率，不回退
          if (e instanceof Error && e.name === 'RenderingCancelledException') return
          onMetaRef.current({ ...LOADING_META, status: 'fallback', numPages: doc.numPages })
        }
      })()
    }, 160)
    return () => {
      cancelled = true
      clearTimeout(timer)
      task?.cancel()
    }
  }, [doc, fileId, page, viewScale, size])

  return (
    <div ref={wrapRef} className="absolute inset-0" style={style}>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full object-contain" />
      {renderedFileId !== fileId && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          高清渲染加载中…
        </div>
      )}
    </div>
  )
}
