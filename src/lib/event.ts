import type { TFunction } from 'i18next'
import type {
  ClassKey,
  ClassOrNone,
  ConfirmedEvent,
  ConfirmedEventStates,
  DayKey,
  DeepPartial,
  DogEvent,
  EventClass,
  EventClassState,
  EventState,
  JsonDogEvent,
  JsonPublicDogEvent,
  Language,
  OwnClass,
  Patch,
  PublicDogEvent,
  RegistrationClass,
  RegistrationDate,
  RegistrationTime,
  ResultsDayScope,
  ResultsPublishedState,
  SanitizedJsonPublicDogEvent,
  SanitizedPublicConfirmedDogEvent,
  SanitizedPublicDogEvent,
  StartNumbersDayScope,
  TeamCompetition,
} from '../types'
import { LANGUAGES } from '../types'
import {
  addDays,
  calendarDayOf,
  dayOf,
  dayOfWeek,
  dayParts,
  dayStart,
  daysBetween,
  eachDay,
  hasCalendarDay,
  isDayKey,
  isInstantString,
  monthKeyOf,
  TIME_ZONE,
} from './day'
import { isLiveNow, isStoredStationTurn, toPublicStationTurn } from './stationTurns'
import { isConfirmedEvent } from './typeGuards'
import { isObject, unique } from './utils'

export const isValidForEntry = (state?: EventState) => !['draft', 'tentative', 'cancelled'].includes(state ?? '')

/** A day as stored (a yyyy-MM-dd key or an ISO instant), or as the typed boundary hands an instant over (a Date). */
type StoredDay = Date | string

/** A stored day, or not known. */
type DayInput = StoredDay | undefined

/**
 * What the entry and progress questions read of an event: its days in any form a reader may hold them
 * (a stored key, an instant on a row stored before KOE-1547, the browser's Date), and its state.
 */
export type EventVitals = {
  startDate?: StoredDay
  endDate?: StoredDay
  entryStartDate?: StoredDay
  entryEndDate?: StoredDay
  state?: EventState
}

/**
 * The Finnish day of a stored date. A day key passes through unchanged: parsed, it would be read as
 * midnight where the browser is, which east of Finland falls on the day before (KOE-1510). An instant,
 * as a Date or the ISO string the stored form is, is read in the trial's zone, and a stamp without a
 * zone as the day it names, as every reader of a stored day reads them (`calendarDayOf`). The one
 * bridge for the `Date | string` fields until they are typed as days (KOE-1544).
 */
export const eventDayKey = (date: Date | string): DayKey => {
  if (isDayKey(date)) return date
  return (typeof date === 'string' && calendarDayOf(date, TIME_ZONE)) || dayOf(toInstant(date), TIME_ZONE)
}

/** A stored instant as a Date: the ISO string the stored form is, or the Date the client's typed boundary made of it. */
const toInstant = (date: Date | string): Date => (typeof date === 'string' ? new Date(date) : date)

/**
 * The Finnish day of a stored date that may be missing or unreadable: undefined for no date and for
 * one that reads as neither a day nor an instant. The listings and the vitals read rows as they are,
 * and a bad or absent date must not turn a read into a 500.
 */
export const storedDayKey = (date: DayInput): DayKey | undefined => {
  if (!date) return undefined
  // The day the instant falls on, and a stamp without a zone the day it names, as every display
  // reader of a stored day reads it (`eventDayKey`, the group keys, the wire): a string goes through
  // the one reader, `calendarDayOf`, never the host's zone. A day a row not yet migrated holds an hour
  // off shows as the day before or after until its migration, which runs right after the deploy,
  // writes the day it was stored for (`storedEventDayOf`, as every decode to a key reads it).
  if (typeof date === 'string') return calendarDayOf(date, TIME_ZONE)
  return hasCalendarDay(date, TIME_ZONE) ? dayOf(date, TIME_ZONE) : undefined
}

/**
 * Whether a request's date is an ISO instant with an explicit zone, or a day key, with a calendar day:
 * what PutEvent, CopyEvent and the Kennel Club search accept, and answer 400 to anything else.
 */
export const isEventDateString = (value: unknown): value is string =>
  (isInstantString(value) || isDayKey(value)) && hasCalendarDay(new Date(value), TIME_ZONE)

/** The Finnish year of a stored date; undefined without a calendar day. */
export const storedYear = (date: DayInput): number | undefined => {
  const day = storedDayKey(date)
  return day ? dayParts(day).year : undefined
}

/** The Finnish month of a stored date as `yyyy-MM`, the key the statistics bucket by; undefined without a day. */
export const storedMonthKey = (date: DayInput): string | undefined => {
  const day = storedDayKey(date)
  return day ? monthKeyOf(day) : undefined
}

/**
 * A span of Finnish days as keys, `2026-06-28 - 2026-06-29`, or one key for a one-day span, as the
 * Kennel Club lookup shows a trial's days; '' without a start day, and an end without a day is the start.
 */
export const finnishDaySpan = (start?: DayKey, end?: DayKey): string => {
  const first = storedDayKey(start)
  if (!first) return ''
  const last = storedDayKey(end) ?? first
  return first === last ? first : `${first} - ${last}`
}

/** Whether a stored date passes `test` as its Finnish day; a missing or unreadable date passes nothing. */
const dayPasses = (date: DayInput, test: (day: DayKey) => boolean): boolean => {
  const day = storedDayKey(date)
  return day !== undefined && test(day)
}

/** The Finnish day `now` falls on: what every "has it started yet" question compares against. */
const today = (now: Date) => dayOf(now, TIME_ZONE)

export type EventDateSortKey = { id: string; startDate?: Date | string; endDate?: Date | string }

/** A day as it sorts: its key, or '' (first) for none. */
const sortDay = (date: DayInput) => storedDayKey(date) ?? ''

/**
 * The calendar's order: start day, then end day, with the id as a stable tiebreaker. Days compare as
 * keys, so a stored key and the instant of the same Finnish day sort as one (KOE-1547).
 */
export const compareEventsByDate = (a: EventDateSortKey, b: EventDateSortKey): number => {
  const aStart = sortDay(a.startDate)
  const bStart = sortDay(b.startDate)
  if (aStart !== bStart) return aStart.localeCompare(bStart)

  const aEnd = sortDay(a.endDate)
  const bEnd = sortDay(b.endDate)
  if (aEnd !== bEnd) return aEnd.localeCompare(bEnd)

  return a.id.localeCompare(b.id)
}

/** The languages an event's texts can be translated into (KOE-1263): every app language but Finnish. */
export const EVENT_TRANSLATION_LANGUAGES = LANGUAGES.filter((language) => language !== 'fi')

/**
 * The event name as it should read in the given language (KOE-1263). Finnish is the canonical name
 * every event has; the `names` map carries the translations and falls back to it, like the cost
 * descriptions do.
 */
export const localizedEventName = (
  event: Pick<PublicDogEvent | JsonPublicDogEvent, 'name' | 'names'>,
  language: Language
): string => event.names?.[language] || event.name

/** The additional info in the given language (KOE-1263), with the same Finnish fallback as the name. */
export const localizedEventDescription = (
  event: Pick<PublicDogEvent | JsonPublicDogEvent, 'description' | 'descriptions'>,
  language: Language
): string => event.descriptions?.[language] || event.description

export type EventSubtitleFields = Pick<
  PublicDogEvent,
  'endDate' | 'eventType' | 'location' | 'name' | 'names' | 'startDate'
>

/**
 * The line that says which trial a sheet belongs to: when it runs, what and where it is, and its
 * name. It reads the same on the tokenized links' screens (KOE-1258, KOE-1267), which have no
 * navigation to say it otherwise, and in the head of a secretary's entry screens (KOE-1699).
 */
export const eventSubtitle = (event: EventSubtitleFields, language: Language, t: TFunction): string =>
  [
    t('dateFormat.datespan', { end: event.endDate, start: event.startDate }),
    event.eventType,
    event.location,
    localizedEventName(event, language),
  ]
    .filter(Boolean)
    .join(' ')

export const isEntryUpcoming = ({ entryStartDate, state }: EventVitals, now = new Date()) =>
  dayPasses(entryStartDate, (day) => day > today(now)) && (isValidForEntry(state) || state === 'tentative')

// The vitals compare Finnish days: a day has started once today is it or later, and is over once
// today is after it, whatever the hour and wherever the browser is.

export const hasEntryStarted = ({ entryStartDate }: EventVitals, now = new Date()) =>
  dayPasses(entryStartDate, (day) => day <= today(now))

export const hasEntryEnded = ({ entryEndDate }: EventVitals, now = new Date()) =>
  dayPasses(entryEndDate, (day) => day < today(now))

export const isEntryOpen = ({ entryStartDate, entryEndDate, state }: EventVitals, now = new Date()) =>
  dayPasses(entryStartDate, (day) => day <= today(now)) &&
  dayPasses(entryEndDate, (day) => day >= today(now)) &&
  isValidForEntry(state)

/** The entry is in its last week: the seventh Finnish day before the closing day has begun. */
export const isEntryClosing = (event: EventVitals, now = new Date()) =>
  isEntryOpen(event, now) &&
  dayPasses(event.entryEndDate, (day) => addDays(day, -7) <= today(now)) &&
  isValidForEntry(event.state)

export const isEntryClosed = ({ startDate, entryEndDate }: EventVitals, now = new Date()) =>
  dayPasses(entryEndDate, (day) => day < today(now)) && dayPasses(startDate, (day) => day > today(now))

export const isEventOngoing = ({ startDate, endDate, state }: EventVitals, now = new Date()) =>
  dayPasses(startDate, (day) => day <= today(now)) &&
  dayPasses(endDate, (day) => day >= today(now)) &&
  isValidForEntry(state) &&
  state !== 'confirmed'

export const isEventOver = ({ endDate }: EventVitals, now = new Date()) => dayPasses(endDate, (day) => day < today(now))

/** Days after the trial's last day on which a payment may still be started (KOE-1589). */
export const PAYMENT_DAYS_AFTER_TRIAL = 7

/**
 * Whether a payment may still be started: through the {@link PAYMENT_DAYS_AFTER_TRIAL}th Finnish day
 * after the trial's last day, whatever state its classes are in. Editing, cancelling and confirming
 * close earlier, with the trial (`isEntryEditingClosed`); paying the fee does not (KOE-1589).
 */
export const isPaymentWindowOpen = ({ endDate }: Pick<EventVitals, 'endDate'>, now = new Date()) =>
  !dayPasses(endDate, (day) => addDays(day, PAYMENT_DAYS_AFTER_TRIAL) < today(now))

/** Days after the trial's last day from which it is finished whatever its state (KOE-1667). */
export const FINISHED_DAYS_AFTER_TRIAL = 30

/**
 * Whether the trial is past the secretary's work, which takes it off the admin's default event list:
 * its day is over and its results are out in every class, it was cancelled, or the
 * {@link FINISHED_DAYS_AFTER_TRIAL}th Finnish day after its last day has come (KOE-1667).
 */
export const isEventFinished = (event: EventVitals & ResultsDaysEvent, now = new Date()): boolean =>
  isEventOver(event, now) &&
  ((isConfirmedEvent({ state: event.state }) && hasAllResultsPublished(event)) ||
    event.state === 'cancelled' ||
    dayPasses(event.endDate, (day) => addDays(day, FINISHED_DAYS_AFTER_TRIAL) <= today(now)))

/**
 * Whether an entry is past changing: the trial's day has gone, or this class has been judged. The
 * entries stay readable either way - only editing, cancelling, moving and messaging close (KOE-1388).
 */
