"use client"

/**
 * StackTrace — استدعاء أداة فشل مع إطاراته (shadcn/ui AI Elements على Trace).
 * المنفذ من https://ui.shadcn.com/docs/ai-elements/base/stack-trace —
 * العنوان "Failed: {الخطأ الأول}"، وفتحه يعرض الإطارات في كتلة monospace
 * خافتة؛ إطارات node_modules / node: الداخلية تُطوى في سطر خاص بعد الإطارات
 * الخاصة بالتطبيق (الرسمي: frames you can fix come first).
 */
import { useState } from "react"
import { CircleXIcon, FileCodeIcon, LayersIcon } from "lucide-react"

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"

export type StackFrame = {
  line: string
  name?: string
  file?: string
  lineNumber?: string
  internal: boolean
}

/** مُحلّل الإطارات الرسمي: `at name (file:line:col)` — غير المطابق يبقى سطراً خاماً */
export function parseFrame(line: string): StackFrame {
  const match = line.match(/^at (.+) \((.+):(\d+):(\d+)\)$/)
  return {
    line,
    name: match?.[1],
    file: match?.[2],
    lineNumber: match?.[3],
    internal: line.includes("node_modules") || line.includes("node:"),
  }
}

export function StackTrace({
  stack,
  title,
  open,
  defaultOpen,
  onOpenChange,
}: {
  /** نص الخطأ الكامل (السطر الأول = رسالة الخطأ، البقية = إطارات) */
  stack: string
  /** بادئة العنوان قبل الخطأ (i18n مثل «فشل التنفيذ») */
  title?: string
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [error, ...lines] = stack.split("\n").map((line) => line.trim())
  const frames = lines.filter(Boolean).map(parseFrame)
  const appFrames = frames.filter((frame) => !frame.internal)
  const internalFrames = frames.filter((frame) => frame.internal)
  // دوماً مُدار داخلياً (نمط رسمي متوافق: open يتجاوز، وإلا حالة داخلية)
  const [internalOpen, setInternalOpen] = useState(defaultOpen ?? false)
  const isOpen = open ?? internalOpen
  return (
    <Trace>
      <TraceCollapsible
        open={isOpen}
        onOpenChange={(value) => {
          if (open === undefined) {
            setInternalOpen(value)
          }
          onOpenChange?.(value)
        }}
      >
        <TraceCollapsibleTrigger>
          <TraceLine status="error">
            <TraceIcon>
              <CircleXIcon />
            </TraceIcon>
            <TraceTitle>
              {title ? `${title}: ` : "Failed: "}
              {error}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {/* العنوان يقصّ — الخطأ الكامل يتكرر أعلى المحتوى (رسمي) */}
          <div className="text-destructive">{error}</div>
          {appFrames.length > 0 ? (
            <ol className="mt-1 list-none space-y-0.5 font-mono text-xs text-muted-foreground">
              {appFrames.map((frame, index) => (
                <li key={index} className="flex items-start gap-1.5">
                  <FileCodeIcon className="mt-0.5 size-3 shrink-0 opacity-60" />
                  <span className="min-w-0 break-all">{frame.line}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {internalFrames.length > 0 ? (
            <>
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground/70">
                <LayersIcon className="size-3" />
                {internalFrames.length} framework frames
              </div>
              <ol className="mt-0.5 list-none space-y-0.5 font-mono text-xs text-muted-foreground/50">
                {internalFrames.map((frame, index) => (
                  <li key={index} className="min-w-0 break-all">
                    {frame.line}
                  </li>
                ))}
              </ol>
            </>
          ) : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
