import type { RecomputeCause } from '../../lib/audit'
import type { SubmittedEventResult, SubmittedTask } from '../../lib/results'
import type {
  ComparedOutcome,
  DroppedTasksDog,
  ExerciseSlot,
  MoveRefusedDog,
  ResultMoveRefusedBody,
  ResultTasksDroppedBody,
} from '../../lib/resultTasks'
import type {
  EventResultElimination,
  EventResultRetirement,
  JsonConfirmedEvent,
  JsonEventResult,
  JsonEventResultTask,
  JsonRegistration,
  Patch,
  PublicJudge,
} from '../../types'
import { createHash } from 'node:crypto'
import { resultRecomputedAudit, resultSavedAudit } from '../../lib/audit'
import { objectsDiffer } from '../../lib/diff'
import { classAwardsCertificates, formatTypeOf } from '../../lib/event'
import { formatPoints, isOnPointStep, pointStep } from '../../lib/exerciseScoring'
import { makeArray } from '../../lib/judge'
import { isResultsLocked } from '../../lib/kennelliittoResults'
import { scoresAtPosts } from '../../lib/liveFormat'
import { getRegistrationGroupDay, getRegistrationPlacement, isScorableRegistration } from '../../lib/registration'
import {
  availableResultCodes,
  eliminatingFaults,
  mayBeRecalled,
  mayWithholdAssessment,
  nowtZeroFaults,
  RETIREMENT_CAUSES,
  resolveEventResult,
  retirementCauses,
  sameEventResult,
  shownEventResult,
  takesZeroFault,
  taskEntryCeiling,
} from '../../lib/results'
import {
  dogRound,
  editVersion,
  exercisePostsOf,
  holdsScore,
  isRecordedTask,
  lostExerciseBrought,
  mergeStationTasks,
  outcomeDiffers,
  outcomeExercises,
  outcomeHeldElsewhere,
  reconcileRoundTasks,
  recordedRound,
  repeatedAddress,
  roundsDiffer,
  sameStationTasks,
  stampTasks,
  stationExercises,
} from '../../lib/resultTasks'
import { rotationDogOf, roundInputsOf } from '../../lib/rotation'
import { isObject, mapWithConcurrency, patchTo } from '../../lib/utils'
import { isConditionalCheckFailure } from './api-gw'
import { audit, registrationAuditKey } from './audit'
import { RESULTS_WRITE_ATTEMPTS, retryOnConditionFailure } from './conditionalWrite'
import { getEvent } from './event'
import { parseJSONWithFallback } from './json'
import { httpError, LambdaError } from './lambda'
import { readEventRegistrations, readRegistration, writeEventResult } from './repositories/registrationRepository'

/** The outcome dropdown's Finnish labels, for the audit line (KOE-1284). */
const ELIMINATING_FAULT_TEXT: Record<EventResultElimination['fault'], string> = {
  aggression: 'aggressiivinen käyttäytyminen',
  chasedUnshotGame: 'ampumattoman riistan takaa-ajaminen',
  excessiveShyness: 'liiallinen arkuus tai pelokkuus',
  gunShyness: 'laukausarkuus',
  hardMouth: 'riistan vahingoittaminen',
  harshHandling: 'koiran kurittaminen koepaikalla',
  huntingWithGame: 'metsästäminen riista suussa',
  lacksCooperation: 'puutteellinen yhteistyö',
  lacksIndependence: 'puutteellinen itseluottamus',
  marking: 'merkkaaminen',
  noDrive: 'riittämätön työskentelyhalu',
  noise: 'vinkuminen tai haukkuminen',
  outOfControl: 'karkaaminen ohjaajan hallinnasta',
  overExcitement: 'ylikiihkeys',
  physicalContact: 'fyysinen kosketus koiraan',
  refusedGame: 'kieltäytyminen riistasta tai noudon jättäminen kesken',
  refusedRetrieve: 'kieltäytyminen noudosta',
  refusedWater: 'kieltäytyminen vesityöskentelystä',
  swappedGame: 'riistan vaihtaminen',
  unauthorizedRun: 'luvaton lähtö noutoon',
}

const RETIREMENT_CAUSE_TEXT: Record<EventResultRetirement['cause'], string> = {
  handlerChoice: 'ohjaaja keskeytti',
  illness: 'koira sairastui',
  injury: 'koira loukkaantui',
  judgeStopped: 'tuomari keskeytti kokeen',
}

/**
 * What the audit line says was saved: the result, the points, and the outcome extra info — the
 * secretary must be able to read back from the trail what they entered (KOE-1284). The sentence
 * around it is translated (KOE-1442); the fault and retirement names inside it are still Finnish.
 */
const auditResultText = (eventResult: JsonEventResult, eventType: string, eventClass?: string): string => {
  const parts: string[] = []
  // As the secretary chose it and KoiraNet lists it, `A1` rather than the stored `NOME-A1` (KOE-1592).
  const shown = shownEventResult(eventResult.result, eventType, eventClass)
  if (shown) parts.push(shown)
  if (typeof eventResult.points === 'number') {
    // The audit's text is Finnish, its points too: "59,5/60 p" (KOE-1736).
    const points = formatPoints(eventResult.points, 'fi')
    parts.push(eventResult.maxPoints ? `${points}/${formatPoints(eventResult.maxPoints, 'fi')} p` : `${points} p`)
  }
  if (eventResult.cert) parts.push('SERT')
  if (eventResult.resCert) parts.push('vara-SERT')
  if (eventResult.elimination) {
    parts.push(`hylkäävä virhe: ${ELIMINATING_FAULT_TEXT[eventResult.elimination.fault]}`)
  }
  if (eventResult.retirement) parts.push(RETIREMENT_CAUSE_TEXT[eventResult.retirement.cause])
  if (eventResult.retirement?.assessmentWithheld) parts.push('laatuarvostelu jätetty antamatta')
  if (eventResult.notes) parts.push(eventResult.notes)
  return parts.join(', ')
}

interface ResultSubmission {
  id: string
  eventResult: Omit<SubmittedEventResult, 'tasks'> & { tasks?: SubmittedTask[] }
  /**
   * Scopes the submission to one post. A station secretary scores their own post while the others are
   * being scored in parallel, so their save replaces that post's tasks and leaves the rest of the round
   * as stored. Absent for the event secretary's whole-round view.
   */
  stationId?: string
  /**
   * The version this edit was made against, so a second writer can be told apart from the same writer
   * trying again. Scoped to the post when `stationId` is set — a whole-result version would go stale
   * every time any other post saved. Absent when the client believed nothing was stored yet.
   */
  basedOn?: string
  /**
   * The outcome a post's submission changed its own from (KOE-1491), which the post's version does not cover:
   * the post may have no score, or the outcome be at another post. Compared with the stored one, never stored.
   * Sent with no outcome in `eventResult` it clears the stored one; with neither sent, the stored one stands.
   */
  outcomeBasedOn?: ComparedOutcome
}

/**
 * What is stored for a dog after this request.
 *
 * Returned rather than left for the client to guess, because a station secretary correcting a dog they
 * just scored has nothing else to go on: the next save needs the version this one produced, and a venue
 * with a bad connection cannot rely on the WebSocket to deliver it.
 */
