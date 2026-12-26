import type {
  Language,
  PaymentReport,
  PaymentReportRow,
  Settlement,
  SettlementReport,
  SettlementReportContent,
} from '../../types'
import CssBaseline from '@mui/material/CssBaseline'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { getPaymentReport, getSettlementReport, getSettlements } from '../../api/payment'
import theme from '../../assets/Theme'
import { locales, muiLocales } from '../../i18n'
import { TestProvider } from '../../test-utils/AtomProvider'
import { freezeClockAt } from '../../test-utils/freezeClock'
import { describeInLanguage } from '../../test-utils/language'
import { TEST_ID_TOKEN } from '../../test-utils/utils'
import { idTokenAtom } from '../state'
import PaymentReportPage from './PaymentReportPage'

freezeClockAt('2026-12-07')

const payment: PaymentReportRow = {
  amount: 5000,
  bankReference: '7062825129',
  dogName: 'Rantakaislan Aallotar',
  event: {
    endDate: '2026-11-08',
    eventType: 'NOME-B',
    id: 'event',
    name: 'Syyskoe',
    names: { en: 'Autumn trial' },
    startDate: '2026-11-07',
  },
  handlerName: 'Olli Ohjaaja',
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event:reg-1',
  settledAt: '2026-11-02T10:15:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
}

const rows: PaymentReportRow[] = [
  payment,
  {
    ...payment,
    bankReference: '7062825230',
    dogName: 'Metsäpolun Kaiku',
    duplicate: true,
    handlerName: 'Kaisa Kouluttaja',
    payerName: 'Kaisa Kouluttaja',
    provider: 'mobilepay',
    settledAt: '2026-11-03T17:40:00.000Z',
    transactionId: 'payment-2',
  },
  {
    ...payment,
    amount: -4500,
    bankReference: '7062824011',
    currentPayerName: 'Pekka Perheenjäsen',
    dogName: 'Järvenselän Tyrsky',
    event: { ...payment.event, endDate: '2026-08-15', name: 'Elokuun koe', names: {}, startDate: '2026-08-15' },
    handlerName: 'Pirjo Perheenjäsen',
    handlingCost: 500,
    payerName: undefined,
    paymentTransactionId: 'payment-0',
    provider: 'email refund',
    settledAt: '2026-11-20T08:05:00.000Z',
    transactionId: 'refund-1',
    type: 'refund',
  },
]

vi.mock(import('../../api/payment'), async (importOriginal) => ({
  ...(await importOriginal()),
  getPaymentReport: vi.fn<typeof getPaymentReport>(),
  getSettlementReport: vi.fn<typeof getSettlementReport>(),
  getSettlements: vi.fn<typeof getSettlements>(),
}))
vi.mock(import('../../api/user'), async (importOriginal) => ({
  ...(await importOriginal()),
  getUser: async () => ({ email: 'sihteeri@example.com', id: 'user', name: 'Sirpa', roles: { '1': 'secretary' } }),
}))
vi.mock(import('../../api/organizer'), async (importOriginal) => ({
  ...(await importOriginal()),
  getAdminOrganizers: async () => [{ id: '1', name: 'Hämeen Noutajat ry' }],
}))

const report = (reportRows: PaymentReportRow[], eventMissing = { payments: 0, refunds: 0 }): PaymentReport => ({
  eventMissing,
  month: '2026-11',
  organizerId: '1',
  rows: reportRows,
})

/** Wide enough for the whole table, as a desktop shows it beside the open menu. */
const renderPage = async (language: Language = 'fi', width = 1600, height = 1100) => {
  await page.viewport(width, height)

  return render(
    <div data-testid="visual-root" style={{ background: '#fff', width }}>
      <ThemeProvider theme={createTheme(theme, muiLocales[language])}>
        <CssBaseline />
        <LocalizationProvider adapterLocale={locales[language]} dateAdapter={AdapterDateFns}>
          <TestProvider initializeState={({ set }) => set(idTokenAtom, TEST_ID_TOKEN)}>
            <MemoryRouter>
              <Suspense fallback={<div>loading...</div>}>
                <PaymentReportPage />
              </Suspense>
            </MemoryRouter>
          </TestProvider>
        </LocalizationProvider>
      </ThemeProvider>
    </div>
  )
}

it("shows a club's month with its totals, a double charge and a refund (KOE-1527)", async () => {
  vi.mocked(getPaymentReport).mockResolvedValue(report(rows))
  const screen = await renderPage()

  await expect.element(screen.getByText('Ilmoittautumisen nykyinen maksaja')).toBeVisible()
  // The frozen day decides the month asked for.
  expect(getPaymentReport).toHaveBeenCalledWith('1', '2026-11', TEST_ID_TOKEN, expect.any(AbortSignal))
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report')
})

