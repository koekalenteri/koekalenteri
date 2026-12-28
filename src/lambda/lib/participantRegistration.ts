import type { AuditActor } from '../../lib/audit'
import type { ParticipantFieldLocks } from '../../lib/registrationLocks'
import type { JsonConfirmedEvent, JsonRegistration, JsonRegistrationPatchRequest, Patch } from '../../types'
import { registrationCreatedAudit } from '../../lib/audit'
import { isEntryOpen } from '../../lib/event'
import { InvalidPatchError, writesNull } from '../../lib/patch'
import { qualifyJsonRegistration } from '../../lib/qualification'
import {
  hasNotifiedPlace,
  isCompleteRegistration,
  isPublicRegistrationOperationField,
  isRegistrationCancelClosed,
  isRegistrationContentLocked,
  meetsRestrictions,
  removedKeptRegistrationField,
  resolveInvitationRead,
  withoutParticipantResponses,
} from '../../lib/registration'
import {
  getParticipantFieldLocks,
  isEntryRestrictionLocked,
  NO_PARTICIPANT_FIELD_LOCKS,
  participantLockedChange,
} from '../../lib/registrationLocks'
import { patchMerge } from '../../lib/utils'
import {
  assertRegistrationEmailsNotSuppressed,
  normalizeRegistrationEmails,
  shouldClearRegistrationEmailDeliveryStatus,
} from './emailSuppression'
import { httpError } from './lambda'
import {
  applyOwnerOverrides,
  assertEntryClass,
  assertEntryTeam,
  getRegistrationEditToken,
  hasRegistrationChanges,
  registrationConflictBody,
  withParticipantFlagsKept,
} from './registration'
import { persistRegistrationWithGroups } from './registrationPersistence'
import {
  applyRegistrationPatchRequest,
  assertRegistrationDays,
  assertTypedMicrochip,
  assertTypedRegNo,
  completeDuplicateRegistration,
  completeNewRegistration,
  finalizeRegistrationUpdate,
  initializeNewRegistration,
} from './registrationWorkflow'
import { readOfficialResults } from './repositories/dogRepository'

/**
 * A participant's save of their own registration, new or stored: what their request may change and
 * until when, the refusals in their order, and the row stored and told of. The secretary's save has
 * none of these limits; what the two share is in `registrationWorkflow.ts`.
 */

/** What the participant's own audit trail says of a registration they made. */
const CREATED_AUDIT_MESSAGE = registrationCreatedAudit()

/**
 * The stored registration with the participant's operations applied, only to the fields a participant
 * may edit, as the row to save (KOE-1721): what they removed stays removed, and the workflow flags go
 * one way only (`withParticipantFlagsKept`). An operation that writes a null (`writesNull`), and a
 * removal of what an entry keeps (`removedKeptRegistrationField`), are refused.
 */
const applyPublicPatchRequest = (
  existing: JsonRegistration,
  operationRequest: JsonRegistrationPatchRequest
): JsonRegistration => {
  if (writesNull(operationRequest.operations)) {
    throw httpError(400, { message: 'Bad request: patch operation writes a null' })
  }
  let patched: JsonRegistration
  try {
    patched = applyRegistrationPatchRequest(existing, operationRequest, isPublicRegistrationOperationField)
  } catch (error) {
    if (error instanceof InvalidPatchError) throw httpError(400, { message: `Bad request: ${error.message}` })
    throw error
  }
  const removed = removedKeptRegistrationField(existing, patched)
  if (removed) throw httpError(400, { message: `Bad request: patch removes the registration field ${removed}` })
  return withParticipantFlagsKept(patched, existing)
}

/**
 * What the participant's request holds: the whole row their operations made of the stored one, or a
 * body, merged onto the stored row where there is one.
 */
type PublicRegistrationRequest =
  { registration: JsonRegistration; whole: true } | { registration: Patch<JsonRegistration>; whole: false }

