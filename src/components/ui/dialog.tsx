'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-[color:var(--dialog-overlay)] backdrop-blur-[3px]',
        className,
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { showCloseButton?: boolean }) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'bg-dialog-surface text-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 flex min-h-0 w-full max-w-lg translate-x-[-50%] translate-y-[-50%] flex-col gap-0 overflow-hidden rounded-xl border border-dialog-border p-0 shadow-[0_22px_56px_-18px_rgba(35,45,120,0.2),inset_0_3px_0_0_var(--dialog-accent)] ring-2 ring-dialog-accent/22 duration-200 sm:max-w-lg dark:shadow-[0_24px_60px_-14px_rgba(0,0,0,0.75),inset_0_3px_0_0_var(--dialog-accent)]',
          'max-h-[min(92vh,920px)]',
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-4 right-4 z-[60] rounded-md p-1.5 text-muted-foreground opacity-90 ring-offset-[var(--dialog-surface)] transition-all hover:bg-dialog-accent/12 hover:text-foreground hover:opacity-100 focus:ring-2 focus:ring-dialog-accent/50 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        'relative shrink-0 border-b border-dialog-border/90 bg-gradient-to-br from-[color:var(--dialog-header-from)] via-[color:var(--dialog-header-via)] to-[color:var(--dialog-header-to)] px-6 pt-6 pb-4 pr-14 text-center shadow-sm sm:text-left',
        className,
      )}
      {...props}
    />
  )
}

/** 中间可滚动区域（置于 Header 与 Footer 之间） */
function DialogScrollBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-scroll-body"
      className={cn(
        'scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-[color-mix(in_oklch,var(--dialog-surface),var(--dialog-accent)_5%)] px-6 py-5',
        className,
      )}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex shrink-0 flex-col-reverse gap-3 border-t border-dialog-border/90 bg-gradient-to-t from-[color:var(--dialog-footer-to)] via-[color:var(--dialog-footer-via)] to-[color:var(--dialog-footer-from)] px-6 py-4 shadow-[0_-14px_48px_-20px_color-mix(in_oklch,var(--dialog-accent)_22%,transparent)] sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        'text-lg font-semibold leading-tight tracking-tight text-foreground [text-shadow:0_1px_0_color-mix(in_oklch,var(--dialog-surface),transparent_40%)]',
        className,
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogScrollBody,
  DialogTitle,
  DialogTrigger,
}
