import { useEffect, useRef, useState } from 'react'

const MAX_WAIT = 180
const TIME_CONSUMING_RATE = 0.8

export const useThrottleMarkdownRender = (content: string, enable: boolean) => {
  const startRef = useRef(performance.now())
  const updatableAtRef = useRef(0)
  const [output, setOutput] = useState(content)

  useEffect(() => {
    const now = performance.now()
    updatableAtRef.current =
      now + Math.min(MAX_WAIT, (now - startRef.current) * TIME_CONSUMING_RATE)
  }, [output])

  useEffect(() => {
    if (!enable) {
      return
    }
    const update = () => {
      startRef.current = performance.now()
      setOutput(content)
    }
    const delay = updatableAtRef.current - performance.now()
    if (delay <= 0) {
      update()
      return
    }
    const timer = setTimeout(update, delay)
    return () => clearTimeout(timer)
  }, [content, enable])

  return enable ? output : content
}
