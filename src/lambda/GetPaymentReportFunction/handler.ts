import type { PaymentReport } from '../../types'
import { authorizeWithMemberOf } from '../lib/auth'
import { httpError, lambda, response } from '../lib/lambda'
import { getPaymentReport } from '../lib/paymentReport'

/**
 * A club's payments and refunds of one month, for its bookkeeping (KOE-1527):
 * ?organizerId=&month=yyyy-MM. The club must be one the caller belongs to, unless they are an admin.
 */
const getPaymentReportLambda = lambda('getPaymentReport', async (event) => {
  const { user, memberOf } = await authorizeWithMemberOf(event)

  const { month, organizerId } = event.queryStringParameters ?? {}
  if (!organizerId) throw httpError(400, 'Missing organizerId')
  if (!user.admin && !memberOf.includes(organizerId)) throw httpError(403, 'Forbidden')

  return response<PaymentReport>(200, await getPaymentReport(organizerId, month ?? ''), event)
})

export default getPaymentReportLambda
