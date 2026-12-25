import type { AuditActor, GroupChangeReason } from '../../lib/audit'
import type { FormatOwner } from '../../lib/event'
import type { ResultsParticipant } from '../../lib/publishing'
import type {
  ClassKey,
  ConfirmedEventStates,
  DayKey,
  EventClassState,
  EventState,
  JsonConfirmedEvent,
  JsonDogEvent,
  JsonKcState,
  JsonLinkedEvent,
  JsonRegistration,
  JsonRegistrationGroupInfo,
  Patch,
  Registration,
} from '../../types'
import type { EventWorkflowLock } from './repositories/eventRepository'
import { randomUUID } from 'node:crypto'
import { auditUser, groupChangeAudit } from '../../lib/audit'
import { addDays } from '../../lib/day'
import { withResultsDay } from '../../lib/event'
import { KC_STATE_HANDED_OVER } from '../../lib/kennelliittoResults'
import { getResultsBlocker, isResultsPublishedState } from '../../lib/publishing'
import { GROUP_KEY_CANCELLED, hasPriority, REGISTRATION_WRITE_CONCURRENCY } from '../../lib/registration'
import { normalizeRegistrationGroups } from '../../lib/registrationGroups'
import { legacyEventDay } from '../../lib/storedDays'
import { mapWithConcurrency } from '../../lib/utils'
import { isConditionalCheckFailure } from './api-gw'
import { audit, registrationAuditKey } from './audit'
import { RESULTS_WRITE_ATTEMPTS, retryOnConditionFailure } from './conditionalWrite'
import { httpError, LambdaError } from './lambda'
import { createPatch } from './patch'
import { createRegistrationPatches, getReadyRegistrationsByEventId } from './registration'
import {
  clearWorkflowLock,
  findEventIdsByKcGuid,
  findEventIdsByKcId,
  readEvent,
  readLastEntryEndBefore,
  readLiveEvent,
  restoreKcState,
  writeEvent,
  writeEventFields,
  writeKcGuidLink,
  writeKcStateLock,
  writeKcStateReading,
  writeResultsPublished,
  writeWorkflowLock,
} from './repositories/eventRepository'
import { readEventRegistrations, writeRegistrationFields } from './repositories/registrationRepository'

/**
 * Event fields the published start list is derived from. The days count: they alone can carry a trial
 * to where its list and its results may show, whatever its stored state (KOE-1525). A change of the
 * teams or of the results is sent by the save that makes it (PutEvent), and every other event change
 * reaches an open reader as the broadcast public event patch and needs no rebuilt list.
 */
const START_LIST_EVENT_FIELDS = [
  'classes',
  'endDate',
  'resultsPublished',
  'startDate',
  'startListPublished',
  'startNumbersPublished',
  'state',
] as const

const affectsPublicStartList = (patch: object) => START_LIST_EVENT_FIELDS.some((field) => field in patch)

/**
 * What changed about an event, for whoever sends it on. The domain decides what happened and who
 * may see it; broadcasting is the handler's job, through `publishEventChange` -- which is what
 * keeps the WebSocket sender, and the AWS SDK behind it, out of the lambdas that only save.
 */
export interface EventChange {
  /** A draft event is the organizer's business alone until it is published. */
  audience: 'admin' | 'public'
  organizerId: string
  patch: Patch<JsonDogEvent> & { eventId: string }
  /**
   * Whether the published start list moved with the change. Only a flag: the list is rebuilt from
   * what is stored, never from the copy the change was computed on, which a concurrent save may
   * already have overtaken (KOE-1516).
   */
  startList?: true
}

const EVENT_CLASS_STATES: EventClassState[] = ['picked', 'invited', 'started', 'ended'] as const
const EVENT_STATES: EventState[] = ['confirmed', ...EVENT_CLASS_STATES] as const

const foundEvent = <T extends JsonDogEvent>(id: string, jsonEvent: T | undefined): T => {
  if (!jsonEvent) {
    throw new LambdaError(404, `Event with id '${id}' was not found`)
  }

  return jsonEvent
}

