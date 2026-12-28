import type { AuditActor } from '../../../lib/audit'
import type { FormatOwner } from '../../../lib/event'
import type {
  CreatePaymentResponse,
  JsonConfirmedEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  JsonTransaction,
  PaymentItem,
  TransactionItem,
} from '../../../types'
import type { PaymentCustomer } from '../../types/paytrail'
import { nanoid } from 'nanoid'
import { getFixedT } from '../../../i18n/lambda'
import {
  auditUser,
  duplicatePaymentAudit,
  duplicatePaymentOfOtherAudit,
  emailSentAudit,
  emailSubjectAuditKey,
  paymentAudit,
} from '../../../lib/audit'
import { getCostSegmentName } from '../../../lib/cost'
import { isEventOver, isPaymentWindowOpen } from '../../../lib/event'
import { formatMoney, getNetPaidAmount } from '../../../lib/money'
import {
  getPaymentPicture,
  getProviderName,
  getRegistrationPaymentDetails,
  isEventOpenForPayment,
  isPaymentInProgress,
  isPaymentOpenForPlace,
  isStalePendingPayment,
  STALE_PENDING_PAYMENT_AGE_MS,
  transactionActor,
  transactionTemplateData,
} from '../../../lib/payment'
import {
  hasNotifiedPlace,
  isDuplicatePayment,
  registrationActor,
  shouldSendInvitationAfterPayment,
  trimmedName,
} from '../../../lib/registration'
import { splitName } from '../../../lib/string'
import { mapWithConcurrency } from '../../../lib/utils'
import { CONFIG } from '../../config'
import { audit, registrationAuditKey } from '../audit'
import { emailTo, registrationEmailTags, registrationEmailTemplateData, sendTemplatedMail } from '../email'
import { fixRegistrationGroups, lockRegistrationGroups, lockRegistrationPayments, updateRegistrations } from '../event'
import { httpError } from '../lambda'
import {
  createRegistrationPatch,
  createRegistrationPatches,
  findReadyTwin,
  getReadyRegistrationsByEventId,
  getRegistration,
  getRegistrationEditToken,
  sendTemplatedEmailToEventRegistrations,
} from '../registration'
import { readOrganizer } from '../repositories/organizerRepository'
import {
  claimTransactionCreation,
  clearRegistrationEmailDeliveryStatus,
  releaseTransactionCreation,
} from '../repositories/registrationRepository'
import {
  applySuccessfulPayment,
  claimPostPaymentWorkflow,
  createPaymentTransaction,
  failUnfinishedTransaction,
  markPostPaymentPhase,
  readTransactionsByReference,
  recordDuplicatePayment,
} from '../repositories/transactionRepository'
import { publishEventCounts, publishEventCountsStrict, publishRegistrationPatchesStrict } from '../ws/actions'
import { dropOpenTransaction, paymentDescription, publishParticipantPaymentsOfEvent } from './payment'
import { paytrail } from './paytrail'

const { frontendURL, emailFrom } = CONFIG

/**
 * Paytrail's line shape, built from ours. Units and VAT are its concerns, not the application's:
 * one entry, one fee, and no VAT on a trial fee.
 */
const toPaytrailItem = (item: TransactionItem): PaymentItem => ({
  description: item.description,
  merchant: item.merchantId ?? '',
  productCode: item.eventId ?? '',
  reference: item.registrationId ?? '',
  stamp: item.stamp,
  unitPrice: item.amount ?? 0,
  units: 1,
  vatPercentage: 0,
})

const canReuseNewTransaction = (current: JsonPaymentTransaction | undefined, candidate: JsonPaymentTransaction) =>
  !current || new Date(candidate.createdAt).getTime() > new Date(current.createdAt).getTime()

// A refund shares the payment's reference; it is RefundCreate's to finish, never touched here. A
// type predicate, not a plain boolean, so the rest of the loop below narrows without a cast.
const isUnfinishedPayment = (tx: JsonPaymentTransaction | JsonRefundTransaction): tx is JsonPaymentTransaction =>
  tx.type === 'payment' && (tx.status === 'new' || tx.status === 'pending')

