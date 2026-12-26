import type { DepositObstacle, JsonTransaction, UnknownTransactions } from '../types'
import { isRecord } from './typeGuards'

/** One payment or refund of a settlement as Paytrail reports it. Its fields are read, never trusted. */
type ReportedRow = Record<string, unknown>

/** What a settlement's report tells of one of our transactions. */
interface MatchedTransaction {
  transactionId: string
  /** Paytrail's own amount in cents, negative when it gives a refund so. Absent when it could not be read. */
  amount?: number
  /** Paytrail's fee, in cents. Absent when it gave none, or none that can be read. */
  fee?: number
  /** Only on a payment, and only when Paytrail gave a name. */
  reportedPayerName?: string
}

interface SettlementReportContent {
  matched: MatchedTransaction[]
  unknown: UnknownTransactions
  /** Why the deposit cannot be worked out from the rows. Empty when it can. */
  depositObstacles: DepositObstacle[]
}

/** A report is a list of rows. Nothing else signed by the same secret is one (`verifySignedBody`). */
export const isSettlementReport = (body: unknown): body is ReportedRow[] => Array.isArray(body) && body.every(isRecord)

const isGiven = (value: unknown): boolean => value !== undefined && value !== null && value !== ''

/** Whether a row says it is of another settlement than `settlementId`. One that names none does not. */
export const isOfOtherSettlement = (row: ReportedRow, settlementId: string): boolean =>
  isGiven(row.settlementId) && String(row.settlementId) !== settlementId

/** The id of the transaction a row is about, or undefined when it names none. */
export const reportedTransactionId = ({ transactionId }: ReportedRow): string | undefined =>
  typeof transactionId === 'string' && transactionId ? transactionId : undefined

/** Paytrail's fees have parts of a cent, which are kept to a thousandth: rounded row by row, their sum would drift. */
const PARTS_OF_CENT = 1000

/** Rounds off what floating point adds to a sum of cents. */
const cleanCents = (cents: number) => Math.round(cents * PARTS_OF_CENT) / PARTS_OF_CENT

/** Paytrail's euros in cents, or undefined when the value is no amount of money. */
const eurosToCents = (euros: unknown): number | undefined => {
  if (typeof euros !== 'number') return undefined
  const cents = cleanCents(euros * 100)
  return Number.isSafeInteger(Math.round(cents * PARTS_OF_CENT)) ? cents : undefined
}

/** What was paid or refunded: whole cents. */
const readAmount = ({ amount }: ReportedRow): number | undefined => {
  const cents = eurosToCents(amount)
  return Number.isInteger(cents) ? cents : undefined
}

/** Paytrail's fee of a row. `readable` is false when a part is there but is no amount; without any there is no fee. */
const readFee = ({ paymentMethodCommission, paymentMethodFee }: ReportedRow): { fee?: number; readable: boolean } => {
  const parts = [paymentMethodFee, paymentMethodCommission].filter(isGiven).map(eurosToCents)
  const readable = parts.filter((part) => part !== undefined)
  if (readable.length < parts.length) return { readable: false }
  return { fee: parts.length ? cleanCents(readable.reduce((sum, part) => sum + part, 0)) : undefined, readable: true }
}

type RowKind = JsonTransaction['type'] | 'unclear'

/**
 * What a row is by itself. One that names an original payment without a negative amount may be either:
 * how Paytrail gives a refund has not been seen.
 */
const kindOf = (amount: number | undefined, { originalTradeReference }: ReportedRow): RowKind => {
  if (amount !== undefined && amount < 0) return 'refund'
  return isGiven(originalTradeReference) ? 'unclear' : 'payment'
}

const hasRefundItems = ({ refunditems }: ReportedRow): boolean =>
  Array.isArray(refunditems) ? refunditems.length > 0 : isGiven(refunditems)

/** We send no Shop-in-Shop commission, so one in the report is something not accounted for. */
const hasCommission = ({ shopInShopCommission, shopInShopCommissionVatAmount }: ReportedRow): boolean =>
  [shopInShopCommission, shopInShopCommissionVatAmount].some((value) => isGiven(value) && value !== 0)