export const isEntryEditingClosed = (
  event: EventVitals,
  state?: EventClassState | EventState,
  now = new Date()
): boolean => isEventOver(event, now) || state === 'ended' || state === 'completed'

/**
 * Whether the start list of the class, or of a classless event, has stopped waiting on invitations:
 * the class's first day has begun in the trial's zone, the trial is over, or the class has been judged.
 * On the morning of the trial an invitation has nothing left to do, so a dog lifted from the reserve
 * and not yet paid, or an attachment replaced after the send, must not hold the list and its numbers
 * back (KOE-1638). Sending one stays possible; only the wait ends.
 *
 * The start list flag and its button are per class name and cannot tell the days apart, so a class
 * publishes as one: its first day lifts the wait for every day of the class, also for a multi-day
 * class left at 'picked' on both days. The class's later days do not hold it back.
 */
export const haveInvitationsLapsed = (
  event: EventVitals & ClassDaysEvent,
  eventClass: string | undefined,
  state?: EventClassState | EventState,
  now = new Date()
): boolean =>
  isEntryEditingClosed(event, state, now) || getClassDays(event, eventClass).some((day) => hasDayStarted(day, now))

export const eventDates = (event?: Pick<PublicDogEvent, 'classes' | 'startDate' | 'endDate'> | null) => {
  if (!event) return []
  const classes = Array.isArray(event.classes) ? event.classes : []
  return classes.length ? unique(classes.map((eventClass) => eventClass.date ?? event.startDate)) : getEventDays(event)
}

/** The official classes in their order, lowest first: the one copy of it (KOE-674). */
const OFFICIAL_CLASS_ORDER: readonly string[] = ['ALO', 'AVO', 'VOI'] satisfies readonly RegistrationClass[]

/** An official class's place in the official order, lowest first; -1 for any other key. */
export const officialClassPlace = (key: string | null | undefined): number =>
  key ? OFFICIAL_CLASS_ORDER.indexOf(key) : -1

/** Standard class order: ALO, AVO, VOI first, anything else (e.g. a classless event type) after them. */
export const compareRegistrationClasses = (a: string | undefined, b: string | undefined): number => {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  const aIndex = officialClassPlace(a)
  const bIndex = officialClassPlace(b)
  if (aIndex !== bIndex) {
    if (aIndex === -1) return 1
    if (bIndex === -1) return -1
    return aIndex - bIndex
  }
  return a.localeCompare(b, 'fi')
}

/** What the class order reads of an event: the own classes an unofficial event lists, in their order. */
export type ClassOrderOwner = { ownClasses?: readonly Partial<Pick<OwnClass, 'code'>>[] | null }

/** The codes of the own classes an event lists, in their order; none for an event without them. */
export const ownClassCodes = (event: ClassOrderOwner | null | undefined) =>
  (event?.ownClasses ?? []).map(({ code }) => code)

/** What the class names read of an event: the own classes it lists, with their names. */
export type ClassLabelOwner = { ownClasses?: readonly Pick<OwnClass, 'code' | 'name'>[] | null }

/**
 * A class as a participant reads it (KOE-674): an own class by its name in the reader's language, in
 * Finnish when it has none there, and by its code without either. An official class is its code.
 */
export const classLabel = (event: ClassLabelOwner | null | undefined, key: string, language: Language): string => {
  const ownClass = event?.ownClasses?.find(({ code }) => code === key)
  return written(ownClass?.name[language]) ?? written(ownClass?.name.fi) ?? key
}

/** A name that says something: not missing, and not blank. */
const written = (name: string | undefined) => (name?.trim() ? name : undefined)

/**
 * The order of an event's classes (KOE-674): its own classes as the secretary listed them, then the
 * rest in the official order, ALO, AVO, VOI, and anything else after them. The one class order of
 * every view (`uniqueClasses`, `registrationOrder`); the reserve numbering keeps its own, so a reorder
 * never renumbers (`normalizeRegistrationGroups`).
 */
export const classOrder = (event: ClassOrderOwner | null | undefined) => {
  const codes = ownClassCodes(event)
  const place = (key: string | undefined) => {
    const index = key === undefined ? -1 : codes.indexOf(key)
    return index === -1 ? codes.length : index
  }
  return (a: string | undefined, b: string | undefined): number =>
    place(a) - place(b) || compareRegistrationClasses(a, b)
}

/**
 * The event's classes, each once, in the event's order (`classOrder`): `event.classes` keeps the order
 * they were picked in, and a trial of several days the form's date-first order (KOE-1596). Only `class`
 * is read, so this accepts both the `Date`- and `string`-dated event shapes.
 */
export const uniqueClasses = (
  event?: ({ classes?: Array<Pick<EventClass, 'class'>> | null } & ClassOrderOwner) | null
) => {
  const classes = event?.classes
  return Array.isArray(classes) ? unique(classes.map((eventClass) => eventClass.class)).sort(classOrder(event)) : []
}

const classAndDayTotals = (
  event: DeepPartial<Pick<PublicDogEvent, 'classes' | 'placesPerDay'>>,
  eventClass: string
) => {
  const classItems = (Array.isArray(event.classes) ? event.classes : []).filter((item) => item.class === eventClass)
  const classTotal = classItems.reduce((total, item) => total + (Number(item.places) || 0), 0)

  const placesPerDay = event.placesPerDay
  const dayTotal = placesPerDay
    ? classItems.reduce((total, item) => {
        const day = item.date ? eventDayKey(item.date) : undefined
        return total + (day ? Number(placesPerDay[day]) || 0 : 0)
      }, 0)
    : 0

  return { classTotal, dayTotal }
}

/** Whether this class has its own places, rather than inheriting the event-wide total. */
export const hasExplicitPlacesForClass = (
  event: DeepPartial<Pick<PublicDogEvent, 'classes' | 'placesPerDay'>> | undefined | null,
  eventClass: string
) => {
  if (!event) return false
  const { classTotal, dayTotal } = classAndDayTotals(event, eventClass)
  return classTotal > 0 || dayTotal > 0
}

export const placesForClass = (
  event: DeepPartial<Pick<PublicDogEvent, 'places' | 'classes' | 'placesPerDay'>> | undefined | null,
  eventClass: string
) => {
  if (!event) return 0

  const { classTotal, dayTotal } = classAndDayTotals(event, eventClass)
  if (classTotal) return classTotal
  if (dayTotal) return dayTotal

  // The event-wide total is only this class's total when the event has a single class —
  // otherwise it's a shared pool, not per-class capacity, so showing it per class would be misleading.
  const distinctClasses = new Set(
    (Array.isArray(event.classes) ? event.classes : []).map((item) => item.class).filter(Boolean)
  )
  return distinctClasses.size <= 1 ? Number(event.places) || 0 : 0
}

export const uniqueClassDates = (event: PublicDogEvent, eventClass: string) => {
  if (eventClass === formatTypeOf(event)) return eventDates(event)
  const classes = Array.isArray(event.classes) ? event.classes : []
  return unique(classes.filter((item) => item.class === eventClass).map((item) => item.date ?? event.startDate))
}

/**
 * The registration's dates that don't fall on any day its class runs on — or, when the event has
 * no classes for it, on any day of the event. Days are compared in the event time zone; accepts
 * both the Date- and string-dated shapes.
 */
export const registrationDatesOutsideClass = <T extends { date: Date | string }>(
  event: {
    classes?: Array<{ class: string; date?: Date | string }> | null
    endDate: Date | string
    startDate: Date | string
  },
  regClass: string | undefined | null,
  dates: readonly T[] | undefined
): T[] => {
  if (!dates?.length) return []
  const classes = Array.isArray(event.classes) ? event.classes : []
  const classItems = regClass ? classes.filter((item) => item.class === regClass) : classes
  if (classItems.length) {
    const classDays = new Set(classItems.map((item) => eventDayKey(item.date ?? event.startDate)))
    return dates.filter((rd) => !classDays.has(eventDayKey(rd.date)))
  }
  const firstDay = eventDayKey(event.startDate)
  const lastDay = eventDayKey(event.endDate)
  return dates.filter((rd) => {
    const day = eventDayKey(rd.date)
    return day < firstDay || day > lastDay
  })
}

export const registrationDates = (event: PublicDogEvent, times: RegistrationTime[], eventClass?: string | null) =>
  (eventClass ? uniqueClassDates(event, eventClass) : eventDates(event)).flatMap<RegistrationDate>((date) =>
    times.map((time) => ({ date, time }))
  )

export const OFFICIAL_EVENT_TYPES = ['NOU', 'NOME-B', 'NOME-B SM', 'NOME-A', 'NOME-A SM', 'NOWT', 'NOWT SM', 'NKM']

/** The event types that must choose between game and dummies (KOE-439): the B-trials. */
const RETRIEVE_TYPE_EVENT_TYPES = new Set(['NOME-B', 'NOME-B SM'])

/** Whether the event has to say if it is held with game or dummies; Kennelliitto is told it too. */
export const requiresRetrieveType = (eventType?: string | null) =>
  !!eventType && RETRIEVE_TYPE_EVENT_TYPES.has(eventType)

/**
 * Whether the event may say if it is held with game or dummies: the B-trials, which must, and every
 * unofficial event, a training too, which need not (KOE-1505). `official` is the event type's flag, as
 * `isOfficialEventType` takes it.
 */
export const hasRetrieveTypeChoice = (eventType?: string | null, official?: boolean) =>
  requiresRetrieveType(eventType) || (!!eventType && !isOfficialEventType(eventType, official))

/** The NOWT is the format that can be a Mock trial (KOE-308); its championship cannot. */
export const hasMockTrialChoice = (eventType?: string | null) => eventType === 'NOWT'

/** The classes a Mock trial runs (KOE-308): AVO and VOI, never ALO. */
const MOCK_TRIAL_CLASSES = new Set<RegistrationClass>(['AVO', 'VOI'])

export const isMockTrialClass = (eventClass: RegistrationClass) => MOCK_TRIAL_CLASSES.has(eventClass)

/** The trial's type as people read it: the event type, marked "(Mock trial)" where the NOWT is one (KOE-308). */
export const eventTypeLabel = (event: { eventType: string; mockTrial?: boolean }) =>
  event.mockTrial ? `${event.eventType} (Mock trial)` : event.eventType

/**
 * The event types whose reserve list belongs to the whole trial rather than to each class (KOE-912):
 * the WT trials. A dog waits for a place in the trial, so the position it is told has to count every
 * class's reserves, and the secretary picks from one list instead of keeping a per-class tally.
 */
const SHARED_RESERVE_EVENT_TYPES = new Set(['NOWT', 'NOWT SM'])

export const hasSharedReserveList = (eventType?: string | null) =>
  !!eventType && SHARED_RESERVE_EVENT_TYPES.has(eventType)

/**
 * The event types that award certificates (KOE-1644), each with the one class that does, or none where the
 * type runs no classes: the A-trials (§3.4) and the VOI of the WT trials (§5.4.1, a Mock trial's §5.4.2).
 * Kennelliitto's format rows list "sert" and "vara sert" only for NOME-A and NOWT; a championship is the
 * same format.
 */
const CERTIFICATE_CLASSES: ReadonlyMap<string, RegistrationClass | undefined> = new Map([
  ['NOME-A', undefined],
  ['NOME-A SM', undefined],
  ['NOWT', 'VOI'],
  ['NOWT SM', 'VOI'],
])

/**
 * Whether a dog of the class may be awarded a certificate or a reserve certificate (KOE-1704). Asked of the
 * trial's own type, not of the format it follows (`formatTypeOf`): an unofficial trial awards none.
 */