const inspectExistingTransactions = async (
  reference: string,
  registration: Pick<JsonRegistration, 'eventId' | 'id'>
) => {
  const existingTransactions = await readTransactionsByReference(reference)

  if (!existingTransactions) {
    return { freshPendingTransaction: false, reusableNewTransaction: undefined }
  }

  let freshPendingTransaction = false
  let reusableNewTransaction: JsonPaymentTransaction | undefined
  const staleTransactions: JsonPaymentTransaction[] = []

  for (const tx of existingTransactions) {
    if (!isUnfinishedPayment(tx)) continue

    if (isStalePendingPayment(tx.createdAt, tx.statusAt)) {
      staleTransactions.push(tx)
      continue
    }

    if (isPaymentInProgress(tx)) {
      freshPendingTransaction = true
      continue
    }

    if (canReuseNewTransaction(reusableNewTransaction, tx)) {
      reusableNewTransaction = tx
    }
  }

  // Resolves each stale attempt and drops it from the open set, same as every other writer, but
  // with no audit row: nothing failed here, the attempt was simply never finished (KOE-1529).
  // One at a time, in order (AGENTS.md, Promises and async): a registration realistically has at
  // most one or two stale transactions here, and each one's own pair of writes (the transaction
  // row, then the registration's open set) is easiest to reason about settled fully before the
  // next one starts, rather than interleaved with it.
  await mapWithConcurrency(staleTransactions, 1, async (tx) => {
    await failUnfinishedTransaction(tx.transactionId)
    await dropOpenTransaction(registration, 'openPayments', tx.transactionId)
  })

  return { freshPendingTransaction, reusableNewTransaction }
}

/**
 * The refusals the entry and the trial decide before any money is looked at: a cancelled entry, a
 * trial that asks no fee (KOE-1526), and one whose week for paying after it has gone (KOE-1589).
 */
const assertOpenForPayment = (
  confirmedEvent: JsonConfirmedEvent,
  registration: Pick<JsonRegistration, 'cancelled'>
) => {
  if (registration.cancelled) {
    throw httpError(404, 'Registration not found')
  }

  // A trial that is not confirmed, a cancelled one say, asks nothing of anyone (KOE-1526).
  if (!isEventOpenForPayment(confirmedEvent)) {
    throw httpError(404, 'Event is not open for payment')
  }

  // A fee is paid at the latest in the week after the trial, whatever the classes' state; a payment
  // started in time is still settled after (PaymentSuccess, PaymentVerify).
  if (!isPaymentWindowOpen(confirmedEvent)) {
    throw httpError(404, 'Event is closed for payment')
  }
}

/**
 * The refusals the dog's own rows decide. Both come before the transactions are looked at, or an old
 * unfinished one would hand back its Paytrail link (KOE-1693, KOE-1695), and neither touches them.
 */
const assertNotPaidElsewhere = async (registration: JsonRegistration) => {
  // The mark, not the status: a duplicate whose fee went back reads `refunded`.
  if (isDuplicatePayment(registration)) {
    throw httpError(409, 'A payment charged twice cannot be paid again')
  }

  // Paying here would only be found a duplicate in PaymentSuccess, with the money charged (KOE-1695).
  if (await findReadyTwin(registration)) {
    throw httpError(410, { message: 'Gone: the dog already has another registration to this event' })
  }
}

interface CreatePaymentOptions {
  apiHost: string
  confirmedEvent: JsonConfirmedEvent
  origin: string
  /** Names the logged-in user. Called only once Paytrail has answered, since it can write the user's row. */
  readUser: () => Promise<AuditActor | null | undefined>
  registration: JsonRegistration
}

/** `open` is a payment to go on with, `paid` an entry that owes nothing, `unanswered` Paytrail without one. */
type CreatedPayment = { kind: 'open'; payment: CreatePaymentResponse } | { kind: 'paid' } | { kind: 'unanswered' }

/** What is recorded of the payment and what Paytrail is asked for. */
const buildPayment = (
  confirmedEvent: JsonConfirmedEvent,
  registration: JsonRegistration,
  merchantId: string,
  amount: number
) => {
  const items: TransactionItem[] = [
    {
      amount,
      description: paymentDescription(confirmedEvent, 'fi'),
      eventId: registration.eventId,
      merchantId,
      registrationId: registration.id,
      stamp: nanoid(),
    },
  ]

  const customer: PaymentCustomer = {
    // We don't want to deliver the receipt from Paytrail to the customer, hence adding '.local' to the email. KOE-763
    email: (registration.payer?.email && `${registration.payer.email}.local`) ?? '',
    ...splitName(registration?.payer?.name),
    phone: registration.payer?.phone,
  }

  return { customer, items }
}

