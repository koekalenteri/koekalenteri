import type { TFunction } from 'i18next'
import { APIError } from '@/api/http'
import { movedWithoutNumber, startNumberRefusal } from './startNumberErrors'

const translated = (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key)
// A branded TFunction cannot be satisfied by a plain function; converted at this one boundary.
const t = translated as unknown as TFunction

/** A 422 as the API layer hands it on: the parsed body, whatever shape it came in. */
const refusal = (body: Record<string, unknown> | string) => new APIError(new Response(null, { status: 422 }), body)

describe('startNumberRefusal', () => {
  /**
   * The case the ticket is about: the sheet on screen is one class, and the dog holding the number
   * is in another. Saying which class is what makes the refusal act-on-able (KOE-1267).
   */
  it('names the number and the class holding it', () => {
    expect(startNumberRefusal(refusal({ error: 'startNumberTaken', eventClass: 'AVO', number: 3 }), t)).toBe(
      translated('startNumbers.takenInClass', { eventClass: 'AVO', number: 3 })
    )
  })

  it('still names the number when the holder has no class of its own', () => {
    expect(startNumberRefusal(refusal({ error: 'startNumberTaken', number: 7 }), t)).toBe(
      translated('startNumbers.taken', { number: 7 })
    )
  })

  it.each([
    ['startNumberAssignedTwice', 'startNumbers.assignedTwice'],
    ['startNumberOutsideClass', 'startNumbers.outsideClass'],
  ])('turns %s into its own sentence', (error, key) => {
    expect(startNumberRefusal(refusal({ error, number: 5 }), t)).toBe(translated(key, { number: 5 }))
  })

  it.each([
    ['a refusal it does not know', refusal({ error: 'somethingElse' })],
    ['a body that is not an object', refusal('nope')],
    ['anything that is not an API error', new Error('offline')],
  ])('falls back to the plain failure for %s', (_name, error) => {
    expect(startNumberRefusal(error, t)).toBe(translated('startNumbers.saveFailed', {}))
  })

  const refusedDogs = refusal({
    dogs: [{ class: 'ALO', exercises: [3], id: 'a', name: 'Koira A', number: 1 }],
    error: 'resultMoveRefused',
  })

  it('tells of the results the numbers would change, and whom to turn to on a link (KOE-1705)', () => {
    expect(startNumberRefusal(refusedDogs, t)).toMatch(/Koira A.*event\.resultMoveRefused\.removeFirst/)
    expect(startNumberRefusal(refusedDogs, t, false)).toMatch(/Koira A.*event\.resultMoveRefused\.askSecretary/)
  })
})

describe('movedWithoutNumber (KOE-1705)', () => {
  it.each([
    [
      'the results',
      refusal({
        dogs: [{ class: 'ALO', exercises: [3], id: 'a', name: 'Koira A', number: 1 }],
        error: 'resultMoveRefused',
      }),
      'event.resultMoveRefused.lost',
    ],
    ['the number', refusal({ error: 'startNumberTaken', number: 7 }), 'startNumbers.taken '],
    ['nothing the server said', new Error('offline'), 'startNumbers.saveFailed'],
  ])('says the move is saved and the number is not, over %s', (_name, error, reason) => {
    const text = movedWithoutNumber(error, 'Koira A', t)

    expect(text.startsWith(translated('startNumbers.movedWithoutNumber', { name: 'Koira A' }))).toBe(true)
    expect(text).toContain(reason)
    expect(text).not.toContain('event.resultMoveRefused.notSaved')
  })
})
