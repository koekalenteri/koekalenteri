import type {
  EventPaymentReport,
  JsonDogEvent,
  JsonTransaction,
  PaymentReport,
  PaymentReportRow,
  SettledTransaction,
} from '../../../types'
import { dayEnd, dayStart, monthDays, TIME_ZONE } from '../../../lib/day'
import { hasMoneyMoved } from '../../../lib/payment'
import { findRefundedPayment, toPaymentReportRow } from '../../../lib/paymentReport'
import { mapWithConcurrency } from '../../../lib/utils'
import { LambdaError } from '../lambda'
import { logger } from '../log'
import { readEvent } from '../repositories/eventRepository'
import { readEventRegistrations, readRegistration } from '../repositories/registrationRepository'
import { readSettlement } from '../repositories/settlementRepository'
import { readSettledTransactions, readTransactionsByReference } from '../repositories/transactionRepository'

/** How many of a report's rows or entries are worked on at once, each with one or two reads of its own. */
const READ_CONCURRENCY = 20

/** Reads each key once, however many rows ask for it. */
const readOnce = <T>(read: (key: string) => Promise<T>) => {
  const reads = new Map<string, Promise<T>>()
  return (key: string): Promise<T> => {
    const started = reads.get(key) ?? read(key)
    reads.set(key, started)
    return started
  }
}

const parseReference = (reference: string) => {
  const [eventId, registrationId] = reference.split(':')
  return { eventId, registrationId }
}

const readReferenceRegistration = async (reference: string) => {
  const { eventId, registrationId } = parseReference(reference)
  return readRegistration(eventId, registrationId)
}

type EventTransaction = { event: JsonDogEvent; transaction: SettledTransaction }

/** The transactions with their events, and those whose event is not there any more. */
const readEvents = async (settled: SettledTransaction[]) => {
  const eventOf = readOnce(readEvent)
  const events = await mapWithConcurrency(settled, READ_CONCURRENCY, ({ reference }) =>
    eventOf(parseReference(reference).eventId)
  )

  const withEvent: EventTransaction[] = []
  const eventMissing: SettledTransaction[] = []
  for (const [index, transaction] of settled.entries()) {
    const event = events[index]
    if (event) withEvent.push({ event, transaction })
    else eventMissing.push(transaction)
  }
  return { eventMissing, withEvent }
}

const readReferenceTransactions = async (reference: string) => {
  const transactions = await readTransactionsByReference(reference)
  if (!transactions) throw new Error(`Transactions of '${reference}' were not read`)
  return transactions
}

/** What tells in the log which report a line is of. */
type ReportLogFields = Record<string, string>

/**
 * The transactions as rows of the club's report, in the order given, and those whose event is missing: such a
 * one cannot be a row. The entries are read, and rows made, only of the events `isOwn` accepts. A row whose
 * registration is missing says so. Both kinds of missing are logged by their ids for tracing.
 */
export const listPaymentReportRows = async (
  organizerId: string,
  settled: SettledTransaction[],
  logFields: ReportLogFields,
  isOwn: (event: JsonDogEvent) => boolean = () => true
): Promise<{ eventMissing: SettledTransaction[]; rows: PaymentReportRow[] }> => {
  const { eventMissing, withEvent } = await readEvents(settled)
  if (eventMissing.length) {
    logger.warn('payment report left out transactions whose event is missing', {
      ...logFields,
      transactions: eventMissing.map(({ reference, transactionId }) => ({
        eventId: parseReference(reference).eventId,
        transactionId,
      })),
    })
  }

  const registrationOf = readOnce(readReferenceRegistration)
  const transactionsOf = readOnce(readReferenceTransactions)
  const refundedPaymentOf = async (transaction: SettledTransaction) =>
    transaction.type === 'refund'
      ? findRefundedPayment(transaction, await transactionsOf(transaction.reference))
      : undefined

  const own = withEvent.filter(({ event }) => isOwn(event))
  const rows = await mapWithConcurrency(own, READ_CONCURRENCY, async ({ event, transaction }) =>
    toPaymentReportRow({
      event,
      organizerId,
      refundedPayment: await refundedPaymentOf(transaction),
      registration: await registrationOf(transaction.reference),
      transaction,
    })
  )

  const registrationMissing = rows.filter((row) => row.registrationMissing)
  if (registrationMissing.length) {
    logger.warn('payment report lists transactions whose registration is missing', {
      ...logFields,
      transactions: registrationMissing.map(({ reference, transactionId }) => ({
        ...parseReference(reference),
        transactionId,
      })),
    })
  }

  return { eventMissing, rows }
}