/** Asks Paytrail for the payment, and gives up the claimed creation when no payment comes of it. */
const requestPayment = async (
  { eventId, id }: Pick<JsonRegistration, 'eventId' | 'id'>,
  request: Parameters<typeof paytrail.createPayment>[0]
) => {
  let result: CreatePaymentResponse | undefined | null
  try {
    result = await paytrail.createPayment(request)
  } catch (error: unknown) {
    await releaseTransactionCreation('payment', eventId, id, request.stamp)
    throw error
  }
  if (!result) await releaseTransactionCreation('payment', eventId, id, request.stamp)
  return result
}

/**
 * Starts the payment of what an entry owes, or hands back one already started. The refusals come in a
 * fixed order, before anything is claimed. The creation is claimed before Paytrail is asked, so that two
 * requests at once make one payment, and the claim is released when Paytrail makes none. A `PaytrailError`
 * is the caller's to answer.
 */
export const createPayment = async ({
  apiHost,
  confirmedEvent,
  origin,
  readUser,
  registration,
}: CreatePaymentOptions): Promise<CreatedPayment> => {
  const { eventId, id: registrationId } = registration

  assertOpenForPayment(confirmedEvent, registration)

  await assertNotPaidElsewhere(registration)

  // Only the amount is read, and it does not depend on open payments (a payment in progress is
  // answered 409 below, from the transactions themselves), so none are loaded.
  const picture = getPaymentPicture(confirmedEvent, registration, [])

  // Paying at confirmation, only a place pays: the rule the pay offer reads (KOE-1526).
  if (!isPaymentOpenForPlace(confirmedEvent, registration)) {
    throw httpError(403, 'Payment not allowed - registration must be picked first')
  }

  const organizer = await readOrganizer(confirmedEvent.organizer.id)
  if (!organizer?.paytrailMerchantId) {
    throw httpError(412, `Organizer ${confirmedEvent.organizer.id} does not have MerchantId!`)
  }

  const reference = `${eventId}:${registrationId}`
  const { freshPendingTransaction, reusableNewTransaction } = await inspectExistingTransactions(reference, registration)

  if (reusableNewTransaction?.paymentResponse) {
    return { kind: 'open', payment: reusableNewTransaction.paymentResponse }
  }

  if (freshPendingTransaction) {
    throw httpError(409, 'Payment already in progress')
  }

  // What is still owed of the fee as the entry reads now: the whole of it, or the part a corrected
  // membership added after a member-price payment (KOE-722). A fee that went back is owed again only
  // once the entry holds a place; a reserve's is settled, and gets 204 (KOE-1526).
  const amount = Math.round(100 * picture.due)
  if (amount <= 0) return { kind: 'paid' }

  const stamp = nanoid()
  const { customer, items } = buildPayment(confirmedEvent, registration, organizer.paytrailMerchantId, amount)
  const language = registration.language === 'en' ? 'EN' : 'FI'

  if (!(await claimTransactionCreation('payment', eventId, registrationId, stamp, STALE_PENDING_PAYMENT_AGE_MS))) {
    throw httpError(409, 'Payment already in progress')
  }

  const result = await requestPayment(registration, {
    amount,
    apiHost,
    customer,
    items: items.map(toPaytrailItem),
    language,
    origin,
    reference,
    stamp,
  })
  if (!result) return { kind: 'unanswered' }

  // The public route has no login to name; the registration's people name the payment then, and
  // the audit rows say so.
  const actor = (await readUser()) ?? registrationActor(registration)
  const transaction: JsonPaymentTransaction = {
    amount,
    bankReference: result.reference,
    createdAt: new Date().toISOString(),
    items,
    payerName: trimmedName(registration.payer),
    paymentResponse: result,
    reference,
    stamp,
    status: 'new',
    transactionId: result.transactionId,
    type: 'payment',
    ...auditUser(actor),
  }
  await createPaymentTransaction(transaction, eventId, registrationId, new Date().toISOString())

  return { kind: 'open', payment: result }
}

