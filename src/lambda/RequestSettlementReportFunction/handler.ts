import type { Settlement } from '../../types'
import { settlementReportSchema } from '../../lib/schema/payment'
import { parseJSONWithFallback } from '../lib/json'
import { lambda, response } from '../lib/lambda'
import { authorizeOrganizer } from '../lib/organizerAuth'
import { requestSettlementReport } from '../lib/payments/settlement'
import { validateBody } from '../lib/request'
import { getApiHost } from '../utils/proxyEvent'

/**
 * Asks Paytrail for the report of one of a club's settlements (KOE-1527), for those who may see the
 * club's payment report. With `again`, a new one is asked for also when one has been received.
 */
const requestSettlementReportLambda = lambda('requestSettlementReport', async (event) => {
  const { again, organizerId, settlementId } = validateBody(settlementReportSchema, parseJSONWithFallback(event.body))
  await authorizeOrganizer(event, organizerId)

  return response<Settlement>(
    200,
    await requestSettlementReport(organizerId, settlementId, getApiHost(event), again),
    event
  )
})

export default requestSettlementReportLambda
