import type { TFunction } from 'i18next'
import { APIError } from '@/api/http'
import { resultMoveRefusal } from './resultMoveRefusal'

const translate = vi.fn((key: string, options?: object) => (options ? `${key} ${JSON.stringify(options)}` : key))
// A branded TFunction cannot be satisfied by a plain mock; converted at this one boundary.
const t = translate as unknown as TFunction

const refusal = (status: number, body: Record<string, unknown> | string) =>
  new APIError(new Response(null, { status }), body)

describe('resultMoveRefusal', () => {
  beforeEach(() => vi.clearAllMocks())

  it('names each dog with the exercises and the result it would lose', () => {
    const dogs = [
      { class: 'ALO', id: 'a', name: 'Koira A', number: 1, tasks: 2 },
      { class: 'VOI', id: 'b', name: 'Koira B', result: 'VOI1 SERT', tasks: 1 },
      { id: 'c', name: 'Koira C', number: 3, result: 'ALO1', tasks: 0 },
    ]

    expect(resultMoveRefusal(refusal(409, { dogs, error: 'resultMoveRefused' }), t)).toContain(
      'event.resultMoveRefused.body'
    )

    const first = { count: 2, dog: 'Koira A', eventClass: 'ALO', number: 1 }
    expect(translate).toHaveBeenCalledWith('event.resultTasksDropped.dog', first)
    const second = { count: 1, dog: 'Koira B', eventClass: 'VOI' }
    expect(translate).toHaveBeenCalledWith('event.resultTasksDropped.dogWithoutNumber', second)
    expect(translate).toHaveBeenCalledWith('event.resultMoveRefused.dogResult', { dog: 'Koira B', result: 'VOI1 SERT' })
    expect(translate).toHaveBeenCalledWith('event.resultMoveRefused.dogResult', { dog: 'Koira C', result: 'ALO1' })
    // The three lines above and the message they are put in: a dog that loses no scores has no line of them.
    expect(translate).toHaveBeenCalledTimes(5)
  })

  it('tells that the results are handed over', () => {
    expect(resultMoveRefusal(refusal(423, { error: 'resultsLocked' }), t)).toBe('event.resultsLocked')
  })

  it.each([
    ['another refusal', refusal(409, { error: 'staleData' })],
    ['a refusal without its dogs', refusal(409, { error: 'resultMoveRefused' })],
    ['a body that is not an object', refusal(409, 'nope')],
    ['anything that is not an API error', new Error('offline')],
  ])('leaves %s to the caller', (_name, error) => {
    expect(resultMoveRefusal(error, t)).toBeUndefined()
  })
})
