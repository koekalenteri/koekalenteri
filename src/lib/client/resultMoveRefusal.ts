import type { TFunction } from 'i18next'
import type { DroppedTasksDog, MoveRefusedDog } from '../resultTasks'
import { APIError, refusalCode } from '@/api/http'
import { isResultMoveRefusedBody } from '../resultTasks'

/** A dog and the exercises it loses scores of, as a line of its own. */
export const droppedTasksLine = (dog: DroppedTasksDog, t: TFunction): string => {
  const values = { count: dog.tasks, dog: dog.name, eventClass: dog.class ?? '' }
  return dog.number === undefined
    ? t('event.resultTasksDropped.dogWithoutNumber', values)
    : t('event.resultTasksDropped.dog', { ...values, number: dog.number })
}

const refusedLines = (dog: MoveRefusedDog, t: TFunction): string[] => [
  ...(dog.tasks > 0 ? [droppedTasksLine(dog, t)] : []),
  ...(dog.result ? [t('event.resultMoveRefused.dogResult', { dog: dog.name, result: dog.result })] : []),
]

/**
 * Why the server would not move dogs to another day, class or number over their results (KOE-1705), or
 * undefined for any other error. Every place a dog is moved from tells it through here: the class view,
 * the registration's edit dialog and the start numbers.
 */
export const resultMoveRefusal = (error: unknown, t: TFunction): string | undefined => {
  if (!(error instanceof APIError)) return undefined
  if (refusalCode(error) === 'resultsLocked') return t('event.resultsLocked')
  if (!isResultMoveRefusedBody(error.body)) return undefined

  const dogs = error.body.dogs.flatMap((dog) => refusedLines(dog, t)).join(', ')
  return t('event.resultMoveRefused.body', { dogs })
}
