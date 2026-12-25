import type { DayKey, EventRotationGroup, EventStation, JsonConfirmedEvent, JsonRegistration } from '../../types'
import { asJsonConfirmedEvent, asJsonRegistration } from './helpers'

/**
 * A NOWT trial whose running orders differ by day, class and number, and a dog scored in one of them
 * (KOE-1705): what each writer that moves a dog is tested with. ALO's numbers 1-9 on the first day do
 * three exercises. Its numbers 10-19, AVO and ALO on the second day do two, so a dog that moves there
 * would lose one. ALO on the third day and its numbers from 20 do four, and VOI three, so nothing is lost.
 */
export const SCORED_DAYS = { first: '2030-06-01', second: '2030-06-02', third: '2030-06-03' } as const

const judge = { id: 1000001, name: 'Pääty Tuomari' }

const postsOf = (date: DayKey, count: number): EventStation[] =>
  Array.from({ length: count }, (_, index) => ({
    date,
    id: `${date}/${index + 1}`,
    judges: [judge],
    number: index + 1,
  }))

const order = (date: DayKey, count: number, group: Omit<EventRotationGroup, 'exercises'>): EventRotationGroup => ({
  ...group,
  exercises: postsOf(date, count).map(({ id }) => ({ stationId: id })),
})

export const scoredTrial = (overrides: Partial<JsonConfirmedEvent> = {}): JsonConfirmedEvent =>
  asJsonConfirmedEvent({
    classes: [
      { class: 'ALO', date: SCORED_DAYS.first },
      { class: 'ALO', date: SCORED_DAYS.second },
      { class: 'ALO', date: SCORED_DAYS.third },
      { class: 'AVO', date: SCORED_DAYS.first },
      { class: 'VOI', date: SCORED_DAYS.first },
    ],
    endDate: SCORED_DAYS.third,
    eventType: 'NOWT',
    id: 'scored-trial',
    judges: [judge],
    organizer: { id: 'org-1', name: 'Org' },
    rotations: [
      order(SCORED_DAYS.first, 3, { class: 'ALO', firstNumber: 1, lastNumber: 9 }),
      order(SCORED_DAYS.first, 2, { class: 'ALO', firstNumber: 10, lastNumber: 19 }),
      order(SCORED_DAYS.first, 4, { class: 'ALO', firstNumber: 20, lastNumber: 99 }),
      order(SCORED_DAYS.first, 2, { class: 'AVO' }),
      order(SCORED_DAYS.first, 3, { class: 'VOI' }),
      order(SCORED_DAYS.second, 2, { class: 'ALO' }),
      order(SCORED_DAYS.third, 4, { class: 'ALO' }),
    ],
    startDate: SCORED_DAYS.first,
    startNumbersPublished: { ALO: true },
    state: 'confirmed',
    stations: [...postsOf(SCORED_DAYS.first, 4), ...postsOf(SCORED_DAYS.second, 2), ...postsOf(SCORED_DAYS.third, 4)],
    ...overrides,
  })

export const SCORED_AT = '2030-06-01T10:00:00.000Z'

export const participantGroup = (date: DayKey, number: number) => ({
  date,
  key: `${date}-ap`,
  number,
  time: 'ap' as const,
})

/** The dog scored 16 in each of its three exercises: 48 of 60, ALO1. */
export const scoredDog = (overrides: Partial<JsonRegistration> = {}): JsonRegistration =>
  asJsonRegistration({
    class: 'ALO',
    dog: { name: 'Koira A', regNo: 'FI10001/20' },
    eventId: 'scored-trial',
    eventResult: {
      maxPoints: 60,
      percentage: 80,
      points: 48,
      result: 'ALO1',
      tasks: [1, 2, 3].map((exercise) => ({ exercise, judge, part: 0 as const, points: 16 })),
      updatedAt: SCORED_AT,
      updatedBy: 'Tulossihteeri',
    },
    eventType: 'NOWT',
    group: participantGroup(SCORED_DAYS.first, 1),
    id: 'dog-a',
    messagesSent: { invitation: true },
    state: 'ready',
    ...overrides,
  })

/** How the refusal names the dog when it would lose one exercise. */
export const refusedMove = {
  dogs: [{ class: 'ALO', exercises: [3], id: 'dog-a', name: 'Koira A', number: 1 }],
  error: 'resultMoveRefused',
}
