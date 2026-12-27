import type {
  CreatePaymentResponse,
  JsonConfirmedEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  PaymentItem,
  TransactionItem,
} from '../../types'
import type { PaymentCustomer } from '../types/paytrail'
import { nanoid } from 'nanoid'
import { auditUser } from '../../lib/audit'
import { isPaymentWindowOpen } from '../../lib/event'
import {
  getPaymentPicture,
  isEventOpenForPayment,
  isPaymentInProgress,
  isPaymentOpenForPlace,
  isStalePendingPayment,
  paytrailRefusalBody,
  STALE_PENDING_PAYMENT_AGE_MS,
} from '../../lib/payment'
import { isDuplicatePayment, registrationActor, trimmedName } from '../../lib/registration'
import { paymentCreateSchema } from '../../lib/schema/payment'
import { splitName } from '../../lib/string'
import { mapWithConcurrency } from '../../lib/utils'
import { getFrontendOrigin } from '../lib/api-gw'
import { authorize } from '../lib/auth'
import { getLiveEvent } from '../lib/event'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, lambda, response } from '../lib/lambda'
import { dropOpenTransaction, paymentDescription } from '../lib/payments/payment'
import { PaytrailError, paytrail } from '../lib/payments/paytrail'
import { authorizeRegistrationAccess, findReadyTwin, getRegistration } from '../lib/registration'
import { readOrganizer } from '../lib/repositories/organizerRepository'
import { claimTransactionCreation, releaseTransactionCreation } from '../lib/repositories/registrationRepository'
import {
  createPaymentTransaction,
  failUnfinishedTransaction,
  readTransactionsByReference,
} from '../lib/repositories/transactionRepository'
import { validateBody } from '../lib/request'
import { getApiHost } from '../utils/proxyEvent'

/**
 * Paytrail's line shape, built from ours. Units and VAT are its concerns, not the application's:
 * one entry, one fee, and no VAT on a trial fee.
 */
const toPaytrailItem = (item: TransactionItem): PaymentItem => ({
  description: item.description,
  merchant: item.merchantId ?? '',
  productCode: item.eventId ?? '',
  reference: item.registrationId ?? '',
  stamp: item.stamp,
  unitPrice: item.amount ?? 0,
  units: 1,
  vatPercentage: 0,
})
const canReuseNewTransaction = (current: JsonPaymentTransaction | undefined, candidate: JsonPaymentTransaction) =>
  !current || new Date(candidate.createdAt).getTime() > new Date(current.createdAt).getTime()

// A refund shares the payment's reference; it is RefundCreate's to finish, never touched here. A
// type predicate, not a plain boolean, so the rest of the loop below narrows without a cast.
const isUnfinishedPayment = (tx: JsonPaymentTransaction | JsonRefundTransaction): tx is JsonPaymentTransaction =>
  tx.type === 'payment' && (tx.status === 'new' || tx.status === 'pending')

const inspectExistingTransactions = async (
  reference: string,
  registration: Pick<JsonRegistration, 'eventId' | 'id'>
) => {
  const existingTransactions = await readTransactionsByReference(reference)

  if (!existingTransactions) {
    return { freshPendingTransaction: false, reusableNewTransaction: undefined }
  }

  let freshPendingTransaction = false
  let reusableNewTransaction: JsonPaymentTransaction | undefined
  const staleTransactions: JsonPaymentTransaction[] = []

  for (const tx of existingTransactions) {
    if (!isUnfinishedPayment(tx)) continue

    if (isStalePendingPayment(tx.createdAt, tx.statusAt)) {
      staleTransactions.push(tx)
      continue
    }

    if (isPaymentInProgress(tx)) {
      freshPendingTransaction = true
      continue
    }

    if (canReuseNewTransaction(reusableNewTransaction, tx)) {
      reusableNewTransaction = tx
    }
  }

  // Resolves each stale attempt and drops it from the open set, same as every other writer, but
  // with no audit row: nothing failed here, the attempt was simply never finished (KOE-1529).
  // One at a time, in order (AGENTS.md, Promises and async): a registration realistically has at
  // most one or two stale transactions here, and each one's own pair of writes (the transaction
  // row, then the registration's open set) is easiest to reason about settled fully before the
  // next one starts, rather than interleaved with it.
  await mapWithConcurrency(staleTransactions, 1, async (tx) => {
    await failUnfinishedTransaction(tx.transactionId)
    await dropOpenTransaction(registration, 'openPayments', tx.transactionId)
  })

  return { freshPendingTransaction, reusableNewTransaction }
}

/**
 * The refusals the entry and the trial decide before any money is looked at: a cancelled entry, a
 * trial that asks no fee (KOE-1526), and one whose week for paying after it has gone (KOE-1589).
 */
const assertOpenForPayment = (jsonEvent: JsonConfirmedEvent, registration: Pick<JsonRegistration, 'cancelled'>) => {
  if (registration.cancelled) {
    throw httpError(404, 'Registration not found')
  }

  // A trial that is not confirmed, a cancelled one say, asks nothing of anyone (KOE-1526).
  if (!isEventOpenForPayment(jsonEvent)) {
    throw httpError(404, 'Event is not open for payment')
  }

  // A fee is paid at the latest in the week after the trial, whatever the classes' state; a payment
  // started in time is still settled after (PaymentSuccess, PaymentVerify).
  if (!isPaymentWindowOpen(jsonEvent)) {
    throw httpError(404, 'Event is closed for payment')
  }
}

