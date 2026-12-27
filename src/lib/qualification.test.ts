import type { DayKey, JsonManualTestResult, JsonTestResult } from '../types'
import { describe, expect, it } from 'vitest'
import { describeInTimeZone, withTimeZone } from '../test-utils/timeZone'
import { filterRelevantResults, qualifyJsonRegistration } from './qualification'
import { toDog, toManualTestResult } from './wire'

/** Runs `run` in the host zone the lambdas have, UTC. */
const inLambdaZone = <T>(run: () => T): T => withTimeZone('UTC', run)

describe('lib/qualification', () => {
  describe('qualifyJsonRegistration', () => {
    const NOU1: JsonTestResult = {
      class: '',
      date: '2022-05-30',
      judge: 'Test Judge',
      location: 'Test',
      result: 'NOU1',
      type: 'NOU',
    }

    it('decides the same way as the form and hands the relevant results back as JSON', () => {
      const qualification = qualifyJsonRegistration(
        { class: 'ALO', dog: { regNo: 'FI12345/22', results: [NOU1] } },
        { eventType: 'NOME-B', startDate: '2022-08-01' as const }
      )

      expect(qualification.qualifies).toBe(true)
      expect(qualification.qualifyingResults).toEqual([expect.objectContaining({ official: true, result: 'NOU1' })])
    })

    it('writes the day of a result as the key it is', () => {
      const qualification = inLambdaZone(() =>
        qualifyJsonRegistration(
          { class: 'ALO', dog: { regNo: 'FI12345/22', results: [NOU1] } },
          { eventType: 'NOME-B', startDate: '2022-08-01' as const }
        )
      )

      expect(qualification.qualifyingResults).toEqual([expect.objectContaining({ date: '2022-05-30' as const })])
    })

    // The best results are the earliest three: given latest first, the earliest dated ones come first, a
    // tie on a day keeps the given order, and an undated one comes after them. (Two undated ALO1s would
    // count as results from before the trial's year and move the dog up a class.)
    it('keeps the earliest three of the best results, a tie in the order given and the undated one last', () => {
      const ALO1 = (date: DayKey | '', location: string): JsonTestResult => ({
        ...NOU1,
        class: 'ALO',
        date,
        location,
        result: 'ALO1',
        type: 'NOME-B',
      })
      const best = (results: JsonTestResult[]) =>
        inLambdaZone(() =>
          qualifyJsonRegistration(
            { class: 'ALO', dog: { regNo: 'FI12345/22', results: [NOU1, ...results] } },
            { eventType: 'NOME-B', startDate: '2022-08-01' as const }
          )
        ).qualifyingResults?.map((r) => r.location)

      expect(
        best([
          ALO1('2022-07-01', 'Latest'),
          ALO1('2022-06-01', 'Tie A'),
          ALO1('', 'Undated'),
          ALO1('2022-06-01', 'Tie B'),
        ])
      ).toEqual(['Test', 'Tie A', 'Tie B', 'Latest'])
      expect(best([ALO1('', 'Undated'), ALO1('2022-07-01', 'Latest'), ALO1('2022-06-01', 'Earliest')])).toEqual([
        'Test',
        'Earliest',
        'Latest',
        'Undated',
      ])
    })

    // A hand-entered result saved before its day was picked has no date at all; the schema allows it,
    // and it is no valid claim, so it does not count and does not fail the save (KOE-1548).
    it('passes over a hand-entered result that has no date', () => {
      const { date: _date, ...undated } = { ...NOU1, id: 'manual-1' }
      const qualification = inLambdaZone(() =>
        qualifyJsonRegistration(
          // A JSON body, as the request carries it: the field is missing, whatever the type says.
          { class: 'ALO', dog: { regNo: 'FI12345/22', results: [] }, results: [JSON.parse(JSON.stringify(undated))] },
          { eventType: 'NOME-B', startDate: '2022-08-01' as const }
        )
      )

      expect(qualification).toEqual({ qualifies: false, qualifyingResults: [] })
    })

    // A result of Kennelliitto's empty date is stored with an empty date, which is no day: such a result sorts after the dated ones, and is written
    // back with an empty date rather than failing the save.
    it('sorts a result with no day after the dated ones and writes it with an empty date', () => {
      const ALO1: JsonTestResult = { ...NOU1, class: 'ALO', result: 'ALO1', type: 'NOME-B' }
      const qualification = inLambdaZone(() =>
        qualifyJsonRegistration(
          {
            class: 'ALO',
            dog: {
              regNo: 'FI12345/22',
              results: [NOU1, { ...ALO1, date: '' }, { ...ALO1, date: '2022-06-01' }],
            },
          },
          { eventType: 'NOME-B', startDate: '2022-08-01' as const }
        )
      )

      expect(qualification.qualifyingResults?.map((r) => [r.result, r.date])).toEqual([
        ['NOU1', '2022-05-30'],
        ['ALO1', '2022-06-01'],
        ['ALO1', ''],
      ])
    })

    it('counts the owner’s own claims as unofficial results', () => {
      const qualification = qualifyJsonRegistration(
        { class: 'ALO', dog: { regNo: 'FI12345/22', results: [] }, results: [{ ...NOU1, id: 'manual-1' }] },
        { eventType: 'NOME-B', startDate: '2022-08-01' as const }
      )

      expect(qualification.qualifies).toBe(true)
      expect(qualification.qualifyingResults).toEqual([
        expect.objectContaining({ id: 'manual-1', official: false, regNo: 'FI12345/22' }),
      ])
    })

    // Kennelliitto's result stamps have no zone. A result from the trial's own year does not put the dog
    // above its class, and the browser (through the typed boundary) and the lambda answer alike in any
    // zone: 1 January is the trial's year, 31 December the year before (KOE-1545).
    for (const zone of ['UTC', 'Europe/Helsinki', 'America/New_York', 'Asia/Tokyo']) {
      describeInTimeZone(zone, () => {
        const ALO1: JsonTestResult = { ...NOU1, class: 'ALO', result: 'ALO1', type: 'NOME-B' }
        const startDate = '2026-03-16'

        it.each<{ date: DayKey; qualifies: boolean }>([
          // 1 January is the trial's year: the result is compared by its year, not against a midnight.
          { date: '2026-01-01', qualifies: true },
          { date: '2026-01-02', qualifies: true },
          { date: '2025-12-31', qualifies: false },
        ])('reads a result of $date in the year it was written: qualifies $qualifies', ({ date, qualifies }) => {
          const results: JsonTestResult[] = [NOU1, { ...ALO1, date }]
          const onLambda = inLambdaZone(() =>
            qualifyJsonRegistration(
              { class: 'ALO', dog: { regNo: 'FI12345/22', results } },
              { eventType: 'NOME-B', startDate }
            )
          )
          const inBrowser = filterRelevantResults(
            { eventType: 'NOME-B', startDate },
            'ALO',
            toDog({ regNo: 'FI12345/22', results }).results
          )

          expect(onLambda.qualifies).toBe(qualifies)
          expect(inBrowser.qualifies).toBe(qualifies)
        })

        it('reads a hand-entered result of 1.1. sent as a key in the year it names', () => {
          const manual: JsonManualTestResult = { ...ALO1, date: '2026-01-01' as const, id: 'manual-1' }
          const onLambda = inLambdaZone(() =>
            qualifyJsonRegistration(
              { class: 'ALO', dog: { regNo: 'FI12345/22', results: [NOU1] }, results: [manual] },
              { eventType: 'NOME-B', startDate }
            )
          )
          const inBrowser = filterRelevantResults(
            { eventType: 'NOME-B', startDate },
            'ALO',
            toDog({ regNo: 'FI12345/22', results: [NOU1] }).results,
            [toManualTestResult(manual)]
          )

          expect(inBrowser.qualifies).toBe(true)
          expect(onLambda.qualifies).toBe(true)
        })
      })
    }

    it('rejects a dog whose official results already put it above the class', () => {
      const ALO1: JsonTestResult = { ...NOU1, class: 'ALO', result: 'ALO1', type: 'NOME-B' }
      const qualification = qualifyJsonRegistration(
        { class: undefined, dog: { regNo: 'FI12345/22', results: [ALO1] } },
        { eventType: 'NOU', startDate: '2022-08-01' as const }
      )

      expect(qualification.qualifies).toBe(false)
      expect(qualification.qualifyingResults).toEqual([expect.objectContaining({ qualifying: false, result: 'ALO1' })])
    })
  })
})
