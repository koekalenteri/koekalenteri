import type { TFunction } from 'i18next'
import type {
  CustomCost,
  DogEventCost,
  EventState,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  JsonTransaction,
  MinimalEventForCost,
  MinimalRegistrationForCost,
  PaymentBalanceRegistration,
  PaymentPicture,
  PaymentPictureStatus,
  PaymentTime,
  PaytrailRefusalBody,
  Registration,
  RegistrationPlacement,
} from '../types'
import type { AuditActor } from './audit'
import {
  additionalCost,
  calculateCost,
  getApplicableStrategy,
  getEarlyBirdDates,
  getPaymentBalance,
  hasEarlyBirdWindow,
  isPaymentWithoutAmount,
  selectCost,
} from './cost'
import { objectsDiffer } from './diff'
import { isPaymentWindowOpen, storedDayKey } from './event'
import {
  canRefund,
  hasRefundableBalance,
  isDuplicatePayment,
  isMember,
  isPaymentReturned,
  isStarter,
} from './registration'
import { capitalize } from './string'
import { isConfirmedEvent } from './typeGuards'
import { isObject } from './utils'

export const PROVIDER_NAMES: Record<string, string> = {
  aktia: 'Aktia',
  alandsbanken: 'Ålandsbanken',
  alisa: 'Alisa Yrityslasku',
  amex: 'American Express',
  'apple-pay': 'Apple Pay',
  collectorb2b: 'Walley B2B',
  collectorb2c: 'Walley',
  creditcard: 'Visa / Mastercard',
  'danske-business': 'Danske B2B',
  // Stored on audit rows, and recognized there by this text (`providerParam` in audit.ts): not to be reworded.
  'email refund': 'Sähköposti + tilisiirto',
  handelsbanken: 'Handkesbanken',
  jousto: 'Jousto',
  mobilepay: 'MobilePay',
  nordea: 'Nordea',
  'nordea-business': 'Nordea B2B',
  omasp: 'OmaSP',
  'op-tililuotto': 'OP Tililuotto',
  oplasku: 'OP Lasku',
  osuuspankki: 'OP',
  paypal: 'PayPal',
  pivo: 'Pivo',
  pop: 'POP Pankki',
  saastopankki: 'Säästöpankki',
  siirto: 'Siirto',
  spankki: 'S-Pankki',
}

const hasName = (provider?: string): provider is keyof typeof PROVIDER_NAMES => !!provider && provider in PROVIDER_NAMES

export const getProviderName = (provider?: string) =>
  hasName(provider) ? PROVIDER_NAMES[provider] : capitalize(provider ?? '')

/** The provider's name in the reader's language. All but the email refund are brands, the same in every language. */
export const localizedProviderName = (provider: string | undefined, t: TFunction) =>
  provider === EMAIL_REFUND_PROVIDER ? t('paymentProvider.emailRefund') : getProviderName(provider)

/** When the trial is paid for, all a payment decision reads of the event besides its fee. */
type PaymentTimeEvent = { paymentTime?: PaymentTime }

/** The trial's state, which says whether it asks for its fee at all (`isEventOpenForPayment`). */
type EventStateHolder = { state?: EventState }

/**
 * Whether the trial lets the entry pay as far as its place goes: paying at entry anyone may, paying
 * at confirmation only a place. The pay offer, the waiting text and the secretary's payment request
 * read this one rule (KOE-1526); PaymentCreate answers 403 by it when there is no place.
 */
export const isPaymentOpenForPlace = (event: PaymentTimeEvent, registration: RegistrationPlacement): boolean =>
  event.paymentTime !== 'confirmation' || isStarter(registration)

/**
 * Whether the trial asks for its fee at all: only once it is confirmed. A tentative or a cancelled
 * trial asks nothing of anyone (KOE-1526). It is `isConfirmedEvent` on the state.
 */
export const isEventOpenForPayment = (event: EventStateHolder): boolean => isConfirmedEvent({ state: event.state })

/**
 * What an entry's fee is decided by: the prices, when the fee is paid, and the entry start, from which
 * the early-bird rate counts its days (`getEarlyBirdEndDate`). The event form's `PaymentEvent`.
 */