/**
 * The event for the admin and system readers, a deleted one included. `consistent` reads the row as
 * last written, for a caller about to write back what it folds from it.
 */
export const getEvent = async <T extends JsonDogEvent = JsonDogEvent>(id: string, consistent = false): Promise<T> =>
  foundEvent(id, await readEvent<T>(id, consistent))

/**
 * The event for a caller that is not the organizer's (the public pages and the token links): a
 * deleted event answers the 404 of a missing one (KOE-1586).
 */
export const getLiveEvent = async <T extends JsonDogEvent = JsonDogEvent>(id: string, consistent = false): Promise<T> =>
  foundEvent(id, await readLiveEvent<T>(id, consistent))

export const findEventWithKcId = async (
  kcId: number,
  excludeId?: string
): Promise<Pick<JsonDogEvent, 'id'> | undefined> => {
  const matches = await findEventIdsByKcId(kcId)
  return matches?.find((match) => match.id !== excludeId)
}

export const findEventWithKcGuid = async (
  kcGuid: string,
  excludeId?: string
): Promise<Pick<JsonDogEvent, 'id'> | undefined> => {
  const matches = await findEventIdsByKcGuid(kcGuid)
  return matches?.find((match) => match.id !== excludeId)
}

/**
 * The day after the previous trial of the type closed its entry: the first day a NOME-B SM result
 * qualifies from. The previous trial is the one whose entry closed on a day before this one's, read
 * from the entry end index by day key. Its entry end before any extension counts, and either may still
 * be an instant on a row stored before KOE-1547.
 */
export const findQualificationStartDate = async (
  eventType: string,
  entryEndDate: DayKey | undefined
): Promise<DayKey | undefined> => {
  if (!entryEndDate) return undefined
  const previous = await readLastEntryEndBefore(eventType, entryEndDate)
  const closed = legacyEventDay(previous?.entryOrigEndDate) ?? legacyEventDay(previous?.entryEndDate)
  return closed ? addDays(closed, 1) : undefined
}

export const saveEvent = async (data: JsonDogEvent): Promise<EventChange> => {
  await writeEvent(data)

  const patch = { ...data, eventId: data.id }
  if (data.state === 'draft') {
    return { audience: 'admin', organizerId: data.organizer.id, patch }
  }

  // The publication flags live on the event, so publishing or hiding the list changes what its
  // readers may see without any registration changing (KOE-1358).
  return { audience: 'public', organizerId: data.organizer.id, patch, startList: true }
}

export const patchEvent = async (
  eventId: string,
  existing: JsonDogEvent,
  next: JsonDogEvent
): Promise<{ event: JsonDogEvent; change?: EventChange }> => {
  const { changes, remove, set } = createPatch(next, existing)
  const becomesPublic = existing.state === 'draft' && next.state !== 'draft'
  const staysDraft = existing.state === 'draft' && next.state === 'draft'

  if (!set && !remove) {
    return { event: existing }
  }

  await writeEventFields(eventId, {
    ...(set ? { set } : {}),
    ...(remove ? { remove } : {}),
  })

  const change: EventChange = staysDraft
    ? { audience: 'admin', organizerId: next.organizer.id, patch: { eventId, ...changes } }
    : {
        audience: 'public',
        organizerId: next.organizer.id,
        patch: { eventId, ...(becomesPublic ? next : changes) },
        ...(becomesPublic || affectsPublicStartList(changes) ? { startList: true } : {}),
      }

  return { change, event: await getEvent<JsonDogEvent>(eventId) }
}

/**
 * Map template name to a valid EventClassState
 */
export const getStateFromTemplate = (template: string): EventClassState => {
  if (template === 'invitation') return 'invited'
  if (template === 'picked') return 'picked'

  // Default to 'picked' for any other template
  // This is a fallback that shouldn't happen in normal operation
  return 'picked'
}

