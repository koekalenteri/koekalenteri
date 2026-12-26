import type { TFunction } from 'i18next'
import type { MoveRefusedDog } from '../resultTasks'
import { APIError, refusalCode } from '@/api/http'
import { isResultMoveRefusedBody } from '../resultTasks'

interface RefusalReader {
  /** What the change left as it was, where that is not all of it. */
  lead?: string
  /** False for a class secretary's link, whose reader has no results page and asks the trial's secretary. */
  entersResults?: boolean
}

const exercisesLine = ({ class: eventClass = '', exercises, name, number }: MoveRefusedDog, t: TFunction): string => {
  const values = { count: exercises.length, dog: name, eventClass, exercises: exercises.map(String) }
  return number === undefined
    ? t('event.resultMoveRefused.dogWithoutNumber', values)
    : t('event.resultMoveRefused.dog', { ...values, number })
}

const refusedDogs = (dogs: readonly MoveRefusedDog[], t: TFunction): string =>
  dogs
    .flatMap((dog) => [
      ...(dog.exercises.length > 0 ? [exercisesLine(dog, t)] : []),
      ...(dog.result ? [t('event.resultMoveRefused.dogResult', { dog: dog.name, result: dog.result })] : []),
    ])
    .join(', ')

/**
 * Why the server would not move dogs to another day, class or number over their results (KOE-1705), or
 * undefined for any other error. Every place a dog is moved from tells it through here: the class view,
 * the registration's edit dialog and the start numbers. A dog on the reserve list or cancelled is not on
 * the results page, so it is told what to do on its own.
 */
export const resultMoveRefusal = (
  error: unknown,
  t: TFunction,
  { entersResults = true, lead }: RefusalReader = {}
): string | undefined => {
  if (!(error instanceof APIError)) return undefined
  if (refusalCode(error) === 'resultsLocked') {
    return lead ? `${lead} ${t('startNumbers.resultsLocked')}` : t('event.resultsLocked')
  }
  if (!isResultMoveRefusedBody(error.body)) return undefined

  const waiting = error.body.dogs.filter((dog) => dog.waiting)
  const participants = error.body.dogs.filter((dog) => !dog.waiting)
  const sentences = [lead ?? t('event.resultMoveRefused.notSaved')]
  if (participants.length > 0) {
    sentences.push(
      t('event.resultMoveRefused.lost', { dogs: refusedDogs(participants, t) }),
      t(entersResults ? 'event.resultMoveRefused.removeFirst' : 'event.resultMoveRefused.askSecretary')
    )
  }
  if (waiting.length > 0) sentences.push(t('event.resultMoveRefused.waiting', { dogs: refusedDogs(waiting, t) }))
  return sentences.join(' ')
}