export interface PaymentTerms {
  cost?: DogEventCost | number | null
  costMember?: DogEventCost | number | null
  entryStartDate?: Date | string | null
  paymentTime?: PaymentTime | null
}

/**
 * Whether the event has registrations that hold its payment terms: a price change would leave a paid
 * entry part paid or paid over, as the balance is worked out from the price as it stands (KOE-1568).
 * A cancelled entry counts, since it can be put back into a class. Only completed registrations
 * count, the ones the secretary's list shows: a payment open at Paytrail at the moment of a change is
 * not covered.
 */
export const hasPaymentLockingRegistrations = (
  registrations: readonly Pick<Registration | JsonRegistration, 'state'>[]
): boolean => registrations.some((registration) => registration.state === 'ready')

/**
 * Whether either price has an early-bird rate that applies to anyone (`hasEarlyBirdWindow`), which
 * makes the entry start a payment term.
 */
export const hasEarlyBirdPrice = (terms: Pick<PaymentTerms, 'cost' | 'costMember'>): boolean =>
  [terms.cost, terms.costMember].some((cost) => typeof cost === 'object' && !!cost && hasEarlyBirdWindow(cost))

/** A legacy number price is the normal price it stands for, as `calculateCost` reads it. */
const comparableCost = (cost: PaymentTerms['cost']) => (typeof cost === 'number' ? { normal: cost } : cost)

/** An event without a payment time is paid at registration, as every reader of it takes it. */
const comparablePaymentTime = (terms: PaymentTerms) => terms.paymentTime ?? 'registration'

/**
 * The entry start is a day: a form's Date, a stored key and an instant a row stored before KOE-1547
 * holds name the same start when their Finnish days agree.
 */
const sameDay = (a: PaymentTerms['entryStartDate'], b: PaymentTerms['entryStartDate']) =>
  a && b ? storedDayKey(a) === storedDayKey(b) : !a && !b

/**
 * Whether the payment terms of `after` differ from those of `before`, compared by value: a save
 * repeating the stored prices, or writing a legacy number price as its object, is no change. The entry
 * start is a term only when an early-bird rate is set on either side.
 */
export const paymentTermsDiffer = (before: PaymentTerms, after: PaymentTerms): boolean => {
  if (comparablePaymentTime(before) !== comparablePaymentTime(after)) return true
  if (
    objectsDiffer(
      { cost: comparableCost(before.cost), costMember: comparableCost(before.costMember) },
      { cost: comparableCost(after.cost), costMember: comparableCost(after.costMember) }
    )
  ) {
    return true
  }
  const earlyBird = hasEarlyBirdPrice(before) || hasEarlyBirdPrice(after)
  return earlyBird && !sameDay(before.entryStartDate, after.entryStartDate)
}

/** What the picture reads of a registration's open payment: whether it is still being worked on. */
export type OpenPayment = Pick<JsonTransaction, 'createdAt' | 'status' | 'statusAt' | 'type'>

/** Everything the picture reads of an entry: its money, its place and the payment's mark. */
type PictureRegistration = PaymentBalanceRegistration & { paidAt?: Date | string }

/** What the picture reads of the trial: its fee, when it is paid and whether it is confirmed. */
type PictureEvent = MinimalEventForCost & PaymentTimeEvent & EventStateHolder

/** What the status reads besides the row: the amounts, and whether money is held or standing. */
type PictureStatusFacts = { due: number; excess: number; inProgress: boolean; standing: boolean }

const getPictureStatus = (
  event: PictureEvent,
  registration: PictureRegistration,
  { due, excess, inProgress, standing }: PictureStatusFacts
): PaymentPictureStatus => {
  if (isDuplicatePayment(registration)) return isPaymentReturned(registration) ? 'refunded' : 'duplicate'
  if (inProgress) return 'inProgress'
  if (isPaymentReturned(registration)) return due > 0 ? 'unpaid' : 'refunded'
  if (standing) {
    if (due > 0) return 'partial'
    return excess > 0 ? 'overpaid' : 'paid'
  }
  if (due <= 0) return 'notCharged'
  // A fee paid at confirmation waits for a place: the group says it, and a new entry has none
  // (KOE-1526). The confirmation itself does not decide it: a picked place may pay before confirming.
  return isPaymentOpenForPlace(event, registration) ? 'unpaid' : 'waitingForPlace'
}

