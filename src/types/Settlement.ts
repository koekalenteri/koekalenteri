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
}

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
