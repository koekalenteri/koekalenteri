import type { AuditActor, AuditMessage } from '../../lib/audit'
import type { StartNumbersTime } from '../../lib/event'
import type { ClassKey, JsonConfirmedEvent, JsonRegistration, Patch, StartNumbersDayScope } from '../../types'
import {
  auditUser,
  startNumberMovedAudit,
  startNumberPublishedAudit,
  startNumberReleasedAudit,
  startNumberSavedAudit,
} from '../../lib/audit'
import {
  eventDayKey,
  foldDayScope,
  getClassDays,
  getStartNumbersDayScope,
  getStartNumbersPublishedClassMap,
  scopeKeys,
  startNumbersSlotKey,
  withDayKey,
} from '../../lib/event'
import { isScorableRegistration, REGISTRATION_WRITE_CONCURRENCY } from '../../lib/registration'
import { isObject, mapWithConcurrency } from '../../lib/utils'
import { audit, registrationAuditKey } from './audit'
import { planMovedResults } from './eventResults'
import { httpError, LambdaError } from './lambda'
import { writeEventFields } from './repositories/eventRepository'
import { removeRegistrationField, updateRegistrationField } from './repositories/registrationRepository'

/** One number as the secretary enters it — the on-site draw's result, not a reordering request. */
export interface StartNumberEntry {
  id: string
  startNumber: number
}

const isStartNumberEntry = (value: unknown): value is StartNumberEntry =>
  isObject(value) && typeof value.id === 'string' && typeof value.startNumber === 'number'

/**
 * The entries of a request body, whatever the body turned out to be, refused here when one cannot be
 * written: a number that is not an integer from 1 up, and a dog given more than one (KOE-1616). Both
 * endpoints read the body before they take the lock, and the event secretary's freezes a publish asked
 * in the same request before it writes the numbers, so a refusal any later would come after a write.
 * Every dog must be on the event (404) and, on a class link, in the class, so entries that pass are
 * never more than the dogs there are.
 */
export const parseStartNumberEntries = (numbers: unknown): StartNumberEntry[] => {
  const entries = Array.isArray(numbers) ? numbers.filter(isStartNumberEntry) : []
  const ids = new Set<string>()
  for (const entry of entries) {
    if (!Number.isInteger(entry.startNumber) || entry.startNumber < 1) {
      throw new LambdaError(422, `Invalid start number '${entry.startNumber}'`)
    }
    if (ids.has(entry.id)) {
      throw httpError(422, {
        error: 'startNumberEntryRepeated',
        id: entry.id,
        message: `Registration '${entry.id}' is numbered twice`,
      })
    }
    ids.add(entry.id)
  }
  return entries
}

/** ` (ALO)` after a message about one class, nothing after one about the whole event. */
const classSuffix = (eventClass?: ClassKey) => (eventClass ? ` (${eventClass})` : '')

/** The day a placement falls on, in the event's time zone: the key the published-days list holds. */
const placementDay = eventDayKey

const inScope = (registration: JsonRegistration, eventClass?: ClassKey, date?: string, time?: StartNumbersTime) =>
  (!eventClass || registration.class === eventClass) &&
  (!date || (!!registration.group?.date && placementDay(registration.group.date) === date)) &&
  (!time || registration.group?.time === time)

/**
 * The dog's own trail says what its number is (KOE-1355). The event trail records the publish as one
 * line for the whole class, which does not answer the secretary's question about one dog: the work
 * list shows number 13, and the trail has to say where that came from and when it went public.
 */
const auditStartNumber = (registration: JsonRegistration, message: AuditMessage, user: AuditActor) =>
  audit({ auditKey: registrationAuditKey(registration), ...message, ...auditUser(user) })

/**
 * Freeze the published order: each scorable participant's current group becomes its `startGroup`.
 *
 * Publishing is the moment the number turns from a derived ordinal into the dog's own (KOE-1017), so
 * the snapshot is written here — only where none exists yet — and nowhere automatic afterwards. The whole placement is copied,
 * not the bare number: a later cancellation drops the group's date and time, and the public POISSA
 * row still has to land under the right day.
 *
 * A `date` (yyyy-MM-dd) narrows the freeze to that day of the class (KOE-1304): a multi-day class
 * draws each morning, and publishing Friday must leave Saturday's working order alone. A `time`
 * narrows it further to the morning or the afternoon of that day (KOE-1430), for a trial that draws
 * the afternoon only once the morning is under way: the morning's dogs are complete and go out, and
 * the afternoon's undrawn numbers are not gaps in it.
 */
