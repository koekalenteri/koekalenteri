import type {
  DayKey,
  DbRecord,
  Dog,
  EmailTemplateId,
  JsonDbRecord,
  JsonDog,
  JsonPublicDog,
  JsonTestResult,
  Language,
  PatchOperation,
  Person,
  PublicDog,
  PublicJudge,
  Replace,
  TestResult,
} from '.'
import type { DogEventCostSegment, PaymentPicture } from './Cost'

/**
 * The official classes (KOE-674): what Kennelliitto knows and eligibility is ruled by. A reader on
 * those paths takes this type, and an event's class key reaches it through `isRegistrationClass`.
 */
export type RegistrationClass = 'ALO' | 'AVO' | 'VOI'
declare const ownClassBrand: unique symbol
/**
 * An unofficial event's own class (KOE-674), such as DERBY: the code the secretary gives it. Any text
 * is one, so the type keeps an own code from passing for an official class, not from being written.
 */
export type OwnClassCode = string & { readonly [ownClassBrand]?: never }
/**
 * The key of an event's class and of everything kept per class: an official class, an event's own
 * class, or the format of a classless trial (`getRegistrationClass`, KOE-1718). An event's classes,
 * its per-class publishing state and an entry's class are keys; the official paths narrow one first.
 */
export type ClassKey = RegistrationClass | OwnClassCode
export type RegistrationTemplateContext = '' | 'cancel' | 'confirm' | 'receipt' | 'update' | 'invitation' | 'refund'

/**
 * The nollatulokseen johtavat virheet of NOWT §5.3.4, one code per bullet in the list's order. Each
 * zeroes the exercise while the dog carries on, and bars every prize (§5.4.1). The working test's
 * eye-wipe is one of these; NOME-A's eye-wipe stops the trial (§3.3.3) and is not.
 *
 * Stored as a code, never as a label: the Finnish wording is an i18n key, and a rules revision must be
 * able to reword it without orphaning the recorded history.
 */
export type NowtZeroFault =
  /**
   * Noudon epäonnistuminen: every case where the dog does not bring the dummy it was sent for to the
   * handler (the WT judging instructions, §10.4), a dummy not found and a retrieve given up alike.
   */
  | 'failedRetrieve'
  | 'unauthorizedRun'
  | 'outOfControl'
  | 'physicalContact'
  /** Vinkuminen tai haukkuminen. The code predates the wording; the bullet has no "toistuva". */
  | 'persistentNoise'
  | 'refusedWater'
  | 'huntingWithDummy'
  | 'swappedDummy'
  | 'eyeWipe'

/**
 * The faults a judge ends a dog's trial on: NOWT's hylkäävät virheet (§5.3.5), NOME-A's (§3.3.3),
 * NOME-B's keskeytyssyyt (§4.3.3) and the taipumuskoe's failed qualities (§2.3.2), in the rules edition
 * in force from 15.4.2023. In a working test the round ends there and the result is the nought (§5.4.1,
 * KOE-1678), its points so far still kept (KOE-1669); in the other formats the result is the code the
 * secretary enters. Either way this code is the only place the reason survives.
 *
 * One code per rules bullet, shared across the lists where the bullets say the same thing. The union is
 * wider than any one list, and `eliminatingFaults` in `lib/results.ts` says which codes each event type
 * offers — the same act is an eliminating fault in one format and a task-zeroing `NowtZeroFault` in
 * another, so a code's presence here says nothing about where it applies.
 */