const handleDuplicatePayment = async (
  transaction: JsonTransaction,
  duplicateOf: Pick<JsonRegistration, 'eventId' | 'id'>,
  provider: string | undefined,
  transactionExists: boolean,
  registration: JsonRegistration
) => {
  const duplicateOfRegistrationId = duplicateOf.id
  const duplicatePaymentAt = new Date().toISOString()
  const providerName = getProviderName(provider)
  const amount = formatMoney(transaction.amount / 100)
  const { recorded } = await recordDuplicatePayment(
    transaction,
    registration.eventId,
    registration.id,
    { duplicateOfRegistrationId, duplicatePaymentAt, provider },
    transactionExists
  )
  // The pay button follows the same rule as GetRegistration's: a duplicate waits for its refund.
  // The picture is built from the row read strongly consistent after the DELETE above, not a local
  // guess at what it now looks like (KOE-1529, round 2 part 3). The duplicate is already recorded,
  // and the audits below go on whatever the push does (KOE-1566). A retry that finds the duplicate
  // already recorded publishes again but does not audit it twice: the audits belong to the call
  // that wrote it (KOE-1531).
  await publishParticipantPaymentsOfEvent(registration.eventId, [registration.id])
  if (!recorded) return
  await audit({
    auditKey: registrationAuditKey(registration),
    ...duplicatePaymentAudit(providerName, amount, duplicateOfRegistrationId),
    ...auditUser(transactionActor(transaction)),
  })
  await audit({
    auditKey: registrationAuditKey(duplicateOf),
    ...duplicatePaymentOfOtherAudit(providerName, amount, registration.id),
    ...auditUser(transactionActor(transaction)),
  })
}

const applyPaymentToRegistration = async (
  initialRegistration: JsonRegistration,
  eventId: string,
  registrationId: string,
  transaction: JsonTransaction,
  provider: string | undefined,
  transactionExists: boolean
) => {
  let registration = initialRegistration
  let previouslyPaid = 0
  let appliedPayment = false
  let duplicatePayment = false
  const releasePaymentLock = await lockRegistrationPayments(registration.eventId)
  try {
    registration = await getRegistration(eventId, registrationId)
    const duplicate = await findReadyTwin(registration)
    if (duplicate) {
      await handleDuplicatePayment(transaction, duplicate, provider, transactionExists, registration)
      duplicatePayment = true
    }
    if (duplicatePayment) return { appliedPayment, duplicatePayment, previouslyPaid, registration }

    // What the receipt and the confirmation count as paid before: the payment less what went back,
    // and nothing of a payment that went back, as for the balance (KOE-1526). The stored amount
    // itself stays gross, as the database adds the payment to it.
    const storedPaid = registration.paidAmount ?? 0
    previouslyPaid = getNetPaidAmount(registration)
    // Paying confirms the place, by the rule the participant's own confirmation goes by (KOE-1791).
    const confirmed = hasNotifiedPlace(registration) || Boolean(registration.confirmed)
    const applied = await applySuccessfulPayment(
      transaction,
      eventId,
      registrationId,
      provider,
      confirmed,
      transactionExists,
      previouslyPaid
    )
    appliedPayment = applied.applied
    // A redelivered callback of a payment recorded as a duplicate, whose twin has been cancelled since:
    // it was not credited, so it is acknowledged like the duplicate it is, with no receipt,
    // confirmation or audit (KOE-1531).
    if (applied.duplicate) return { appliedPayment, duplicatePayment: true, previouslyPaid, registration }
    if (appliedPayment) {
      registration.paidAmount = storedPaid + transaction.amount / 100
      registration.paidAt = applied.appliedAt
      registration.paymentStatus = 'SUCCESS'
      registration.state = 'ready'
      registration.updatedAt = registration.paidAt
      if (confirmed) registration.confirmed = true
    }
    return { appliedPayment, duplicatePayment, previouslyPaid, registration }
  } finally {
    await releasePaymentLock()
  }
}

/**
 * What had been paid before this payment, as recorded when it was applied. A callback retried after
 * the payment was applied reads a registration that already counts it, so the stored figure wins.
 */
const paidBeforePayment = (workflow: JsonTransaction, appliedPayment: boolean, previouslyPaid: number) =>
  workflow.receiptPreviouslyPaid ?? (appliedPayment ? previouslyPaid : 0)

interface ReceiptOptions {
  appliedPayment: boolean
  confirmedEvent: Awaited<ReturnType<typeof updateRegistrations>>
  editToken: string
  paidAmount: number
  previouslyPaid: number
  registration: JsonRegistration
  transaction: JsonTransaction
  workflow: JsonTransaction
}

