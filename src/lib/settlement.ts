import type {
  DepositObstacle,
  JsonTransaction,
  PaymentReportRow,
  SettlementReportContent,
  SettlementReportRow,
  SettlementSum,
  SettlementTransaction,
  UnknownTransactions,
} from '../types'
import { paymentReportTotals } from './paymentReport'
import { isRecord } from './typeGuards'

/** One payment or refund of a settlement as Paytrail reports it. Its fields are read, never trusted. */
type ReportedRow = Record<string, unknown>

/** A transaction of ours to point at the settlement, with the name Paytrail gave of its payer, if any. */
interface SettledTransaction {
  transactionId: string
  /** Only on a payment. */
  reportedPayerName?: string
}

interface ReadReport {
  /** Our transactions in the settlement. */
  transactions: SettlementTransaction[]
  /** Those of them that are in no other settlement. */
  settled: SettledTransaction[]
  unknown: UnknownTransactions
  /** Why the deposit cannot be worked out from the rows. Empty when it can. */
  depositObstacles: DepositObstacle[]
}

/**
 * A report is a list of rows. The parameters a payer's browser gets with a signature of ours are none
 * (`verifySignedBody`). The answer to `GET /settlements` is a list too, and signed: it is refused by its
 * method, which the signature check holds to POST, not here.
 */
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

type OwnTransaction = Pick<JsonTransaction, 'amount' | 'settlement' | 'transactionId' | 'type'>

/**
 * Our transaction the row is, by its id. Our own type decides what it is, but a row that may return
 * money is never our payment, whatever its id: counted as one, it would add what it takes away.
 */
const matchOf = (kind: RowKind, transaction: OwnTransaction | undefined): OwnTransaction | undefined =>
  transaction?.type === 'payment' && kind !== 'payment' ? undefined : transaction

const payerNameOf = ({ payerName }: ReportedRow): string | undefined =>
  (typeof payerName === 'string' && payerName.trim()) || undefined

/** An amount with the sign of what our own transaction is: Paytrail may give a refund either way. */
const signedBy = ({ type }: OwnTransaction, amount: number | undefined): number | undefined =>
  type === 'refund' && amount !== undefined ? 0 - Math.abs(amount) : amount

/** A row read, with our transaction it is and what in it keeps the deposit from being worked out. */
const readRow = (row: ReportedRow, own: ReadonlyMap<string | undefined, OwnTransaction>, settlementId: string) => {
  const reportedAmount = readAmount(row)
  const { fee, readable } = readFee(row)
  const reportedKind = kindOf(reportedAmount, row)
  const transactionId = reportedTransactionId(row)

  const transaction = matchOf(reportedKind, own.get(transactionId))
  const isElsewhere = transaction?.settlement !== undefined && transaction.settlement.settlementId !== settlementId
  const amount = transaction ? signedBy(transaction, reportedAmount) : reportedAmount
  const kind = transaction?.type ?? reportedKind

  const obstacles: DepositObstacle[] = []
  if (amount === undefined) obstacles.push('amount')
  else if (transaction && Math.abs(amount) !== transaction.amount) obstacles.push('difference')
  if (!readable || (kind === 'payment' && fee === undefined)) obstacles.push('fee')
  if (isElsewhere) obstacles.push('otherSettlement')
  if (kind === 'unclear') obstacles.push('unclearKind')
  if (hasRefundItems(row)) obstacles.push('refundItems')
  if (hasCommission(row)) obstacles.push('commission')

  return { amount, fee, isElsewhere, kind, obstacles, payerName: payerNameOf(row), transaction, transactionId }
}

type ReadRow = ReturnType<typeof readRow>

/** Whether two rows tell of the same payment, or of the same refund: one of them may be counted twice. */
const hasRepeated = (rows: readonly ReadRow[]): boolean => {
  const keys = rows.flatMap(({ kind, transactionId }) => (transactionId ? [`${kind}:${transactionId}`] : []))
  return new Set(keys).size < keys.length
}

/** The rows that are our transactions, each once: of rows that repeat one, the first is kept. */
const ownRowsOf = (rows: readonly ReadRow[]) => {
  const own = new Map<string, ReadRow & { transaction: OwnTransaction }>()
  for (const row of rows) {
    const { transaction } = row
    if (transaction && !own.has(transaction.transactionId)) own.set(transaction.transactionId, { ...row, transaction })
  }
  return [...own.values()]
}

