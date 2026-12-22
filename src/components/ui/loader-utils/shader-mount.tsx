import * as React from 'react'
import { hexToRgba, type RgbaColor } from './shaders'

export interface ShaderMountProps extends React.HTMLAttributes<HTMLDivElement> {
  fragmentShader: string
  width: number
  height: number
  speed?: number
  uniforms: {
    u_shape?: number
    u_scale?: number
    u_pxSize?: number
    u_color?: string
    u_colorFront?: string
    u_colorBack?: string
  }
}

const VERTEX_SHADER = /* glsl */ `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createProgram(gl: WebGLRenderingContext, fragSource: string): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSource)
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert)
    if (frag) gl.deleteShader(frag)
    return null
  }
  const program = gl.createProgram()
  if (!program) return null
  gl.attachShader(program, vert)
  gl.attachShader(program, frag)
  gl.linkProgram(program)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return program
}

// Single app motion contract (v0.7.8): only body.motion-off pauses animations.
// Do NOT freeze on OS prefers-reduced-motion so the live loader always moves by default.
const isMotionPaused = (): boolean => {
  if (typeof document === 'undefined' || !document.body) return false
  return document.body.classList.contains('motion-off')
}

const lerpRgba = (current: RgbaColor, target: RgbaColor, t: number): void => {
  current[0] += (target[0] - current[0]) * t
  current[1] += (target[1] - current[1]) * t
  current[2] += (target[2] - current[2]) * t
  current[3] += (target[3] - current[3]) * t
}

export function ShaderMount({
  fragmentShader,
  width,
  height,
  speed = 1,
  uniforms,
  className,
  style,
  ...props
}: ShaderMountProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const frontColor = uniforms.u_colorFront ?? uniforms.u_color ?? '#f97316'

  const targetRef = React.useRef({
    shape: uniforms.u_shape ?? 1,
    scale: uniforms.u_scale ?? 0.6,
    pxSize: uniforms.u_pxSize ?? 2,
    speed,
    color: hexToRgba(frontColor),
    colorBack: hexToRgba(uniforms.u_colorBack ?? 'transparent'),
  })

  targetRef.current = {
    shape: uniforms.u_shape ?? 1,
    scale: uniforms.u_scale ?? 0.6,
    pxSize: uniforms.u_pxSize ?? 2,
    speed,
    color: hexToRgba(frontColor),
    colorBack: hexToRgba(uniforms.u_colorBack ?? 'transparent'),
  }

  const currentRef = React.useRef<{
    shape: number
    scale: number
    color: RgbaColor
    colorBack: RgbaColor
  }>({
    shape: targetRef.current.shape,
    scale: targetRef.current.scale,
    color: [...targetRef.current.color] as RgbaColor,
    colorBack: [...targetRef.current.colorBack] as RgbaColor,
  })

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const dpr = Math.max(2, Math.min(window.devicePixelRatio || 1, 3))
    canvas.width = Math.max(1, Math.round(width * dpr))
    canvas.height = Math.max(1, Math.round(height * dpr))

    const gl =
      (canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
      }) as WebGLRenderingContext | null) ??
      (canvas.getContext('webgl', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
      }) as WebGLRenderingContext | null)

    let rafId = 0
    let disposed = false
    let lastFrameTime = performance.now()
    let animPhase = 0.65

    const observeMotionAndVisibility = (schedule: () => void) => {
      const onVisibility = () => {
        if (!document.hidden && !disposed && !isMotionPaused()) {
          lastFrameTime = performance.now()
          schedule()
        }
      }
      document.addEventListener('visibilitychange', onVisibility)

      let motionObserver: MutationObserver | null = null
      if (typeof MutationObserver !== 'undefined' && document.body) {
        motionObserver = new MutationObserver(() => {
          if (!disposed) {
            lastFrameTime = performance.now()
            schedule()
          }
        })
        motionObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['class'],
        })
      }

      return () => {
        document.removeEventListener('visibilitychange', onVisibility)
        motionObserver?.disconnect()
      }
    }

    if (gl) {
      const program = createProgram(gl, fragmentShader)
      if (program) {
        const buffer = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
        gl.bufferData(
          gl.ARRAY_BUFFER,
          new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
          gl.STATIC_DRAW
        )

        const posLoc = gl.getAttribLocation(program, 'a_position')
        const resLoc = gl.getUniformLocation(program, 'u_resolution')
        const timeLoc = gl.getUniformLocation(program, 'u_time')
        const shapeLoc = gl.getUniformLocation(program, 'u_shape')
        const scaleLoc = gl.getUniformLocation(program, 'u_scale')
        const pxSizeLoc = gl.getUniformLocation(program, 'u_pxSize')
        const colorLoc = gl.getUniformLocation(program, 'u_color')
        const backLoc = gl.getUniformLocation(program, 'u_colorBack')

        const renderWebGL = (now: number) => {
          if (disposed) return
          const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000))
          lastFrameTime = now

          const target = targetRef.current
          const curr = currentRef.current
          const lerpFactor = 1 - Math.exp(-dt * 9.0)
          lerpRgba(curr.color, target.color, lerpFactor)
          lerpRgba(curr.colorBack, target.colorBack, lerpFactor)
          curr.shape += (target.shape - curr.shape) * lerpFactor
          curr.scale += (target.scale - curr.scale) * lerpFactor

          const paused = isMotionPaused()
          if (!paused) {
            animPhase += dt * target.speed
          }

          gl.viewport(0, 0, canvas.width, canvas.height)
          gl.clearColor(0, 0, 0, 0)
          gl.clear(gl.COLOR_BUFFER_BIT)
          gl.enable(gl.BLEND)
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

          gl.useProgram(program)
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
          gl.enableVertexAttribArray(posLoc)
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

          if (resLoc) gl.uniform2f(resLoc, canvas.width, canvas.height)
          if (timeLoc) gl.uniform1f(timeLoc, animPhase)
          if (shapeLoc) gl.uniform1f(shapeLoc, target.shape)
          if (scaleLoc) gl.uniform1f(scaleLoc, curr.scale)
          if (pxSizeLoc) gl.uniform1f(pxSizeLoc, target.pxSize)
          if (colorLoc) gl.uniform4f(colorLoc, curr.color[0], curr.color[1], curr.color[2], curr.color[3])
          if (backLoc) {
            gl.uniform4f(
              backLoc,
              curr.colorBack[0],
              curr.colorBack[1],
              curr.colorBack[2],
              curr.colorBack[3]
            )
          }

          gl.drawArrays(gl.TRIANGLES, 0, 6)

          if (!paused && !document.hidden) {
            rafId = requestAnimationFrame(renderWebGL)
          }
        }

        const scheduleWebGL = () => {
          cancelAnimationFrame(rafId)
          rafId = requestAnimationFrame(renderWebGL)
        }

        const detach = observeMotionAndVisibility(scheduleWebGL)
        scheduleWebGL()

        return () => {
          disposed = true
          cancelAnimationFrame(rafId)
          detach()
          if (buffer) gl.deleteBuffer(buffer)
          gl.deleteProgram(program)
        }
      }
    }

    // Animated Canvas 2D graceful fallback (when WebGL context is unavailable)
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const render2D = (now: number) => {
      if (disposed) return
      const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000))
      lastFrameTime = now

      const target = targetRef.current
      const curr = currentRef.current
      const lerpFactor = 1 - Math.exp(-dt * 9.0)
      lerpRgba(curr.color, target.color, lerpFactor)
      lerpRgba(curr.colorBack, target.colorBack, lerpFactor)

      const paused = isMotionPaused()
      if (!paused) {
        animPhase += dt * target.speed
      }

      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)
      const cx = w / 2
      const cy = h / 2
      const pulse = paused ? 1 : 0.86 + 0.14 * Math.sin(animPhase * 3.4)
      const radius = Math.min(w, h) * 0.42 * pulse
      const r = Math.round(curr.color[0] * 255)
      const g = Math.round(curr.color[1] * 255)
      const b = Math.round(curr.color[2] * 255)
      const orbitAngle = animPhase * 2.9

      const grad = ctx.createRadialGradient(
        cx + Math.cos(orbitAngle) * radius * 0.34,
        cy + Math.sin(orbitAngle) * radius * 0.34,
        radius * 0.08,
        cx,
        cy,
        radius
      )
      grad.addColorStop(0, `rgba(255, 245, 225, ${curr.color[3]})`)
      grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${curr.color[3]})`)
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)

      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.fill()

      if (target.shape > 1.5) {
        ctx.strokeStyle = `rgba(255, 242, 225, ${curr.color[3] * 0.72})`
        ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.09)
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.arc(cx, cy, radius * 0.62, orbitAngle, orbitAngle + Math.PI * 1.15)
        ctx.stroke()
      }

      if (!paused && !document.hidden) {
        rafId = requestAnimationFrame(render2D)
      }
    }

    const schedule2D = () => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(render2D)
    }

    const detach = observeMotionAndVisibility(schedule2D)
    schedule2D()

    return () => {
      disposed = true
      cancelAnimationFrame(rafId)
      detach()
    }
  }, [fragmentShader, width, height])

  return (
    <div
      className={className}
      style={{
        width,
        height,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        ...style,
      }}
      {...props}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
        }}
      />
    </div>
  )
}