/**
 * Where an entry's payment stands: one answer to what the icon, the tooltip, the status line, the
 * pay button, the payment page, PaymentCreate, the cancel dialog and the secretary's views read
 * (KOE-1530, KOE-1552). It reads the whole row, the group included, so it is worked out where the
 * row is whole: the server sends it to the participant, who never receives the group (KOE-1515), and
 * the secretary's views work it out from the row they show. `openTransactions` are the
 * registration's open payment transactions, loaded; without them a payment in progress is
 * invisible, so only a row that has none to load (a fresh one, the secretary's) may pass an empty list.
 *
 * The status decides in this order, and the first that applies wins: a payment charged twice
 * (`duplicate`, `refunded` once it went back; it owes nothing either way, `getPaymentBalance`); a
 * payment in progress; a fee that went back (`unpaid` when the place owes it again,
 * else `refunded`); money standing for the place (`partial` while a part is missing, `overpaid` above
 * the fee, else `paid`); nothing owed or a trial that is not confirmed (`notCharged`); a fee at
 * confirmation whose place is still awaited (`waitingForPlace`); else `unpaid`. What was paid
 * decides paid or part paid, not what the last payment attempt left (KOE-1526).
 */
export const getPaymentPicture = (
  event: PictureEvent,
  registration: PictureRegistration,
  openTransactions: readonly OpenPayment[]
): PaymentPicture => {
  const open = isEventOpenForPayment(event)
  const balance = getPaymentBalance(event, registration)
  const due = open ? balance.due : 0
  const inProgress = openTransactions.some(isPaymentInProgress)
  // Some payment still stands for the place: money paid and not gone back, or a payment recorded
  // before the amounts were kept.
  const standing = isPaymentWithoutAmount(registration) || hasRefundableBalance(registration)

  return {
    canPay: open && due > 0 && !inProgress && isPaymentOpenForPlace(event, registration),
    canRefund: canRefund(registration),
    // Unlike the ordinary refund this asks for no reserve or cancelled place, and for no confirmed
    // trial either: the overpaid part is the entrant's after the trial and in a cancelled one too
    // (KOE-1382, KOE-1552). The secretary's mark and menu add the confirmed trial themselves.
    canRefundExcess: hasRefundableBalance(registration) && balance.excess > 0,
    due,
    excess: balance.excess,
    keptFee: registration.refundHandlingCost ?? 0,
    paidAmount: registration.paidAmount ?? 0,
    // A trial that costs nothing has nothing to wait for, and a part payment counts too: a missing
    // remainder is the secretary's business, not the invitation's. A payment refunded whole, or all
    // but the handling fee, has paid for nothing (KOE-1526).
    paidForPlace: standing || calculateCost(event, registration).amount <= 0,
    refundedAmount: registration.refundAmount ?? 0,
    standing,
    status: getPictureStatus(event, registration, { due, excess: balance.excess, inProgress, standing }),
    // A paid fee that no longer matches what the entry adds up to: a part missing or paid over. A
    // never-paid place is not unsettled, just unpaid.
    unsettled: open && Boolean(registration.paidAt) && (balance.due > 0 || balance.excess > 0),
  }
}

/** A row as a page holds it: the participant's carries the server's picture, the secretary's and a new entry's do not. */
export type PaymentPictureRow = PictureRegistration & Pick<Registration, 'payment'>

/**
 * The picture a page shared by the participant and the secretary reads: the server's, which the
 * participant's row carries, or the one worked out from the row, which is whole for the secretary
 * and for a new entry (KOE-1552).
 */
export const getRowPaymentPicture = (event: PictureEvent, row: PaymentPictureRow): PaymentPicture =>
  row.payment ?? getPaymentPicture(event, row, [])

/** What the form says of the payment: the amount owed and whether paying it waits for a place. */
type FormPayment = { due: number; waitsForPlace: boolean }

