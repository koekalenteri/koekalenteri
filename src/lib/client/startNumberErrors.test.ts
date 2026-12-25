import type { TFunction } from 'i18next'
import { APIError } from '@/api/http'
import { startNumberRefusal } from './startNumberErrors'

const translated = (key: string, values: object) => `${key} ${JSON.stringify(values)}`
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

  it("tells of the results the numbers would change, naming the class's own dog (KOE-1705)", () => {
    const dogs = [{ class: 'ALO', id: 'a', name: 'Koira A', number: 1, tasks: 1 }]

    expect(startNumberRefusal(refusal({ dogs, error: 'resultMoveRefused' }), t)).toMatch(
      /^event\.resultMoveRefused\.body .*Koira A/
    )
  })
})
