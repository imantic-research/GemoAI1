import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import type { CSSProperties } from 'react'

/** 浮层与视口边缘的最小间距 */
export const VIEWPORT_PADDING = 8

export type Side = 'top' | 'bottom'
export type Align = 'start' | 'center' | 'end'
/** 水平摆放：默认在锚点下方；right/left 为子菜单式侧挂（纵向与锚点对齐） */
export type Placement = 'bottom' | 'right' | 'left'

export type AnchoredPosition = {
  top: number
  left?: number
  right?: number
  maxHeight?: number
}

/**
 * v1.22.4（用户命令「زيد صلح دقه فتح المنبثقه بي دقه」）：浮层统一的「量准才现形」样式。
 * position 未测好前 visibility:hidden —— 浮层绝不会以 body 静态位置闪现一帧
 * （即使是 React 并发渲染 / 锚点 ref 绑定竞态下的一帧，也不再可能落错位置）；
 * 测量完成后与 visibility:visible 一起上屏。全项目锚定浮层统一用它。
 */
export const anchoredFloatingStyle = (
  position: AnchoredPosition | null
): CSSProperties & { visibility: 'hidden' | 'visible' } =>
  ({
    ...position,
    visibility: position ? 'visible' : 'hidden',
  }) as CSSProperties & { visibility: 'hidden' | 'visible' }

export type AnchoredOptions = {
  /**
   * v1.22.3：外部锚点 ref（触发元素由调用方渲染时传入，如 + Popover 的按钮）。
   * 旧实现的内部 anchorRef 无人绑定时 getBoundingClientRect 永远为空 ——
   * 浮层 position 停在 null，portal 落在 body 末尾（v1.22.1/2 的 + 菜单开错位置根因）。
   */
  anchor?: RefObject<HTMLElement | null> | MutableRefObject<HTMLElement | null>
  /** 优先出现的一侧，放不下时翻到另一侧 */
  side?: Side
  /** 相对触发元素的水平对齐方式 */
  align?: Align
  /** 水平方向的额外偏移，在按视口边缘收口之前叠加 */
  alignOffset?: number
  /** 与触发元素之间的间距 */
  offset?: number
  /**
   * 摆放方式：bottom（默认，出现在锚点下方）或 right / left
   * （子菜单式侧挂：出现在锚点右侧/左侧，纵向与锚点对齐，放不下时翻到另一侧）。
   */
  placement?: Placement
  /** 侧挂时水平基准元素（如父级菜单）：取其右/左边缘作为子菜单起点，避免压住父菜单内容 */
  horizontalFrom?: RefObject<HTMLElement | null>
  /**
   * 浮层纵向可用高度的上限。给出时按视口剩余空间收缩并允许滚动，
   * 未给出时按浮层自身高度整体摆放。
   */
  maxHeight?: number
  /** 判定「空间不足、需要翻面」的最小纵向空间 */
  minSpace?: number
  /**
   * 用触发元素的第一个子元素作为测量与对齐基准。触发元素自身不产生盒子时
   * （如 display: contents），它的 getBoundingClientRect 是空矩形。
   */
  measureFirstChild?: boolean
  /**
   * 浮层内容标识，变化时在绘制前同步重新测量。内容变化交给 ResizeObserver 会先按
   * 旧位置绘制一帧再回弹，所以需要这个同步入口。
   */
  measureKey?: unknown
  /**
   * v1.55.0（用户规格）：浮层与锚点（或 widthFrom 元素）同宽，并与其左缘对齐 ——
   * + 菜单 / @ 面板打开时就是输入框的延伸，而不是一块窄浮窗。
   */
  matchAnchorWidth?: boolean
  /** 测量宽度的基准元素（给出时用它代替锚点做水平对齐与宽度） */
  widthFrom?: RefObject<HTMLElement | null>
}

const clampLeft = (left: number, width: number) =>
  Math.max(VIEWPORT_PADDING, Math.min(left, window.innerWidth - width - VIEWPORT_PADDING))

const alignLeft = (anchor: DOMRect, width: number, align: Align, alignOffset: number) => {
  if (align === 'center') {
    return clampLeft(anchor.left + anchor.width / 2 - width / 2 + alignOffset, width)
  }
  if (align === 'end') {
    return Math.max(VIEWPORT_PADDING, anchor.right - width + alignOffset)
  }
  return clampLeft(anchor.left + alignOffset, width)
}

/** 只有一侧放得下时用那一侧；两侧都放得下用优先侧；都放不下时退到空间更大的一侧 */
const resolveSide = (spaceAbove: number, spaceBelow: number, preferred: Side, needed: number) => {
  const fitsAbove = spaceAbove >= needed
  const fitsBelow = spaceBelow >= needed
  if (fitsAbove && !fitsBelow) {
    return 'top'
  }
  if (fitsBelow && !fitsAbove) {
    return 'bottom'
  }
  if (fitsAbove) {
    return preferred
  }
  return spaceAbove > spaceBelow ? 'top' : 'bottom'
}