/**
 * What the form shows as still owed, and whether paying it waits for a place, as the row is edited.
 * The amount is read from the edited row, so a change shows at once: the participant's before paying,
 * after which the price is locked for them (KOE-1070), and the secretary's at any time (KOE-722). The
 * one exception is a fee that went back
 * on the participant's row: only the server knows the group, and read without it the row is a
 * reserve's, owing nothing, so the server's picture says what is owed (KOE-1526). Whether paying
 * waits is read from the picture the pay offer reads: nothing owed waits for nothing, and otherwise
 * paying at confirmation waits while the link is not offered and no payment is held.
 */
export const getFormPayment = (event: PictureEvent, row: PaymentPictureRow): FormPayment => {
  const edited = getPaymentPicture(event, row, [])
  // The pay offer is the server's where the row carries its picture: only it knows the participant's
  // group and open payments.
  const offer = row.payment ?? edited
  const due = row.payment && isPaymentReturned(row) && isEventOpenForPayment(event) ? row.payment.due : edited.due
  const held = offer.status === 'inProgress'

  return { due, waitsForPlace: due > 0 && event.paymentTime === 'confirmation' && !offer.canPay && !held }
}

/**
 * What an edited entry owes when the edit changed its price and the fee can be asked for, by the rule
 * the row menu's payment request reads: the picture's `canPay` and the payment window. Undefined when
 * there is nothing to ask. `before` is the row the edit was made from and `saved` the row the server
 * stored. Their fees are compared, not what they owe: a payment that arrived while the entry was
 * being edited changes what is owed without anyone having changed the price (KOE-1493).
 */
export const getDueAfterPriceEdit = (
  event: PictureEvent & Parameters<typeof isPaymentWindowOpen>[0],
  before: MinimalRegistrationForCost,
  saved: PictureRegistration
): number | undefined => {
  if (calculateCost(event, before).amount === calculateCost(event, saved).amount) return undefined
  const { canPay, due } = getPaymentPicture(event, saved, [])
  return canPay && isPaymentWindowOpen(event) ? due : undefined
}

/**
 * What of the payments charged twice has not gone back, in euros as a registration's amounts are; the
 * transactions hold cents. A refund counts once it is applied, the handling fee kept from it with it,
 * so one on its way still leaves the money here. The row alone cannot tell: it records no amount for
 * such a payment, and a second charge can arrive after the first went back (KOE-1693).
 */
export const getDuplicatePaymentRemainder = (
  transactions: readonly (JsonPaymentTransaction | JsonRefundTransaction)[]
): number =>
  transactions.reduce((cents, transaction) => {
    if (transaction.type === 'refund') {
      return transaction.registrationAppliedAt ? cents - transaction.amount - (transaction.handlingCost ?? 0) : cents
    }
    return transaction.duplicatePaymentAt ? cents + transaction.amount : cents
  }, 0) / 100

/** What the refund rule reads of a transaction: amounts in cents, and where it stands. */
type RefundableTransaction = Pick<JsonTransaction, 'amount' | 'status' | 'type'> & { handlingCost?: number }

/** Refund states the money may still leave in, or has left in. `new` has not started, `fail` never will. */
const COUNTED_REFUND_STATUSES: ReadonlySet<JsonTransaction['status']> = new Set(['ok', 'pending', 'delayed'])

const countsTowardsRefundable = ({ status, type }: RefundableTransaction) =>
  type === 'payment' ? status === 'ok' : COUNTED_REFUND_STATUSES.has(status)

/**
 * What of a registration's payments has not gone back, in cents: the money paid less every refund not
 * known to have failed, the handling fee kept from it with it. A refund on its way counts, so a second
 * one cannot be started on the same money; when it fails it stops counting. The transactions are the
 * source and not the row, which records no amount for a payment charged twice (KOE-1614, KOE-1693).
 */
export const getRefundableBalance = (transactions: readonly RefundableTransaction[]): number =>
  transactions.filter(countsTowardsRefundable).reduce((cents, transaction) => {
    if (transaction.type === 'payment') return cents + transaction.amount
    return cents - transaction.amount - (transaction.handlingCost ?? 0)
  }, 0)

/**
 * The most a refund of the selected transaction and the handling fee kept from it may add up to, in
 * cents: the payment's own amount, or what is left of the registration's money when that is less.
 * Only a settled payment has anything to refund. RefundCreate refuses a request over this, and the
 * refund dialog offers this much (KOE-1614).
 */
