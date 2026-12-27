import type {
  JsonConfirmedEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonUser,
  RefundItem,
  RefundPaymentResponse,
  TransactionItem,
} from '../../types'
import { nanoid } from 'nanoid'
import { refundAudit } from '../../lib/audit'
import { formatMoney } from '../../lib/money'
import {
  EMAIL_REFUND_PROVIDER,
  getProviderName,
  getRefundableAmount,
  paymentPayerName,
  paytrailRefusalBody,
} from '../../lib/payment'
import { trimmedName } from '../../lib/registration'
import { refundCreateSchema } from '../../lib/schema/payment'
import { audit, registrationAuditKey } from '../lib/audit'
import { authorizeWithMemberOf } from '../lib/auth'
import { getAuthorizedEvent } from '../lib/eventAuth'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, LambdaError, lambda, response } from '../lib/lambda'
import { refundPaytrailErrorAudit } from '../lib/payments/payment'
import { PaytrailError, paytrail } from '../lib/payments/paytrail'
import { getRegistration } from '../lib/registration'
import { readOrganizer } from '../lib/repositories/organizerRepository'
import { claimTransactionCreation, releaseTransactionCreation } from '../lib/repositories/registrationRepository'
import {
  createPendingRefundTransaction,
  createSettledRefundTransaction,
  readTransaction,
  readTransactionsByReference,
} from '../lib/repositories/transactionRepository'
import { validateBody } from '../lib/request'
import { getApiHost } from '../utils/proxyEvent'

const STALE_REFUND_CREATION_AGE_MS = 5 * 60 * 1000

const getData = async (transactionId: string, user: JsonUser, memberOf: string[]) => {
  const paymentTransaction = await readTransaction<JsonPaymentTransaction>(transactionId)

  if (!paymentTransaction) {
    throw new LambdaError(404, `Transaction with id '${transactionId}' was not found`)
  }

  const [eventId, registrationId] = paymentTransaction.reference.split(':')

  const jsonEvent = await getAuthorizedEvent<JsonConfirmedEvent>(user, memberOf, eventId)

  const registration = await getRegistration(eventId, registrationId)

  const organizer = await readOrganizer(jsonEvent.organizer.id)
  if (!organizer?.paytrailMerchantId) {
    throw new LambdaError(412, `Organizer ${jsonEvent.organizer.id} does not have MerchantId!`)
  }

  return { eventId, paymentTransaction, registration, registrationId }
}

/**
 * Refuses a refund and handling fee that add up to more than can be refunded, before anything is
 * claimed or sent. Paytrail bounds only the money it pays back, and the fee kept is never sent to it,
 * so this is the one check on the fee (KOE-1614).
 */
const assertWithinRefundable = async (
  paymentTransaction: JsonPaymentTransaction,
  reference: string,
  requested: number
) => {
  const transactions = (await readTransactionsByReference(reference)) ?? []
  const remaining = getRefundableAmount(paymentTransaction, transactions)
  if (requested > remaining) throw httpError(422, { remaining })
}

/**
 * refundCreate is called by client to refund a payment
 */
const refundCreateLambda = lambda('refundCreate', async (event) => {
  const { user, memberOf } = await authorizeWithMemberOf(event)

  const { transactionId, amount, handlingCost } = validateBody(refundCreateSchema, parseJSONWithFallback(event.body))

  const { paymentTransaction, eventId, registrationId, registration } = await getData(transactionId, user, memberOf)

  const reference = `${eventId}:${registrationId}`
  const stamp = nanoid()

  if (paymentTransaction.items && paymentTransaction.items.length !== 1) {
    throw new LambdaError(412, 'Unsupported transaction')
  }

  await assertWithinRefundable(paymentTransaction, reference, amount + handlingCost)

  const paymentItem = paymentTransaction.items?.[0]

  // What is recorded on the refund transaction, and what Paytrail is asked to refund. `stamp` names
  // the payment line being refunded; the refund line gets a stamp of its own.
  const items: TransactionItem[] | undefined = paymentItem && [
    { amount, eventId, registrationId, stamp: paymentItem.stamp },
  ]
  const refundItems: RefundItem[] | undefined = items?.map((item) => ({
    amount,
    refundReference: registrationId,
    refundStamp: nanoid(),
    stamp: item.stamp,
  }))

  if (!(await claimTransactionCreation('refund', eventId, registrationId, stamp, STALE_REFUND_CREATION_AGE_MS))) {
    return response<string>(409, 'Refund already in progress', event)
  }

  let result: RefundPaymentResponse | undefined
  try {
    result = await paytrail.refundPayment(
      getApiHost(event),
      transactionId,
      reference,
      stamp,
      refundItems,
      // if there are no items, this is a full refund and needs amount provided.
      refundItems ? undefined : amount,
      registration?.payer?.email
    )
  } catch (error: unknown) {
    await releaseTransactionCreation('refund', eventId, registrationId, stamp)
    if (error instanceof PaytrailError) {
      await audit({
        auditKey: registrationAuditKey(registration),
        ...refundPaytrailErrorAudit(error),
        user: user.name,
      })
      // Paytrail's own words, marked as Paytrail's: the dialog puts them in the secretary's language
      // and tells them from this API's own errors, which also answer `{ error }` (KOE-1511). Answered
      // rather than thrown: a rejection is logged with its text, and Paytrail's may quote the payer.
      return response(error.status, paytrailRefusalBody(error.error), event)
    }

    throw error
  }

  if (!result) {
    await releaseTransactionCreation('refund', eventId, registrationId, stamp)
    throw new LambdaError(500, 'refundPayment did not return a result')
  }

  // Paytrail asks the entry's current payer, whose address it was given above, for the account of an
  // email refund; any other refund follows the payment. A payment that records no payer leaves the
  // name out of the refund and its audit row: the current payer would be a guess (KOE-1765).
  const isEmailRefund = result.provider === EMAIL_REFUND_PROVIDER
  const payerName = isEmailRefund ? trimmedName(registration.payer) : paymentPayerName(paymentTransaction)

  const transaction: JsonRefundTransaction = {
    amount,
    createdAt: new Date().toISOString(),
    handlingCost,
    items,
    payerName,
    provider: result.provider,
    reference,
    stamp,
    status: result.status,
    transactionId: result.transactionId,
    type: 'refund',
    user: user.name,
  }
  // Every refund opens: it waits until applySuccessfulRefund (via the refundSuccess callback) or
  // settleFailedTransaction drops it again. `refundStatus` itself is written only for a synchronous,
  // already-settled refund (KOE-1529): PENDING is never written any more, and a pending or email
  // refund's own SUCCESS comes later, from applySuccessfulRefund, once it has actually been applied.
  const isPendingRefund = result.status === 'pending' || isEmailRefund
  const createRefund = isPendingRefund ? createPendingRefundTransaction : createSettledRefundTransaction
  await createRefund(transaction, eventId, registrationId, new Date().toISOString())

  if (isPendingRefund) {
    await audit({
      auditKey: registrationAuditKey(registration),
      ...refundAudit('refundPending', getProviderName(transaction.provider), formatMoney(amount / 100), payerName),
      user: transaction.user,
    })
  }

  return response<RefundPaymentResponse>(200, result, event)
})

export default refundCreateLambda
