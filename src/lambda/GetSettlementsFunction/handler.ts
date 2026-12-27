import type { Settlement } from '../../types'
import { lambda, response } from '../lib/lambda'
import { authorizeOrganizer } from '../lib/organizerAuth'
import { listSettlements } from '../lib/payments/settlement'

/** The settlements Paytrail has paid to a club (KOE-1527): ?organizerId=, for those who may see its payment report. */
const getSettlementsLambda = lambda('getSettlements', async (event) => {
  const organizerId = await authorizeOrganizer(event, event.queryStringParameters?.organizerId)

  return response<Settlement[]>(200, await listSettlements(organizerId), event)
})

export default getSettlementsLambda