export type EliminatingFault =
  | 'aggression'
  | 'gunShyness'
  | 'excessiveShyness'
  /** Vinkuminen tai haukkuminen. NOME-B tolerates a single whine, its bullet reads "toistuva". */
  | 'noise'
  | 'refusedWater'
  | 'refusedRetrieve'
  /** Kieltäytyminen riistasta tai noudon jättäminen kesken. */
  | 'refusedGame'
  /** Riistan (NOWT: damin) vahingoittaminen. NOME-B and NOU count rolling on the game with it. */
  | 'hardMouth'
  /** Riistan vaihtaminen. NOME-B counts repeatedly dropping the game with it. */
  | 'swappedGame'
  | 'chasedUnshotGame'
  | 'huntingWithGame'
  | 'unauthorizedRun'
  | 'physicalContact'
  | 'outOfControl'
  /** Täysin riittämätön työskentelyhalu; in the taipumuskoe the Hakuinto quality failing for it. */
  | 'noDrive'
  /** Yhteistyö niin puutteellista, ettei kokeen suorittaminen onnistu. */
  | 'lacksCooperation'
  /** NOU's alone: an overexcited dog fails Sosiaalinen käyttäytyminen (§2.3.2). */
  | 'overExcitement'
  /** NOU's alone: a dog that dares not work out to the task's distance fails Itseluottamus (§2.3.2). */
  | 'lacksIndependence'
  /**
   * Scent-marking, and NOU's alone: §2.3.2 fails the Hakuinto quality for it as evidence of deficient
   * hunting drive, rather than treating it as bad manners. NOWT §5.3.5 does not list it.
   */
  | 'marking'
  /**
   * NOWT's alone: not in §5.3.5's list, but §5.4.1 names a trial stopped for disciplining the dog at the
   * venue beside the eliminating faults. The handler's own misconduct, landing on the same outcome.
   */
  | 'harshHandling'

/**
 * A round ended by a hylkäävä virhe (NOWT §5.3.5), which in a working test is the nought (§5.4.1).
 *
 * The post is recorded because an elimination happens somewhere: which post a dog was thrown out at is
 * worth knowing, and it is lost the moment only the fault is kept.
 */
export interface EventResultElimination {
  fault: EliminatingFault
  /**
   * The post, for a type judged as a whole at posts. A round scored by exercise stores the exercise.
   */
  stationId?: string
  /** The exercise it happened at, where the round is scored by exercise, as `EventResultRetirement.exercise`. */
  exercise?: number
}

/** Why a round ended before it was scored. Only a handler's own withdrawal is conditional. */
export interface EventResultRetirement {
  /**
   * `judgeStopped` is the judge ending the dog's trial — in NOME-A on two serious faults, where an
   * eye-wipe or a first dog down does it alone (§3.3.3), and in NOME-B on the keskeytyssyyt of §4.3.3.
   * It is deliberately not an `EventResultElimination`: a stop is not itself a hylkäävä virhe, and
   * §4.3.3 asks for who stopped the trial as well as why. `judgeStopped` publishes as a nought, or in
   * NOME-A as a dash where `assessmentWithheld` says so; it carries a `ResultMark` (KOE-1300), and the
   * reason is KOE-1299's to record.
   *
   * `injury` and `illness` are the judge's stop of NOWT §1.8, kept apart for statistics: both publish as
   * a dash with the same mark (§5.4.1). `handlerChoice` is the handler's own withdrawal, which carries no
   * mark (KOE-1669).
   */
  cause: 'handlerChoice' | 'injury' | 'illness' | 'judgeStopped'
  /**
   * The judge's call, asked only for `handlerChoice`: §5.4.1 grants the dash where the dog could still
   * have placed, and a zero otherwise. An injured or ill dog always takes the dash.
   */
  couldStillHavePlaced?: boolean
  /**
   * The judges withheld the laatuarvostelu, asked only for `judgeStopped` in NOME-A: §3.4 then gives the
   * dash, and otherwise the nought (`stoppedResultCode`, KOE-1692). Stored only when true.
   */
  assessmentWithheld?: boolean
  /**
   * Where it happened, for a type judged as a whole at posts. An injury in particular is worth locating,
   * not just counting. A round scored by exercise stores the exercise instead.
   */
  stationId?: string
  /**
   * The exercise the round ended at, by its number in the dog's running order, where the round is scored
   * by exercise (KOE-1665). Like a score it stays with its exercise number whatever the posts become.
   */
  exercise?: number
}

/**
 * A note published beside the result rather than in place of it — Koiranet's "Lisämerkinnät" (KOE-1300).
 *
 * The result line says how the dog placed, and a stopped trial takes the code the rules give it: the
 * nought for the judge's stop, the dash for an injury or an illness and for NOME-A's withheld
 * laatuarvostelu. A dog that went unplaced or was withdrawn by its handler takes the same codes. The mark
 * is what tells the stop apart, which is why it rides alongside instead of replacing the code. Stored as a
 * code, never as a label: the Finnish wording is an i18n key.
 *
 * Derived from what is recorded, never entered: see `resultMarks` in `lib/results.ts`.
 */
