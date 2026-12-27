import type {
  JsonSettlementRecord,
  JsonTransaction,
  Settlement,
  SettlementReport,
  SettlementReportContent,
  SettlementStatus,
  SettlementTransaction,
} from '../../../types'
import type { PaytrailSettlement } from '../../types/paytrail'
import { nanoid } from 'nanoid'
import {
  isOfOtherSettlement,
  isSettlementReport,
  readSettlementReport,
  reportedTransactionId,
  sumOfTransactions,
  toSettlementReportRow,
} from '../../../lib/settlement'
import { isDefined } from '../../../lib/typeGuards'
import { mapWithConcurrency } from '../../../lib/utils'
import { httpError } from '../lambda'
import { logger } from '../log'
import { readOrganizer } from '../repositories/organizerRepository'
import {
  claimSettlementRequest,
  readSettlement,
  readSettlements,
  receiveSettlement,
  releaseSettlementRequest,
} from '../repositories/settlementRepository'
import { readTransactions, recordTransactionSettlement } from '../repositories/transactionRepository'
import { isSettledTransaction, listPaymentReportRows } from './paymentReport'
import { createSettlementCallbackUrl, PaytrailError, paytrail } from './paytrail'

/** How long an asked report is waited for before it can be asked for again. */
const SETTLEMENT_REQUEST_LIVE_MS = 15 * 60 * 1000

/** How many of a report's transactions are written at once: each is a row and a partition of its own. */
const TRANSACTION_WRITE_CONCURRENCY = 20

const staleBefore = () => new Date(Date.now() - SETTLEMENT_REQUEST_LIVE_MS).toISOString()

/** Whether a report is waited for: the first one, or a new one beside the one received. */
const isWaitedFor = (stored: JsonSettlementRecord | undefined): boolean =>
  Boolean(stored?.requestId && stored.requestedAt && stored.requestedAt >= staleBefore())

const statusOf = (stored: JsonSettlementRecord | undefined): SettlementStatus => {
  if (stored?.receivedAt) return 'received'
  return isWaitedFor(stored) ? 'requested' : 'new'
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
): Settlement => ({
  createdAt,
  receivedAt: stored?.receivedAt,
  requestedAt: isWaitedFor(stored) ? stored?.requestedAt : undefined,
  settledAt,
  settlementId,
  settlementReference,
  status: statusOf(stored),
})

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
 * With `again` a received one is asked for anew, and stays as it is until the new one replaces it.
 * The settlement must be on Paytrail's list of the club's own, so another club's cannot be asked for by
 * its id. The request is stored first: the report may come before Paytrail has answered the request.
 */
export const requestSettlementReport = async (
  organizerId: string,
  settlementId: string,
  apiHost: string,
  again = false
): Promise<Settlement> => {
  const stored = await readSettlement(organizerId, settlementId)
  if (stored && (isWaitedFor(stored) || (stored.receivedAt && !again))) return toSettlement(stored, stored)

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
  if (!(await claimSettlementRequest(request, staleBefore(), again))) {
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

  return toSettlement(settlement, { ...request, receivedAt: stored?.receivedAt })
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

/**
 * A settlement's transactions as rows of the payment report. One of ours that cannot be a row, since its
 * event is gone or our books do not have it as settled, is in `unlisted` and logged by its ids.
 */
const listTransactions = async (
  reported: SettlementTransaction[],
  settlement: Pick<JsonSettlementRecord, 'organizerId' | 'settlementId'>
): Promise<Pick<SettlementReportContent, 'rows' | 'unlisted'>> => {
  const stored = await readTransactions<JsonTransaction>(reported.map(({ transactionId }) => transactionId))
  const settled = stored.filter(isSettledTransaction).sort((a, b) => a.statusAt.localeCompare(b.statusAt))
  const { rows } = await listPaymentReportRows(settlement.organizerId, settled, settlement)

  const settledIds = new Set(settled.map(({ transactionId }) => transactionId))
  const unsettled = reported.filter(({ transactionId }) => !settledIds.has(transactionId))
  if (unsettled.length) {
    logger.warn('settlement report left out transactions that are not settled in our books', {
      ...settlement,
      transactions: unsettled.map(({ transactionId }) => ({ transactionId })),
    })
  }

  const reportedOf = new Map(reported.map((transaction) => [transaction.transactionId, transaction]))
  const listed = new Set(rows.map(({ transactionId }) => transactionId))
  return {
    rows: rows.map((row) => toSettlementReportRow(row, reportedOf.get(row.transactionId) ?? {})),
    unlisted: sumOfTransactions(reported.filter(({ transactionId }) => !listed.has(transactionId))),
  }
}

/**
 * Where a settlement's report stands and, once received, what it holds (KOE-1527): from our own tables
 * only, so a page may ask as often as it likes. A row is there also when its event has moved to another
 * club, since the settlement was paid to this one.
 */
export const getSettlementReport = async (organizerId: string, settlementId: string): Promise<SettlementReport> => {
  const stored = await readSettlement(organizerId, settlementId)
  if (!stored) throw httpError(404, 'Settlement not found')

  const settlement = { ...toSettlement(stored, stored), organizerId }
  const { depositObstacles, receivedAt, transactions, unknownTransactions } = stored
  if (!receivedAt) return settlement
  // They are written with `receivedAt`. Without them the sums would be wrong, not empty.
  if (!depositObstacles || !transactions || !unknownTransactions) {
    throw new Error(`The report of settlement '${settlementId}' is not whole`)
  }

  return {
    ...settlement,
    report: {
      ...(await listTransactions(transactions, { organizerId, settlementId })),
      depositObstacles,
      unknown: unknownTransactions,
    },
  }
}