interface StoredEventResult {
  id: string
  eventResult: JsonEventResult
}

/** A dog whose stored result was written by someone else and disagrees with this submission. */
interface EventResultConflict {
  id: string
  /** Present when only one post is in dispute, so the rest of the round need not be re-entered. */
  stationId?: string
  stored: JsonEventResult
  submitted: JsonEventResult
}

interface ProcessedResultSubmissions {
  conflicts: EventResultConflict[]
  /** The trial was handed to the chief judge while the batch was written: the dogs from there on were not. */
  locked: boolean
  patches: Patch<JsonRegistration>[]
  saved: StoredEventResult[]
  unchanged: StoredEventResult[]
}

/**
 * How many dogs one request may carry. A class screenful is a few dozen; the cap is a ceiling on the
 * write fan-out a single request can command, not a limit anyone legitimate meets.
 */
const MAX_RESULT_SUBMISSIONS = 200

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The judge as a client may name one: identity only, so nothing else rides along inside the object. */
const pickJudge = (value: unknown): PublicJudge | undefined => {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined

  const { id, name } = value
  return { name, ...(typeof id === 'number' ? { id } : {}) }
}

/** Everyone the event's configuration knows as a judge, whichever level names them. */
const knownJudges = (confirmedEvent: JsonConfirmedEvent): PublicJudge[] => [
  ...(confirmedEvent.judges ?? []),
  ...(confirmedEvent.stations ?? []).flatMap((station) => station.judges ?? []),
  ...(confirmedEvent.classes ?? []).flatMap((item) => makeArray(item.judge)),
]

/**
 * A client only ever offers judges from the event's own configuration, so a matching id restores the
 * full identity. What matches nothing is reduced to a bare name — a submission cannot smuggle
 * arbitrary content inside a judge object.
 */
const resolveJudge = (value: unknown, judges: PublicJudge[]): PublicJudge | undefined => {
  const picked = pickJudge(value)
  if (!picked) return undefined

  return judges.find((judge) => judge.id !== undefined && judge.id === picked.id) ?? picked
}

const isCount = (value: unknown, least: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= least

/** Where a submitted score goes: its exercise and part, a missing part being the whole exercise. */
const pickAddress = (value: Record<string, unknown>): Pick<SubmittedTask, 'exercise' | 'part'> | undefined => {
  if (!isCount(value.exercise, 1)) return undefined
  if (value.part === undefined || value.part === null) return { exercise: value.exercise, part: 0 }
  return isCount(value.part, 0) ? { exercise: value.exercise, part: value.part } : undefined
}

const pickTask = (value: unknown, judges: PublicJudge[]): SubmittedTask => {
  const address = isRecord(value) ? pickAddress(value) : undefined
  if (!isRecord(value) || !address || (value.points !== null && typeof value.points !== 'number')) {
    throw new LambdaError(422, 'Malformed task')
  }

  const submittedZeroFault = value.zeroFault
  if (submittedZeroFault != null && typeof submittedZeroFault !== 'string') {
    throw new LambdaError(422, 'Malformed task')
  }

  const zeroFault = nowtZeroFaults.find((fault) => fault === submittedZeroFault)
  if (submittedZeroFault != null && !zeroFault) {
    throw new LambdaError(422, `Unknown zero fault '${submittedZeroFault}'`)
  }

  const judge = resolveJudge(value.judge, judges)

  return {
    ...address,
    points: value.points,
    ...(value.recalled === true ? { recalled: true } : {}),
    ...(zeroFault ? { zeroFault } : {}),
    ...(judge ? { judge } : {}),
  }
}

/**
 * Where a round ended: the exercise where the round is scored by exercise (KOE-1665), a number from 1 or
 * none, and the post for a type judged as a whole at posts.
 */
const pickPlace = (
  value: Record<string, unknown>,
  eventType: string,
  what: string
): { exercise?: number } | { stationId?: string } => {
  if (!scoresAtPosts(eventType)) return typeof value.stationId === 'string' ? { stationId: value.stationId } : {}
  const { exercise } = value
  if (exercise === undefined || exercise === null) return {}
  if (typeof exercise !== 'number' || !Number.isInteger(exercise) || exercise < 1) {
    throw new LambdaError(422, `Malformed ${what} exercise`)
  }
  return { exercise }
}

const pickElimination = (value: unknown, eventType: string): EventResultElimination => {
  if (!isRecord(value)) throw new LambdaError(422, 'Malformed elimination')

  const fault = eliminatingFaults(eventType).find((item) => item === value.fault)
  if (!fault) {
    throw new LambdaError(422, `Eliminating fault '${String(value.fault)}' is not valid for ${eventType}`)
  }

  return {
    fault,
    ...pickPlace(value, eventType, 'elimination'),
  }
}

const pickBaseHalf = (value: unknown): object | undefined => {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) throw new LambdaError(422, 'Malformed outcomeBasedOn')
  return value
}

/** The outcome a change was made from, as the client read it. Its content is compared and nothing else. */
const pickOutcomeBase = (value: unknown): ComparedOutcome => {
  if (!isRecord(value)) throw new LambdaError(422, 'Malformed outcomeBasedOn')
  return { elimination: pickBaseHalf(value.elimination), retirement: pickBaseHalf(value.retirement) }
}

const pickRetirement = (value: unknown, eventType: string): EventResultRetirement => {
  if (!isRecord(value)) throw new LambdaError(422, 'Malformed retirement')

  const cause = RETIREMENT_CAUSES.find((item) => item === value.cause)
  if (!cause) throw new LambdaError(422, `Unknown retirement cause '${String(value.cause)}'`)

  return {
    cause,
    ...(typeof value.couldStillHavePlaced === 'boolean' ? { couldStillHavePlaced: value.couldStillHavePlaced } : {}),
    ...(value.assessmentWithheld === true ? { assessmentWithheld: true } : {}),
    ...pickPlace(value, eventType, 'retirement'),
  }
}

/** A task's address as an error names it. */
const taskName = (task: SubmittedTask): string => `exercise ${task.exercise}#${task.part}`

/**
 * Refuse a task list no round can hold (KOE-1616): a type judged as a whole has no tasks, and a round
 * holds one score at each address. Each task must also be one of the round's (`validateSubmittedTasks`),
 * so a list that passes is never longer than the round; a list of any length used to be stored whole.
 */
const refuseUnheldTasks = (tasks: readonly SubmittedTask[], eventType: string): void => {
  if (tasks.length > 0 && !scoresAtPosts(eventType)) {
    throw new LambdaError(422, `Tasks are not taken for ${eventType}: it is judged as a whole`)
  }
  const repeated = repeatedAddress(tasks)
  if (repeated) throw new LambdaError(422, `Task ${taskName(repeated)} is sent twice`)
}

/** A submission's tasks, each picked field by field, and the list refused where no round can hold it. */
const pickTasks = (value: unknown, eventType: string, judges: PublicJudge[]): SubmittedTask[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const tasks = value.map((task) => pickTask(task, judges))
  refuseUnheldTasks(tasks, eventType)
  return tasks
}

