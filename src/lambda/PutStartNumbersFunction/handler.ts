import type { ClassKey, JsonConfirmedEvent, JsonRegistration, Patch } from '../../types'
import type { StartNumberEntry } from '../lib/startNumbers'
import { startNumbersEnteredAudit, startNumbersPublishedAudit } from '../../lib/audit'
import { isDayKey } from '../../lib/day'
import { formatTypeOf, getStartNumbersDayTimes, isStartNumbersTime } from '../../lib/event'
import { isEventClass, isRunClass } from '../../lib/eventClass'
import { getStartNumbersBlocker } from '../../lib/publishing'
import { getRegistrationClass, groupParticipantsByClass, isScorableRegistration } from '../../lib/registration'
import { audit, eventAuditKey } from '../lib/audit'
import { authorizeWithMemberOf } from '../lib/auth'
import { lockRegistrationGroups } from '../lib/event'
import { getAuthorizedEvent } from '../lib/eventAuth'
import { parseJSONWithFallback } from '../lib/json'
import { getParam, httpError, lambda, response } from '../lib/lambda'
import { readEventRegistrations } from '../lib/repositories/registrationRepository'
import {
  freezeStartNumbers,
  parseStartNumberEntries,
  planStartNumbers,
  setStartNumbersPublishedState,
} from '../lib/startNumbers'
import { publishEventPatch, publishPublicStartList, publishRegistrationPatches } from '../lib/ws/actions'

interface StartNumbersRequest {
  /** Scopes a publish or a batch of numbers to one class; absent for a classless event. */
  eventClass?: string
  /** Flip the class's numbers public or hidden. Publishing is also the freeze. */
  published?: boolean
  /** Narrows a publish or hide to one day (yyyy-MM-dd) of a multi-day class (KOE-1304). */
  date?: string
  /** Narrows it further to the morning or the afternoon of that day (KOE-1430); needs `date`. */
  time?: string
  /** The venue draw's results, written as values rather than as a reordering. */
  numbers?: StartNumberEntry[]
}

/** A class whose numbers may be written (KOE-674): an official class of the event, or an own class it runs. */
const isStartNumbersClass = (event: JsonConfirmedEvent, key: string): boolean =>
  event.ownClasses?.length ? isRunClass(event, key) : isEventClass(event, key)

/**
 * The one endpoint that writes start numbers (KOE-1017, KOE-1218). Publishing freezes each
 * participant's current group into `startGroup` in the same locked request that flips the flag, so
 * the two cannot land in different states; entering drawn numbers writes the same field through the
 * same validations.
 */
const putStartNumbersLambda = lambda('putStartNumbers', async (event) => {
  const { user, memberOf } = await authorizeWithMemberOf(event)

  const eventId = getParam(event, 'eventId')
  const body = parseJSONWithFallback<StartNumbersRequest>(event.body, {})
  const numbers = parseStartNumberEntries(body.numbers)

  if (typeof body.published !== 'boolean' && numbers.length === 0) {
    throw httpError(422, 'nothing to do')
  }
  if (body.date !== undefined && !isDayKey(body.date)) {
    throw httpError(422, 'invalid date')
  }
  const date = body.date
  if (body.time !== undefined && (!isStartNumbersTime(body.time) || !date)) {
    return response(422, 'invalid time', event)
  }
  const time = isStartNumbersTime(body.time) ? body.time : undefined

  const confirmedEvent = await getAuthorizedEvent<JsonConfirmedEvent>(user, memberOf, eventId)
  // A class of the event (KOE-674), scoped to that class; none is the classless trial's whole list. An
  // official class whose day was dropped while it still has entries keeps its numbers; an own class is
  // one the event runs. Any other key is refused, never read as the whole event.
  if (body.eventClass !== undefined && !isStartNumbersClass(confirmedEvent, body.eventClass)) {
    return response(422, 'invalid class', event)
  }
  const eventClass: ClassKey | undefined = body.eventClass

  const releaseGroupsLock = await lockRegistrationGroups(eventId, 8)
  const patches: Patch<JsonRegistration>[] = []
  let publicationChanged = false
  try {
    // As last written: a dog's stored result may follow its number, and is written over the one read here.
    const registrations = await readEventRegistrations(eventId, true)

    // Numbers ride the start list, and wait on everything it does: the same rules the panel greys its
    // buttons by (KOE-1466). Hiding is always allowed.
    if (body.published === true) {
      const participants =
        groupParticipantsByClass(registrations, confirmedEvent)[eventClass ?? formatTypeOf(confirmedEvent)] ?? []
      const reason = getStartNumbersBlocker(confirmedEvent, eventClass, participants)
      if (reason) throw httpError(422, { error: 'publishBlocked', eventClass, publish: 'startNumbers', reason })
    }

    // Checked before the freeze below, so a refused draw publishes nothing either (KOE-1705).
    const writeNumbers = numbers.length
      ? await planStartNumbers(confirmedEvent, registrations, numbers, user.name)
      : undefined

    if (typeof body.published === 'boolean') {
      if (body.published) {
        patches.push(...(await freezeStartNumbers(eventId, registrations, eventClass, user.name, date, time)))
      }
      // The halves the day runs in decide when its published halves add up to the day (KOE-1430).
      const dayTimes = date
        ? getStartNumbersDayTimes(
            registrations.filter(
              (registration) =>
                isScorableRegistration(registration) &&
                (!eventClass || getRegistrationClass(registration, confirmedEvent) === eventClass)
            ),
            date
          )
        : []
      const state = await setStartNumbersPublishedState(confirmedEvent, {
        date,
        dayTimes,
        eventClass,
        published: body.published,
        time,
      })
      confirmedEvent.startNumbersPublished = state.startNumbersPublished
      confirmedEvent.updatedAt = state.updatedAt
      publicationChanged = true
      await audit({
        auditKey: eventAuditKey(confirmedEvent),
        ...startNumbersPublishedAudit(body.published, { date, eventClass, time }),
        user: user.name,
      })
    }

    if (writeNumbers) {
      patches.push(...(await writeNumbers()))
      await audit({
        auditKey: eventAuditKey(confirmedEvent),
        ...startNumbersEnteredAudit(numbers.length, eventClass),
        user: user.name,
      })
    }
  } finally {
    await releaseGroupsLock()
  }

  if (patches.length) await publishRegistrationPatches(eventId, patches, confirmedEvent.organizer.id)
  // The flag lives on the event, so an open start list only learns the numbers are out if the event
  // patch reaches it: the registration patches carry the numbers but say nothing about the notice
  // above them (KOE-1352).
  if (publicationChanged) {
    await publishEventPatch(
      {
        eventId,
        startNumbersPublished: confirmedEvent.startNumbersPublished,
        updatedAt: confirmedEvent.updatedAt,
      },
      confirmedEvent.organizer.id
    )
  }

  if (patches.length || publicationChanged) await publishPublicStartList(eventId)

  return response(200, { event: confirmedEvent, patches }, event)
})

export default putStartNumbersLambda
