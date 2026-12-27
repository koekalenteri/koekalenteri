import type {
  AuditRecord,
  CollectionResponse,
  Dog,
  DogEvent,
  DuplicatePaymentEntry,
  EmailTemplate,
  EventResult,
  EventResultConflict,
  EventResultsResponse,
  EventResultTask,
  EventType,
  InvitationAttachmentVersion,
  JsonAuditRecord,
  JsonDog,
  JsonDogEvent,
  JsonDuplicatePaymentEntry,
  JsonEmailTemplate,
  JsonEventResult,
  JsonEventResultConflict,
  JsonEventResultsResponse,
  JsonEventResultTask,
  JsonEventType,
  JsonInvitationAttachmentVersion,
  JsonKcResult,
  JsonKcState,
  JsonLastEmail,
  JsonManualTestResult,
  JsonPublicDog,
  JsonPublicDogEvent,
  JsonPublicRegistration,
  JsonPublicStationTurn,
  JsonQualifyingResult,
  JsonRefundRegistration,
  JsonRegistration,
  JsonRegistrationTransaction,
  JsonStationEntry,
  JsonStationEntryConflict,
  JsonStationEntryDog,
  JsonStationEntryResponse,
  JsonStationEventResult,
  JsonStationEventResultTask,
  JsonStationStoredResult,
  JsonStationTurn,
  JsonStationTurnPhase,
  JsonStoredEventResult,
  JsonTestResult,
  JsonUser,
  KcResult,
  KcState,
  LastEmail,
  ManualTestResult,
  Patch,
  PublicDog,
  PublicDogEvent,
  PublicRegistration,
  PublicStationTurn,
  QualifyingResult,
  RefundRegistration,
  Registration,
  StationEntry,
  StationEntryConflict,
  StationEntryDog,
  StationEntryResponse,
  StationEventResult,
  StationEventResultTask,
  StationStoredResult,
  StationTurn,
  StationTurnPhase,
  StoredEventResult,
  TestResult,
  Transaction,
  User,
} from '../types'
import { localCalendarDayOf } from './day'
import { storedDayKey } from './event'
import { legacyEventDay, rekeyDogDays, rekeyEventDays, rekeyRegistrationDays } from './storedDays'

/**
 * The boundary between what crosses the wire (an API response, a WebSocket message, a value read
 * back from browser storage) and the browser model (KOE-1546). On the wire every instant and every
 * day is a string; in the model the named instants are `Date`s and the days the day keys they came as
 * (KOE-1547). A converter per type makes them so, from the field's name, never from what a value looks
 * like: a cancellation reason the entrant typed as "2024-05-01" stays the text it is.
 *
 * Which fields a converter must name is checked by the compiler: `Spec` lists every key of the model
 * whose type holds a `Date` anywhere, so a converter that forgets one does not compile, and the wire
 * type must hold no `Date` at all, so a model type cannot pose as its own wire shape.
 */

/** `true` when a value of this type holds a `Date` anywhere inside it. */
export type HoldsDate<T> = T extends Date
  ? true
  : T extends readonly (infer U)[]
    ? HoldsDate<U>
    : T extends (...args: never[]) => unknown
      ? false
      : T extends object
        ? true extends { [K in keyof T]-?: HoldsDate<NonNullable<T[K]>> }[keyof T]
          ? true
          : false
        : false

/** The keys of the model whose type holds a `Date`: the ones a converter has to name. */
type DateKeys<M> = { [K in keyof M]-?: true extends HoldsDate<NonNullable<M[K]>> ? K : never }[keyof M]

/** What a converter does to one field: the wire value in, the model value out. */
type Rule<JV, MV> = (value: JV) => MV

/**
 * A converter's field list: one rule for every key of the model that holds a `Date`, typed from the
 * wire value to the model value. A key missing from the list is a type error. Another key may have a
 * rule too, typed the same way, where the model reads its wire value differently: a result without a day
 * is stored with an empty date, which the model holds as none (KOE-1548).
 */