/**
 * 相对触发元素给浮层定位。浮层挂在 body 上并用 position: fixed 按视口坐标摆放，
 * 因此需要在挂载后测量自身尺寸：未测量到之前位置为 null。
 */
export const useAnchoredPosition = <T extends HTMLElement, F extends HTMLElement>(
  open: boolean,
  {
    anchor: externalAnchor,
    side = 'bottom',
    align = 'start',
    alignOffset = 0,
    offset = 4,
    placement = 'bottom',
    horizontalFrom,
    maxHeight,
    minSpace = 160,
    measureFirstChild = false,
    measureKey,
    matchAnchorWidth = false,
    widthFrom,
  }: AnchoredOptions = {}
) => {
  // v1.22.3：外部锚点优先 —— 触发元素 ref 由调用方持有（+ 按钮 / 模式胶囊），
  // 内部 ref 仅在没有外部锚点时兜底；两者类型一致，getAnchor 逻辑不变。
  const internalRef = useRef<T | null>(null) as MutableRefObject<T | null>
  const anchorRef = (externalAnchor ?? internalRef) as MutableRefObject<T | null>
  const floatingRef = useRef<F | null>(null) as MutableRefObject<F | null>
  const [position, setPosition] = useState<AnchoredPosition | null>(null)

  // v1.22.4：自引用安全网 —— 0×0 锚点推迟一帧重测时，经稳定 ref 调用最新闭包，
  // 避免 useCallback 自引用造成的陈旧闭包 / 依赖数组死结。
  const updateRef = useRef<() => void>(() => {})

  /** 位置没有实际变化时不更新状态，避免重新测量引起多余渲染 */
  const applyPosition = useCallback((next: AnchoredPosition) => {
    setPosition((previous) =>
      previous &&
      previous.top === next.top &&
      previous.left === next.left &&
      previous.right === next.right &&
      previous.maxHeight === next.maxHeight
        ? previous
        : next
    )
  }, [])

  /** 触发元素自身不产生盒子时（如 display: contents），用它第一个子元素测量 */
  const getAnchor = useCallback(
    () =>
      measureFirstChild
        ? (anchorRef.current?.firstElementChild as HTMLElement | null)
        : anchorRef.current,
    [anchorRef, measureFirstChild]
  )

  // 测量只在浮层打开且已挂载后进行，ref 对象稳定，回调不随渲染重建
  const update = useCallback(() => {
    const anchor = getAnchor()
    const floating = floatingRef.current
    if (!anchor || !floating) {
      return
    }
    const rect = anchor.getBoundingClientRect()
    // v1.22.4 精度防线：锚点尚未产生盒子（隐藏/未布局，0×0）时按 (0,0) 定位
    // 是「开错位置」的另一个来源 —— 推迟一帧重测，等真实盒子出现。
    if (rect.width === 0 && rect.height === 0) {
      requestAnimationFrame(() => {
        if (floatingRef.current?.isConnected) {
          updateRef.current()
        }
      })
      return
    }
    // v1.55.0：宽度基准（默认锚点）—— 宽度对齐必须在读取浮层尺寸之前落定，
    // 否则测量到的是 CSS 里的旧宽度，水平收口会把浮层推离输入框。
    let box = rect
    const widthAnchor = widthFrom?.current
    if (widthAnchor) {
      const widthRect = widthAnchor.getBoundingClientRect()
      if (widthRect.width > 0) {
        box = widthRect
      }
    }
    if (matchAnchorWidth && box.width > 0) {
      floating.style.width = `${Math.round(box.width)}px`
    }
    const spaceAbove = rect.top - offset - VIEWPORT_PADDING
    const spaceBelow = window.innerHeight - rect.bottom - offset - VIEWPORT_PADDING

    // 子菜单式侧挂：出现在锚点右侧（放不下翻到左侧），纵向与锚点对齐并按视口收口；
    // 给出 horizontalFrom 时水平基准改为该元素边缘（子菜单完全脱离父菜单，不再压住其行）
    if (placement === 'right' || placement === 'left') {
      const { width, height } = floating.getBoundingClientRect()
      const gap = Math.max(offset, 6)
      const baseRect = horizontalFrom?.current?.getBoundingClientRect()
      const anchorLeft = baseRect ? baseRect.left : box.left
      const anchorRight = baseRect ? baseRect.right : box.right
      const spaceRight = window.innerWidth - anchorRight - gap - VIEWPORT_PADDING
      const spaceLeft = anchorLeft - gap - VIEWPORT_PADDING
      const preferRight = placement === 'right'
      let left: number
      if (preferRight && spaceRight >= width) {
        left = anchorRight + gap
      } else if (!preferRight && spaceLeft >= width) {
        left = anchorLeft - gap - width
      } else if (spaceRight >= spaceLeft) {
        left = Math.min(anchorRight + gap, window.innerWidth - width - VIEWPORT_PADDING)
      } else {
        left = Math.max(VIEWPORT_PADDING, anchorLeft - gap - width)
      }
      const maxH = maxHeight ? Math.min(maxHeight, window.innerHeight - 2 * VIEWPORT_PADDING) : undefined
      const h = maxH ? Math.max(40, Math.min(maxH, floating.scrollHeight + 2)) : height
      const top = Math.min(
        Math.max(VIEWPORT_PADDING, rect.top - 3),
        window.innerHeight - h - VIEWPORT_PADDING
      )
      applyPosition(
        maxH ? { top, left, maxHeight: h } : { top, left }
      )
      return
    }

    if (maxHeight === undefined) {
      const { width, height } = floating.getBoundingClientRect()
      const resolved = resolveSide(spaceAbove, spaceBelow, side, height)
      applyPosition({
        top: resolved === 'top' ? rect.top - offset - height : rect.bottom + offset,
        left: alignLeft(box, width, align, alignOffset),
      })
      return
    }

    // 内容实际需要的高度（不超过 maxHeight 上限）：决定放哪一侧时按真实高度算，
    // 高菜单在优先侧放不下时自动翻到更宽敞的一侧（如欢迎页输入框下方空间不足时翻到上方）
    const needed = Math.min(floating.scrollHeight + 2, maxHeight)
    const resolved = resolveSide(spaceAbove, spaceBelow, side, Math.max(minSpace, needed))
    const available = Math.max(0, resolved === 'top' ? spaceAbove : spaceBelow)
    // 内容比可用空间小时按内容收口，避免浮层留出多余空白
    const height = Math.max(40, Math.min(maxHeight, available, floating.scrollHeight + 2))
    // v1.22.3 根修：水平方向统一走 alignLeft（与无 maxHeight 分支同一语义）——
    // 旧实现这里只返回 right（锚点右缘内贴），消费方若按 left 渲染（+ Popover、
    // 侧栏模式菜单）就完全没有水平定位，浮层掉到 body 静态位置（开错位置根因之二）。
    // align='end' 的语义由 alignLeft 原样保留（anchor.right - width，并按视口收口）。
    const width = floating.getBoundingClientRect().width
    applyPosition({
      top:
        resolved === 'top'
          ? Math.max(VIEWPORT_PADDING, rect.top - offset - height)
          : rect.bottom + offset,
      left: alignLeft(box, width, align, alignOffset),
      maxHeight: height,
    })
  }, [
    align,
    alignOffset,
    applyPosition,
    floatingRef,
    getAnchor,
    horizontalFrom,
    matchAnchorWidth,
    maxHeight,
    minSpace,
    offset,
    placement,
    side,
    widthFrom,
  ])

  // v1.22.4：同步最新测量闭包到 ref（0×0 重试路径用）
  updateRef.current = update

  // 打开时与内容变化时同步测量，必须在绘制前完成
  useLayoutEffect(() => {
    if (open) {
      update()
    }
  }, [measureKey, open, update])

  /*
   * 打开期间跟踪渲染时无法预知的位置来源：浮层或触发元素尺寸变化、窗口尺寸变化、
   * 任意滚动容器滚动。对应 @floating-ui 的 autoUpdate，避免浮层停在旧位置。
   */
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const floating = floatingRef.current
    if (!floating) {
      return
    }
    const anchor = getAnchor()
    const observer = new ResizeObserver(() => update())
    observer.observe(floating)
    if (anchor) {
      observer.observe(anchor)
    }
    window.addEventListener('scroll', update, { capture: true, passive: true })
    window.addEventListener('resize', update, { passive: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
    }
  }, [floatingRef, getAnchor, open, update])

  useEffect(() => {
    if (!open) {
      setPosition(null)
    }
  }, [open])

  return { anchorRef, floatingRef, position }
}

/** 点击浮层与触发元素之外、或按 Esc 时关闭 */
export const useDismiss = (
  open: boolean,
  refs: RefObject<HTMLElement | null>[],
  onDismiss: () => void,
  { captureEscape = false }: { captureEscape?: boolean } = {}
) => {
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss
  const refsRef = useRef(refs)
  refsRef.current = refs

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      const inside = refsRef.current.some((ref) => ref.current?.contains(target))
      if (!inside) {
        onDismissRef.current()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      if (captureEscape) {
        event.stopPropagation()
      }
      onDismissRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, captureEscape)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, captureEscape)
    }
  }, [open, captureEscape])
}

/** 悬停类浮层的进出延迟：同一时间只有一个待执行的切换 */
export const useDelayedOpen = () => {
  const [open, setOpen] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const schedule = useCallback((next: boolean, delay: number) => {
    window.clearTimeout(timer.current)
    if (delay <= 0) {
      setOpen(next)
      return
    }
    timer.current = window.setTimeout(() => setOpen(next), delay)
  }, [])
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  return { open, setOpen, schedule, cancel }
}
