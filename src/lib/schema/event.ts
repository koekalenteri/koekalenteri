import { check, integer, literal, maxValue, minValue, nonEmpty, optional, pipe, record, union } from 'valibot'
import { LANGUAGES, OFFICIAL_FORMATS } from '../../types'
import { isDayKey } from '../day'
import { MAX_DOGS_AT_ONCE } from '../liveFormat'
import { arrayOf, bool, maybe, num, objectOf, oneOf, str } from './common'

const cost = union([num, objectOf({})], 'must be a number or an object')

const count = pipe(num, integer('must be an integer'), minValue(1, 'must be at least 1'))
/** An exercise whole or in two parts (KOE-1665). */
const parts = union([literal(1), literal(2)], 'must be 1 or 2')

/** A calendar day as a key, `yyyy-MM-dd` (`isDayKey`). */
const dayKey = pipe(
  str,
  check((value) => isDayKey(value), 'must be a day as yyyy-MM-dd')
)

/** A day as a list of published ones holds it: the day's key, or its half (`startNumbersSlotKey`). */
const publishedDay = pipe(
  str,
  check((value) => isDayKey(value.replace(/\/(?:ap|ip)$/, '')), 'must be a day as yyyy-MM-dd')
)

const publishedDays = union([bool, arrayOf(publishedDay)], 'must be a boolean or an array of days')

/** Which days' results or start numbers are out: every day, none or the listed ones, of the event or by class. */
const publishedScope = union(
  [bool, arrayOf(publishedDay), record(str, maybe(publishedDays))],
  'must be a boolean, an array of days or an object of them'
)

/** A post's day and its own layout; the rest of a post is the posts page's to shape. */
const station = objectOf({ date: maybe(dayKey), parts: optional(parts) })

/** A walk-up, at most what the posts page offers. */
const dogsAtOnce = pipe(count, maxValue(MAX_DOGS_AT_ONCE, `must be at most ${MAX_DOGS_AT_ONCE}`))

/** One exercise of a group's running order (KOE-1665). */
const exercise = objectOf({
  dogsAtOnce: optional(dogsAtOnce),
  parts: optional(parts),
  stationId: str,
})

/**
 * A group with its running order. Whether its range is whole, what its exercises name and whether two
 * groups share a number is checked against the merged event (`rotationShapeErrors`). A `posts` key of
 * a group stored in dev before the running order is not refused here: the object is loose.
 */
const rotationGroup = objectOf({
  class: str,
  exercises: arrayOf(exercise),
  firstNumber: optional(count),
  lastNumber: optional(count),
})

/**
 * A team of a team competition (KOE-1714). That a dog is in one team only, that a team has a letter for
 * every dog and that its series is one of the competition's (KOE-1720) is checked on the merged event
 * (`teamErrors`), and whether a dog joining it may (`isTeamCandidate`, KOE-1725). A run-off mark is read only while the team is tied for first in its series
 * (`teamStandings`, KOE-1717), so no other check is made of it.
 */
const team = objectOf({
  name: optional(str),
  /** The first team of its club or kennel (KOE-1722), drawn first. */
  primary: optional(literal(true)),
  registrationIds: arrayOf(str),
  runOffWon: optional(bool),
  seriesId: optional(str),
})

/**
 * A series of a team competition (KOE-1720): its name is text in any of the languages, each optional.
 * That its id is its own and that it has a Finnish name is `teamCompetitionErrors`'.
 */
const teamSeries = objectOf({
  id: pipe(str, nonEmpty('must not be empty')),
  name: objectOf(Object.fromEntries(LANGUAGES.map((language) => [language, optional(str)]))),
})

/**
 * The settings of a team competition (KOE-1720). Each field may arrive as null, which a PATCH reads as
 * removing that one setting (`patchMerge`). The counted days are days; whether the trial still has
 * them is not refused, since a day the trial no longer has is left out of them (KOE-1726).
 */
