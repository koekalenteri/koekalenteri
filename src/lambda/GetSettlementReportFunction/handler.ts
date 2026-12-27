import type { SettlementReport } from '../../types'
import { getParam, lambda, response } from '../lib/lambda'
import { authorizeOrganizer } from '../lib/organizerAuth'
import { getSettlementReport } from '../lib/payments/settlement'

/**
 * One settlement of a club, with its report once received (KOE-1527): ?organizerId=, for those who may
 * see the club's payment report. Asks nothing of Paytrail, so a page can wait for a report on it.
 */
const getSettlementReportLambda = lambda('getSettlementReport', async (event) => {
  const organizerId = await authorizeOrganizer(event, event.queryStringParameters?.organizerId)

  return response<SettlementReport>(200, await getSettlementReport(organizerId, getParam(event, 'settlementId')), event)
})

export default getSettlementReportLambda