/** The participant's request against what is stored: their operations applied to the row, or the body as it came. */
export const participantRegistrationRequest = (
  requested: Patch<JsonRegistration>,
  operationRequest: JsonRegistrationPatchRequest | undefined,
  existing: JsonRegistration | undefined
): PublicRegistrationRequest =>
  existing && operationRequest
    ? { registration: applyPublicPatchRequest(existing, operationRequest), whole: true }
    : { registration: requested, whole: false }

/**
 * The registration to store and what the participant's request did to it: an edit of the details,
 * a cancellation, a confirmation, or the reading of an invitation. The one-way flags only count on
 * the way up: `withParticipantFlagsKept` has already undone any attempt of the operations to clear
 * them, and `publicRegistrationPatch` any attempt of a body. The operations' row is stored as it is,
 * never merged onto the stored row, which would bring back every field it removed; a body is merged,
 * and a null in it removes a field.
 */
const buildPublicRegistrationData = (
  request: PublicRegistrationRequest,
  existing: JsonRegistration | undefined,
  confirmedEvent: JsonConfirmedEvent
) => {
  const { registration } = request
  const cancel = !existing?.cancelled && Boolean(registration.cancelled)
  const confirm = !existing?.confirmed && Boolean(registration.confirmed)
  const invitation = existing
    ? resolveInvitationRead(confirmedEvent, existing, registration.invitationRead ?? undefined)
    : { read: false }

  let data: JsonRegistration
  if (request.whole) data = request.registration
  else if (existing) data = patchMerge(existing, registration)
  else {
    // Decided below from the dog's official results, once the body is known to be whole.
    registration.qualifies = false
    registration.qualifyingResults = []
    if (!isCompleteRegistration(registration)) {
      throw httpError(400, { message: 'Bad request: registration data is incomplete' })
    }
    data = registration
  }
  if (invitation.attachment) data.invitationAttachmentRead = invitation.attachment

  return { data, flags: { cancel, confirm, invitation: invitation.read } }
}

/** A copy with the addresses as a save stores them: a stored row may be from before they were normalized. */
const withNormalizedEmails = (registration: JsonRegistration): JsonRegistration =>
  normalizeRegistrationEmails(structuredClone(registration))

/**
 * Whether the participant's request changes what the entry says. Confirming, cancelling and reading an
 * invitation do not (`withoutParticipantResponses`); a request that does one of them and changes
 * anything else besides is an edit. Asked before the server writes its own fields into the row.
 */
const changesEntryContent = (existing: JsonRegistration, data: JsonRegistration): boolean =>
  hasRegistrationChanges(
    withoutParticipantResponses(withNormalizedEmails(existing)),
    withoutParticipantResponses(withNormalizedEmails(data))
  )

/**
 * Refuses a change to what an existing entry says once that has closed for the participant, by the
 * rule their edit form reads (`isRegistrationContentLocked`, KOE-1584): from the close of entry to
 * the trial, and once the entry's class has been judged. A new registration has its own gate
 * (`isEntryOpen`) and passes here.
 *
 * Confirming, cancelling and reading an invitation are not edits of the entry (`changesEntryContent`).
 * A request that changes only those passes here, also after the class has been judged, until the trial is over
 * (`isEventOver`, the handler's 404); one that changes anything else besides them is refused. Refusing an
 * invitation read would strand RegistrationInvitation's loader and the list page's `?invitation`
 * redirect, which only log a failed read and never navigate on. A cancellation has its own, earlier
 * close (`assertCancellationOpen`).
 */
const assertEntryContentEditable = (
  existing: JsonRegistration | undefined,
  data: JsonRegistration,
  confirmedEvent: JsonConfirmedEvent
) => {
  if (!existing || !isRegistrationContentLocked(confirmedEvent, existing)) return
  if (changesEntryContent(existing, data)) {
    throw httpError(410, { message: 'Gone: the entry can no longer be edited' })
  }
}

