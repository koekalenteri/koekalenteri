import { ThemeProvider } from '@mui/material/styles'
import { render } from 'vitest-browser-react'
import theme from '@/assets/Theme'
import { MessagePreview } from './MessagePreview'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const preview = (html: string, width = 600) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width }}>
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

/** Whether the frame has loaded the text and is exactly as tall as its content. */
const fits = (frame: HTMLIFrameElement, text: string) => {
  const root = frame.contentDocument?.documentElement
  return root?.textContent?.includes(text) && Math.ceil(root.getBoundingClientRect().height) === frame.clientHeight
}

it('grows and shrinks with its content, never collapsing between the two', async () => {
  const screen = await render(preview('<p>x</p>'))
  const frame = frameOf(screen.getByTitle('Esikatselu').element())
  await expect.poll(() => fits(frame, 'x')).toBe(true)
  const short = frame.clientHeight
  const heights: string[] = []
  const styles = new MutationObserver(() => heights.push(frame.style.height))
  styles.observe(frame, { attributeFilter: ['style'] })

  await screen.rerender(preview('<p>pitkä</p>'.repeat(30)))
  await expect.poll(() => fits(frame, 'pitkä')).toBe(true)
  expect(frame.clientHeight).toBeGreaterThan(short * 10)

  await screen.rerender(preview('<p>lyhyt</p>'))
  await expect.poll(() => fits(frame, 'lyhyt')).toBe(true)
  expect(frame.clientHeight).toBe(short)

  styles.disconnect()
  expect(heights).toHaveLength(2)
})

it('lets content wider than the frame be scrolled sideways', async () => {
  const screen = await render(preview('<div style="width: 900px">leveä</div>'))
  const frame = frameOf(screen.getByTitle('Esikatselu').element())
  await expect.poll(() => fits(frame, 'leveä')).toBe(true)
  const body = frame.contentDocument?.body
  body?.scrollTo({ left: 300 })
  expect(body?.scrollLeft).toBe(300)
})

it('follows its content when the width changes', async () => {
  const text = 'Ilmoittautumisesi on vastaanotettu. '.repeat(40)
  const screen = await render(preview(text, 900))
  const frame = frameOf(screen.getByTitle('Esikatselu').element())
  await expect.poll(() => fits(frame, 'vastaanotettu')).toBe(true)
  const wide = frame.clientHeight

  await screen.rerender(preview(text, 400))
  await expect.poll(() => frame.clientWidth).toBe(400)
  await expect.poll(() => fits(frame, 'vastaanotettu')).toBe(true)
  expect(frame.clientHeight).toBeGreaterThan(wide * 1.5)

  await screen.rerender(preview(text, 900))
  await expect.poll(() => frame.clientHeight).toBe(wide)
  expect(fits(frame, 'vastaanotettu')).toBe(true)
})
