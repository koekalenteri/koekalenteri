import type { TFunction } from 'i18next'
import type {
  DepositObstacle,
  JsonTransaction,
  Language,
  PaymentReportRow,
  Settlement,
  SettlementReportContent,
  SettlementReportRow,
  SettlementSum,
  SettlementTransaction,
  UnknownTransactions,
} from '../types'
import type { SpreadsheetValue } from './paymentReport'
import { formatDate } from '../i18n/dates'
import { euros, paymentReportDataRows, paymentReportTotals } from './paymentReport'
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

/** A settlement as the reader knows it: by the day the money was paid, and the bank reference when there is one. */
export const settlementName = (
  { createdAt, settledAt, settlementReference }: Settlement,
  t: TFunction<'translation'>
): string => {
  const name = settledAt
    ? t('paymentReport.settlement.name', { date: formatDate(settledAt, 'd.M.yyyy') })
    : t('paymentReport.settlement.nameUnpaid', { date: formatDate(createdAt, 'd.M.yyyy') })
  return settlementReference
    ? t('paymentReport.settlement.nameWithReference', { name, reference: settlementReference })
    : name
}

/** When the report on the page and in the spreadsheet came from Paytrail. */
export const settlementFetchedText = (receivedAt: string, t: TFunction<'translation'>): string =>
  t('paymentReport.settlement.fetchedAt', { time: formatDate(receivedAt, 'dd.MM.yyyy HH:mm') })

interface SettlementTotalLine {
  name: string
  count?: number
  /** Signed so that the lines add up to the last one. Undefined when the sum cannot be worked out. */
  cents: number | undefined
}

/**
 * The sums as the page and the spreadsheet both show them, the deposit last. Transactions that are not
 * listed have a line only when there are any.
 */
export const settlementTotalLines = (
  report: SettlementReportContent,
  t: TFunction<'translation'>
): SettlementTotalLine[] => {
  const { deposit, fees, payments, refunds } = settlementTotals(report)
  const notListed = [
    { ...report.unlisted, name: t('paymentReport.settlement.totals.unlisted') },
    { ...report.unknown, name: t('paymentReport.settlement.totals.unknown') },
  ]
  // With no fee read at all, a zero would tell that there are none.
  const isWithoutFees = fees === 0 && report.depositObstacles.includes('fee')
  return [
    { cents: payments.amount, count: payments.count, name: t('paymentReport.totals.payments') },
    // Taken from zero, so that none does not read -0,00 €.
    { cents: 0 - refunds.amount, count: refunds.count, name: t('paymentReport.totals.refunds') },
    ...notListed.filter(({ count }) => count > 0).map(({ amount, count, name }) => ({ cents: amount, count, name })),
    { cents: isWithoutFees ? undefined : 0 - fees, name: t('paymentReport.settlement.totals.fees') },
    { cents: deposit, name: t('paymentReport.settlement.totals.deposit') },
  ]
}

/** Why there is no deposit, each reason a sentence. Empty when there is one. */
export const depositObstacleTexts = (
  { depositObstacles }: Pick<SettlementReportContent, 'depositObstacles'>,
  t: TFunction<'translation'>
): string[] => depositObstacles.map((obstacle) => t(`paymentReport.settlement.obstacles.${obstacle}`))

/**
 * How to read the sums: what a deposit that was worked out is compared with, what is not in the listed rows,
 * and why the fees of the rows may not add up to their sum: some may be of transactions not listed, and the
 * sum is rounded. `fees` tells whether the rows show theirs in whole cents (`rounding`) or not (`exactFees`).
 */
export const settlementNotes = (
  { depositObstacles, rows, unknown, unlisted }: SettlementReportContent,
  fees: 'exactFees' | 'rounding',
  t: TFunction<'translation'>
): string[] => {
  const hasAllAmounts = !depositObstacles.includes('amount') && !depositObstacles.includes('unclearKind')
  const hasAllFees = !depositObstacles.includes('fee')
  const notListed = (kind: 'unknown' | 'unlisted', { count, fee }: SettlementReportContent['unlisted']): string => {
    const sentences = [t(`paymentReport.settlement.notes.${kind}`, { count })]
    if (hasAllAmounts) sentences.push(t('paymentReport.settlement.notes.amountInSums', { count }))
    // None of theirs may have been read, and then there is no difference to explain.
    if (hasAllFees || fee) sentences.push(t('paymentReport.settlement.notes.feeInSums', { count }))
    return sentences.join(' ')
  }
  const notes: string[] = []
  if (!depositObstacles.length) notes.push(t('paymentReport.settlement.notes.compare'))
  if (unlisted.count) notes.push(notListed('unlisted', unlisted))
  if (unknown.count) notes.push(notListed('unknown', unknown))
  if (rows.some(({ fee = 0 }) => !Number.isInteger(fee))) notes.push(t(`paymentReport.settlement.notes.${fees}`))
  return notes
}

/** Paytrail's amount for the sheet, given on every row, so that the column adds up to the sums. */
const reportedEuros = ({ amount, reportedAmount }: SettlementReportRow, t: TFunction<'translation'>) =>
  reportedAmount === null ? t('paymentReport.settlement.unreadableAmount') : euros(reportedAmount ?? amount)

/** Paytrail's fee for the sheet with its parts of a cent, and without what a division by 100 may add to them. */
const feeEuros = ({ fee }: SettlementReportRow): number | undefined =>
  fee === undefined ? undefined : Math.round(fee * PARTS_OF_CENT) / (100 * PARTS_OF_CENT)

/**
 * A settlement's sheet: the rows, and below them, apart from the data, which settlement it is, the sums and
 * what the page says of them.
 */
export const settlementSpreadsheetRows = (
  settlement: Settlement,
  report: SettlementReportContent,
  t: TFunction<'translation'>,
  language: Language
): SpreadsheetValue[][] => {
  const obstacles = depositObstacleTexts(report, t)
  return [
    ...paymentReportDataRows(report.rows, t, language, [
      { header: t('paymentReport.columns.reportedAmount'), value: (row) => reportedEuros(row, t) },
      { header: t('paymentReport.columns.fee'), value: feeEuros },
    ]),
    [],
    [settlementName(settlement, t)],
    ...(settlement.receivedAt ? [[settlementFetchedText(settlement.receivedAt, t)]] : []),
    ...settlementTotalLines(report, t).map(({ cents, count, name }) => [
      name,
      count,
      euros(cents) ?? t('paymentReport.settlement.noSum'),
    ]),
    [],
    ...(obstacles.length ? [t('paymentReport.settlement.obstacles.title'), ...obstacles] : []).map((text) => [text]),
    ...settlementNotes(report, 'exactFees', t).map((text) => [text]),
  ]
}
