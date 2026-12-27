import type { GroupChangeReason } from '../../lib/audit'
import type {
  EmailTemplateId,
  EventState,
  JsonConfirmedEvent,
  JsonRegistration,
  JsonUser,
  RegistrationGroupMove,
} from '../../types'
import { invitationAwaitingPaymentAudit } from '../../lib/audit'
import { formatTypeOf, getEventStateForClass, hasSharedReserveList } from '../../lib/event'
import { getPaymentPicture } from '../../lib/payment'
import {
  GROUP_KEY_CANCELLED,
  GROUP_KEY_RESERVE,
  getRegistrationGroupKey,
  isInvitationAwaitingPayment,
  isParticipantGroup,
  REGISTRATION_WRITE_CONCURRENCY,
  shouldSendInvitationAfterPayment,
} from '../../lib/registration'
import { applyRegistrationGroupMoves, groupMoveError } from '../../lib/registrationGroups'
import { applyPatchesById, mapWithConcurrency } from '../../lib/utils'
import { audit, registrationAuditKey } from './audit'
import { emailTo } from './email'
import { lockRegistrationGroups, saveGroup, updateRegistrations } from './event'
import { planMovedResults } from './eventResults'
import { httpError, LambdaError } from './lambda'
import { logger } from './log'
import { publishParticipantPayments } from './payments/payment'
import {
  createRegistrationPatches,
  createSentRegistrationMessagesAudit,
  getCancelAuditMessage,
  getReadyRegistrationsByEventId,
  sendTemplatedEmailToEventRegistrations,
  updateReserveNotified,
} from './registration'
import { settleStartNumber } from './startNumbers'
import { publishEventCounts, publishPublicStartList, publishRegistrationPatches } from './ws/actions'

interface MoveRegistrationGroupsOptions {
  /** The event as the request read it, before the lock. */
  event: JsonConfirmedEvent
  moves: RegistrationGroupMove[]
  /** The frontend the links of the messages lead to. */
  origin: string
  user: JsonUser
}

/** The addresses each message reached, and those it did not. */
interface GroupMoveEmails {
  cancelledFailed: string[]
  cancelledOk: string[]
  /** Lifted from the reserve list into an invited class, but the place is not paid for yet. */
  invitationAwaitingPayment: string[]
  invitedFailed: string[]
  invitedOk: string[]
  pickedFailed: string[]
  pickedOk: string[]
  reserveFailed: string[]
  reserveOk: string[]
}

interface SavedMoves {
  /** The class whose dogs moved. */
  cls: string | null | undefined
  /** The event with its counts as they stand after the moves. */
  confirmedEvent: JsonConfirmedEvent
  oldItems: JsonRegistration[]
  updatedItems: JsonRegistration[]
}

const isEventOrClassState = (event: JsonConfirmedEvent, cls: string | null | undefined, state: EventState): boolean =>
  Boolean(event.state === state || (cls && event.classes.some((c) => c.class === cls && c.state === state)))

const classEquals = (a: string | null | undefined, b: string | null | undefined) => (!a && !b) || a === b

// Identifies the registration in a log line. The handler's name is deliberately left out: it is
// personal data, and the registration id already says which entry this is.
const regString = (r: JsonRegistration) =>
  `${r.group?.key}/${r.group?.number} ${r.id} ${r.dog.regNo} [${r.reserveNotified}]`

const auditSentMessages = async (
  event: JsonConfirmedEvent,
  template: EmailTemplateId,
  registrations: JsonRegistration[],
  ok: string[],
  failed: string[],
  user: JsonUser
) => {
  if (!ok.length && !failed.length) return
  await audit(createSentRegistrationMessagesAudit({ event, failed, ok, registrations, template, user: user.name }))
}

/**
 * Applies the moves and saves the dogs they place or renumber. The stored results follow their dogs
 * (`planMovedResults`, KOE-1705), checked for every dog before the first write and written before the
 * groups, so a save stopped halfway is finished by moving again.
 */
