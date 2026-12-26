import type { PaymentReport, PaymentReportRow, Settlement, SettlementReport } from '../../types'
import { ThemeProvider } from '@mui/material'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { APIError } from '../../api/http'
import { getAdminOrganizers } from '../../api/organizer'
import { getPaymentReport, getSettlementReport, getSettlements, requestSettlementReport } from '../../api/payment'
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
  const store = createStore()
  store.set(idTokenAtom, TEST_ID_TOKEN)
  const result = await renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider adapterLocale={locales.fi} dateAdapter={AdapterDateFns}>
        <Provider store={store}>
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
  return { ...result, store }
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

  describe('the columns that settlement reports fill in (KOE-1527)', () => {
    const settlement = { createdAt: '2026-12-01', settledAt: '2026-12-02', settlementReference: 'RF123' }
    const COLUMNS = ['reportedPayer', 'fee', 'settlement'].map((name) => `paymentReport.columns.${name}`)
    const NOTES = ['settlementRows page, scope', 'feeMissing', 'reportedPayer column'].map(
      (name) => `paymentReport.notes.${name}`
    )
    const shown = () => ({
      columns: screen
        .getAllByRole('columnheader')
        .map(({ textContent }) => textContent)
        .filter((name) => COLUMNS.includes(name)),
      notes: NOTES.filter((note) => screen.queryByText(note)),
    })
    /** The header's names, and the texts of each row's cells under them. */
    const tableTexts = () => {
      const table = within(screen.getByRole('table', { name: 'paymentReport.title' }))
      const [, ...rows] = table.getAllByRole('row')
      return {
        names: table.getAllByRole('columnheader').map(({ textContent }) => textContent),
        rows: rows.map((row) => within(row).getAllByRole('cell').map(plainText)),
      }
    }
    const expectCellForEachHeader = () => {
      const { names, rows } = tableTexts()
      expect(rows.map((cells) => cells.length)).toEqual([names.length, names.length])
    }

    it('are not there, nor told of, before any row has a value for them', async () => {
      await renderPage()

      expect(shown()).toEqual({ columns: [], notes: [] })
      expectCellForEachHeader()
    })

    it.each([
      ['settlement', { settlement }, [COLUMNS[2]], [NOTES[0]]],
      ['fee', { fee: 35, settlement }, [COLUMNS[1], COLUMNS[2]], [NOTES[0]]],
      ['name', { reportedPayerName: 'MAKSAJA MATTI' }, [COLUMNS[0]], [NOTES[2]]],
    ])('are shown with their note when one row has a %s', async (_name, value, columns, notes) => {
      answerWith([payment, { ...refund, ...value }])
      await renderPage()

      expect(shown()).toEqual({ columns, notes })
      expectCellForEachHeader()
      expect(screen.getByText('paymentReport.notes.payer')).toBeInTheDocument()
    })

    it('have each value under its own header, beside the typed payer, and the same in the file', async () => {
      answerWith([payment, { ...refund, fee: 35, reportedPayerName: 'MAKSAJA MATTI', settlement }])
      const { user } = await renderPage()

      const { names, rows } = tableTexts()
      const valuesOf = (cells: (string | undefined)[]) =>
        ['paymentReport.columns.payer', ...COLUMNS].map((name) => cells[names.indexOf(name)])
      expect(rows.map(valuesOf)).toEqual([
        ['Maija Maksaja', '', '', ''],
        [
          'Uusi MaksajapaymentReport.payerSource.current',
          'MAKSAJA MATTI',
          '0,35',
          'paymentReport.settlement.nameWithReference name, reference',
        ],
      ])

      await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
      await flushPromises()
      expect(downloadXlsx).toHaveBeenLastCalledWith(
        expect.objectContaining({
          rows: expect.arrayContaining([
            expect.arrayContaining(COLUMNS),
            expect.arrayContaining([
              'Uusi Maksaja',
              'MAKSAJA MATTI',
              0.35,
              'paymentReport.settlement.nameWithReference name, reference',
            ]),
            ['paymentReport.notes.settlementRows page, scope'],
          ]),
        })
      )
    })

    it('tell a fee of nothing as zero, not as a missing one', async () => {
      answerWith([{ ...payment, fee: 0, settlement }, refund])
      await renderPage()

      const { names, rows } = tableTexts()
      expect(rows.map((cells) => cells[names.indexOf('paymentReport.columns.fee')])).toEqual(['0,00', ''])
    })

    it('do not add the fees up', async () => {
      answerWith([{ ...payment, fee: 35, settlement }])
      await renderPage()

      expect(totalLines()).toEqual([
        'paymentReport.totals.payments (1)50,00 €',
        'paymentReport.totals.refunds (0)0,00 €',
        'paymentReport.totals.net50,00 €',
        'paymentReport.totals.handlingCost0,00 €',
      ])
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

const settlement: Settlement = {
  createdAt: '2026-12-01',
  settledAt: '2026-12-02',
  settlementId: '20',
  settlementReference: null,
  status: 'new',
}
const older: Settlement = { ...settlement, createdAt: '2026-11-01', settledAt: '2026-11-03', settlementId: '10' }
const ASKED_AT = '2026-12-03T08:00:00.000Z'
const requested: Settlement = { ...settlement, requestedAt: ASKED_AT, status: 'requested' }
const received = (receivedAt = '2026-12-03T08:01:00.000Z', fee = 35): SettlementReport => ({
  ...settlement,
  organizerId: '1',
  receivedAt,
  report: {
    depositObstacles: [],
    rows: [
      { ...payment, fee },
      { ...refund, fee: 0 },
    ],
    unknown: { amount: 0, count: 0, fee: 0 },
    unlisted: { amount: 0, count: 0, fee: 0 },
  },
  status: 'received',
})
const receivedAndAsked = { ...received(), requestedAt: ASKED_AT }

const refusal = (status: number, body = {}) => new APIError(new Response(null, { status }), body)

const button = (key: string) => screen.queryByRole('button', { name: `paymentReport.settlement.${key}` })
const said = (key: string) => screen.queryByText(`paymentReport.settlement.${key}`)
const settlementTotals = () =>
  within(screen.getByRole('table', { name: 'paymentReport.settlement.totals.title' }))
    .getAllByRole('row')
    .map(plainText)
const standing = (answer: Settlement): SettlementReport => ({ ...answer, organizerId: '1' })

/** Lets the page's next look, five seconds apart, come and be answered. */
const nextLook = async () => {
  await act(() => vi.advanceTimersByTimeAsync(5_000))
}

const renderSettlements = async () => {
  const result = await renderPage()
  await result.user.click(screen.getByRole('button', { name: 'paymentReport.scope.settlement' }))
  await flushPromises()
  const press = async (key: string) => {
    await result.user.click(screen.getByRole('button', { name: `paymentReport.settlement.${key}` }))
    await flushPromises()
  }
  /** By its place in the list, the newest first. */
  const choose = async (index: number) => {
    await result.user.click(screen.getByRole('combobox', { name: 'paymentReport.settlement.choice' }))
    await result.user.click(screen.getAllByRole('option')[index])
    await flushPromises()
  }
  const show = async (scope: 'month' | 'settlement') => {
    await result.user.click(screen.getByRole('button', { name: `paymentReport.scope.${scope}` }))
    await flushPromises()
  }
  return { ...result, choose, press, show }
}

describe("PaymentReportPage's settlements (KOE-1527)", () => {
  beforeAll(() => vi.useFakeTimers({ now: NOW }))
  beforeEach(() => {
    vi.setSystemTime(NOW)
    answerWith([payment, refund])
    secretaryOf('1')
    vi.mocked(getSettlements).mockResolvedValue([settlement, older])
    vi.mocked(getSettlementReport).mockReset().mockResolvedValue(received())
    vi.mocked(requestSettlementReport).mockReset().mockResolvedValue(requested)
  })
  afterEach(() => runPendingTimers())
  afterAll(() => vi.useRealTimers())

  it('opens on the month, and asks for settlements only when they are chosen', async () => {
    const { user } = await renderPage()
    expect(getSettlements).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'paymentReport.scope.settlement' }))
    await flushPromises()

    expect(getSettlements).toHaveBeenCalledWith('1', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(screen.queryByRole('group', { name: 'paymentReport.month' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'paymentReport.scope.month' }))
    await flushPromises()
    expect(screen.getByRole('group', { name: 'paymentReport.month' })).toBeInTheDocument()
    expect(totalLines()).toContain('paymentReport.totals.net5,00 €')
  })

  it('asks for a club first when there are several', async () => {
    secretaryOf('1', '2')
    await renderSettlements()

    expect(said('choose')).toBeInTheDocument()
    expect(getSettlements).not.toHaveBeenCalled()
  })

  it('chooses the newest, offers to fetch it, and asks nothing of it by itself', async () => {
    await renderSettlements()

    expect(screen.getByRole('combobox', { name: 'paymentReport.settlement.choice' })).toHaveValue(
      'paymentReport.settlement.name date'
    )
    expect(said('notFetched')).toBeInTheDocument()
    expect(button('fetch')).toBeEnabled()
    expect(getSettlementReport).not.toHaveBeenCalled()
    expect(requestSettlementReport).not.toHaveBeenCalled()
  })

  it('fetches a report, and looks every five seconds until it has come', async () => {
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    const { press } = await renderSettlements()

    await press('fetch')
    expect(requestSettlementReport).toHaveBeenCalledWith('1', '20', false, TEST_ID_TOKEN)
    expect(getSettlementReport).toHaveBeenCalledTimes(1)
    expect(said('waiting')).toBeInTheDocument()
    expect(button('fetch')).not.toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(getSettlementReport).toHaveBeenCalledTimes(1)
    vi.mocked(getSettlementReport).mockResolvedValue(received())
    await act(() => vi.advanceTimersByTimeAsync(1_000))

    expect(getSettlementReport).toHaveBeenCalledTimes(2)
    expect(said('waiting')).not.toBeInTheDocument()
    expect(settlementTotals()).toEqual([
      'paymentReport.totals.payments (1)50,00 €',
      'paymentReport.totals.refunds (1)-45,00 €',
      'paymentReport.settlement.totals.fees-0,35 €',
      'paymentReport.settlement.totals.deposit4,65 €',
    ])

    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(getSettlementReport).toHaveBeenCalledTimes(2)
  })

  it('waits, and cannot be asked again, while the request is unanswered', async () => {
    vi.mocked(requestSettlementReport).mockReturnValue(new Promise(() => {}))
    const { press } = await renderSettlements()

    await press('fetch')

    expect(said('waiting')).toBeInTheDocument()
    expect(button('fetch')).not.toBeInTheDocument()
  })

  it('says that the fees of the rows are rounded when they have parts of a cent', async () => {
    vi.mocked(getSettlementReport).mockResolvedValue(received(undefined, 14.4))
    const { press } = await renderSettlements()

    await press('fetch')

    expect(said('notes.rounding')).toBeInTheDocument()
    expect(said('notes.exactFees')).not.toBeInTheDocument()
  })

  it('looks for a minute, says that the report has not come yet, and looks again when asked', async () => {
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    const { press } = await renderSettlements()
    await press('fetch')

    for (let look = 0; look < 12; look += 1) await nextLook()
    expect(getSettlementReport).toHaveBeenCalledTimes(13)
    expect(said('notYet')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(getSettlementReport).toHaveBeenCalledTimes(13)

    vi.mocked(getSettlementReport).mockResolvedValue(received())
    await press('lookAgain')
    expect(requestSettlementReport).toHaveBeenCalledTimes(1)
    expect(said('notYet')).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('stops looking when the page is left', async () => {
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    const { press, unmount } = await renderSettlements()
    await press('fetch')

    unmount()
    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(getSettlementReport).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['answers', () => Promise.resolve(standing(requested))],
    ['fails', () => Promise.reject(new Error('aborted'))],
  ])('does not look again when the page is left before a look %s', async (_name, settle) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    vi.mocked(getSettlementReport).mockImplementation(() => promise.then(settle))
    const { press, unmount } = await renderSettlements()
    await press('fetch')

    unmount()
    resolve()
    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(getSettlementReport).toHaveBeenCalledTimes(1)
  })

  it('does not look for a settlement any more when another is chosen before the answer', async () => {
    const { promise, resolve } = Promise.withResolvers<SettlementReport>()
    vi.mocked(getSettlementReport).mockReturnValue(promise)
    const { choose, press } = await renderSettlements()
    await press('fetch')

    await choose(1)
    resolve(standing(requested))
    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(getSettlementReport).toHaveBeenCalledTimes(1)
    expect(said('notFetched')).toBeInTheDocument()
  })

  it('waits for a report whose request was answered after another settlement was looked at', async () => {
    const { promise, resolve } = Promise.withResolvers<Settlement>()
    vi.mocked(requestSettlementReport).mockReturnValue(promise)
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    const { choose, press } = await renderSettlements()
    await press('fetch')
    await choose(1)
    await choose(0)
    expect(getSettlementReport).not.toHaveBeenCalled()

    await act(async () => resolve(requested))
    await flushPromises()
    expect(getSettlementReport).toHaveBeenCalledTimes(1)
    expect(said('waiting')).toBeInTheDocument()

    vi.mocked(getSettlementReport).mockResolvedValue(received())
    await nextLook()
    expect(getSettlementReport).toHaveBeenCalledTimes(2)
    expect(downloadButton()).toBeInTheDocument()
  })

  it('keeps the list and the choice when the month is looked at in between', async () => {
    const { choose, press, show } = await renderSettlements()
    await choose(1)

    await show('month')
    expect(screen.queryByRole('combobox', { name: 'paymentReport.settlement.choice' })).not.toBeInTheDocument()
    await show('settlement')

    expect(getSettlements).toHaveBeenCalledTimes(1)
    await press('fetch')
    expect(requestSettlementReport).toHaveBeenCalledWith('1', '10', false, TEST_ID_TOKEN)
  })

  it("asks for another club's settlements only when they are shown", async () => {
    secretaryOf('1', '2')
    const { show, user } = await renderSettlements()
    const chooseClub = async (index: number) => {
      await user.click(screen.getByRole('combobox', { name: 'organization' }))
      await user.click(screen.getAllByRole('option')[index])
      await flushPromises()
    }
    await chooseClub(0)
    await show('month')
    await chooseClub(1)
    expect(getSettlements).toHaveBeenCalledTimes(1)

    await show('settlement')
    expect(getSettlements).toHaveBeenCalledTimes(2)
    expect(getSettlements).toHaveBeenLastCalledWith('2', TEST_ID_TOKEN, expect.any(AbortSignal))
  })

  it("keeps the list's paid date when our own answer does not know it", async () => {
    vi.mocked(getSettlementReport).mockResolvedValue({ ...received(), settledAt: null })
    const { press } = await renderSettlements()
    await press('fetch')

    expect(downloadButton()).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'paymentReport.settlement.choice' })).toHaveValue(
      'paymentReport.settlement.name date'
    )
  })

  it('sends nothing when the button is pressed just as the sign-in runs out', async () => {
    const { store } = await renderSettlements()
    act(() => store.set(idTokenAtom, undefined))
    fireEvent.click(screen.getByRole('button', { name: 'paymentReport.settlement.fetch' }))
    await flushPromises()

    expect(requestSettlementReport).not.toHaveBeenCalled()
  })

  it('stops looking when the sign-in runs out', async () => {
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    const { press, store } = await renderSettlements()
    await press('fetch')
    act(() => store.set(idTokenAtom, undefined))
    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(getSettlementReport).toHaveBeenCalledTimes(1)
  })

  it('goes on waiting for one asked for earlier, and offers to fetch it when the ask runs out', async () => {
    vi.mocked(getSettlements).mockResolvedValue([requested])
    vi.mocked(getSettlementReport).mockResolvedValue(standing(requested))
    await renderSettlements()
    expect(said('waiting')).toBeInTheDocument()

    vi.mocked(getSettlementReport).mockResolvedValue(standing(settlement))
    await nextLook()

    expect(said('notReceived')).toBeInTheDocument()
    expect(button('fetch')).toBeInTheDocument()
  })

  it('shows one received before at once, and when it was fetched', async () => {
    const { receivedAt } = received()
    vi.mocked(getSettlements).mockResolvedValue([{ ...settlement, receivedAt, status: 'received' }])
    await renderSettlements()

    expect(getSettlementReport).toHaveBeenCalledWith('1', '20', TEST_ID_TOKEN, expect.any(AbortSignal))
    expect(screen.getByText('paymentReport.settlement.fetchedAt time')).toBeInTheDocument()
    expect(said('notReceivedAgain')).not.toBeInTheDocument()
    expect(said('notes.compare')).toBeInTheDocument()
    expect(requestSettlementReport).not.toHaveBeenCalled()
  })

  describe('fetching a received one again', () => {
    beforeEach(() => {
      const { organizerId: _organizerId, report: _report, ...listed } = received()
      vi.mocked(getSettlements).mockResolvedValue([listed])
      vi.mocked(requestSettlementReport).mockResolvedValue({ ...listed, requestedAt: ASKED_AT })
    })

    it('keeps the earlier report on the page until the new one comes', async () => {
      const { press } = await renderSettlements()
      vi.mocked(getSettlementReport).mockResolvedValue(receivedAndAsked)

      await press('fetchAgain')
      expect(requestSettlementReport).toHaveBeenCalledWith('1', '20', true, TEST_ID_TOKEN)
      expect(said('waitingAgain')).toBeInTheDocument()
      expect(button('fetchAgain')).not.toBeInTheDocument()
      expect(settlementTotals()).toContain('paymentReport.settlement.totals.deposit4,65 €')

      vi.mocked(getSettlementReport).mockResolvedValue(received('2026-12-03T09:00:00.000Z', 55))
      await nextLook()
      expect(said('waitingAgain')).not.toBeInTheDocument()
      expect(said('notReceivedAgain')).not.toBeInTheDocument()
      expect(settlementTotals()).toContain('paymentReport.settlement.totals.deposit4,45 €')
    })

    it('says after a minute that the new one has not come yet and the earlier is shown', async () => {
      const { press } = await renderSettlements()
      vi.mocked(getSettlementReport).mockResolvedValue(receivedAndAsked)
      await press('fetchAgain')
      for (let look = 0; look < 12; look += 1) await nextLook()

      expect(said('notYetAgain')).toBeInTheDocument()
      expect(said('notYet')).not.toBeInTheDocument()
      expect(button('lookAgain')).toBeInTheDocument()
      expect(downloadButton()).toBeInTheDocument()
    })

    it('says that the new one did not come and the earlier is shown', async () => {
      const { press } = await renderSettlements()
      vi.mocked(getSettlementReport).mockResolvedValue(receivedAndAsked)
      await press('fetchAgain')

      vi.mocked(getSettlementReport).mockResolvedValue(received())
      await nextLook()

      expect(said('notReceivedAgain')).toBeInTheDocument()
      expect(button('fetchAgain')).toBeInTheDocument()
      expect(settlementTotals()).toContain('paymentReport.settlement.totals.deposit4,65 €')
    })

    it('keeps the earlier report when a look or the request fails', async () => {
      const { press, user } = await renderSettlements()
      vi.mocked(requestSettlementReport).mockRejectedValueOnce(refusal(500))
      await press('fetchAgain')
      expect(screen.getByRole('alert')).toHaveTextContent('paymentReport.settlement.failed.report')
      expect(screen.queryByRole('button', { name: 'error.tryAgain' })).not.toBeInTheDocument()
      expect(downloadButton()).toBeInTheDocument()

      vi.mocked(getSettlementReport)
        .mockRejectedValueOnce(refusal(500))
        .mockResolvedValue(received('2026-12-03T09:00:00.000Z'))
      await press('fetchAgain')
      expect(screen.getByRole('alert')).toHaveTextContent('paymentReport.settlement.failed.report')
      expect(button('fetchAgain')).not.toBeInTheDocument()
      expect(button('fetch')).not.toBeInTheDocument()
      expect(downloadButton()).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'error.tryAgain' }))
      await flushPromises()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(said('notReceivedAgain')).not.toBeInTheDocument()
      expect(requestSettlementReport).toHaveBeenCalledTimes(2)
    })
  })

  it('asks for a new report when one that has just come is fetched again', async () => {
    const { press } = await renderSettlements()
    await press('fetch')
    await press('fetchAgain')

    expect(requestSettlementReport).toHaveBeenNthCalledWith(1, '1', '20', false, TEST_ID_TOKEN)
    expect(requestSettlementReport).toHaveBeenNthCalledWith(2, '1', '20', true, TEST_ID_TOKEN)
  })

  it('shows another settlement when chosen, and the first as the page last knew it', async () => {
    const { choose, press } = await renderSettlements()
    await press('fetch')
    expect(downloadButton()).toBeInTheDocument()

    await choose(1)
    expect(said('notFetched')).toBeInTheDocument()
    expect(downloadButton()).not.toBeInTheDocument()

    await choose(0)
    expect(downloadButton()).toBeInTheDocument()
    expect(getSettlements).toHaveBeenCalledTimes(1)
    expect(requestSettlementReport).toHaveBeenCalledTimes(1)
  })

  it("shows the fee of each row, and Paytrail's amount beside ours where it is another", async () => {
    const report = received()
    report.report = {
      depositObstacles: ['difference', 'otherSettlement'],
      rows: [
        { ...payment, fee: 35, reportedAmount: 4900 },
        { ...payment, reportedAmount: null, transactionId: 'payment-2' },
        refund,
      ],
      unknown: { amount: -1000, count: 1, fee: 0 },
      unlisted: { amount: 3000, count: 2, fee: 0 },
    }
    vi.mocked(getSettlementReport).mockResolvedValue(report)
    const { press } = await renderSettlements()
    await press('fetch')

    const [, ...rows] = within(screen.getByRole('table', { name: 'paymentReport.title' })).getAllByRole('row')
    const moneyOf = (row: HTMLElement) => within(row).getAllByRole('cell').slice(-4, -1).map(plainText)
    expect(rows.map(moneyOf)).toEqual([
      ['50,00paymentReport.settlement.reportedAmount amount', '0,35', ''],
      ['50,00paymentReport.settlement.reportedAmount amount', '', ''],
      ['-45,00', '', '5,00'],
    ])
    expect(settlementTotals()).toEqual([
      'paymentReport.totals.payments (2)49,00 €',
      'paymentReport.totals.refunds (1)-45,00 €',
      'paymentReport.settlement.totals.unlisted (2)30,00 €',
      'paymentReport.settlement.totals.unknown (1)-10,00 €',
      'paymentReport.settlement.totals.fees-0,35 €',
      'paymentReport.settlement.totals.depositpaymentReport.settlement.noSum',
    ])
    const why = within(screen.getByRole('alert'))
    expect(why.getByText('paymentReport.settlement.obstacles.title')).toBeInTheDocument()
    expect(why.getAllByRole('listitem').map(plainText)).toEqual([
      'paymentReport.settlement.obstacles.difference',
      'paymentReport.settlement.obstacles.otherSettlement',
    ])
  })

  it('shows the name Paytrail reported in a column of its own, only when there is one', async () => {
    const named = received()
    if (named.report) named.report.rows = [{ ...payment, reportedPayerName: 'MAKSAJA MATTI' }, refund]
    vi.mocked(getSettlementReport).mockResolvedValueOnce(received()).mockResolvedValue(named)
    const { press } = await renderSettlements()
    await press('fetch')

    expect(screen.getByText('Maija Maksaja')).toBeInTheDocument()
    expect(screen.queryByText('paymentReport.columns.reportedPayer')).not.toBeInTheDocument()
    expect(screen.queryByText('paymentReport.notes.reportedPayer column')).not.toBeInTheDocument()

    await press('fetchAgain')

    expect(screen.getByText('Maija Maksaja')).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'MAKSAJA MATTI' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'paymentReport.columns.reportedPayer' })).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.payer')).toBeInTheDocument()
    expect(screen.getByText('paymentReport.notes.reportedPayer column')).toBeInTheDocument()
    expect(screen.queryByText('paymentReport.columns.settlement')).not.toBeInTheDocument()
  })

  it('shows a report without fees, names or references', async () => {
    const report = received()
    const bare = { ...payment, bankReference: undefined, handlerName: undefined, payerName: undefined }
    report.report = {
      depositObstacles: ['fee'],
      rows: [bare],
      unknown: { amount: 0, count: 0, fee: 0 },
      unlisted: { amount: 0, count: 0, fee: 0 },
    }
    vi.mocked(getSettlementReport).mockResolvedValue(report)
    const { press } = await renderSettlements()
    await press('fetch')

    expect(screen.getByText('Testikoira')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'paymentReport.columns.fee' })).toBeInTheDocument()
    expect(settlementTotals()).toContain('paymentReport.settlement.totals.feespaymentReport.settlement.noSum')
  })

  it('says that nothing can be listed when all are unknown, and offers the file of the sums', async () => {
    const report = received()
    report.report = {
      depositObstacles: [],
      rows: [],
      unknown: { amount: 1000, count: 1, fee: 0 },
      unlisted: { amount: 0, count: 0, fee: 0 },
    }
    vi.mocked(getSettlementReport).mockResolvedValue(report)
    const { press } = await renderSettlements()
    await press('fetch')

    expect(said('noRows')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'paymentReport.title' })).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('gives no deposit, not one of zero, when the report has no rows at all', async () => {
    const none = { amount: 0, count: 0, fee: 0 }
    vi.mocked(getSettlementReport).mockResolvedValue({
      ...received(),
      report: { depositObstacles: ['empty'], rows: [], unknown: none, unlisted: none },
    })
    const { press } = await renderSettlements()
    await press('fetch')

    expect(settlementTotals()).toContain('paymentReport.settlement.totals.depositpaymentReport.settlement.noSum')
    expect(within(screen.getByRole('alert')).getAllByRole('listitem').map(plainText)).toEqual([
      'paymentReport.settlement.obstacles.empty',
    ])
    expect(said('notes.compare')).not.toBeInTheDocument()
    expect(said('noRows')).toBeInTheDocument()
  })

  it('downloads the rows, which settlement it is, the sums and the notes', async () => {
    vi.mocked(getSettlements).mockResolvedValue([{ ...settlement, settlementReference: 'RF12' }])
    const { press, user } = await renderSettlements()
    await press('fetch')
    await user.click(screen.getByRole('button', { name: 'paymentReport.download' }))
    await flushPromises()

    expect(downloadXlsx).toHaveBeenLastCalledWith({
      fileName: 'tilitys-Järjestäjä-1-2026-12-02-RF12.xlsx',
      rows: expect.arrayContaining([
        expect.arrayContaining(['Maija Maksaja', 50, 0.35]),
        ['paymentReport.settlement.nameWithReference name, reference'],
        ['paymentReport.settlement.fetchedAt time'],
        ['paymentReport.settlement.totals.deposit', undefined, 4.65],
        ['paymentReport.settlement.notes.compare'],
      ]),
      sheetName: 'paymentReport.title',
    })
  })

  it('says that a club has no settlements', async () => {
    vi.mocked(getSettlements).mockResolvedValue([])
    await renderSettlements()

    expect(said('empty')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'paymentReport.settlement.choice' })).not.toBeInTheDocument()
  })

  it('says that a club has no Paytrail account, with nothing to try again', async () => {
    vi.mocked(getSettlements).mockRejectedValue(refusal(412))
    await renderSettlements()

    expect(said('failed.noAccount')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'error.tryAgain' })).not.toBeInTheDocument()
  })

  it.each([
    ['the seconds to wait', refusal(429, { retryAfter: 30 }), 'failed.tooManySeconds count'],
    ['the minutes to wait', refusal(429, { retryAfter: 61 }), 'failed.tooManyMinutes count'],
    ['that there were too many requests', refusal(429), 'failed.tooMany'],
    ['that the list could not be loaded', new Error('500'), 'failed.list'],
  ])('says %s when the list fails, and loads it on a new try', async (_name, error, key) => {
    vi.mocked(getSettlements).mockRejectedValueOnce(error)
    const { user } = await renderSettlements()

    expect(screen.getByRole('alert')).toHaveTextContent(`paymentReport.settlement.${key}`)
    await user.click(screen.getByRole('button', { name: 'error.tryAgain' }))
    await flushPromises()
    expect(said('notFetched')).toBeInTheDocument()
  })

  it('says how long to wait when the request is one too many, and lets it be sent again', async () => {
    vi.mocked(requestSettlementReport).mockRejectedValueOnce(refusal(429, { retryAfter: 30 }))
    const { press } = await renderSettlements()

    await press('fetch')
    expect(screen.getByRole('alert')).toHaveTextContent('paymentReport.settlement.failed.tooManySeconds count')
    expect(getSettlementReport).not.toHaveBeenCalled()

    await press('fetch')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(downloadButton()).toBeInTheDocument()
  })
})