export const classAwardsCertificates = ({ eventType }: Pick<FormatOwner, 'eventType'>, eventClass?: string | null) => {
  if (!CERTIFICATE_CLASSES.has(eventType)) return false
  const awardingClass = CERTIFICATE_CLASSES.get(eventType)
  return !awardingClass || awardingClass === eventClass
}

/**
 * Event types are official when the Kennel Club knows them, which the event type sync records in
 * `official`. Rows predating that flag - and the SM types, which have no Kennel Club counterpart of
 * their own - fall back to the list above, so that stays the source of truth for the event types
 * Koekalenteri itself supports.
 */
export const isOfficialEventType = (eventType?: string | null, official?: boolean) =>
  !!eventType && (official === true || OFFICIAL_EVENT_TYPES.includes(eventType))

/** What `formatTypeOf` reads of an event: its own type and the official type it may follow. */
export type FormatOwner = Pick<JsonDogEvent, 'eventType' | 'officialFormat'>

/**
 * The event type whose format the trial runs by (KOE-1718): the official type an unofficial trial
 * follows, otherwise its own. An official type is always its own format, whatever a stored field says.
 *
 * Every reader of the format reads this: the classes and their judges, the entry times and places, the
 * reserve list, the posts and the live view, the results and how they are spelled, and the classless
 * trial's class key (`getRegistrationClass`). Eligibility, Kennelliitto and the statistics read the
 * trial's own `eventType`.
 */
export function formatTypeOf(event: FormatOwner): string
/** An event form still being filled in may have no type yet, and so no format. */
export function formatTypeOf(event: Partial<FormatOwner>): string | undefined
export function formatTypeOf({ eventType, officialFormat }: Partial<FormatOwner>): string | undefined {
  if (!eventType || OFFICIAL_EVENT_TYPES.includes(eventType)) return eventType
  return officialFormat ?? eventType
}

/** What a page reads before its event has loaded: no type, and so no format and no registrations to key. */
export const UNLOADED_EVENT: FormatOwner = { eventType: '' }

/** The classes each official type runs; an unofficial type is offered the `unofficialEvents` list. */
export const EVENT_TYPE_CLASSES: Readonly<Record<string, readonly RegistrationClass[]>> = {
  'NOME-A': [],
  'NOME-A SM': [],
  'NOME-B': ['ALO', 'AVO', 'VOI'],
  'NOME-B SM': ['VOI'],
  NOU: [],
  NOWT: ['ALO', 'AVO', 'VOI'],
  'NOWT SM': ['VOI'],
  unofficialEvents: ['ALO', 'AVO', 'VOI'],
}

/** The classes the trial may run, by its format (`formatTypeOf`). */
export const formatClasses = (event: Partial<FormatOwner>): readonly RegistrationClass[] => {
  const formatType = formatTypeOf(event) ?? ''
  return OFFICIAL_EVENT_TYPES.includes(formatType)
    ? (EVENT_TYPE_CLASSES[formatType] ?? [])
    : EVENT_TYPE_CLASSES.unofficialEvents
}

type ClassShapeEvent = Partial<FormatOwner> & {
  classes?: ReadonlyArray<unknown> | null
  ownClasses?: ReadonlyArray<unknown> | null
}

/**
 * Whether the trial runs classes: one with classes of its own runs them, whatever format it follows
 * (KOE-1723); otherwise by its official format where it follows one (NOME-B and NOWT do, NOU and
 * NOME-A do not), and by the classes it has where its own type leaves that open.
 */
const runsClasses = (event: ClassShapeEvent): boolean => {
  if (event.ownClasses?.length) return true
  return formatTypeOf(event) === event.eventType ? !!event.classes?.length : formatClasses(event).length > 0
}

/**
 * Whether a change of the followed type turns a trial with classes into one without, or the other way
 * (KOE-1718). The entries keep the class they were made in, so such a change is refused once the
 * event has entries, by the form and by PutEvent alike.
 */
export const isClassShapeChange = (before: ClassShapeEvent, after: ClassShapeEvent): boolean =>
  runsClasses(before) !== runsClasses(after)

/** Whether the event has entries, which keep the class shape it has (`isClassShapeChange`). */
export const hasEntries = (event: Pick<JsonDogEvent, 'entries'>): boolean => (event.entries ?? 0) > 0

type ClassKeyedFields = Pick<
  JsonDogEvent,
  'classes' | 'invitationAttachmentHistory' | 'invitationAttachments' | 'startNumberLinkVersions'
>

const withMovedKey = <V>(record: Record<string, V> | undefined, from: string, to: string) => {
  if (!record || !(from in record)) return record
  const { [from]: value, ...rest } = record
  return { ...rest, [to]: value }
}

/**
 * Moves what a classless trial keeps under its class key (`getRegistrationClass`) to the key a change
 * of the followed type gives it (KOE-1718): the start number links' version, a class attachment and
 * the attachment history's class. A trial with classes keys by its classes, which do not move. The
 * links already sent carry the old key in their token and must be sent again.
 */
export const moveClasslessKey = <E extends ClassKeyedFields>(event: E, from: string, to: string): E => {
  if (from === to || event.classes?.length) return event
  const history = event.invitationAttachmentHistory
  return {
    ...event,
    ...(event.invitationAttachments
      ? { invitationAttachments: withMovedKey(event.invitationAttachments, from, to) }
      : {}),
    ...(event.startNumberLinkVersions
      ? { startNumberLinkVersions: withMovedKey(event.startNumberLinkVersions, from, to) }
      : {}),
    ...(history
      ? {
          invitationAttachmentHistory: Object.fromEntries(
            Object.entries(history).map(([key, version]) => [
              key,
              version.className === from ? { ...version, className: to } : version,
            ])
          ),
        }
      : {}),
  }
}

const EntryStartWeeks = 6
const EntryEndWeeks = 3

/** The day whole weeks before the event's start (KOE-1539). */
const weeksBefore = (eventStartDate: DayKey, weeks: number) => addDays(eventStartDate, -7 * weeks)

export const defaultEntryStartDate = (eventStartDate: DayKey) => weeksBefore(eventStartDate, EntryStartWeeks)
export const defaultEntryEndDate = (eventStartDate: DayKey) => weeksBefore(eventStartDate, EntryEndWeeks)

const SATURDAY = 6
const DAYS_IN_WEEK = 7
const NEW_EVENT_LEAD_DAYS = 90

/**
 * The day a new event is offered: the first Saturday after ninety days from `now`, counted in the
 * trial's zone. Late in the evening west of Finland the browser's own day, and so its weekday, is
 * already another one, which used to offer a Saturday a week off (KOE-1545).
 */
export const newEventStartDay = (now: Date, zone: string): DayKey => {
  const base = addDays(dayOf(now, zone), NEW_EVENT_LEAD_DAYS)
  const untilSaturday = (SATURDAY - dayOfWeek(base) + DAYS_IN_WEEK) % DAYS_IN_WEEK || DAYS_IN_WEEK
  return addDays(base, untilSaturday)
}

/** The dates a new event starts with: its day, and the default entry period before it. */
export const newEventDates = (now: Date) => {
  const startDate = newEventStartDay(now, TIME_ZONE)
  return {
    endDate: startDate,
    entryEndDate: defaultEntryEndDate(startDate),
    entryStartDate: defaultEntryStartDate(startDate),
    startDate,
  }
}

/**
 * The dates the event-wide gates (isStartListAvailable, isStartNumbersAvailable,
 * isResultsAvailableForRegistration, hasAvailableResults) fall back on when the workflow state has not
 * caught up: whether the event is under way or over. Both keys are required there, so an object literal
 * that leaves them out does not compile and cannot silently shut the date path (KOE-1504). The per-class
 * gates still take optional dates.
 */
type EventDates = { [K in 'startDate' | 'endDate']: EventVitals[K] }

export type StartListAvailabilityEvent = Pick<JsonDogEvent, 'state' | 'startListPublished'> &
  EventDates & {
    /** The day too, where the caller has it: the results of each day are published on their own (KOE-1510). */
    classes?: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }>
  }

/** What a per-class results gate reads besides the dates. */
type ResultsGateFlags = Pick<JsonDogEvent, 'state' | 'resultsPublished' | 'startListPublished'>

/** The event-wide results gates: the start list's own reading plus the results flag. */
type ResultsAvailabilityEvent = StartListAvailabilityEvent & Pick<JsonDogEvent, 'resultsPublished'>

export const isStartListAvailable = (event: StartListAvailabilityEvent) => {
  const { classes, state, startListPublished } = event

  if (classes?.length) {
    return classes.some((eventClass) => isStartListAvailableForClass(event, eventClass))
  }

  if (!canPublishStartList(state, event)) return false
  if (isStartListPublishedClassMap(startListPublished)) {
    return Object.values(startListPublished).some(Boolean)
  }

  // The legacy default applies only to a workflow-published event; see isStartListAvailableForClass.
  return canPublishStartList(state) ? startListPublished !== false : startListPublished === true
}

/**
 * Whether the event's own dates have carried it to `phase`, regardless of the workflow state it was
 * left in.
 *
 * The stored state cannot be relied on to get there: the event form offers only draft/tentative/
 * confirmed/cancelled, and the backend advances a class no further than 'picked' or 'invited', as the
 * side effect of sending those emails. Nothing anywhere sets 'started', so a gate reading the state
 * alone stays shut for every event whose secretary never sends them.
 *
 * The phase comes from getTemporalPhaseIndex — the same derivation the progress stepper shows — so a
 * gate cannot disagree with the step the secretary is looking at. The state is still consulted for
 * whether the event counts at all: the temporal reading ignores it, and without this check a cancelled
 * event would come open merely by growing old.
 */
const hasReachedPhaseByDate = (event: EventVitals | undefined, phase: EventProgressPhase, now: Date) =>
  !!event && isValidForEntry(event.state) && getTemporalPhaseIndex(event, now) >= getProgressPhaseIndex(phase)

export const canPublishStartList = (
  state: JsonDogEvent['state'] | JsonDogEvent['classes'][number]['state'],
  event?: EventVitals,
  now = new Date()
) =>
  state === 'invited' ||
  state === 'started' ||
  state === 'ended' ||
  state === 'completed' ||
  hasReachedPhaseByDate(event, 'invited', now)

/** Nothing to publish before the dogs have run, unlike a start list, which exists beforehand. */
export const canPublishResults = (
  state: JsonDogEvent['state'] | JsonDogEvent['classes'][number]['state'],
  event?: EventVitals,
  now = new Date()
) => state === 'started' || state === 'ended' || state === 'completed' || hasReachedPhaseByDate(event, 'started', now)

/** Whether the day has begun in the event's zone: before it, none of its dogs has run (KOE-1510). */
export const hasDayStarted = (day: DayInput, now = new Date()) =>
  dayPasses(day, (key) => dayStart(key, TIME_ZONE) <= now)

export const isResultsPublishedClassMap = (
  resultsPublished: JsonDogEvent['resultsPublished']
): resultsPublished is Partial<Record<ClassKey, ResultsDayScope>> =>
  typeof resultsPublished === 'object' && resultsPublished !== null && !Array.isArray(resultsPublished)

/**
 * The days whose results are out, for the class or, given none, for a classless event (NOU, NOME-A),
 * whose one scope covers the whole event (KOE-1464, KOE-1510). A class map names classes, so it has
 * nothing to say about an event without one.
 *
 * Publishing is explicit. Where the start list treats an absent flag as published (its records
 * predate the flag), an absent results flag means not published: a result nobody released must not
 * leak.
 */