/**
 * The fields a client may write, picked one by one. Everything else in the payload is dropped here
 * and never stored: this path is shared with the widely shared tokenized station link (KOE-1258), so
 * the stored result must not be writable by whatever a request chooses to put in it.
 */
const pickSubmittedResult = (
  value: unknown,
  confirmedEvent: JsonConfirmedEvent,
  judges: PublicJudge[]
): ResultSubmission['eventResult'] => {
  if (!isRecord(value)) throw new LambdaError(422, 'Malformed result submission')

  const eventType = formatTypeOf(confirmedEvent)
  const resultCode =
    typeof value.resultCode === 'string'
      ? availableResultCodes(eventType).find((code) => code === value.resultCode)
      : undefined
  if (typeof value.resultCode === 'string' && !resultCode) {
    throw new LambdaError(422, `Result code '${value.resultCode}' is not valid for ${eventType}`)
  }
  // A type scored at posts takes its result from the scores alone (§5.4.1, KOE-1678), and no client sends
  // one for it: a code here is a client bug, refused like a code outside the alphabet rather than dropped
  // without a word. `resolveEventResult` does not read one either, since it also answers the entry screen.
  if (resultCode && scoresAtPosts(eventType)) {
    throw new LambdaError(
      422,
      `Result code '${resultCode}' is not taken for ${eventType}: its result is derived from the scores`
    )
  }

  const tasks = pickTasks(value.tasks, eventType, judges)
  const judge = resolveJudge(value.judge, judges)

  return {
    ...(tasks ? { tasks } : {}),
    ...(resultCode ? { resultCode } : {}),
    ...(typeof value.cert === 'boolean' ? { cert: value.cert } : {}),
    ...(typeof value.resCert === 'boolean' ? { resCert: value.resCert } : {}),
    ...(value.elimination != null ? { elimination: pickElimination(value.elimination, eventType) } : {}),
    ...(value.retirement != null ? { retirement: pickRetirement(value.retirement, eventType) } : {}),
    ...(judge ? { judge } : {}),
    ...(typeof value.notes === 'string' ? { notes: value.notes } : {}),
  }
}

export const parseSubmissions = (body: string | null, confirmedEvent: JsonConfirmedEvent): ResultSubmission[] => {
  const parsed = parseJSONWithFallback(body, [])
  if (!Array.isArray(parsed)) return []
  if (parsed.length > MAX_RESULT_SUBMISSIONS) {
    throw new LambdaError(422, `Too many submissions (max ${MAX_RESULT_SUBMISSIONS})`)
  }

  const judges = knownJudges(confirmedEvent)
  const submissions: ResultSubmission[] = []
  const ids = new Set<string>()

  for (const value of parsed) {
    if (!isRecord(value) || typeof value.id !== 'string') continue
    // Each would be classified against the same stored row and written and audited on its own (KOE-1616).
    if (ids.has(value.id)) throw new LambdaError(422, `Registration '${value.id}' is sent twice`)
    ids.add(value.id)

    submissions.push({
      eventResult: pickSubmittedResult(value.eventResult, confirmedEvent, judges),
      id: value.id,
      ...(typeof value.stationId === 'string' ? { stationId: value.stationId } : {}),
      ...(typeof value.basedOn === 'string' ? { basedOn: value.basedOn } : {}),
      ...(value.outcomeBasedOn == null ? {} : { outcomeBasedOn: pickOutcomeBase(value.outcomeBasedOn) }),
    })
  }

  return submissions
}

type RoundOutcomes = Pick<SubmittedEventResult, 'elimination' | 'retirement'>

/**
 * The outcome a post's save leaves on a round scored at posts (KOE-1615). A post sets, changes or clears
 * an outcome at its own exercises. Where the stored one or the submitted one is held elsewhere
 * (`outcomeHeldElsewhere`) the stored pair stands, or none: the save's scores still go in, and a page
 * echoing an outcome the secretary has since cleared saves without it.
 */
const postOutcomes = (
  submitted: RoundOutcomes,
  stored: RoundOutcomes | undefined,
  exercises: readonly number[]
): RoundOutcomes =>
  outcomeHeldElsewhere(stored, exercises) || outcomeHeldElsewhere(submitted, exercises) ? (stored ?? {}) : submitted

/** Where a qualitative type's post is the whole trial, its outcome is at that post, whatever the body claims. */
const atPost = (outcomes: RoundOutcomes, stationId: string): RoundOutcomes => ({
  ...(outcomes.elimination ? { elimination: { ...outcomes.elimination, stationId } } : {}),
  ...(outcomes.retirement ? { retirement: { ...outcomes.retirement, stationId } } : {}),
})

/**
 * What a tokenized station link may write: its post's scores and the outcome that ended the round, where
 * it is the post's own (`postOutcomes`). The event secretary's endpoint shares the classification but not
 * this rule, and may change any outcome. The whole-round fields, the certificates and the notes, are the
 * secretary's: they are dropped here, and the stored ones stand (`withSecretaryFields`). Except where
 * there is no round to score: a qualitative type's post *is* the whole trial, and its recording is the
 * judge's decision and who made it, so those two go through. Scoped against each reading of the dog the
 * classification makes, since what the outcome may be depends on the one stored (KOE-1490).
 */
export const stationScopedSubmission = (
  submission: ResultSubmission,
  stationId: string,
  confirmedEvent: JsonConfirmedEvent,
  registration: JsonRegistration
): ResultSubmission => {
  const { tasks, resultCode, judge } = submission.eventResult
  const qualitative = !scoresAtPosts(formatTypeOf(confirmedEvent))
  const exercises = qualitative ? [] : stationExercises(confirmedEvent, registration, stationId)
  const { elimination, retirement } = qualitative
    ? atPost(submission.eventResult, stationId)
    : postOutcomes(submission.eventResult, registration.eventResult, exercises)

  return {
    eventResult: {
      ...(tasks ? { tasks } : {}),
      ...(elimination ? { elimination } : {}),
      ...(retirement ? { retirement } : {}),
      ...(qualitative && resultCode ? { resultCode } : {}),
      ...(qualitative && judge ? { judge } : {}),
    },
    id: submission.id,
    stationId,
    ...(submission.basedOn ? { basedOn: submission.basedOn } : {}),
    ...(submission.outcomeBasedOn ? { outcomeBasedOn: submission.outcomeBasedOn } : {}),
  }
}

/** The fields of a result that are the event secretary's, whichever way the trial is scored. */
type SecretaryFields = Pick<SubmittedEventResult, 'cert' | 'notes' | 'resCert'>

/**
 * What a save leaves of one such field: the stored value where it sends none. A false or an empty text
 * clears the value and is stored as no field at all, so where nothing is stored it changes nothing.
 */
const leftOfField = <T extends boolean | string>(sent: T | undefined, stored: T | undefined): T | undefined => {
  if (sent) return sent
  return sent === undefined || !stored ? stored : undefined
}

/**
 * The submission with the certificates and the notes it leaves on the dog (KOE-1704). A field left out
 * keeps the stored value: the row is built from the submission alone, so it would be wiped otherwise. A
 * post's save never sets or clears them, by the station's link or in the secretary's view of the post.
 */