const teamCompetition = objectOf({
  askAtEntry: maybe(bool),
  days: maybe(arrayOf(dayKey)),
  litters: maybe(bool),
  series: maybe(arrayOf(teamSeries)),
})

/**
 * An unofficial event's own class (KOE-674): its code and its name in any of the languages. What a code
 * may be, and which names it needs, is checked on the merged event (`ownClassErrors`).
 */
const ownClass = objectOf({
  code: str,
  name: objectOf(Object.fromEntries(LANGUAGES.map((language) => [language, optional(str)]))),
})

/**
 * The shape of an event body on the wire, read the same partial, non-stripping way as
 * `registrationBodySchema`: one endpoint serves create, update and PATCH, so every field is optional.
 *
 * The semantic checks are made where the stored event is known: that the caller may touch this
 * organizer's events in `PutEventFunction`, and what the save may not do, such as a deletion that is not
 * allowed, in `saveEventRequest`. This says only that a field the client did send is the kind of thing
 * it claims to be. A day is a day key, in the day fields `rekeyEventDays` walks (KOE-1587); the days
 * that key `placesPerDay` are not checked.
 */
export const eventBodySchema = objectOf({
  classes: maybe(arrayOf(objectOf({ class: maybe(str), date: maybe(dayKey) }))),
  contactInfo: maybe(objectOf({})),
  cost: maybe(cost),
  costMember: maybe(cost),
  dates: maybe(arrayOf(objectOf({ date: maybe(dayKey), time: maybe(oneOf(['ap', 'ip', 'kp'])) }))),
  deletedAt: maybe(str),
  description: maybe(str),
  endDate: maybe(dayKey),
  entries: maybe(num),
  entryEndDate: maybe(dayKey),
  entryOrigEndDate: maybe(dayKey),
  entryStartDate: maybe(dayKey),
  eventType: maybe(str),
  /** An exercise's maximum and half points (KOE-1736); who may set them is `exerciseScoringErrors`'. */
  exerciseScoring: maybe(objectOf({ halfPoints: maybe(bool), maxPoints: maybe(num) })),
  headquarters: maybe(objectOf({})),
  id: maybe(str),
  judges: maybe(arrayOf(objectOf({ id: maybe(num), name: maybe(str) }))),
  kcEvent: maybe(objectOf({ endDate: maybe(dayKey), startDate: maybe(dayKey) })),
  /** Cleared by sending an explicit null, like kcId (KOE-1534). */
  kcGuid: maybe(str),
  /** Cleared by sending an explicit null, which the save reads as "no Kennel Club id". */
  kcId: maybe(num),
  location: maybe(str),
  members: maybe(num),
  mockTrial: maybe(bool),
  modifiedAt: maybe(str),
  name: maybe(str),
  official: maybe(objectOf({})),
  /** One of the four official types, or an explicit null that stops following one (KOE-1718). */
  officialFormat: maybe(oneOf(OFFICIAL_FORMATS)),
  organizer: maybe(objectOf({ id: maybe(str), name: maybe(str) })),
  ownClasses: maybe(arrayOf(ownClass)),
  paymentTime: maybe(oneOf(['registration', 'confirmation'])),
  places: maybe(num),
  placesPerDay: maybe(objectOf({})),
  priority: maybe(arrayOf(str)),
  qualificationStartDate: maybe(dayKey),
  restrictions: maybe(arrayOf(str)),
  resultsPublished: maybe(publishedScope),
  retrieveType: maybe(oneOf(['game', 'dummies'])),
  rotations: maybe(arrayOf(rotationGroup)),
  secretary: maybe(objectOf({})),
  startDate: maybe(dayKey),
  startNumbersPublished: maybe(publishedScope),
  state: maybe(
    oneOf(['draft', 'tentative', 'cancelled', 'confirmed', 'picked', 'invited', 'started', 'ended', 'completed'])
  ),
  stations: maybe(arrayOf(station)),
  teamCompetition: maybe(teamCompetition),
  teams: maybe(arrayOf(team)),
})