export const getRefundableAmount = (
  selected: RefundableTransaction,
  transactions: readonly RefundableTransaction[]
): number => {
  if (selected.type !== 'payment' || selected.status !== 'ok') return 0
  return Math.max(0, Math.min(selected.amount, getRefundableBalance(transactions)))
}

/** How long a payment may stay unfinished at Paytrail before it no longer counts as in progress. */
export const STALE_PENDING_PAYMENT_AGE_MS = 5 * 60 * 1000

/** How long ago a stored time was, in milliseconds; NaN, which no limit compares true with, for none or an unreadable one. */
const ageOf = (timestamp: string | undefined) => (timestamp ? Date.now() - new Date(timestamp).getTime() : Number.NaN)

export const isStalePendingPayment = (createdAt?: string, statusAt?: string) =>
  ageOf(statusAt ?? createdAt) >= STALE_PENDING_PAYMENT_AGE_MS

/** How long after a payment last moved its return is still answered with the entry's edit token (KOE-1625). */
export const PAYMENT_RETURN_FRESH_MS = 60 * 60 * 1000

/** The outer limit, from the payment's creation, which no later status moves: long enough for a slow payer. */
export const PAYMENT_RETURN_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** What the freshness of a payment return reads of the stored transaction. */
type ReturnedPayment = Pick<JsonTransaction, 'createdAt' | 'status' | 'statusAt'>

/**
 * Whether the row has yet to record what the return says: the provider's callback has not come, or
 * the return itself settles the payment as failed. A payment given up on (`fail`) is behind an `ok`
 * return too, as the money is still applied when the callback comes (`applySuccessfulPayment`).
 */
const isBehindReturn = (status: JsonTransaction['status'], returned: JsonTransaction['status'] | undefined) => {
  if (status === 'new') return true
  if (returned === 'ok') return status !== 'ok'
  return returned === 'fail' && status !== 'ok' && status !== 'fail'
}

/**
 * Whether a payment return is recent enough to be answered with the entry's edit token: within the
 * outer limit from the payment's creation, and either ahead of the stored row or within an hour of
 * the row's last move. `returned` is the status the verified return carries, `transaction` the row as
 * read before the return settles it; the times are the row's own. A missing or unreadable time is
 * never fresh (KOE-1625).
 */
export const isPaymentReturnFresh = (
  transaction: ReturnedPayment,
  returned: JsonTransaction['status'] | undefined
): boolean =>
  ageOf(transaction.createdAt) < PAYMENT_RETURN_MAX_AGE_MS &&
  (isBehindReturn(transaction.status, returned) ||
    ageOf(transaction.statusAt ?? transaction.createdAt) < PAYMENT_RETURN_FRESH_MS)

/**
 * A payment Paytrail is still working on: a payment transaction, pending, younger than the stale
 * limit. What PaymentCreate answers 409 for, and the rule the payment picture applies to each
 * of a registration's open payments (KOE-1529, KOE-1530). A refund shares the payment's reference and is
 * never a payment in progress (KOE-1526).
 */
export const isPaymentInProgress = (
  transaction: Pick<JsonTransaction, 'createdAt' | 'status' | 'statusAt' | 'type'>
): boolean =>
  transaction.type === 'payment' &&
  transaction.status === 'pending' &&
  !isStalePendingPayment(transaction.createdAt, transaction.statusAt)

export const getRegistrationPaymentDetails = (event: MinimalEventForCost, registration: MinimalRegistrationForCost) => {
  const cost = selectCost(event, registration)
  const strategy = getApplicableStrategy(event, registration)

  if (typeof cost === 'number') {
    return {
      cost,
      isMember: isMember(registration),
      optionalCosts: [] as CustomCost[],
      strategy: 'legacy' as const,
      total: cost,
    }
  }

  const strategyCost = strategy.getValue(cost, registration.dog.breedCode)
  const optional = additionalCost(registration, cost)
  const optionalCosts = cost.optionalAdditionalCosts?.filter((_c, i) => registration.optionalCosts?.includes(i)) ?? []

  return {
    cost: strategyCost,
    costObject: cost,
    isMember: isMember(registration),
    optionalCosts,
    strategy: strategy.key,
    total: strategyCost + optional,
    translationOptions: {
      code: registration.dog.breedCode,
      ...getEarlyBirdDates(event, cost),
    },
  }
}