const updateItems = async (
  event: JsonConfirmedEvent,
  oldItems: JsonRegistration[],
  moves: RegistrationGroupMove[],
  user: JsonUser
) => {
  const { invalid, items: updatedItems } = applyRegistrationGroupMoves(oldItems, moves, event)
  if (invalid.length) {
    throw new LambdaError(409, 'Registration groups have changed. Please refresh and retry.')
  }

  const writeResults = await planMovedResults({ after: updatedItems, before: oldItems, event, userName: user.name })
  const resultPatches = await writeResults()

  // Finally save any changes. Every registration's row is its own; the saves need not wait for
  // one another.
  const oldById = new Map(oldItems.map((item) => [item.id, item]))
  const changed = updatedItems.filter((reg) => hasGroupChanged(reg, oldById.get(reg.id)))
  await mapWithConcurrency(changed, REGISTRATION_WRITE_CONCURRENCY, (reg) => {
    const old = oldById.get(reg.id)
    const reason = moves.some((move) => move.id === reg.id) ? 'move' : 'consequence'
    return saveChangedGroup(reg, old, user, reason)
  })

  return applyPatchesById(updatedItems, resultPatches)
}

const hasGroupChanged = (reg: JsonRegistration, old: JsonRegistration | undefined) =>
  reg.group?.key !== old?.group?.key ||
  reg.group?.number !== old?.group?.number ||
  reg.cancelled !== old?.cancelled ||
  reg.cancelReason !== old?.cancelReason

/**
 * The registrations whose place changed: a group key (a participant group, the reserve or the
 * cancelled) is all of the group the payment picture reads (KOE-1553). A dog only renumbered pays as
 * it did, so its entrant hears nothing.
 */
const placeChangedIds = (updatedItems: JsonRegistration[], oldItems: JsonRegistration[]) => {
  const oldKeys = new Map(oldItems.map((item) => [item.id, getRegistrationGroupKey(item)]))
  return updatedItems.filter((reg) => getRegistrationGroupKey(reg) !== oldKeys.get(reg.id)).map((reg) => reg.id)
}

const saveChangedGroup = async (
  reg: JsonRegistration,
  old: JsonRegistration | undefined,
  user: JsonUser,
  reason: GroupChangeReason
) => {
  // update cancellation status, so the counts get right in updateRegistrations
  reg.cancelled = reg.group?.key === GROUP_KEY_CANCELLED

  // The move decided whether the number goes along or is gone (KOE-1428, KOE-1705).
  await settleStartNumber(old, reg, user)
  await saveGroup(reg, old?.group, user, reason, reg.cancelReason)
}

/**
 * Refuses a move the class's state does not allow (`groupMoveError`, KOE-1722): any move once the
 * class's entries are closed, and a participant sent back to the reserve list once the class is picked
 * or invited. The class view and the teams page hold their moves to the same rule.
 */
const assertGroupMovesAllowed = (
  event: Parameters<typeof getEventStateForClass>[0] & Parameters<typeof groupMoveError>[0],
  registrations: readonly JsonRegistration[],
  moves: readonly RegistrationGroupMove[]
) => {
  for (const move of moves) {
    const registration = registrations.find((item) => item.id === move.id)
    if (!registration) continue
    const reason = groupMoveError(
      event,
      getEventStateForClass(event, registration.class ?? undefined),
      getRegistrationGroupKey(registration),
      move.group.key
    )
    if (reason) {
      throw httpError(409, { error: 'groupMoveRefused', message: 'The class does not allow this move', reason })
    }
  }
}

/**
 * Keeps the read, normalization, writes, and count recalculation on one event snapshot. A concurrent
 * request receives 409 instead of applying stale ordering over this one.
 */
const saveMovesUnderLock = async ({ event, moves, user }: MoveRegistrationGroupsOptions): Promise<SavedMoves> => {
  const releaseRegistrationGroupsLock = await lockRegistrationGroups(event.id)

  try {
    const oldItems = await getReadyRegistrationsByEventId(event.id, true)

    const affectedClasses = new Set(
      moves
        .map((move) => oldItems.find((registration) => registration.id === move.id)?.class)
        .filter(
          (registrationClass): registrationClass is NonNullable<JsonRegistration['class']> =>
            registrationClass !== undefined
        )
    )
    if (affectedClasses.size > 1) {
      throw new LambdaError(422, 'Registration group moves must belong to one class.')
    }
    assertGroupMovesAllowed(event, oldItems, moves)

    // create a new copy of oldItems, so we can update without touching the original ones
    const updatedItems = await updateItems(event, oldItems, moves, user)

    // update event counts
    const confirmedEvent = await updateRegistrations(event.id, updatedItems)
    await publishEventCounts(confirmedEvent)
    const cls = updatedItems.find((item) => item.id === moves[0].id)?.class

    return { cls, confirmedEvent, oldItems, updatedItems }
  } finally {
    await releaseRegistrationGroupsLock()
  }
}