type OwnTransaction = Pick<JsonTransaction, 'amount' | 'transactionId' | 'type'>

/**
 * Our transaction the row is, by its id. Our own type decides what it is, but a row that may return
 * money is never our payment, whatever its id: counted as one, it would add what it takes away.
 */
const matchOf = (kind: RowKind, transaction: OwnTransaction | undefined): OwnTransaction | undefined =>
  transaction?.type === 'payment' && kind !== 'payment' ? undefined : transaction

const payerNameOf = ({ payerName }: ReportedRow): string | undefined =>
  (typeof payerName === 'string' && payerName.trim()) || undefined

/** A row read, with our transaction it is and what in it keeps the deposit from being worked out. */
const readRow = (row: ReportedRow, own: ReadonlyMap<string | undefined, OwnTransaction>) => {
  const amount = readAmount(row)
  const { fee, readable } = readFee(row)
  const kind = kindOf(amount, row)
  const transactionId = reportedTransactionId(row)
  const transaction = matchOf(kind, own.get(transactionId))

  const obstacles: DepositObstacle[] = []
  if (amount === undefined) obstacles.push('amount')
  else if (transaction && Math.abs(amount) !== transaction.amount) obstacles.push('difference')
  if (!readable) obstacles.push('fee')
  if (!transaction && kind === 'unclear') obstacles.push('unclearKind')
  if (hasRefundItems(row)) obstacles.push('refundItems')
  if (hasCommission(row)) obstacles.push('commission')

  return {
    amount,
    fee,
    kind: transaction?.type ?? kind,
    obstacles,
    payerName: payerNameOf(row),
    transaction,
    transactionId,
  }
}

type ReadRow = ReturnType<typeof readRow>

/** Whether two rows tell of the same payment, or of the same refund: one of them may be counted twice. */
const hasRepeated = (rows: readonly ReadRow[]): boolean => {
  const keys = rows.flatMap(({ kind, transactionId }) => (transactionId ? [`${kind}:${transactionId}`] : []))
  return new Set(keys).size < keys.length
}

/** Our transactions among the rows, each once: of rows that repeat one, the first is kept. */
const matchedOf = (rows: readonly ReadRow[]): MatchedTransaction[] => {
  const matched = new Map<string, MatchedTransaction>()
  for (const { amount, fee, payerName, transaction } of rows) {
    if (!transaction || matched.has(transaction.transactionId)) continue
    matched.set(transaction.transactionId, {
      amount,
      fee,
      reportedPayerName: transaction.type === 'payment' ? payerName : undefined,
      transactionId: transaction.transactionId,
    })
  }
  return [...matched.values()]
}

/** An amount that could not be read, or that may be either way, is in the count only. */
const unknownOf = (rows: readonly ReadRow[]): UnknownTransactions => {
  const unknown = rows.filter(({ transaction }) => !transaction)
  return {
    amount: unknown.reduce((sum, { amount, kind }) => sum + (kind === 'unclear' ? 0 : (amount ?? 0)), 0),
    count: unknown.length,
    fee: cleanCents(unknown.reduce((sum, { fee }) => sum + (fee ?? 0), 0)),
  }
}

/**
 * What a settlement's report tells: of each of `transactions`, ours that its rows name, and of the rows
 * that are none of ours only their number and sums (KOE-1527). Paytrail's amount is kept also where it
 * differs from ours.
 *
 * Neither a refund, a fee nor a payer's name has been seen in a real report. So every row that could
 * make the deposit wrong is an obstacle to working it out, rather than a guess: a refund that may be
 * both a row and an item of its payment's row would be taken off twice.
 */
export const readSettlementReport = (
  report: readonly ReportedRow[],
  transactions: readonly OwnTransaction[]
): SettlementReportContent => {
  const own = new Map<string | undefined, OwnTransaction>(
    transactions.map((transaction) => [transaction.transactionId, transaction])
  )
  const rows = report.map((row) => readRow(row, own))
  const obstacles = new Set(rows.flatMap((row) => row.obstacles))
  if (hasRepeated(rows)) obstacles.add('repeated')

  return { depositObstacles: [...obstacles], matched: matchedOf(rows), unknown: unknownOf(rows) }
}
