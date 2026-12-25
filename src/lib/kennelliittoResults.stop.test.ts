import koemuotoNOME_A from '../lambda/lib/KLIntegraatio-fixtures/koemuoto-NOME-A.json'
import { legacyDayValue } from '../test-utils/finnishDays'
import { buildKcResult } from './kennelliittoResults'
import { resolveEventResult } from './results'

const chief = { id: 1000001, name: 'Pääty Tuomari' }

describe("a NOME-A judge's stop sent to Omakoira", () => {
  // Omakoira takes both rows with keskeytetty: true (Testi2, 4.11.2026, KOE-1647).
  it.each([
    ['the withheld laatuarvostelu as the dash', { assessmentWithheld: true }, 'A-'],
    ['any other stop as the nought', {}, 'A0'],
  ])('sends %s, with keskeytetty (KOE-1692)', (_name, withholding, tulos) => {
    const eventResult = {
      ...resolveEventResult({ retirement: { cause: 'judgeStopped', ...withholding } }, { eventType: 'NOME-A' }),
      updatedAt: '2026-09-26T12:00:00.000Z',
      updatedBy: 'Sihteeri',
    }

    const outcome = buildKcResult(
      { classes: [], eventType: 'NOME-A', judges: [chief], kcGuid: '2b81e6a1-559b-407c-87c7-b8a9b89b1987' },
      {
        dog: { name: 'Hukka', regNo: 'FI12345/21' },
        eventResult,
        group: { date: legacyDayValue('2026-09-25T21:00:00.000Z'), key: '2026-09-26-ap', number: 3 },
        id: 'reg-1',
      },
      koemuotoNOME_A
    )

    expect(outcome).toMatchObject({ body: { keskeytetty: true, tulos }, ok: true })
  })
})