/** Whether the dog held no place before the moves: it was in the reserve or among the cancelled. */
const wasOffTheList = (reg: JsonRegistration, oldItems: JsonRegistration[]) =>
  oldItems.some(
    (old) => old.id === reg.id && [GROUP_KEY_CANCELLED, GROUP_KEY_RESERVE].includes(getRegistrationGroupKey(old))
  )

/** The messages of the dogs lifted into a class already picked or invited: the place, and the koekutsu if it is paid for. */
const sendPlaceMessages = async (
  { origin, user }: MoveRegistrationGroupsOptions,
  { cls, confirmedEvent, oldItems, updatedItems }: SavedMoves,
  invited: boolean
) => {
  /**
   * When event/class has already been 'picked' or 'invited', registrations moved from reserve to participants receive 'picked' email
   */
  const newParticipants = updatedItems.filter(
    (reg) => classEquals(reg.class, cls) && isParticipantGroup(reg.group?.key) && wasOffTheList(reg, oldItems)
  )

  logger.info('new participants picked from reserve', { newParticipants: newParticipants.map(regString) })

  const { ok: pickedOk, failed: pickedFailed } = await sendTemplatedEmailToEventRegistrations(
    'picked',
    confirmedEvent,
    newParticipants,
    origin,
    '',
    user,
    ''
  )
  await auditSentMessages(confirmedEvent, 'picked', newParticipants, pickedOk, pickedFailed, user)

  /**
   * The koekutsu only goes to a place that has been paid for: a dog lifted from the reserve list
   * must not hold an invitation to a place it never paid (KOE-1191). The rest get theirs from the
   * payment callback once the money is in, and the secretary can always send one by hand before that.
   */
  const withPayment = newParticipants.map((reg) => ({ payment: getPaymentPicture(confirmedEvent, reg, []), reg }))
  const invitedParticipants = withPayment
    .filter(({ payment, reg }) => shouldSendInvitationAfterPayment(confirmedEvent, reg, payment))
    .map(({ reg }) => reg)
  const awaitingPayment = withPayment
    .filter(({ payment, reg }) => isInvitationAwaitingPayment(confirmedEvent, reg, payment))
    .map(({ reg }) => reg)

  const { ok: invitedOk, failed: invitedFailed } = invited
    ? await sendTemplatedEmailToEventRegistrations(
        'invitation',
        confirmedEvent,
        invitedParticipants,
        origin,
        '',
        user,
        ''
      )
    : { failed: [], ok: [] }
  await auditSentMessages(confirmedEvent, 'invitation', invitedParticipants, invitedOk, invitedFailed, user)

  await mapWithConcurrency(awaitingPayment, REGISTRATION_WRITE_CONCURRENCY, (reg) =>
    audit({
      auditKey: registrationAuditKey(reg),
      ...invitationAwaitingPaymentAudit(),
      user: user.name,
    })
  )

  return {
    invitationAwaitingPayment: awaitingPayment.flatMap((registration) => emailTo(registration)),
    invitedFailed,
    invitedOk,
    pickedFailed,
    pickedOk,
  }
}

/**
 * The corrected place of the dogs left in the reserve. A WT trial's reserve list is the whole trial's
 * (KOE-912), so raising one dog shifts every class's reserves up and the updated reserve notice can not
 * stay inside the moved dog's class.
 */
