import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type * as ThreeNS from 'three'
import { useTranslate } from '../../i18n/index.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import type { FilePreviewSource } from '../files/filePreviewState.js'
import styles from './ModelViewer3D.module.css'

/**
 * Model Viewer 3D（v9.7.1 · 用户规格：现代 glTF 查看器 + Draco/KTX2）：
 * - 格式（真实解析，绝不假装）：.glb / .gltf（GLTFLoader + DRACOLoader +
 *   KTX2Loader + Meshopt —— 压缩模型照样加载）、.obj（OBJLoader）、.stl（STLLoader）；
 *   .fbx / .usdz 不支持就如实说，不挂羊头；
 * - 交互：轨道控制（旋转 / 缩放 / 平移 + 阻尼）、重置视角、自动旋转开关、
 *   网格地面开关、线框 / 法线 / 原始材质三态渲染、三档灯光（工作室 / 柔和 / 戏剧）；
 * - 信息：顶点 / 三角面 / 网格 / 材质计数、文件大小、下载按钮；
 * - 失败：真实错误信息 + 修复提示（例如 .gltf 引用外部 .bin → 建议转 .glb）；
 * - 性能：three.js 全部懒加载（异步 chunk），主包不背 600KB；加载大文件显示百分比。
 */

type ViewerStats = { vertices: number; triangles: number; meshes: number; materials: number }
type RenderMode = 'original' | 'wireframe' | 'normals'
type LightPreset = 'studio' | 'soft' | 'dramatic'

const SUPPORTED_EXT = /\.(glb|gltf|obj|stl)$/i

export const is3DModelFile = (name: string): boolean => SUPPORTED_EXT.test(name.toLowerCase())

/** 解码器目录：相对页面 baseURI（dev 与静态部署同构 —— rspack Copy 到 static/three/） */
const decoderBase = (): string => {
  try {
    return new URL('static/three/', document.baseURI).href
  } catch {
    return 'static/three/'
  }
}

/** 任意预览源 → 字节（file / blobUrl / text 三型统一为 ArrayBuffer） */
const sourceToBuffer = async (source: FilePreviewSource): Promise<ArrayBuffer> => {
  if (source.file) {
    return source.file.arrayBuffer()
  }
  if (source.blobUrl) {
    const response = await fetch(source.blobUrl)
    return response.arrayBuffer()
  }
  if (source.text !== undefined) {
    return new TextEncoder().encode(source.text).buffer as ArrayBuffer
  }
  throw new Error('no content')
}

const formatCount = (value: number): string =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1_000
      ? `${(value / 1_000).toFixed(1)}K`
      : String(value)