export const freezeStartNumbers = async (
  eventId: string,
  registrations: JsonRegistration[],
  eventClass: ClassKey | undefined,
  user: string,
  date?: string,
  time?: StartNumbersTime
): Promise<Patch<JsonRegistration>[]> => {
  const scoped = registrations.filter(
    (registration) =>
      isScorableRegistration(registration) &&
      Boolean(registration.group?.date) &&
      inScope(registration, eventClass, date, time)
  )

  // A partly entered draw must not be published: the gaps would freeze to working-order numbers, and
  // a working number can collide with a drawn one (KOE-1218). A number belongs to one dog in the
  // whole trial, every class and every day (KOE-1303), so once any number has been entered, nothing
  // freezes from the working order any more — an undrawn day or class waits for its own draw, and a
  // multi-day class publishes one day at a time (KOE-1304). An event whose draw was never entered
  // has no entered number anywhere and freezes its working order as before.
  const entered = registrations.some((registration) => isScorableRegistration(registration) && registration.startGroup)
  const gaps = scoped.filter((registration) => !registration.startGroup).length
  if (entered && gaps > 0) {
    // Structured so the client can tell "finish the draw first" apart from other 422s (KOE-1218).
    throw httpError(422, {
      count: gaps,
      error: 'startNumbersIncomplete',
      ...(eventClass ? { eventClass } : {}),
      message: `Start numbers are missing for ${gaps} dogs${classSuffix(eventClass)}`,
    })
  }

  const patches = await mapWithConcurrency(scoped, REGISTRATION_WRITE_CONCURRENCY, (registration) =>
    publishStartNumber(eventId, registration, user)
  )
  return patches.filter((patch) => patch !== undefined)
}

/**
 * An existing snapshot is already the dog's own number — the venue's entered draw (KOE-1218) or an
 * earlier publish. Freezing over it would replace the drawn numbers with the working order in the
 * same request that makes them public, so publishing only fills the gaps. The number still goes
 * public here, so the dog's trail records the publish either way (KOE-1355).
 */
const publishStartNumber = async (
  eventId: string,
  registration: JsonRegistration,
  user: string
): Promise<Patch<JsonRegistration> | undefined> => {
  if (!registration.group?.date) return undefined

  const startGroup = registration.startGroup ?? { ...registration.group }
  let patch: Patch<JsonRegistration> | undefined
  if (!registration.startGroup) {
    await updateRegistrationField(eventId, registration.id, 'startGroup', startGroup)
    patch = { id: registration.id, startGroup }
  }

  await auditStartNumber(registration, startNumberPublishedAudit(startGroup.number), { name: user })
  return patch
}

/**
 * Take the dog's drawn number away, and say so in its own trail. Releasing is a REMOVE: DynamoDB
 * refuses `SET startGroup = :undefined`, and `null` in the patch is what tells the clients'
 * patchMerge to delete the field rather than skip it.
 *
 * Three roads lead here. A dog moved back to the reserve list releases its number on the move
 * (KOE-1428): it will not start under it, and a number held by a dog off the list was unusable by
 * anyone and, on the reserve list, looked like the dog's still. A dog that comes to a day (KOE-1705) or
 * to a class (KOE-1781) where its class has no numbers on its day yet releases it too, and gets one in
 * that draw. And a dog no longer running releases its number when the secretary hands it to another dog.
 * A cancellation alone releases nothing: the number stays for the POISSA row, until it is handed over or
 * the cancelled dog's class changes to one without numbers on that day.
 */
const releaseStartNumber = async (
  eventId: string,
  registration: JsonRegistration,
  number: number,
  user: AuditActor
): Promise<Patch<JsonRegistration>> => {
  await removeRegistrationField(eventId, registration.id, 'startGroup')
  await auditStartNumber(registration, startNumberReleasedAudit(number), user)
  return { id: registration.id, startGroup: null }
}

/**
 * Saves what a move or a change of class decided of the dog's number (`moveStartGroups`): released, or
 * taken along to another day or half of a day. Answers whether there was anything to save. Written before
 * the move itself: a save stopped between the two is finished by making the move again, which a dog
 * already in its new place would not be.
 */
