import type { JsonSettlementRecord } from '../../../types'
import { CONFIG } from '../../config'
import CustomDynamoClient from '../../utils/CustomDynamoClient'
import { isConditionalCheckFailure } from '../api-gw'
import { logger } from '../log'

const dynamoDB = new CustomDynamoClient(CONFIG.settlementTable)

/** The club's settlements whose report has been asked for, in no particular order. */
export const readSettlements = async (organizerId: string): Promise<JsonSettlementRecord[]> =>
  (await dynamoDB.query<JsonSettlementRecord>({
    key: 'organizerId = :organizerId',
    values: { ':organizerId': organizerId },
  })) ?? []

/** One of the club's settlements as last written, or undefined when its report has never been asked for. */
export const readSettlement = async (organizerId: string, settlementId: string) =>
  dynamoDB.read<JsonSettlementRecord>({ organizerId, settlementId }, true)

/**
 * What a received report leaves on its settlement. All of it is written every time, so nothing of an
 * earlier report is left beside a new one.
 */
type ReceivedReport = Required<
  Pick<JsonSettlementRecord, 'depositObstacles' | 'receivedAt' | 'transactions' | 'unknownTransactions'>
>

/** A settlement with a request of its report in it. */
type SettlementRequest = Omit<JsonSettlementRecord, keyof ReceivedReport | 'requestedAt' | 'requestId'> &
  Required<Pick<JsonSettlementRecord, 'requestedAt' | 'requestId'>>

/**
 * Stores the request, unless another one made since `staleBefore` still waits for the report: false then.
 * So of two requests made at once only one gets to ask Paytrail. A report already received keeps the
 * request out too, unless a new one is asked for (`again`): it then stays as it is beside the request.
 */
export const claimSettlementRequest = async (
  { organizerId, settlementId, ...request }: SettlementRequest,
  staleBefore: string,
  again = false
): Promise<boolean> => {
  const noneWaited = '(attribute_not_exists(requestId) OR requestedAt < :staleBefore)'
  try {
    await dynamoDB.update({ organizerId, settlementId }, { set: request }, undefined, {
      expression: again ? noneWaited : `attribute_not_exists(receivedAt) AND ${noneWaited}`,
      values: { ':staleBefore': staleBefore },
    })
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}

/**
 * Takes the request back, if it is still the one stored, so the report can be asked for again. Never
 * rejects: a failure is logged, and the request then runs out by itself.
 */
export const releaseSettlementRequest = async (organizerId: string, settlementId: string, requestId: string) => {
  try {
    await dynamoDB.update({ organizerId, settlementId }, { remove: ['requestId', 'requestedAt'] }, undefined, {
      expression: 'requestId = :requestId',
      values: { ':requestId': requestId },
    })
  } catch (error) {
    if (isConditionalCheckFailure(error)) return
    logger.error('failed to release settlement request', { error, organizerId, settlementId })
  }
}

/**
 * Stores the received report and takes its request with it, if it is still the one stored: false when it
 * is not. So a report is received once, and one whose request a newer one has replaced not at all.
 */
export const receiveSettlement = async (
  organizerId: string,
  settlementId: string,
  requestId: string,
  report: ReceivedReport
): Promise<boolean> => {
  try {
    await dynamoDB.update(
      { organizerId, settlementId },
      { remove: ['requestId', 'requestedAt'], set: report },
      undefined,
      { expression: 'requestId = :requestId', values: { ':requestId': requestId } }
    )
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}
