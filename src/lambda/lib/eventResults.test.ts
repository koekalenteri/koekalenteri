import type { JsonEventResult, JsonRegistration } from '../../types'
import { vi } from 'vitest'
import { KC_STATE_HANDED_OVER } from '../../lib/kennelliittoResults'
import { patchMerge } from '../../lib/utils'
import { asJsonConfirmedEvent, asJsonRegistration } from '../test-utils/helpers'
import { conditionalCheckFailure, registrationStore } from '../test-utils/registrationStore'
import { participantGroup, SCORED_AT, SCORED_DAYS, scoredDog, scoredTrial } from '../test-utils/scoredTrial'

const registrations = registrationStore()
const mockReadRegistration = vi.fn(registrations.readRegistration)
const mockWriteEventResult = vi.fn(registrations.writeEventResult)
const mockAudit = vi.fn()
const mockGetEvent = vi.fn()

vi.doMock('./repositories/registrationRepository', () => ({
  readEventRegistrations: registrations.readEventRegistrations,
  readRegistration: mockReadRegistration,
  writeEventResult: mockWriteEventResult,
}))
vi.doMock('./audit', () => ({ audit: mockAudit, registrationAuditKey: vi.fn() }))
vi.doMock('./event', () => ({ getEvent: mockGetEvent }))

const { planMovedResults, processResultSubmissions, stationScopedSubmission } = await import('./eventResults')