export const upgradeClassState = (
  oldState: EventClassState | undefined,
  newState: EventClassState
): EventClassState => {
  if (!oldState) return newState
  const oldIndex = EVENT_CLASS_STATES.indexOf(oldState)
  const newIndex = EVENT_CLASS_STATES.indexOf(newState)

  return oldIndex < newIndex ? newState : oldState
}

export const upgradeEventState = (
  oldState: ConfirmedEventStates | undefined,
  newState: ConfirmedEventStates
): ConfirmedEventStates => {
  if (!oldState) return newState
  const oldIndex = EVENT_STATES.indexOf(oldState)
  const newIndex = EVENT_STATES.indexOf(newState)

  return oldIndex < newIndex ? newState : oldState
}

export const markParticipants = async (
  confirmedEvent: JsonConfirmedEvent,
  state: EventClassState,
  eventClass?: Registration['class']
) => {
  // Sending invitations must not implicitly publish the start list. Keep any
  // publication choice already made by the secretary.
  if (state === 'invited' && confirmedEvent.startListPublished === undefined) {
    confirmedEvent.startListPublished = false
  }

  let allInvited = true
  if (eventClass) {
    for (const c of confirmedEvent.classes) {
      if (c.class === eventClass) {
        c.state = upgradeClassState(c.state, state)
      }
    }
    allInvited = confirmedEvent.classes.filter((c) => c.state === state).length === confirmedEvent.classes.length
  }
  if (allInvited) {
    confirmedEvent.state = upgradeEventState(confirmedEvent.state, state)
  }

  await writeEventFields(confirmedEvent.id, {
    set: {
      classes: confirmedEvent.classes,
      state: confirmedEvent.state,
      ...(state === 'invited' ? { startListPublished: confirmedEvent.startListPublished } : {}),
      updatedAt: new Date().toISOString(),
    },
  })

  return confirmedEvent
}

export const updateRegistrations = async (eventId: string, updatedRegistrations?: JsonRegistration[]) => {
  const confirmedEvent = await getEvent<JsonConfirmedEvent>(eventId)
  if (!confirmedEvent) {
    throw new LambdaError(404, `Event with id "${eventId}" not found`)
  }

  const allRegistrations = updatedRegistrations ?? (await readEventRegistrations(eventId))

  // ignore cancelled or unpaid registrations
  const registrations = allRegistrations?.filter((r) => r.state === 'ready' && !r.cancelled)

  const priorityFilter = (r: JsonRegistration) => hasPriority(confirmedEvent, r)

  let classesChanged = false
  const classes = confirmedEvent.classes || []
  for (const cls of classes) {
    const regsToClass = registrations?.filter((r) => r.class === cls.class)
    const entries = regsToClass?.length
    const members = regsToClass?.filter(priorityFilter).length

    if (entries !== cls.entries || members !== cls.members) {
      cls.entries = entries
      cls.members = members
      classesChanged = true
    }
  }
  const entries = registrations?.length ?? 0
  const members = registrations?.filter(priorityFilter).length ?? 0

  // avoid noop updates
  if (!classesChanged && confirmedEvent.entries === entries && confirmedEvent.members === members) {
    return confirmedEvent
  }

  const updatedAt = new Date().toISOString()

  await writeEventFields(eventId, {
    set: {
      classes,
      entries,
      members,
      updatedAt,
    },
  })

  confirmedEvent.entries = entries
  confirmedEvent.members = members
  confirmedEvent.updatedAt = updatedAt

  // The counts reach open clients through publishEventCounts, which the caller sends.
  return confirmedEvent
}

const EVENT_WORKFLOW_LOCK_DURATION_MS = 90 * 1000

