import type { EventResult } from '@/types'
import type { ResultEdit } from '../../components/stationScoring/types'
import { sameResultEdit, seededResultEdit } from '../../components/stationScoring/types'
import { heldDraft, rebaseResultEdit, saveCollides, shownDraft } from './resultDraft'

const atStart = new Date('2026-09-12T10:00:00.000Z')
const nowt = { eventType: 'NOWT' }

const task = (exercise: number, points: number | null) => ({ exercise, part: 0, points })
const storedResult = (tasks: ReturnType<typeof task>[], rest: Partial<EventResult> = {}): EventResult => ({
  tasks: tasks.map((item) => ({ ...item, updatedAt: atStart, updatedBy: 'Suorituspaikka' })),
  updatedAt: atStart,
  updatedBy: 'Suorituspaikka',
  ...rest,
})

describe('rebaseResultEdit of a NOME-A stop (KOE-1692)', () => {
  const nomeA = { eventType: 'NOME-A' }
  const stopped = (code: string, retirement: EventResult['retirement']) =>
    storedResult([], { result: `NOME-A${code}`, retirement })
  const nought = stopped('0', { cause: 'judgeStopped' })
  const withheld = stopped('-', { assessmentWithheld: true, cause: 'judgeStopped' })
  const edit: ResultEdit = {
    resultCode: '-',
    retirement: { assessmentWithheld: true, cause: 'judgeStopped' },
    tasks: [],
  }

  it("keeps the secretary's withheld laatuarvostelu, and takes another writer's", () => {
    expect(rebaseResultEdit({ edit, version: nought }, nought, nomeA).edit).toEqual(edit)
    const untouched: ResultEdit = { resultCode: '0', retirement: { cause: 'judgeStopped' }, tasks: [] }
    expect(rebaseResultEdit({ edit: untouched, version: nought }, withheld, nomeA).edit).toEqual(edit)
  })

  it('reads the fields of a stop in any order as the same stop', () => {
    // Spread, since Biome sorts the keys of a literal and would put them in the edit's order.
    const stop = { cause: 'judgeStopped' as const }
    const reordered = stopped('-', { ...stop, assessmentWithheld: true })
    expect(sameResultEdit(edit, seededResultEdit(reordered, 'NOME-A'))).toBe(true)
  })
})

describe('shownDraft (KOE-1775)', () => {
  const retirement = { cause: 'injury' as const, exercise: 2 }
  const version = storedResult([task(1, 15)])
  const edit: ResultEdit = { tasks: [task(1, 17)] }
  const later = new Date('2026-09-12T10:05:00.000Z')
  const ended = storedResult([task(1, 15)], { retirement, updatedAt: later })

  it('keeps an outcome the secretary changed and changed back', () => {
    expect(shownDraft({ edit, outcomeTouched: true, version }, ended, nowt)).toEqual({ edit, version })
  })

  it("asks still about another writer's score of a dog that had none, once the row has taken the outcome", () => {
    const draft = shownDraft({ edit }, ended, nowt)

    expect(draft.edit).toEqual({ ...edit, retirement })
    expect(draft.version?.updatedAt).toBeUndefined()
    expect(rebaseResultEdit(draft, ended, nowt)).toMatchObject({ collidedExercises: [1], outcomeCollided: false })
  })

  it('leaves a result that is whole as it is, also where the secretary changed only the certificate', () => {
    const start = storedResult([], { result: 'NOME-A1' })
    const whole: ResultEdit = { certificate: 'cert', resultCode: '1', tasks: [] }
    const stopped = storedResult([], { result: 'NOME-A0', retirement: { cause: 'judgeStopped' } })

    expect(shownDraft({ edit: whole, version: start }, stopped, { eventType: 'NOME-A' })).toEqual({
      edit: whole,
      version: start,
    })
  })

  it("still asks about another writer's stop when the secretary takes back the same one from a whole result", () => {
    const nomeA = { eventType: 'NOME-A' }
    const start = storedResult([], { result: 'NOME-A0' })
    const retirement = { cause: 'judgeStopped' as const }
    const current = storedResult([], { result: 'NOME-A0', retirement })

    const { version } = shownDraft({ edit: { resultCode: '0', retirement, tasks: [] }, version: start }, current, nomeA)

    const takenBack: ResultEdit = { resultCode: '1', tasks: [] }
    expect(rebaseResultEdit({ edit: takenBack, version }, current, nomeA).outcomeCollided).toBe(true)
  })

  it("measures the secretary's own certificate from the stored one once it is stored, so it can be cleared", () => {
    const awarded = storedResult([task(1, 15)], { cert: true, updatedAt: later })
    const draft = shownDraft({ edit: { ...edit, certificate: 'cert' }, version }, awarded, nowt)

    expect(draft.edit.certificate).toBe('cert')
    expect(rebaseResultEdit({ ...draft, edit }, awarded, nowt).edit.certificate).toBeUndefined()
  })
})