const getResultsDayScope = (
  { resultsPublished }: Pick<JsonDogEvent, 'resultsPublished'>,
  eventClass?: ClassKey
): ResultsDayScope => {
  if (!isResultsPublishedClassMap(resultsPublished)) return resultsPublished ?? false
  return eventClass ? (resultsPublished[eventClass] ?? false) : false
}

/** Whether one day's results of the class, or of a classless event, are out (KOE-1510). */
export const isResultsPublishedForDay = (
  event: Pick<JsonDogEvent, 'resultsPublished'>,
  eventClass: ClassOrNone,
  date: DayInput
) => scopeHasDay(getResultsDayScope(event, eventClass), date)

type ResultsDaysEvent = Pick<JsonDogEvent, 'resultsPublished'> & ClassDaysEvent

/** Whether the results of every day the class runs, or the classless event does, are out. */
export const isResultsPublished = (event: ResultsDaysEvent, eventClass?: ClassKey) =>
  scopeHasEveryDay(getResultsDayScope(event, eventClass), getClassDays(event, eventClass))

/** Every day of every class has its results out: the public list is no longer just participants (KOE-1285). */
export const hasAllResultsPublished = (event: ResultsDaysEvent): boolean => {
  const classes = uniqueClasses(event)
  if (classes.length === 0) return isResultsPublished(event)
  return classes.every((eventClass) => isResultsPublished(event, eventClass))
}

/**
 * Whether today's results are all out: those of every class entry dated today in the event's zone,
 * or a classless event's today (KOE-1510). A trial whose entries name no day today falls back on the
 * whole trial being published.
 */
const isTodaysResultsPublished = (event: ResultsDaysEvent, now: Date) => {
  const classes = event.classes ?? []
  if (classes.length === 0) return isResultsPublishedForDay(event, undefined, now)

  const today = eventDayKey(now)
  const todays = classes.filter((item) => {
    const date = item.date ?? event.startDate
    return !!date && eventDayKey(date) === today
  })
  if (todays.length === 0) return hasAllResultsPublished(event)
  return todays.every((item) => isResultsPublishedForDay(event, item.class, today))
}

/**
 * Whether the event is live: a post has been run today (or a span is still open) and the day's
 * results are not yet all out. The one rule for the calendar's chip and the start list's live section
 * alike: it holds to the end of the day, or to the publication of the day's results if that comes
 * first, and a two-day trial lights up again with the next morning's first turn.
 */
export const isEventLive = (
  event: ResultsDaysEvent & {
    liveTurns?: readonly { startedAt: string | Date; endedAt?: string | Date }[]
  },
  now: Date = new Date()
): boolean => !isTodaysResultsPublished(event, now) && isLiveNow(event.liveTurns ?? [], now)

/**
 * A result reaches the public on the start list's rows, so a published result on an unpublished list
 * is invisible. Requiring the list here keeps the two from disagreeing, and means hiding a list hides
 * the results riding on it. The entry's own day decides, because each day of a class is published on
 * its own (KOE-1510).
 */
export const isResultsAvailableForClass = (
  event: ResultsGateFlags & EventVitals,
  eventClass: Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }
) =>
  isStartListAvailableForClass(event, eventClass) &&
  canPublishResults(eventClass.state ?? event.state, event) &&
  isResultsPublishedForDay(event, eventClass.class, eventClass.date ?? event.startDate)

type ResultsFoldEvent = Pick<JsonDogEvent, 'resultsPublished'> & ClassDaysEvent

type ResultsDayChange = { day: string; published: boolean }

/** A list of day keys as stored: none is `false`. */
const keysOrNone = (keys: string[]): ResultsDayScope => (keys.length ? keys : false)

/**
 * A class's results scope, or a classless event's, as it is stored after an optional change of one day
 * (KOE-1510). Unlike the start numbers, a list never collapses to `true`: `true` means every day, so a
 * day the event form adds later would be published as its results were entered. A stored plain flag
 * is kept as it is, `true` keeping its meaning for a day added later, and publishing a day on it
 * changes nothing; hiding a day of it lists the days that stay out.
 */
const foldResultsScope = (event: ResultsFoldEvent, eventClass: ClassOrNone, change?: ResultsDayChange) => {
  const scope = getResultsDayScope(event, eventClass)
  if (!change) return typeof scope === 'boolean' ? scope : keysOrNone(sortedDayKeys(scopeSlotKeys(scope)))
  if (scope === true && change.published) return true

  const keys = scopeKeys(scope, getClassDays(event, eventClass))
  return keysOrNone(sortedDayKeys(withDayKey(keys, change.day, change.published)))
}

/**
 * The stored flag once one day of the class, or of a classless event, is published or hidden
 * (KOE-1510). Only the named day changes, whatever the clock says about the others. Every list is
 * written back as day keys, so no date an earlier write let in survives the next.
 */
export const withResultsDay = (
  event: ResultsFoldEvent,
  eventClass: ClassOrNone,
  day: string,
  published: boolean
): ResultsPublishedState => {
  const change = { day, published }
  if (!eventClass) return foldResultsScope(event, undefined, change)

  const result: Partial<Record<ClassKey, ResultsDayScope>> = {}
  for (const item of uniqueClasses(event)) {
    result[item] = foldResultsScope(event, item, item === eventClass ? change : undefined)
  }
  return result
}

/** One entry of a stored day list: a day key, or a day key and a time. */
export const isDayEntry = (entry: unknown): entry is string => typeof entry === 'string'

/** A scope as a client sent it; anything not shaped like one publishes nothing. */
const toDayScope = (value: unknown): ResultsDayScope => {
  if (typeof value === 'boolean') return value
  return Array.isArray(value) ? value.filter(isDayEntry) : false
}

/** The scope a sent flag gives the class, or the classless event: a class map has nothing for the latter. */
const sentDayScope = (sent: unknown, eventClass: ClassOrNone): ResultsDayScope => {
  if (!isObject(sent)) return toDayScope(sent)
  return eventClass ? toDayScope(sent[eventClass]) : false
}

/** The days a scope publishes, in order: `true` is every day of the class. */
const publishedKeys = (scope: ResultsDayScope, days: string[]) => sortedDayKeys(scopeKeys(scope, days))

/**
 * Whether a results flag publishes the same days of the event's classes, or of a classless event, as
 * the stored one (KOE-1510). Read through the day keys, so a client's copy whose days went back out as
 * timestamps (as an older client's did) still compares equal to what is stored, and
 * `true` equals the list of every day.
 */
export const isSameResultsPublished = (event: ResultsFoldEvent, sent: unknown): boolean => {
  const classes = uniqueClasses(event)
  const scopes: ClassOrNone[] = classes.length ? classes : [undefined]
  return scopes.every((eventClass) => {
    const days = getClassDays(event, eventClass)
    const stored = publishedKeys(getResultsDayScope(event, eventClass), days)
    const theirs = publishedKeys(sentDayScope(sent, eventClass), days)
    return stored.length === theirs.length && stored.every((key, index) => key === theirs[index])
  })
}

export type EventProgressStep =
  | Exclude<ConfirmedEventStates, 'completed'>
  | 'confirmed_entryOpen'
  | 'startListPublished'
  | 'startNumbersPublished'
  | 'resultsPublished'
  | 'resultsHandedOver'
type EventProgressPhase = Exclude<EventProgressStep, 'resultsHandedOver'> | 'confirmed_entryClosed'

export const EVENT_PROGRESS_PHASES: readonly EventProgressStep[] = [
  'confirmed',
  'confirmed_entryOpen',
  'picked',
  'invited',
  'startListPublished',
  'startNumbersPublished',
  'started',
  'ended',
  'resultsPublished',
  'resultsHandedOver',
]

/** The steps of a trial whose results never go to Kennelliitto: all but the hand-over, which is last. */
const PHASES_WITHOUT_KENNELLIITTO = EVENT_PROGRESS_PHASES.filter((phase) => phase !== 'resultsHandedOver')

/**
 * Where a trial stands with Kennelliitto, for a trial whose results go there. The caller answers it,
 * because whether the event type is official is read from the event types the browser has loaded, and
 * the lock from `isResultsLocked`, which lives with the rest of the Kennelliitto rules.
 */
interface KennelliittoProgressInput {
  /** The trial is with the chief judge, or done: Kennelliitto's state says so (KOE-1579). */
  readonly handedOver: boolean
}

const getProgressPhaseIndex = (phase: EventProgressPhase | 'completed'): number => {
  if (phase === 'completed') return EVENT_PROGRESS_PHASES.indexOf('ended')
  if (phase === 'confirmed_entryClosed') return EVENT_PROGRESS_PHASES.indexOf('confirmed_entryOpen')
  return EVENT_PROGRESS_PHASES.indexOf(phase)
}

const getStateProgressPhaseIndex = (state: ConfirmedEventStates, entryStarted: boolean): number => {
  if (state === 'confirmed') return getProgressPhaseIndex(entryStarted ? 'confirmed_entryOpen' : 'confirmed')
  return getProgressPhaseIndex(state)
}

const getTemporalPhaseIndex = (event: EventVitals, now: Date): number => {
  if (isEventOver(event, now)) return getProgressPhaseIndex('ended')
  if (isEventOngoing(event, now)) return getProgressPhaseIndex('started')
  return -1
}

/**
 * The classes whose list is published. An absent flag counts only where the workflow carried the class
 * to 'invited', the rule the public list and the publishing panel read it by: a trial whose date merely
 * went by, its invitations never sent, has to be published on purpose (KOE-1465).
 */
const getPublishedStartListClasses = (event: ConfirmedEvent, startListClasses: string[]): string[] =>
  startListClasses.filter((eventClass) => {
    const state = event.classes.find((item) => item.class === eventClass)?.state ?? event.state
    const explicitlyPublished =
      event.startListPublished === true || isStartListPublishedClassMap(event.startListPublished)
    return isStartListPublishedForClass(event, eventClass) && (explicitlyPublished || canPublishStartList(state))
  })

/**
 * The phase a computed index names: the highest step it has reached. Only the two halves of `confirmed`
 * need the event itself, because they share one index and are told apart by whether entry is open.
 */
const getProgressPhaseAtIndex = (event: ConfirmedEvent, phaseIndex: number, now: Date): EventProgressPhase => {
  if (phaseIndex >= getProgressPhaseIndex('resultsPublished')) return 'resultsPublished'
  if (phaseIndex >= getProgressPhaseIndex('ended')) return 'ended'
  if (phaseIndex >= getProgressPhaseIndex('started')) return 'started'
  if (phaseIndex >= getProgressPhaseIndex('startNumbersPublished')) return 'startNumbersPublished'
  if (phaseIndex >= getProgressPhaseIndex('startListPublished')) return 'startListPublished'
  if (phaseIndex >= getProgressPhaseIndex('invited')) return 'invited'
  if (phaseIndex >= getProgressPhaseIndex('picked')) return 'picked'
  if (phaseIndex >= getProgressPhaseIndex('confirmed_entryOpen')) {
    return isEntryOpen(event, now) ? 'confirmed_entryOpen' : 'confirmed_entryClosed'
  }
  return 'confirmed'
}

/**
 * How far the trial has got, step by step. `kennelliitto` is given for a trial whose results go to
 * Kennelliitto, and adds the hand-over as the last step. That step is the stepper's only: handing over
 * and publishing the results happen in either order, so it never moves `phase`, which the event list
 * reads, past a step still undone (KOE-1579).
 */
