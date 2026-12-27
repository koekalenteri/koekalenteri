import { getParam, lambda, response } from '../lib/lambda'
import { paytrail } from '../lib/payments/paytrail'
import { receiveSettlementReport } from '../lib/payments/settlement'

/**
 * Paytrail posts here the report of a settlement we asked for (KOE-1527), at the address
 * `createSettlementCallbackUrl` makes. Anyone can call it, so the signature is checked on the body as it
 * came before anything is parsed or read.
 */
const receiveSettlementReportLambda = lambda('receiveSettlementReport', async (event) => {
  const rawBody = event.body ?? ''
  if (!(await paytrail.verifySignedBody(event.headers, rawBody))) {
    throw new Error('Verifying settlement report signature failed')
  }

  await receiveSettlementReport(
    getParam(event, 'organizerId'),
    getParam(event, 'settlementId'),
    getParam(event, 'requestId'),
    rawBody
  )

  return response(200, undefined, event)
})

export default receiveSettlementReportLambda
