import type { ConfirmedEvent, Language, PaymentReportRow } from '../../types'
import CssBaseline from '@mui/material/CssBaseline'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { emptyEvent } from '../../__mockData__/emptyEvent'
import { getEventPaymentReport } from '../../api/payment'
import theme from '../../assets/Theme'
import { muiLocales } from '../../i18n'
import { Path } from '../../routeConfig'
import { TestProvider } from '../../test-utils/AtomProvider'
import { describeInLanguage } from '../../test-utils/language'
import { TEST_ID_TOKEN } from '../../test-utils/utils'
import { idTokenAtom } from '../state'
import EventPaymentReportPage from './EventPaymentReportPage'
import { adminEventsAtom } from './state'

vi.mock(import('../../api/payment'), async (importOriginal) => ({
  ...(await importOriginal()),
  getEventPaymentReport: vi.fn<typeof getEventPaymentReport>(),
}))

const event: ConfirmedEvent = {
  ...emptyEvent,
  endDate: '2026-08-16',
  eventType: 'NOME-B',
  id: 'event',
  location: 'Hämeenlinna',
  name: 'Elokuun koe',
  names: { en: 'August trial' },
  startDate: '2026-08-15',
  state: 'confirmed',
}

const payment: PaymentReportRow = {
  amount: 5000,
  bankReference: '7062825129',
  dogName: 'Rantakaislan Aallotar',
  event,
  handlerName: 'Olli Ohjaaja',
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event:reg-1',
  settledAt: '2026-07-20T10:15:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
}

// Three months of one trial, as no monthly report shows them together.
const rows: PaymentReportRow[] = [
  payment,
  {
    ...payment,
    bankReference: '7062825230',
    dogName: 'Metsäpolun Kaiku',
    handlerName: 'Kaisa Kouluttaja',
    payerName: 'Kaisa Kouluttaja',
    provider: 'mobilepay',
    settledAt: '2026-08-03T17:40:00.000Z',
    transactionId: 'payment-2',
  },
  {
    ...payment,
    amount: -4500,
    handlingCost: 500,
    paymentTransactionId: 'payment-1',
    settledAt: '2026-11-20T08:05:00.000Z',
    transactionId: 'refund-1',
    type: 'refund',
  },
]

/** Wide enough for the whole table, as a desktop shows it beside the open menu. */
const renderPage = async (language: Language = 'fi', width = 1600) => {
  await page.viewport(width, 1000)

  return render(
    <div data-testid="visual-root" style={{ background: '#fff', width }}>
      <ThemeProvider theme={createTheme(theme, muiLocales[language])}>
        <CssBaseline />
        <TestProvider
          initializeState={({ set }) => {
            set(idTokenAtom, TEST_ID_TOKEN)
            set(adminEventsAtom, [event])
          }}
        >
          <MemoryRouter initialEntries={[Path.admin.eventPaymentReport(event.id)]}>
            <Suspense fallback={<div>loading...</div>}>
              <Routes>
                <Route element={<EventPaymentReportPage />} path={Path.admin.eventPaymentReport()} />
              </Routes>
            </Suspense>
          </MemoryRouter>
        </TestProvider>
      </ThemeProvider>
    </div>
  )
}

it("shows a trial's payments and refunds of every month with their totals (KOE-1527)", async () => {
  vi.mocked(getEventPaymentReport).mockResolvedValue({ eventId: event.id, rows })
  const screen = await renderPage()

  await expect.element(screen.getByText('Metsäpolun Kaiku')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-payment-report')
})

it('scrolls the table in its own box on a phone (KOE-1527)', async () => {
  vi.mocked(getEventPaymentReport).mockResolvedValue({ eventId: event.id, rows })
  const screen = await renderPage('fi', 390)

  await expect.element(screen.getByRole('region', { name: 'Maksuraportti' })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-payment-report-phone')
})

it('says that the trial has no payments (KOE-1527)', async () => {
  vi.mocked(getEventPaymentReport).mockResolvedValue({ eventId: event.id, rows: [] })
  const screen = await renderPage('fi', 900)

  await expect.element(screen.getByText('Raportissa ei ole maksuja eikä palautuksia tältä kokeelta.')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-payment-report-empty')
})

// The guide's English page shows the report in English (KOE-1437).
describeInLanguage('en', () => {
  it("shows a trial's payments and refunds of every month with their totals", async () => {
    vi.mocked(getEventPaymentReport).mockResolvedValue({ eventId: event.id, rows })
    const screen = await renderPage('en')

    await expect.element(screen.getByText('Metsäpolun Kaiku')).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-payment-report-en')
  })
})