const withSecretaryFields = (submission: ResultSubmission, stored: SecretaryFields | undefined): ResultSubmission => {
  const { cert: _cert, notes: _notes, resCert: _resCert, ...rest } = submission.eventResult
  const sent: SecretaryFields = submission.stationId ? {} : submission.eventResult
  const cert = leftOfField(sent.cert, stored?.cert)
  const notes = leftOfField(sent.notes, stored?.notes)
  const resCert = leftOfField(sent.resCert, stored?.resCert)

  return {
    ...submission,
    eventResult: {
      ...rest,
      ...(cert === undefined ? {} : { cert }),
      ...(notes === undefined ? {} : { notes }),
      ...(resCert === undefined ? {} : { resCert }),
    },
  }
}

/**
 * Recompute rather than trust. The client sends task scores and the judge's own calls; the totals, the
 * percentage and the composed result are derived here from the event's own course, so a client cannot
 * report a prize its scores do not support.
 */
const resolveFor = (
  confirmedEvent: JsonConfirmedEvent,
  registration: Pick<JsonRegistration, 'class' | 'eventType' | 'group' | 'startGroup'>,
  submitted: SubmittedEventResult,
  updatedAt: string,
  updatedBy: string
): JsonEventResult => {
  const eventClass = registration.class ?? undefined

  return {
    ...resolveEventResult(submitted, {
      eventClass,
      eventType: formatTypeOf(confirmedEvent),
      round: dogRound(confirmedEvent, rotationDogOf(registration)),
    }),
    updatedAt,
    updatedBy,
  }
}

/**
 * What a submission turns out to be, decided before anything is written. Keeping the decision apart
 * from the writing is what lets the loop below read as three outcomes rather than as one long branch.
 */
type SubmissionOutcome =
  | { kind: 'unchanged'; eventResult: JsonEventResult }
  | { kind: 'conflict'; stored: JsonEventResult; submitted: JsonEventResult }
  | { kind: 'save'; eventResult: JsonEventResult; hadStored: boolean }

/**
 * Whether a post's save changes an outcome that is no longer the one it was changed from, to something else
 * than what is stored now (KOE-1491). A page from before `outcomeBasedOn` sends none and is not asked.
 */
const outcomeContested = (
  stored: JsonEventResult,
  { eventResult, outcomeBasedOn }: Pick<ResultSubmission, 'eventResult' | 'outcomeBasedOn'>
): boolean =>
  outcomeBasedOn !== undefined && outcomeDiffers(stored, outcomeBasedOn) && outcomeDiffers(stored, eventResult)

/**
 * A post's save with the outcome it leaves. One that states neither an outcome nor what it was changed from
 * keeps the stored pair, since another writer may have recorded it after the post's page was read (KOE-1491).
 */
const withStoredOutcome = (submission: ResultSubmission, stored: RoundOutcomes | undefined): ResultSubmission => {
  const { eventResult, outcomeBasedOn } = submission
  if (outcomeBasedOn || eventResult.elimination || eventResult.retirement) return submission
  const { elimination, retirement } = stored ?? {}
  return {
    ...submission,
    eventResult: { ...eventResult, ...(elimination ? { elimination } : {}), ...(retirement ? { retirement } : {}) },
  }
}

const classifySubmission = (
  confirmedEvent: JsonConfirmedEvent,
  registration: JsonRegistration,
  received: ResultSubmission,
  timestamp: string,
  userName: string
): SubmissionOutcome => {
  const stored = registration.eventResult
  // A post's slice of a scored round is its tasks, the exercises the dog's group does there. Where
  // nothing is scored the post is the whole trial, and its submission is the whole result, compared,
  // versioned and merged as one.
  const stationId = scoresAtPosts(formatTypeOf(confirmedEvent)) ? received.stationId : undefined
  const submission = stationId ? withStoredOutcome(received, stored) : received
  const exercises = stationId ? stationExercises(confirmedEvent, registration, stationId) : []
  const renewed = outcomeExercises(
    stored,
    submission.eventResult,
    exercisePostsOf(dogRound(confirmedEvent, rotationDogOf(registration)))
  )
  const stamped = (tasks: readonly SubmittedTask[]) =>
    stampTasks(tasks, stored?.tasks, renewed, { updatedAt: timestamp, updatedBy: userName })
  // A post's save stays as it was sent, where a stored blank marks its place in the queue as done. On a whole
  // round a blank with nothing stored is nothing: stored, its stamp would give the post a version nobody wrote.
  const sentTasks = stationId
    ? submission.eventResult.tasks
    : submission.eventResult.tasks?.filter(
        (task) => isRecordedTask(task) || stored?.tasks?.some((entry) => holdsScore(entry, task))
      )
  const submittedTasks = sentTasks && stamped(sentTasks)
  const submitted: SubmittedEventResult = { ...submission.eventResult, tasks: submittedTasks }
  const resolve = (result: SubmittedEventResult) =>
    resolveFor(confirmedEvent, registration, result, timestamp, userName)

  // A retry from the field is the common case, not an edge case: the venue's connection drops, the
  // secretary saves again, and the first attempt turns out to have landed. Comparing content rather
  // than version makes that read as already stored, not as someone else's competing edit.
  const alreadyStored = stationId
    ? sameStationTasks(stored?.tasks, submittedTasks, exercises) && !outcomeDiffers(stored, submitted)
    : sameEventResult(stored, resolve(submitted))

  if (alreadyStored) return { eventResult: stored ?? resolve(submitted), kind: 'unchanged' }

  // Only a genuinely different result written by someone else is a conflict. Scoped to the post when
  // the submission is: two stations scoring the same dog touch different tasks and must not collide.
  // A post's version says nothing of an outcome at another post, or of one at a post without scores, so
  // the outcome a post changed is compared by what it was changed from.
  const storedVersion = editVersion(stored, stationId ? exercises : undefined)
  const outdated = storedVersion !== undefined && storedVersion !== submission.basedOn

  if (stored && (outdated || (stationId && outcomeContested(stored, submission)))) {
    return { kind: 'conflict', stored, submitted: resolve(submitted) }
  }

  // Merge rather than replace, or a station secretary's save carries away the scores another post
  // already recorded for the same dog. Stamped again after the merge: the secretary's view of one post may
  // change the outcome of another, and that post's stored tasks are what moves its version.
  const tasks = stationId ? stamped(mergeStationTasks(stored?.tasks, submittedTasks, exercises)) : submittedTasks

  return { eventResult: resolve({ ...submitted, tasks }), hadStored: Boolean(stored), kind: 'save' }
}

/** Whether a task sends back the points stored at its address, unchanged. */
const keepsStoredPoints = (
  task: Pick<JsonEventResultTask, 'exercise' | 'part' | 'points'>,
  stored: readonly JsonEventResultTask[]
) => stored.some((item) => holdsScore(item, task) && item.points === task.points)

/** What a post's save or the event save is told when the layout it was made against has changed. */
const LAYOUT_CHANGED_MESSAGE = 'The results changed while the stations were saved; save again'