type Spec<J extends object, M extends object> = {
  [K in DateKeys<M>]-?: K extends keyof J ? Rule<NonNullable<J[K]>, NonNullable<M[K]>> : never
} & { [K in Exclude<keyof M, DateKeys<M>>]?: K extends keyof J ? Rule<NonNullable<J[K]>, M[K]> : never }

/** A spec is only accepted for a wire type that holds no `Date`: a model type cannot stand in for one. */
type WireSpec<J extends object, M extends object> = true extends HoldsDate<J> ? never : Spec<J, M>

/** A key the spec names that the model does not have, whether written out or spread in. */
type StrayKeys<S, M> = { [K in Exclude<keyof S, keyof M>]: never }

/**
 * The converter a value read back from browser storage needs: required when the model holds a `Date`,
 * which the JSON holds as a string, and not there when it does not, since such a model is its own JSON.
 */
export type ReviveOption<T, J> = true extends HoldsDate<T> ? { revive: (stored: J) => T } : { revive?: never }

/**
 * What a converter answers an input with: the model for the whole wire shape, else the same partial
 * or patch of it. An untyped input (a parsed WebSocket message) is taken for the whole shape.
 */
type Converted<I, J, M extends object> = 0 extends 1 & I
  ? M
  : I extends J
    ? M
    : I extends Partial<J>
      ? Partial<M>
      : Patch<M>

/**
 * A converter from the wire shape to the model, and from a partial or a patch of the wire shape to
 * the same partial or patch of the model: only the fields present are converted.
 */
type Converter<J extends object, M extends object> = <I extends Patch<J>>(json: I) => Converted<I, J, M>

type LooseRule = (value: unknown) => unknown

/**
 * A field is converted when it is there: an explicit `undefined` stays absent, and `null` stays
 * `null`, because a patch deletes a field with it and a response may answer a field with it.
 */
const isPresent = (value: unknown): boolean => value !== undefined && value !== null

/** An ISO instant as a `Date`. */
export const timestamp = (value: string): Date => new Date(value)

/**
 * `converter<J, M>()(spec)`: the wire and model types first, the spec in a call of its own, so that
 * the spec's own keys are seen (a stray key spread in from a shared rule set is an error too).
 */
export const converter =
  <J extends object, M extends object>() =>
  <S extends WireSpec<J, M>>(spec: S & StrayKeys<S, M>): Converter<J, M> => {
    // Every rule was typed against its own field where the spec was written; here each is applied to
    // whatever the server sent under that name, which the compiler cannot relate back to the rule.
    const rules = Object.entries(spec) as Array<[string, LooseRule]>

    function convert<I extends Patch<J>>(json: I): Converted<I, J, M>
    function convert(json: object): object {
      const result: Record<string, unknown> = { ...json }
      for (const [key, rule] of rules) {
        const value = result[key]
        if (isPresent(value)) result[key] = rule(value)
      }
      return result
    }

    return convert
  }

/** The rule for a list: each element converted, a `null` or missing element left as it is. */
export const arrayOf =
  <J extends object, M extends object>(convert: (value: J) => M) =>
  (values: readonly J[]): M[] =>
    values.map((value) => (value === null || value === undefined ? value : convert(value)))

/** The rule for a map: each entry converted, a `null` entry left as it is. */
export const recordOf =
  <J extends object, M extends object>(convert: (value: J) => M) =>
  (values: Readonly<Record<string, J>>): Record<string, M> =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        value === null || value === undefined ? value : convert(value),
      ])
    )

/** A collection response, full or incremental, with every item converted. */
export const toCollection = <J, M>(response: CollectionResponse<J>, convert: (item: J) => M): CollectionResponse<M> =>
  Array.isArray(response) ? response.map(convert) : { ...response, items: response.items.map(convert) }