export const getEventProgress = (event: ConfirmedEvent, now = new Date(), kennelliitto?: KennelliittoProgressInput) => {
  const entryStarted = hasEntryStarted(event, now)
  const eventClasses = uniqueClasses(event)
  const classPhases = eventClasses.map((eventClass) => {
    const state = event.classes.find((item) => item.class === eventClass)?.state ?? event.state
    return { eventClass, phaseIndex: getStateProgressPhaseIndex(state, entryStarted) }
  })
  const statePhaseIndex = classPhases.length
    ? Math.min(...classPhases.map(({ phaseIndex }) => phaseIndex))
    : getStateProgressPhaseIndex(event.state, entryStarted)
  const startListClasses = eventClasses.length ? eventClasses : [formatTypeOf(event)]
  const temporalPhaseIndex = getTemporalPhaseIndex(event, now)
  const publishableStartListClasses = startListClasses.filter((eventClass) => {
    const state = event.classes.find((item) => item.class === eventClass)?.state ?? event.state
    return canPublishStartList(state, event, now)
  })
  const publishedStartListClasses = getPublishedStartListClasses(event, startListClasses)
  const startListActionable = publishableStartListClasses.length > 0 || publishedStartListClasses.length > 0
  const startListCompleted = startListActionable && publishedStartListClasses.length === startListClasses.length

  // Start numbers step right behind the list's: numbers ride a published list, so only published
  // list classes count, and their own absent-means-published legacy default completes the step there.
  const publishedStartNumbersClasses = publishedStartListClasses.filter((eventClass) =>
    isStartNumbersPublishedForClass(event, eventClass)
  )
  const startNumbersActionable = publishedStartListClasses.length > 0
  const startNumbersCompleted = startListCompleted && publishedStartNumbersClasses.length === startListClasses.length

  // The results step, mirroring the start list's. Unlike it there is no legacy default: a result is
  // published only where something says so, so an event that never gets here simply stops at 'ended'.
  const resultsActionable = startListClasses.some((eventClass) =>
    canPublishResults(event.classes.find((item) => item.class === eventClass)?.state ?? event.state, event, now)
  )
  const resultsCompleted = resultsActionable && hasAllResultsPublished(event)

  // Sent dogs alone do not finish it: the step is done when the trial is handed to the chief judge.
  const kennelliittoCompleted = kennelliitto?.handedOver === true
  const kennelliittoActionable = !!kennelliitto && resultsActionable && !kennelliittoCompleted

  const phaseIndex = Math.max(
    statePhaseIndex,
    startListCompleted ? getProgressPhaseIndex('startListPublished') : -1,
    startNumbersCompleted ? getProgressPhaseIndex('startNumbersPublished') : -1,
    resultsCompleted ? getProgressPhaseIndex('resultsPublished') : -1,
    temporalPhaseIndex
  )
  const reachedPhaseIndex = Math.max(
    getStateProgressPhaseIndex(event.state, entryStarted),
    temporalPhaseIndex,
    ...classPhases.map(({ phaseIndex }) => phaseIndex)
  )

  return {
    classPhases,
    entryStarted,
    eventClasses,
    kennelliittoActionable,
    kennelliittoCompleted,
    phase: getProgressPhaseAtIndex(event, phaseIndex, now),
    phases: kennelliitto ? EVENT_PROGRESS_PHASES : PHASES_WITHOUT_KENNELLIITTO,
    publishedStartListClasses,
    publishedStartNumbersClasses,
    reachedPhaseIndex,
    resultsActionable,
    resultsCompleted,
    startListActionable,
    startListClasses,
    startListCompleted,
    startNumbersActionable,
    startNumbersCompleted,
    temporalPhaseIndex,
  }
}

export const getEventProgressPhase = (event: ConfirmedEvent, now = new Date()): EventProgressPhase =>
  getEventProgress(event, now).phase

/**
 * How far the selection has got, read the way the stepper reads it: the lowest class state, the event's
 * own where a class has none. Sending the invitations moves a class past 'picked', and a reading that
 * looked for `event.state === 'picked'` alone lost the participants again at that moment, so the calendar
 * fell back to "entry closed" until the start list came out (KOE-1296).
 */
export const getParticipantsPhase = (
  event: Pick<DogEvent, 'state' | 'classes'>
): Extract<EventProgressStep, 'picked' | 'invited'> | undefined => {
  if (!isConfirmedEvent(event)) return undefined

  const states = event.classes.length ? event.classes.map((item) => item.state ?? event.state) : [event.state]
  const phaseIndex = Math.min(...states.map((state) => getProgressPhaseIndex(state)))

  if (phaseIndex >= getProgressPhaseIndex('invited')) return 'invited'
  if (phaseIndex >= getProgressPhaseIndex('picked')) return 'picked'
  return undefined
}

export function getEventTitle(event: DogEvent, t: TFunction<'translation'>, now = new Date()): string {
  if (isConfirmedEvent(event)) {
    return t(`event.states.${getEventProgressPhase(event, now)}`)
  }

  return t(`event.states.${event.state || 'draft'}`)
}

/**
 * What the secretary is told after saving an event. Where saving did something worth naming, the
 * state says it itself — the event was published, taken back to a draft, cancelled. A state with
 * no message of its own reports only that the changes were saved.
 *
 * The `_save` key is named outright rather than asked for as i18next's `context`, which falls back
 * to the state's own name when the contextual key is missing: saving an edit to an invited event
 * announced "Koekutsut lähetetty", reading as though invitations had just gone out (KOE-1421).
 */
export const getEventSavedMessage = (state: EventState | undefined, t: TFunction<'translation'>): string =>
  t(`event.states.${state ?? 'draft'}_save`, { defaultValue: t('event.saved') })

export const getEventStateForClass = (
  event: Pick<JsonDogEvent, 'state'> & {
    classes?: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'>>
  },
  eventClass?: string
) => event.classes?.find((item) => item.class === eventClass)?.state ?? event.state

type StartListClassEvent = Pick<JsonDogEvent, 'state' | 'startListPublished'> &
  EventVitals & {
    /** The day too, where the caller has it: the wait on invitations ends on the class's first day. */
    classes?: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }>
  }

/**
 * A class left at 'picked' never had its invitations sent. Once the class's first day has begun the
 * publishing panel stops waiting on them (getStartListBlocker reads the same haveInvitationsLapsed),
 * so the public list follows the secretary's publish from that point on, or the class and its results
 * would stay off the web, and a list published on the trial day would not reach it (KOE-1509, KOE-1638).
 *
 * Only the class's own entry in the per-class map counts. The panel always writes the map; an
 * event-wide `true` is the old flag, and reading it here would put picked classes of old trials on
 * the web at deploy. And where another day of the class was invited, the flag was meant for that
 * day: it cannot tell the days apart, so the picked one stays hidden.
 */
const isPickedClassPublishedOnceInvitationsLapsed = (
  event: StartListClassEvent,
  eventClass: Pick<JsonDogEvent['classes'][number], 'class' | 'state'>
) =>
  haveInvitationsLapsed(event, eventClass.class, eventClass.state) &&
  isValidForEntry(event.state) &&
  isStartListPublishedClassMap(event.startListPublished) &&
  isStartListPublishedForClass(event, eventClass.class) &&
  !(event.classes ?? []).some(
    (item) => item.class === eventClass.class && canPublishStartList(item.state ?? event.state)
  )

/**
 * An absent flag counts as published only for an event the workflow actually carried to 'invited' —
 * those records predate the flag. An event that reaches the gate on its dates alone must have been
 * published on purpose, or confirming an event and waiting for its date to pass would put its start
 * list on the web by itself.
 */
export const isStartListAvailableForClass = (
  event: StartListClassEvent,
  eventClass: Pick<JsonDogEvent['classes'][number], 'class' | 'state'>
) => {
  if (canPublishStartList(eventClass.state ?? event.state)) return isStartListPublishedForClass(event, eventClass.class)

  // A class carrying its own state below 'invited' says this day is not ready, and the calendar must
  // not overrule it: that is how one day of a class stays hidden while another is public, since the
  // published flag is per class name and cannot tell the days apart. From the class's first day it yields to
  // an explicit publish (above). Only a class with no state of its own falls through to what the event's
  // dates say.
  if (eventClass.state !== undefined) return isPickedClassPublishedOnceInvitationsLapsed(event, eventClass)
  if (!canPublishStartList(event.state, event)) return false

  return isStartListPublishedClassMap(event.startListPublished)
    ? event.startListPublished[eventClass.class] === true
    : event.startListPublished === true
}

type AvailabilityEvent = {
  classes?: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }>
  startDate: Date | string
}
type AvailabilityRegistration = { class?: string | null; group: { date?: Date | string; time?: RegistrationTime } }

/**
 * The class entry a registration belongs to, matched on the day it runs.
 *
 * A multi-day event has one entry per class per day and they can be in different states, so the day
 * decides which one governs. Shared by the start list and the results so the two cannot disagree about
 * which class a dog is in.
 */
const findRegistrationClass = (event: AvailabilityEvent, registration: AvailabilityRegistration) => {
  const classes = event.classes ?? []
  if (!registration.class || classes.length === 0) return undefined

  // A stored event without a start date has no day to match on; the class stands alone then, as before.
  const registrationDate = storedDayKey(registration.group.date ?? event.startDate)
  const eventClasses = classes.filter((eventClass) => eventClass.class === registration.class)
  const onTheDay = eventClasses.find((item) => storedDayKey(item.date ?? event.startDate) === registrationDate)

  return onTheDay ?? (eventClasses.length === 1 ? eventClasses[0] : undefined)
}

export const isStartListAvailableForRegistration = (
  event: Pick<JsonDogEvent, 'state' | 'startListPublished'> & AvailabilityEvent,
  registration: AvailabilityRegistration
) => {
  const classes = event.classes ?? []
  if (!registration.class || classes.length === 0) return classes.length === 0

  const eventClass = findRegistrationClass(event, registration)

  return eventClass ? isStartListAvailableForClass(event, eventClass) : false
}

/** What reading the days a class runs needs: its entries, or the event's own span where it has none. */
type ClassDaysEvent = {
  classes?: Array<Pick<JsonDogEvent['classes'][number], 'class'> & { date?: Date | string }>
  startDate?: Date | string
  endDate?: Date | string
}

type StartNumbersDaysEvent = Pick<JsonDogEvent, 'startNumbersPublished'> & ClassDaysEvent

/**
 * The days a class runs, as day keys: one class entry per day, or the event's own days when it has
 * none. A classless span is capped: no trial runs longer, and an open-ended fixture (an end date
 * decades away) must not turn a render into a loop over ten thousand days.
 */
const CLASS_MAX_DAYS = 14

export const getClassDays = (event: ClassDaysEvent, eventClass?: string): DayKey[] => {
  const classes = event.classes ?? []
  const classDates = eventClass
    ? classes.filter((item) => item.class === eventClass).map((item) => item.date ?? event.startDate)
    : []
  if (classDates.length || !event.startDate) {
    return [...new Set(classDates.filter((date): date is Date | string => !!date).map(eventDayKey))]
  }

  const first = eventDayKey(event.startDate)
  const capped = addDays(first, CLASS_MAX_DAYS - 1)
  // An end before the start is still the one day; an end past the cap is cut at it.
  let last = eventDayKey(event.endDate ?? event.startDate)
  if (last < first) last = first
  if (last > capped) last = capped
  return eachDay(first, last)
}

const isStartNumbersPublishedClassMap = (
  startNumbersPublished: JsonDogEvent['startNumbersPublished']
): startNumbersPublished is Partial<Record<ClassKey, StartNumbersDayScope>> =>
  typeof startNumbersPublished === 'object' && startNumbersPublished !== null && !Array.isArray(startNumbersPublished)

/**
 * Start numbers ride the start list but publish separately (KOE-1006). A wholly absent flag means
 * published — every event before the flag put its numbers out with the list, and a deploy must not
 * pull them. But a class *missing from an existing map* was added after the flag existed, so it has
 * no legacy claim and stays unpublished until the secretary releases it (KOE-1266).
 */
