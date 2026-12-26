import type {
  EventPaymentReport,
  JsonDogEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  PaymentReport,
  SettledTransaction,
} from '../../types'
import { dayEnd, dayStart, monthDays, TIME_ZONE } from '../../lib/day'
import { hasMoneyMoved } from '../../lib/payment'
import { findRefundedPayment, toPaymentReportRow } from '../../lib/paymentReport'
import { mapWithConcurrency } from '../../lib/utils'
import { LambdaError } from './lambda'
import { logger } from './log'
import { readEvent } from './repositories/eventRepository'
import { readEventRegistrations, readRegistration } from './repositories/registrationRepository'
import { readSettledTransactions, readTransactionsByReference } from './repositories/transactionRepository'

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

/**
 * The month's transactions of the club, and those whose event is not there any more. Without the event
 * no one knows whose the latter are, and one of them must not keep every club from its report.
 */
const assignToClub = async (settled: SettledTransaction[], organizerId: string) => {
  const eventOf = readOnce(readEvent)
  const events = await mapWithConcurrency(settled, READ_CONCURRENCY, ({ reference }) =>
    eventOf(parseReference(reference).eventId)
  )

  const own: { event: JsonDogEvent; transaction: SettledTransaction }[] = []
  const eventMissing: SettledTransaction[] = []
  for (const [index, transaction] of settled.entries()) {
    const event = events[index]
    if (!event) eventMissing.push(transaction)
    else if (event.organizer.id === organizerId) own.push({ event, transaction })
  }
  return { eventMissing, own }
}

const readReferenceTransactions = async (reference: string) => {
  const transactions = await readTransactionsByReference(reference)
  if (!transactions) throw new Error(`Transactions of '${reference}' were not read`)
  return transactions
}

/**
 * The club's payments and refunds settled in the month (`yyyy-MM`, in Finnish time), in the order they
 * settled (KOE-1527). A row is the club's when the event's organizer is the club now: money paid before
 * an event changed organizer is listed by the new one. The month's rows of every club are read, so the
 * events are read first and the other clubs' rows dropped before anything about their entries is.
 * Transactions whose event is missing are only counted. One whose registration is missing is a row that
 * says so. Both are logged by their ids for tracing.
 */
export const getPaymentReport = async (organizerId: string, month: string): Promise<PaymentReport> => {
  const days = monthDays(month)
  if (!days) throw new LambdaError(400, 'Invalid month')

  const settled = await readSettledTransactions(
    dayStart(days.first, TIME_ZONE).toISOString(),
    dayEnd(days.last, TIME_ZONE).toISOString()
  )

  const { eventMissing, own } = await assignToClub(settled, organizerId)
  if (eventMissing.length) {
    logger.warn('payment report left out transactions whose event is missing', {
      month,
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

  const rows = await mapWithConcurrency(own, READ_CONCURRENCY, async ({ event, transaction }) =>
    toPaymentReportRow({
      event,
      refundedPayment: await refundedPaymentOf(transaction),
      registration: await registrationOf(transaction.reference),
      transaction,
    })
  )

  const registrationMissing = rows.filter((row) => row.registrationMissing)
  if (registrationMissing.length) {
    logger.warn('payment report lists transactions whose registration is missing', {
      month,
      transactions: registrationMissing.map(({ reference, transactionId }) => ({
        ...parseReference(reference),
        transactionId,
      })),
    })
  }

  const refunds = eventMissing.filter(({ type }) => type === 'refund').length
  return { eventMissing: { payments: eventMissing.length - refunds, refunds }, month, organizerId, rows }
}

const isSettled = (transaction: JsonPaymentTransaction | JsonRefundTransaction): transaction is SettledTransaction =>
  hasMoneyMoved(transaction)

/**
 * The event's payments and refunds over its whole life, in the order they settled (KOE-1527): the rows
 * the monthly reports have of it. They are found through its entries, cancelled and unfinished ones too,
 * so a transaction whose registration is missing is not among them; the club's monthly report lists it.
 */
export const getEventPaymentReport = async (event: JsonDogEvent): Promise<EventPaymentReport> => {
  const registrations = await readEventRegistrations(event.id)

  const rows = await mapWithConcurrency(registrations, READ_CONCURRENCY, async (registration) => {
    const transactions = await readReferenceTransactions(`${event.id}:${registration.id}`)
    return transactions.filter(isSettled).map((transaction) =>
      toPaymentReportRow({
        event,
        refundedPayment: transaction.type === 'refund' ? findRefundedPayment(transaction, transactions) : undefined,
        registration,
        transaction,
      })
    )
  })

  // ISO instants, which sort as text.
  return { eventId: event.id, rows: rows.flat().sort((a, b) => a.settledAt.localeCompare(b.settledAt)) }
}