/** Whom a transaction's audit rows are attributed to: the user who started it, as it was recorded then. */
export const transactionActor = (transaction: Pick<JsonTransaction, 'user' | 'userSource'>): AuditActor => ({
  name: transaction.user ?? 'anonymous',
  ...(transaction.userSource ? { source: transaction.userSource } : {}),
})

/** The provider of a refund Paytrail makes to an account it asks for by email, not to the payment method. */
export const EMAIL_REFUND_PROVIDER = 'email refund'

/**
 * Whom a payment came from, or a refund goes to, as the transaction records it; undefined when it
 * records no one. The entry's payer of today is no substitute: it may have been edited since (KOE-1765).
 *
 * A payment stored before `payerName` names its payer only when it was started without a login in
 * 2.0.0 or later, which is when `userSource` came: `user` is then the name `getRegistrationActorName`
 * took from the entry as it was (`anonymous` when the entry named no one).
 */
export const paymentPayerName = ({
  payerName,
  user,
  userSource,
}: Pick<JsonTransaction, 'payerName' | 'user' | 'userSource'>): string | undefined => {
  const actor = userSource === 'registration' && user !== 'anonymous' ? user : undefined
  return payerName?.trim() || actor?.trim() || undefined
}

/**
 * A transaction as email template data. The mail goes to the entry's current payer, so the names the
 * transaction has, the recorded one and the one Paytrail reported, stay out of what a template can
 * print: either may be another person's. So does the club's settlement, which is not the payer's business.
 */
export const transactionTemplateData = <T extends JsonTransaction>({
  payerName: _payerName,
  reportedPayerName: _reportedPayerName,
  settlement: _settlement,
  ...data
}: T): Omit<T, 'payerName' | 'reportedPayerName' | 'settlement'> => data

/**
 * Whether the transaction's money has moved: an `ok` with its `statusAt`, the time it settled. An email
 * refund waiting for the customer's account number is stored `ok` without one. One that a refresh
 * before KOE-1527 marked `ok` with a time cannot be told from an old applied one, so it counts as
 * settled at the time of that refresh.
 */
export const hasMoneyMoved = ({ status, statusAt }: Pick<JsonTransaction, 'status' | 'statusAt'>): boolean =>
  status === 'ok' && Boolean(statusAt)

/**
 * The `message` of a Paytrail error answered as JSON, or nothing when the answer was something else.
 * The payment page shows only this: any other error text it gets is the API's own (KOE-1511).
 */
export const paytrailErrorMessage = (error?: string): string | undefined => {
  if (!error) return undefined
  try {
    const details: unknown = JSON.parse(error)
    if (isObject(details) && typeof details.message === 'string' && details.message) return details.message
  } catch {
    // Not JSON: an HTML or plain answer, or the reason the request failed.
  }
  return undefined
}

/**
 * What Paytrail said of a refusal: its JSON `message`, else the text it answered with (an HTML or
 * plain 5xx, or why the request failed), else nothing (KOE-1511).
 */
export const paytrailErrorText = (error?: string): string | undefined =>
  paytrailErrorMessage(error) ?? (error === '' ? undefined : error)

/**
 * The answer PaymentCreate and RefundCreate give when Paytrail refuses: its own words as they came,
 * empty when it gave none, marked as Paytrail's. The payment page and the refund dialog build the
 * sentence in the reader's language (KOE-1511, KOE-1513).
 */
export const paytrailRefusalBody = (error?: string): PaytrailRefusalBody => ({
  error: error ?? '',
  provider: 'paytrail',
})

/**
 * A payment creation or refund answer that is Paytrail's refusal, as `paytrailRefusalBody` marks it,
 * not one of the API's own errors, which also answer `{ error }`. Read by PaymentPage and RefundDialog.
 */
export const isPaytrailRefusal = (body: unknown): body is PaytrailRefusalBody =>
  isObject(body) && body.provider === 'paytrail' && typeof body.error === 'string'
