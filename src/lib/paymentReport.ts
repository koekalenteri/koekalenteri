import type { TFunction } from 'i18next'
import type {
  JsonDogEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  JsonTransaction,
  Language,
  PaymentReport,
  PaymentReportRow,
  SettledTransaction,
  SettlementName,
} from '../types'
import { formatDate, formatDateSpan } from '../i18n/dates'
import { localizedEventName } from './event'
import { EMAIL_REFUND_PROVIDER, hasMoneyMoved, localizedProviderName, paymentPayerName } from './payment'
import { trimmedName } from './registration'

/**
 * The payment a refund returns, among its registration's transactions: the one whose line the refund
 * names by `stamp`. A refund without lines names none; it is the only settled payment's when there is
 * exactly one, and otherwise undefined rather than a guess.
 */
export const findRefundedPayment = (
  refund: Pick<JsonRefundTransaction, 'items'>,
  transactions: readonly (JsonPaymentTransaction | JsonRefundTransaction)[]
): JsonPaymentTransaction | undefined => {
  const payments = transactions.filter((transaction) => transaction.type === 'payment')
  const stamps = new Set(refund.items?.map((item) => item.stamp))
  if (stamps.size) return payments.find((payment) => payment.items?.some((item) => stamps.has(item.stamp)))

  const settled = payments.filter(hasMoneyMoved)
  return settled.length === 1 ? settled[0] : undefined
}

interface PaymentReportSource {
  /** The club whose report the row is for. */
  organizerId: string
  event: Pick<JsonDogEvent, 'endDate' | 'eventType' | 'id' | 'name' | 'names' | 'startDate'>
  /** The payment a refund returns (`findRefundedPayment`); none for a payment. */
  refundedPayment?: JsonPaymentTransaction
  /** Undefined when the entry is not stored any more. */
  registration: Pick<JsonRegistration, 'dog' | 'handler' | 'payer'> | undefined
  transaction: SettledTransaction
}

/**
 * Whether a refund goes back to the one who paid. An email refund goes to the entry's payer at that
 * moment, who need not be the same person, so its payment's payer is not taken for the one it went to.
 */
const isReturnedToPayer = ({ provider }: Pick<JsonTransaction, 'provider'>): boolean =>
  provider !== EMAIL_REFUND_PROVIDER

/**
 * A payer's name as `nameOf` reads it: the transaction's own, and for a refund without one its
 * payment's, when the money went back to the one who paid (`isReturnedToPayer`).
 */
const payerNameOf = (
  nameOf: (transaction: JsonTransaction) => string | undefined,
  transaction: SettledTransaction,
  refundedPayment?: JsonPaymentTransaction
): string | undefined => {
  const name = nameOf(transaction)
  if (name || !refundedPayment || !isReturnedToPayer(transaction)) return name
  return nameOf(refundedPayment)
}

/**
 * The name Paytrail reported, for the club whose settlement it came with: another club's settlements, and what
 * they tell, are not told to this one.
 */
const reportedPayerNameFor =
  (organizerId: string) =>
  ({ reportedPayerName, settlement }: JsonTransaction): string | undefined =>
    settlement?.organizerId === organizerId ? reportedPayerName : undefined

/**
 * A transaction as a row of the payment report. It names only what the report shows of the event and
 * the entry. A refund takes the bank reference from its payment. Where no payer is on record
 * (`paymentPayerName`), the entry's payer of today is given apart, as `currentPayerName`. The name
 * Paytrail reported (`reportedPayerNameFor`) is a field of its own beside either. A row whose entry is missing
 * is marked, and has only what the transaction and the event tell.
 */
export const toPaymentReportRow = ({
  event,
  organizerId,
  refundedPayment,
  registration,
  transaction,
}: PaymentReportSource): PaymentReportRow => {
  const { provider, reference, statusAt, transactionId } = transaction
  const { endDate, eventType, id, name, names, startDate } = event
  const payerName = payerNameOf(paymentPayerName, transaction, refundedPayment)
  const common = {
    currentPayerName: payerName ? undefined : trimmedName(registration?.payer),
    dogName: registration?.dog.name,
    event: { endDate, eventType, id, name, names, startDate },
    handlerName: registration?.handler?.name,
    payerName,
    provider,
    reference,
    registrationMissing: registration ? undefined : (true as const),
    reportedPayerName: payerNameOf(reportedPayerNameFor(organizerId), transaction, refundedPayment),
    settledAt: statusAt,
    transactionId,
  }

  if (transaction.type === 'refund') {
    return {
      ...common,
      amount: -transaction.amount,
      bankReference: refundedPayment?.bankReference,
      handlingCost: transaction.handlingCost,
      paymentTransactionId: refundedPayment?.transactionId,
      type: 'refund',
    }
  }

  return {
    ...common,
    amount: transaction.amount,
    bankReference: transaction.bankReference,
    duplicate: transaction.duplicatePaymentAt ? true : undefined,
    type: 'payment',
  }
}