const sendPaymentReceipt = async ({
  appliedPayment,
  confirmedEvent,
  editToken,
  paidAmount,
  previouslyPaid,
  registration,
  transaction,
  workflow,
}: ReceiptOptions) => {
  const t = getFixedT(registration.language)
  const receiptTo = registration.payer?.email ? [registration.payer.email] : []
  const templateData = registrationEmailTemplateData(registration, confirmedEvent, frontendURL, 'receipt', editToken)
  const paymentDetails = getRegistrationPaymentDetails(confirmedEvent, registration)
  const memberPrice = paymentDetails.isMember ? ` (${t('costForMembers')})` : ''
  const customDescription = paymentDetails.costObject?.custom?.description
  const costSegmentName =
    paymentDetails.strategy === 'custom' && customDescription?.fi
      ? customDescription[registration.language] || customDescription.fi
      : t(getCostSegmentName(paymentDetails.strategy), paymentDetails.translationOptions)
  const optionalCosts = paymentDetails.optionalCosts
    .map(
      (cost) =>
        `${cost.description[registration.language] || cost.description.fi}${memberPrice} ${formatMoney(cost.cost)}`
    )
    .join(', ')
  const workflowPreviouslyPaid = paidBeforePayment(workflow, appliedPayment, previouslyPaid)
  const totalPaid = workflow.receiptTotalPaid ?? (appliedPayment ? previouslyPaid + paidAmount : previouslyPaid)
  await clearRegistrationEmailDeliveryStatus(registration.eventId, registration.id)
  await sendTemplatedMail(
    'receipt',
    registration.language,
    emailFrom,
    receiptTo,
    {
      ...templateData,
      ...transactionTemplateData(transaction),
      amount: formatMoney(paidAmount),
      createdAt: t('dateFormat.long', { date: transaction.createdAt }),
      optionalCosts,
      previouslyPaid: workflowPreviouslyPaid ? formatMoney(workflowPreviouslyPaid) : undefined,
      registrationCost: formatMoney(paymentDetails.cost),
      registrationCostName: `${costSegmentName}${memberPrice}`,
      totalPaid: formatMoney(totalPaid),
    },
    registrationEmailTags(registration, 'receipt')
  )
  await audit({
    auditKey: registrationAuditKey(registration),
    ...emailSentAudit(emailSubjectAuditKey('receipt'), receiptTo, templateData.subject),
    ...auditUser(transactionActor(transaction)),
  })
}

const publishSuccessfulPayment = async (event: FormatOwner, registration: JsonRegistration, registrationId: string) => {
  const releaseGroupsLock = await lockRegistrationGroups(registration.eventId, 8)
  try {
    const readyRegistrations = await getReadyRegistrationsByEventId(registration.eventId, true)
    const beforeReconciliation = readyRegistrations.map((item) => ({
      ...item,
      ...(item.group ? { group: { ...item.group } } : {}),
    }))
    const reconciled = await fixRegistrationGroups(readyRegistrations, event, { name: 'payment' })
    const updatedRegistration =
      reconciled.find((item) => item.id === registrationId) ??
      (await getRegistration(registration.eventId, registrationId))
    const confirmedEvent = await updateRegistrations(registration.eventId)
    await publishEventCountsStrict(confirmedEvent)
    const groupPatches = createRegistrationPatches(reconciled, beforeReconciliation)
    await publishRegistrationPatchesStrict(
      registration.eventId,
      [
        createRegistrationPatch(updatedRegistration),
        ...groupPatches.filter((patch) => patch.id !== updatedRegistration.id),
      ],
      confirmedEvent.organizer.id
    )
    return { confirmedEvent, registration: updatedRegistration }
  } finally {
    await releaseGroupsLock()
  }
}

/**
 * Everything a payment the provider has captured sets off, whichever callback brings it and however many
 * times: it is applied to its registration, or recorded as a duplicate, under the event's payments lock,
 * the entrant's page is told, and the receipt, the audit, the confirmation, an invitation held back for
 * the payment and the publication to the admins follow, each marked on the transaction once done. The
 * caller has verified the callback and matched it to the transaction. Rejects when a phase fails, so the
 * callback fails too and the provider's retry goes on from the first unmarked phase.
 */