/**
 * Refuse a score the round cannot hold. The totals are recomputed rather than trusted, but a
 * recomputation happily sums an out-of-range figure — 30 points on a 20-point task would derive an
 * unearned prize as faithfully as a real score — and a task naming a slot outside the round would
 * ride along stored forever. A post's submission may hold only the exercises the dog's group does at the
 * post: a page opened before the running order changed would otherwise send an exercise the merge leaves
 * out and report it saved, so it is told the layout changed (409), and its page says so, reads the list
 * again and lets go of the dog (KOE-1694).
 */
const validateSubmittedTasks = (
  round: readonly ExerciseSlot[],
  submission: ResultSubmission,
  exercises: readonly number[] | undefined,
  { step, stored }: { step: number; stored: readonly JsonEventResultTask[] }
): void => {
  const tasks = submission.eventResult.tasks
  if (!tasks?.length) return

  for (const task of tasks) {
    const slot = round.find((item) => holdsScore(item, task))
    if (!slot) {
      throw new LambdaError(422, `Task ${taskName(task)} is not part of the round`)
    }
    if (exercises && !exercises.includes(task.exercise)) {
      throw httpError(409, { error: 'staleData', message: LAYOUT_CHANGED_MESSAGE })
    }

    const ceiling = taskEntryCeiling({ maxPoints: slot.maxPoints, ...(task.recalled ? { recalled: true } : {}) }, step)
    if (task.points !== null && (task.points < 0 || task.points > ceiling)) {
      throw new LambdaError(422, `Task points ${task.points} out of range for ${taskName(task)}`)
    }
    // The trial's step, by the browser's rule (KOE-1736). A score stored before the step was held to
    // stands while it is sent back unchanged, so an older half point is refused only once it is edited.
    if (task.points !== null && !isOnPointStep(task.points, step) && !keepsStoredPoints(task, stored)) {
      throw new LambdaError(422, `Task points ${task.points} not on the step of ${step} for ${taskName(task)}`)
    }
  }
}

/**
 * Whether a retirement brings a withheld laatuarvostelu that only a judge's stop in NOME-A can have
 * (KOE-1692). The stored one stands while its cause does.
 */
const bringsUnofferedWithholding = (
  retirement: EventResultRetirement | undefined,
  stored: EventResultRetirement | undefined,
  formatType: string
): boolean => {
  if (!retirement?.assessmentWithheld) return false
  if (stored?.assessmentWithheld && stored.cause === retirement.cause) return false
  return retirement.cause !== 'judgeStopped' || !mayWithholdAssessment(formatType)
}

/** The outcome a submission brings that the dog's round cannot have ended with, as `unofferedValue` words it. */
const unofferedOutcome = (
  { elimination, retirement }: RoundOutcomes,
  stored: RoundOutcomes | undefined,
  formatType: string,
  exercisePosts: readonly string[]
): string | undefined => {
  const cause = retirement?.cause
  if (cause && cause !== stored?.retirement?.cause && !retirementCauses(formatType).includes(cause)) {
    return `Retirement cause '${cause}' is not valid for ${formatType}`
  }
  if (bringsUnofferedWithholding(retirement, stored?.retirement, formatType)) {
    return `A withheld assessment is not valid for '${cause}' in ${formatType}`
  }
  const lost =
    lostExerciseBrought(elimination, stored?.elimination, exercisePosts) ??
    lostExerciseBrought(retirement, stored?.retirement, exercisePosts)
  return lost === undefined ? undefined : `Exercise ${lost} the round ended at is not part of the round`
}

/** What a task brings that no score of the dog's class can hold, as `unofferedValue` words it. */
const unofferedTask = (
  task: SubmittedTask,
  stored: readonly JsonEventResultTask[],
  recallable: boolean
): string | undefined => {
  const before = stored.find((item) => holdsScore(item, task))
  if (task.zeroFault && !takesZeroFault(task.points)) {
    const unchanged = before?.zeroFault === task.zeroFault && before.points === task.points
    if (!unchanged) return `Zero fault '${task.zeroFault}' is only for a zero, not for ${taskName(task)}`
  }
  return task.recalled && !recallable && !before?.recalled
    ? `A recall is only for ALO, not for ${taskName(task)}`
    : undefined
}

/**
 * The certificate a submission brings that the dog cannot have (KOE-1704), as `unofferedValue` words it:
 * one where its class awards none, or both, since the certificate is the winner's and the reserve
 * certificate the second dog's (§3.4, §5.4.1). The prize, the number of dogs and the retrieves are not
 * asked: the judge decides on those, and the entry screen only warns.
 */
const unofferedCertificate = (
  { cert, resCert }: SecretaryFields,
  stored: SecretaryFields | undefined,
  { eventType }: JsonConfirmedEvent,
  eventClass: JsonRegistration['class']
): string | undefined => {
  const brought = (cert && !stored?.cert) || (resCert && !stored?.resCert)
  if (!brought) return undefined
  if (!classAwardsCertificates({ eventType }, eventClass)) {
    return `A certificate is not awarded in ${[eventType, eventClass].filter(Boolean).join(' ')}`
  }
  return cert && resCert ? 'A dog is awarded a certificate or a reserve certificate, not both' : undefined
}

/**
 * The first value a submission brings that no entry screen offers (KOE-1708), or none: a retirement the
 * format does not have, a withheld laatuarvostelu but on a NOME-A judge's stop, an outcome at an exercise the
 * dog's round lacks, a certificate the dog cannot have (`unofferedCertificate`), a zero's reason on other
 * points, a recall outside ALO. The rules are in `src/lib`, where the screens read the same ones; two are the
 * server's alone: the recall's, since no screen offers one, and one certificate per dog. A value already
 * stored is not brought: the screens send the whole edit, so a row from before a rule, or from before a
 * change of the posts, stands while it is sent back unchanged.
 */
const unofferedValue = (
  confirmedEvent: JsonConfirmedEvent,
  registration: JsonRegistration,
  { tasks, ...result }: ResultSubmission['eventResult']
): string | undefined => {
  const stored = registration.eventResult
  const recallable = mayBeRecalled(confirmedEvent, registration.class)
  const inTasks = (tasks ?? []).flatMap((task) => unofferedTask(task, stored?.tasks ?? [], recallable) ?? [])
  return (
    unofferedOutcome(
      result,
      stored,
      formatTypeOf(confirmedEvent),
      exercisePostsOf(dogRound(confirmedEvent, rotationDogOf(registration)))
    ) ??
    unofferedCertificate(result, stored, confirmedEvent, registration.class) ??
    inTasks.at(0)
  )
}

/**
 * The results of a trial handed to the chief judge (or finished) are not the secretary's to change
 * (KOE-1140). Read as last written, because the lock is taken by another request, and asked only of a
 * submission that would change something: a retry of a save that already landed is still answered.
 */
const isEventLocked = async (eventId: string): Promise<boolean> => isResultsLocked(await getEvent(eventId, true))