export type ResultMark = 'interrupted'

/**
 * One exercise's score for one dog, or one part's of a split exercise (the stored key `tasks` predates
 * the rules' word, rasti). A score is addressed by its exercise number in the dog's running order and
 * its part, which is what it was entered against ("Rasti 3"): it stays with that exercise whatever the
 * posts or the running order become (KOE-1665, Jukka 2.11.2026). The post and its judges are read off the
 * running order; `judge` only picks which of the post's judges gave it (`effectiveJudge`).
 */
export interface JsonEventResultTask {
  /** The exercise's number in the dog's running order, from 1. */
  exercise: number
  /** 0-based part of the exercise: 0 for a whole exercise, always stored, so equal scores compare equal. */
  part: number
  /** `null` while unscored. `0` is a real score and bars every prize; it is not the same as unscored. */
  points: number | null
  /**
   * ALO only: the dog was called back mid-task, which halves what it can score there (§10.4). This caps
   * the entry, never the denominator — scoring against the reduced figure would erase the penalty.
   */
  recalled?: boolean
  /** Why `points` is 0, kept for later statistics. Optional: a zero whose reason is not known has no code. */
  zeroFault?: NowtZeroFault
  judge?: PublicJudge
  updatedAt: string
  updatedBy: string
}

/** Client-side shapes: `updatedAt` is made a `Date` at the typed boundary (`lib/wire.ts`), as `paidAt` and `refundAt` are. */
export type EventResultTask = Replace<JsonEventResultTask, 'updatedAt', Date>
export type EventResult = Replace<Omit<JsonEventResult, 'tasks'>, 'updatedAt', Date> & {
  tasks?: EventResultTask[]
}

/** What a dog may be awarded beside its prize, named by the stored field: SERT (`cert`) or vara-SERT (`resCert`). */
export type Certificate = 'cert' | 'resCert'

/**
 * The outcome a secretary records for this event. Distinct from `results` (prior results the registrant
 * claims) and `qualifyingResults` (server-computed prior history) — both of those describe the dog's
 * past, not what it did here.
 */
export interface JsonEventResult {
  /** Per-exercise scores, for event types scored at posts (NOWT). */
  tasks?: JsonEventResultTask[]
  /** Derived server-side from `tasks`; a client-supplied total is ignored. */
  points?: number
  /** The round's nominal maximum: 80 or 100, depending on how many exercises the dog's group did. */
  maxPoints?: number
  /**
   * Derived: `points` against the whole round's `maxPoints`, also for a round that ended early, whose
   * earned points Kennelliitto publishes beside its nought or dash (KOE-1669).
   */
  percentage?: number
  /** Composed as prefix + code, e.g. `ALO1`, `AVO-`, `NOU0`. */
  result?: string
  cert?: boolean
  resCert?: boolean
  elimination?: EventResultElimination
  retirement?: EventResultRetirement
  /** The judging judge, for event types that do not score at posts. */
  judge?: PublicJudge
  notes?: string
  updatedAt: string
  updatedBy: string
}

/**
 * A dog's result as sent to Kennelliitto's Omakoira (KOE-1140). Written only by the sending, never by a
 * client. The hash is of the body that was sent, so a result that comes out the same needs no new call.
 */
export interface JsonKcResult {
  status: 'sent' | 'failed'
  /** Of the last body Kennelliitto accepted. Absent when the outcome of the last call is unknown. */
  payloadHash?: string
  tulosId?: number
  /** The day (yyyy-MM-dd) the accepted result was sent for: a result sent for another day is another result in Kennelliitto. */
  day?: string
  /**
   * The registration number the accepted result was sent with (KOE-1653): the dog may have had another
   * number here, and sending again or removing the result must name the dog Kennelliitto holds it for.
   */
  regNo?: string
  at: string
  by: string
  /** What Kennelliitto answered to a refused call, as it worded it. */
  errors?: string[]
  /** The call that failed was the one adding the foreign dog to Kennelliitto; no result was sent (KOE-1201). */
  dogNotAdded?: true
  /**
   * The points Omakoira refused for the result, which it then took with 0 (KOE-1676): to be entered in
   * Omakoira by hand. Kept until a sending is accepted with the points.
   */
  pointsByHand?: number
}