/*
 * The converters, one per type the browser holds.
 */

const dbRecordRules = {
  createdAt: timestamp,
  deletedAt: timestamp,
  modifiedAt: timestamp,
  updatedAt: timestamp,
}

export const toUser = converter<JsonUser, User>()({ ...dbRecordRules, lastSeen: timestamp })

export const toEmailTemplate = converter<JsonEmailTemplate, EmailTemplate>()(dbRecordRules)

export const toEventType = converter<JsonEventType, EventType>()(dbRecordRules)

export const toTransaction = converter<JsonRegistrationTransaction, Transaction>()({
  createdAt: timestamp,
  statusAt: timestamp,
})

export const toAuditRecord = converter<JsonAuditRecord, AuditRecord>()({ timestamp })

const toEventResultTask = converter<JsonEventResultTask, EventResultTask>()({ updatedAt: timestamp })

const toEventResult = converter<JsonEventResult, EventResult>()({
  tasks: arrayOf(toEventResultTask),
  updatedAt: timestamp,
})

const toStationEventResultTask = converter<JsonStationEventResultTask, StationEventResultTask>()({
  updatedAt: timestamp,
})

const toStationEventResult = converter<JsonStationEventResult, StationEventResult>()({
  tasks: arrayOf(toStationEventResultTask),
  updatedAt: timestamp,
})

const toLastEmail = converter<JsonLastEmail, LastEmail>()({ sentAt: timestamp })

/** `day` is a day key and stays the string it is (KOE-1140). */
const toKcResult = converter<JsonKcResult, KcResult>()({ at: timestamp })

const toTestResult = converter<JsonTestResult, TestResult>()({ date: storedDayKey })
const toQualifyingResult = converter<JsonQualifyingResult, QualifyingResult>()({ date: storedDayKey })
export const toManualTestResult = converter<JsonManualTestResult, ManualTestResult>()({ date: storedDayKey })

export const toDog = converter<JsonDog, Dog>()({
  dob: storedDayKey,
  refreshDate: timestamp,
  results: arrayOf(toTestResult),
})

export const toRegistration = converter<JsonRegistration, Registration>()({
  ...dbRecordRules,
  dog: toDog,
  eventResult: toEventResult,
  invitationAttachmentUpdatedAt: timestamp,
  kcResult: toKcResult,
  // A message recorded before KOE-1454 is a finished sentence, kept as it was written.
  lastEmail: (value) => (typeof value === 'string' ? value : toLastEmail(value)),
  paidAt: timestamp,
  qualifyingResults: arrayOf(toQualifyingResult),
  refundAt: timestamp,
  results: arrayOf(toManualTestResult),
})

// The start list's dog has no results and no refresh time (KOE-1489); only its birth day is read.
const toPublicDog = converter<JsonPublicDog, PublicDog>()({ dob: storedDayKey })

export const toPublicRegistration = converter<JsonPublicRegistration, PublicRegistration>()({ dog: toPublicDog })

/*
 * What this browser stored itself (a draft, the dog cache). It is not migrated, so it may hold the forms
 * from before the day keys for as long as it lies there: its days are put into keys as it is read, by
 * the walk the migrations use, and a save made from it sends keys. An event's or an entry's day is read
 * by the migrations' rule. A dog's date is a picker's local midnight, and its day the one the picker
 * showed (`localCalendarDayOf`).
 */

export const toStoredManualTestResult = converter<JsonManualTestResult, ManualTestResult>()({
  date: localCalendarDayOf,
})

export const toStoredDog = (stored: JsonDog): Dog => {
  const dog = structuredClone(stored)
  rekeyDogDays(dog, localCalendarDayOf)
  return toDog(dog)
}

export const toStoredRegistration = (stored: JsonRegistration): Registration => {
  const registration = structuredClone(stored)
  rekeyRegistrationDays(registration, { dogDay: localCalendarDayOf, eventDay: legacyEventDay })
  return toRegistration(registration)
}