/**
 * The refusals the dog's own rows decide. Both come before the transactions are looked at, or an old
 * unfinished one would hand back its Paytrail link (KOE-1693, KOE-1695), and neither touches them.
 */
const assertNotPaidElsewhere = async (registration: JsonRegistration) => {
  // The mark, not the status: a duplicate whose fee went back reads `refunded`.
  if (isDuplicatePayment(registration)) {
    throw httpError(409, 'A payment charged twice cannot be paid again')
  }

  // Paying here would only be found a duplicate in PaymentSuccess, with the money charged (KOE-1695).
  if (await findReadyTwin(registration)) {
    throw httpError(410, { message: 'Gone: the dog already has another registration to this event' })
  }
}

/**
 * paymentCreate is called by client to start the payment process
 */
const paymentCreateLambda = lambda('paymentCreate', async (event) => {
  const { eventId, registrationId } = validateBody(paymentCreateSchema, parseJSONWithFallback(event.body))

  const registration = await getRegistration(eventId, registrationId)
  authorizeRegistrationAccess(event, registration)
  const jsonEvent = await getLiveEvent<JsonConfirmedEvent>(eventId)

  assertOpenForPayment(jsonEvent, registration)

  await assertNotPaidElsewhere(registration)

  // Only the amount is read, and it does not depend on open payments (a payment in progress is
  // answered 409 below, from the transactions themselves), so none are loaded.
  const picture = getPaymentPicture(jsonEvent, registration, [])

  // Paying at confirmation, only a place pays: the rule the pay offer reads (KOE-1526).
  if (!isPaymentOpenForPlace(jsonEvent, registration)) {
    throw httpError(403, 'Payment not allowed - registration must be picked first')
  }

  const organizer = await readOrganizer(jsonEvent.organizer.id)
  if (!organizer?.paytrailMerchantId) {
    throw httpError(412, `Organizer ${jsonEvent.organizer.id} does not have MerchantId!`)
  }

  const reference = `${eventId}:${registrationId}`
  const { freshPendingTransaction, reusableNewTransaction } = await inspectExistingTransactions(reference, registration)

  if (reusableNewTransaction?.paymentResponse) {
    return response<CreatePaymentResponse>(200, reusableNewTransaction.paymentResponse, event)
  }

  if (freshPendingTransaction) {
    throw httpError(409, 'Payment already in progress')
  }

  // What is still owed of the fee as the entry reads now: the whole of it, or the part a corrected
  // membership added after a member-price payment (KOE-722). A fee that went back is owed again only
  // once the entry holds a place; a reserve's is settled, and gets 204 (KOE-1526).
  const amount = Math.round(100 * picture.due)
  if (amount <= 0) {
    return response<string>(204, 'Already paid', event)
  }
  const stamp = nanoid()

  const items: TransactionItem[] = [
    {
      amount,
      description: paymentDescription(jsonEvent, 'fi'),
      eventId,
      merchantId: organizer.paytrailMerchantId,
      registrationId,
      stamp: nanoid(),
    },
  ]

  const customer: PaymentCustomer = {
    // We don't want to deliver the receipt from Paytrail to the customer, hence adding '.local' to the email. KOE-763
    email: (registration.payer?.email && `${registration.payer.email}.local`) ?? '',
    ...splitName(registration?.payer?.name),
    phone: registration.payer?.phone,
  }

  const language = registration.language === 'en' ? 'EN' : 'FI'

  if (!(await claimTransactionCreation('payment', eventId, registrationId, stamp, STALE_PENDING_PAYMENT_AGE_MS))) {
    throw httpError(409, 'Payment already in progress')
  }

  let result: CreatePaymentResponse | undefined | null
  try {
    result = await paytrail.createPayment({
      amount,
      apiHost: getApiHost(event),
      customer,
      items: items.map(toPaytrailItem),
      language,
      origin: getFrontendOrigin(event),
      reference,
      stamp,
    })
  } catch (error: unknown) {
    await releaseTransactionCreation('payment', eventId, registrationId, stamp)
    if (error instanceof PaytrailError) {
      // Paytrail's own words, marked as Paytrail's: the payment page puts them in the payer's language
      // (KOE-1513). Answered rather than thrown, so a Paytrail 5xx is not logged again as unhandled.
      return response(error.status, paytrailRefusalBody(error.error), event)
    }

    throw error
  }

  if (!result) {
    await releaseTransactionCreation('payment', eventId, registrationId, stamp)
    return response<undefined>(500, undefined, event)
  }

  // The public route has no login to name; the registration's people name the payment then, and
  // the audit rows say so.
  const actor = (await authorize(event)) ?? registrationActor(registration)
  const transaction: JsonPaymentTransaction = {
    amount,
    bankReference: result.reference,
    createdAt: new Date().toISOString(),
    items,
    payerName: trimmedName(registration.payer),
    paymentResponse: result,
    reference,
    stamp,
    status: 'new',
    transactionId: result.transactionId,
    type: 'payment',
    ...auditUser(actor),
  }
  await createPaymentTransaction(transaction, eventId, registrationId, new Date().toISOString())

  return response<CreatePaymentResponse>(200, result, event)
})

export default paymentCreateLambda
