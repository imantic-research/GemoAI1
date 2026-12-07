"use client"

/**
 * Confirmation — بطاقة «وافق / ارفض» قبل تنفيذ خطوة (shadcn/ui AI Elements).
 * المنفذ من https://ui.shadcn.com/docs/ai-elements/base/confirmation —
 * رسمياً تُبنى على Item + Button. المشروع بلا ui/item، لذا البطاقة نفسها هنا
 * بتكوين Tailwind مطابق لمظهر Item variant="outline" size="sm"، والأزرار من
 * زر Gemo الأساسي. القاعدة الرسمية محفوظة: طلب الموافقة ليس خطوة نشاط —
 * يجلس خارج Trace، والأزرار لا تجلس داخل أي Trigger.
 */
import * as React from "react"

import { Button } from "@/components/ui/button"

export function Confirmation({
  icon,
  title,
  description,
  denyLabel,
  approveLabel,
  onDeny,
  onApprove,
  actions,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  /** تسمية زر الرفض (i18n من المستدعي) */
  denyLabel: string
  /** تسمية زر الموافقة (i18n من المستدعي) */
  approveLabel: string
  onDeny?: () => void
  onApprove?: () => void
  /** أزرار إضافية بين الرفض والموافقة (مثل «تعديل» في Plan Mode) */
  actions?: React.ReactNode
}) {
  return (
    <div
      className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-sm shadow-sm"
      role="alertdialog"
      aria-label={typeof title === "string" ? title : undefined}
    >
      {icon ? (
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="font-medium text-foreground">{title}</div>
        {description ? (
          <div className="text-muted-foreground">{description}</div>
        ) : null}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onDeny}>
            {denyLabel}
          </Button>
          {actions}
          <Button size="sm" onClick={onApprove}>
            {approveLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
