import type { PaymentReport } from '../../types'
import { lambda, response } from '../lib/lambda'
import { authorizeOrganizer } from '../lib/organizerAuth'
import { getPaymentReport } from '../lib/payments/paymentReport'

/**
 * A club's payments and refunds of one month, for its bookkeeping (KOE-1527):
 * ?organizerId=&month=yyyy-MM. The club must be one the caller belongs to, unless they are an admin.
 */
const getPaymentReportLambda = lambda('getPaymentReport', async (event) => {
  const { month, organizerId: requested } = event.queryStringParameters ?? {}
  const organizerId = await authorizeOrganizer(event, requested)

  return response<PaymentReport>(200, await getPaymentReport(organizerId, month ?? ''), event)
})

export default getPaymentReportLambda
