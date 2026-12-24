import type { SyntheticEvent } from 'react'
import { useTheme } from '@mui/material/styles'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** The email's HTML, as rendered from its template. */
  readonly html: string
}

/**
 * An email as its recipient gets it, in a frame of its own that runs no scripts (KOE-1628). The frame
 * grows to its content, and its links open in a new tab as ordinary pages of the app.
 */
export const MessagePreview = ({ html }: Props) => {
  const { i18n, t } = useTranslation()
  const { palette, typography } = useTheme()
  const [height, setHeight] = useState(0)

  const srcDoc = useMemo(() => {
    const { fontFamily, fontSize, lineHeight } = typography.body1
    const style = `body{margin:0;color:${palette.text.primary};font:${fontSize}/${lineHeight} ${fontFamily}}`
    return `<!DOCTYPE html><html lang="${i18n.language}"><head><base target="_blank"><style>${style}</style></head><body>${html}</body></html>`
  }, [html, i18n.language, palette, typography])

  // The page measures the content, which allow-same-origin permits; the frame itself runs nothing.
  const handleLoad = useCallback(({ currentTarget }: SyntheticEvent<HTMLIFrameElement>) => {
    const root = currentTarget.contentDocument?.documentElement
    if (root) setHeight(Math.ceil(root.getBoundingClientRect().height))
  }, [])

  return (
    <iframe
      onLoad={handleLoad}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      style={{ border: 0, display: 'block', height, width: '100%' }}
      title={t('eventManagement.sendMessageDialog.preview')}
    />
  )
}