/**
 * Refuses the participant's cancellation of an existing entry from the Finnish day before the trial,
 * by the rule the list page offers it by (`isRegistrationCancelClosed`, KOE-1590): from then on the dog
 * is expected, and only the secretary takes it off the list (PutAdminRegistration). The same holds
 * whether the cancellation comes as the operations or as the whole registration.
 */
const assertCancellationOpen = (
  existing: JsonRegistration | undefined,
  cancel: boolean,
  confirmedEvent: JsonConfirmedEvent
) => {
  if (!existing || !cancel || !isRegistrationCancelClosed(confirmedEvent, existing)) return
  throw httpError(410, { message: 'Gone: the entry can no longer be cancelled' })
}

/**
 * Refuses the participant's confirmation of an entry that holds no place they have been told of, by the
 * rule their page offers it by (`hasNotifiedPlace`, KOE-1791): a dog moved to the reserve or cancelled
 * after its place message, or one never offered a place. Whatever else the request does is refused with
 * it. A resend of a confirmation already stored confirms nothing and passes.
 */
const assertPlaceConfirmable = (existing: JsonRegistration | undefined, confirm: boolean) => {
  if (!existing || !confirm || hasNotifiedPlace(existing)) return
  throw httpError(410, { error: 'placeNotHeld', message: 'Gone: there is no place to confirm' })
}

/**
 * Refuses a change to a part of the entry that has closed for the participant, by the rule their
 * form locks its sections by (`getParticipantFieldLocks`, KOE-1588): the class and the days once
 * picked or once the entry has closed, the dog once picked or paid, the people and the manual results
 * once picked, the memberships and the costs once paid. It compares before the server writes its own
 * fields (the official results, the qualification), and with the addresses normalized on both sides,
 * so a resend of what is stored passes. The notes and the payer stay open.
 */
const assertParticipantFieldsUnlocked = (
  existing: JsonRegistration | undefined,
  data: JsonRegistration,
  locks: ParticipantFieldLocks
) => {
  if (!existing) return
  const section = participantLockedChange(locks, withNormalizedEmails(existing), withNormalizedEmails(data))
  if (section) throw httpError(410, { message: `Gone: the ${section} section can no longer be changed` })
}

/**
 * The entry restrictions (KOE-525) are a gate, not a note to the secretary: the form does not let an
 * entry through without a membership or a named breed, and neither does the API. A registration sent as
 * such is held to them, new or stored, and so is an edit of a stored one sent as operations, whichever
 * field it changes (KOE-1789). Operations that only cancel, confirm or read an invitation pass
 * (`changesEntryContent`), also for an entry that does not meet the restriction. So does an entry whose
 * sections that could still meet it are locked for the participant (`isEntryRestrictionLocked`, KOE-1588).
 */
const assertMeetsRestrictions = (
  data: JsonRegistration,
  confirmedEvent: JsonConfirmedEvent,
  locks: ParticipantFieldLocks,
  responseOnly: boolean
) => {
  if (responseOnly || isEntryRestrictionLocked(confirmedEvent, locks)) return
  if (!meetsRestrictions(confirmedEvent, data)) {
    throw httpError(400, { message: 'Bad request: the entry is restricted to members or named breeds' })
  }
}

/**
 * A registration for a dog the event does not have yet: refused while entry is closed, completed
 * when it is the retry of a creation that did not finish, and otherwise started. The completed
 * retry is returned; a started registration is initialized in place.
 */
const startNewRegistration = async (
  registration: Patch<JsonRegistration>,
  confirmedEvent: JsonConfirmedEvent,
  user: AuditActor,
  origin: string,
  timestamp: string
) => {
  if (!isEntryOpen(confirmedEvent)) {
    throw httpError(410, { message: 'Gone: Entry is not open' })
  }
  const retried = await completeDuplicateRegistration({
    auditMessage: CREATED_AUDIT_MESSAGE,
    confirmedEvent,
    origin,
    registration,
    user,
  })
  if (retried) return retried

  initializeNewRegistration(
    registration,
    timestamp,
    user,
    confirmedEvent.paymentTime === 'confirmation' ? 'ready' : 'creating'
  )
  return undefined
}