export const getStartNumbersDayScope = (
  { startNumbersPublished }: Pick<JsonDogEvent, 'startNumbersPublished'>,
  eventClass?: string
): StartNumbersDayScope => {
  if (!isStartNumbersPublishedClassMap(startNumbersPublished)) return startNumbersPublished ?? true
  return eventClass ? (startNumbersPublished[eventClass] ?? false) : false
}

/** The half of a day that draws on its own (KOE-1430): the morning or the afternoon, never a whole day. */
export type StartNumbersTime = Extract<RegistrationTime, 'ap' | 'ip'>

const START_NUMBERS_TIMES: readonly StartNumbersTime[] = ['ap', 'ip']

/** The same list, wide enough to be asked about any value without asserting what it is. */
const START_NUMBERS_TIME_VALUES: readonly unknown[] = START_NUMBERS_TIMES

export const isStartNumbersTime = (value: unknown): value is StartNumbersTime =>
  START_NUMBERS_TIME_VALUES.includes(value)

/**
 * The stored form of one slot of a class's numbers: the day key alone for a whole day, or the day
 * key and the time for one half of it (KOE-1430). A day with no halves (`kp`) only ever has the key.
 */
export const startNumbersSlotKey = (date: Date | string, time?: RegistrationTime) => {
  const day = eventDayKey(date)
  return isStartNumbersTime(time) ? `${day}/${time}` : day
}

/**
 * A scope list as slot keys: the day keys and the half-day keys as they are stored. Between 3.9.2026
 * (5a4c9e57) and 28.9.2026 (b4e4ed68) an event save could carry a browser's copy of the list, whose
 * days the JSON reviver of the time had turned into dates that went back as ISO timestamps; such an
 * entry is read as the Finnish day it names (KOE-1546).
 */
const scopeSlotKeys = (scope: string[]) =>
  scope.map((entry) => (entry.includes('T') ? (storedDayKey(entry) ?? entry) : entry))

/** Only the whole days of a scope list: a half-day entry does not make its day published. */
const scopeDayKeys = (scope: string[]) => scopeSlotKeys(scope).filter((key) => !key.includes('/'))

/** A scope of published days, the start numbers' or the results': every day, none, or the listed ones. */
type DayScope = StartNumbersDayScope | ResultsDayScope

/** Whether a scope covers the day: a list by its whole days, a plain flag every day alike. */
const scopeHasDay = (scope: DayScope, date: DayInput) =>
  Array.isArray(scope) ? !!date && scopeDayKeys(scope).includes(eventDayKey(date)) : scope

/** Whether a scope covers every one of the days; a list covers nothing of a class without days. */
const scopeHasEveryDay = (scope: DayScope, days: string[]) => {
  if (!Array.isArray(scope)) return scope

  const published = scopeDayKeys(scope)
  return days.length > 0 && days.every((day) => published.includes(day))
}

/** The keys a scope covers, `true` standing for every one of the days. */
export const scopeKeys = (scope: DayScope, days: string[]): string[] => {
  if (Array.isArray(scope)) return scopeSlotKeys(scope)
  return scope ? days : []
}

/** One whole day published or hidden in a list of keys; nothing else in the list moves. */
export const withDayKey = (keys: string[], day: string, published: boolean) =>
  published ? [...keys, day] : keys.filter((key) => key !== day)

/** Keys in order and without repeats. */
const sortedDayKeys = (keys: string[]) => [...new Set(keys)].sort((a, b) => a.localeCompare(b))

/**
 * A list of keys folded back into the stored scope: in order and without repeats, `true` once it
 * covers every day and `false` once it is empty. A class published day by day therefore ends up
 * stored as it was before day lists existed.
 */
export const foldDayScope = (keys: string[], days: string[]): DayScope => {
  const next = sortedDayKeys(keys)
  if (next.length === 0) return false
  if (days.every((day) => next.includes(day))) return true
  return next
}

/** Whether the numbers of one day of the class (or of a classless event) are out (KOE-1304). */
export const isStartNumbersPublishedForDay = (
  event: Pick<JsonDogEvent, 'startNumbersPublished'>,
  eventClass: string | undefined,
  date: DayInput
) => scopeHasDay(getStartNumbersDayScope(event, eventClass), date)

/**
 * Whether the numbers of one slot are out (KOE-1430): the whole day counts, and so does the half the
 * slot runs in. A slot without a half — a day with no morning and afternoon — only has the day.
 */
export const isStartNumbersPublishedForSlot = (
  event: Pick<JsonDogEvent, 'startNumbersPublished'>,
  eventClass: string | undefined,
  date: DayInput,
  time?: RegistrationTime
) => {
  const scope = getStartNumbersDayScope(event, eventClass)
  if (!Array.isArray(scope)) return scope
  if (!date) return false

  const keys = scopeSlotKeys(scope)
  return (
    keys.includes(eventDayKey(date)) || (isStartNumbersTime(time) && keys.includes(startNumbersSlotKey(date, time)))
  )
}

/** Whether the class's numbers are out for every day it runs: a day list only counts once it is complete. */
export const isStartNumbersPublishedForClass = (event: StartNumbersDaysEvent, eventClass?: string) =>
  scopeHasEveryDay(getStartNumbersDayScope(event, eventClass), getClassDays(event, eventClass))

/** The days of the class whose numbers are out, for telling a partly published class apart (KOE-1304). */
export const getPublishedStartNumbersDays = (event: StartNumbersDaysEvent, eventClass?: string): string[] => {
  const scope = getStartNumbersDayScope(event, eventClass)
  const days = getClassDays(event, eventClass)
  if (Array.isArray(scope)) {
    const published = scopeDayKeys(scope)
    return days.filter((day) => published.includes(day))
  }
  return scope ? days : []
}

export interface PublishedStartNumbersSlot {
  /** The day, in the event's time zone. */
  date: DayKey
  /** The half of the day that is out on its own; absent when the whole day is (KOE-1430). */
  time?: StartNumbersTime
}

/**
 * What is out of the class, slot by slot and in day order: a whole day as its day, a day out by
 * halves as each half (KOE-1430). This is what the panel's caption lists for a partly published class.
 */
export const getPublishedStartNumbersSlots = (
  event: StartNumbersDaysEvent,
  eventClass?: string
): PublishedStartNumbersSlot[] => {
  const scope = getStartNumbersDayScope(event, eventClass)
  const days = getClassDays(event, eventClass)
  if (!Array.isArray(scope)) return scope ? days.map((date) => ({ date })) : []

  const keys = scopeSlotKeys(scope)
  return days.flatMap((date) => {
    if (keys.includes(date)) return [{ date }]
    return START_NUMBERS_TIMES.filter((time) => keys.includes(startNumbersSlotKey(date, time))).map((time) => ({
      date,
      time,
    }))
  })
}

/**
 * The halves a day of the class runs in, from the dogs placed on it: the morning and the afternoon
 * a trial draws separately (KOE-1430). A day whose dogs have no half, or only one, is not split —
 * there is nothing to publish apart from the day itself. The caller passes the dogs of one class.
 */
export const getStartNumbersDayTimes = (
  registrations: ReadonlyArray<{ group?: { date?: Date | string; time?: RegistrationTime } }>,
  date: Date | string
): StartNumbersTime[] => {
  const day = eventDayKey(date)
  const times = new Set<StartNumbersTime>()
  for (const { group } of registrations) {
    if (group?.date && isStartNumbersTime(group.time) && eventDayKey(group.date) === day) {
      times.add(group.time)
    }
  }
  const split = START_NUMBERS_TIMES.filter((time) => times.has(time))
  return split.length > 1 ? split : []
}

type StartNumbersEvent = Pick<JsonDogEvent, 'state' | 'startListPublished' | 'startNumbersPublished'>

/** Numbers can only be public on a published list: the list is the numbers' only transport. */
export const isStartNumbersAvailableForClass = (
  event: StartNumbersEvent & EventVitals,
  eventClass: Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }
) =>
  isStartListAvailableForClass(event, eventClass) &&
  isStartNumbersPublishedForDay(event, eventClass.class, eventClass.date ?? event.startDate)

export const isStartNumbersAvailable = (
  event: StartNumbersEvent &
    EventVitals &
    EventDates & {
      classes?: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'> & { date?: Date | string }>
    }
) => {
  if (event.classes?.length) {
    return event.classes.some((eventClass) => isStartNumbersAvailableForClass(event, eventClass))
  }

  return isStartListAvailable(event) && isStartNumbersPublishedForClass(event)
}

export const isStartNumbersAvailableForRegistration = (
  event: StartNumbersEvent & AvailabilityEvent,
  registration: AvailabilityRegistration
) => {
  if (!isStartListAvailableForRegistration(event, registration)) return false

  const classes = event.classes ?? []
  const { time } = registration.group
  const date = registration.group.date ?? event.startDate
  if (!registration.class || classes.length === 0) return isStartNumbersPublishedForSlot(event, undefined, date, time)

  const eventClass = findRegistrationClass(event, registration)

  return eventClass ? isStartNumbersPublishedForSlot(event, eventClass.class, eventClass.date ?? date, time) : false
}

export const getStartNumbersPublishedClassMap = ({
  classes,
  startNumbersPublished,
}: Pick<JsonDogEvent, 'startNumbersPublished'> & {
  classes: Array<Pick<JsonDogEvent['classes'][number], 'class'>>
}): Partial<Record<ClassKey, StartNumbersDayScope>> => {
  const existingMap = isStartNumbersPublishedClassMap(startNumbersPublished) ? startNumbersPublished : {}
  // The absent-means-published default (above) carries into the expanded map, but a class missing
  // from an existing map is post-feature and starts unpublished (KOE-1266).
  const defaultPublished = isStartNumbersPublishedClassMap(startNumbersPublished)
    ? false
    : startNumbersPublished !== false
  const result: Partial<Record<ClassKey, StartNumbersDayScope>> = {}

  for (const eventClass of classes) {
    result[eventClass.class] = existingMap[eventClass.class] ?? defaultPublished
  }

  return result
}

/** A classless event's list is out and its trial has run, so its published days can be read. */
const isClasslessResultsOpen = (event: ResultsAvailabilityEvent) =>
  isStartListAvailable(event) && canPublishResults(event.state, event)

/**
 * Whether any results can be read on the public start list page: some class day whose list and results
 * are both public, the same class for both. A list public in one class and results in another show
 * nothing. A classless event (NOU, NOME-A) publishes its results as one scope for the whole event
 * (KOE-1464), any day of which will do here.
 */
export const hasAvailableResults = (event: ResultsAvailabilityEvent): boolean => {
  if (event.classes?.length) return event.classes.some((eventClass) => isResultsAvailableForClass(event, eventClass))

  const scope = getResultsDayScope(event)
  return isClasslessResultsOpen(event) && (Array.isArray(scope) ? scope.length > 0 : scope)
}

/**
 * Whether this dog's result may be shown.
 *
 * Gated on its own class and nothing else: a start list can be public long before any result is, so an
 * unpublished result must not ride out on the back of a published list.
 */
export const isResultsAvailableForRegistration = (
  event: ResultsAvailabilityEvent & AvailabilityEvent,
  registration: AvailabilityRegistration
) => {
  if (!event.classes?.length) {
    // A classless event publishes day by day too: the dog's own day decides (KOE-1510).
    const date = registration.group.date ?? event.startDate
    return isClasslessResultsOpen(event) && isResultsPublishedForDay(event, undefined, date)
  }

  const eventClass = findRegistrationClass(event, registration)

  return eventClass ? isResultsAvailableForClass(event, eventClass) : false
}