const toRefundRegistration = converter<JsonRefundRegistration, RefundRegistration>()({
  createdAt: timestamp,
  updatedAt: timestamp,
})

export const toDuplicatePaymentEntry = converter<JsonDuplicatePaymentEntry, DuplicatePaymentEntry>()({
  duplicatePaymentAt: timestamp,
  registration: toRefundRegistration,
})

const toKcState = converter<JsonKcState, KcState>()({ readAt: timestamp })

export const toInvitationAttachmentVersion = converter<JsonInvitationAttachmentVersion, InvitationAttachmentVersion>()({
  uploadedAt: timestamp,
})

const toStationTurnPhase = converter<JsonStationTurnPhase, StationTurnPhase>()({ startedAt: timestamp })

const turnRules = { endedAt: timestamp, phases: arrayOf(toStationTurnPhase), startedAt: timestamp }

export const toStationTurn = converter<JsonStationTurn, StationTurn>()(turnRules)

export const toPublicStationTurn = converter<JsonPublicStationTurn, PublicStationTurn>()(turnRules)

const dogEventRules = {
  ...dbRecordRules,
  invitationAttachmentHistory: recordOf(toInvitationAttachmentVersion),
  kcState: toKcState,
  official: toUser,
  secretary: toUser,
  turns: arrayOf(toStationTurn),
}

export const toDogEvent = converter<JsonDogEvent, DogEvent>()(dogEventRules)

/** An event draft as this browser stored it, its days put into keys as `toStoredRegistration` does. */
export const toStoredDogEvent = (stored: JsonDogEvent): DogEvent => {
  const event = structuredClone(stored)
  rekeyEventDays(event, legacyEventDay)
  return toDogEvent(event)
}

/** The admin event as the public event route serves it: with the derived `liveTurns` riding along. */
export const toDogEventWithLiveTurns = converter<
  JsonDogEvent & Pick<JsonPublicDogEvent, 'liveTurns'>,
  DogEvent & Pick<PublicDogEvent, 'liveTurns'>
>()({ ...dogEventRules, liveTurns: arrayOf(toPublicStationTurn) })

export const toPublicDogEvent = converter<JsonPublicDogEvent, PublicDogEvent>()({
  createdAt: timestamp,
  liveTurns: arrayOf(toPublicStationTurn),
  modifiedAt: timestamp,
  updatedAt: timestamp,
})

const toStationEntryDog = converter<JsonStationEntryDog, StationEntryDog>()({
  eventResult: toStationEventResult,
})

export const toStationEntry = converter<JsonStationEntry, StationEntry>()({
  registrations: arrayOf(toStationEntryDog),
  turns: arrayOf(toPublicStationTurn),
})

const toStoredEventResult = converter<JsonStoredEventResult, StoredEventResult>()({ eventResult: toEventResult })

const toEventResultConflict = converter<JsonEventResultConflict, EventResultConflict>()({
  stored: toEventResult,
  submitted: toEventResult,
})

export const toEventResultsResponse = converter<JsonEventResultsResponse, EventResultsResponse>()({
  conflicts: arrayOf(toEventResultConflict),
  saved: arrayOf(toStoredEventResult),
  unchanged: arrayOf(toStoredEventResult),
})

const toStationStoredResult = converter<JsonStationStoredResult, StationStoredResult>()({
  eventResult: toStationEventResult,
})

const toStationEntryConflict = converter<JsonStationEntryConflict, StationEntryConflict>()({
  stored: toStationEventResult,
  submitted: toStationEventResult,
})

export const toStationEntryResponse = converter<JsonStationEntryResponse, StationEntryResponse>()({
  conflicts: arrayOf(toStationEntryConflict),
  saved: arrayOf(toStationStoredResult),
  unchanged: arrayOf(toStationStoredResult),
})
