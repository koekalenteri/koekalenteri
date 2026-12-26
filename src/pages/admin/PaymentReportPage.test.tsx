import type { PaymentReport, PaymentReportRow } from '../../types'
import { ThemeProvider } from '@mui/material'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { screen, within } from '@testing-library/react'
import { Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { getAdminOrganizers } from '../../api/organizer'
import { getPaymentReport } from '../../api/payment'
import { getUser } from '../../api/user'
import theme from '../../assets/Theme'
import { locales } from '../../i18n'
import { reportError } from '../../lib/client/error'
import { downloadXlsx } from '../../lib/client/xlsx'
import { describeWithTranslations } from '../../test-utils/language'
import {
  flushPromises,
  renderSuspendedWithUserEvents,
  runPendingTimers,
  TEST_ID_TOKEN,
  typeDateKeyByKey,
} from '../../test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import { idTokenAtom } from '../state'
import PaymentReportPage from './PaymentReportPage'

// The file's other tests read keys; the English one reads the app's real English (KOE-1773).
vi.mock('react-i18next', async (importOriginal) =>
  (await import('../../test-utils/language')).spyOnUseTranslation(importOriginal)
)
vi.mock('../../api/organizer')
vi.mock('../../api/payment')
vi.mock('../../api/user')
vi.mock('../../lib/client/error', () => ({ reportError: vi.fn() }))
vi.mock('../../lib/client/xlsx', () => ({ downloadXlsx: vi.fn().mockResolvedValue(undefined) }))

// Already December in Finland and still November in UTC, so the month before is November only in
// Finnish time.
const NOW = new Date('2026-11-30T22:30:00.000Z')

const payment: PaymentReportRow = {
  amount: 5000,
  bankReference: '12344',
  dogName: 'Testikoira',
  event: { endDate: '2026-11-08', eventType: 'NOME-B', id: 'event', name: 'Syyskoe', startDate: '2026-11-07' },
  handlerName: 'Olli Ohjaaja',
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event:reg',
  settledAt: '2026-11-02T10:00:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
}
const refund: PaymentReportRow = {
  ...payment,
  amount: -4500,
  currentPayerName: 'Uusi Maksaja',
  handlingCost: 500,
  payerName: undefined,
  paymentTransactionId: 'payment-1',
  settledAt: '2026-11-20T10:00:00.000Z',
  transactionId: 'refund-1',
  type: 'refund',
}

const NONE_MISSING = { payments: 0, refunds: 0 }

const answerWith = (rows: PaymentReportRow[], eventMissing: PaymentReport['eventMissing'] = NONE_MISSING) =>
  vi
    .mocked(getPaymentReport)
    .mockImplementation(async (organizerId, month) => ({ eventMissing, month, organizerId, rows }))

const secretaryOf = (...organizerIds: string[]) =>
  vi.mocked(getUser).mockResolvedValue({
    email: 'sihteeri@example.com',
    id: 'user',
    name: 'Sirpa Sihteeri',
    roles: Object.fromEntries(organizerIds.map((id) => [id, 'secretary'])),
  })

const renderPage = async () => {
  const result = await renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider adapterLocale={locales.fi} dateAdapter={AdapterDateFns}>
        <Provider initializeState={({ set }) => set(idTokenAtom, TEST_ID_TOKEN)}>
          <MemoryRouter>
            <AppSnackbarProvider>
              <Suspense fallback={<div>loading...</div>}>
                <PaymentReportPage />
              </Suspense>
            </AppSnackbarProvider>
          </MemoryRouter>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
  await flushPromises()
  return result
}

// The minus sign and the space before the euro sign are the Finnish format's own.
const plainText = ({ textContent }: HTMLElement) => textContent?.replaceAll('−', '-').replaceAll(/\s/g, ' ')

const totalLines = () =>
  within(screen.getByRole('table', { name: 'paymentReport.totals.title' }))
    .getAllByRole('row')
    .map(plainText)

const missingNote = () => screen.queryByText(/^paymentReport\.eventMissing\.note/)

const downloadButton = () => screen.queryByRole('button', { name: 'paymentReport.download' })

describe('PaymentReportPage', () => {
  beforeAll(() => vi.useFakeTimers({ now: NOW }))
  beforeEach(() => {
    vi.setSystemTime(NOW)
    answerWith([payment, refund])
    secretaryOf('1')
  })
  afterEach(() => runPendingTimers())
  afterAll(() => vi.useRealTimers())

  it("opens on the only club and on Finland's previous month", async () => {
    await renderPage()

    expect(getPaymentReport).toHaveBeenCalledTimes(1)
    expect(getPaymentReport).toHaveBeenCalledWith('1', '2026-11', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(screen.getByRole('combobox', { name: 'organization' })).toHaveValue('Järjestäjä 1')
    expect(screen.getByRole('group', { name: 'paymentReport.month' })).toBeInTheDocument()
  })

  it('sums the payments, the refunds and the net, with the handling fees kept apart', async () => {
    await renderPage()

    expect(totalLines()).toEqual([
      'paymentReport.totals.payments (1)50,00 €',
      'paymentReport.totals.refunds (1)-45,00 €',
      'paymentReport.totals.net5,00 €',
      'paymentReport.totals.handlingCost5,00 €',
    ])
    expect(screen.getByText('paymentReport.notes.refundsInProgress')).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.panelRefunds')).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.paytrailFees')).toBeInTheDocument()
  })

  it('sums no refunds to zero without a minus sign', async () => {
    answerWith([payment])
    await renderPage()

    expect(totalLines()).toContain('paymentReport.totals.refunds (0)0,00 €')
  })

  it("shows each row's amount and handling fee in euros", async () => {
    await renderPage()

    const [, ...rows] = within(screen.getByRole('table', { name: 'paymentReport.title' })).getAllByRole('row')
    const moneyOf = (row: HTMLElement) => within(row).getAllByRole('cell').slice(-3, -1).map(plainText)
    expect(rows.map(moneyOf)).toEqual([
      ['50,00', ''],
      ['-45,00', '5,00'],
    ])
  })

  it("lists the rows, and says when a payer is the entry's current one", async () => {
    await renderPage()

    const [, paid, refunded] = within(screen.getByRole('table', { name: 'paymentReport.title' })).getAllByRole('row')
    expect(paid).toHaveTextContent('7.–8.11.2026')
    expect(paid).toHaveTextContent('Syyskoe')
    expect(paid).toHaveTextContent('02.11.2026 12:00')
    expect(within(paid).getByText('paymentReport.kind.payment')).toBeInTheDocument()
    expect(within(paid).getByText('Maija Maksaja')).toBeInTheDocument()
    expect(within(paid).queryByText('paymentReport.payerSource.current')).not.toBeInTheDocument()

    expect(within(refunded).getByText('paymentReport.kind.refund')).toBeInTheDocument()
    expect(within(refunded).getByText('Uusi Maksaja')).toBeInTheDocument()
    expect(within(refunded).getByText('paymentReport.payerSource.current')).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.payer')).toBeInTheDocument()
  })

  describeWithTranslations('en', () => {
    it('names the email refund in English, and a brand as it is (KOE-1773)', async () => {
      answerWith([payment, { ...refund, provider: 'email refund' }])
      await renderPage()

      const [, paid, refunded] = within(screen.getByRole('table', { name: 'Payment report' })).getAllByRole('row')
      expect(within(paid).getByRole('cell', { name: 'Nordea' })).toBeInTheDocument()
      expect(within(refunded).getByRole('cell', { name: 'Email + bank transfer' })).toBeInTheDocument()
    })
  })

  it('downloads the rows with a refund as a negative number and the source of each payer', async () => {
    const { user } = await renderPage()

    await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
    await flushPromises()

    expect(downloadXlsx).toHaveBeenCalledWith({
      fileName: 'maksut-Järjestäjä-1-2026-11.xlsx',
      rows: [
        expect.arrayContaining(['paymentReport.columns.payerSource']),
        expect.arrayContaining(['Maija Maksaja', 'paymentReport.payerSource.recorded', 50]),
        expect.arrayContaining(['Uusi Maksaja', 'paymentReport.payerSource.current', -45, 5]),
      ],
      sheetName: 'paymentReport.title',
    })
  })

  it('says so when the file could not be made', async () => {
    const error = new Error('chunk failed')
    vi.mocked(downloadXlsx).mockRejectedValueOnce(error)
    const { user } = await renderPage()

    await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
    await flushPromises()

    expect(reportError).toHaveBeenCalledWith(error)
    expect(await screen.findByText('paymentReport.downloadFailed')).toBeInTheDocument()
  })

  it('asks for a club first when there are several, and for the chosen one after', async () => {
    secretaryOf('1', '2')
    const { user } = await renderPage()

    expect(screen.getByText('paymentReport.choose')).toBeInTheDocument()
    expect(getPaymentReport).not.toHaveBeenCalled()

    await user.click(screen.getByRole('combobox', { name: 'organization' }))
    await user.click(await screen.findByRole('option', { name: 'Järjestäjä 2' }))
    await flushPromises()

    expect(getPaymentReport).toHaveBeenCalledWith('2', '2026-11', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(screen.queryByText('paymentReport.choose')).not.toBeInTheDocument()
  })

  it('asks for the month typed, and for none that is still to come', async () => {
    const { user } = await renderPage()
    const month = screen.getByRole('group', { name: 'paymentReport.month' })

    await typeDateKeyByKey(user, month, '032026')
    expect(getPaymentReport).toHaveBeenLastCalledWith('1', '2026-03', TEST_ID_TOKEN, expect.any(AbortSignal))

    // The month still running is on offer; the next one is not.
    await typeDateKeyByKey(user, month, '122026')
    expect(getPaymentReport).toHaveBeenLastCalledWith('1', '2026-12', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(month).toBeValid()

    await typeDateKeyByKey(user, month, '012027')
    expect(getPaymentReport).not.toHaveBeenCalledWith('1', '2027-01', expect.anything(), expect.anything())
    expect(month).toBeInvalid()
    expect(screen.getByText('paymentReport.choose')).toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()
  })

  it('shows progress until the report arrives', async () => {
    let answer: () => void = () => {}
    vi.mocked(getPaymentReport).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve({ eventMissing: NONE_MISSING, month: '2026-11', organizerId: '1', rows: [payment] })
      })
    )
    await renderPage()

    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()

    answer()
    await flushPromises()

    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })

  it("takes the earlier month's report away while the new month's is on its way", async () => {
    const { user } = await renderPage()
    expect(screen.getByText('Maija Maksaja')).toBeInTheDocument()

    vi.mocked(getPaymentReport).mockReturnValue(new Promise(() => {}))
    await typeDateKeyByKey(user, screen.getByRole('group', { name: 'paymentReport.month' }), '032026')

    expect(getPaymentReport).toHaveBeenLastCalledWith('1', '2026-03', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect(screen.queryByText('Maija Maksaja')).not.toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()
  })

  it('never shows an earlier or a late answer for another choice', async () => {
    secretaryOf('1', '2', '3')
    vi.mocked(getAdminOrganizers).mockResolvedValueOnce(['1', '2', '3'].map((id) => ({ id, name: `Järjestäjä ${id}` })))
    const answers = new Map<string, () => void>()
    vi.mocked(getPaymentReport).mockImplementation(
      (organizerId, month) =>
        new Promise((resolve) => {
          const rows = [{ ...payment, dogName: `Koira ${organizerId}` }]
          answers.set(organizerId, () => resolve({ eventMissing: NONE_MISSING, month, organizerId, rows }))
        })
    )
    const { user } = await renderPage()
    const choose = async (id: string) => {
      await user.click(screen.getByRole('combobox', { name: 'organization' }))
      await user.click(await screen.findByRole('option', { name: `Järjestäjä ${id}` }))
      await flushPromises()
    }
    const answer = async (id: string) => {
      answers.get(id)?.()
      await flushPromises()
    }

    await choose('1')
    await answer('1')
    expect(screen.getByText('Koira 1')).toBeInTheDocument()

    await choose('2')
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect(screen.queryByText('Koira 1')).not.toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()

    await choose('3')
    await answer('3')
    await answer('2')
    expect(screen.getByText('Koira 3')).toBeInTheDocument()
    expect(screen.queryByText('Koira 2')).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('says that a month has nothing in it, and offers no file', async () => {
    answerWith([])
    await renderPage()

    expect(screen.getByText('paymentReport.empty')).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.refundsInProgress')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()
  })

  it('says on a row that its entry is missing, and why it has no payer', async () => {
    const missing = { dogName: undefined, handlerName: undefined, registrationMissing: true } as const
    answerWith([
      { ...payment, ...missing },
      { ...refund, ...missing, currentPayerName: undefined },
    ])
    await renderPage()

    const [, paid, refunded] = within(screen.getByRole('table', { name: 'paymentReport.title' })).getAllByRole('row')
    expect(within(paid).getByRole('cell', { name: 'paymentReport.registrationMissing' })).toBeInTheDocument()
    expect(within(paid).getByRole('cell', { name: 'Maija Maksaja' })).toBeInTheDocument()
    expect(within(refunded).getByRole('cell', { name: 'paymentReport.registrationMissing' })).toBeInTheDocument()
    expect(within(refunded).getByRole('cell', { name: 'paymentReport.payerSource.missing' })).toBeInTheDocument()
    expect(totalLines()).toContain('paymentReport.totals.net5,00 €')
  })

  it('tells of payments whose event is missing, on the page and in the file', async () => {
    answerWith([payment], { payments: 2, refunds: 1 })
    const { user } = await renderPage()

    expect(missingNote()).toBeInTheDocument()
    expect(totalLines()).toContain('paymentReport.totals.payments (1)50,00 €')

    await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
    await flushPromises()

    const header = expect.arrayContaining(['paymentReport.columns.payer'])
    const row = expect.arrayContaining(['Maija Maksaja'])
    const note = [expect.stringContaining('paymentReport.eventMissing.note')]
    expect(downloadXlsx).toHaveBeenCalledWith(expect.objectContaining({ rows: [header, row, [], note] }))
  })

  it('tells of them beside an empty month too, and offers no file', async () => {
    answerWith([], { payments: 0, refunds: 1 })
    await renderPage()

    expect(screen.getByText('paymentReport.empty')).toBeInTheDocument()
    expect(missingNote()).toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()
  })

  it('says nothing of missing events when there are none', async () => {
    await renderPage()

    expect(downloadButton()).toBeInTheDocument()
    expect(missingNote()).not.toBeInTheDocument()
  })

  it('says that the report could not be loaded, and loads it on a new try', async () => {
    vi.mocked(getPaymentReport).mockRejectedValueOnce(new Error('500'))
    const { user } = await renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('paymentReport.failed')
    expect(screen.queryByText('paymentReport.empty')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'error.tryAgain' }))
    await flushPromises()

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('offers an administrator the clubs that take payments', async () => {
    vi.mocked(getUser).mockResolvedValue({ admin: true, email: 'admin@example.com', id: 'admin', name: 'Anni Admin' })
    vi.mocked(getAdminOrganizers).mockResolvedValueOnce([
      { id: '1', name: 'Järjestäjä 1' },
      { id: '2', name: 'Järjestäjä 2', paytrailMerchantId: '123' },
    ])
    await renderPage()

    expect(getPaymentReport).toHaveBeenCalledWith('2', '2026-11', TEST_ID_TOKEN, expect.any(AbortSignal))
  })
})
