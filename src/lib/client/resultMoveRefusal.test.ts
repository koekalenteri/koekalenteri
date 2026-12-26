import type { Language } from '@/types'
import i18next from 'i18next'
import { APIError } from '@/api/http'
import { i18nInitOptions } from '@/i18n/config'
import { resultMoveRefusal } from './resultMoveRefusal'

/** The sentences as they are read, so the texts are held to too. */
const translator = async (lng: Language) => {
  const instance = i18next.createInstance()
  await instance.init({ ...i18nInitOptions(), lng })
  return instance.t
}

const refusal = (status: number, body: Record<string, unknown> | string) =>
  new APIError(new Response(null, { status }), body)
const refused = (...dogs: object[]) => refusal(409, { dogs, error: 'resultMoveRefused' })

const scored = { class: 'ALO', exercises: [5, 6], id: 'a', name: 'Koira A', number: 1 }
const certified = { class: 'VOI', exercises: [], id: 'b', name: 'Koira B', number: 2, result: 'SERT' }
const waiting = { class: 'ALO', exercises: [3], id: 'c', name: 'Koira C', waiting: true }

describe('resultMoveRefusal', () => {
  it('names each dog with the exercises or the certificate it would lose, and says to remove them first', async () => {
    const error = refused(scored, certified)

    expect(resultMoveRefusal(error, await translator('fi'))).toBe(
      'Muutosta ei tallennettu. Näiltä koirilta katoaisi kirjattuja tuloksia: Koira A (ALO, nro 1): rastit 5 ja 6, ' +
        'Koira B: SERT. Poista ne ensin tulosten syötössä ja tee muutos uudelleen.'
    )
    expect(resultMoveRefusal(error, await translator('en'))).toContain('Koira A (ALO, no. 1): exercises 5 and 6')
  })

  it('sends a dog off the participants back to where it ran, and not to the results page it is not on', async () => {
    const t = await translator('fi')

    const text = resultMoveRefusal(refused(waiting), t)
    expect(text).toContain('Koira C (ALO): rasti 3')
    expect(text).toContain('Palauta koira ensin entiselle paikalleen (sama päivä, luokka ja numero ryhmässä)')
    expect(text).not.toContain('Poista ne ensin')

    const both = resultMoveRefusal(refused(scored, waiting), t)
    expect(both).toContain('Poista ne ensin')
    expect(both).toContain('Palauta koira ensin')
  })

  it("sends a class secretary to the trial's secretary", async () => {
    const text = resultMoveRefusal(refused(scored), await translator('fi'), { entersResults: false })

    expect(text).toContain('Pyydä koesihteeriä')
    expect(text).not.toContain('Poista ne ensin')
  })

  it('says what was saved instead of that nothing was, when told', async () => {
    const t = await translator('fi')
    const lead = 'Koira A on päivällä.'

    expect(resultMoveRefusal(refused(scored), t, { lead })).toMatch(/^Koira A on päivällä\. Näiltä koirilta/)
    const locked = resultMoveRefusal(refusal(423, { error: 'resultsLocked' }), t, { lead })
    expect(locked).toMatch(/^Koira A on päivällä\. Tulokset on luovutettu/)
    expect(locked).not.toContain('eikä sitä tallennettu')
  })

  it('tells that the results are handed over', async () => {
    const t = await translator('fi')

    expect(resultMoveRefusal(refusal(423, { error: 'resultsLocked' }), t)).toBe(t('event.resultsLocked'))
  })

  it.each([
    ['another refusal', refusal(409, { error: 'staleData' })],
    ['a refusal without its dogs', refusal(409, { error: 'resultMoveRefused' })],
    ['a body that is not an object', refusal(409, 'nope')],
    ['anything that is not an API error', new Error('offline')],
  ])('leaves %s to the caller', async (_name, error) => {
    expect(resultMoveRefusal(error, await translator('fi'))).toBeUndefined()
  })
})