export const ModelViewer3D = memo(function ModelViewer3D({ source }: { source: FilePreviewSource }) {
  const t = useTranslate()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [progress, setProgress] = useState<number | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [stats, setStats] = useState<ViewerStats | null>(null)
  const [renderMode, setRenderMode] = useState<RenderMode>('original')
  const [lightPreset, setLightPreset] = useState<LightPreset>('studio')
  const [autoRotate, setAutoRotate] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  /** 惰性句柄（three 全部动态 import，组件卸载后不可再触） */
  const apiRef = useRef<{
    setRenderMode: (mode: RenderMode) => void
    setLightPreset: (preset: LightPreset) => void
    setAutoRotate: (on: boolean) => void
    setShowGrid: (on: boolean) => void
    resetView: () => void
  } | null>(null)

  const downloadUrl = useMemo(() => {
    if (source.blobUrl) {
      return source.blobUrl
    }
    if (source.file) {
      return URL.createObjectURL(source.file)
    }
    if (source.text !== undefined) {
      return URL.createObjectURL(new Blob([source.text]))
    }
    return null
  }, [source.blobUrl, source.file, source.text])
  useEffect(() => {
    return () => {
      if (downloadUrl && !source.blobUrl && downloadUrl.startsWith('blob:')) {
        URL.revokeObjectURL(downloadUrl)
      }
    }
  }, [downloadUrl, source.blobUrl])

  const ext = getExtension(source.name).toLowerCase()

  // ---------- 主加载效果（three 懒加载 + 场景装配 + 清理） ----------
  useEffect(() => {
    let disposed = false
    let cleanupScene: (() => void) | null = null
    const host = hostRef.current
    if (!host || !SUPPORTED_EXT.test(source.name.toLowerCase())) {
      setPhase('error')
      setErrorText(t('viewer3dUnsupported'))
      return
    }
    setPhase('loading')
    setProgress(null)

    const boot = async () => {
      // three 全家桶动态加载（异步 chunk —— 不进主包）
      const [THREE, controlsMod, gltfMod, dracoMod, ktx2Mod, objMod, stlMod, meshoptMod] = await Promise.all([
        import('three'),
        import('three/examples/jsm/controls/OrbitControls.js'),
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/loaders/DRACOLoader.js'),
        import('three/examples/jsm/loaders/KTX2Loader.js'),
        import('three/examples/jsm/loaders/OBJLoader.js'),
        import('three/examples/jsm/loaders/STLLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
      ])
      if (disposed) {
        return
      }
      const { OrbitControls } = controlsMod
      const { GLTFLoader } = gltfMod
      const { DRACOLoader } = dracoMod
      const { KTX2Loader } = ktx2Mod
      const { OBJLoader } = objMod
      const { STLLoader } = stlMod
      const { MeshoptDecoder } = meshoptMod

      // ---- 渲染器 / 场景 / 相机 ----
      const width = Math.max(1, host.clientWidth)
      const height = Math.max(1, host.clientHeight)
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
      renderer.setSize(width, height)
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      renderer.toneMappingExposure = 1.05
      host.appendChild(renderer.domElement)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 2000)
      const controls = new OrbitControls(camera, renderer.domElement)
      controls.enableDamping = true
      controls.dampingFactor = 0.08

      // ---- 灯光（三档预设，可切换） ----
      const lightRig = new THREE.Group()
      const ambient = new THREE.AmbientLight(0xffffff, 1.0)
      const keyLight = new THREE.DirectionalLight(0xffffff, 2.2)
      keyLight.position.set(4, 6, 5)
      const fillLight = new THREE.DirectionalLight(0xbfd4ff, 0.7)
      fillLight.position.set(-5, 2, 3)
      const rimLight = new THREE.DirectionalLight(0xffffff, 0.9)
      rimLight.position.set(-2, 4, -6)
      const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x2b2f36, 0.8)
      lightRig.add(ambient, keyLight, fillLight, rimLight, hemi)
      scene.add(lightRig)

      const applyLights = (preset: LightPreset) => {
        if (preset === 'studio') {
          ambient.intensity = 0.9
          keyLight.intensity = 2.2
          fillLight.intensity = 0.7
          rimLight.intensity = 0.9
          hemi.intensity = 0.55
        } else if (preset === 'soft') {
          ambient.intensity = 1.35
          keyLight.intensity = 1.1
          fillLight.intensity = 0.9
          rimLight.intensity = 0.35
          hemi.intensity = 1.0
        } else {
          ambient.intensity = 0.25
          keyLight.intensity = 3.4
          fillLight.intensity = 0.15
          rimLight.intensity = 1.6
          hemi.intensity = 0.2
        }
      }
      applyLights(lightPreset)

      // ---- 地面网格（比例尺随模型尺寸） ----
      let grid: ThreeNS.GridHelper | null = null

      // ---- 模型加载 ----
      const dracoLoader = new DRACOLoader()
      dracoLoader.setDecoderPath(`${decoderBase()}draco/`)
      const ktx2Loader = new KTX2Loader()
      ktx2Loader.setTranscoderPath(`${decoderBase()}basis/`)
      ktx2Loader.detectSupport(renderer)

      const buffer = await sourceToBuffer(source)
      if (disposed) {
        // v1.6.0（根修 M1）：早退同样释放半成品 —— 旧实现直接 return，渲染器 /
        // 画布 / 控制器成了孤儿（快速切换两个模型文件时每次泄漏一个 WebGL 上下文）
        renderer.dispose()
        renderer.domElement.remove()
        controls.dispose()
        return
      }
      const parse = (): Promise<ThreeNS.Object3D> =>
        new Promise((resolve, reject) => {
          if (ext === 'glb' || ext === 'gltf') {
            const loader = new GLTFLoader()
            loader.setDRACOLoader(dracoLoader)
            loader.setKTX2Loader(ktx2Loader)
            loader.setMeshoptDecoder(MeshoptDecoder)
            loader.parse(
              buffer,
              '',
              (gltf) => resolve(gltf.scene),
              (error) => reject(error ?? new Error('glTF parse failed'))
            )
          } else if (ext === 'obj') {
            try {
              resolve(new OBJLoader().parse(new TextDecoder().decode(buffer)))
            } catch (error) {
              reject(error instanceof Error ? error : new Error('OBJ parse failed'))
            }
          } else {
            try {
              const geometry = new STLLoader().parse(buffer)
              geometry.computeVertexNormals()
              const material = new THREE.MeshStandardMaterial({ color: 0xb8c2cc, metalness: 0.15, roughness: 0.55 })
              resolve(new THREE.Mesh(geometry, material))
            } catch (error) {
              reject(error instanceof Error ? error : new Error('STL parse failed'))
            }
          }
        })

      const model = await parse()
      if (disposed) {
        // v1.6.0（根修 M1）：同上 —— 解析完成才被卸载的路径也必须清理
        renderer.dispose()
        renderer.domElement.remove()
        controls.dispose()
        dracoLoader.dispose()
        ktx2Loader.dispose()
        return
      }

      // ---- 统计 + 取景 ----
      const collectStats = (root: ThreeNS.Object3D): ViewerStats => {
        let vertices = 0
        let triangles = 0
        let meshes = 0
        const materialSet = new Set<ThreeNS.Material>()
        root.traverse((child: ThreeNS.Object3D) => {
          const mesh = child as ThreeNS.Mesh
          if (!mesh.isMesh || !mesh.geometry) {
            return
          }
          meshes += 1
          const position = mesh.geometry.getAttribute('position')
          if (position) {
            vertices += position.count
          }
          if (mesh.geometry.index) {
            triangles += mesh.geometry.index.count / 3
          } else if (position) {
            triangles += position.count / 3
          }
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const material of materials) {
            if (material) {
              materialSet.add(material)
            }
          }
        })
        return { vertices, triangles: Math.round(triangles), meshes, materials: materialSet.size }
      }
      setStats(collectStats(model))

      const box = new THREE.Box3().setFromObject(model)
      const size = box.getSize(new THREE.Vector3())
      const center = box.getCenter(new THREE.Vector3())
      const radius = Math.max(size.length() / 2, 0.001)
      model.position.sub(center)
      scene.add(model)
      grid = new THREE.GridHelper(radius * 4, 20, 0x5b6470, 0x363b44)
      grid.position.y = -size.y / 2
      grid.visible = showGrid
      scene.add(grid)

      const frame = () => {
        const distance = radius / Math.sin((camera.fov * Math.PI) / 360) * 1.25
        camera.position.set(distance * 0.72, distance * 0.55, distance * 0.9)
        camera.near = radius / 200
        camera.far = radius * 120
        camera.updateProjectionMatrix()
        controls.target.set(0, 0, 0)
        controls.update()
      }
      frame()

      // ---- 渲染模式（原始 / 线框 / 法线） ----
      const normalMaterial = new THREE.MeshNormalMaterial({ flatShading: false })
      const materialBackup = new Map<ThreeNS.Mesh, ThreeNS.Material | ThreeNS.Material[]>()
      // v1.6.0（根修）：线框克隆缓存 —— 旧实现每次切到 wireframe 都对每个网格
      // clone 一份 MeshStandardMaterial 且从不释放（反复切换 = GPU 材质泄漏）。
      // 现在每个网格只克隆一次，cleanupScene 统一释放。
      const wireframeCache = new Map<ThreeNS.Mesh, ThreeNS.MeshStandardMaterial>()
      const applyRenderMode = (mode: RenderMode) => {
        model.traverse((child: ThreeNS.Object3D) => {
          const mesh = child as ThreeNS.Mesh
          if (!mesh.isMesh) {
            return
          }
          if (mode === 'original') {
            const backup = materialBackup.get(mesh)
            if (backup !== undefined) {
              mesh.material = backup
            }
          } else {
            if (!materialBackup.has(mesh)) {
              materialBackup.set(mesh, mesh.material)
            }
            if (mode === 'normals') {
              mesh.material = normalMaterial
            } else {
              let wireMaterial = wireframeCache.get(mesh)
              if (!wireMaterial) {
                const original = materialBackup.get(mesh)
                const base = Array.isArray(original) ? original[0] : original
                wireMaterial = (
                  base instanceof THREE.MeshStandardMaterial
                    ? base.clone()
                    : new THREE.MeshStandardMaterial({ color: 0x9fb3c8 })
                ) as ThreeNS.MeshStandardMaterial
                wireMaterial.wireframe = true
                wireframeCache.set(mesh, wireMaterial)
              }
              mesh.material = wireMaterial
            }
          }
        })
      }
      applyRenderMode(renderMode)

      // ---- 控制句柄 ----
      apiRef.current = {
        setRenderMode: (mode) => applyRenderMode(mode),
        setLightPreset: (preset) => applyLights(preset),
        setAutoRotate: (on) => {
          controls.autoRotate = on
          controls.autoRotateSpeed = 2.4
        },
        setShowGrid: (on) => {
          if (grid) {
            grid.visible = on
          }
        },
        resetView: frame,
      }

      // ---- 渲染循环 + 自适应尺寸 ----
      let raf = 0
      const tick = () => {
        controls.update()
        renderer.render(scene, camera)
        raf = requestAnimationFrame(tick)
      }
      tick()
      const resize = () => {
        const w = Math.max(1, host.clientWidth)
        const h = Math.max(1, host.clientHeight)
        renderer.setSize(w, h)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
      }
      const observer = new ResizeObserver(resize)
      observer.observe(host)

      setProgress(null)
      setPhase('ready')

      cleanupScene = () => {
        cancelAnimationFrame(raf)
        observer.disconnect()
        controls.dispose()
        // 几何 / 材质 / 纹理逐个释放（防内存泄漏）
        scene.traverse((child: ThreeNS.Object3D) => {
          const mesh = child as ThreeNS.Mesh
          if (mesh.isMesh) {
            mesh.geometry?.dispose()
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
            for (const material of materials) {
              material?.dispose()
            }
          }
        })
        normalMaterial.dispose()
        for (const wireMaterial of wireframeCache.values()) {
          wireMaterial.dispose()
        }
        wireframeCache.clear()
        dracoLoader.dispose()
        ktx2Loader.dispose()
        renderer.dispose()
        renderer.domElement.remove()
      }
    }

    boot().catch((error: unknown) => {
      if (disposed) {
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      // .gltf 引用外部 .bin / 纹理时的典型失败 —— 给出诚实可行的修复提示
      const hint = /\.bin|external|fetch|undefined/i.test(message)
        ? ` ${t('viewer3dExternalHint')}`
        : /\.draco|DRACO/i.test(message)
          ? ` ${t('viewer3dDecoderHint')}`
          : ''
      setPhase('error')
      setErrorText(`${message || t('viewer3dError')}${hint}`)
    })

    return () => {
      disposed = true
      apiRef.current = null
      cleanupScene?.()
    }
    // 每个源只装配一次；模式切换走 apiRef 句柄（不重建场景）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source])

  return (
    <div className={styles.wrap}>
      {phase === 'loading' ? (
        <div className={styles.notice}>
          <span className={styles.spinner} aria-hidden />
          <span>{t('viewer3dLoading')}</span>
          {progress !== null ? <span className={styles.progress}>{progress}%</span> : null}
        </div>
      ) : null}
      {phase === 'error' ? (
        <div className={styles.errorCard}>
          <svg viewBox="0 0 24 24" className={styles.errorIcon} aria-hidden>
            <path d="M12 3l9.5 16.5H2.5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M12 9.5v4.5M12 16.6v.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
          <div className={styles.errorTitle}>{t('viewer3dErrorTitle')}</div>
          <div className={styles.errorText}>{errorText}</div>
          {downloadUrl ? (
            <a className={styles.downloadLink} href={downloadUrl} download={source.name}>
              {t('viewer3dDownload')}
            </a>
          ) : null}
        </div>
      ) : null}
      <div
        ref={hostRef}
        className={styles.viewport}
        style={{ visibility: phase === 'ready' ? 'visible' : 'hidden' }}
        role="img"
        aria-label={source.name}
      />
      {phase === 'ready' ? (
        <>
          {/* 工具条：渲染模式 / 灯光 / 视角 */}
          <div className={styles.toolbar} role="toolbar" aria-label={t('viewer3dToolbar')}>
            <div className={styles.toolGroup} role="group" aria-label={t('viewer3dModeLabel')}>
              {(['original', 'wireframe', 'normals'] as RenderMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={styles.toolBtn + (renderMode === mode ? ` ${styles.toolBtnActive}` : '')}
                  onClick={() => {
                    setRenderMode(mode)
                    apiRef.current?.setRenderMode(mode)
                  }}
                >
                  {t(`viewer3dMode${mode === 'original' ? 'Original' : mode === 'wireframe' ? 'Wireframe' : 'Normals'}` as never)}
                </button>
              ))}
            </div>
            <div className={styles.toolGroup} role="group" aria-label={t('viewer3dLightLabel')}>
              {(['studio', 'soft', 'dramatic'] as LightPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={styles.toolBtn + (lightPreset === preset ? ` ${styles.toolBtnActive}` : '')}
                  onClick={() => {
                    setLightPreset(preset)
                    apiRef.current?.setLightPreset(preset)
                  }}
                >
                  {t(`viewer3dLight${preset === 'studio' ? 'Studio' : preset === 'soft' ? 'Soft' : 'Dramatic'}` as never)}
                </button>
              ))}
            </div>
            <div className={styles.toolGroup} role="group" aria-label={t('viewer3dViewLabel')}>
              <button
                type="button"
                className={styles.toolBtn + (autoRotate ? ` ${styles.toolBtnActive}` : '')}
                aria-pressed={autoRotate}
                onClick={() => {
                  const next = !autoRotate
                  setAutoRotate(next)
                  apiRef.current?.setAutoRotate(next)
                }}
              >
                {t('viewer3dAutoRotate')}
              </button>
              <button
                type="button"
                className={styles.toolBtn + (showGrid ? ` ${styles.toolBtnActive}` : '')}
                aria-pressed={showGrid}
                onClick={() => {
                  const next = !showGrid
                  setShowGrid(next)
                  apiRef.current?.setShowGrid(next)
                }}
              >
                {t('viewer3dGrid')}
              </button>
              <button type="button" className={styles.toolBtn} onClick={() => apiRef.current?.resetView()}>
                {t('viewer3dReset')}
              </button>
            </div>
            {downloadUrl ? (
              <a className={styles.toolBtn + ` ${styles.downloadBtn}`} href={downloadUrl} download={source.name}>
                {t('viewer3dDownload')}
              </a>
            ) : null}
          </div>
          {/* 统计条：顶点 / 三角面 / 网格 / 材质 + 文件大小 */}
          <div className={styles.statsBar}>
            {stats ? (
              <>
                <span>{t('viewer3dStatVertices', { n: formatCount(stats.vertices) })}</span>
                <span>{t('viewer3dStatTriangles', { n: formatCount(stats.triangles) })}</span>
                <span>{t('viewer3dStatMeshes', { n: String(stats.meshes) })}</span>
                <span>{t('viewer3dStatMaterials', { n: String(stats.materials) })}</span>
              </>
            ) : null}
            {source.size !== undefined ? <span>{formatSize(source.size)}</span> : null}
            <span className={styles.hint}>{t('viewer3dHint')}</span>
          </div>
        </>
      ) : null}
    </div>
  )
})
