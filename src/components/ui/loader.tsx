"use client"

import * as React from 'react'
import { cn } from '@/lib/utils'
import { ShaderMount } from '@/components/ui/loader-utils/shader-mount'
import {
  plainFragmentShader,
  blurFragmentShader,
  ditherFragmentShader,
  hexToRgba,
} from '@/components/ui/loader-utils/shaders'

type LoaderShape = 'sphere' | 'swirl' | 'ripple'
type LoaderStyle = 'plain' | 'blur' | 'dither'

const sizeConfig = {
  sm: { width: 48, height: 48 },
  default: { width: 80, height: 80 },
  lg: { width: 120, height: 120 },
}

const shapeMap: Record<LoaderShape, number> = {
  sphere: 1,
  swirl: 2,
  ripple: 3,
}

const shaderMap: Record<LoaderStyle, string> = {
  plain: plainFragmentShader,
  blur: blurFragmentShader,
  dither: ditherFragmentShader,
}

interface LoaderProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Base shape of the loader */
  shape?: LoaderShape
  /** Visual style: plain (solid), blur (soft), or dither (pixelated) */
  variant?: LoaderStyle
  /** Size preset (maps to width/height) */
  size?: keyof typeof sizeConfig
  /** Custom width (overrides size preset) */
  width?: number
  /** Custom height (overrides size preset) */
  height?: number
  /** Animation speed multiplier */
  speed?: number
  /** Primary color */
  color?: string
  /** Background color */
  colorBack?: string
}

function resolveCssColor(value: string): string {
  if (!value.includes('var(') || typeof window === 'undefined') {
    return value
  }
  const match = value.match(/var\((--[^,)]+)/)
  if (!match?.[1]) return value
  const resolved = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim()
  return resolved || value
}

export function Loader({
  shape = 'sphere',
  variant = 'dither',
  size = 'default',
  width,
  height,
  speed = 1,
  color = '#00b3ff',
  colorBack = 'transparent',
  className,
  style,
  ...props
}: LoaderProps) {
  const sizeDefaults = sizeConfig[size]
  const resolvedWidth = width ?? sizeDefaults.width
  const resolvedHeight = height ?? sizeDefaults.height

  const fragmentShader = shaderMap[variant]
  const shapeValue = shapeMap[shape]
  const scale = variant === 'blur' ? 0.86 : 0.94
  const usesCssVariables = color.includes('var(') || colorBack.includes('var(')
  const [cssVariableEpoch, setCssVariableEpoch] = React.useState(0)

  React.useEffect(() => {
    if (!usesCssVariables || typeof document === 'undefined') {
      return
    }

    const bumpCssVariableEpoch = () => {
      setCssVariableEpoch((value) => value + 1)
    }

    bumpCssVariableEpoch()

    const attributeFilter = ['class', 'style', 'data-theme']
    const observer = new MutationObserver(bumpCssVariableEpoch)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter,
    })
    if (document.body) {
      observer.observe(document.body, {
        attributes: true,
        attributeFilter,
      })
    }

    const media = window.matchMedia('(prefers-color-scheme: dark)')
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', bumpCssVariableEpoch)
    }

    return () => {
      observer.disconnect()
      if (typeof media.removeEventListener === 'function') {
        media.removeEventListener('change', bumpCssVariableEpoch)
      }
    }
  }, [usesCssVariables])

  const resolvedColor = React.useMemo(() => resolveCssColor(color), [color, cssVariableEpoch])
  const resolvedBack = React.useMemo(() => resolveCssColor(colorBack), [colorBack, cssVariableEpoch])

  // Keep valid RGBA conversion checked so CSS vars and hex strings resolve predictably
  const uniforms = React.useMemo(() => {
    hexToRgba(resolvedColor)
    return {
      u_shape: shapeValue,
      u_scale: scale,
      u_pxSize: 2,
      u_colorFront: resolvedColor,
      u_color: resolvedColor,
      u_colorBack: resolvedBack,
    }
  }, [shapeValue, scale, resolvedColor, resolvedBack])

  return (
    <ShaderMount
      data-slot="loader"
      data-loader-shape={shape}
      data-loader-variant={variant}
      data-loader-color={resolvedColor}
      fragmentShader={fragmentShader}
      width={resolvedWidth}
      height={resolvedHeight}
      speed={speed}
      uniforms={uniforms}
      className={cn(
        'inline-flex items-center justify-center overflow-hidden rounded-full select-none',
        className
      )}
      style={style}
      {...props}
    />
  )
}

export { sizeConfig }
export default Loader
