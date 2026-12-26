import type { DayKey } from '../../types'
import { nanoid } from 'nanoid'
import { addDays, daysBetween, isDayKey } from '../../lib/day'
import {
  getEventSeason,
  groupKeyOf,
  resetCopiedEvent,
  shiftPlacesPerDay,
  shiftStations,
  shiftTeamDays,
} from '../../lib/event'
import { getRegistrationGroupKey, isStarter, withoutSourceEventState } from '../../lib/registration'
import {
  legacyEventDay,
  legacyRegistrationDays,
  rekeyEventDays,
  rekeyRegistrationDays,
  requestDay,
} from '../../lib/storedDays'
import { findQualificationStartDate, saveEvent } from '../lib/event'
import { authorizeEvent } from '../lib/eventAuth'
import { removeEventRuntimeState } from '../lib/eventCopy'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, lambda, response } from '../lib/lambda'
import { removeRegistrationCreationMetadata } from '../lib/registration'
import { readEventRegistrations, writeRegistrations } from '../lib/repositories/registrationRepository'
import { publishEventChange } from '../lib/ws/actions'

const copyEventLambda = lambda('copyEvent', async (event) => {
  const { id, startDate }: { id: string; startDate: unknown } = parseJSONWithFallback(event.body)
  // A day key; a browser loaded before KOE-1547 sends the instant its Finnish day starts at.
  const newStartDay = requestDay(startDate)
  if (!newStartDay) {
    throw httpError(400, { message: 'Bad request: startDate must be a valid date' })
  }

  const { item, user } = await authorizeEvent(event, id)

  const timestamp = new Date().toISOString()

  // The source's days as keys: a row not yet migrated holds them as instants (KOE-1547).
  rekeyEventDays(item, legacyEventDay)
  if (!isDayKey(item.startDate) || !isDayKey(item.endDate)) {
    throw httpError(400, { message: 'Bad request: source event dates must be valid' })
  }

  // The source's live timeline and locks belong to its own run of the trial.
  removeEventRuntimeState(item)
  item.id = nanoid(10)
  item.name = `Kopio - ${item.name ?? ''}`
  resetCopiedEvent(item)
  // The entries keep their ids, so the teams keep their dogs; the run-off was run at the source.
  item.teams?.forEach((team) => {
    delete team.runOffWon
  })
  item.createdAt = timestamp
  item.createdBy = user.name

  // modification info is always updated, and the copy is a new row for the incremental fetch
  item.modifiedAt = timestamp
  item.modifiedBy = user.name
  item.updatedAt = timestamp

  // Whole calendar days: a day key has no time of day for a change of time to move.
  const days = daysBetween(item.startDate, newStartDay)
  // A day the source holds no readable day in (a stored row from before the dates were checked) stays as it is.
  const shift = (day: DayKey) => (isDayKey(day) ? addDays(day, days) : day)
  item.startDate = shift(item.startDate)
  item.season = getEventSeason(item.startDate)
  item.endDate = shift(item.endDate)
  if (item.entryStartDate) item.entryStartDate = shift(item.entryStartDate)
  if (item.entryEndDate) item.entryEndDate = shift(item.entryEndDate)

  item.classes.forEach((c) => {
    if (c.date) c.date = shift(c.date)
  })
  item.dates?.forEach((d) => {
    d.date = shift(d.date)
  })
  // The posts move with their days (KOE-1563).
  if (item.stations) item.stations = shiftStations(item.stations, days)
  // The places per day move with their days (KOE-1543).
  if (item.placesPerDay) item.placesPerDay = shiftPlacesPerDay(item.placesPerDay, days)
  // The days a team competition counts move with their days (KOE-1726).
  if (item.teamCompetition) item.teamCompetition = shiftTeamDays(item.teamCompetition, days)
  // The entries come along, and their eligibility and priority are read by the period before the first
  // save of the event would work it out.
  if (item.eventType === 'NOME-B SM') {
    item.qualificationStartDate = await findQualificationStartDate(item.eventType, item.entryEndDate)
  }

  await publishEventChange(await saveEvent(item))

  const registrations = await readEventRegistrations(id)

  const copies = (registrations ?? []).map((source) => {
    // What was sent, answered and run at the source event stays there; what is paid comes along.
    const reg = withoutSourceEventState(source)
    reg.eventId = item.id
    // These values belong to the source creation attempt and must not be
    // inherited by a registration in the copied event.
    removeRegistrationCreationMetadata(reg)
    rekeyRegistrationDays(reg, legacyRegistrationDays)
    reg.dates.forEach((d) => {
      d.date = shift(d.date)
    })
    if (reg.group?.date) {
      reg.group.date = shift(reg.group.date)
      // Only a start's key names its day, in the trial's time zone as every other writer keys it. A
      // cancelled entry gets the cancelled key even when the source row still carried a participant
      // key, and a reserve entry keeps its own (KOE-1537).
      reg.group.key = isStarter(reg) ? groupKeyOf(reg.group.date, reg.group.time) : getRegistrationGroupKey(reg)
    }
    return reg
  })
  await writeRegistrations(copies)

  return response(200, item, event)
})

export default copyEventLambda