/** A submission checked and classified against one reading of its dog, ready to be written or reported. */
interface PlannedSubmission {
  outcome: SubmissionOutcome
  /** The dog as read, which a save is written over. */
  registration: JsonRegistration
  /** The submission as classified: scoped to the post against this reading, where it came from one. */
  submission: ResultSubmission
}

/** What every classification of one batch shares. */
interface SubmissionContext {
  confirmedEvent: JsonConfirmedEvent
  /** The post of a tokenized station link, which scopes every submission of the batch to it. */
  stationId?: string
  timestamp: string
  userName: string
}

/**
 * What a submission turns out to be against this reading of its dog, refused where it cannot be read as a
 * result of the dog at all. What it brings that no screen offers is asked as it arrives (`planReceived`).
 * A post's submission is resolved and scoped against the same reading: the outcome it leaves depends on the
 * one stored (`stationScopedSubmission`, `withStoredOutcome`). So do the certificates and the notes any
 * submission leaves (`withSecretaryFields`).
 */
const planSubmission = (
  { confirmedEvent, stationId, timestamp, userName }: SubmissionContext,
  registration: JsonRegistration | undefined,
  received: ResultSubmission
): PlannedSubmission => {
  if (!registration) throw new LambdaError(404, `Registration '${received.id}' not found`)
  const scoped = stationId ? stationScopedSubmission(received, stationId, confirmedEvent, registration) : received
  const submission = withSecretaryFields(scoped, registration.eventResult)

  // A reserve never called up and a cancelled entry have no round to record. The views do not offer
  // them a row, so this is a client working from a list that has moved on since it loaded — refusing
  // is what stops a result being attributed to a dog that was not there.
  if (!isScorableRegistration(registration)) {
    throw new LambdaError(422, `Registration '${submission.id}' did not run`)
  }

  if (scoresAtPosts(formatTypeOf(confirmedEvent))) {
    const { stationId } = submission
    validateSubmittedTasks(
      dogRound(confirmedEvent, rotationDogOf(registration)),
      submission,
      stationId ? stationExercises(confirmedEvent, registration, stationId) : undefined,
      { step: pointStep(confirmedEvent), stored: registration.eventResult?.tasks ?? [] }
    )
  }

  // The alphabet is the event type's own: a pass/fail test awards 1 or 0 and nothing else, so a code
  // outside it is a client bug to refuse, not a judgement to store.
  const { resultCode } = submission.eventResult
  const formatType = formatTypeOf(confirmedEvent)
  if (resultCode && !availableResultCodes(formatType).includes(resultCode)) {
    throw new LambdaError(422, `Result code '${resultCode}' is not valid for ${formatType}`)
  }

  return {
    outcome: classifySubmission(confirmedEvent, registration, submission, timestamp, userName),
    registration,
    submission,
  }
}

/** The plan of a submission as it arrives: a save that brings a value no screen offers is refused (`unofferedValue`). */
const planReceived = (
  context: SubmissionContext,
  registration: JsonRegistration | undefined,
  received: ResultSubmission
): PlannedSubmission => {
  const planned = planSubmission(context, registration, received)
  const unoffered =
    planned.outcome.kind === 'save' &&
    unofferedValue(context.confirmedEvent, planned.registration, planned.submission.eventResult)
  if (unoffered) throw new LambdaError(422, unoffered)
  return planned
}

/**
 * Writes a dog's save over the result it was classified against (KOE-1490). Another request may have
 * written the dog since the batch read it: then the row is read again as last written and the same
 * submission planned afresh against it, so another post's scores merge in, the same content is
 * unchanged, and a different result is an ordinary conflict. A save still losing after the attempts is
 * a conflict too, and the other dogs of the batch go on. Answers the plan that stands.
 */
const settleSubmission = async (
  eventId: string,
  context: SubmissionContext,
  received: ResultSubmission,
  planned: PlannedSubmission
): Promise<PlannedSubmission> => {
  // The save as it last lost, a conflict with the result it was written over. Every attempt after the first
  // works from a row read after a result was stored, so the last attempt always has one.
  let lost: PlannedSubmission | undefined
  try {
    return await retryOnConditionFailure({
      exhausted: (error) => error,
      initial: planned,
      maxAttempts: RESULTS_WRITE_ATTEMPTS,
      reread: async () => planSubmission(context, await readRegistration(eventId, received.id, true), received),
      work: async (current: PlannedSubmission) => {
        const { outcome, registration } = current
        if (outcome.kind === 'save') {
          const stored = registration.eventResult
          lost = stored && { ...current, outcome: { kind: 'conflict', stored, submitted: outcome.eventResult } }
          await writeEventResult(eventId, registration.id, outcome.eventResult, stored?.updatedAt)
        }
        return current
      },
    })
  } catch (error) {
    if (!isConditionalCheckFailure(error) || !lost) throw error
    return lost
  }
}

/**
 * Classify, write and audit a batch of result submissions. Shared by the event secretary's endpoint
 * and the tokenized station endpoint, so the two cannot drift on what counts as a retry, a conflict
 * or a save. `userName` is whoever this write is attributed to, and `stationId` the post a station
 * link scopes every submission to.
 */
export const processResultSubmissions = async (
  eventId: string,
  confirmedEvent: JsonConfirmedEvent,
  registrations: readonly JsonRegistration[],
  submissions: readonly ResultSubmission[],
  userName: string,
  stationId?: string
): Promise<ProcessedResultSubmissions> => {
  // One timestamp for the batch, so every task the batch changes shares a version.
  const context: SubmissionContext = { confirmedEvent, stationId, timestamp: new Date().toISOString(), userName }

  const patches: Patch<JsonRegistration>[] = []
  const saved: StoredEventResult[] = []
  const unchanged: StoredEventResult[] = []
  const conflicts: EventResultConflict[] = []
  let locked = false

  // Decide first, write second: a submission that is refused outright refuses the batch before a dog is written.
  const planned = submissions.map((received) => ({
    first: planReceived(
      context,
      registrations.find((item) => item.id === received.id),
      received
    ),
    received,
  }))

  // One dog at a time, the lock asked of the row as last written before each: a hand-over that takes the
  // lock while a batch is being written stops the dogs not yet written, and the ones that were stay.
  // A retry of a save that already landed is answered without asking the lock, and writes nothing.
  await mapWithConcurrency(planned, 1, async ({ first, received }) => {
    if (first.outcome.kind !== 'unchanged') {
      locked ||= await isEventLocked(eventId)
      if (locked) return
    }

    const { outcome, registration, submission } = await settleSubmission(eventId, context, received, first)
    if (outcome.kind === 'unchanged') {
      unchanged.push({ eventResult: outcome.eventResult, id: submission.id })
      return
    }
    if (outcome.kind === 'conflict') {
      conflicts.push({
        id: submission.id,
        ...(submission.stationId ? { stationId: submission.stationId } : {}),
        stored: outcome.stored,
        submitted: outcome.submitted,
      })
      return
    }

    const { eventResult } = outcome
    await audit({
      auditKey: registrationAuditKey({ eventId, id: submission.id }),
      ...resultSavedAudit(
        outcome.hadStored,
        auditResultText(eventResult, formatTypeOf(confirmedEvent), registration.class ?? undefined)
      ),
      user: userName,
    })

    patches.push({ eventResult: eventResultPatch(registration.eventResult, eventResult), id: submission.id })
    saved.push({ eventResult, id: submission.id })
  })

  return { conflicts, locked, patches, saved, unchanged }
}

