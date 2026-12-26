import type { JsonSettlementRecord, Settlement, SettlementStatus } from '../../types'
import type { PaytrailSettlement } from '../types/paytrail'
import { nanoid } from 'nanoid'
import {
  isOfOtherSettlement,
  isSettlementReport,
  readSettlementReport,
  reportedTransactionId,
} from '../../lib/settlement'
import { isDefined } from '../../lib/typeGuards'
import { mapWithConcurrency } from '../../lib/utils'
import { httpError } from './lambda'
import { logger } from './log'
import { createSettlementCallbackUrl, PaytrailError, paytrail } from './paytrail'
import { readOrganizer } from './repositories/organizerRepository'
import {
  claimSettlementRequest,
  readSettlement,
  readSettlements,
  receiveSettlement,
  releaseSettlementRequest,
} from './repositories/settlementRepository'
import { readTransactions, recordTransactionSettlement } from './repositories/transactionRepository'

/** How long an asked report is waited for before it can be asked for again. */
const SETTLEMENT_REQUEST_LIVE_MS = 15 * 60 * 1000

/** How many of a report's transactions are written at once: each is a row and a partition of its own. */
const TRANSACTION_WRITE_CONCURRENCY = 20

const staleBefore = () => new Date(Date.now() - SETTLEMENT_REQUEST_LIVE_MS).toISOString()

const statusOf = (stored: JsonSettlementRecord | undefined): SettlementStatus => {
  if (stored?.receivedAt) return 'received'
  return stored?.requestId && stored.requestedAt && stored.requestedAt >= staleBefore() ? 'requested' : 'new'
}

/** Paytrail's settlement as this application names it. */
const toSettlementFields = ({ createdAt, id, settledAt, settlementReference }: PaytrailSettlement) => ({
  createdAt,
  settledAt: settledAt ?? null,
  settlementId: String(id),
  settlementReference: settlementReference ?? null,
})

/** The settlement for the page. The request's id stays here: it is what lets the report in. */
const toSettlement = (
  { createdAt, settledAt, settlementId, settlementReference }: ReturnType<typeof toSettlementFields>,
  stored: JsonSettlementRecord | undefined
): Settlement => {
  const status = statusOf(stored)
  return {
    createdAt,
    receivedAt: stored?.receivedAt,
    requestedAt: status === 'requested' ? stored?.requestedAt : undefined,
    settledAt,
    settlementId,
    settlementReference,
    status,
  }
}

const unusableMerchant = (organizerId: string) =>
  httpError(412, `Organizer ${organizerId} does not have a valid MerchantId!`)

/** The club's Paytrail account as the number Paytrail takes. */
const readMerchantId = async (organizerId: string): Promise<number> => {
  const merchantId = (await readOrganizer(organizerId))?.paytrailMerchantId?.trim()
  if (!merchantId || !/^\d+$/.test(merchantId)) throw unusableMerchant(organizerId)

  return Number(merchantId)
}

/**
 * Paytrail's refusal as our own answer: `notFound` for a 404, and the wait for too many requests. Any
 * other failure goes on as it is, for the wrapper to log without Paytrail's text and answer 500.
 */
const asAnswer = (error: unknown, notFound: Error): unknown => {
  if (!(error instanceof PaytrailError)) return error
  if (error.status === 404) return notFound
  if (error.status === 429) {
    return httpError(429, { error: 'Too many requests to Paytrail', retryAfter: error.retryAfter })
  }
  return error
}

const fetchSettlements = async (organizerId: string, merchantId: number) => {
  try {
    return (await paytrail.getSettlements(merchantId)).map(toSettlementFields)
  } catch (error) {
    throw asAnswer(error, unusableMerchant(organizerId))
  }
}

/** The club's settlements as Paytrail lists them, the newest first, each with where its report stands (KOE-1527). */
export const listSettlements = async (organizerId: string): Promise<Settlement[]> => {
  const settlements = await fetchSettlements(organizerId, await readMerchantId(organizerId))
  const stored = new Map((await readSettlements(organizerId)).map((row) => [row.settlementId, row]))

  return settlements.map((settlement) => toSettlement(settlement, stored.get(settlement.settlementId)))
}

