import type { EventResult } from '@/types'
import type { ResultEdit } from '../../components/stationScoring/types'
import { certificateOf } from '@/lib/certificates'
import { scoresAtPosts } from '@/lib/liveFormat'
import { outcomeDiffers, rebaseTasks } from '@/lib/resultTasks'
import { outcomeOf, sameResultEdit, seededResultEdit, withCertificate } from '../../components/stationScoring/types'

/**
 * A dog's unsaved edit on the results page and what it started from: the row as stored at the first change.
 * Held together, so an edit cannot outlive or lose the point its changes are measured from (KOE-1701).
 * `version` is undefined for a dog with no stored result, which is a version like any other: a save on it is
 * asked about as soon as anything is stored.
 */
export interface ResultDraft {
  edit: ResultEdit
  version?: DraftVersion
}

/** A stored result an edit started from. One with no `updatedAt` stands for a dog that had none (`heldDraft`). */
type DraftVersion = Omit<EventResult, 'updatedAt' | 'updatedBy'> & Partial<Pick<EventResult, 'updatedAt' | 'updatedBy'>>

/** A draft to rebase, with what is known of its outcome beside it. */
export interface TouchedDraft extends ResultDraft {
  /**
   * Whether the secretary has changed the outcome, even if back to what it was. It is a change either way: a
   * save whose answer was lost may have stored the outcome since taken back (KOE-1491).
   */
  outcomeTouched?: boolean
}

/** How the stored string reads back as an edit: by the trial's format (`formatTypeOf`) and the dog's class. */
interface ResultReading {
  eventType: string
  eventClass?: string
}

/** An edit as it would be saved on what is stored now. */
export interface RebasedEdit {
  edit: ResultEdit
  /** The exercises where the secretary and another writer each changed the score, to different values. */
  collidedExercises: number[]
  /** The same of the rest of the result: the outcome pair, or a qualitative type's whole result. */
  outcomeCollided: boolean
  /** The same of the certificate, which is an address of its own in every format (KOE-1704). */
  certificateCollided: boolean
}

/**
 * An edit against what is stored now, one rule at each address of the result: what the edit leaves as it
 * started takes the stored value, what the secretary changed stands, and it is a collision where the stored
 * value has also changed since the start and differs. A round's addresses are its tasks and its outcome, a
 * pair since only one of the two is ever recorded, and changed once touched (`outcomeTouched`). A
 * qualitative type's result is one address. The certificate is one of its own in both.
 */
export const rebaseResultEdit = (
  { edit, outcomeTouched, version }: TouchedDraft,
  current: EventResult | undefined,
  reading: ResultReading
): RebasedEdit => {
  const { eventClass, eventType } = reading
  const start = seededResultEdit(version, eventType, eventClass)
  const now = seededResultEdit(current, eventType, eventClass)
  const keptCertificate = edit.certificate === start.certificate
  const certificate = keptCertificate ? now.certificate : edit.certificate
  const certificateCollided =
    !keptCertificate && now.certificate !== start.certificate && now.certificate !== edit.certificate

  if (!scoresAtPosts(eventType)) {
    const sameResult = (a: ResultEdit, b: ResultEdit) => sameResultEdit(withCertificate(a), withCertificate(b))
    const untouched = sameResult(edit, start)
    return {
      certificateCollided,
      collidedExercises: [],
      edit: withCertificate(untouched ? now : edit, certificate),
      outcomeCollided: !untouched && !sameResult(now, start) && !sameResult(now, edit),
    }
  }

  const { collided, tasks } = rebaseTasks(start.tasks, edit.tasks, now.tasks)
  const untouched = !outcomeTouched && !outcomeDiffers(edit, start)
  return {
    certificateCollided,
    collidedExercises: collided,
    edit: withCertificate({ ...outcomeOf(untouched ? now : edit), tasks }, certificate),
    outcomeCollided: !untouched && outcomeDiffers(now, start) && outcomeDiffers(now, edit),
  }
}

/**
 * A draft as its row shows it (KOE-1775). How the round ended and the certificate follow what is stored for as long
 * as the secretary has not changed them, as a save takes them (`rebaseResultEdit`), and are then measured from that:
 * clearing one that came from another writer is the secretary's own change. The scores, and a qualitative type's
 * whole result, stay as the edit has them until it is saved.
 */
export const shownDraft = (
  { edit, outcomeTouched, version }: TouchedDraft,
  current: EventResult | undefined,
  { eventType }: ResultReading
): ResultDraft => {
  const start = certificateOf(version)
  const now = certificateOf(current)
  const takesCertificate = start !== now && (edit.certificate === start || edit.certificate === now)
  const changedOutcome = outcomeTouched || outcomeDiffers(edit, version)
  const takesOutcome =
    scoresAtPosts(eventType) && outcomeDiffers(current, version) && (!changedOutcome || !outcomeDiffers(edit, current))

  const { elimination, retirement, ...rest } = edit
  const outcome = takesOutcome ? (current ?? {}) : { elimination, retirement }
  return {
    edit: withCertificate({ ...rest, ...outcomeOf(outcome) }, takesCertificate ? now : edit.certificate),
    version: {
      ...version,
      ...(takesOutcome ? { elimination: current?.elimination, retirement: current?.retirement } : {}),
      ...(takesCertificate ? { cert: current?.cert, resCert: current?.resCert } : {}),
    },
  }
}

/**
 * What stays of a dog's edit when a save has settled only a part of it: the result as the save stored it, with
 * what the save could not take kept as the edit has it. What stays is measured from its own start, and saved on
 * the version it was made on, so that another writer's change to it is asked about. The rest is measured from
 * what is stored now, so that the next edit is no dispute with the secretary's own save.
 * `holds` tells the exercises that stay. A certificate the secretary changed always does, since no post's save
 * sends it.
 */
export const heldDraft = (
  { edit, version }: ResultDraft,
  stored: EventResult,
  holds: (exercise: number) => boolean,
  { eventClass, eventType }: ResultReading
): ResultDraft => {
  const start = seededResultEdit(stored, eventType, eventClass)
  const merged = <T extends { exercise: number }>(own: readonly T[] = [], settled: readonly T[] = []): T[] => [
    ...own.filter((task) => holds(task.exercise)),
    ...settled.filter((task) => !holds(task.exercise)),
  ]
  const changed = edit.certificate !== certificateOf(version)
  return {
    edit: withCertificate(
      { ...start, tasks: merged(edit.tasks, start.tasks) },
      changed ? edit.certificate : start.certificate
    ),
    version: {
      ...stored,
      ...(changed ? { cert: version?.cert, resCert: version?.resCert } : {}),
      tasks: merged(version?.tasks, stored.tasks),
      updatedAt: version?.updatedAt,
    },
  }
}

/**
 * Whether a save holds a collision: anywhere in a whole-round save, and in a post's own view at the exercises
 * it sends. A score held back for another post, and a certificate, which no post sends, are decided when the
 * whole round saves them.
 */
export const saveCollides = (rebased: RebasedEdit, sentExercises: readonly number[] | undefined): boolean =>
  rebased.outcomeCollided ||
  (!sentExercises && rebased.certificateCollided) ||
  rebased.collidedExercises.some((exercise) => !sentExercises || sentExercises.includes(exercise))
