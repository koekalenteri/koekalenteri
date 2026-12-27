import type { EventPaymentReport } from '../../types'
import { authorizeEvent } from '../lib/eventAuth'
import { getParam, lambda, response } from '../lib/lambda'
import { getEventPaymentReport } from '../lib/payments/paymentReport'

/** An event's payments and refunds over its whole life, for its organizer and the admins (KOE-1527). */
const getEventPaymentReportLambda = lambda('getEventPaymentReport', async (event) => {
  const { item } = await authorizeEvent(event, () => getParam(event, 'eventId'))

  return response<EventPaymentReport>(200, await getEventPaymentReport(item), event)
})

export default getEventPaymentReportLambda