it('scrolls the table in its own box on a phone (KOE-1527)', async () => {
  vi.mocked(getPaymentReport).mockResolvedValue(report(rows))
  const screen = await renderPage('fi', 390)

  await expect.element(screen.getByRole('region', { name: 'Maksuraportti' })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-phone')
})

/** The month once one settlement's report has come: it paid the first payment and the refund, and names one payer. */
const settledRows = (): PaymentReportRow[] => {
  const paidIn = { createdAt: '2026-12-01', settledAt: '2026-12-02', settlementReference: '2612 0215 4471' }
  const [paid, twice, refunded] = rows
  return [
    { ...paid, fee: 55, reportedPayerName: 'MAKSAJA MATTI', settlement: paidIn },
    twice,
    { ...refunded, settlement: paidIn },
  ]
}

it.each([
  ['payment-report-settled', 1600],
  ['payment-report-settled-1280', 1280],
  ['payment-report-settled-phone', 390],
])(
  'shows the settlement, the fee and the name Paytrail gave where they are known: %s (KOE-1527)',
  async (name, width) => {
    vi.mocked(getPaymentReport).mockResolvedValue(report(settledRows()))
    // The narrower the page, the longer the notes make it.
    const screen = await renderPage('fi', width, 1500)

    await expect.element(screen.getByText('MAKSAJA MATTI')).toBeInTheDocument()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot(name)
  }
)

it('says that the month has no payments (KOE-1527)', async () => {
  vi.mocked(getPaymentReport).mockResolvedValue(report([]))
  const screen = await renderPage('fi', 900)

  await expect
    .element(screen.getByText('Raportissa ei ole maksuja eikä palautuksia valitulta kuukaudelta.'))
    .toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-empty')
})

it('says on a row that its entry is missing (KOE-1527)', async () => {
  const missing = { dogName: undefined, handlerName: undefined, registrationMissing: true } as const
  const [paid, , refunded] = rows
  vi.mocked(getPaymentReport).mockResolvedValue(
    report([
      paid,
      { ...paid, ...missing, transactionId: 'payment-2' },
      { ...refunded, ...missing, currentPayerName: undefined },
    ])
  )
  const screen = await renderPage()

  await expect.element(screen.getByText('Ilmoittautumista ei löydy').first()).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-registration-missing')
})

it('tells of payments and refunds whose event is missing (KOE-1527)', async () => {
  vi.mocked(getPaymentReport).mockResolvedValue(report(rows, { payments: 2, refunds: 1 }))
  const screen = await renderPage()

  await expect.element(screen.getByText(/2 maksua ja 1 palautus, joiden koetta ei löydy/)).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-event-missing')
})

it('says that the report could not be loaded (KOE-1527)', async () => {
  vi.mocked(getPaymentReport).mockRejectedValue(new Error('500'))
  const screen = await renderPage('fi', 900)

  await expect.element(screen.getByRole('alert')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-failed')
})

const settlement: Settlement = {
  createdAt: '2026-12-01',
  settledAt: '2026-12-02',
  settlementId: '20',
  settlementReference: '2612 0215 4471',
  status: 'new',
}
const receivedSettlement: Settlement = {
  ...settlement,
  receivedAt: '2026-12-03T08:15:00.000Z',
  status: 'received',
}

/** A settlement of the month's rows, one refund made in Paytrail's panel and one entry whose trial is gone. */
const settlementReport = (overrides: Partial<SettlementReportContent> = {}): SettlementReport => ({
  ...receivedSettlement,
  organizerId: '1',
  report: {
    depositObstacles: [],
    rows: rows.map((row) => ({ ...row, fee: 55 })),
    unknown: { amount: -3500, count: 1, fee: 0 },
    unlisted: { amount: 4000, count: 1, fee: 55 },
    ...overrides,
  },
})

const renderSettlement = async (
  listed: Settlement[],
  report?: SettlementReport,
  language: Language = 'fi',
  width = 1600
) => {
  vi.mocked(getPaymentReport).mockResolvedValue({
    eventMissing: { payments: 0, refunds: 0 },
    month: '2026-11',
    organizerId: '1',
    rows: [],
  })
  vi.mocked(getSettlements).mockResolvedValue(listed)
  if (report) vi.mocked(getSettlementReport).mockResolvedValue(report)
  // The notes make it longer than a month's.
  const screen = await renderPage(language, width, 1500)
  await screen.getByRole('button', { exact: true, name: language === 'fi' ? 'Tilitys' : 'Settlement' }).click()
  return screen
}

it("shows a settlement's sums, rows and fees (KOE-1527)", async () => {
  const screen = await renderSettlement([receivedSettlement], settlementReport())

  await expect.element(screen.getByRole('table', { name: 'Tilityksen summat' })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report')
})

it('scrolls the rows of a settlement in their own box on a phone (KOE-1527)', async () => {
  const screen = await renderSettlement([receivedSettlement], settlementReport(), 'fi', 390)

  await expect.element(screen.getByRole('region', { name: 'Maksuraportti' })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report-phone')
})

it("says why a settlement cannot be computed, and shows Paytrail's amount beside ours (KOE-1527)", async () => {
  const [paid, twice, refunded] = rows
  const screen = await renderSettlement(
    [receivedSettlement],
    settlementReport({
      depositObstacles: ['difference', 'amount', 'fee', 'refundItems'],
      rows: [
        { ...paid, fee: 14.4, reportedAmount: 4500 },
        { ...twice, reportedAmount: null },
        { ...refunded, fee: 14.4 },
      ],
    })
  )

  await expect.element(screen.getByRole('alert')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report-not-computable')
})

it("offers to fetch a settlement's report (KOE-1527)", async () => {
  const screen = await renderSettlement([settlement], undefined, 'fi', 900)

  await expect.element(screen.getByRole('button', { name: 'Hae raportti' })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report-not-fetched')
})

it('says that a club has no settlements (KOE-1527)', async () => {
  const screen = await renderSettlement([], undefined, 'fi', 900)

  await expect.element(screen.getByText('Paytrailissa ei ole vielä tilityksiä tälle yhdistykselle.')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report-empty')
})

// The guide's English page shows the report in English (KOE-1437).
describeInLanguage('en', () => {
  it("shows a club's month with its totals, a double charge and a refund", async () => {
    vi.mocked(getPaymentReport).mockResolvedValue(report(rows))
    const screen = await renderPage('en')

    await expect.element(screen.getByText("The entry's current payer")).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-report-en')
  })

  it("shows a settlement's sums, rows and fees", async () => {
    const screen = await renderSettlement([receivedSettlement], settlementReport(), 'en')

    await expect.element(screen.getByRole('table', { name: "The settlement's totals" })).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('settlement-report-en')
  })
})