export const completeSuccessfulPayment = async (
  eventId: string,
  registrationId: string,
  transaction: JsonTransaction,
  provider: string | undefined,
  transactionExists: boolean
): Promise<void> => {
  const initialRegistration = await getRegistration(eventId, registrationId)
  const editToken = getRegistrationEditToken(initialRegistration)

  const paidAmount = transaction.amount / 100
  const payment = await applyPaymentToRegistration(
    initialRegistration,
    eventId,
    registrationId,
    transaction,
    provider,
    transactionExists
  )
  const { registration } = payment
  const { appliedPayment, duplicatePayment, previouslyPaid } = payment

  // The provider captured this payment, and it is now recorded as a visible,
  // refundable duplicate. Acknowledge the callback to stop permanent retries.
  if (duplicatePayment) return

  // Notify the participant as soon as the payment has been persisted. Receipt,
  // confirmation email, and admin-side reconciliation may continue afterwards. The page takes what
  // is still owed from the patch: it holds no group to work it out from (KOE-1526). Strongly
  // consistent, the same convention every other writer in this ticket uses: applySuccessfulPayment
  // already DELETEd this transaction's id in the table, and the payment picture is built from
  // that row, not a local guess at what it now looks like. A delayed (bank transfer) payment read
  // as in progress by an earlier GetRegistration must not still read that way once this callback
  // applies it, or the page keeps saying "Odottaa maksun käsittelyä" for a paid fee until a reload
  // the verifying budget may no longer give (KOE-1529, round 2 part 3). The receipt and confirmation
  // go out whatever the push does (KOE-1566).
  await publishParticipantPaymentsOfEvent(registration.eventId, [registrationId])

  const workflowClaim = await claimPostPaymentWorkflow(transaction.transactionId)
  // Another callback owns the idempotent post-payment phases. The payment
  // transaction has already been applied above, so acknowledge this callback
  // instead of turning successful payment processing into a provider retry.
  if (!workflowClaim) return

  // Claiming serializes external side effects. The re-read is essential: a
  // callback that waited behind a completed attempt must observe its markers.
  const workflow = workflowClaim.transaction
  try {
    if (workflow.postPaymentProcessedAt) return

    const confirmedEvent = await updateRegistrations(registration.eventId)
    // An early look for the admins only: the strict publication in the last phase sends the counts
    // again (KOE-1566).
    await publishEventCounts(confirmedEvent)

    // send receipt
    if (!workflow.receiptSentAt) {
      await sendPaymentReceipt({
        appliedPayment,
        confirmedEvent,
        editToken,
        paidAmount,
        previouslyPaid,
        registration,
        transaction,
        workflow,
      })
      await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'receiptSentAt')
    }

    if (!workflow.paymentAuditAt) {
      await audit({
        auditKey: registrationAuditKey(registration),
        ...paymentAudit('payment', getProviderName(provider), formatMoney(paidAmount)),
        ...auditUser(transactionActor(transaction)),
      })
      await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'paymentAuditAt')
    }

    if (confirmedEvent.paymentTime !== 'confirmation' && !workflow.confirmationSentAt) {
      // send confirmation message. A payment on top of an earlier one pays for a change to the
      // registration, so it confirms the change rather than the registration again (KOE-1101).
      const to = emailTo(registration)
      const context = paidBeforePayment(workflow, appliedPayment, previouslyPaid) > 0 ? 'update' : ''
      const data = registrationEmailTemplateData(registration, confirmedEvent, frontendURL, context, editToken)
      await clearRegistrationEmailDeliveryStatus(eventId, registrationId)
      await sendTemplatedMail(
        'registration',
        registration.language,
        emailFrom,
        to,
        data,
        registrationEmailTags(registration, 'registration')
      )

      await audit({
        auditKey: registrationAuditKey(registration),
        ...emailSentAudit(emailSubjectAuditKey(context), to, data.subject),
        ...auditUser(transactionActor(transaction)),
      })
      await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'confirmationSentAt')
    }

    // A place that was still unpaid when it was picked has no koekutsu yet: the group move
    // deliberately held it back (KOE-1191). The payment is what it was waiting for, unless it came in
    // the week after the trial, when there is nothing left to invite to (KOE-1589).
    if (
      !workflow.invitationSentAt &&
      !isEventOver(confirmedEvent) &&
      shouldSendInvitationAfterPayment(
        confirmedEvent,
        registration,
        getPaymentPicture(confirmedEvent, registration, [])
      )
    ) {
      await sendTemplatedEmailToEventRegistrations(
        'invitation',
        confirmedEvent,
        [registration],
        frontendURL,
        '',
        transactionActor(transaction),
        ''
      )
      await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'invitationSentAt')
    }

    if (!workflow.postPaymentPublishedAt) {
      // Publication is deliberately last: a flaky admin socket must not block
      // the payer's receipt or confirmation email. Incremental refresh is the
      // admin-side recovery path if this strict publication needs a retry.
      await publishSuccessfulPayment(confirmedEvent, registration, registrationId)
      await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'postPaymentPublishedAt')
    }

    await markPostPaymentPhase(transaction.transactionId, workflowClaim.token, 'postPaymentProcessedAt')
  } finally {
    await workflowClaim.release()
  }
}