/**
 * Asks Paytrail for the report of one of the club's settlements, and answers where it stands (KOE-1527).
 * Paytrail posts the report later. One already received or waited for is answered without asking again.
 * The settlement must be on Paytrail's list of the club's own, so another club's cannot be asked for by
 * its id. The request is stored first: the report may come before Paytrail has answered the request.
 */
export const requestSettlementReport = async (
  organizerId: string,
  settlementId: string,
  apiHost: string
): Promise<Settlement> => {
  const stored = await readSettlement(organizerId, settlementId)
  if (stored && statusOf(stored) !== 'new') return toSettlement(stored, stored)

  const merchantId = await readMerchantId(organizerId)
  const settlements = await fetchSettlements(organizerId, merchantId)
  const settlement = settlements.find((candidate) => candidate.settlementId === settlementId)
  if (!settlement) throw httpError(404, 'Settlement not found')

  const request = {
    ...settlement,
    merchantId: String(merchantId),
    organizerId,
    requestedAt: new Date().toISOString(),
    requestId: nanoid(),
  }
  if (!(await claimSettlementRequest(request, staleBefore()))) {
    return toSettlement(settlement, await readSettlement(organizerId, settlementId))
  }

  try {
    await paytrail.requestSettlementReport(
      merchantId,
      settlementId,
      createSettlementCallbackUrl(apiHost, organizerId, settlementId, request.requestId)
    )
  } catch (error) {
    await releaseSettlementRequest(organizerId, settlementId, request.requestId)
    throw asAnswer(error, httpError(404, 'Settlement not found'))
  }

  return toSettlement(settlement, request)
}

/** The JSON a body holds, or undefined. What is wrong with it is not told: the parser quotes the body, and with it a name. */
const parseReport = (rawBody: string): unknown => {
  try {
    return JSON.parse(rawBody)
  } catch {
    return undefined
  }
}

/** One answer whether the request never was, has been answered or was replaced, so it tells nothing of which. */
const noSuchRequest = () => httpError(404, 'No such request')

/**
 * Takes in the report Paytrail posted for a request of ours (KOE-1527). `rawBody` is one whose signature
 * has been checked, which does not make it a report: anything but a list of rows is refused, and so is a
 * list that names another settlement. A late report is as good as one in time while its request is stored.
 *
 * The transactions are written first and the settlement last, with its request taken: a failure on the way
 * leaves the request open, and the same report can come again. A transaction that another settlement takes
 * in the meantime is such a failure, and the repeat finds it there. Every number is in the last write, so a
 * settlement never has some of one report and some of another.
 */
export const receiveSettlementReport = async (
  organizerId: string,
  settlementId: string,
  requestId: string,
  rawBody: string
): Promise<void> => {
  const report = parseReport(rawBody)
  if (!isSettlementReport(report)) throw httpError(400, 'Not a settlement report')

  const stored = await readSettlement(organizerId, settlementId)
  if (!stored?.requestId || stored.requestId !== requestId) throw noSuchRequest()
  if (report.some((row) => isOfOtherSettlement(row, settlementId))) {
    throw httpError(400, 'The report is of another settlement')
  }

  const reportedIds = new Set(report.map(reportedTransactionId).filter(isDefined))
  const { depositObstacles, settled, transactions, unknown } = readSettlementReport(
    report,
    await readTransactions([...reportedIds]),
    settlementId
  )

  await mapWithConcurrency(settled, TRANSACTION_WRITE_CONCURRENCY, ({ reportedPayerName, transactionId }) =>
    recordTransactionSettlement(transactionId, { organizerId, settlementId }, reportedPayerName)
  )

  const received = await receiveSettlement(organizerId, settlementId, requestId, {
    depositObstacles,
    receivedAt: new Date().toISOString(),
    transactions,
    unknownTransactions: unknown,
  })
  if (!received) throw noSuchRequest()

  logger.info('settlement report received', {
    depositObstacles,
    organizerId,
    settlementId,
    transactions: transactions.length,
    unknownTransactions: unknown.count,
  })
}
