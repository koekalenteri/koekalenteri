import { useTheme } from '@mui/material/styles'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** The email's HTML, as rendered from its template. */
  readonly html: string
}

/**
 * An email as its recipient gets it, in a frame of its own that runs no scripts (KOE-1628). The frame
 * is always as tall as its content, and its links open in a new tab as ordinary pages of the app.
 */
export const MessagePreview = ({ html }: Props) => {
  const { i18n, t } = useTranslation()
  const { palette, typography } = useTheme()
  const [height, setHeight] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  const ruler = useRef<HTMLDivElement>(null)

  const srcDoc = useMemo(() => {
    const { fontFamily, fontSize, lineHeight } = typography.body1
    // The body scrolls sideways when a table is too wide, and the page around it never does: a scroll
    // bar that came and went with the frame's height would change the width, and so the height again.
    const style = `html{overflow:hidden}body{margin:0;overflow-x:auto;color:${palette.text.primary};font:${fontSize}/${lineHeight} ${fontFamily}}`
    return `<!DOCTYPE html><html lang="${i18n.language}"><head><base target="_blank"><style>${style}</style></head><body>${html}</body></html>`
  }, [html, i18n.language, palette, typography])

  // The page measures the content, which allow-same-origin permits; the frame itself runs nothing.
  const measure = useCallback(() => {
    const root = frame.current?.contentDocument?.documentElement
    if (root) setHeight(Math.ceil(root.getBoundingClientRect().height))
  }, [])
  // The content wraps again when the width changes. The width is observed on an element of its own,
  // whose size the height set here does not touch, so a measurement never starts another.
  useEffect(() => {
    if (!ruler.current) return
    const observer = new ResizeObserver(measure)
    observer.observe(ruler.current)
    return () => observer.disconnect()
  }, [measure])

  return (
    <>
      <div ref={ruler} />
      <iframe
        onLoad={measure}
        ref={frame}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        style={{ border: 0, display: 'block', height, width: '100%' }}
        title={t('eventManagement.sendMessageDialog.preview')}
      />
    </>
  )
}