const lockEventWorkflow = async (
  eventId: string,
  field: EventWorkflowLock,
  retries: number,
  conflictMessage: string
): Promise<() => Promise<void>> => {
  const token = randomUUID()
  for (let attempt = 0; ; attempt++) {
    const now = Date.now()
    try {
      await writeWorkflowLock(eventId, field, token, now, now + EVENT_WORKFLOW_LOCK_DURATION_MS)
      break
    } catch (error) {
      if (!isConditionalCheckFailure(error)) throw error
      if (attempt >= retries) throw new LambdaError(409, conflictMessage)
      const delayMs = Math.min(100 * 2 ** attempt, 1000)
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
    }
  }

  return async () => {
    try {
      await clearWorkflowLock(eventId, field, token)
    } catch (error) {
      if (!isConditionalCheckFailure(error)) throw error
    }
  }
}

/**
 * Serializes manual registration-group moves for one event. A move recalculates
 * every affected position, so allowing two snapshots to be persisted at once
 * can otherwise make one move overwrite the other.
 */
export const lockRegistrationGroups = async (eventId: string, retries: number = 0): Promise<() => Promise<void>> => {
  return lockEventWorkflow(
    eventId,
    'registrationGroupsLock',
    retries,
    // Structured so the client can tell "busy, retry" apart from other 409s (KOE-1265).
    JSON.stringify({ error: 'groupsBusy', message: 'Registration groups are being updated. Please retry.' })
  )
}

/** Serializes only payment transitions for one event; group moves never block it. */
export const lockRegistrationPayments = (eventId: string, retries: number = 8) =>
  lockEventWorkflow(
    eventId,
    'registrationPaymentsLock',
    retries,
    'Registration payments are being updated. Please retry.'
  )

export const saveGroup = async (
  { eventId, id, group }: JsonRegistrationGroupInfo,
  previous: JsonRegistrationGroupInfo['group'],
  user: AuditActor,
  reason?: GroupChangeReason,
  cancelReason?: string
) => {
  const registrationKey = { eventId, id }
  const cancelled = group?.key === GROUP_KEY_CANCELLED
  const updatedAt = new Date().toISOString()
  if (cancelled && cancelReason) {
    await writeRegistrationFields(eventId, id, {
      set: {
        cancelled,
        cancelReason,
        group: { ...group }, // https://stackoverflow.com/questions/37006008/typescript-index-signature-is-missing-in-type
        updatedAt,
      },
    })
  } else {
    await writeRegistrationFields(eventId, id, {
      set: {
        cancelled,
        group: { ...group }, // https://stackoverflow.com/questions/37006008/typescript-index-signature-is-missing-in-type
        updatedAt,
      },
      ...(previous?.key === GROUP_KEY_CANCELLED && !cancelled ? { remove: ['cancelReason'] } : {}),
    })
  }
  const groupAudit = groupChangeAudit(previous, group, reason)
  if (groupAudit) await audit({ auditKey: registrationAuditKey(registrationKey), ...groupAudit, ...auditUser(user) })
}

export const fixRegistrationGroups = async <T extends JsonRegistration>(
  items: T[],
  event: FormatOwner,
  user: AuditActor,
  save: boolean = true
): Promise<T[]> => {
  const previousGroups = new Map(items.map((item) => [item, item.group ? { ...item.group } : undefined]))
  normalizeRegistrationGroups(items, event)

  if (!save) return items

  // Each registration's row and audit line is its own; the saves need not wait for one another.
  const moved = items.filter((registration) => {
    const previous = previousGroups.get(registration)
    return registration.group?.key !== previous?.key || registration.group?.number !== previous?.number
  })
  await mapWithConcurrency(moved, REGISTRATION_WRITE_CONCURRENCY, (registration) =>
    saveGroup(registration, previousGroups.get(registration), user, 'automatic')
  )

  return items
}

/** Repairs and persists the ready-registration ordering under the event lock. */
export const repairReadyRegistrationGroups = async (
  eventId: string,
  event: FormatOwner,
  user: AuditActor
): Promise<Patch<JsonRegistration>[]> => {
  const releaseGroupsLock = await lockRegistrationGroups(eventId, 8)
  try {
    const readyRegistrations = await getReadyRegistrationsByEventId(eventId, true)
    const beforeReconciliation = readyRegistrations.map((registration) => ({
      ...registration,
      ...(registration.group ? { group: { ...registration.group } } : {}),
    }))
    const repairedRegistrations = await fixRegistrationGroups(readyRegistrations, event, user)
    return createRegistrationPatches(repairedRegistrations, beforeReconciliation)
  } finally {
    await releaseGroupsLock()
  }
}