describe('rebaseResultEdit', () => {
  const version = storedResult([task(1, 15), task(2, 12)])
  const rebased = (edit: ResultEdit, current: EventResult | undefined) =>
    rebaseResultEdit({ edit, version }, current, nowt)

  it('takes the stored score at an address the edit left as it started', () => {
    const { collidedExercises, edit } = rebased(
      { tasks: [task(1, 15), task(2, 9)] },
      storedResult([task(1, 18), task(2, 12)])
    )

    expect(edit.tasks).toEqual(expect.arrayContaining([task(1, 18), task(2, 9)]))
    expect(collidedExercises).toEqual([])
  })

  it('takes a score stored at an address the edit does not hold', () => {
    const { edit } = rebased(
      { tasks: [task(1, 15), task(2, 12)] },
      storedResult([task(1, 15), task(2, 12), task(3, 7)])
    )

    expect(edit.tasks).toContainEqual(task(3, 7))
  })

  it('drops a score that has gone from what is stored, where the edit left it as it started', () => {
    const { edit } = rebased({ tasks: [task(1, 15), task(2, 12)] }, storedResult([task(2, 12)]))

    expect(edit.tasks).toEqual([task(2, 12)])
  })

  it('names an exercise both changed, to different scores', () => {
    const { collidedExercises, edit } = rebased(
      { tasks: [task(1, 19), task(2, 12)] },
      storedResult([task(1, 18), task(2, 12)])
    )

    expect(edit.tasks).toContainEqual(task(1, 19))
    expect(collidedExercises).toEqual([1])
  })

  it('sees no collision where both arrived at the same score', () => {
    const { collidedExercises } = rebased(
      { tasks: [task(1, 18), task(2, 12)] },
      storedResult([task(1, 18), task(2, 12)])
    )

    expect(collidedExercises).toEqual([])
  })

  it('reads a change of a recall alone as the secretary’s', () => {
    const recalled = { ...task(1, 15), recalled: true }
    const { edit } = rebased({ tasks: [recalled, task(2, 12)] }, storedResult([task(1, 15), task(2, 12)]))

    expect(edit.tasks).toContainEqual(recalled)
  })

  it('reads a blank with nothing stored as untouched, so it does not go out', () => {
    const { edit } = rebased(
      { tasks: [task(1, 15), task(2, 12), task(3, null)] },
      storedResult([task(1, 15), task(2, 12)])
    )

    expect(edit.tasks.map(({ exercise }) => exercise)).toEqual([1, 2])
  })

  it('collides on the first score of a dog with nothing stored', () => {
    const { collidedExercises } = rebaseResultEdit(
      { edit: { tasks: [task(1, 19)] } },
      storedResult([task(1, 18)]),
      nowt
    )

    expect(collidedExercises).toEqual([1])
  })

  describe('the outcome, one value of the two fields', () => {
    const injury = { cause: 'injury' as const, exercise: 1 }
    const illness = { cause: 'illness' as const, exercise: 1 }
    const fault = { exercise: 1, fault: 'hardMouth' as const }
    const scores = [task(1, 15), task(2, 12)]

    it('takes the stored pair where the edit left it as it started', () => {
      const { edit, outcomeCollided } = rebased({ tasks: scores }, storedResult(scores, { elimination: fault }))

      expect(edit.elimination).toEqual(fault)
      expect(outcomeCollided).toBe(false)
    })

    it('keeps the secretary’s, never both of the pair, and calls it a collision', () => {
      const { edit, outcomeCollided } = rebased(
        { retirement: injury, tasks: scores },
        storedResult(scores, { elimination: fault })
      )

      expect(edit).toMatchObject({ retirement: injury })
      expect(edit.elimination).toBeUndefined()
      expect(outcomeCollided).toBe(true)
    })

    it('sees no collision where the stored outcome is what the edit says', () => {
      expect(
        rebased({ retirement: illness, tasks: scores }, storedResult(scores, { retirement: illness })).outcomeCollided
      ).toBe(false)
    })

    it('sees no collision where the stored outcome has not moved', () => {
      expect(rebased({ retirement: illness, tasks: scores }, storedResult(scores)).outcomeCollided).toBe(false)
    })
  })

  describe('a qualitative type, whose result is whole', () => {
    const nou = { eventType: 'NOU' }
    const result = (code: string, rest: Partial<EventResult> = {}): EventResult => ({
      result: `NOU${code}`,
      updatedAt: atStart,
      updatedBy: 'Tuomari',
      ...rest,
    })

    it('takes what is stored where the edit is what it started from', () => {
      const { edit, outcomeCollided } = rebaseResultEdit(
        { edit: { resultCode: '1', tasks: [] }, version: result('1') },
        result('0'),
        nou
      )

      expect(edit.resultCode).toBe('0')
      expect(outcomeCollided).toBe(false)
    })

    it('calls a change on both sides a collision, whatever part of the result it is', () => {
      const judge = { id: 1, name: 'Tuomari 1' }
      const { edit, outcomeCollided } = rebaseResultEdit(
        { edit: { resultCode: '1', tasks: [] } },
        result('0', { judge }),
        nou
      )

      expect(edit.resultCode).toBe('1')
      expect(outcomeCollided).toBe(true)
    })

    it('sees no collision where the stored result is what the edit says', () => {
      expect(rebaseResultEdit({ edit: { resultCode: '1', tasks: [] } }, result('1'), nou).outcomeCollided).toBe(false)
    })
  })
})