/** `at` as the client holds it; `day` is a day key, a string on both sides of the wire. */
export type KcResult = Replace<JsonKcResult, 'at', Date>

export interface JsonStoredEventResult {
  id: string
  eventResult: JsonEventResult
}
export type StoredEventResult = Replace<JsonStoredEventResult, 'eventResult', EventResult>

/** An edit that lost a race: the result as stored and the one submitted, for the one post or the whole result. */
export interface JsonEventResultConflict {
  id: string
  stationId?: string
  stored: JsonEventResult
  submitted: JsonEventResult
}
export type EventResultConflict = Replace<JsonEventResultConflict, 'stored' | 'submitted', EventResult>

/** A score as a post's link gets it: when it was written, which is the version a save is based on, and not by whom. */
export type JsonStationEventResultTask = Omit<JsonEventResultTask, 'updatedBy'>
export type StationEventResultTask = Replace<JsonStationEventResultTask, 'updatedAt', Date>

/**
 * A result as a post's link gets it, on the load, in a save's echo and in a conflict: no writer's name
 * reaches a link this widely shared. `scopeResultToStation` makes it.
 */
export type JsonStationEventResult = Omit<JsonEventResult, 'tasks' | 'updatedBy'> & {
  tasks?: JsonStationEventResultTask[]
}
export type StationEventResult = Replace<Omit<JsonStationEventResult, 'tasks'>, 'updatedAt', Date> & {
  tasks?: StationEventResultTask[]
}

export interface JsonStationStoredResult {
  id: string
  eventResult: JsonStationEventResult
}
export type StationStoredResult = Replace<JsonStationStoredResult, 'eventResult', StationEventResult>

export interface JsonStationEntryConflict {
  id: string
  stationId?: string
  stored: JsonStationEventResult
  submitted: JsonStationEventResult
}
export type StationEntryConflict = Replace<JsonStationEntryConflict, 'stored' | 'submitted', StationEventResult>

/** What a save through a post's link answers with: `JsonEventResultsResponse` without the writers' names. */
export interface JsonStationEntryResponse {
  saved: JsonStationStoredResult[]
  unchanged: JsonStationStoredResult[]
  conflicts: JsonStationEntryConflict[]
}
export type StationEntryResponse = Replace<
  Replace<JsonStationEntryResponse, 'saved' | 'unchanged', StationStoredResult[]>,
  'conflicts',
  StationEntryConflict[]
>

/**
 * A result where the screen serves both a post's link and the event secretary: the writers' names are
 * there on the secretary's answers and not on the link's.
 */
export type EventResultVersion = Omit<StationEventResult, 'tasks'> & {
  tasks?: (StationEventResultTask & { updatedBy?: string })[]
  updatedBy?: string
}
export type ResultConflict = Replace<EventResultConflict, 'stored' | 'submitted', EventResultVersion>

/**
 * What saving results answers with, as the server writes it: the rows written, the ones already so
 * (what a retry over a bad connection gets back), and the edits that lost a race.
 */
export interface JsonEventResultsResponse {
  saved: JsonStoredEventResult[]
  unchanged: JsonStoredEventResult[]
  conflicts: JsonEventResultConflict[]
}
export type EventResultsResponse = Replace<
  Replace<JsonEventResultsResponse, 'saved' | 'unchanged', StoredEventResult[]>,
  'conflicts',
  EventResultConflict[]
>

export interface JsonEmailDeliveryStatus {
  at: string
  email: string
  reason?: string
  status: 'bounce' | 'complaint'
  template?: EmailTemplateId
}

/**
 * Which owner a `ownerHandles`/`ownerPays` flag names: `true` the (first) owner, a string an owner's
 * `key`, `false` someone else. An unset flag is the (first) owner too (`withDefaultOwnerSelection`).
 */
export type OwnerSelection = boolean | string

/**
 * The last message sent to a registration: what was sent, not a sentence about it, so the participant
 * list can name it in the language the secretary reads the list in (KOE-1454).
 */
export interface JsonLastEmail {
  template: EmailTemplateId
  /** The registration email's context; one template sends the confirmation and the cancellation alike. */
  context: RegistrationTemplateContext
  sentAt: string
  /** The reserve place a reserve notification told. */
  groupNumber?: number
}