export const settleStartNumber = async (
  before: JsonRegistration | undefined,
  after: JsonRegistration,
  user: AuditActor
): Promise<boolean> => {
  if (!before?.startGroup) return false

  const { startGroup } = after
  if (!startGroup) {
    await releaseStartNumber(after.eventId, after, before.startGroup.number, user)
    return true
  }
  if (startGroup.key === before.startGroup.key) return false

  await updateRegistrationField(after.eventId, after.id, 'startGroup', startGroup)
  await auditStartNumber(after, startNumberMovedAudit(startGroup.number, startGroup), user)
  return true
}

/**
 * A refused number, in a shape the entry form can say something useful about. The screen that hits
 * this is often a class secretary's link, which shows one class of one day: the dog holding the
 * number can be in another class entirely, and then "check the numbers and try again" points at a
 * sheet where nothing is wrong (KOE-1267). The number, and the class that holds it, are what turns
 * that into something the reader can act on.
 */
const refusedNumber = (error: string, number: number, reason: string, eventClass?: string) =>
  httpError(422, {
    error,
    ...(eventClass ? { eventClass } : {}),
    message: `Start number ${number} ${reason}`,
    number,
  })

/**
 * The numbers the venue drew, as `parseStartNumberEntries` read them: an integer from 1 up for each dog
 * once. Validated here rather than only on the form: unique in the whole trial, every class, every day
 * (KOE-1303). The duplicate the server refuses is the one two phones would otherwise both claim. A dog's
 * number may decide its running order, so its stored result follows the number (`planMovedResults`,
 * KOE-1705).
 *
 * Everything is checked before anything is written, so a refused draw leaves the numbers as they were
 * instead of half-entered. Answers the writes, which answer one patch for each dog written. The
 * registrations must be read as last written, since the results are written over the ones read.
 */
export const planStartNumbers = async (
  event: JsonConfirmedEvent,
  registrations: JsonRegistration[],
  entries: StartNumberEntry[],
  user: string
): Promise<() => Promise<Patch<JsonRegistration>[]>> => {
  const byId = new Map(registrations.map((registration) => [registration.id, registration]))

  for (const entry of entries) {
    if (!byId.has(entry.id)) throw new LambdaError(404, `Registration '${entry.id}' not found`)
  }

  const requested = new Map(entries.map((entry) => [entry.id, entry.startNumber]))
  const numbered: JsonRegistration[] = []
  const writes: Array<() => Promise<Patch<JsonRegistration>>> = []
  for (const entry of entries) {
    const registration = byId.get(entry.id)
    if (!registration) continue
    const placement = registration.startGroup ?? registration.group
    if (!placement?.date) {
      throw new LambdaError(422, `Registration '${entry.id}' has no start slot to number`)
    }

    for (const holder of yieldingHolders(entry, registrations, requested)) {
      writes.push(() => releaseStartNumber(event.id, holder, entry.startNumber, { name: user }))
    }

    const startGroup = { ...placement, number: entry.startNumber }
    numbered.push({ ...registration, startGroup })
    writes.push(() => writeStartNumber(event.id, registration, startGroup, user))
  }

  const writeResults = await planMovedResults({ after: numbered, before: registrations, event, userName: user })

  return async () => {
    const results = new Map((await writeResults()).map((patch) => [patch.id, patch]))
    const patches = await mapWithConcurrency(writes, REGISTRATION_WRITE_CONCURRENCY, (write) => write())
    // One patch a dog: the open pages apply the last one of each.
    return patches.map((patch) => ({ ...results.get(patch.id), ...patch }))
  }
}

/**
 * The dogs that give up the number an entry asks for, or the refusal when one of them may not.
 *
 * A holder that is no longer running yields its slot: this is how the secretary fills a vacated
 * place, and yielding it removes the POISSA row from the public list "kunnolla", as KOE-1218 asks.
 * A dog moved back to the reserve list releases its number on the move itself (KOE-1428); one
 * demoted before that was so still holds one, and yields it here the same.
 */
const yieldingHolders = (
  entry: StartNumberEntry,
  registrations: JsonRegistration[],
  requested: Map<string, number>
): JsonRegistration[] => {
  const yielding: JsonRegistration[] = []
  for (const other of registrations) {
    if (other.id === entry.id) continue

    const otherNumber = requested.get(other.id) ?? other.startGroup?.number
    if (otherNumber !== entry.startNumber) continue

    // Two dogs asked for the same number in one draw: a form bug or two phones colliding.
    if (requested.has(other.id)) {
      throw refusedNumber('startNumberAssignedTwice', entry.startNumber, `assigned twice`)
    }

    if (!isScorableRegistration(other)) {
      yielding.push(other)
      continue
    }

    // The holder's class says where to look; a classless trial has only the one list to look in.
    throw refusedNumber('startNumberTaken', entry.startNumber, `is already taken`, other.class ?? undefined)
  }
  return yielding
}

