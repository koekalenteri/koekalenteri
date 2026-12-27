import type { JsonTransaction } from '../../types'
import type { PaytrailCallbackParams } from '../types/paytrail'
import { paymentAudit } from '../../lib/audit'
import { formatMoney } from '../../lib/money'
import { getProviderName, transactionActor } from '../../lib/payment'
import { lambda, response } from '../lib/lambda'
import {
  parseParams,
  publishCancelledRegistration,
  readCallbackTransaction,
  settleFailedTransaction,
  updateTransactionStatus,
  verifyParams,
} from '../lib/payments/payment'
import { completeSuccessfulPayment } from '../lib/payments/paymentWorkflow'
import { getRegistration } from '../lib/registration'

/**
 * paymentSuccess is called by payment provider, to update successful payment status
 */
const paymentSuccessLambda = lambda('paymentSuccess', async (event) => {
  const params: Partial<PaytrailCallbackParams> = event.queryStringParameters ?? {}
  const { eventId, provider, registrationId, status, transactionId } = parseParams(params)

  await verifyParams(params)
  if (!transactionId) throw new Error('Missing transaction id')

  // A refund's own signed parameters verify here too: refused before anything is written (KOE-1608).
  const storedTransaction = await readCallbackTransaction(transactionId, 'payment')
  const callbackAmount = Number.parseInt(params['checkout-amount'] ?? '', 10)
  if (!storedTransaction && status !== 'ok') {
    throw new Error(`Transaction with id '${transactionId}' was not found`)
  }
  if (!Number.isInteger(callbackAmount) || callbackAmount <= 0) {
    throw new Error(`Transaction '${transactionId}' callback amount is invalid`)
  }
  const transaction: JsonTransaction = storedTransaction ?? {
    amount: callbackAmount,
    createdAt: new Date().toISOString(),
    reference: `${eventId}:${registrationId}`,
    stamp: params['checkout-stamp'] ?? transactionId,
    status: 'new',
    transactionId,
    type: 'payment',
  }

  const reference = `${eventId}:${registrationId}`
  if (transaction.reference !== reference) {
    throw new Error(`Transaction '${transactionId}' has reference '${transaction.reference}', expected '${reference}'`)
  }
  if (callbackAmount !== transaction.amount) {
    throw new Error(`Transaction '${transactionId}' callback amount does not match the stored amount`)
  }

  if (status === 'ok') {
    await completeSuccessfulPayment(eventId, registrationId, transaction, provider, Boolean(storedTransaction))
  } else if (status === 'fail') {
    // Settled through the same step every other failure writer uses (KOE-1529): a success callback
    // reporting fail is as final as the provider's own cancel callback.
    const registration = await getRegistration(eventId, registrationId)
    const settled = await settleFailedTransaction(transaction, registration, 'openPayments', {
      auditActor: transactionActor,
      auditMessage: (t, p) => paymentAudit('paymentFailed', getProviderName(p), formatMoney(t.amount / 100)),
      provider,
    })
    if (settled.cancelled) await publishCancelledRegistration(settled.cancelled)
  } else {
    await updateTransactionStatus(transaction, status, provider)
  }

  return response(200, undefined, event)
})

export default paymentSuccessLambda
