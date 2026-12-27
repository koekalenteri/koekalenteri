import type { VerifyPaymentResponse } from '../../types'
import type { PaytrailCallbackParams } from '../types/paytrail'
import { paymentAudit } from '../../lib/audit'
import { formatMoney } from '../../lib/money'
import { getProviderName, isPaymentReturnFresh, transactionActor } from '../../lib/payment'
import { parseJSONWithFallback } from '../lib/json'
import { lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import {
  CallbackRefusedError,
  parseParams,
  publishCancelledRegistration,
  readCallbackTransaction,
  settleFailedTransaction,
  verifyParams,
} from '../lib/payments/payment'
import { getRegistration, getRegistrationEditToken } from '../lib/registration'

/**
 * paymentVerify is called by client when returning from payment provider.
 */
const paymentVerifyLambda = lambda('paymentVerify', async (event) => {
  const params: Partial<PaytrailCallbackParams> = parseJSONWithFallback(event.body)
  const { eventId, registrationId, transactionId, status: paymentStatus } = parseParams(params)
  // Known only once the return is verified and its registration read, and only while the return is
  // fresh. The return address does not carry it, so a step that fails after that still answers with it
  // (KOE-1625).
  let editToken: string | undefined

  try {
    await verifyParams(params)

    /**
     * NB: the stored transaction status is probably outdated, since its updated by callback from the payment provider.
     */
    // Never a refund: its parameters would fail it below (KOE-1608).
    const transaction = await readCallbackTransaction(transactionId, 'payment')
    if (!transaction) throw new Error(`Transaction with id '${transactionId}' was not found`)

    const status = paymentStatus === 'fail' ? 'error' : 'ok'
    const registration = await getRegistration(eventId, registrationId)
    // Decided from the row as read, before this return settles it.
    if (isPaymentReturnFresh(transaction, paymentStatus)) editToken = getRegistrationEditToken(registration)

    if (status === 'error') {
      // Settled through the same step the provider's cancel callback uses: whichever of the two
      // reaches it first writes the row and publishes, the other finds nothing left to change
      // (KOE-1526, KOE-1529). The open page gets its pay button back without a reload.
      const settled = await settleFailedTransaction(transaction, registration, 'openPayments', {
        auditActor: transactionActor,
        auditMessage: (t, p) => paymentAudit('paymentFailed', getProviderName(p), formatMoney(t.amount / 100)),
        provider: params['checkout-provider'],
      })
      if (settled.cancelled) await publishCancelledRegistration(settled.cancelled)
    }

    return response<VerifyPaymentResponse>(200, { editToken, eventId, paymentStatus, registrationId, status }, event)
  } catch (e) {
    logger.error('failed to verify payment', { error: e, eventId, registrationId })
    // A refusal is an answer about this return, so the client must not read it as "try again later"
    // and leave the payer waiting; anything else may still resolve itself (KOE-1484).
    const status = e instanceof CallbackRefusedError ? 'refused' : 'error'
    const answer: VerifyPaymentResponse = { eventId, paymentStatus, registrationId, status }
    // Nothing about a refused return is verified, so its answer never carries the token.
    if (status === 'error' && editToken) answer.editToken = editToken
    return response<VerifyPaymentResponse>(200, answer, event)
  }
})

export default paymentVerifyLambda
