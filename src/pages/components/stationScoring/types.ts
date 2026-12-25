import type { ResultCode, SubmittedTask } from '@/lib/results'
import type { ExerciseSlot } from '@/lib/resultTasks'
import type {
  Certificate,
  EventResultElimination,
  EventResultRetirement,
  EventResultVersion,
  PublicJudge,
} from '@/types'
import { certificateOf } from '@/lib/certificates'
import { objectsDiffer } from '@/lib/diff'
import { scoresAtPosts } from '@/lib/liveFormat'
import { canBeStopped, deriveNowtResult, parseEventResultCode, saysAssessmentWithheld } from '@/lib/results'
import { byAddress, toScoredTasks } from '@/lib/resultTasks'

/**
 * One task as the secretary has it on screen. Identical to what goes on the wire: the server assigns
 * provenance, so nothing here has to invent a timestamp it would only overwrite.
 */
export type TaskEdit = SubmittedTask

/**
 * One dog's round as it stands on screen.
 *
 * How a round ended is held beside its scores rather than folded into the task list: a round that ended
 * early keeps what it earned up to then (KOE-1669).
 */
export interface ResultEdit {
  tasks: TaskEdit[]
  /** The judge's decision as entered, for event types where no derivation exists to produce one. */
  resultCode?: ResultCode
  /** Who judged the dog, for event types with no posts to attribute the scoring to. */
  judge?: PublicJudge
  elimination?: EventResultElimination
  retirement?: EventResultRetirement
  /** The certificate the judges awarded, entered on the results page alone: a post's view neither asks nor sends it. */
  certificate?: Certificate
}

export const emptyEdit: ResultEdit = { tasks: [] }

/** How a round ended, as far as it did: only the fields it has. */
export const outcomeOf = ({ elimination, retirement }: Pick<ResultEdit, 'elimination' | 'retirement'>) => ({
  ...(elimination ? { elimination } : {}),
  ...(retirement ? { retirement } : {}),
})

/** The edit with its certificate replaced, or taken away. */
export const withCertificate = (
  { certificate: _replaced, ...rest }: ResultEdit,
  certificate?: Certificate
): ResultEdit => (certificate ? { ...rest, certificate } : rest)

/** The result as it stands on screen: derived from the scores of the dog's round, or as the judge decided it. */
export const resultCodeOfEdit = (
  edit: ResultEdit,
  eventType: string,
  round: readonly ExerciseSlot[]
): ResultCode | undefined =>
  scoresAtPosts(eventType)
    ? deriveNowtResult({ ...outcomeOf(edit), tasks: toScoredTasks(round, edit.tasks) })
    : edit.resultCode

/**
 * What is stored as an edit starts from it, so a correction edits rather than replaces. A round scored at
 * posts is its tasks and how it ended; a qualitative type's recording is the judge's decision, read back out
 * of the stored string, and who made it.
 */
export const seededResultEdit = (
  stored:
    | Pick<EventResultVersion, 'cert' | 'elimination' | 'judge' | 'resCert' | 'result' | 'retirement' | 'tasks'>
    | undefined,
  eventType: string,
  eventClass?: string
): ResultEdit => {
  if (!stored) return emptyEdit

  const outcome = outcomeOf(stored)
  const certificate = certificateOf(stored)
  if (scoresAtPosts(eventType)) {
    return withCertificate(
      { ...outcome, tasks: (stored.tasks ?? []).map(({ updatedAt: _at, updatedBy: _by, ...task }) => task) },
      certificate
    )
  }

  const resultCode = parseEventResultCode(stored.result, eventType, eventClass)
  return withCertificate(
    {
      ...outcome,
      ...(stored.judge ? { judge: stored.judge } : {}),
      ...(resultCode ? { resultCode } : {}),
      tasks: [],
    },
    certificate
  )
}

/** A judge's stop as it stands beside a result: what it says of the laatuarvostelu follows the code, if any. */
const stopBesideCode = (stop: EventResultRetirement, eventType: string | undefined, resultCode?: ResultCode) => {
  if (!canBeStopped(eventType, resultCode)) return undefined
  if (!resultCode) return stop

  const { assessmentWithheld: _replaced, ...rest } = stop
  return saysAssessmentWithheld(eventType, resultCode) ? { ...rest, assessmentWithheld: true } : rest
}

/**
 * The edit with its result replaced. A code that cannot carry a judge's stop (`canBeStopped`) takes the
 * stop away with it: picking the prize is the secretary saying the trial was judged after all, and the
 * control that recorded the stop is greyed out at that code, so it could not take it back itself. A
 * NOME-A stop's dash and nought say whether the laatuarvostelu was withheld, so the stop follows the code
 * and the two never disagree (KOE-1692).
 */
export const withResultCode = (edit: ResultEdit, eventType?: string, resultCode?: ResultCode): ResultEdit => {
  const { resultCode: _replaced, retirement: before, ...rest } = edit
  const retirement = before?.cause === 'judgeStopped' ? stopBesideCode(before, eventType, resultCode) : before

  return {
    ...rest,
    ...(retirement ? { retirement } : {}),
    ...(resultCode ? { resultCode } : {}),
  }
}

/**
 * The edit reduced to what it would store: a task with nothing in it is no task, the order the slots
 * were touched in is nothing, and a judge is their id.
 */
const normalizeEdit = (edit: ResultEdit) => ({
  certificate: edit.certificate ?? null,
  elimination: edit.elimination ?? null,
  judge: edit.judge?.id ?? null,
  resultCode: edit.resultCode ?? null,
  retirement: edit.retirement ?? null,
  tasks: edit.tasks
    .filter((task) => task.points !== null && task.points !== undefined)
    .map((task) => ({
      exercise: task.exercise,
      judge: task.judge?.id ?? null,
      part: task.part,
      points: task.points,
      zeroFault: task.zeroFault ?? null,
    }))
    .sort(byAddress),
})

/**
 * Whether two edits would store the same thing — so a score typed and cleared again, or a result
 * picked and unpicked, is no change, and the save button says so like the rest of the app does.
 */
export const sameResultEdit = (a: ResultEdit, b: ResultEdit): boolean =>
  !objectsDiffer(normalizeEdit(a), normalizeEdit(b))
