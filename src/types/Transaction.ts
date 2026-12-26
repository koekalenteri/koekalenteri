import type { AuditUserSource } from './Database'
import type { JsonDogEvent } from './Event'
import type { CreatePaymentResponse } from './paytrail'
import type { SettlementName, TransactionSettlement } from './Settlement'

/**
 * One line of a transaction, as this application keeps it.
 *
 * Rows written before KOE-1337 hold the payment provider's own field names for everything except
 * `stamp` -- `unitPrice` for the amount, `productCode` for the event, `reference` for the
 * registration, `merchant` for the account. `stamp` is the only one anything reads (a refund has to
 * name the line it refunds), which is why it keeps its name here.
 */
export interface TransactionItem {
  /** Cents charged or refunded on this line. Absent on rows written before KOE-1337. */
  amount?: number
  description?: string
  /** Absent on rows written before KOE-1337. */
  eventId?: string
  /** Absent on rows written before KOE-1337. */
  registrationId?: string
  /** The payment provider's identifier for this line. A refund has to name it. */
  stamp: string
  /** The organizer's own provider account, where the money settles. Absent on older rows. */
  merchantId?: string
}

export interface JsonTransaction {
  transactionId: string
  reference: string
  type: 'payment' | 'refund'
  stamp: string
  amount: number
  items?: TransactionItem[]
  status: 'new' | 'ok' | 'fail' | 'pending' | 'delayed'
  bankReference?: string
  provider?: string
  createdAt: string
  /**
   * When the status last moved, as this application learned it. With an `ok`, when the transaction
   * settled (`hasMoneyMoved`), which a later callback does not move. Missing while the status has
   * not moved since the row was created, and on an email refund that is `ok` but waits for the customer.
   */
  statusAt?: string
  /** Set atomically with the corresponding registration amount update. */
  registrationAppliedAt?: string
  /** Captured payment rejected because another registration for the dog won. */
  duplicatePaymentAt?: string
  duplicateOfRegistrationId?: string
  /** Balances captured atomically when this payment was applied, for receipts. */
  receiptPreviouslyPaid?: number
  receiptTotalPaid?: number
  /** Durable, at-least-once completion markers for payment follow-up work. */
  postPaymentPublishedAt?: string
  receiptSentAt?: string
  paymentAuditAt?: string
  confirmationSentAt?: string
  invitationSentAt?: string
  postPaymentProcessedAt?: string
  /** Short-lived owner token for serializing post-payment side effects. */
  postPaymentLease?: { expiresAt: number; token: string }
  /**
   * On a payment, the name typed as the entry's payer when the payment was created, not the name
   * Paytrail reported (`reportedPayerName`). On a refund, the person it goes to: the payer of the
   * refunded payment, or for an email refund the entry's payer at that moment, whom Paytrail asks for
   * the account number. A refund of a payment that records no payer has none. Read it through
   * `paymentPayerName` (KOE-1765).
   */
  payerName?: string
  /**
   * On a payment, the payer's name as Paytrail reported it, which may be another person's than the typed
   * `payerName`. For the club's payment report only: neither the entry's transactions
   * (`JsonRegistrationTransaction`) nor a mail (`transactionTemplateData`) has it (KOE-1527).
   */
  reportedPayerName?: string
  /** The settlement the money was in, once its report has come. For the club's payment report only, as `reportedPayerName`. */
  settlement?: TransactionSettlement
  user?: string
  /** Set when `user` was taken from the registration's people rather than a login; carried to the audit rows. */
  userSource?: AuditUserSource
}

/** A transaction as the entry's own transaction list answers it. */
export type JsonRegistrationTransaction = Omit<JsonTransaction, 'reportedPayerName' | 'settlement'>

export interface Transaction extends Omit<JsonRegistrationTransaction, 'createdAt' | 'statusAt'> {
  createdAt: Date
  /** Handling fee in cents. Only present on refund transactions. */
  handlingCost?: number
  statusAt?: Date
}

export interface JsonPaymentTransaction extends JsonTransaction {
  type: 'payment'
  paymentResponse?: CreatePaymentResponse
}

export interface JsonRefundTransaction extends JsonTransaction {
  type: 'refund'
  handlingCost?: number
  user: string
}

/** A payment or refund whose money has moved (`hasMoneyMoved`), as `readSettledTransactions` reads them. */
export type SettledTransaction = (JsonPaymentTransaction | JsonRefundTransaction) & { status: 'ok'; statusAt: string }

/** One settled payment or refund as the payment reports list it (KOE-1527). */
export interface PaymentReportRow {
  transactionId: string
  type: 'payment' | 'refund'
  /** When the money moved, as this application learned it: an ISO instant. */
  settledAt: string
  /** Cents, negative for a refund. */
  amount: number
  /** The handling fee kept from a refund, in cents. It never moved, so it is in no `amount`. */
  handlingCost?: number
  provider?: string
  /** The payment's reference at the provider; a refund has its payment's. */
  bankReference?: string
  /** On a refund, the payment it returns; absent when the stored rows do not tell which one. */
  paymentTransactionId?: string
  /** `eventId:registrationId`. */
  reference: string
  /** A payment charged twice: the dog's place was already paid for. */
  duplicate?: boolean
  event: Pick<JsonDogEvent, 'endDate' | 'eventType' | 'id' | 'name' | 'names' | 'startDate'>
  /** The entry is not stored any more, so the row has no dog, handler or `currentPayerName`. */
  registrationMissing?: true
  dogName?: string
  handlerName?: string
  /**
   * The payer the transaction records (`paymentPayerName`): on a refund whom it goes to. A refund that
   * records no one has its payment's payer, except an email refund, which may have gone to another
   * person. Absent when no name is on record.
   */
  payerName?: string
  /**
   * The entry's payer as it is now, only when `payerName` is absent. It may have been edited since the
   * payment, so it is not known to be who paid: a reader says where the name comes from.
   */
  currentPayerName?: string
  /**
   * The payer's name as Paytrail reported it: a refund has its payment's, except an email refund, which
   * may have gone to another person. Absent when Paytrail has reported none, and when it told the name in
   * another club's settlement than the report's own.
   */
  reportedPayerName?: string
  /**
   * The settlement the money was in, once its report has come. Absent also when it is another club's than
   * the report's own, and always on a settlement's own report.
   */
  settlement?: SettlementName
  /**
   * Paytrail's fee in cents, which may have parts of a cent. Absent when the settlement's report has not
   * come, or told none that can be read.
   */
  fee?: number
}

/** A club's payments and refunds settled in one Finnish calendar month (KOE-1527). */
export interface PaymentReport {
  organizerId: string
  /** `yyyy-MM`. */
  month: string
  /** In the order they settled. */
  rows: PaymentReportRow[]
  /**
   * How many of the month's payments and refunds have no event any more. Their club is unknown, so they
   * are counted to every club's report and are in none's `rows`.
   */
  eventMissing: { payments: number; refunds: number }
}

/** An event's settled payments and refunds over its whole life (KOE-1527). */
export interface EventPaymentReport {
  eventId: string
  /** In the order they settled. */
  rows: PaymentReportRow[]
}