describe('eventResults', () => {
  /**
   * Another request wrote the dog after this batch read it (KOE-1490): the store holds what that request
   * wrote, and the batch is handed the reading from before it.
   */
  describe('processResultSubmissions over a dog written since it was read', () => {
    const stations = [1, 2, 3, 4].map((number) => ({ date: '2026-09-12' as const, id: `post-${number}`, number }))
    const nowt = asJsonConfirmedEvent({ classes: [], eventType: 'NOWT', id: 'event-1', stations })
    const dog = (id: string, eventResult?: JsonEventResult): JsonRegistration =>
      asJsonRegistration({
        class: 'AVO',
        eventId: 'event-1',
        ...(eventResult ? { eventResult } : {}),
        group: { date: '2026-09-12', key: 'AVO-AP', number: 1 },
        id,
      })
    const at = (updatedAt: string, updatedBy: string) => ({ updatedAt, updatedBy })
    const task = (exercise: number, points: number) => ({ exercise, part: 0, points })
    const stamped = (exercise: number, points: number, updatedAt: string) => ({
      ...task(exercise, points),
      ...at(updatedAt, 'Toinen'),
    })
    /** A whole round of 10s from before, and the round another secretary saved over it. */
    const before: JsonEventResult = { tasks: [1, 2, 3, 4].map((n) => stamped(n, 10, 't0')), ...at('t0', 'Toinen') }
    const other: JsonEventResult = {
      maxPoints: 80,
      percentage: 81.25,
      points: 65,
      result: 'AVO1',
      tasks: [17, 18, 16, 14].map((points, index) => stamped(index + 1, points, 't1')),
      ...at('t1', 'Toinen'),
    }

    const process = (
      reading: JsonRegistration[],
      submissions: Parameters<typeof processResultSubmissions>[3],
      stationId?: string
    ) => processResultSubmissions('event-1', nowt, reading, submissions, 'Sihteeri', stationId)

    beforeEach(() => {
      vi.clearAllMocks()
      mockGetEvent.mockResolvedValue(nowt)
      mockWriteEventResult.mockImplementation(registrations.writeEventResult)
    })

    it('reports a different whole round as a conflict with the result that landed, and writes nothing', async () => {
      registrations.store([dog('reg-1', other)])

      const answer = await process(
        [dog('reg-1', before)],
        [{ basedOn: 't0', eventResult: { tasks: [1, 2, 3, 4].map((n) => task(n, 12)) }, id: 'reg-1' }]
      )

      expect(answer).toMatchObject({
        conflicts: [{ id: 'reg-1', stored: other, submitted: { points: 48 } }],
        patches: [],
        saved: [],
        unchanged: [],
      })
      expect(mockReadRegistration).toHaveBeenCalledWith('event-1', 'reg-1', true)
      expect(mockWriteEventResult).toHaveBeenCalledTimes(1)
      expect(mockAudit).not.toHaveBeenCalled()
    })

    it('answers the same round as unchanged when the other request saved it first', async () => {
      registrations.store([dog('reg-1', other)])

      const answer = await process(
        [dog('reg-1', before)],
        [{ basedOn: 't0', eventResult: { tasks: [17, 18, 16, 14].map((p, i) => task(i + 1, p)) }, id: 'reg-1' }]
      )

      expect(answer).toMatchObject({ conflicts: [], saved: [], unchanged: [{ eventResult: other, id: 'reg-1' }] })
      expect(mockAudit).not.toHaveBeenCalled()
    })

    // The results page sends the exercise edited last at the end of the list (KOE-1707).
    it('answers the same round as unchanged when its exercises come in another order', async () => {
      const answer = await process(
        [dog('reg-1', other)],
        [
          {
            basedOn: 't0',
            eventResult: { tasks: [task(2, 18), task(3, 16), task(4, 14), task(1, 17)] },
            id: 'reg-1',
          },
        ]
      )

      expect(answer).toMatchObject({ conflicts: [], saved: [], unchanged: [{ eventResult: other, id: 'reg-1' }] })
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it("merges another post's save into this post's, and audits and patches the write that landed", async () => {
      const first: JsonEventResult = { tasks: [stamped(1, 17, 't1')], ...at('t1', 'Suorituspaikka 1') }
      registrations.store([dog('reg-1', first)])

      const answer = await process([dog('reg-1')], [{ eventResult: { tasks: [task(2, 18)] }, id: 'reg-1' }], 'post-2')

      const tasks = [
        expect.objectContaining({ exercise: 1, points: 17 }),
        expect.objectContaining({ exercise: 2, points: 18 }),
      ]
      expect(answer).toMatchObject({
        conflicts: [],
        patches: [{ eventResult: { tasks }, id: 'reg-1' }],
        saved: [{ eventResult: { tasks }, id: 'reg-1' }],
      })
      expect(mockWriteEventResult).toHaveBeenCalledTimes(2)
      expect(mockAudit).toHaveBeenCalledTimes(1)
    })

    it("scopes a post's save again against the row read afresh, so another post's outcome stays", async () => {
      const elimination = { exercise: 1, fault: 'hardMouth' as const }
      registrations.store([
        dog('reg-1', { elimination, tasks: [stamped(1, 0, 't1')], ...at('t1', 'Suorituspaikka 1') }),
      ])

      const answer = await process([dog('reg-1')], [{ eventResult: { tasks: [task(2, 18)] }, id: 'reg-1' }], 'post-2')

      expect(answer.saved).toEqual([{ eventResult: expect.objectContaining({ elimination }), id: 'reg-1' }])
    })

    it.each([
      ["a post's link", { eventResult: { tasks: [task(1, 18)] }, id: 'reg-1' }, 'post-1'],
      ["the secretary's view of a post", { eventResult: { tasks: [task(1, 18)] }, id: 'reg-1', stationId: 'post-1' }],
    ])(
      'keeps an outcome that landed since the first reading, when a save from %s says nothing of it (KOE-1491)',
      async (_name, submission, stationId?: string) => {
        const retirement = { cause: 'injury' as const, exercise: 1 }
        registrations.store([dog('reg-1', { retirement, tasks: [], ...at('t1', 'Toinen') })])

        const answer = await process([dog('reg-1')], [submission], stationId)

        expect(answer.saved).toEqual([
          { eventResult: expect.objectContaining({ retirement, tasks: [expect.anything()] }), id: 'reg-1' },
        ])
      }
    )

    it('reports a save that keeps losing as a conflict with the last reading, and goes on with the other dogs', async () => {
      const first: JsonEventResult = { tasks: [stamped(1, 17, 't1')], ...at('t1', 'Suorituspaikka 1') }
      registrations.store([dog('reg-1', first), dog('reg-2')])
      mockWriteEventResult.mockImplementation(async (eventId, id, eventResult, readUpdatedAt) => {
        if (id === 'reg-1') throw conditionalCheckFailure()
        return registrations.writeEventResult(eventId, id, eventResult, readUpdatedAt)
      })

      const answer = await process(
        [dog('reg-1'), dog('reg-2')],
        [
          { eventResult: { tasks: [task(2, 18)] }, id: 'reg-1' },
          { eventResult: { tasks: [task(2, 12)] }, id: 'reg-2' },
        ],
        'post-2'
      )

      expect(answer.conflicts).toEqual([
        expect.objectContaining({ id: 'reg-1', stationId: 'post-2', stored: first, submitted: expect.any(Object) }),
      ])
      expect(answer.saved).toEqual([expect.objectContaining({ id: 'reg-2' })])
      expect(mockWriteEventResult).toHaveBeenCalledTimes(4)
    })

    it('lets any other failure of the write through at once', async () => {
      registrations.store([dog('reg-1')])
      const failure = Object.assign(new Error('throttled'), { name: 'ProvisionedThroughputExceededException' })
      mockWriteEventResult.mockRejectedValueOnce(failure)

      await expect(
        process([dog('reg-1')], [{ eventResult: { tasks: [task(2, 18)] }, id: 'reg-1' }], 'post-2')
      ).rejects.toBe(failure)
      expect(mockReadRegistration).not.toHaveBeenCalled()
    })
  })

  /**
   * What no screen offers is refused, and only where the save brings it (KOE-1708): a value stored before the
   * rule was held to stands while it is sent back unchanged, so an old row never stops a save.
   */
  describe('processResultSubmissions on what the entry screens never send (KOE-1708)', () => {
    type Submission = Parameters<typeof processResultSubmissions>[3][number]
    type Submitted = Submission['eventResult']

    const stations = [1, 2, 3, 4].map((number) => ({ date: '2026-09-12' as const, id: `post-${number}`, number }))
    const trial = (eventType: string, officialFormat?: 'NOME-A' | 'NOU' | 'NOWT') =>
      asJsonConfirmedEvent({
        classes: [],
        eventType,
        id: 'event-1',
        ...(officialFormat ? { officialFormat } : {}),
        stations,
      })
    const version = { updatedAt: 't0', updatedBy: 'Toinen' }
    const dog = (
      eventClass: JsonRegistration['class'],
      eventResult?: Omit<JsonEventResult, 'updatedAt' | 'updatedBy'>
    ) =>
      asJsonRegistration({
        class: eventClass,
        eventId: 'event-1',
        ...(eventResult ? { eventResult: { ...eventResult, ...version } } : {}),
        group: { date: '2026-09-12', key: 'AVO-AP', number: 1 },
        id: 'reg-1',
      })
    const task = (exercise: number, points: number | null) => ({ exercise, part: 0, points })

    /** Saves over the dog as stored, on its version, from the results page or from a post's link. */
    const save = (
      event: ReturnType<typeof trial>,
      stored: JsonRegistration,
      eventResult: Submitted,
      { basedOn = 't0', stationId }: { basedOn?: string; stationId?: string } = {}
    ) => {
      registrations.store([stored])
      return processResultSubmissions(
        'event-1',
        event,
        [stored],
        [{ basedOn, eventResult, id: 'reg-1' }],
        'Sihteeri',
        stationId
      )
    }
    const savedResult = () => registrations.resultOf('reg-1')

    beforeEach(() => {
      vi.clearAllMocks()
      mockGetEvent.mockResolvedValue(trial('NOWT'))
      mockWriteEventResult.mockImplementation(registrations.writeEventResult)
    })

    const injury = { cause: 'injury' as const }
    const illness = { cause: 'illness' as const }
    const stop = { cause: 'judgeStopped' as const }
    const withdrawal = { cause: 'handlerChoice' as const }

    it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], Submitted]>([
      ['an injury in a NOME-B', trial('NOME-B'), 'ALO', { resultCode: '1', retirement: injury }],
      ['an illness in a NOME-A', trial('NOME-A'), undefined, { resultCode: '0', retirement: illness }],
      ['an injury in an NKM', trial('NKM'), undefined, { resultCode: '0', retirement: injury }],
      ["the judge's stop in a NOU", trial('NOU'), undefined, { resultCode: '0', retirement: stop }],
      [
        "the judge's stop in an unofficial trial that follows NOU",
        trial('Epävirallinen', 'NOU'),
        undefined,
        { resultCode: '0', retirement: stop },
      ],
      ["a zero's reason on 15 points", trial('NOWT'), 'AVO', { tasks: [{ ...task(1, 15), zeroFault: 'eyeWipe' }] }],
      ["a zero's reason on no points", trial('NOWT'), 'AVO', { tasks: [{ ...task(1, null), zeroFault: 'eyeWipe' }] }],
      ['a recall in VOI', trial('NOWT'), 'VOI', { tasks: [{ ...task(1, 10), recalled: true }] }],
      [
        'a recall in VOI in the second task sent',
        trial('NOWT'),
        'VOI',
        { tasks: [task(1, 15), { ...task(2, 10), recalled: true }] },
      ],
      [
        'a retirement at an exercise the round does not have',
        trial('NOWT'),
        'AVO',
        { retirement: { ...injury, exercise: 99 }, tasks: [task(1, 15)] },
      ],
      [
        'an elimination at an exercise the round does not have',
        trial('NOWT'),
        'AVO',
        { elimination: { exercise: 99, fault: 'hardMouth' }, tasks: [task(1, 15)] },
      ],
    ])('refuses %s, and writes nothing', async (_name, event, eventClass, eventResult) => {
      await expect(save(event, dog(eventClass), eventResult)).rejects.toMatchObject({ status: 422 })

      expect(mockWriteEventResult).not.toHaveBeenCalled()
      expect(mockAudit).not.toHaveBeenCalled()
    })

    it("refuses a retirement at an exercise only the trial's other day has", async () => {
      const event = asJsonConfirmedEvent({
        ...trial('NOWT'),
        stations: [...stations, { date: '2026-09-13', id: 'post-5', number: 5 }],
      })

      await expect(
        save(event, dog('AVO'), { retirement: { ...injury, exercise: 5 }, tasks: [] })
      ).rejects.toMatchObject({ status: 422 })
    })

    it('refuses the whole batch for one such result, before any dog is written', async () => {
      const [good, bad] = [dog('AVO'), { ...dog('AVO'), id: 'reg-2' }]
      registrations.store([good, bad])

      await expect(
        processResultSubmissions(
          'event-1',
          trial('NOWT'),
          [good, bad],
          [
            { eventResult: { tasks: [task(1, 15)] }, id: 'reg-1' },
            { eventResult: { tasks: [{ ...task(1, 15), zeroFault: 'eyeWipe' }] }, id: 'reg-2' },
          ],
          'Sihteeri'
        )
      ).rejects.toMatchObject({ status: 422 })

      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it("refuses a stop from a NOU post's link as from the results page", async () => {
      await expect(
        save(trial('NOU'), dog(undefined), { resultCode: '0', retirement: stop }, { stationId: '1' })
      ).rejects.toMatchObject({ status: 422 })
    })

    it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], Submitted]>([
      ["the handler's withdrawal in a NOME-B", trial('NOME-B'), 'ALO', { resultCode: '0', retirement: withdrawal }],
      ["the handler's withdrawal in an NKM", trial('NKM'), undefined, { resultCode: '0', retirement: withdrawal }],
      ["the judge's stop in a NOME-B", trial('NOME-B'), 'ALO', { resultCode: '0', retirement: stop }],
      ['an injury in a NOWT', trial('NOWT'), 'AVO', { retirement: { ...injury, exercise: 4 }, tasks: [] }],
      [
        'an injury in an unofficial trial that follows NOWT',
        trial('Epävirallinen', 'NOWT'),
        'AVO',
        { retirement: { ...injury, exercise: 4 }, tasks: [] },
      ],
      ["a zero's reason on a zero", trial('NOWT'), 'AVO', { tasks: [{ ...task(1, 0), zeroFault: 'eyeWipe' }] }],
      ['a recall in ALO', trial('NOWT'), 'ALO', { tasks: [{ ...task(1, 10), recalled: true }] }],
    ])('saves %s', async (_name, event, eventClass, eventResult) => {
      const answer = await save(event, dog(eventClass), eventResult)

      expect(answer.saved).toHaveLength(1)
      expect(savedResult()).toMatchObject(eventResult.retirement ? { retirement: eventResult.retirement } : {})
    })

    // §3.3.3 and §3.4: a judge's stop in NOME-A is the dash where the laatuarvostelu was withheld.
    describe('a withheld laatuarvostelu (KOE-1692)', () => {
      const withheld = { ...stop, assessmentWithheld: true }
      const nomeA = trial('NOME-A')

      it.each<[string, ReturnType<typeof trial>, Submitted, string]>([
        ['the dash', nomeA, { resultCode: '-', retirement: withheld }, 'NOME-A-'],
        ['the dash though a nought came along', nomeA, { resultCode: '0', retirement: withheld }, 'NOME-A-'],
        ['the dash though a prize came along', nomeA, { resultCode: '1', retirement: withheld }, 'NOME-A-'],
        ['the dash in a championship', trial('NOME-A SM'), { retirement: withheld }, 'NOME-A SM-'],
        [
          'the dash in an unofficial trial that follows NOME-A',
          trial('Epävirallinen', 'NOME-A'),
          { retirement: withheld },
          'NOME-A-',
        ],
        ['the nought without it', nomeA, { resultCode: '0', retirement: stop }, 'NOME-A0'],
        ['the nought without it though a dash came along', nomeA, { resultCode: '-', retirement: stop }, 'NOME-A0'],
      ])('saves a stop as %s', async (_name, event, eventResult, result) => {
        await save(event, dog(undefined), eventResult)

        expect(savedResult()).toMatchObject({ result, retirement: eventResult.retirement })
      })

      it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], Submitted['retirement']]>([
        ['in a NOME-B', trial('NOME-B'), 'ALO', withheld],
        ['in an NKM', trial('NKM'), undefined, withheld],
        ['in a NOWT', trial('NOWT'), 'AVO', withheld],
        ["beside the handler's withdrawal", nomeA, undefined, { ...withdrawal, assessmentWithheld: true }],
      ])('refuses one %s, and writes nothing', async (_name, event, eventClass, retirement) => {
        await expect(save(event, dog(eventClass), { retirement })).rejects.toMatchObject({ status: 422 })

        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it('refuses the stored one moved to another cause', async () => {
        const stored = dog(undefined, { result: 'NOME-A-', retirement: withheld })

        await expect(
          save(nomeA, stored, { resultCode: '0', retirement: { ...withdrawal, assessmentWithheld: true } })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('refuses one brought to a stop already stored in a NOME-B', async () => {
        const stored = dog('ALO', { result: 'ALO0', retirement: stop })

        await expect(save(trial('NOME-B'), stored, { resultCode: '0', retirement: withheld })).rejects.toMatchObject({
          status: 422,
        })
        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it('takes it off the row when it is unticked, the result back to the nought', async () => {
        const stored = dog(undefined, { result: 'NOME-A-', retirement: withheld })

        await save(nomeA, stored, { resultCode: '0', retirement: stop })

        expect(savedResult()).toMatchObject({ result: 'NOME-A0' })
        expect(savedResult().retirement).toEqual(stop)
      })

      it('lets one already stored where the format has none be saved again, the result a nought', async () => {
        const judge = { id: 1, name: 'Tuomari' }
        const stored = dog('ALO', { result: 'ALO0', retirement: withheld })

        await save(trial('NOME-B'), stored, { judge, resultCode: '0', retirement: withheld })

        expect(savedResult()).toMatchObject({ judge, result: 'ALO0', retirement: withheld })
      })

      it("keeps it on a save from a post's link", async () => {
        await save(nomeA, dog(undefined), { retirement: withheld }, { stationId: '1' })

        expect(savedResult()).toMatchObject({ result: 'NOME-A-', retirement: { ...withheld, stationId: '1' } })
      })

      it('is read back from the audit trail', async () => {
        await save(nomeA, dog(undefined), { retirement: withheld })

        expect(mockAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            messageParams: { result: 'A-, tuomari keskeytti kokeen, laatuarvostelu jätetty antamatta' },
          })
        )
      })
    })

    // An open page merges the patch into its row (`patchMerge`), so what the patch does not name stays there.
    it.each<[string, ReturnType<typeof trial>, JsonRegistration, Submitted]>([
      [
        'a withheld laatuarvostelu',
        trial('NOME-A'),
        dog(undefined, { result: 'NOME-A-', retirement: { ...stop, assessmentWithheld: true } }),
        { resultCode: '0', retirement: stop },
      ],
      [
        'the exercise of a retirement',
        trial('NOWT'),
        dog('AVO', { retirement: { ...injury, exercise: 1 }, tasks: [] }),
        { retirement: injury, tasks: [task(1, 15)] },
      ],
      [
        'the exercise of an elimination',
        trial('NOWT'),
        dog('AVO', { elimination: { exercise: 1, fault: 'hardMouth' }, tasks: [] }),
        { elimination: { fault: 'hardMouth' }, tasks: [] },
      ],
      [
        'a whole outcome and a score',
        trial('NOWT'),
        dog('AVO', { retirement: injury, tasks: [1, 2].map((exercise) => ({ ...task(exercise, 9), ...version })) }),
        { tasks: [task(1, 9)] },
      ],
    ])('brings an open page to the saved row where a save takes off %s', async (_name, event, stored, eventResult) => {
      const { patches } = await save(event, stored, eventResult)

      const received: (typeof patches)[number] = JSON.parse(JSON.stringify(patches[0]))
      expect(patchMerge(stored, received)).toEqual(await registrations.readRegistration('event-1', 'reg-1'))
    })

    describe('a value stored before', () => {
      const judge = { id: 1, name: 'Tuomari' }
      const stopped = dog(undefined, { result: 'NOU0', retirement: stop })
      const taskStored = (extra: object) => ({ ...task(1, 10), ...extra, ...version })

      it('leaves a NOU row with a stop to be saved again, its judge changed', async () => {
        await save(trial('NOU'), stopped, { judge, resultCode: '0', retirement: stop })

        expect(savedResult()).toMatchObject({ judge, result: 'NOU0', retirement: stop })
      })

      it("is no cover for a stop in a NOU row with the handler's withdrawal", async () => {
        await expect(
          save(trial('NOU'), dog(undefined, { result: 'NOU0', retirement: withdrawal }), {
            resultCode: '0',
            retirement: stop,
          })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('lets the stop of a NOU row be cleared', async () => {
        await save(trial('NOU'), stopped, { resultCode: '1' })

        expect(savedResult()).toMatchObject({ result: 'NOU1' })
        expect(savedResult()).not.toHaveProperty('retirement')
      })

      it.each<[string, object]>([
        ["a zero's reason on 10 points", { zeroFault: 'eyeWipe' }],
        ['a recall in VOI', { recalled: true }],
      ])('leaves %s to be saved beside a new score', async (_name, extra) => {
        await save(trial('NOWT'), dog('VOI', { tasks: [taskStored(extra)] }), {
          tasks: [{ ...task(1, 10), ...extra }, task(2, 12)],
        })

        expect(savedResult().tasks).toEqual([
          expect.objectContaining({ exercise: 1, points: 10, ...extra }),
          expect.objectContaining({ exercise: 2, points: 12 }),
        ])
      })

      it('lets the points of a task recalled in VOI be corrected', async () => {
        await save(trial('NOWT'), dog('VOI', { tasks: [taskStored({ recalled: true })] }), {
          tasks: [{ ...task(1, 8), recalled: true }],
        })

        expect(savedResult().tasks).toEqual([expect.objectContaining({ points: 8, recalled: true })])
      })

      it.each<[string, object, NonNullable<Submitted['tasks']>[number]]>([
        ["a zero's reason carried to other points", { zeroFault: 'eyeWipe' }, { ...task(1, 12), zeroFault: 'eyeWipe' }],
        [
          'another reason on the same points',
          { zeroFault: 'eyeWipe' },
          { ...task(1, 10), zeroFault: 'failedRetrieve' },
        ],
        ['a recall added to a stored VOI score', {}, { ...task(1, 10), recalled: true }],
      ])('is no cover for %s', async (_name, extra, sent) => {
        await expect(
          save(trial('NOWT'), dog('VOI', { tasks: [taskStored(extra)] }), { tasks: [sent] })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('is no cover for a recall at another exercise', async () => {
        await expect(
          save(trial('NOWT'), dog('VOI', { tasks: [taskStored({ recalled: true })] }), {
            tasks: [
              { ...task(1, 10), recalled: true },
              { ...task(2, 10), recalled: true },
            ],
          })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('leaves a reason stored on one half of a split exercise while the round is saved', async () => {
        const event = asJsonConfirmedEvent({ ...trial('NOWT'), stations: [{ ...stations[0], parts: 2 }] })
        const half = { ...task(1, 5), part: 1, zeroFault: 'eyeWipe' as const }

        await save(event, dog('AVO', { tasks: [taskStored({ points: 6 }), { ...half, ...version }] }), {
          tasks: [task(1, 7), half],
        })

        expect(savedResult().tasks).toEqual([
          expect.objectContaining({ part: 0, points: 7 }),
          expect.objectContaining({ part: 1, points: 5, zeroFault: 'eyeWipe' }),
        ])
      })

      const gone = { ...injury, exercise: 9 }

      it('leaves a retirement at an exercise a change of layout took away, and refuses it at another the round lacks', async () => {
        const stored = dog('AVO', { retirement: gone, tasks: [] })

        await save(trial('NOWT'), stored, { retirement: gone, tasks: [task(1, 15)] })
        expect(savedResult()).toMatchObject({ retirement: gone, tasks: [expect.objectContaining({ points: 15 })] })

        await expect(
          save(trial('NOWT'), stored, { retirement: { ...injury, exercise: 8 }, tasks: [task(1, 15)] })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('leaves an elimination at an exercise a change of layout took away', async () => {
        const elimination = { exercise: 9, fault: 'hardMouth' as const }

        await save(trial('NOWT'), dog('AVO', { elimination, tasks: [] }), { elimination, tasks: [task(1, 15)] })

        expect(savedResult()).toMatchObject({ elimination, tasks: [expect.objectContaining({ points: 15 })] })
      })

      it("never stops a post's save for what is stored at another post", async () => {
        const stored = dog('VOI', {
          retirement: gone,
          tasks: [taskStored({ recalled: true, zeroFault: 'eyeWipe' })],
        })

        const answer = await save(trial('NOWT'), stored, { tasks: [task(2, 12)] }, { stationId: 'post-2' })

        expect(answer.saved).toHaveLength(1)
        expect(savedResult()).toMatchObject({
          retirement: gone,
          tasks: [
            { exercise: 1, recalled: true, zeroFault: 'eyeWipe' },
            { exercise: 2, points: 12 },
          ],
        })
      })

      // The secretary's view of post 2 sends back the retirement stored at an exercise a change of the posts took
      // away. No post does that exercise, so clearing it moves no post's version: the outcome's own base tells.
      it('reports a value cleared while the batch was being written as a conflict, the other dogs written', async () => {
        const read = [{ ...dog('AVO'), id: 'reg-2' }, dog('AVO', { retirement: gone, tasks: [] })]
        const cleared = { tasks: [], updatedAt: 't1', updatedBy: 'Toinen' }
        registrations.store([read[0], { ...read[1], eventResult: cleared }])

        const answer = await processResultSubmissions(
          'event-1',
          trial('NOWT'),
          read,
          [
            { eventResult: { tasks: [task(2, 15)] }, id: 'reg-2', stationId: 'post-2' },
            {
              eventResult: { retirement: gone, tasks: [task(2, 12)] },
              id: 'reg-1',
              outcomeBasedOn: { retirement: gone },
              stationId: 'post-2',
            },
          ],
          'Sihteeri'
        )

        expect(answer.saved).toEqual([expect.objectContaining({ id: 'reg-2' })])
        expect(answer.conflicts).toEqual([expect.objectContaining({ id: 'reg-1', stored: cleared })])
        expect(savedResult()).toEqual(cleared)
      })

      it('answers a page that has not seen the stop cleared with a conflict, not a refusal', async () => {
        const answer = await save(
          trial('NOU'),
          dog(undefined, { result: 'NOU0' }),
          { judge, resultCode: '0', retirement: stop },
          { basedOn: 'older' }
        )

        expect(answer.conflicts).toEqual([expect.objectContaining({ id: 'reg-1' })])
        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })
    })

    describe('the certificates and the notes (KOE-1704)', () => {
      const tasksOf = (points: number) => [1, 2, 3, 4].map((exercise) => task(exercise, points))
      const stampedTasks = tasksOf(17).map((item) => ({ ...item, ...version }))
      /** A whole VOI round at 85 %, as stored. */
      const round = { maxPoints: 80, percentage: 85, points: 68, result: 'VOI1', tasks: stampedTasks }
      const kept = { cert: true, notes: 'hieno työ' }
      const nowt = trial('NOWT')
      const nomeA = trial('NOME-A')
      const awarded = { result: 'NOME-A1', ...kept }

      it.each<[string, object, { stationId?: string }]>([
        ['a whole round', { tasks: tasksOf(18) }, {}],
        ["a post's link", { tasks: [task(1, 18)] }, { stationId: 'post-1' }],
      ])('keeps what %s leaves out', async (_name, eventResult, options) => {
        const answer = await save(nowt, dog('VOI', { ...round, ...kept }), eventResult, options)

        expect(answer.saved).toHaveLength(1)
        expect(savedResult()).toMatchObject(kept)
        expect(savedResult()).not.toHaveProperty('resCert')
      })

      it('keeps the reserve certificate, and the notes of a row that has no certificate', async () => {
        await save(nomeA, dog(undefined, { notes: 'x', resCert: true, result: 'NOME-A1' }), { resultCode: '2' })
        expect(savedResult()).toMatchObject({ notes: 'x', resCert: true, result: 'NOME-A2' })

        await save(trial('NOU'), dog(undefined, { notes: 'x', result: 'NOU1' }), { resultCode: '0' })
        expect(savedResult()).toMatchObject({ notes: 'x', result: 'NOU0' })
        expect(savedResult()).not.toHaveProperty('cert')
      })

      it.each<[string, { stationId?: string }]>([
        ['the results page', {}],
        ["a post's link", { stationId: 'post-1' }],
      ])('reads a save from %s that leaves them out and changes nothing as unchanged', async (_name, options) => {
        const stored = dog('VOI', { ...round, ...kept })

        const answer = await save(nowt, stored, { tasks: tasksOf(17).slice(0, options.stationId ? 1 : 4) }, options)

        expect(answer).toMatchObject({ conflicts: [], saved: [], unchanged: [{ eventResult: stored.eventResult }] })
        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it('stores no false and no empty note, and nothing where nothing was sent', async () => {
        await save(nomeA, dog(undefined), { cert: false, notes: '', resCert: false, resultCode: '1' })

        for (const field of ['cert', 'notes', 'resCert']) expect(savedResult()).not.toHaveProperty(field)
      })

      it.each<[string, object]>([
        ['absent', {}],
        ['stored as false and empty', { cert: false, notes: '', resCert: false }],
      ])('reads false and an empty note against fields %s as no difference', async (_name, stored) => {
        const answer = await save(
          nomeA,
          dog(undefined, { result: 'NOME-A1', ...stored }),
          { cert: false, notes: '', resCert: false, resultCode: '1' },
          { basedOn: 'older' }
        )

        expect(answer).toMatchObject({ conflicts: [], saved: [], unchanged: [{ id: 'reg-1' }] })
      })

      it('clears a certificate by false and the notes by an empty text, and tells the open pages', async () => {
        const answer = await save(nomeA, dog(undefined, awarded), { cert: false, notes: '', resultCode: '1' })

        for (const field of ['cert', 'notes']) expect(savedResult()).not.toHaveProperty(field)
        expect(answer.patches).toEqual([
          { eventResult: expect.objectContaining({ cert: null, notes: null, result: 'NOME-A1' }), id: 'reg-1' },
        ])
        expect(answer.saved[0].eventResult).not.toHaveProperty('cert')
      })

      it('changes a certificate to a reserve certificate in one save', async () => {
        await save(nomeA, dog(undefined, awarded), { cert: false, resCert: true, resultCode: '1' })

        expect(savedResult()).toMatchObject({ notes: kept.notes, resCert: true })
        expect(savedResult()).not.toHaveProperty('cert')
      })

      it.each<[string, object]>([
        ['set', { cert: false, notes: 'muu', resCert: true, resultCode: '1' }],
        ['clear', { cert: false, notes: '', resultCode: '1' }],
      ])("does not let a post's save %s them, by the link or by the secretary's view of the post", async (_n, sent) => {
        const stored = dog(undefined, { ...awarded, judge: { name: 'Tuomari' } })
        const eventResult = { ...sent, judge: { name: 'Toinen' } }

        await save(nomeA, stored, eventResult, { stationId: '1' })
        expect(savedResult()).toMatchObject({ ...kept, judge: { name: 'Toinen' } })
        expect(savedResult()).not.toHaveProperty('resCert')

        registrations.store([stored])
        await processResultSubmissions(
          'event-1',
          nomeA,
          [stored],
          [{ basedOn: 't0', eventResult, id: 'reg-1', stationId: '1' }],
          'Sihteeri'
        )
        expect(savedResult()).toMatchObject({ ...kept, judge: { name: 'Toinen' } })
        expect(savedResult()).not.toHaveProperty('resCert')
      })

      it.each<[string, object]>([
        ['set', { cert: true, notes: 'x', resCert: true }],
        ['none', {}],
      ])("stores none from a post's save of a dog without them (%s)", async (_name, sent) => {
        const stored = dog('AVO')
        const eventResult = { ...sent, tasks: [task(1, 15)] }

        await save(nowt, stored, eventResult, { stationId: 'post-1' })
        for (const field of ['cert', 'notes', 'resCert']) expect(savedResult()).not.toHaveProperty(field)

        // The secretary's view of the post names it in the submission.
        registrations.store([stored])
        await processResultSubmissions(
          'event-1',
          nowt,
          [stored],
          [{ basedOn: 't0', eventResult, id: 'reg-1', stationId: 'post-1' }],
          'Sihteeri'
        )
        expect(mockWriteEventResult).toHaveBeenCalledTimes(2)
        for (const field of ['cert', 'notes', 'resCert']) expect(savedResult()).not.toHaveProperty(field)
      })

      it('reports a certificate changed on an outdated version as a conflict, both ways', async () => {
        const outdated = { basedOn: 'older' }

        const set = await save(nomeA, dog(undefined, { result: 'NOME-A1' }), { cert: true, resultCode: '1' }, outdated)
        expect(set.conflicts).toEqual([expect.objectContaining({ submitted: expect.objectContaining({ cert: true }) })])

        const clear = await save(nomeA, dog(undefined, awarded), { cert: false, resultCode: '1' }, outdated)
        expect(clear.conflicts).toEqual([expect.objectContaining({ stored: expect.objectContaining({ cert: true }) })])
        expect(clear.conflicts[0].submitted).not.toHaveProperty('cert')
        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it("keeps a certificate another writer saved between a post's reading and its write", async () => {
        const read = dog('VOI', round)
        registrations.store([{ ...read, eventResult: { ...round, cert: true, updatedAt: 't1', updatedBy: 'Toinen' } }])

        const answer = await processResultSubmissions(
          'event-1',
          nowt,
          [read],
          [{ basedOn: 't0', eventResult: { tasks: [task(1, 18)] }, id: 'reg-1' }],
          'Suorituspaikka 1',
          'post-1'
        )

        expect(answer.saved).toHaveLength(1)
        expect(savedResult()).toMatchObject({ cert: true, points: 69 })
      })

      it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], object]>([
        ['a NOME-A', nomeA, undefined, { resultCode: '1' }],
        ['a NOME-A championship', trial('NOME-A SM'), undefined, { resultCode: '1' }],
        ['VOI of a NOWT', nowt, 'VOI', { tasks: tasksOf(17) }],
        ['VOI of a NOWT championship', trial('NOWT SM'), 'VOI', { tasks: tasksOf(17) }],
        // The prize, the number of dogs and the retrieves are the judge's to weigh: the screens warn of them.
        ['a NOME-A without a first prize', nomeA, undefined, { resultCode: '3' }],
        ['VOI of a NOWT without a prize', nowt, 'VOI', { tasks: tasksOf(5) }],
      ])('takes a certificate and a reserve certificate in %s', async (_name, event, eventClass, eventResult) => {
        await save(event, dog(eventClass), { ...eventResult, cert: true })
        expect(savedResult()).toMatchObject({ cert: true })

        await save(event, dog(eventClass), { ...eventResult, resCert: true })
        expect(savedResult()).toMatchObject({ resCert: true })
      })

      it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], object]>([
        ['ALO of a NOWT', nowt, 'ALO', { tasks: tasksOf(17) }],
        ['AVO of a NOWT', nowt, 'AVO', { tasks: tasksOf(17) }],
        ['VOI of a NOME-B', trial('NOME-B'), 'VOI', { resultCode: '1' }],
        ['a NOU', trial('NOU'), undefined, { resultCode: '1' }],
        ['an NKM', trial('NKM'), undefined, { resultCode: '1' }],
        ['an unofficial trial that follows NOME-A', trial('Epävirallinen', 'NOME-A'), undefined, { resultCode: '1' }],
        ['VOI of an unofficial trial that follows NOWT', trial('Epävirallinen', 'NOWT'), 'VOI', { tasks: tasksOf(17) }],
      ])('refuses both in %s, and writes nothing', async (_name, event, eventClass, eventResult) => {
        for (const field of ['cert', 'resCert']) {
          await expect(save(event, dog(eventClass), { ...eventResult, [field]: true })).rejects.toMatchObject({
            status: 422,
          })
        }

        expect(mockWriteEventResult).not.toHaveBeenCalled()
        expect(mockAudit).not.toHaveBeenCalled()
      })

      it.each<[string, ReturnType<typeof trial>, JsonRegistration['class'], object]>([
        ['NOWT ALO', nowt, 'ALO', { tasks: tasksOf(17) }],
        ['NOU', trial('NOU'), undefined, { resultCode: '1' }],
      ])('names %s in the refusal', async (name, event, eventClass, eventResult) => {
        await expect(save(event, dog(eventClass), { ...eventResult, cert: true })).rejects.toMatchObject({
          message: expect.stringMatching(new RegExp(`A certificate is not awarded in ${name}$`)),
        })
      })

      it('leaves one stored where none is awarded: sent back, left out or cleared, but not changed to the other', async () => {
        const stored = dog('ALO', { cert: true, result: 'ALO1' })
        const nomeB = trial('NOME-B')

        await save(nomeB, stored, { cert: true, resultCode: '2' })
        expect(savedResult()).toMatchObject({ cert: true, result: 'ALO2' })

        await save(nomeB, stored, { resultCode: '2' })
        expect(savedResult()).toMatchObject({ cert: true, result: 'ALO2' })

        await save(nomeB, stored, { cert: false, resultCode: '2' })
        expect(savedResult()).not.toHaveProperty('cert')

        await expect(save(nomeB, stored, { cert: false, resCert: true, resultCode: '1' })).rejects.toMatchObject({
          status: 422,
        })
      })

      // §3.4, §5.4.1: the certificate is the winner's, the reserve certificate the second dog's.
      it.each<[string, object, object]>([
        ['sent together', {}, { cert: true, resCert: true }],
        ['a reserve beside the stored certificate', { cert: true }, { resCert: true }],
        ['a certificate beside the stored reserve', { resCert: true }, { cert: true, resCert: true }],
      ])('refuses both for one dog: %s', async (_name, stored, sent) => {
        await expect(
          save(nomeA, dog(undefined, { result: 'NOME-A1', ...stored }), { ...sent, resultCode: '1' })
        ).rejects.toMatchObject({ status: 422 })
      })

      it('lets a row that already holds both be saved again', async () => {
        const both = { cert: true, resCert: true }

        await save(nomeA, dog(undefined, { result: 'NOME-A1', ...both }), { ...both, resultCode: '2' })

        expect(savedResult()).toMatchObject({ ...both, result: 'NOME-A2' })
      })

      it.each([
        ['SERT', { cert: true }],
        ['vara-SERT', { resCert: true }],
      ])('names a %s on the audit trail', async (name, sent) => {
        await save(nomeA, dog(undefined), { ...sent, notes: 'hieno työ', resultCode: '1' })

        expect(mockAudit).toHaveBeenCalledWith(
          expect.objectContaining({ messageParams: { result: `A1, ${name}, hieno työ` } })
        )
      })
    })
  })

  describe('stationScopedSubmission', () => {
    const judge = { id: 123, name: 'Tuomari' }
    const submission = {
      basedOn: 'v1',
      eventResult: {
        cert: true,
        elimination: { exercise: 1, fault: 'hardMouth' as const },
        judge,
        notes: 'not the link to say',
        resultCode: '1' as const,
        tasks: [{ exercise: 1, part: 0, points: 17 }],
      },
      id: 'run-1',
      stationId: 'claimed-elsewhere',
    }
    const stations = [
      { date: '2026-09-12' as const, id: 'post-1', number: 1 },
      { date: '2026-09-12' as const, id: 'post-2', number: 2 },
    ]
    const nowt = asJsonConfirmedEvent({ classes: [], eventType: 'NOWT', id: 'event-1', stations })
    const nomeB = asJsonConfirmedEvent({ classes: [], eventType: 'NOME-B', id: 'event-1' })
    const dog = (eventResult?: object) =>
      asJsonRegistration({
        class: 'AVO',
        eventId: 'event-1',
        ...(eventResult ? { eventResult } : {}),
        group: { date: '2026-09-12', key: 'AVO-AP', number: 1 },
        id: 'run-1',
      })
    const version = { updatedAt: 't', updatedBy: 'x' }
    const outcomeOf = (scoped: ReturnType<typeof stationScopedSubmission>) => {
      const { elimination, retirement } = scoped.eventResult
      return { elimination, retirement }
    }

    it("forces the path's post and keeps only what a post may record of a scored round", () => {
      expect(stationScopedSubmission(submission, 'post-1', nowt, dog())).toEqual({
        basedOn: 'v1',
        eventResult: {
          elimination: { exercise: 1, fault: 'hardMouth' },
          tasks: [{ exercise: 1, part: 0, points: 17 }],
        },
        id: 'run-1',
        stationId: 'post-1',
      })
    })

    it("lets a qualitative type's verdict and judge through, its outcome at the path's post", () => {
      expect(stationScopedSubmission(submission, '1', nomeB, dog()).eventResult).toEqual({
        elimination: { exercise: 1, fault: 'hardMouth', stationId: '1' },
        judge,
        resultCode: '1',
        tasks: [{ exercise: 1, part: 0, points: 17 }],
      })
    })

    it("places a qualitative type's retirement at the path's post too", () => {
      const scoped = stationScopedSubmission(
        { eventResult: { retirement: { cause: 'judgeStopped', stationId: 'elsewhere' } }, id: 'run-1' },
        '1',
        nomeB,
        dog()
      )

      expect(scoped.eventResult.retirement).toEqual({ cause: 'judgeStopped', stationId: '1' })
    })

    it("keeps the pair stored at another post's exercise, whatever the body says", () => {
      const stored = { retirement: { cause: 'injury', exercise: 2 } }

      expect(outcomeOf(stationScopedSubmission(submission, 'post-1', nowt, dog({ ...version, ...stored })))).toEqual({
        elimination: undefined,
        retirement: stored.retirement,
      })
    })

    it('drops a submitted outcome held elsewhere, and clears nothing when none is stored', () => {
      expect(outcomeOf(stationScopedSubmission(submission, 'post-2', nowt, dog()))).toEqual({
        elimination: undefined,
        retirement: undefined,
      })
    })

    it('lets the submitted outcome stand over one stored at the same post', () => {
      const stored = { retirement: { cause: 'injury', exercise: 1 } }

      expect(outcomeOf(stationScopedSubmission(submission, 'post-1', nowt, dog({ ...version, ...stored })))).toEqual({
        elimination: submission.eventResult.elimination,
        retirement: undefined,
      })
    })
  })

  describe('planMovedResults (KOE-1705)', () => {
    const plan = (before: JsonRegistration[], after: JsonRegistration[], event = scoredTrial()) => {
      mockGetEvent.mockResolvedValue(event)
      return planMovedResults({ after, before, event, userName: 'Sihteeri' })
    }
    const refusal = (dog: object) => ({ body: { dogs: [dog], error: 'resultMoveRefused' }, status: 409 })
    const reserve = { group: { key: 'reserve', number: 1 } }
    const secondDay = { group: participantGroup(SCORED_DAYS.second, 1) }
    const scoresOf = (...scores: [exercise: number, points: number | null][]): JsonEventResult => ({
      tasks: scores.map(([exercise, points]) => ({
        exercise,
        part: 0,
        points,
        updatedAt: SCORED_AT,
        updatedBy: 'Tuomari',
      })),
      updatedAt: SCORED_AT,
      updatedBy: 'Tuomari',
    })
    const thirdDay = { group: participantGroup(SCORED_DAYS.third, 1) }
    const named = { id: 'dog-a', name: 'Koira A', number: 1 }

    beforeEach(() => {
      vi.clearAllMocks()
      mockWriteEventResult.mockImplementation(async () => undefined)
    })

    it('writes no dog of a request that would lose the scores of one', async () => {
      const gains = scoredDog({ id: 'dog-b' })

      await expect(
        plan(
          [gains, scoredDog()],
          [scoredDog({ id: 'dog-b', ...thirdDay }), scoredDog({ group: participantGroup(SCORED_DAYS.second, 2) })]
        )
      ).rejects.toMatchObject(refusal({ ...named, class: 'ALO', exercises: [3] }))
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it('tells that the results are handed over before what the move would lose', async () => {
      const trial = scoredTrial({ kcState: { code: KC_STATE_HANDED_OVER, name: 'Luovutettu', readAt: SCORED_AT } })

      await expect(plan([scoredDog()], [scoredDog(secondDay)], trial)).rejects.toMatchObject({
        body: { error: 'resultsLocked' },
        status: 423,
      })
    })

    it('names the exercises in their order, whatever order the scores are stored in', async () => {
      const eventResult = scoresOf([10, 12], [9, 12], [1, 12], [2, 12])

      await expect(
        plan([scoredDog({ eventResult })], [scoredDog({ eventResult, ...secondDay })])
      ).rejects.toHaveProperty('body', {
        dogs: [{ ...named, class: 'ALO', exercises: [9, 10] }],
        error: 'resultMoveRefused',
      })
    })

    it('lets a dog move away from an exercise that has no points yet', async () => {
      const eventResult = scoresOf([1, 16], [2, 16], [3, null])

      const write = await plan([scoredDog({ eventResult })], [scoredDog({ eventResult, ...secondDay })])

      expect(await write()).toEqual([
        expect.objectContaining({ eventResult: expect.objectContaining({ maxPoints: 40 }), id: 'dog-a' }),
      ])
    })

    it('has nothing left to write when a move stopped halfway is made again', async () => {
      const write = await plan([scoredDog()], [scoredDog(thirdDay)])
      const [patch] = await write()
      expect(patch).toMatchObject({ eventResult: { maxPoints: 80, result: null }, id: 'dog-a' })
      const [, , written] = mockWriteEventResult.mock.lastCall ?? []

      const again = await plan(
        [scoredDog({ eventResult: written })],
        [scoredDog({ eventResult: written, ...thirdDay })]
      )

      expect(await again()).toEqual([])
      expect(mockWriteEventResult).toHaveBeenCalledTimes(1)
    })

    it('answers staleData when a post saved the dog after the plan was made', async () => {
      const write = await plan([scoredDog()], [scoredDog(thirdDay)])
      mockWriteEventResult.mockRejectedValueOnce(conditionalCheckFailure())

      await expect(write()).rejects.toMatchObject({ body: { error: 'staleData' }, status: 409 })
    })

    it.each([
      ['the reserve list', reserve],
      ['the cancelled', { cancelled: true, group: { key: 'cancelled', number: 1 } }],
    ])('leaves the result of a dog moved to %s', async (_list, moved) => {
      const write = await plan([scoredDog()], [scoredDog(moved)])

      expect(await write()).toEqual([])
    })

    it('holds a dog that comes back from the reserve list to the scores it has', async () => {
      const waiting = scoredDog(reserve)

      // Its number on the list is a place in the queue, so the refusal leaves it out.
      await expect(plan([waiting], [scoredDog(secondDay)])).rejects.toHaveProperty('body', {
        dogs: [{ class: 'ALO', exercises: [3], id: 'dog-a', name: 'Koira A', waiting: true }],
        error: 'resultMoveRefused',
      })

      const same = await plan([waiting], [scoredDog()])
      expect(await same()).toEqual([])
      const more = await plan([waiting], [scoredDog(thirdDay)])
      expect(await more()).toEqual([expect.objectContaining({ id: 'dog-a' })])
    })

    it('works the result out for the class a dog was changed to while it waited', async () => {
      // VOI's round has as many exercises as the ALO one the dog did, so only the result tells them apart.
      const write = await plan([scoredDog({ class: 'VOI', ...reserve })], [scoredDog({ class: 'VOI' })])

      expect(await write()).toEqual([
        expect.objectContaining({ eventResult: expect.objectContaining({ result: 'VOI1' }), id: 'dog-a' }),
      ])
    })

    it('refuses a class that awards no certificate while the dog has one', async () => {
      const eventResult: JsonEventResult = {
        ...scoredDog().eventResult,
        cert: true,
        result: 'VOI1',
        updatedAt: SCORED_AT,
        updatedBy: 'Tulossihteeri',
      }

      await expect(
        plan([scoredDog({ class: 'VOI', eventResult })], [scoredDog({ eventResult })])
      ).rejects.toMatchObject(refusal({ ...named, class: 'VOI', exercises: [], result: 'SERT' }))

      // On the reserve list too: come back to ALO, nothing would tell the certificate is another class's.
      await expect(
        plan([scoredDog({ class: 'VOI', eventResult, ...reserve })], [scoredDog({ eventResult, ...reserve })])
      ).rejects.toMatchObject({ body: { dogs: [{ result: 'SERT', waiting: true }] }, status: 409 })
    })

    it('refuses it over a reserve certificate alone', async () => {
      const eventResult = { ...scoresOf([1, 16], [2, 16], [3, 16]), resCert: true, result: 'VOI1' }
      // Without running orders every class does the same round, so only the certificate is at stake.
      const trial = scoredTrial({ rotations: undefined })

      await expect(
        plan([scoredDog({ class: 'VOI', eventResult })], [scoredDog({ class: 'AVO', eventResult })], trial)
      ).rejects.toHaveProperty('body', {
        dogs: [{ ...named, class: 'VOI', exercises: [], result: 'vara-SERT' }],
        error: 'resultMoveRefused',
      })
    })

    describe('of a type judged as a whole', () => {
      const judged = scoredTrial({ eventType: 'NOME-B', rotations: undefined, stations: undefined })
      const eventResult: JsonEventResult = { result: 'ALO1', updatedAt: SCORED_AT, updatedBy: 'Tulossihteeri' }
      const dog = (overrides: Partial<JsonRegistration> = {}) =>
        scoredDog({ eventResult, eventType: 'NOME-B', ...overrides })
      const refusedResult = refusal(expect.objectContaining({ exercises: [], id: 'dog-a', result: 'ALO1' }))

      it('keeps the result through a move of day', async () => {
        const write = await plan([dog()], [dog(thirdDay)], judged)

        expect(await write()).toEqual([])
      })

      it('keeps the result of a dog that comes back from the reserve list', async () => {
        const write = await plan([dog(reserve)], [dog()], judged)

        expect(await write()).toEqual([])
      })

      it.each([
        ['cert', 'VOI1 SERT'],
        ['resCert', 'VOI1 vara-SERT'],
      ])('names the certificate with the result: %s', async (field, result) => {
        const certified = dog({ class: 'VOI', eventResult: { ...eventResult, [field]: true, result: 'VOI1' } })

        await expect(plan([certified], [{ ...certified, class: 'AVO' }], judged)).rejects.toHaveProperty('body', {
          dogs: [{ ...named, class: 'VOI', exercises: [], result }],
          error: 'resultMoveRefused',
        })
      })

      it('refuses another class, on the reserve list too', async () => {
        await expect(plan([dog()], [dog({ class: 'AVO' })], judged)).rejects.toMatchObject(refusedResult)
        await expect(plan([dog(reserve)], [dog({ class: 'AVO', ...reserve })], judged)).rejects.toMatchObject(
          refusedResult
        )
      })
    })
  })
})
