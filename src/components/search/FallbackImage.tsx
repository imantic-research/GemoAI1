import { CSSProperties, ReactNode, memo, useState } from 'react'

export const FallbackImage = memo(function FallbackImage({
  src,
  fallback,
  className,
  imgClassName,
  skeletonClassName,
  fallbackClassName,
  style,
}: {
  src: string
  fallback: ReactNode
  className: string
  imgClassName: string
  skeletonClassName: string
  fallbackClassName: string
  style: CSSProperties | undefined
}) {
  const [loadResult, setLoadResult] = useState<'loading' | 'error' | 'loaded'>(
    src ? 'loading' : 'error'
  )

  return (
    <div className={className} style={style}>
      {loadResult !== 'error' ? (
        <img
          src={src}
          alt=""
          onLoad={() => setLoadResult('loaded')}
          onError={() => setLoadResult('error')}
          style={{ display: loadResult === 'loaded' ? 'block' : 'none' }}
          className={imgClassName}
        />
      ) : null}
      {loadResult === 'error' ? <div className={fallbackClassName}>{fallback}</div> : null}
      {loadResult === 'loading' ? <div className={skeletonClassName} /> : null}
    </div>
  )
})