export interface LastEmail extends Omit<JsonLastEmail, 'sentAt'> {
  sentAt: Date
}

/**
 * The team a participant names at entry (KOE-1721). Rows saved in 2.2.0 may also hold `primary`, a
 * first-team mark nothing reads (KOE-1759); the secretary marks a first team on the team (`EventTeam`).
 */
export interface TeamEntry {
  name: string
}

export interface JsonRegistration extends JsonDbRecord {
  agreeToTerms: boolean
  breeder: RegistrationBreeder
  cancelled?: boolean
  cancelReason?: string
  /** Secret client-generated key allowing only the original create retry to resume. */
  creationIdempotencyKey?: string
  class?: ClassKey | null
  /** registrant has comfirmed participation */
  confirmed?: boolean
  dates: JsonRegistrationDate[]
  dog: JsonDog
  eventId: string
  eventType: string
  /** Increment to revoke previously issued participant edit tokens. A row stored without it is at version 1. */
  editTokenVersion?: number
  /** Raw participant edit token. Only present in participant-facing API responses. */
  editToken?: string
  group?: JsonRegistrationGroup
  /**
   * The published start position, frozen when the class's start numbers are published (KOE-1017).
   * `group` stays the secretary's working order and is renumbered freely; this snapshot is the
   * public truth, and nothing automatic writes it — only publishing the class's numbers (which
   * snapshots the group of a dog that has none yet), the secretary's explicit number entry, or the
   * secretary's move of the dog, or a change of its class. A move to another half of the day, or to a
   * day whose numbers the class already has, takes the placement along under the same number; a move to
   * a day without numbers removes it, and the dog gets one in that day's draw (KOE-1705). A change of
   * class does the same by whether the new class has numbers on the dog's day (KOE-1781). The whole
   * placement is snapshotted rather than the bare number because a cancellation drops the group's date
   * and time, and the POISSA row still has to land under the right day. A move back to the reserve list removes it (KOE-1428): a reserve dog holds
   * no start number, and its `group.number` is a place in the queue.
   */
  startGroup?: JsonRegistrationGroup
  handler?: RegistrationPerson
  emailDeliveryStatus?: JsonEmailDeliveryStatus
  internalNotes?: string
  invitationAttachment?: string
  invitationAttachmentRead?: string
  invitationAttachmentSent?: string
  invitationAttachmentUpdatedAt?: string
  invitationRead?: boolean
  language: Language
  /**
   * A string is a message recorded before KOE-1454, a finished Finnish sentence that cannot be parsed
   * back into a template; the list shows it as it was written.
   */
  lastEmail?: string | JsonLastEmail
  /** tracks which message templates have been sent to this registration */
  messagesSent?: Partial<Record<EmailTemplateId, boolean>>
  notes: string
  owner?: RegistrationPerson
  owners?: RegistrationOwner[]
  /** `true` = legacy single-owner record; a string is the `key` of the handling owner in `owners`. */
  ownerHandles?: OwnerSelection
  /** `true` = legacy single-owner record; a string is the `key` of the paying owner in `owners`. */
  ownerPays?: OwnerSelection
  optionalCosts?: number[]
  paidAmount?: number
  paidAt?: string
  payer?: Omit<RegistrationPerson, 'location' | 'membership'>
  /**
   * When a payment was claimed for creation and by which attempt (`claimTransactionCreation`): the
   * mark that keeps two payments from being created at once. Server-owned; the creation's own
   * transaction or its release removes it.
   */
  paymentCreationAt?: string
  paymentCreationStamp?: string
  paymentStatus?: PaymentStatus
  /**
   * Ids of payment transactions whose outcome (applied, duplicate, or failed) has not been written
   * yet: a DynamoDB string set, read back as a plain array (KOE-1529). Absent means none are open,
   * which is also true of every row written before KOE-1529. Never sent to the participant; the
   * secretary's rows carry it so `PaymentIcon`/`RegistrationTooltipContent` can read it directly.
   */
  openPayments?: string[]
  /** Same as `openPayments`, for refund transactions. */
  openRefunds?: string[]
  priorityByInvitation?: boolean
  qualifies?: boolean
  qualifyingResults: JsonQualifyingResult[]
  refundAmount?: number
  refundAt?: string
  /** Same as `paymentCreationAt`/`paymentCreationStamp`, for a refund. */
  refundCreationAt?: string
  refundCreationStamp?: string
  refundHandlingCost?: number
  refundStatus?: PaymentStatus
  reserve: ReserveChoise | ''
  reserveNotified?: number | true // true is only found in old records
  /**
   * The team the participant names at entry (KOE-1721), where the event asks for one
   * (`teamCompetition.askAtEntry`): the team's name as they wrote it, tidied. A wish for the secretary,
   * who assembles the teams; the start list shows the teams.
   */
  teamEntry?: TeamEntry
  results?: JsonManualTestResult[]
  /** The result recorded for THIS event by the secretary. See `JsonEventResult`. */
  eventResult?: JsonEventResult
  /** What sending the result to Kennelliitto came to. Server-owned, never part of `eventResult`. */
  kcResult?: JsonKcResult
  state?: 'creating' | 'ready'
  /**
   * Where the entry's money stands, as the server works it out from the whole row, group and open
   * payments included (`getPaymentPicture`, KOE-1530). Only in the participant's responses and
   * payment patches, which leave out the group it depends on (KOE-1526); never stored. Every key is
   * always present, as a patch merges objects key by key.
   */
  payment?: PaymentPicture
  /**
   * Whether the entry holds a place now and its place message has gone out (`hasNotifiedPlace`,
   * KOE-1791). Not "is in a participant group": it is false for a place the entrant has not been told
   * of. Only in the participant's responses and patches, which leave out the group; never stored.
   */
  hasPlace?: boolean
  totalAmount?: number
  selectedCost?: DogEventCostSegment
  /** Stored rows may hold it; nothing writes or reads it any more (`NEW_REGISTRATION_WORKFLOW_FIELDS`). */
  newRegistrationStatsAt?: string
  /** Durable, at-least-once completion markers for a newly created registration. */
  newRegistrationPublishedAt?: string
  newRegistrationAuditAt?: string
  newRegistrationEmailSentAt?: string
  newRegistrationProcessedAt?: string
  /** Short-lived owner token for serializing new-registration follow-up work. */
  newRegistrationLease?: { expiresAt: number; token: string }
}