export const isStartListPublishedForClass = (event: Pick<JsonDogEvent, 'startListPublished'>, eventClass: string) =>
  isStartListPublishedClassMap(event.startListPublished)
    ? event.startListPublished[eventClass] === true
    : event.startListPublished !== false

export const isStartListPublishedClassMap = (
  startListPublished: JsonDogEvent['startListPublished']
): startListPublished is Partial<Record<ClassKey, boolean>> =>
  typeof startListPublished === 'object' && startListPublished !== null

/** A class entry whose own state has not reached the invitations. */
const isHeldAtPicking = (eventClass: Pick<JsonDogEvent['classes'][number], 'state'>) =>
  eventClass.state !== undefined && !canPublishStartList(eventClass.state)

/**
 * The event's start list flag as a full per-class map. A class missing from an existing map is
 * unpublished; an event-level boolean covers every class but one held at 'picked' by its own state
 * (KOE-1509); an absent flag is read class by class by the
 * public list's rule, so expanding it never publishes a class the workflow did not carry to 'invited'
 * (KOE-1465). A class running on several days is read from its first entry, as the panel reads it.
 */
export const getStartListPublishedClassMap = (
  event: Pick<JsonDogEvent, 'state' | 'startListPublished'> &
    EventVitals & {
      classes: Array<Pick<JsonDogEvent['classes'][number], 'class' | 'state'>>
    }
): Partial<Record<ClassKey, boolean>> => {
  const { classes, startListPublished } = event
  const result: Partial<Record<ClassKey, boolean>> = {}

  for (const eventClass of classes) {
    if (isStartListPublishedClassMap(startListPublished)) {
      result[eventClass.class] = startListPublished[eventClass.class] ?? false
    } else if (startListPublished === undefined) {
      result[eventClass.class] ??= isStartListAvailableForClass(event, eventClass)
    } else {
      // An event-wide true never opens a class held at 'picked' by its own state, but a map entry does
      // once the trial is over (KOE-1509): expanding it must not publish that class by itself. A class
      // with any entry past the picking keeps the flag.
      result[eventClass.class] ||= startListPublished && !isHeldAtPicking(eventClass)
    }
  }

  return result
}

/**
 * Whether the event may be deleted in the given stage (`dev`, `test` or `prod`; anything else is
 * read as prod). In prod only an event nobody can have entered yet goes: a draft, a tentative or a
 * cancelled one (KOE-1022). Dev lets any event go, and test also a copy imported from another
 * environment (`copiedFrom`), whatever its state (KOE-1640).
 */
export const isEventDeletable = (
  event: Partial<Pick<JsonDogEvent, 'copiedFrom' | 'state'>> | undefined,
  stage: string
): boolean => {
  if (!event) return false
  if (stage === 'dev') return true
  if (stage === 'test' && event.copiedFrom) return true
  return event.state === 'draft' || event.state === 'tentative' || event.state === 'cancelled'
}

/**
 * The year of the start date's Finnish day, or '' for no date or one without a calendar day (not an
 * instant, or the Kennel Club's year 1): stored rows are read through this, so it never throws.
 */
export const getEventSeason = (startDate?: Date | string): string => String(storedYear(startDate) ?? '')

export const isDetaultEntryStartDate = (date: DayKey | undefined, eventStartDate: DayKey) =>
  !date || defaultEntryStartDate(eventStartDate) === date
export const isDetaultEntryEndDate = (date: DayKey | undefined, eventStartDate: DayKey) =>
  !date || defaultEntryEndDate(eventStartDate) === date

/** The event's days, first to last. */
export const getEventDays = ({ startDate, endDate }: Pick<DogEvent, 'startDate' | 'endDate'>) =>
  eachDay(startDate, endDate)

/**
 * The form's classes, each once, in the event's order (`classOrder`, KOE-674): its own classes as the
 * secretary listed them, else ALO, AVO, VOI. A half-filled class has none yet.
 */
export const getUniqueEventClasses = (
  event: { classes?: readonly (Partial<Pick<EventClass, 'class'>> | null | undefined)[] | null } & ClassOrderOwner
) =>
  unique(event.classes?.map((c) => c?.class) ?? [])
    .filter((key): key is ClassKey => !!key)
    .sort(classOrder(event))

export const applySingleDayNowtGroups = <T extends object>(
  eventType: string | undefined,
  startDate: DayKey,
  endDate: DayKey,
  classes: readonly T[]
): T[] =>
  eventType === 'NOWT' && startDate === endDate
    ? classes.map((eventClass) => ({ ...eventClass, groups: ['kp'] }))
    : [...classes]

export const getEventClassesByDays = (event: Pick<DogEvent, 'startDate' | 'endDate' | 'classes'>) =>
  getEventDays(event).map((day) => ({
    classes: event.classes?.filter((c) => (c.date ?? event.startDate) === day) ?? [],
    day,
  }))

/** A group's key from its Finnish day and its time. */
export const groupKeyOf = (day: DayKey, time: RegistrationDate['time']) => `${day}-${time}`

/** The groups an entry is placed in by default: the type's halves, the whole day only where it has no halves. */
export const defaultRegistrationGroups = (eventTypeGroups: readonly RegistrationTime[]): RegistrationTime[] =>
  eventTypeGroups.length > 1 ? eventTypeGroups.filter((g) => g !== 'kp') : [...eventTypeGroups]

/** What the groups of a trial are read from: its class days with their groups, or its days and dates. */
type GroupsOwner = Pick<PublicDogEvent, 'classes' | 'endDate' | 'startDate' | 'dates'>

/**
 * The days and halves a trial's entries are placed in, one class's or the whole trial's: each class day
 * with its groups, else the type's default ones (`defaultGroups`), each day and half once. Without classes
 * the trial's own dates, else each day with the default groups. The class view and the teams page read
 * the groups by this one rule.
 */