interface SaveParticipantRegistrationOptions {
  confirmedEvent: JsonConfirmedEvent
  existing: JsonRegistration | undefined
  origin: string
  request: PublicRegistrationRequest
  timestamp: string
  user: AuditActor
}

interface SavedParticipantRegistration {
  editToken: string
  registration: JsonRegistration
}

/**
 * Checks and stores what the participant sent, and does all that follows a save. The refusals come in
 * a fixed order, so a request that several apply to always gets the same one. Undefined when nothing
 * changed, and then nothing is stored.
 */
export const saveParticipantRegistration = async ({
  confirmedEvent,
  existing,
  origin,
  request,
  timestamp,
  user,
}: SaveParticipantRegistrationOptions): Promise<SavedParticipantRegistration | undefined> => {
  const { registration } = request

  if (!existing) {
    const retried = await startNewRegistration(registration, confirmedEvent, user, origin, timestamp)
    if (retried) return { editToken: retried.editToken, registration: retried.completed }
  }

  // modification info is always updated
  registration.modifiedAt = timestamp
  registration.modifiedBy = user.name
  registration.updatedAt = timestamp

  const { data, flags } = buildPublicRegistrationData(request, existing, confirmedEvent)
  assertRegistrationDays(data)
  assertEntryContentEditable(existing, data, confirmedEvent)
  assertCancellationOpen(existing, flags.cancel, confirmedEvent)
  assertPlaceConfirmable(existing, flags.confirm)
  const locks = existing ? getParticipantFieldLocks(confirmedEvent, existing) : NO_PARTICIPANT_FIELD_LOCKS
  assertParticipantFieldsUnlocked(existing, data, locks)
  // Compared before the steps below write into the row (the team as its name alone, the owner as the
  // handler or the payer): those are not the participant's changes.
  const responseOnly = request.whole && existing !== undefined && !changesEntryContent(existing, data)
  assertEntryClass(data, existing, confirmedEvent)
  assertEntryTeam(data, existing, confirmedEvent)
  await assertTypedRegNo(data, existing)
  await assertTypedMicrochip(data, existing)

  applyOwnerOverrides(data)
  assertMeetsRestrictions(data, confirmedEvent, locks, responseOnly)
  // The official results come from the dog table, not from the request's copy of them: a client
  // can write anything into its copy, and the eligibility rests on these (KOE-1346). The manual
  // results stay what they are, the owner's own claims, and are stored and shown as such.
  data.dog.results = await readOfficialResults(data.dog.regNo)
  Object.assign(data, qualifyJsonRegistration(data, confirmedEvent))

  if (existing && !hasRegistrationChanges(existing, data)) return undefined

  await assertRegistrationEmailsNotSuppressed(data, existing)

  if (shouldClearRegistrationEmailDeliveryStatus(existing, data)) {
    delete data.emailDeliveryStatus
  }

  const persisted = await persistRegistrationWithGroups(data, existing, confirmedEvent, user)
  if (persisted.kind === 'conflict') {
    throw httpError(409, registrationConflictBody(persisted.conflict))
  }
  const { groupPatches, savedData } = persisted
  if (!existing) {
    const completed = await completeNewRegistration({
      auditMessage: CREATED_AUDIT_MESSAGE,
      confirmedEvent,
      groupPatches,
      origin,
      registration: savedData,
      user,
    })
    return { editToken: getRegistrationEditToken(completed), registration: completed }
  }

  await finalizeRegistrationUpdate({ existing, flags, groupPatches, origin, registration: savedData, user })

  return { editToken: getRegistrationEditToken(savedData), registration: savedData }
}