const writeStartNumber = async (
  eventId: string,
  registration: JsonRegistration,
  startGroup: NonNullable<JsonRegistration['startGroup']>,
  user: string
): Promise<Patch<JsonRegistration>> => {
  await updateRegistrationField(eventId, registration.id, 'startGroup', startGroup)

  // The previous number is part of the answer: a corrected entry reads as the correction it is,
  // not as a number that has always been the dog's (KOE-1355).
  await auditStartNumber(registration, startNumberSavedAudit(startGroup.number, registration.startGroup?.number), {
    name: user,
  })
  return { id: registration.id, startGroup }
}

const isHalfOf = (date: string) => (key: string) => key.startsWith(`${date}/`)

/**
 * One slot's publish or hide, folded into the class's scope (KOE-1304, KOE-1430): the list grows and
 * shrinks, a day whose every half is out collapses to the bare day, the scope collapses to `true`
 * when it covers every day the class runs, and empties to `false`.
 *
 * `dayTimes` are the halves the day runs in, so hiding one half of a published day leaves the other
 * half out, and publishing the last half makes the day whole.
 */
const withSlot = (
  scope: StartNumbersDayScope,
  days: string[],
  dayTimes: StartNumbersTime[],
  date: string,
  time: StartNumbersTime | undefined,
  published: boolean
): StartNumbersDayScope => {
  const current = scopeKeys(scope, days)
  const half = isHalfOf(date)
  const slot = startNumbersSlotKey(date, time)

  let next: string[]
  if (!time) {
    // The whole day: its halves have nothing to add or keep.
    next = withDayKey(
      current.filter((key) => !half(key)),
      date,
      published
    )
  } else if (published) {
    next = current.includes(date) ? current : [...current, slot]
  } else if (current.includes(date)) {
    // Hiding one half of a whole day: the other halves stay out on their own.
    next = [
      ...current.filter((key) => key !== date),
      ...dayTimes.filter((other) => other !== time).map((other) => startNumbersSlotKey(date, other)),
    ]
  } else {
    next = current.filter((key) => key !== slot)
  }

  const halves = dayTimes.map((other) => startNumbersSlotKey(date, other))
  if (halves.length > 0 && !next.includes(date) && halves.every((key) => next.includes(key))) {
    next = [...next.filter((key) => !half(key)), date]
  }
  return foldDayScope(next, days)
}

interface StartNumbersPublishScope {
  /** The class whose numbers change state; absent for a classless event. */
  eventClass?: ClassKey
  published: boolean
  /** One day (yyyy-MM-dd) of the class; absent for the whole class (KOE-1304). */
  date?: string
  /** One half of that day (KOE-1430); needs `date`. */
  time?: StartNumbersTime
  /** The halves that day runs in, so a day out by halves can become whole — and be split again. */
  dayTimes?: StartNumbersTime[]
}

/**
 * Flip the published flag for the class (or the whole classless event) on the event record. With a
 * `date` (yyyy-MM-dd) only that day's numbers change state; with a `time` too, only that half's.
 *
 * `updatedAt` moves with the flag so an incremental fetch carries it: a browser that already holds
 * the event reads nothing older, and without this it kept showing the numbers as unconfirmed after
 * they went out (KOE-1352). `modifiedAt` stays — publishing is not an edit to the event.
 */
export const setStartNumbersPublishedState = async (
  confirmedEvent: JsonConfirmedEvent,
  { dayTimes = [], date, eventClass, published, time }: StartNumbersPublishScope,
  now: Date = new Date()
): Promise<Pick<JsonConfirmedEvent, 'startNumbersPublished' | 'updatedAt'>> => {
  const scope: StartNumbersDayScope = date
    ? withSlot(
        getStartNumbersDayScope(confirmedEvent, eventClass),
        getClassDays(confirmedEvent, eventClass),
        dayTimes,
        date,
        time,
        published
      )
    : published
  const startNumbersPublished = eventClass
    ? { ...getStartNumbersPublishedClassMap(confirmedEvent), [eventClass]: scope }
    : scope

  const updatedAt = now.toISOString()
  await writeEventFields(confirmedEvent.id, { set: { startNumbersPublished, updatedAt } })

  return { startNumbersPublished, updatedAt }
}