export const adminRegistrationDates = (
  event: GroupsOwner,
  defaultGroups: readonly RegistrationTime[],
  eventClass?: string
): RegistrationDate[] => {
  if (event.classes?.length) {
    const dates = event.classes
      .filter((c) => (eventClass ? c.class === eventClass : true))
      .flatMap((c) => (c.groups ?? defaultGroups).map((time) => ({ date: c.date, time })))
    // Classes that run the same day share the day group - its key carries no class - so without a
    // class filter the same day would otherwise come back once per class (KOE-912).
    const seen = new Set<string>()
    return dates.filter((date) => {
      const key = eventRegistrationDateKey(date)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  if (event.dates) return event.dates

  return getEventDays(event).flatMap((date) => defaultGroups.map((time) => ({ date, time })))
}

/** A group's key: its day and its time. */
export const eventRegistrationDateKey = (rd: RegistrationDate) => groupKeyOf(rd.date, rd.time)

export function sanitizeDogEvent(event: JsonDogEvent): SanitizedJsonPublicDogEvent
export function sanitizeDogEvent(event: ConfirmedEvent): SanitizedPublicConfirmedDogEvent
export function sanitizeDogEvent(event: DogEvent): SanitizedPublicDogEvent
export function sanitizeDogEvent(event: Patch<JsonDogEvent>): Patch<SanitizedJsonPublicDogEvent>
export function sanitizeDogEvent(event: Patch<DogEvent>): Patch<SanitizedPublicDogEvent>
export function sanitizeDogEvent(
  event: DogEvent | JsonDogEvent | Patch<JsonDogEvent> | Patch<DogEvent>
):
  | SanitizedPublicDogEvent
  | SanitizedJsonPublicDogEvent
  | Patch<SanitizedJsonPublicDogEvent>
  | Patch<SanitizedPublicDogEvent> {
  const {
    createdBy: _createdBy,
    deletedAt: _deletedAt,
    deletedBy: _deletedBy,
    headquarters: _headquarters,
    kcId: _kcId,
    kcGuid: _kcGuid,
    kcEvent: _kcEvent,
    kcState: _kcState,
    invitationAttachment: _invitationAttachment,
    invitationAttachmentHistory: _invitationAttachmentHistory,
    invitationAttachments: _invitationAttachments,
    modifiedBy: _modifiedBy,
    organizerId: _organizerId,
    registrationGroupsLock: _registrationGroupsLock,
    registrationPaymentsLock: _registrationPaymentsLock,
    secretary: _secretary,
    official: _official,
    teams: _teams,
    turns,
    ...publicFields
  } = event

  // The public face of the live timeline: the stored spans without their registration ids (KOE-1259).
  // The guard narrows away the partial shapes a Patch could in principle carry; turn patches always
  // hold complete spans, so nothing real is dropped. The map cannot carry the Json/Date correlation
  // of the three overload shapes through TypeScript, so this one boundary conversion re-asserts what
  // the overload signatures promise: string-dated turns for the Json shapes, Date-dated for the rest.
  if (!turns) return publicFields
  const storedTurns: readonly unknown[] = turns
  const liveTurns = storedTurns.filter(isStoredStationTurn).map(toPublicStationTurn)
  return { ...publicFields, liveTurns } as SanitizedJsonPublicDogEvent | SanitizedPublicDogEvent
}

const groupDates = (dates: RegistrationDate[]): Map<DayKey, RegistrationTime[]> =>
  dates.reduce((acc, cur) => {
    if (!cur.time) return acc
    const group = acc.get(cur.date) ?? []
    group.push(cur.time)
    acc.set(cur.date, group)
    return acc
  }, new Map<DayKey, RegistrationTime[]>())

const resolveTimes = (newTimes: RegistrationTime[], oldTimes?: RegistrationTime[]): RegistrationTime[] => {
  // 'kp' is a special group that can not exist with other groups
  if (newTimes.includes('kp')) {
    if (newTimes.length > 1 && oldTimes?.includes('kp')) {
      // for those dates that previously included 'kp' and now include something more, remove 'kp'
      return newTimes.filter((t) => t !== 'kp')
    } else {
      // othervice keep only 'kp'
      return ['kp']
    }
  }
  return newTimes
}

export const applyNewGroupsToDogEventClass = (
  { classes }: Pick<DogEvent, 'classes'>,
  eventClass: ClassKey,
  defaultGroups: RegistrationTime[],
  newDates: RegistrationDate[]
): Pick<DogEvent, 'classes' | 'dates'> => {
  const newByDate = groupDates(newDates)
  const newClasses = classes.map((c) => ({
    ...c,
    groups: c.class === eventClass ? [] : (c.groups ?? defaultGroups),
  }))

  for (const [day, newTimes] of newByDate) {
    const nc = newClasses.find((c) => c.class === eventClass && c.date === day)
    if (!nc) continue
    const oc = classes.find((c) => c.class === eventClass && c.date === day)
    nc.groups = resolveTimes(newTimes, oc?.groups)
  }

  // for dates that do not have any times selected, use defaults or 'kp' if last removed value vas something else than 'kp'
  for (const nc of newClasses) {
    if (!nc.groups.length) {
      if (classes.find((c) => c.class === nc.class && c.date === nc.date)?.groups?.filter((t) => t !== 'kp').length)
        nc.groups = ['kp']
      else nc.groups = [...defaultGroups]
    }
  }

  return { classes: newClasses, dates: undefined }
}

export const applyNewGroupsToDogEventDates = (
  { dates, startDate, endDate }: Pick<DogEvent, 'dates' | 'startDate' | 'endDate'>,
  defaultGroups: RegistrationTime[],
  newDates: RegistrationDate[]
): Pick<DogEvent, 'classes' | 'dates'> => {
  const eventDays = getEventDays({ endDate, startDate })
  const oldByDate = groupDates(dates ?? [])
  const newByDate = groupDates(newDates)
  const finalDates: RegistrationDate[] = []

  for (const [date, newTimes] of newByDate) {
    if (!eventDays.includes(date)) continue
    resolveTimes(newTimes, oldByDate.get(date)).forEach((time) => {
      finalDates.push({ date, time })
    })
  }
  // for dates that do not have any times selected, use defaults or 'kp' if last removed value vas something else than 'kp'
  for (const date of eventDays) {
    if (!newByDate.get(date)?.length) {
      if (oldByDate.get(date)?.filter((t) => t !== 'kp').length) finalDates.push({ date, time: 'kp' })
      else
        defaultGroups.forEach((time) => {
          finalDates.push({ date, time })
        })
    }
  }

  finalDates.sort((a, b) =>
    a.date === b.date ? (a.time?.localeCompare(b.time ?? '') ?? 0) : a.date.localeCompare(b.date)
  )

  return { classes: [], dates: finalDates }
}

/**
 * The places per day of an event moved `days` calendar days, as a copy moves its days. A key that is
 * not a day has no day to move to and is left out.
 */
export const shiftPlacesPerDay = (placesPerDay: Record<string, number>, days: number): Record<string, number> => {
  const shifted: Record<string, number> = {}
  Object.entries(placesPerDay).forEach(([day, places]) => {
    if (isDayKey(day)) shifted[addDays(day, days)] = places
  })
  return shifted
}

/**
 * A team competition's settings with its counted days moved `days` calendar days, as a copy moves its
 * days (KOE-1726). Settings without counted days are given back as they are.
 */
export const shiftTeamDays = (teamCompetition: TeamCompetition, days: number): TeamCompetition =>
  teamCompetition.days
    ? { ...teamCompetition, days: teamCompetition.days.map((day) => addDays(day, days)) }
    : teamCompetition

/** What the rule of the question for the team reads of an event: its type and whether it asks. */
type TeamQuestionOwner = Partial<Pick<JsonDogEvent, 'eventType'>> & {
  teamCompetition?: Pick<TeamCompetition, 'askAtEntry'> | null
}

/**
 * Whether a trial may have its entry form ask for the dog's team (KOE-1761): an unofficial trial may. An
 * official one keeps a question it had stored `before` the save under the same type, set when any type
 * could ask. The one rule for the event form, its save and a copy. The save knows an official type by its
 * name; the form also by the type table's `official` mark.
 */
export const mayAskTeam = (event: TeamQuestionOwner, before?: TeamQuestionOwner, official?: boolean): boolean =>
  !isOfficialEventType(event.eventType, official) ||
  (!!before?.teamCompetition?.askAtEntry && before.eventType === event.eventType)

/** The competition's settings without the question for the team; none where it was the only one. */
export const withoutTeamQuestion = <T extends Pick<TeamCompetition, 'askAtEntry'>>(
  teamCompetition: T
): Omit<T, 'askAtEntry'> | undefined => {
  const { askAtEntry: _askAtEntry, ...rest } = teamCompetition
  return Object.keys(rest).length ? rest : undefined
}

/**
 * The posts moved `days` calendar days, as a copy moves its days (KOE-1563) and an event save moves the
 * posts with the trial's start (KOE-1741). A post whose day is not a day key has no day to move to and
 * stays as it is.
 */
export const shiftStations = <T extends { date: string }>(stations: readonly T[], days: number): T[] =>
  stations.map((station): T => (isDayKey(station.date) ? { ...station, date: addDays(station.date, days) } : station))

/** A trial's days, from its first to its last. */
export interface TrialDays {
  startDate: DayKey
  endDate: DayKey
}

/**
 * Whether a day is one of the trial's, from its start to its end. A day that is no day key, or a trial
 * whose days are none (a stored row the day migration could not read, KOE-1547), has no day to judge it
 * by, so it is always one.
 */
const onTrialDays = ({ startDate, endDate }: TrialDays, day: DayKey): boolean =>
  ![day, startDate, endDate].every(isDayKey) || (startDate <= day && day <= endDate)

/**
 * Where a day kept for the trial goes when the trial's days change: the day, or undefined when it is taken away.
 * `stored` says whether the day still is the one stored for it.
 */
export type DayFollower = (day: DayKey, stored: boolean) => DayKey | undefined

/**
 * The one rule by which what an event keeps by day follows the trial's days (KOE-1741, KOE-1752), as the
 * event form moves the classes (`updateClassDates`): a day still the stored one moves as many days as the
 * start did, a day the save gave itself stays, and a day the trial does not have is taken away. A stored
 * day the stored days had already left behind is taken away before anything moves, never moved into
 * view. Without stored days (a create) nothing moves. `isTrialDay` is the test of a trial's days, its
 * start to its end unless the data counts another set (the class days of a team competition).
 */
export const followTrialDays = <E extends TrialDays>(
  before: E | undefined,
  after: E,
  isTrialDay: (event: E, day: DayKey) => boolean = onTrialDays
): DayFollower => {
  const shift =
    before && isDayKey(before.startDate) && isDayKey(after.startDate)
      ? daysBetween(before.startDate, after.startDate)
      : 0
  return (day, stored) => {
    if (before && stored && !isTrialDay(before, day)) return undefined
    const moved = stored && isDayKey(day) ? addDays(day, shift) : day
    return isTrialDay(after, moved) ? moved : undefined
  }
}

/** The day groups of a classless trial once they have followed its days (`followTrialDays`, KOE-1752). */
export const datesFollowingDays = <T extends { date: DayKey }>(
  dates: readonly T[],
  follow: DayFollower,
  stored: boolean
): T[] =>
  dates.flatMap((group): T[] => {
    const date = follow(group.date, stored)
    return date === undefined ? [] : [{ ...group, date }]
  })

/**
 * The places per day once they have followed the trial's days (`followTrialDays`, KOE-1752). A key that is
 * not a day has no day to follow, and no day reads its places, so it is left out, as a copy leaves it.
 */
export const placesFollowingDays = (
  placesPerDay: Readonly<Record<string, number>>,
  follow: DayFollower,
  stored: boolean
): Record<string, number> => {
  const followed: Record<string, number> = {}
  Object.entries(placesPerDay).forEach(([day, places]) => {
    const moved = isDayKey(day) ? follow(day, stored) : undefined
    if (moved !== undefined) followed[moved] = places
  })
  return followed
}

/** What `resetCopiedEvent` writes and removes of an event, stored or parsed alike. */
type CopiedEvent = Pick<
  JsonDogEvent,
  | 'classes'
  | 'copiedFrom'
  | 'entryOrigEndDate'
  | 'qualificationStartDate'
  | 'resultsPublished'
  | 'startListPublished'
  | 'startNumbersPublished'
  | 'state'
> &
  Parameters<typeof stripKennelliittoLink>[0] &
  Parameters<typeof stripInvitationAttachments>[0]

/**
 * Makes a copied event a draft that nothing has been done to yet. Both copies within an environment,
 * the plain one and the one with its registrations, start from this, so neither carries a state the
 * other clears (KOE-1780).
 */
export const resetCopiedEvent = (copy: CopiedEvent): void => {
  copy.state = 'draft'
  // A class still picked or invited would mail the dogs lifted from the reserve list of the copy.
  for (const eventClass of copy.classes) delete eventClass.state
  // Publish decisions belong to the source event's runs, not the copy, and for numbers and results
  // an inherited flag would skip the whole decision, since absent means published for a start list
  // that predates the flag and a copied `resultsPublished` would advertise results that do not exist.
  copy.startListPublished = false
  copy.startNumbersPublished = false
  delete copy.resultsPublished
  // The link to a Kennelliitto trial belongs to the event it was made for (KOE-1534): a second event
  // with the same GUID would send its results to the original's trial.
  stripKennelliittoLink(copy)
  // The invitation attachments were written for the source's dates and instructions (KOE-1564).
  stripInvitationAttachments(copy)
  delete copy.entryOrigEndDate
  // A NOME-B SM's ranking period starts where the previous trial's entry closed: worked out for the copy
  // from its own entry, and only when absent.
  delete copy.qualificationStartDate
  // A copy made here is this environment's own event, not a copy from another one (KOE-1639)
  delete copy.copiedFrom
}

export const copyDogEvent = (event: DogEvent, now = new Date()): DogEvent => {
  const copy = structuredClone(event)
  const origStartDay = event.startDate
  const newStartDay = newEventStartDay(now, TIME_ZONE)
  const shift = daysBetween(origStartDay, newStartDay)
  /** The day, moved along with the start. */
  const moved = (date: DayKey) => addDays(date, shift)
  const days = daysBetween(origStartDay, copy.endDate)

  copy.id = ''
  copy.name = `Kopio - ${copy.name ?? ''}`
  resetCopiedEvent(copy)
  // The draft's own time, not the source's last save (KOE-1782)
  copy.modifiedAt = now
  copy.entries = copy.members = 0

  copy.classes.forEach((c) => {
    c.entries = c.members = 0
    if (c.date) {
      c.date = moved(c.date)
    }
  })

  copy.dates?.forEach((d) => {
    d.date = moved(d.date)
  })
  // The posts move with their days (KOE-1563).
  if (copy.stations) copy.stations = shiftStations(copy.stations, shift)

  if (event.placesPerDay) copy.placesPerDay = shiftPlacesPerDay(event.placesPerDay, shift)
  // The days a team competition counts move with their days (KOE-1726).
  if (event.teamCompetition) copy.teamCompetition = shiftTeamDays(event.teamCompetition, shift)
  // The save of an official copy would drop the question for the team, so the form never shows it on (KOE-1761).
  if (copy.teamCompetition && !mayAskTeam(copy)) copy.teamCompetition = withoutTeamQuestion(copy.teamCompetition)

  const newDates = newEventDates(now)
  copy.startDate = newDates.startDate
  copy.endDate = addDays(newStartDay, days)
  copy.entryStartDate = newDates.entryStartDate
  copy.entryEndDate = newDates.entryEndDate
  copy.season = getEventSeason(newDates.startDate)
  // The copy starts without entries, so the source's teams would name dogs it does not hold (KOE-1714).
  delete copy.teams

  return copy
}

/** The invitation attachments of an event: the general one, the per-class ones and every version uploaded. */
const INVITATION_ATTACHMENT_FIELDS = [
  'invitationAttachment',
  'invitationAttachmentHistory',
  'invitationAttachments',
] as const

/**
 * Removes the invitation attachments. An attachment is written for the event it was uploaded to, its
 * dates and instructions, so a copy in the same environment starts without one (KOE-1564), and
 * replacing an attachment on the copy cannot delete a file the source still serves.
 */
const stripInvitationAttachments = <
  T extends { invitationAttachment?: unknown; invitationAttachmentHistory?: unknown; invitationAttachments?: unknown },
>(
  event: T
): T => {
  for (const field of INVITATION_ATTACHMENT_FIELDS) delete event[field]
  return event
}

/** What links an event to its Kennelliitto trial: the GUID, the old integer id and the snapshot of the trial. */
export const KENNELLIITTO_LINK_FIELDS = ['kcEvent', 'kcGuid', 'kcId', 'kcState'] as const

/**
 * Removes the link to a Kennelliitto trial. A copy of an event is not the event the link was made
 * for, and a GUID names a trial in one environment only (KOE-1534). The state last read from the
 * trial goes with it.
 */
export const stripKennelliittoLink = <
  T extends { kcEvent?: unknown; kcGuid?: unknown; kcId?: unknown; kcState?: unknown },
>(
  event: T
): T => {
  for (const field of KENNELLIITTO_LINK_FIELDS) delete event[field]
  return event
}
