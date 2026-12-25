import type { Language, Transaction } from '@/types'
import { ThemeProvider } from '@mui/material/styles'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { ConfirmProvider } from 'material-ui-confirm'
import { render } from 'vitest-browser-react'
import { eventWithStaticDates } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { describeInLanguage } from '@/test-utils/language'
import AppSnackbarProvider from '../../components/AppSnackbarProvider'
import { RefundDailog as RefundDialog } from './RefundDialog'

const payment: Transaction = {
  amount: 5000,
  createdAt: new Date('2026-01-01T12:00:00Z'),
  payerName: 'Owner Name',
  provider: 'nordea',
  reference: 'ref-123',
  stamp: 'stamp-123',
  status: 'ok',
  transactionId: 'payment-123',
  type: 'payment',
}

/** A payment itemised for the provider, which is what lets a refund keep a part of it back. */
const itemisedPayment: Transaction = {
  ...payment,
  items: [{ amount: 5000, description: 'registration-fee', eventId: 'event-123', stamp: 'item-stamp-123' }],
}

const mockTransactions = vi.hoisted(() => ({ current: [] as Transaction[] }))

// RefundDialog reaches for the real registration-actions hook to fetch transactions; give it a
// fixed dataset instead of hitting the network, the same way RefundDialog.test.tsx does.
vi.mock('../state/registrations/actions', () => ({
  useAdminRegistrationActions: () => ({
    putInternalNotes: async () => ({}),
    refund: async () => ({ status: 'ok' }),
    transactions: async (): Promise<Transaction[]> => mockTransactions.current,
  }),
}))

beforeEach(() => {
  mockTransactions.current = [payment]
})

/** The dialog over a paid entry, the whole payment there to refund. */
const renderOpen = (language: Language = 'fi') =>
  render(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <AppSnackbarProvider>
          <ConfirmProvider>
            <RefundDialog event={eventWithStaticDates} open registration={registrationWithStaticDates} />
          </ConfirmProvider>
        </AppSnackbarProvider>
      </LocalizationProvider>
    </ThemeProvider>
  )

it('lines up the transaction amount and the handling cost with the currency', async () => {
  const screen = await renderOpen()

  // The dialog renders through a portal, so the capture is the dialog itself, not a frame around it.
  await expect.element(screen.getByText('50,00 €').first()).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-open')
})

// The payer was edited after the payment (KOE-1765): the dialog names the payment's payer and the
// entry's present one, whom Paytrail asks for the account number of an email refund.
it('names the payer of the payment beside the payer the entry has now', async () => {
  mockTransactions.current = [{ ...itemisedPayment, payerName: 'Maija Maksaja' }]
  const screen = await renderOpen()

  await expect.element(screen.getByText('Maksajaksi merkitty: Maija Maksaja')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-payer-changed')
})

// An older payment records no payer: the entry's present one is not shown as if it did (KOE-1765).
it('says when the payment records no payer', async () => {
  mockTransactions.current = [{ ...itemisedPayment, payerName: undefined }]
  const screen = await renderOpen()

  await expect.element(screen.getByText('Maksulle ei ole tallennettu maksajaa.')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-payer-not-recorded')
})

// The guide's English page shows the dialog in English (KOE-1437).
describeInLanguage('en', () => {
  it('lines up the transaction amount and the handling cost with the currency', async () => {
    const screen = await renderOpen('en')

    await expect.element(screen.getByText(/^Refund, /)).toBeVisible()
    await expect.element(screen.getByText('50,00 €').first()).toBeVisible()
    await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-open-en')
  })
})

// The participant paid 123 for a place that costs 100 (KOE-1382): the dialog opens on giving the
// 23 back, and shows the whole-payment refund beside it as the other choice.
it('offers the overpaid part first', async () => {
  const screen = await render(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        <AppSnackbarProvider>
          <ConfirmProvider>
            <RefundDialog
              event={{ ...eventWithStaticDates, cost: 100, costMember: 100 }}
              open
              registration={{ ...registrationWithStaticDates, group: { key: '2021-02-10-ap', number: 1 } }}
            />
          </ConfirmProvider>
        </AppSnackbarProvider>
      </LocalizationProvider>
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Palauta liikaa maksettu osuus 23,00 €')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-excess')
})

// The 23 over came as a second payment (KOE-1382): with two payments the dialog picks the one the
// excess comes out of, so the refund reads its amount and the button is live without a click.
it('picks the payment the overpaid part comes out of', async () => {
  mockTransactions.current = [
    { ...payment, amount: 10000 },
    { ...payment, amount: 2300, createdAt: new Date('2026-01-02T12:00:00Z'), transactionId: 'payment-456' },
  ]
  const screen = await render(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        <AppSnackbarProvider>
          <ConfirmProvider>
            <RefundDialog
              event={{ ...eventWithStaticDates, cost: 100, costMember: 100 }}
              open
              registration={{ ...registrationWithStaticDates, group: { key: '2021-02-10-ap', number: 1 } }}
            />
          </ConfirmProvider>
        </AppSnackbarProvider>
      </LocalizationProvider>
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Palauta liikaa maksettu osuus 23,00 €')).toBeVisible()
  await expect.element(screen.getByRole('button', { name: 'Palauta' })).toBeEnabled()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-excess-two-payments')
})

// The same participant keeps the place but the secretary returns only a part of the payment
// (KOE-1102): the part kept back goes in the handling fee, and the text under the table says so.
it('explains a partial refund as the part kept back in the handling fee', async () => {
  mockTransactions.current = [itemisedPayment]
  const screen = await render(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        <AppSnackbarProvider>
          <ConfirmProvider>
            <RefundDialog
              event={{ ...eventWithStaticDates, cost: 100, costMember: 100 }}
              open
              registration={{ ...registrationWithStaticDates, group: { key: '2021-02-10-ap', number: 1 } }}
            />
          </ConfirmProvider>
        </AppSnackbarProvider>
      </LocalizationProvider>
    </ThemeProvider>
  )

  await screen.getByRole('radio', { name: 'Palauta valittu maksu, käsittelykulun voi vähentää' }).click()
  await expect.element(screen.getByText(/^Jos palautat vain osan maksusta/)).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-partial')
})

// A refund still on its way counts (KOE-1614): its amount on its row, and only what is left in the
// total, so a second refund cannot be started on the same money.
it('counts a refund on its way', async () => {
  mockTransactions.current = [
    itemisedPayment,
    {
      ...payment,
      amount: 3000,
      createdAt: new Date('2026-01-02T12:00:00Z'),
      handlingCost: 500,
      status: 'pending',
      transactionId: 'refund-123',
      type: 'refund',
      user: 'Sihteeri',
    },
  ]
  const screen = await renderOpen()

  await expect.element(screen.getByText('15,00 €').first()).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('refund-dialog-pending-refund')
})