interface PaymentReportSum {
  amount: number
  count: number
}

/** The report's totals, all in cents. */
interface PaymentReportTotals {
  /** Handling fees kept from the refunds. Shown apart: that money never moved, so `net` leaves it out. */
  handlingCost: number
  /** Payments less refunds. */
  net: number
  payments: PaymentReportSum
  /** What was sent back, as a positive amount. */
  refunds: PaymentReportSum
}

export const paymentReportTotals = (
  rows: readonly Pick<PaymentReportRow, 'amount' | 'handlingCost' | 'type'>[]
): PaymentReportTotals => {
  const totals: PaymentReportTotals = {
    handlingCost: 0,
    net: 0,
    payments: { amount: 0, count: 0 },
    refunds: { amount: 0, count: 0 },
  }
  for (const { amount, handlingCost = 0, type } of rows) {
    const sum = type === 'refund' ? totals.refunds : totals.payments
    sum.amount += Math.abs(amount)
    sum.count += 1
    totals.handlingCost += handlingCost
    totals.net += amount
  }
  return totals
}

/** What a row is to the reader. A payment charged twice is named apart, since it is to be refunded. */
const reportedKind = ({ duplicate, type }: PaymentReportRow): PaymentReportRow['type'] | 'duplicate' =>
  duplicate ? 'duplicate' : type

/**
 * The payer a row names and where the name comes from: the one the transaction records, or the entry's
 * payer of today. Both were typed on the entry, and neither is the account holder's name. Without the
 * entry there may be no name, and the source tells why.
 */
const reportedPayer = ({ currentPayerName, payerName, registrationMissing }: PaymentReportRow) => {
  if (payerName) return { name: payerName, source: 'recorded' } as const
  if (registrationMissing) return { name: undefined, source: 'missing' } as const
  return currentPayerName ? ({ name: currentPayerName, source: 'current' } as const) : undefined
}

/** A settlement as the reader knows it: by the day the money was paid, and the bank reference when there is one. */
export const settlementName = (
  { createdAt, settledAt, settlementReference }: SettlementName,
  t: TFunction<'translation'>
): string => {
  const name = settledAt
    ? t('paymentReport.settlement.name', { date: formatDate(settledAt, 'd.M.yyyy') })
    : t('paymentReport.settlement.nameUnpaid', { date: formatDate(createdAt, 'd.M.yyyy') })
  return settlementReference
    ? t('paymentReport.settlement.nameWithReference', { name, reference: settlementReference })
    : name
}

/** A row's values as the page's table and the spreadsheet both show them. */
export const paymentReportRowTexts = (row: PaymentReportRow, t: TFunction<'translation'>, language: Language) => ({
  dog: row.registrationMissing ? t('paymentReport.registrationMissing') : row.dogName,
  eventDate: formatDateSpan(row.event.startDate, language, { end: row.event.endDate }),
  eventName: localizedEventName(row.event, language),
  handler: row.registrationMissing ? t('paymentReport.registrationMissing') : row.handlerName,
  kind: reportedKind(row),
  payer: reportedPayer(row),
  provider: localizedProviderName(row.provider, t),
  // In Finnish time, whatever the reader's: the month is a Finnish one.
  settledAt: formatDate(row.settledAt, 'dd.MM.yyyy HH:mm'),
  settlement: row.settlement && settlementName(row.settlement, t),
})

/**
 * Which of the columns that Paytrail's settlement reports fill in a report has: those with a value on some row,
 * and the fee also without one when `withFees`.
 */
export const paytrailColumns = (rows: readonly PaymentReportRow[], withFees = false) => ({
  fee: withFees || rows.some(({ fee }) => fee !== undefined),
  reportedPayer: rows.some(({ reportedPayerName }) => Boolean(reportedPayerName)),
  settlement: rows.some(({ settlement }) => settlement !== undefined),
})

/** Why a row of a month's or an event's report may have no settlement or fee. Empty when it has no such column. */
export const settlementColumnNotes = (rows: readonly PaymentReportRow[], t: TFunction<'translation'>): string[] => {
  const columns = paytrailColumns(rows)
  if (!columns.settlement) return []

  const page = t('paymentReport.title')
  const scope = t('paymentReport.scope.settlement')
  const notes = [t('paymentReport.notes.settlementRows', { page, scope })]
  if (columns.fee && rows.some(({ fee, settlement }) => settlement && fee === undefined)) {
    notes.push(t('paymentReport.notes.feeMissing'))
  }
  return notes
}

/** Why a row may lack the name Paytrail reported, in any of the reports. Empty when there is no such column. */
export const reportedPayerNotes = (rows: readonly PaymentReportRow[], t: TFunction<'translation'>): string[] =>
  paytrailColumns(rows).reportedPayer
    ? [t('paymentReport.notes.reportedPayer', { column: t('paymentReport.columns.reportedPayer') })]
    : []

/** Cents as euros; a row without the amount keeps an empty cell, not a zero. */
export const euros = (cents: number | undefined): number | undefined => (cents === undefined ? undefined : cents / 100)

