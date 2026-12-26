import type { ConfirmedEvent, DogEvent, PaymentReportRow } from '../../types'
import { ThemeProvider } from '@mui/material'
import { screen, within } from '@testing-library/react'
import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates } from '../../__mockData__/events'
import { getEventPaymentReport, getPaymentReport } from '../../api/payment'
import theme from '../../assets/Theme'
import { downloadXlsx } from '../../lib/client/xlsx'
import { Path } from '../../routeConfig'
import { flushPromises, renderSuspendedWithUserEvents, TEST_ID_TOKEN } from '../../test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import { idTokenAtom } from '../state'
import EventPaymentReportPage from './EventPaymentReportPage'
import { adminEventsAtom } from './state'

vi.mock('../../api/event')
vi.mock('../../api/payment')
vi.mock('../../api/user')
vi.mock('../../lib/client/xlsx', () => ({ downloadXlsx: vi.fn().mockResolvedValue(undefined) }))

const event: ConfirmedEvent = {
  ...eventWithStaticDates,
  endDate: '2026-08-15',
  eventType: 'NOME-B',
  id: 'event-1',
  name: 'Elokuun koe',
  startDate: '2026-08-15',
  state: 'confirmed',
}

const payment: PaymentReportRow = {
  amount: 5000,
  bankReference: '12344',
  dogName: 'Testikoira',
  event,
  handlerName: 'Olli Ohjaaja',
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event-1:reg',
  settledAt: '2026-07-20T10:00:00.000Z',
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

const answerWith = (rows: PaymentReportRow[]) =>
  vi.mocked(getEventPaymentReport).mockImplementation(async (eventId) => ({ eventId, rows }))

const renderPage = async (stored: DogEvent = event, eventId = stored.id) => {
  const result = await renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <Provider
        initializeState={({ set }) => {
          set(idTokenAtom, TEST_ID_TOKEN)
          set(adminEventsAtom, [stored])
        }}
      >
        <MemoryRouter initialEntries={[Path.admin.eventPaymentReport(eventId)]}>
          <AppSnackbarProvider>
            <Suspense fallback={<div>loading...</div>}>
              <Routes>
                <Route element={<EventPaymentReportPage />} path={Path.admin.eventPaymentReport()} />
              </Routes>
            </Suspense>
          </AppSnackbarProvider>
        </MemoryRouter>
      </Provider>
    </ThemeProvider>
  )
  await flushPromises()
  return result
}

const plainText = ({ textContent }: HTMLElement) => textContent?.replaceAll('−', '-').replaceAll(/\s/g, ' ')

const downloadButton = () => screen.queryByRole('button', { name: 'paymentReport.download' })

describe('EventPaymentReportPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    answerWith([payment, refund])
  })

  it("asks for the event's report and names the event", async () => {
    await renderPage()

    expect(getEventPaymentReport).toHaveBeenCalledTimes(1)
    expect(getEventPaymentReport).toHaveBeenCalledWith('event-1', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(getPaymentReport).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'paymentReport.title' })).toBeInTheDocument()
    expect(screen.getByText(/NOME-B .*Elokuun koe/)).toBeInTheDocument()
  })

  it('lists the rows of every month and sums them for the event', async () => {
    await renderPage()

    const [, paid, refunded] = within(screen.getByRole('table', { name: 'paymentReport.title' })).getAllByRole('row')
    expect(paid).toHaveTextContent('20.07.2026 13:00')
    expect(within(paid).getByText('Maija Maksaja')).toBeInTheDocument()
    expect(refunded).toHaveTextContent('20.11.2026 12:00')
    expect(within(refunded).getByText('paymentReport.payerSource.current')).toBeInTheDocument()
    expect(
      within(screen.getByRole('table', { name: 'paymentReport.event.totals' }))
        .getAllByRole('row')
        .map(plainText)
    ).toEqual([
      'paymentReport.totals.payments (1)50,00 €',
      'paymentReport.totals.refunds (1)-45,00 €',
      'paymentReport.totals.net5,00 €',
      'paymentReport.totals.handlingCost5,00 €',
    ])
    expect(screen.getByText('paymentReport.event.refundsInProgress')).toBeInTheDocument()
    expect(screen.queryByText('paymentReport.notes.refundsInProgress')).not.toBeInTheDocument()
  })

  it('shows the settlement, the fee and the name Paytrail reported where a row has them (KOE-1527)', async () => {
    const settlement = { createdAt: '2026-08-01', settledAt: '2026-08-04', settlementReference: null }
    const HEADERS = ['reportedPayer', 'settlement', 'fee'].map((name) => `paymentReport.columns.${name}`)
    const { unmount } = await renderPage()
    for (const name of HEADERS) expect(screen.queryByText(name)).not.toBeInTheDocument()
    unmount()

    answerWith([{ ...payment, fee: 55, reportedPayerName: 'MAKSAJA MATTI', settlement }, refund])
    await renderPage()

    for (const name of HEADERS) expect(screen.getByRole('columnheader', { name })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'MAKSAJA MATTI' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'paymentReport.settlement.name date' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: '0,55' })).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.settlementRows page, scope')).toBeInTheDocument()
  })

  it("downloads the rows in a file named after the event's day and type", async () => {
    const { user } = await renderPage()

    await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
    await flushPromises()

    expect(downloadXlsx).toHaveBeenCalledWith({
      fileName: 'maksut-20260815-NOME-B.xlsx',
      rows: [
        expect.arrayContaining(['paymentReport.columns.payerSource']),
        expect.arrayContaining(['Maija Maksaja', 50, 'payment-1']),
        expect.arrayContaining(['Uusi Maksaja', -45, 5, 'refund-1']),
      ],
      sheetName: 'paymentReport.title',
    })
  })

  it('says that the event has no payments, and offers no file', async () => {
    answerWith([])
    await renderPage()

    expect(screen.getByText('paymentReport.event.empty')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()
  })

  it('shows progress until the report arrives', async () => {
    let answer: () => void = () => {}
    vi.mocked(getEventPaymentReport).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve({ eventId: 'event-1', rows: [payment] })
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

  it('says that the report could not be loaded, and loads it on a new try', async () => {
    vi.mocked(getEventPaymentReport).mockRejectedValueOnce(new Error('500'))
    const { user } = await renderPage()

    expect(screen.getByRole('alert')).toHaveTextContent('paymentReport.failed')
    expect(screen.queryByText('paymentReport.event.empty')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'error.tryAgain' }))
    await flushPromises()

    expect(getEventPaymentReport).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('shows progress in place of the failure while a new try is on its way', async () => {
    vi.mocked(getEventPaymentReport)
      .mockRejectedValueOnce(new Error('500'))
      .mockReturnValueOnce(new Promise(() => {}))
    const { user } = await renderPage()

    await user.click(screen.getByRole('button', { name: 'error.tryAgain' }))
    await flushPromises()

    expect(getEventPaymentReport).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    ['the event view', 'confirmed', 'results.backToEvent', Path.admin.viewEvent('event-1')],
    ['the event list from a cancelled trial, which has no view', 'cancelled', 'backToEventsList', Path.admin.events],
  ] as const)('leads back to %s', async (_name, state, name, href) => {
    // The admin list holds events of every state.
    await renderPage({ ...event, state })

    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href)
  })

  it('asks for nothing when the event is not on the list', async () => {
    await renderPage(event, 'other')

    expect(screen.getByText('error.eventNotFound')).toBeInTheDocument()
    expect(getEventPaymentReport).not.toHaveBeenCalled()
  })
})