describe('rebaseResultEdit of a certificate (KOE-1704)', () => {
  describe.each([
    ['NOME-A', { result: 'NOME-A1' }, undefined],
    ['NOWT', {}, 'VOI'],
  ])('in %s', (eventType, rest, eventClass) => {
    const reading = { eventClass, eventType }
    const stored = (certificate: Partial<EventResult>) => storedResult([task(1, 15)], { ...rest, ...certificate })
    const rebased = (edited: Partial<EventResult>, version: Partial<EventResult>, current: Partial<EventResult>) =>
      rebaseResultEdit(
        { edit: seededResultEdit(stored(edited), eventType, eventClass), version: stored(version) },
        stored(current),
        reading
      )

    it('takes what another writer awarded where the edit left it as it started', () => {
      const { certificateCollided, edit } = rebased({}, {}, { cert: true })
      expect([edit.certificate, certificateCollided]).toEqual(['cert', false])
    })

    it("keeps the secretary's, a cleared one too, where nobody else changed it", () => {
      expect(rebased({ resCert: true }, { cert: true }, { cert: true }).edit.certificate).toBe('resCert')
      expect(rebased({}, { cert: true }, { cert: true }).edit.certificate).toBeUndefined()
      expect(rebased({ resCert: true }, { cert: true }, { cert: true }).certificateCollided).toBe(false)
    })

    it('is a collision where both changed it, to different values, and of nothing else', () => {
      const both = rebased({ cert: true }, {}, { resCert: true })
      expect(both).toMatchObject({ certificateCollided: true, collidedExercises: [], outcomeCollided: false })
      expect(both.edit.certificate).toBe('cert')
      expect(rebased({ cert: true }, {}, { cert: true }).certificateCollided).toBe(false)
    })
  })

  it("keeps another writer's result beside the secretary's certificate", () => {
    const version = storedResult([], { result: 'NOME-A2' })
    const { edit, outcomeCollided } = rebaseResultEdit(
      { edit: { certificate: 'cert', resultCode: '2', tasks: [] }, version },
      storedResult([], { result: 'NOME-A1' }),
      { eventType: 'NOME-A' }
    )
    expect(edit).toEqual({ certificate: 'cert', resultCode: '1', tasks: [] })
    expect(outcomeCollided).toBe(false)
  })
})

describe('saveCollides', () => {
  const clean = { certificateCollided: false, collidedExercises: [], edit: { tasks: [] }, outcomeCollided: false }

  it('holds nothing where nothing collided', () => {
    expect(saveCollides(clean, undefined)).toBe(false)
  })

  it('counts any exercise in a whole-round save', () => {
    expect(saveCollides({ ...clean, collidedExercises: [2] }, undefined)).toBe(true)
  })

  it('counts only the exercises a post’s own view sends', () => {
    expect(saveCollides({ ...clean, collidedExercises: [2] }, [1])).toBe(false)
    expect(saveCollides({ ...clean, collidedExercises: [2] }, [2])).toBe(true)
  })

  it('counts the outcome in either', () => {
    expect(saveCollides({ ...clean, outcomeCollided: true }, [1])).toBe(true)
  })

  it("counts the certificate in a whole-round save alone, as a post's sends none (KOE-1704)", () => {
    expect(saveCollides({ ...clean, certificateCollided: true }, undefined)).toBe(true)
    expect(saveCollides({ ...clean, certificateCollided: true }, [1])).toBe(false)
  })
})

describe('heldDraft of a certificate (KOE-1704)', () => {
  const later = new Date('2026-09-12T11:00:00.000Z')
  const stored = { ...storedResult([task(1, 17)], { resCert: true }), updatedAt: later }
  const held = (certificate: 'cert' | undefined) =>
    heldDraft({ edit: { certificate, tasks: [] }, version: storedResult([]) }, stored, () => false, nowt)

  it("takes another writer's where the secretary changed none", () => {
    const draft = held(undefined)

    expect(draft.edit.certificate).toBe('resCert')
    expect(rebaseResultEdit(draft, storedResult([task(1, 17)]), nowt)).toMatchObject({ certificateCollided: false })
    expect(rebaseResultEdit(draft, storedResult([task(1, 17)]), nowt).edit.certificate).toBeUndefined()
  })

  it("keeps the secretary's with its start, so that another writer's is asked about", () => {
    const draft = held('cert')

    expect(draft.edit.certificate).toBe('cert')
    expect(rebaseResultEdit(draft, stored, nowt).certificateCollided).toBe(true)
  })
})