/** What the page and the spreadsheet show of a report. Only a month's report tells of missing events. */
export type PaymentReportContent = Pick<PaymentReport, 'rows'> & Partial<Pick<PaymentReport, 'eventMissing'>>

/** Tells how many of the month's payments and refunds have no event, or undefined when none do. */
export const missingEventsNote = (
  eventMissing: PaymentReportContent['eventMissing'],
  t: TFunction<'translation'>
): string | undefined => {
  if (!eventMissing) return undefined

  const { payments, refunds } = eventMissing
  const count = payments + refunds
  if (count === 0) return undefined

  const paymentsText = payments > 0 && t('paymentReport.eventMissing.payments', { count: payments })
  const refundsText = refunds > 0 && t('paymentReport.eventMissing.refunds', { count: refunds })
  const transactions =
    paymentsText && refundsText
      ? t('paymentReport.eventMissing.both', { payments: paymentsText, refunds: refundsText })
      : paymentsText || refundsText
  return t('paymentReport.eventMissing.note', { count, transactions })
}

export type SpreadsheetValue = number | string | undefined

/** Paytrail's fees have parts of a cent, which are kept to a thousandth: rounded row by row, their sum would drift. */
export const PARTS_OF_CENT = 1000

/** Paytrail's fee for the sheet with its parts of a cent, and without what a division by 100 may add to them. */
const feeEuros = ({ fee }: Pick<PaymentReportRow, 'fee'>): number | undefined =>
  fee === undefined ? undefined : Math.round(fee * PARTS_OF_CENT) / (100 * PARTS_OF_CENT)

interface DataColumns<Row> {
  /** Columns only one of the reports has, beside the amount. */
  amountColumns?: readonly { header: string; value: (row: Row) => SpreadsheetValue }[]
  /** Gives the column of Paytrail's fee also when no row has one. */
  withFees?: boolean
}

/** The data of a report's sheet: a header row, then the rows in the order they settled. */
export const paymentReportDataRows = <Row extends PaymentReportRow>(
  rows: readonly Row[],
  t: TFunction<'translation'>,
  language: Language,
  { amountColumns = [], withFees }: DataColumns<Row> = {}
): SpreadsheetValue[][] => {
  const columns = paytrailColumns(rows, withFees)
  return [
    [
      t('paymentReport.columns.eventDate'),
      t('paymentReport.columns.eventType'),
      t('paymentReport.columns.eventName'),
      t('paymentReport.columns.dog'),
      t('paymentReport.columns.handler'),
      t('paymentReport.columns.payer'),
      t('paymentReport.columns.payerSource'),
      ...(columns.reportedPayer ? [t('paymentReport.columns.reportedPayer')] : []),
      t('paymentReport.columns.provider'),
      t('paymentReport.columns.settledAt'),
      t('paymentReport.columns.kind'),
      t('paymentReport.columns.amount'),
      ...amountColumns.map(({ header }) => header),
      ...(columns.fee ? [t('paymentReport.columns.fee')] : []),
      t('paymentReport.columns.handlingCost'),
      ...(columns.settlement ? [t('paymentReport.columns.settlement')] : []),
      t('paymentReport.columns.transactionId'),
      t('paymentReport.columns.paymentTransactionId'),
      t('paymentReport.columns.bankReference'),
      t('paymentReport.columns.reference'),
    ],
    ...rows.map((row) => {
      const { dog, eventDate, eventName, handler, kind, payer, provider, settledAt, settlement } =
        paymentReportRowTexts(row, t, language)
      return [
        eventDate,
        row.event.eventType,
        eventName,
        dog,
        handler,
        payer?.name,
        payer && t(`paymentReport.payerSource.${payer.source}`),
        ...(columns.reportedPayer ? [row.reportedPayerName] : []),
        provider,
        settledAt,
        t(`paymentReport.kind.${kind}`),
        euros(row.amount),
        ...amountColumns.map(({ value }) => value(row)),
        ...(columns.fee ? [feeEuros(row)] : []),
        euros(row.handlingCost),
        ...(columns.settlement ? [settlement] : []),
        row.transactionId,
        row.paymentTransactionId,
        row.bankReference,
        row.reference,
      ]
    }),
  ]
}

/**
 * The sheet of a month's or an event's report. The notes on what is missing come after an empty row, so
 * that they are no part of the data a sum or a filter takes.
 */
export const paymentReportSpreadsheetRows = (
  { eventMissing, rows }: PaymentReportContent,
  t: TFunction<'translation'>,
  language: Language
): SpreadsheetValue[][] => {
  const missingNote = missingEventsNote(eventMissing, t)
  const notes = [
    ...(missingNote ? [missingNote] : []),
    ...settlementColumnNotes(rows, t),
    ...reportedPayerNotes(rows, t),
  ]
  return [...paymentReportDataRows(rows, t, language), ...(notes.length ? [[], ...notes.map((note) => [note])] : [])]
}