/** A dog on one side of a change: its row, and the trial whose posts and running orders it runs by. */
interface DogInTrial {
  event: JsonConfirmedEvent
  registration: JsonRegistration
}

/** Whom a recompute is attributed to, and when. */
interface RecomputeStamp {
  timestamp: string
  userName: string
}

/**
 * A dog whose stored result a change changes: of the event's posts, rotation or classes (KOE-1666), or of
 * the dog's own day, class or number (KOE-1705). The result as recomputed, and the recorded scores the
 * change drops. An empty field the change leaves out is gone from the result too, but is no score to ask
 * about (`isRecordedTask`).
 */
interface RecomputedResult {
  /** The dog as stored, which the secretary is told of and the result is written over. */
  registration: JsonRegistration & { eventResult: JsonEventResult }
  /** The dog and its trial after the change. */
  after: DogInTrial
  eventResult: JsonEventResult
  dropped: JsonEventResultTask[]
  /** The exercises the dropped scores are of, which the secretary is told: a split exercise is here once. */
  droppedExercises: number[]
  /** What the result was worked out again for, as the audit line says it. */
  cause: RecomputeCause
}

/** The stored result as the submission it was saved from, with only the scores the new round keeps. */
const storedAsSubmitted = (stored: JsonEventResult, tasks: JsonEventResultTask[]): SubmittedEventResult => {
  const {
    maxPoints: _maxPoints,
    percentage: _percentage,
    points: _points,
    result: _result,
    tasks: _tasks,
    updatedAt: _at,
    updatedBy: _by,
    ...rest
  } = stored
  return { ...rest, tasks }
}

const roundOf = ({ event, registration }: DogInTrial): ExerciseSlot[] => dogRound(event, rotationDogOf(registration))

const classChanges = (before: DogInTrial, after: DogInTrial): boolean =>
  (before.registration.class ?? undefined) !== (after.registration.class ?? undefined)

/** Whether the change brings the dog from the reserve list or the cancelled back among the participants. */
const returns = (before: DogInTrial, after: DogInTrial): boolean =>
  !isScorableRegistration(before.registration) && isScorableRegistration(after.registration)

/** The event save changes the trial, and every other writer the dog's own class or place in it. */
const recomputeCause = (before: DogInTrial, after: DogInTrial): RecomputeCause => {
  if (before.event !== after.event) return 'event'
  return classChanges(before, after) ? 'class' : 'place'
}

/**
 * One dog's result after a change, by the rule its save uses (`resolveFor`). Only a dog whose round scores
 * differently is looked at (another number of exercises, or an exercise split another way), one whose
 * class changes, which its result code names, and one that comes back among the participants, whose place
 * at the time of the scores is not known (`recordedRound`). Only a result that comes out different is
 * returned: the recompute is attributed to whoever saved the change, and moves the version only where
 * there is something new to see. A dog on the reserve list or cancelled after the change keeps its result.
 */
const recomputeFor = (before: DogInTrial, after: DogInTrial, stamp: RecomputeStamp): RecomputedResult | undefined => {
  const stored = before.registration.eventResult
  if (!stored || !isScorableRegistration(after.registration)) return undefined

  const comesBack = returns(before, after)
  const round = roundOf(after)
  const scoredRound = comesBack ? recordedRound(round, stored) : roundOf(before)
  if (!comesBack && !classChanges(before, after) && !roundsDiffer(scoredRound, round)) return undefined

  const { dropped, kept } = reconcileRoundTasks(scoredRound, round, stored.tasks)
  const eventResult = resolveFor(
    after.event,
    after.registration,
    storedAsSubmitted(stored, kept),
    stamp.timestamp,
    stamp.userName
  )
  if (sameEventResult(stored, eventResult)) return undefined

  const recorded = dropped.filter(isRecordedTask)
  return {
    after,
    cause: recomputeCause(before, after),
    dropped: recorded,
    // What the secretary is told of is exercises: the parts of one exercise count once.
    droppedExercises: [...new Set(recorded.map((task) => task.exercise))].sort((a, b) => a - b),
    eventResult,
    registration: { ...before.registration, eventResult: stored },
  }
}

/** Each dropped score, named by its dog, its exercise and the version it was recorded in. */
const dropKeys = (plan: readonly RecomputedResult[]): string[] =>
  plan
    .flatMap(({ dropped, registration }) =>
      dropped.map((task) => `${registration.id}|${task.exercise}#${task.part}|${task.updatedAt}`)
    )
    .sort((a, b) => a.localeCompare(b, 'en'))

/**
 * The confirmation of one set of drops. A score recorded or changed after the secretary was asked gives
 * another set, and so another confirmation: what they confirmed is never stretched over it.
 */
const dropConfirmation = (keys: readonly string[]): string => createHash('sha256').update(keys.join('\n')).digest('hex')

/** A dog as the secretary is told of it: where it is before the change. */
const namedDog = (registration: JsonRegistration): Omit<DroppedTasksDog, 'tasks'> => {
  const number = getRegistrationPlacement(registration)?.number
  return {
    id: registration.id,
    name: registration.dog.name ?? '',
    ...(registration.class ? { class: registration.class } : {}),
    ...(number === undefined ? {} : { number }),
  }
}

const droppedTasksBody = (plan: readonly RecomputedResult[]): ResultTasksDroppedBody => ({
  confirmation: dropConfirmation(dropKeys(plan)),
  dogs: plan
    .filter(({ dropped }) => dropped.length > 0)
    .map(({ droppedExercises, registration }) => ({ ...namedDog(registration), tasks: droppedExercises.length })),
  error: 'resultTasksDropped',
})

/**
 * What a patch must say for the open pages to arrive at the result as written: a key the save or the
 * recompute left out goes as `null`, inside the outcome too, or the pages would go on showing it and send
 * it back with their next edit (`patchTo`). A dog with nothing stored gets the whole result.
 */
const eventResultPatch = (
  stored: JsonEventResult | undefined,
  eventResult: JsonEventResult
): Patch<JsonEventResult> => {
  const patch = patchTo(stored, eventResult)
  // Always an object, as the result is; `patchTo` takes any value and so answers an unknown.
  return isObject(patch) ? patch : eventResult
}

/**
 * Writes one dog's recomputed result over the result it was recomputed from. A dog a post saved in the
 * meantime stops the save before the event is stored: saving again recomputes the dogs still different,
 * against what is stored then, and asks again about any score that would go.
 */