export interface RegistrationGroup extends Partial<RegistrationDate> {
  number: number
  key: string
}
export interface JsonRegistrationGroup extends Partial<JsonRegistrationDate> {
  number: number
  key: string
}

/** A group's day: a day key, as stored and as the browser holds it (KOE-1547). */
export type GroupDate = DayKey

/** An entry as a decision that asks only which group it is in reads it: a stored and a parsed group alike. */
interface RegistrationGroupHolder {
  group?: Pick<JsonRegistrationGroup, 'key'> & { date?: GroupDate; time?: RegistrationTime }
}

/** Where an entry stands as far as its place goes: whether it was cancelled, and its group. */
export interface RegistrationPlacement extends Pick<Registration, 'cancelled'>, RegistrationGroupHolder {}

/** The money a refund decision reads: what was paid, what went back, and the handling fee kept. */
export type RefundField = 'paidAmount' | 'refundAmount' | 'refundHandlingCost'

/** A registration's money as the refund and balance rules read it. */
export type RegistrationRefundAmounts = Pick<Registration, RefundField>

/**
 * What the refund dialog reads of an entry: every row on the secretary's list has it, and so does a
 * payment charged twice, which is on no list and gets only this from the server (KOE-1693).
 */
export interface RefundRegistration
  extends MinimalRegistrationForMembership,
    RegistrationPlacement,
    RegistrationRefundAmounts,
    Pick<
      Registration,
      | 'createdAt'
      | 'eventId'
      | 'id'
      | 'internalNotes'
      | 'openPayments'
      | 'openRefunds'
      | 'optionalCosts'
      | 'paymentStatus'
      | 'refundStatus'
      | 'selectedCost'
      | 'updatedAt'
    > {
  dog: Pick<Registration['dog'], 'breedCode' | 'name' | 'regNo'>
  payer?: Pick<RegistrationPerson, 'name'>
}

