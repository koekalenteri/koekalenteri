import type { EntryEvent } from './types'
import { TZDate } from '@date-fns/tz'
import { ThemeProvider } from '@mui/material/styles'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { render } from 'vitest-browser-react'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { TIME_ZONE } from '@/lib/day'
import EntrySection from './EntrySection'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width: 1000 }}>
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        {children}
      </LocalizationProvider>
    </ThemeProvider>
  </div>
)

// Pinned dates: the section renders the entry period, so nothing may follow the clock.
const event: EntryEvent = {
  createdAt: new TZDate('2026-03-01', TIME_ZONE),
  entryEndDate: '2026-05-17',
  entryStartDate: '2026-04-25',
  priority: ['member'],
  restrictions: ['member', '111', '122'],
  startDate: '2026-06-06',
}

it('shows the entry restrictions as chips below the priorities (KOE-524)', async () => {
  const screen = await render(
    <Frame>
      <EntrySection event={event} open />
    </Frame>
  )

  await expect.element(screen.getByRole('combobox', { name: 'Rajoitukset' })).toBeVisible()
  await expect.element(screen.getByText('labradorinnoutaja')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('entry-section-restrictions')
})

it('locks the entry start, and says why, when an early-bird rate counts from it (KOE-1568)', async () => {
  const screen = await render(
    <Frame>
      <EntrySection entryStartLocked event={event} open />
    </Frame>
  )

  await expect.element(screen.getByText(/early bird -hinta lasketaan siitä/)).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('entry-section-start-locked')
})