/**
 * The trial as a tokenized link may see it (KOE-1258, KOE-1267): what a link's screen heads its sheet
 * with, and nothing else off the event record. One reading for every link family, so a field added to
 * one link's head cannot quietly stay off another's.
 */
export const linkedEventProjection = (confirmedEvent: JsonConfirmedEvent): JsonLinkedEvent => ({
  classes: confirmedEvent.classes,
  endDate: confirmedEvent.endDate,
  eventType: confirmedEvent.eventType,
  id: confirmedEvent.id,
  location: confirmedEvent.location,
  name: confirmedEvent.name,
  names: confirmedEvent.names,
  // The link's screens run by the trial's format (KOE-1718), so they are told the type it follows.
  ...(confirmedEvent.officialFormat ? { officialFormat: confirmedEvent.officialFormat } : {}),
  // The link's class tabs follow the event's class order, which its own classes set (KOE-674).
  ...(confirmedEvent.ownClasses?.length ? { ownClasses: confirmedEvent.ownClasses } : {}),
  // A post link scores the exercises out of the trial's own maximum, in its step (KOE-1736).
  ...(confirmedEvent.exerciseScoring ? { exerciseScoring: confirmedEvent.exerciseScoring } : {}),
  startDate: confirmedEvent.startDate,
})

interface ResultsDayPublish {
  /** The class whose day changes; absent for a classless event. */
  eventClass?: ClassKey
  /** The day, yyyy-MM-dd. Only this day changes (KOE-1510). */
  date: string
  published: boolean
  /**
   * The class's participants, or the classless event's, as the results rule reads them (KOE-1642). Read
   * only for a publish; a hide is not judged and passes none.
   */
  participants: readonly ResultsParticipant[]
}

/** A publish of results refused by the publishing rules, as the panel would have greyed it (KOE-1466). */
const publishBlocked = (
  confirmedEvent: JsonConfirmedEvent,
  { date, eventClass, participants, published }: ResultsDayPublish
) => {
  if (!published) return undefined
  const reason = getResultsBlocker(confirmedEvent, eventClass, participants, date)
  return reason && httpError(422, { error: 'publishBlocked', eventClass, publish: 'results', reason })
}

/**
 * One attempt: judge the publish by the publishing rules, fold the day into the flag as read, and
 * write it on condition that the flag is still as read (see foldedFrom). Answers with the event as
 * written, its flag read off the row.
 */
const writeResultsDay = async (
  confirmedEvent: JsonConfirmedEvent,
  request: ResultsDayPublish,
  updatedAt: string
): Promise<JsonConfirmedEvent> => {
  const blocked = publishBlocked(confirmedEvent, request)
  if (blocked) throw blocked

  const { date, eventClass, published } = request
  const resultsPublished = await writeResultsPublished(
    confirmedEvent.id,
    eventClass,
    confirmedEvent.resultsPublished,
    withResultsDay(confirmedEvent, eventClass, date, published),
    updatedAt
  )
  if (!isResultsPublishedState(resultsPublished)) throw new Error('the written row holds no results flag')
  return { ...confirmedEvent, resultsPublished, updatedAt }
}

/**
 * Publish or hide one day's results on the event record (KOE-1510). The request is a change of one
 * day, and the scope is folded here from the stored day keys, never from a client's copy, which may be
 * older than the row.
 *
 * Several secretaries publish at once, and one can hide two days in quick succession. Where the stored
 * flag already is a class map, only the class's own entry is written, so another class's publish made
 * meanwhile stays; where it is not (a plain flag about to become a map, or a classless event's one
 * scope), the whole flag is. Either write lands only on the flag it was folded from. When another
 * write got there first, the row is read again as last written, the rules are judged and the day
 * folded afresh, and the write is tried again; only after RESULTS_WRITE_ATTEMPTS is it a conflict.
 *
 * `updatedAt` moves with the flag so an incremental fetch carries it, as with the start numbers
 * (KOE-1352). `modifiedAt` stays: publishing is not an edit to the event.
 */
