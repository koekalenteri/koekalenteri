/**
 * One settlement Paytrail has paid to a club, and where the asking for its report stands (KOE-1527).
 * A row is there once a report has been asked for.
 */
export interface JsonSettlementRecord {
  organizerId: string
  /** Paytrail's id of the settlement. */
  settlementId: string
  /** The club's Paytrail account the settlement was paid to. */
  merchantId: string
  createdAt: string
  /** The day the money was paid, as Paytrail gives it. */
  settledAt: string | null
  /** The bank reference of the deposit; Paytrail does not always give one. */
  settlementReference: string | null
  /**
   * The single-use id in the address the report is posted to, while one is waited for. Whoever knows it
   * can answer in Paytrail's place where Paytrail's secret is a public test one: it is never answered to
   * a browser or logged.
   */
  requestId?: string
  requestedAt?: string
  receivedAt?: string
  /** The report's payments and refunds that are ours, once it has been received. */
  transactions?: SettlementTransaction[]
  /** The report's other rows, once it has been received. */
  unknownTransactions?: UnknownTransactions
  /** Why the deposit cannot be worked out from the report, once it has been received. Empty when it can. */
  depositObstacles?: DepositObstacle[]
}

/**
 * One of our transactions in a settlement, with the numbers Paytrail reported. They are here and not on
 * the transaction, so that a report received again replaces all of them in one write.
 */
export interface SettlementTransaction {
  transactionId: string
  /** In cents, negative for a refund. Absent when it could not be read. */
  amount?: number
  /** Paytrail's fee in cents, which may have parts of a cent. Absent when it reported none that can be read. */
  fee?: number
}

/**
 * The rows of a settlement's report that are none of our transactions, such as a refund made in
 * Paytrail's own panel. Nothing else is kept of them. The sums are in cents.
 */
export interface UnknownTransactions {
  count: number
  /** Payments less refunds. Without the rows an obstacle tells of: `amount`, `unclearKind`. */
  amount: number
  /** Paytrail's fees, which may have parts of a cent. */
  fee: number
}

/**
 * What in a settlement's report keeps the deposit from being worked out:
 * - `amount`: a row without an amount that can be read
 * - `commission`: a Shop-in-Shop commission, which we never ask for
 * - `difference`: an amount that differs from our own
 * - `fee`: a payment without a fee (a free one has 0), or a fee that is there but cannot be read
 * - `otherSettlement`: a payment or refund of ours that was in another settlement first
 * - `refundItems`: a row that lists refunds, which may be rows of their own as well
 * - `repeated`: the same payment or refund on several rows
 * - `unclearKind`: a row that may be either a payment or a refund, and is none of ours
 */
export type DepositObstacle =
  'amount' | 'commission' | 'difference' | 'fee' | 'otherSettlement' | 'refundItems' | 'repeated' | 'unclearKind'

/** Which settlement a payment or refund was in: the key of its row, which has the numbers. */
export type TransactionSettlement = Pick<JsonSettlementRecord, 'organizerId' | 'settlementId'>

/** `requested` while the report is waited for; an ask left unanswered is `new` again after a while. */
export type SettlementStatus = 'new' | 'received' | 'requested'

/** A club's settlement as the payment report page gets it. */
export interface Settlement
  extends Pick<
    JsonSettlementRecord,
    'createdAt' | 'receivedAt' | 'settledAt' | 'settlementId' | 'settlementReference'
  > {
  /** Only while the report is waited for. */
  requestedAt?: string
  status: SettlementStatus
}