export type JsonRefundRegistration = Omit<RefundRegistration, 'createdAt' | 'updatedAt'> &
  Pick<JsonRegistration, 'createdAt' | 'updatedAt'>

/** A payment charged twice that has not gone back, as the event view's section lists it (KOE-1693). */
export interface DuplicatePaymentEntry {
  /** What has not gone back, in euros. */
  amount: number
  duplicatePaymentAt: Date
  registration: RefundRegistration
}

export interface JsonDuplicatePaymentEntry extends Omit<DuplicatePaymentEntry, 'duplicatePaymentAt' | 'registration'> {
  duplicatePaymentAt: string
  registration: JsonRefundRegistration
}

/** The public row's group: the number is withheld until the class's start numbers are published. */
export type JsonPublicRegistrationGroup = Omit<JsonRegistrationGroup, 'number'> & { number?: number }
type PublicRegistrationGroup = Omit<RegistrationGroup, 'number'> & { number?: number }

export type RegistrationGroupInfo = Pick<Registration, 'eventId' | 'id' | 'group' | 'cancelled' | 'cancelReason'>
export type JsonRegistrationGroupInfo = Pick<
  JsonRegistration,
  'eventId' | 'id' | 'group' | 'cancelled' | 'cancelReason'
>

/**
 * A placement instruction, expressed relative to a registration rather than a
 * client-calculated ordinal. This makes the instruction safe to replay after
 * another client has changed the same event.
 */
export type RegistrationGroupMove = {
  id: string
  group: {
    key: string
    date?: GroupDate
    time?: RegistrationTime
  }
  /** Insert before this registration in the destination group; omit to append. */
  beforeId?: string
  cancelReason?: string
}

export interface ManualTestResult extends QualifyingResult {
  id: string
  regNo: string
  official: false
}

/** A result the registrant entered by hand, as stored: a test result with the row's own id. */
export type JsonManualTestResult = JsonTestResult & { id: string }

export interface Registration
  extends Omit<
      JsonRegistration,
      | 'dates'
      | 'dog'
      | 'eventResult'
      | 'kcResult'
      | 'invitationAttachmentUpdatedAt'
      | 'lastEmail'
      | 'paidAt'
      | 'qualifyingResults'
      | 'refundAt'
      | 'results'
      | 'group'
      | 'startGroup'
      | keyof JsonDbRecord
    >,
    DbRecord {
  dates: RegistrationDate[]
  dog: Dog
  eventResult?: EventResult
  kcResult?: KcResult
  lastEmail?: string | LastEmail
  paidAt?: Date
  refundAt?: Date
  qualifyingResults: QualifyingResult[]
  results?: Array<ManualTestResult>
  group?: RegistrationGroup
  startGroup?: RegistrationGroup
  invitationAttachmentUpdatedAt?: Date
}

export type RegistrationCreateRequest = Omit<Registration, 'editToken'> & { editToken?: never }

export interface JsonRegistrationPatchRequest {
  eventId: string
  id: string
  modifiedAt?: string
  operations: PatchOperation[]
}

export interface RegistrationPatchRequest extends Omit<JsonRegistrationPatchRequest, 'modifiedAt'> {
  modifiedAt?: Date
}

export interface JsonPublicRegistration {
  class?: string | null
  cancelled?: boolean
  dog: JsonPublicDog
  group: JsonPublicRegistrationGroup
  handler: string
  owner: string
  breeder: string
  /**
   * True when the sole owner named in `owner` also handles the dog, collapsing the row to
   * "owner & handler". With several owners it is `false` and `handler` names the handling person.
   */
  ownerHandles?: boolean
  /**
   * Preview only (KOE-1218): `true` while the number is still the derived working order, `false`
   * once it is an entered or frozen number of the dog's own. Absent on the public list, where every
   * visible number is published truth.
   */
  numberProvisional?: boolean
  /** Present only where the class's results have been published. Composed, e.g. `AVO1` or `ALO-`. */
  result?: string
  /**
   * Published with the result: the rank among the class's awarded dogs that day, ties sharing one
   * (1, 2, 2, 4). Derived when the list is built, never stored. Absent for a dog without a prize.
   */
  placement?: number
  /**
   * Published with the result and only where it is: what the code alone cannot say, such as a trial the
   * judge stopped (KOE-1300). Absent rather than empty when there is nothing to add.
   */
  marks?: ResultMark[]
  /** Published with the result and only where it is: SERT (`cert`) or vara-SERT (`resCert`), KOE-1704. */
  certificate?: Certificate
  /**
   * Published with the result of an event type scored at posts: the points the dog earned against its
   * whole round, also for a round that ended early (KOE-1673). `percentage` is unrounded, as stored.
   */
  points?: number
  maxPoints?: number
  percentage?: number
  /**
   * The dog's team in a team competition (KOE-1715), derived from the event's teams when the list is
   * built. The teams themselves stay on the server: they name their dogs by registration id. Absent on
   * a dog in no team and on a cancelled dog's row.
   */
  team?: PublicTeamPlace
}

