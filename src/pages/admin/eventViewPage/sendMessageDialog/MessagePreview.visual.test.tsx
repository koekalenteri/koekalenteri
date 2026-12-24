import { ThemeProvider } from '@mui/material/styles'
import { render } from 'vitest-browser-react'
import theme from '@/assets/Theme'
import { MessagePreview } from './MessagePreview'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const preview = (html: string) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width: 600 }}>
    <ThemeProvider theme={theme}>
      <MessagePreview html={html} />
    </ThemeProvider>
  </div>
)

const EMAIL = `<h1>Ilmoittautumisen vahvistus</h1>
<p>Hei! Ilmoittautumisesi on <strong>vastaanotettu</strong>.</p>
<table><tbody><tr><td>Koira</td><td>Dog Name 10</td></tr><tr><td>Luokka</td><td>ALO</td></tr></tbody></table>
<p><a href="/r/event/registration?from=admin">Katso ilmoittautumisen tiedot</a></p>`

const frameOf = (element: Element) => {
  if (!(element instanceof HTMLIFrameElement)) throw new Error('not a frame')
  return element
}

it('shows the email in the app font, as tall as it is', async () => {
  const screen = await render(preview(EMAIL))

  await expect.poll(() => frameOf(screen.getByTitle('Esikatselu').element()).clientHeight).toBeGreaterThan(150)
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('message-preview')
})

it('grows and shrinks with its content, never needing to scroll', async () => {
  const screen = await render(preview('<p>x</p>'))
  const frame = frameOf(screen.getByTitle('Esikatselu').element())
  const fits = (text: string) => {
    const root = frame.contentDocument?.documentElement
    return root?.textContent?.includes(text) && root.scrollHeight === frame.clientHeight
  }
  await expect.poll(() => fits('x')).toBe(true)
  const short = frame.clientHeight

  await screen.rerender(preview('<p>pitkä</p>'.repeat(30)))
  await expect.poll(() => fits('pitkä')).toBe(true)
  expect(frame.clientHeight).toBeGreaterThan(short * 10)

  await screen.rerender(preview('<p>lyhyt</p>'))
  await expect.poll(() => fits('lyhyt')).toBe(true)
  expect(frame.clientHeight).toBe(short)
})
