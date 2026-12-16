import type { Metadata, Viewport } from 'next'

import { PwaRegister } from '@/components/pwa-register'
import { ThemeProvider } from '@/components/theme-provider'
import { Toaster } from '@/components/ui/sonner'

import './globals.css'

export const metadata: Metadata = {
  title: '桌游 ERP · OEM/ODM 协作平台',
  description: '订单 / BOM / 拆单 / 分批发货 一体化',
  appleWebApp: {
    capable: true,
    title: '桌游ERP',
    statusBarStyle: 'default',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#171717',
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full bg-background text-foreground">
        <ThemeProvider>{children}</ThemeProvider>
        <PwaRegister />
        <Toaster richColors closeButton position="top-right" />
      </body>
    </html>
  )
}