const sumFees = (rows: readonly Pick<SettlementTransaction, 'fee'>[]): number =>
  cleanCents(rows.reduce((sum, { fee }) => sum + (fee ?? 0), 0))

/** The number and the sums of a report's rows. An amount or a fee that could not be read is in the count only. */
export const sumOfTransactions = (rows: readonly Pick<SettlementTransaction, 'amount' | 'fee'>[]): SettlementSum => ({
  amount: rows.reduce((sum, { amount }) => sum + (amount ?? 0), 0),
  count: rows.length,
  fee: sumFees(rows),
})

/** An amount that may be either way is in the count only, as one that could not be read. */
const unknownOf = (rows: readonly ReadRow[]): UnknownTransactions =>
  sumOfTransactions(
    rows
      .filter(({ transaction }) => !transaction)
      .map(({ amount, fee, kind }) => ({ amount: kind === 'unclear' ? undefined : amount, fee }))
  )

/**
 * What a settlement's report tells: Paytrail's amount and fee of each of `transactions`, ours that its
 * rows name, and of the rows that are none of ours only their number and sums (KOE-1527). A transaction
 * that is in another settlement already is not moved to this one, whose deposit it then leaves unclear.
 *
 * Neither a refund, a fee nor a payer's name has been seen in a real report. So every row that could
 * make the deposit wrong is an obstacle to working it out, rather than a guess: a refund that may be
 * both a row and an item of its payment's row would be taken off twice.
 */
export const readSettlementReport = (
  report: readonly ReportedRow[],
  transactions: readonly OwnTransaction[],
  settlementId: string
): ReadReport => {
  const own = new Map<string | undefined, OwnTransaction>(
    transactions.map((transaction) => [transaction.transactionId, transaction])
  )
  const rows = report.map((row) => readRow(row, own, settlementId))
  const obstacles = new Set(rows.flatMap((row) => row.obstacles))
  if (hasRepeated(rows)) obstacles.add('repeated')
  if (!rows.length) obstacles.add('empty')

  const ownRows = ownRowsOf(rows)
  return {
    depositObstacles: [...obstacles],
    settled: ownRows
      .filter(({ isElsewhere }) => !isElsewhere)
      .map(({ payerName, transaction: { transactionId, type } }) => ({
        reportedPayerName: type === 'payment' ? payerName : undefined,
        transactionId,
      })),
    transactions: ownRows.map(({ amount, fee, transaction: { transactionId } }) => ({ amount, fee, transactionId })),
    unknown: unknownOf(rows),
  }
}

/** A row of the payment report with what Paytrail reported of it: its fee, and its amount where it is not ours. */
export const toSettlementReportRow = (
  row: PaymentReportRow,
  { amount, fee }: Pick<SettlementTransaction, 'amount' | 'fee'>
): SettlementReportRow => ({ ...row, fee, reportedAmount: amount === row.amount ? undefined : (amount ?? null) })

/** A settlement's sums, in whole cents and by Paytrail's amounts, not ours. */
interface SettlementTotals extends Pick<ReturnType<typeof paymentReportTotals>, 'payments' | 'refunds'> {
  /** Paytrail's fees of every row of the report, those of `unlisted` and `unknown` included. */
  fees: number
  /**
   * What Paytrail should have paid by the report: `payments` less `refunds`, the amounts of `unlisted` and
   * `unknown`, less `fees`. Undefined when something in the report keeps it from being worked out.
   */
  deposit?: number
}

/**
 * The sums of a settlement's report. `payments` and `refunds` are of the listed rows; one whose amount could
 * not be read is in their counts only. The fees, the only sum with parts of a cent, are rounded once, all
 * together, so the deposit adds up from the sums shown.
 */
export const settlementTotals = ({
  depositObstacles,
  rows,
  unknown,
  unlisted,
}: SettlementReportContent): SettlementTotals => {
  const { net, payments, refunds } = paymentReportTotals(
    rows.map(({ amount, reportedAmount, type }) => ({
      amount: reportedAmount === undefined ? amount : (reportedAmount ?? 0),
      type,
    }))
  )
  const fees = Math.round(sumFees([...rows, unlisted, unknown]))

  return {
    deposit: depositObstacles.length ? undefined : net + unlisted.amount + unknown.amount - fees,
    fees,
    payments,
    refunds,
  }
}
