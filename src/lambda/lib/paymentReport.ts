import type { PaymentReport, SettledTransaction } from '../../types'
import { dayEnd, dayStart, monthDays, TIME_ZONE } from '../../lib/day'
import { findRefundedPayment, toPaymentReportRow } from '../../lib/paymentReport'
import { mapWithConcurrency } from '../../lib/utils'
import { LambdaError } from './lambda'
import { readEvent } from './repositories/eventRepository'
import { readRegistration } from './repositories/registrationRepository'
import { readSettledTransactions, readTransactionsByReference } from './repositories/transactionRepository'

/** How many of the report's rows are worked on at once, each with one or two reads of its own. */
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

/*
 * Events and registrations are only soft-deleted, so a missing one is a fault: the report fails, as it
 * does for a read that fails, rather than leave money out without a word.
 */
const readReportEvent = async (eventId: string) => {
  const event = await readEvent(eventId)
  if (!event) throw new Error(`Event '${eventId}' of a settled transaction was not found`)
  return event
}

const readReportRegistration = async (reference: string) => {
  const [eventId, registrationId] = reference.split(':')
  const registration = await readRegistration(eventId, registrationId)
  if (!registration) throw new Error(`Registration '${reference}' of a settled transaction was not found`)
  return registration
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
 */
export const getPaymentReport = async (organizerId: string, month: string): Promise<PaymentReport> => {
  const days = monthDays(month)
  if (!days) throw new LambdaError(400, 'Invalid month')

  const settled = await readSettledTransactions(
    dayStart(days.first, TIME_ZONE).toISOString(),
    dayEnd(days.last, TIME_ZONE).toISOString()
  )

  const eventOf = readOnce(readReportEvent)
  const withEvents = await mapWithConcurrency(settled, READ_CONCURRENCY, async (transaction) => ({
    event: await eventOf(transaction.reference.split(':')[0]),
    transaction,
  }))
  const own = withEvents.filter(({ event }) => event.organizer.id === organizerId)

  const registrationOf = readOnce(readReportRegistration)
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

  return { month, organizerId, rows }
}
