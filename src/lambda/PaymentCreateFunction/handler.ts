import type { CreatePaymentResponse, JsonConfirmedEvent } from '../../types'
import { paytrailRefusalBody } from '../../lib/payment'
import { paymentCreateSchema } from '../../lib/schema/payment'
import { getFrontendOrigin } from '../lib/api-gw'
import { authorize } from '../lib/auth'
import { getLiveEvent } from '../lib/event'
import { parseJSONWithFallback } from '../lib/json'
import { lambda, response } from '../lib/lambda'
import { createPayment } from '../lib/payments/paymentWorkflow'
import { PaytrailError } from '../lib/payments/paytrail'
import { authorizeRegistrationAccess, getRegistration } from '../lib/registration'
import { validateBody } from '../lib/request'
import { getApiHost } from '../utils/proxyEvent'

/**
 * paymentCreate is called by client to start the payment process
 */
const paymentCreateLambda = lambda('paymentCreate', async (event) => {
  const { eventId, registrationId } = validateBody(paymentCreateSchema, parseJSONWithFallback(event.body))

  const registration = await getRegistration(eventId, registrationId)
  authorizeRegistrationAccess(event, registration)
  const confirmedEvent = await getLiveEvent<JsonConfirmedEvent>(eventId)

  try {
    const created = await createPayment({
      apiHost: getApiHost(event),
      confirmedEvent,
      origin: getFrontendOrigin(event),
      readUser: () => authorize(event),
      registration,
    })
    if (created.kind === 'paid') return response<string>(204, 'Already paid', event)
    if (created.kind === 'unanswered') return response<undefined>(500, undefined, event)

    return response<CreatePaymentResponse>(200, created.payment, event)
  } catch (error: unknown) {
    // Paytrail's own words, marked as Paytrail's: the payment page puts them in the payer's language
    // (KOE-1513). Answered rather than thrown, so a Paytrail 5xx is not logged again as unhandled.
    if (error instanceof PaytrailError) return response(error.status, paytrailRefusalBody(error.error), event)

    throw error
  }
})

export default paymentCreateLambda