/**
 * A dog's place in its team as the start list shows it: "Joukkue 1", its name, and the dog's code "1B".
 * The team's standing over the whole trial rides beside it, the same on every row of the team, and only
 * once every result it is worked out from is published (KOE-1717).
 */
export interface PublicTeamPlace {
  code: string
  name?: string
  number: number
  /**
   * The team's series (KOE-1720), by id: the page names it in the viewer's language from the public
   * event's `teamCompetition.series`, so a renamed series needs no new list. Absent on a team in none.
   */
  seriesId?: string
  /** The team's points over the trial. */
  points?: number
  /** The team's placing over the trial in its series; teams level on points share one. */
  placement?: number
  /** The team was tied for first, so a run-off task decides (or decided) first place. */
  runOff?: true
}

export interface PublicRegistration extends Omit<JsonPublicRegistration, 'dog' | 'group'> {
  dog: PublicDog
  group: PublicRegistrationGroup
}

/**
 * The published start list as the public page holds it: the rows, and the server time they were
 * read, which orders a fetch against the live messages (KOE-1516). No version means a backend that
 * does not send one yet.
 *
 * `available` is whether the event has a published list at all, as the server read it with the rows
 * (KOE-1520).
 */
export interface PublicStartList {
  available: boolean
  participants: PublicRegistration[]
  version?: number
}

export interface JsonQualifyingResult extends JsonTestResult {
  official: boolean
  qualifying?: boolean
}
export interface QualifyingResult extends TestResult {
  official: boolean
  qualifying?: boolean
  // for component
  id?: string
  // for manual results
  regNo?: string
  // for ranking
  rankingPoints?: number
}

export type QualifyingResults = {
  relevant: QualifyingResult[]
  qualifies: boolean
  minResultDate?: DayKey
  maxResultDate?: DayKey
}

export interface JsonRegistrationDate {
  date: DayKey
  time?: RegistrationTime
}

export type RegistrationDate = JsonRegistrationDate

export type RegistrationTime = 'ap' | 'ip' | 'kp'

export interface RegistrationPerson extends Person {
  membership: boolean
}

export interface RegistrationOwner extends RegistrationPerson {
  /** Client-generated stable key, used to select this owner as handler/payer among multiple owners. */
  key: string
}

export type RegistrationBreeder = Omit<Person, 'email' | 'phone' | 'location'>

export type ReserveChoise = 'ANY' | 'DAY' | 'THREE_DAYS' | 'WEEK' | 'NO'

/**
 * `PENDING` and `CANCEL` are legacy values (KOE-1529): no writer sets them any more, since neither
 * said which of a registration's several transactions it was about. A registration's open attempts
 * live in `openPayments`/`openRefunds` instead, and a failed one is written by `settleFailedTransaction`
 * straight to the transaction's own `fail` status, without touching `paymentStatus`/`refundStatus` at
 * all. A row written before KOE-1529 may still hold `PENDING` or `CANCEL`; nothing reads them.
 */
export type PaymentStatus = 'SUCCESS' | 'CANCEL' | 'DUPLICATE' | 'PENDING' | 'NEW'

export interface MinimalRegistrationForMembership {
  handler?: Pick<RegistrationPerson, 'membership'>
  owner?: Pick<RegistrationPerson, 'membership'>
  /** An owner's `key` is what a multi-owner `ownerHandles` selection names. */
  owners?: (Pick<RegistrationPerson, 'membership'> & { key?: string })[]
  ownerHandles?: OwnerSelection
}