export const setResultsPublishedState = (
  confirmedEvent: JsonConfirmedEvent,
  request: ResultsDayPublish,
  now: Date = new Date()
): Promise<JsonConfirmedEvent> => {
  const updatedAt = now.toISOString()
  return retryOnConditionFailure({
    exhausted: () => httpError(409, { error: 'resultsPublishedChanged' }),
    initial: confirmedEvent,
    maxAttempts: RESULTS_WRITE_ATTEMPTS,
    reread: () => getEvent<JsonConfirmedEvent>(confirmedEvent.id, true),
    work: (current) => writeResultsDay(current, request, updatedAt),
  })
}

/** How long a handed-over state is held against a reading of another state: longer than a request lives. */
const KC_LOCK_WINDOW_MS = 30_000

/**
 * Records what Kennelliitto last said of the trial's state (KOE-1140). A field-level write, never a
 * save of the event, so it cannot overwrite what a secretary saved meanwhile, and `updatedAt` moves so
 * an incremental fetch carries it.
 *
 * Several requests read the state at once, and a slow one must not put back what a faster one has
 * already replaced (a judge's return to 754 after a hand-over to 1253 is the case that matters): the
 * write lands only on a reading no older than the stored one.
 *
 * A handed-over state written less than `KC_LOCK_WINDOW_MS` ago is not replaced by a reading of another
 * state. A hand-over's call to Kennelliitto may still be out for as long as a request lives, and until
 * Kennelliitto has taken it a reading says what it held before: that reading would lift the lock under a
 * hand-over that is about to succeed, and let a second one in. A handed-over state older than the window
 * is replaced like any other, which is how a trial the judge sent back opens again. Answers whether it was
 * written.
 */
export const writeKcState = async (eventId: string, kcState: JsonKcState, updatedAt: string): Promise<boolean> => {
  const freshAfter = new Date(Date.parse(kcState.readAt) - KC_LOCK_WINDOW_MS).toISOString()
  try {
    await writeKcStateReading(eventId, kcState, freshAfter, KC_STATE_HANDED_OVER, updatedAt)
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}

/**
 * Takes the hand-over lock: writes the handed-over state, but only where none is stored already. A stored
 * 1253 is another hand-over's lock (or Kennelliitto's own word that the trial is with the judge), and a
 * lock that is not exclusive could be given back by the one that lost it while the one that won is still
 * at work. A reading newer than this one is not overwritten either. Answers whether the lock was taken.
 */
export const lockKcState = async (eventId: string, locked: JsonKcState, handedOver: number): Promise<boolean> => {
  try {
    await writeKcStateLock(eventId, locked, handedOver)
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}

/**
 * Gives the state back that a hand-over took the lock from, but only while the stored state is still the
 * lock this request wrote (`lockedAt` is its `readAt`). A state another request wrote since, a second
 * hand-over's lock or a reading, is not this request's to overwrite. Answers whether it was given back.
 */
export const releaseKcState = async (
  eventId: string,
  restored: JsonKcState,
  lockedAt: string,
  updatedAt: string
): Promise<boolean> => {
  try {
    await restoreKcState(eventId, restored, lockedAt, updatedAt)
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}

/** Links an event that has none to the trial found for it. A link another save made first stays. */
export const writeKcGuid = async (eventId: string, kcGuid: string, updatedAt: string): Promise<boolean> => {
  try {
    await writeKcGuidLink(eventId, kcGuid, updatedAt)
    return true
  } catch (error) {
    if (isConditionalCheckFailure(error)) return false
    throw error
  }
}