const writeRecomputed = async (
  eventId: string,
  { after, cause, droppedExercises, eventResult, registration }: RecomputedResult,
  userName: string
): Promise<Patch<JsonRegistration>> => {
  if (await isEventLocked(eventId)) throw httpError(423, { error: 'resultsLocked' })

  const { id } = registration
  try {
    await writeEventResult(eventId, id, eventResult, registration.eventResult.updatedAt)
  } catch (error) {
    if (isConditionalCheckFailure(error)) throw httpError(409, { error: 'staleData', message: LAYOUT_CHANGED_MESSAGE })
    throw error
  }

  await audit({
    auditKey: registrationAuditKey({ eventId, id }),
    ...resultRecomputedAudit(
      auditResultText(eventResult, formatTypeOf(after.event), after.registration.class ?? undefined),
      droppedExercises.length,
      cause
    ),
    user: userName,
  })
  return { eventResult: eventResultPatch(registration.eventResult, eventResult), id }
}

interface ResultRecomputeRequest {
  /** The event as stored, its days read as keys. */
  existing: JsonConfirmedEvent | undefined
  /** The event as it is about to be saved. */
  data: JsonConfirmedEvent
  /** What the secretary confirmed of the drops they were shown, from `?confirmDrops`. */
  confirmDrops: string | undefined
  timestamp: string
  userName: string
}

/**
 * Brings the stored results in step with a change of the event's posts, rotation or classes (KOE-1666),
 * before the event itself is saved: the dogs are written first, so a save that stops halfway leaves the
 * change unsaved and saving it again recomputes what is left. A trial whose results are handed over is
 * not changed (423), and a change that drops recorded scores is made only once the secretary has
 * confirmed that very set of drops (409 `resultTasksDropped` until then). Answers the patches for the
 * open pages, to be sent once the event is saved.
 */
export const recomputeEventResults = async ({
  confirmDrops,
  data,
  existing,
  timestamp,
  userName,
}: ResultRecomputeRequest): Promise<Patch<JsonRegistration>[]> => {
  if (!existing || !scoresAtPosts(formatTypeOf(data))) return []
  if (!objectsDiffer(roundInputsOf(existing), roundInputsOf(data))) return []

  const registrations = await readEventRegistrations(data.id, true)
  const plan = registrations.flatMap(
    (registration) =>
      recomputeFor({ event: existing, registration }, { event: data, registration }, { timestamp, userName }) ?? []
  )
  if (plan.length === 0) return []

  if (await isEventLocked(data.id)) throw httpError(423, { error: 'resultsLocked' })

  const keys = dropKeys(plan)
  if (keys.length && confirmDrops !== dropConfirmation(keys)) throw httpError(409, droppedTasksBody(plan))

  return mapWithConcurrency(plan, 1, (entry) => writeRecomputed(data.id, entry, userName))
}

/**
 * What of a stored result belongs to the class it was given in and cannot follow the dog to another
 * (KOE-1705), as the secretary is told of it, or none. This is the one place that says so:
 * - the judge's result of a type judged as a whole: the server does not work out another;
 * - a certificate, where the class the dog comes to awards none (`classAwardsCertificates`).
 * A result scored at posts is worked out again instead (`recomputeFor`), so of it only the certificate is
 * told. It holds for a dog on the reserve list or cancelled too, so one that comes back is in the class its
 * result was given in.
 */
const resultOfItsClass = (before: DogInTrial, after: DogInTrial): string | undefined => {
  const stored = before.registration.eventResult
  if (!stored || !classChanges(before, after)) return undefined

  const format = formatTypeOf(after.event)
  const certificates = [stored.cert && 'SERT', stored.resCert && 'vara-SERT']
  if (scoresAtPosts(format)) {
    if (classAwardsCertificates(after.event, after.registration.class)) return undefined
    return certificates.filter(Boolean).join(' ') || undefined
  }
  const result = shownEventResult(stored.result, format, before.registration.class ?? undefined)
  return [result, ...certificates].filter(Boolean).join(' ') || undefined
}

/**
 * A dog a move would take something recorded from, or nothing. One that is off the participants' list is
 * told as such: its number there is a place in a queue, and the results page does not show it.
 */
const refusedDog = (
  registration: JsonRegistration,
  exercises: number[],
  result: string | undefined
): MoveRefusedDog | undefined => {
  if (exercises.length === 0 && !result) return undefined

  const { number, ...dog } = namedDog(registration)
  const participant = isScorableRegistration(registration)
  return {
    ...dog,
    exercises,
    ...(participant && number !== undefined ? { number } : {}),
    ...(participant ? {} : { waiting: true }),
    ...(result ? { result } : {}),
  }
}

interface ResultMove {
  /** The trial, which the move leaves as it is. */
  event: JsonConfirmedEvent
  /** The dogs as stored, read as last written. */
  before: readonly JsonRegistration[]
  /** The same dogs as the request is about to leave them, the ones it only renumbers among them. */
  after: readonly JsonRegistration[]
  userName: string
}

/**
 * Whether a dog with a result runs on another day after the move. Its result, its placement and the day
 * sent to Kennelliitto are read by that day, so the move changes them though the result itself stays.
 */
const changesResultDay = (before: DogInTrial, after: DogInTrial): boolean =>
  isScorableRegistration(after.registration) &&
  getRegistrationGroupDay(getRegistrationPlacement(before.registration)?.date) !==
    getRegistrationGroupDay(getRegistrationPlacement(after.registration)?.date)

/**
 * The stored results through a move of dogs to another day, class, group or number (KOE-1705): the one
 * rule of every writer that moves them. The whole plan is made and checked here, before the caller writes
 * anything: a trial whose results are handed over does not change, nor do the days its results are read
 * by (423 `resultsLocked`), and a move that would lose something recorded is refused (409
 * `resultMoveRefused`, naming the dogs) until the secretary has removed it from the results. Unlike a
 * change of the posts, there is no confirming it.
 *
 * Answers the writes, for the caller to run before it writes the move: a move that stops halfway is
 * finished by making it again. They answer the patches for the open pages, one per dog changed.
 */
export const planMovedResults = async ({
  after,
  before,
  event,
  userName,
}: ResultMove): Promise<() => Promise<Patch<JsonRegistration>[]>> => {
  const stamp: RecomputeStamp = { timestamp: new Date().toISOString(), userName }
  const movedById = new Map(after.map((registration) => [registration.id, registration]))
  const plan: RecomputedResult[] = []
  const refused: MoveRefusedDog[] = []
  let otherDay = false

  for (const registration of before) {
    const moved = movedById.get(registration.id)
    if (!moved || !registration.eventResult) continue
    const from: DogInTrial = { event, registration }
    const to: DogInTrial = { event, registration: moved }
    const recomputed = scoresAtPosts(formatTypeOf(event)) ? recomputeFor(from, to, stamp) : undefined
    const dog = refusedDog(registration, recomputed?.droppedExercises ?? [], resultOfItsClass(from, to))
    if (dog) refused.push(dog)
    if (recomputed) plan.push(recomputed)
    otherDay ||= changesResultDay(from, to)
  }

  if (plan.length === 0 && refused.length === 0 && !otherDay) return () => Promise.resolve([])
  if (await isEventLocked(event.id)) throw httpError(423, { error: 'resultsLocked' })
  if (refused.length > 0) {
    const body: ResultMoveRefusedBody = { dogs: refused, error: 'resultMoveRefused' }
    throw httpError(409, body)
  }

  return () => mapWithConcurrency(plan, 1, (entry) => writeRecomputed(event.id, entry, userName))
}
