import type { JsonRegistrationTransaction } from '../../types'
import { authorizeEvent } from '../lib/eventAuth'
import { getParam, lambda, response } from '../lib/lambda'
import { publishCancelledRegistration, refreshTransactionStatusesFromPaytrail } from '../lib/payments/payment'
import { getRegistration } from '../lib/registration'
import { readTransactionsByReference } from '../lib/repositories/transactionRepository'

const getRegistrationTransactionsLambda = lambda('getRegistrationTransactions', async (event) => {
  const { eventId } = await authorizeEvent(event, () => getParam(event, 'eventId'))

  const id = getParam(event, 'id')
  const reference = `${eventId}:${id}`
  const transactions = await readTransactionsByReference(reference)
  const registration = await getRegistration(eventId, id)
  const { cancelled, transactions: refreshedTransactions } = await refreshTransactionStatusesFromPaytrail(
    transactions,
    registration
  )
  await Promise.all(cancelled.map((settled) => publishCancelledRegistration(settled)))

  // The name Paytrail reported and the settlement are for the club's payment report only (KOE-1527).
  const answer = refreshedTransactions?.map(
    ({ reportedPayerName: _reportedPayerName, settlement: _settlement, ...transaction }): JsonRegistrationTransaction =>
      transaction
  )

  return response(200, answer, event)
})

export default getRegistrationTransactionsLambda
