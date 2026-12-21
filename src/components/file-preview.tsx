'use client'

import { useState } from 'react'
import { Download, Eye, ZoomIn, ZoomOut } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

/**
 * 站内文件预览：PDF 用浏览器内置查看器嵌入（翻页/缩放由查看器提供），
 * 图片可放大缩小。src 指向既有 inline 接口（CSP sandbox + nosniff），
 * 权限与下载一致，不强制下载；另保留下载与新窗口打开。
 */
export function FilePreviewButton({
  src,
  downloadSrc,
  fileName,
  mimeType,
  label = '预览',
}: {
  src: string
  downloadSrc?: string
  fileName: string
  mimeType: string
  label?: string
}) {
  const isAi = /\.ai$/i.test(fileName)
  const isPdf = mimeType === 'application/pdf' || isAi
  const isImage = mimeType.startsWith('image/')
  const [zoom, setZoom] = useState(1)
  if (!isPdf && !isImage) return null
  return (
    <Dialog onOpenChange={(open) => open && setZoom(1)}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Eye className="size-3.5" /> {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-4xl sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate pr-8 text-base">{fileName}</DialogTitle>
          <DialogDescription>
            {isAi ? 'AI 预览（PDF 兼容版内嵌显示；非兼容版会提示另存 PDF 兼容版）' : isPdf ? 'PDF 预览（翻页与缩放使用查看器工具栏）' : '图片预览'}
          </DialogDescription>
        </DialogHeader>
        {isPdf ? (
          <iframe
            src={src}
            title={fileName}
            className="h-[70vh] w-full rounded border bg-white"
          />
        ) : (
          <div className="max-h-[70vh] overflow-auto rounded border bg-muted/30 p-2 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={fileName}
              style={{ width: `${zoom * 100}%` }}
              className="mx-auto max-w-none"
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pb-1">
          {isImage && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
              >
                <ZoomOut className="size-3.5" /> 缩小
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setZoom((z) => Math.min(4, z * 1.25))}
              >
                <ZoomIn className="size-3.5" /> 放大
              </Button>
              <span className="text-xs text-muted-foreground">{Math.round(zoom * 100)}%</span>
            </>
          )}
          <span className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" asChild>
              <a href={src} target="_blank" rel="noreferrer">
                新窗口打开
              </a>
            </Button>
            {downloadSrc && (
              <Button size="sm" variant="outline" asChild>
                <a href={downloadSrc}>
                  <Download className="size-3.5" /> 下载
                </a>
              </Button>
            )}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