/**
 * The rows with the settlement each was paid in and Paytrail's fee of it, where that settlement's report has
 * come (KOE-1527). The money of an event that has changed organizer was paid to the earlier club, whose
 * settlement is not told to the present one. A settlement that is not there, or no longer has the
 * transaction, leaves the row as it is.
 */
const withSettlements = async (
  organizerId: string,
  rows: PaymentReportRow[],
  transactions: SettledTransaction[]
): Promise<PaymentReportRow[]> => {
  const settlementOf = new Map(transactions.map(({ settlement, transactionId }) => [transactionId, settlement]))
  const readOwnSettlement = readOnce((settlementId) => readSettlement(organizerId, settlementId))

  return mapWithConcurrency(rows, READ_CONCURRENCY, async (row) => {
    const paidIn = settlementOf.get(row.transactionId)
    if (paidIn?.organizerId !== organizerId) return row

    const stored = await readOwnSettlement(paidIn.settlementId)
    const reported = stored?.transactions?.find(({ transactionId }) => transactionId === row.transactionId)
    if (!stored || !reported) return row

    const { createdAt, settledAt, settlementReference } = stored
    return { ...row, fee: reported.fee, settlement: { createdAt, settledAt, settlementReference } }
  })
}

/**
 * The club's payments and refunds settled in the month (`yyyy-MM`, in Finnish time), in the order they
 * settled (KOE-1527). A row is the club's when the event's organizer is the club now: money paid before
 * an event changed organizer is listed by the new one. The month's rows of every club are read, so the
 * events are read first and the other clubs' rows dropped before anything about their entries is.
 * Transactions whose event is missing are only counted: without the event no one knows whose they are,
 * and one of them must not keep every club from its report.
 */
export const getPaymentReport = async (organizerId: string, month: string): Promise<PaymentReport> => {
  const days = monthDays(month)
  if (!days) throw new LambdaError(400, 'Invalid month')

  const settled = await readSettledTransactions(
    dayStart(days.first, TIME_ZONE).toISOString(),
    dayEnd(days.last, TIME_ZONE).toISOString()
  )
  const { eventMissing, rows } = await listPaymentReportRows(
    organizerId,
    settled,
    { month },
    (event) => event.organizer.id === organizerId
  )

  const refunds = eventMissing.filter(({ type }) => type === 'refund').length
  return {
    eventMissing: { payments: eventMissing.length - refunds, refunds },
    month,
    organizerId,
    rows: await withSettlements(organizerId, rows, settled),
  }
}

/** `hasMoneyMoved` for a row as read, which then is a `SettledTransaction`. */
export const isSettledTransaction = (transaction: JsonTransaction): transaction is SettledTransaction =>
  hasMoneyMoved(transaction)

/**
 * The event's payments and refunds over its whole life, in the order they settled (KOE-1527): the rows
 * the monthly reports have of it. They are found through its entries, cancelled and unfinished ones too,
 * so a transaction whose registration is missing is not among them; the club's monthly report lists it.
 */
export const getEventPaymentReport = async (event: JsonDogEvent): Promise<EventPaymentReport> => {
  const registrations = await readEventRegistrations(event.id)

  const entries = await mapWithConcurrency(registrations, READ_CONCURRENCY, async (registration) => {
    const transactions = await readReferenceTransactions(`${event.id}:${registration.id}`)
    const settled = transactions.filter(isSettledTransaction)
    const rows = settled.map((transaction) =>
      toPaymentReportRow({
        event,
        organizerId: event.organizer.id,
        refundedPayment: transaction.type === 'refund' ? findRefundedPayment(transaction, transactions) : undefined,
        registration,
        transaction,
      })
    )
    return { rows, settled }
  })

  const rows = await withSettlements(
    event.organizer.id,
    entries.flatMap((entry) => entry.rows),
    entries.flatMap((entry) => entry.settled)
  )
  // ISO instants, which sort as text.
  rows.sort((a, b) => a.settledAt.localeCompare(b.settledAt))
  return { eventId: event.id, rows }
}
