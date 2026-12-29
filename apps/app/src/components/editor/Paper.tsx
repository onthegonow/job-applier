import { useCallback, useEffect, useRef } from 'react'
import type { I18nString } from '@pikku/react'
import { markPrompts } from '@/lib/passages'

type Fit = (doc: Document, page: HTMLElement) => void

/** A résumé as it prints, scaled to the width of what is around it. */
export function Paper({
  html,
  title,
  bind,
  onFit,
}: {
  html?: string
  title: I18nString
  bind?: (frame: HTMLIFrameElement | null) => void | (() => void)
  /** Called when the page is laid out, again after each change of size. */
  onFit: Fit
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const attach = useCallback(
    (el: HTMLIFrameElement | null) => {
      frame.current = el
      return bind?.(el)
    },
    [bind],
  )
  const fitted = useRef(onFit)
  useEffect(() => {
    fitted.current = onFit
  }, [onFit])
  useEffect(() => {
    const el = frame.current
    if (!el || !html) return
    const paper = el.parentElement!
    const fit = () => {
      const doc = el.contentDocument
      const page = doc?.querySelector<HTMLElement>('.page')
      if (!page || !doc) return
      const scale = paper.clientWidth / 816
      if (!scale) return
      el.style.height = paper.clientHeight / scale + 'px'
      el.style.transform = 'scale(' + scale + ')'
      markPrompts(doc)
      fitted.current(doc, page)
    }
    const observer = new ResizeObserver(fit)
    el.onload = () => {
      const doc = el.contentDocument!
      doc.querySelectorAll('a[href]').forEach((a) => a.removeAttribute('href'))
      observer.observe(paper)
      fit()
    }
    el.srcdoc = html
    return () => {
      observer.disconnect()
      el.onload = null
    }
  }, [html])
  return (
    <iframe
      ref={attach}
      title={title}
      sandbox="allow-same-origin"
      width="816"
      height="1056"
      className="absolute origin-top-left border-0"
    />
  )
}