const sendReserveMessages = async (
  { event, origin, user }: MoveRegistrationGroupsOptions,
  { cls, confirmedEvent, oldItems, updatedItems }: SavedMoves
) => {
  /**
   * Registrations in reserve group that moved up from previous 'reserve' email, receive updated 'reserve' email
   */
  const movedReserve = updatedItems.filter(
    (reg) =>
      (hasSharedReserveList(formatTypeOf(event)) || classEquals(reg.class, cls)) &&
      getRegistrationGroupKey(reg) === GROUP_KEY_RESERVE &&
      reg.reserveNotified &&
      (reg.reserveNotified === true
        ? oldItems.find(
            (old) =>
              old.id === reg.id &&
              getRegistrationGroupKey(old) === GROUP_KEY_RESERVE &&
              (old.group?.number ?? 999) > (reg.group?.number ?? 999)
          )
        : reg.reserveNotified > (reg.group?.number ?? 999))
  )

  const { ok: reserveOk, failed: reserveFailed } = await sendTemplatedEmailToEventRegistrations(
    GROUP_KEY_RESERVE,
    confirmedEvent,
    movedReserve,
    origin,
    '',
    user,
    ''
  )
  await auditSentMessages(confirmedEvent, 'reserve', movedReserve, reserveOk, reserveFailed, user)

  await updateReserveNotified(movedReserve)

  return { reserveFailed, reserveOk }
}

const sendCancellationMessages = async (
  { origin, user }: MoveRegistrationGroupsOptions,
  { cls, confirmedEvent, oldItems, updatedItems }: SavedMoves
) => {
  /**
   * Registrations moved to cancelled group receive "cancelled" email
   */
  const cancelled = updatedItems.filter(
    (reg) =>
      classEquals(reg.class, cls) &&
      getRegistrationGroupKey(reg) === GROUP_KEY_CANCELLED &&
      !oldItems.some((old) => old.id === reg.id && getRegistrationGroupKey(old) === GROUP_KEY_CANCELLED)
  )

  logger.info('cancelled registrations', { cancelled: cancelled.map(regString) })

  const { ok: cancelledOk, failed: cancelledFailed } = await sendTemplatedEmailToEventRegistrations(
    'registration',
    confirmedEvent,
    cancelled,
    origin,
    '',
    user,
    'cancel'
  )
  await auditSentMessages(confirmedEvent, 'cancel-early', cancelled, cancelledOk, cancelledFailed, user)

  // audit cancellations
  for (const reg of cancelled) {
    await audit({
      auditKey: registrationAuditKey(reg),
      ...getCancelAuditMessage(reg),
      user: user.name,
    })
  }

  return { cancelledFailed, cancelledOk }
}

const publishMoves = async ({ confirmedEvent, oldItems, updatedItems }: SavedMoves) => {
  const changedRegistrations = createRegistrationPatches(updatedItems, oldItems)
  await publishRegistrationPatches(confirmedEvent.id, changedRegistrations, confirmedEvent.organizer.id)
  await publishParticipantPayments(confirmedEvent, placeChangedIds(updatedItems, oldItems))
  // Moving a dog between groups, and cancelling one, both change the published rows.
  await publishPublicStartList(confirmedEvent.id)
}

/**
 * Moves dogs of one class between its groups: saves the places, tells the entrants whose place changed
 * and brings the open pages up to date. Only the saves hold the event's lock; the messages go out once it
 * is given back. Answers with the entries as they stand after, and the addresses written to.
 */
export const moveRegistrationGroups = async (options: MoveRegistrationGroupsOptions) => {
  const saved = await saveMovesUnderLock(options)
  const { cls, confirmedEvent, updatedItems } = saved

  const emails: GroupMoveEmails = {
    cancelledFailed: [],
    cancelledOk: [],
    invitationAwaitingPayment: [],
    invitedFailed: [],
    invitedOk: [],
    pickedFailed: [],
    pickedOk: [],
    reserveFailed: [],
    reserveOk: [],
  }

  const picked = isEventOrClassState(confirmedEvent, cls, 'picked')
  const invited = isEventOrClassState(confirmedEvent, cls, 'invited')

  if (picked || invited) {
    Object.assign(emails, await sendPlaceMessages(options, saved, invited))
    Object.assign(emails, await sendReserveMessages(options, saved))
  }
  Object.assign(emails, await sendCancellationMessages(options, saved))

  await publishMoves(saved)

  return { confirmedEvent, emails, registrations: updatedItems }
}
