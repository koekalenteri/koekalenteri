import type { EventResultVersion } from '@/types'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describeWithTranslations } from '@/test-utils/language'
import { ConflictDialog } from './ConflictDialog'
import { nomeAConflictRegistrations, nomeAConflicts } from './conflictDialogFixtures'

vi.mock('react-i18next', async (importOriginal) =>
  (await import('@/test-utils/language')).spyOnUseTranslation(importOriginal)
)

describeWithTranslations('fi', () => {
  it('names both versions of a NOME-A result as Kennelliitto lists them (KOE-1592)', () => {
    render(
      <ConflictDialog
        choices={{}}
        conflicts={nomeAConflicts}
        event={{ eventType: 'NOME-A' }}
        onChoose={() => {}}
        onClose={() => {}}
        onResolve={async () => {}}
        registrations={nomeAConflictRegistrations}
      />
    )

    expect(screen.getByLabelText('Tallennettu (Toinen sihteeri): A0')).toBeInTheDocument()
    expect(screen.getByLabelText('Sinun: A1')).toBeInTheDocument()
  })

  it.each([
    ['mine', { [nomeAConflicts[0].id]: 'stored' as const }, 'Sinun: A1'],
    ['stored', { [nomeAConflicts[0].id]: 'mine' as const }, 'Tallennettu (Toinen sihteeri): A0'],
  ])('reports choosing %s', async (choice, choices, label) => {
    const onChoose = vi.fn()
    render(
      <ConflictDialog
        choices={choices}
        conflicts={nomeAConflicts}
        event={{ eventType: 'NOME-A' }}
        onChoose={onChoose}
        onClose={() => {}}
        onResolve={async () => {}}
        registrations={nomeAConflictRegistrations}
      />
    )

    await userEvent.click(screen.getByLabelText(label))

    expect(onChoose).toHaveBeenCalledWith(nomeAConflicts[0].id, choice)
  })

  /** Two versions of a whole result, told apart by what they disagree about (KOE-1707). */
  describe('a whole result', () => {
    const at = new Date('2026-10-21T10:00:00Z')
    const task = (exercise: number, points: number | null, more: object = {}) => ({
      exercise,
      part: 0,
      points,
      updatedAt: at,
      ...more,
    })
    const [first, second] = [
      { id: 1, name: 'Tuomari 1' },
      { id: 2, name: 'Tuomari 2' },
    ]
    const renderVersions = (
      stored: Partial<EventResultVersion>,
      submitted: Partial<EventResultVersion>,
      eventType = 'NOWT'
    ) =>
      render(
        <ConflictDialog
          choices={{}}
          conflicts={[{ id: 'dog', stored: { updatedAt: at, ...stored }, submitted: { updatedAt: at, ...submitted } }]}
          event={{ eventType }}
          onChoose={() => {}}
          onClose={() => {}}
          onResolve={async () => {}}
          registrations={[{ class: 'ALO', dog: { name: 'Rekku' }, id: 'dog' }]}
        />
      )
    const scored = { points: 45, result: 'ALO1' }

    it.each<[string, Partial<EventResultVersion>, Partial<EventResultVersion>, string, string]>([
      [
        'the exercises whose scores differ, and not the equal one, under the same sum',
        { ...scored, tasks: [task(1, 15), task(2, 15), task(3, 15)] },
        { ...scored, tasks: [task(3, 15), task(2, 10), task(1, 20)] },
        'ALO1 · 45 p · Rasti 1: 15 p · Rasti 2: 15 p',
        'ALO1 · 45 p · Rasti 1: 20 p · Rasti 2: 10 p',
      ],
      [
        'an exercise only one of them has, on both sides',
        { points: 15, tasks: [task(1, 15)] },
        { points: 15, tasks: [task(1, 15), task(2, 0)] },
        '15 p · Rasti 2: – p',
        '15 p · Rasti 2: 0 p',
      ],
      [
        'which part of a split exercise is scored',
        { points: 8, tasks: [task(1, 8)] },
        { points: 8, tasks: [task(1, 8, { part: 1 })] },
        '8 p · Rasti 1: 8 + – p',
        '8 p · Rasti 1: – + 8 p',
      ],
      [
        "a zero's reason",
        { points: 0, tasks: [task(1, 0, { zeroFault: 'eyeWipe' })] },
        { points: 0, tasks: [task(1, 0)] },
        '0 p · Rasti 1: 0 p (Eye-wipe)',
        '0 p · Rasti 1: 0 p',
      ],
      [
        'the judge of an exercise',
        { points: 15, tasks: [task(1, 15, { judge: first })] },
        { points: 15, tasks: [task(1, 15, { judge: second })] },
        '15 p · Rasti 1: 15 p (tuomari Tuomari 1)',
        '15 p · Rasti 1: 15 p (tuomari Tuomari 2)',
      ],
      [
        'that only one of them names the judge of an exercise',
        { points: 15, tasks: [task(1, 15, { judge: first })] },
        { points: 15, tasks: [task(1, 15)] },
        '15 p · Rasti 1: 15 p (tuomari Tuomari 1)',
        '15 p · Rasti 1: 15 p (tuomari –)',
      ],
      [
        'the judge of both parts of an exercise once',
        { points: 15, tasks: [task(1, 8, { judge: first }), task(1, 7, { judge: first, part: 1 })] },
        { points: 15, tasks: [task(1, 8, { judge: second }), task(1, 7, { judge: second, part: 1 })] },
        '15 p · Rasti 1: 8 + 7 p (tuomari Tuomari 1)',
        '15 p · Rasti 1: 8 + 7 p (tuomari Tuomari 2)',
      ],
      [
        'no judge where each part has the same one in both',
        { points: 15, tasks: [task(1, 8, { judge: first }), task(1, 7, { judge: second, part: 1 })] },
        { points: 14, tasks: [task(1, 8, { judge: first }), task(1, 6, { judge: second, part: 1 })] },
        '15 p · Rasti 1: 8 + 7 p',
        '14 p · Rasti 1: 8 + 6 p',
      ],
      [
        'how the round ended',
        { elimination: { exercise: 2, fault: 'hardMouth' }, points: 15, result: 'ALO0', tasks: [task(1, 15)] },
        { points: 15, result: 'ALO0', retirement: { cause: 'judgeStopped', exercise: 2 }, tasks: [task(1, 15)] },
        'ALO0 · 15 p · Riistan vahingoittaminen',
        'ALO0 · 15 p · Tuomari keskeytti kokeen',
      ],
      [
        'no ending where both have the same one',
        { elimination: { exercise: 2, fault: 'hardMouth' }, points: 15, result: 'ALO0' },
        { elimination: { exercise: 2, fault: 'hardMouth' }, points: 10, result: 'ALO0' },
        'ALO0 · 15 p',
        'ALO0 · 10 p',
      ],
      [
        'an ending only one of them has, without its exercise',
        { elimination: { exercise: 2, fault: 'hardMouth' }, points: 15, result: 'ALO0' },
        { points: 15, result: 'ALO3' },
        'ALO0 · 15 p · Riistan vahingoittaminen',
        'ALO3 · 15 p',
      ],
      [
        'the exercise the round ended at',
        { points: 15, result: 'ALO-', retirement: { cause: 'injury', exercise: 2 }, tasks: [task(1, 15)] },
        { points: 15, result: 'ALO-', retirement: { cause: 'injury' }, tasks: [task(1, 15)] },
        'ALO- · 15 p · Koira loukkaantui (Rasti 2)',
        'ALO- · 15 p · Koira loukkaantui',
      ],
      [
        'the exercises of the same ending at two exercises',
        { elimination: { exercise: 1, fault: 'hardMouth' }, result: 'ALO0' },
        { elimination: { exercise: 2, fault: 'hardMouth' }, result: 'ALO0' },
        'ALO0 · Riistan vahingoittaminen (Rasti 1)',
        'ALO0 · Riistan vahingoittaminen (Rasti 2)',
      ],
      [
        'that a prize was still in reach of a withdrawn dog',
        { result: 'ALO-', retirement: { cause: 'handlerChoice', couldStillHavePlaced: true } },
        { result: 'ALO0', retirement: { cause: 'handlerChoice' } },
        'ALO- · Ohjaaja keskeytti (Olisi vielä voinut sijoittua palkintosijoille)',
        'ALO0 · Ohjaaja keskeytti',
      ],
      [
        'only the exercises where a prize was in reach in both',
        { result: 'ALO-', retirement: { cause: 'handlerChoice', couldStillHavePlaced: true, exercise: 1 } },
        { result: 'ALO-', retirement: { cause: 'handlerChoice', couldStillHavePlaced: true, exercise: 2 } },
        'ALO- · Ohjaaja keskeytti (Rasti 1)',
        'ALO- · Ohjaaja keskeytti (Rasti 2)',
      ],
      ['a version that holds nothing', { points: 15 }, {}, '15 p', 'ei kirjausta'],
    ])('shows %s', (_what, stored, submitted, storedText, submittedText) => {
      renderVersions(stored, submitted)

      expect(screen.getByLabelText(`Tallennettu: ${storedText}`)).toBeInTheDocument()
      expect(screen.getByLabelText(`Sinun: ${submittedText}`)).toBeInTheDocument()
    })

    it('tells two results of a type judged as a whole apart by the judge', () => {
      renderVersions({ judge: first, result: 'ALO1' }, { judge: second, result: 'ALO1' }, 'NOME-B')

      expect(screen.getByLabelText('Tallennettu: ALO1 · tuomari Tuomari 1')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: ALO1 · tuomari Tuomari 2')).toBeInTheDocument()
    })

    it('names no judge where the same one gave both results', () => {
      renderVersions({ judge: first, result: 'ALO1' }, { judge: first, result: 'ALO2' }, 'NOME-B')

      expect(screen.getByLabelText('Tallennettu: ALO1')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: ALO2')).toBeInTheDocument()
    })
  })

  describe('the certificate (KOE-1704)', () => {
    const renderConflict = (stored: Partial<EventResultVersion>, mine: Partial<EventResultVersion>, atPost = false) => {
      const [conflict] = nomeAConflicts
      render(
        <ConflictDialog
          choices={{}}
          conflicts={[
            { ...conflict, stored: { ...conflict.stored, ...stored }, submitted: { ...conflict.submitted, ...mine } },
          ]}
          event={{ eventType: 'NOME-A' }}
          exercisesOf={atPost ? () => [1] : undefined}
          onChoose={() => {}}
          onClose={() => {}}
          onResolve={async () => {}}
          registrations={nomeAConflictRegistrations}
        />
      )
    }

    it('names it in both versions where they differ in it', () => {
      renderConflict({ resCert: true }, { cert: true })

      expect(screen.getByLabelText('Tallennettu (Toinen sihteeri): A0 · vara-SERT')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: A1 · SERT')).toBeInTheDocument()
    })

    it('says of the version without one that it has none', () => {
      renderConflict({ cert: true }, {})

      expect(screen.getByLabelText('Sinun: A1 · Ei sertifikaattia')).toBeInTheDocument()
    })

    it.each([
      ['both versions have the same', { cert: true }, false],
      ["the dispute is over a post's scores", {}, true],
    ])('is left out where %s', (_name, mine, atPost) => {
      renderConflict({ cert: true }, mine, atPost)

      expect(screen.queryByLabelText(/SERT|sertifikaattia/)).not.toBeInTheDocument()
    })
  })

  describe("a post's own view", () => {
    const at = new Date('2026-10-21T10:00:00Z')
    const later = new Date('2026-10-21T11:00:00Z')
    const task = (exercise: number, points: number | null, more: object = {}) => ({
      exercise,
      part: 0,
      points,
      updatedAt: at,
      ...more,
    })
    const injuredAt = (exercise: number) => ({ retirement: { cause: 'injury' as const, exercise } })
    const version = (more: Partial<EventResultVersion>): EventResultVersion => ({ updatedAt: at, ...more })
    const renderAtPost = (stored: EventResultVersion, submitted: EventResultVersion, exercises = [1]) =>
      render(
        <ConflictDialog
          choices={{}}
          conflicts={[{ id: 'dog', stored, submitted }]}
          event={{ eventType: 'NOWT' }}
          exercisesOf={() => exercises}
          onChoose={() => {}}
          onClose={() => {}}
          onResolve={async () => {}}
          registrations={[{ dog: { name: 'Rekku' }, id: 'dog' }]}
        />
      )

    it("shows the post's own score and no name on a link, which gets none", () => {
      renderAtPost(version({ tasks: [task(1, 15), task(2, 9)] }), version({ tasks: [task(1, 18)] }))

      expect(screen.getByLabelText('Tallennettu: Rasti 1: 15 p')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: Rasti 1: 18 p')).toBeInTheDocument()
    })

    it("names the writer of the post's own tasks, not the whole result's", () => {
      renderAtPost(
        version({
          tasks: [task(1, 15, { updatedBy: 'Koesihteeri' }), task(2, 9, { updatedAt: later, updatedBy: 'Paikka 2' })],
          updatedBy: 'Paikka 2',
        }),
        version({ tasks: [task(1, 18)] })
      )

      expect(screen.getByLabelText('Tallennettu (Koesihteeri): Rasti 1: 15 p')).toBeInTheDocument()
    })

    it("spells out a split exercise, a zero's reason and each exercise the post holds", () => {
      renderAtPost(
        version({ tasks: [task(3, 7), { ...task(1, 7), part: 1 }, task(1, 8)] }),
        version({ tasks: [task(1, 0, { zeroFault: 'eyeWipe' }), task(3, null, { recalled: true })] }),
        [1, 3]
      )

      expect(screen.getByLabelText('Tallennettu: Rasti 1: 8 + 7 p · Rasti 3: 7 p')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: Rasti 1: 0 p (Eye-wipe) · Rasti 3: – p')).toBeInTheDocument()
    })

    it('shows how the round ended in the version that says so', () => {
      renderAtPost(
        version({ retirement: { cause: 'injury', exercise: 1 }, tasks: [task(1, 15)] }),
        version({ elimination: { exercise: 1, fault: 'hardMouth' }, tasks: [task(1, 15)] })
      )

      expect(screen.getByLabelText('Tallennettu: Rasti 1: 15 p · Koira loukkaantui')).toBeInTheDocument()
      expect(screen.getByLabelText('Sinun: Rasti 1: 15 p · Riistan vahingoittaminen')).toBeInTheDocument()
    })

    it.each([
      [
        "names nobody for a disputed outcome of another post, which the post's writer did not record",
        injuredAt(3),
        {},
        'Tallennettu: Rasti 1: 15 p · Koira loukkaantui',
      ],
      [
        "names nobody where another post's outcome was cleared while this view changed it",
        {},
        injuredAt(3),
        'Tallennettu: Rasti 1: 15 p',
      ],
      [
        "names the post's writer for a disputed outcome at the post's own exercise",
        injuredAt(1),
        { retirement: { cause: 'illness' as const, exercise: 1 } },
        'Tallennettu (Paikka 1): Rasti 1: 15 p · Koira loukkaantui',
      ],
      [
        "names the writer of the post's scores where both versions have the other post's outcome",
        injuredAt(3),
        injuredAt(3),
        'Tallennettu (Paikka 1): Rasti 1: 15 p · Koira loukkaantui',
      ],
    ])('%s (KOE-1491)', (_name, theirs, mine, label) => {
      renderAtPost(
        version({ ...theirs, tasks: [task(1, 15, { updatedBy: 'Paikka 1' })] }),
        version({ ...mine, tasks: [task(1, 18)] })
      )

      expect(screen.getByLabelText(label)).toBeInTheDocument()
    })

    it('names the judges and the exercises of an ending only where they differ', () => {
      const [first, second] = [
        { id: 1, name: 'Tuomari 1' },
        { id: 2, name: 'Tuomari 2' },
      ]
      renderAtPost(
        version({
          retirement: { cause: 'injury', exercise: 1 },
          tasks: [task(1, 15, { judge: first }), task(2, 9, { judge: first })],
        }),
        version({
          retirement: { cause: 'injury', exercise: 2 },
          tasks: [task(1, 15, { judge: second }), task(2, 9, { judge: first })],
        }),
        [1, 2]
      )

      expect(
        screen.getByLabelText(
          'Tallennettu: Rasti 1: 15 p (tuomari Tuomari 1) · Rasti 2: 9 p · Koira loukkaantui (Rasti 1)'
        )
      ).toBeInTheDocument()
      expect(
        screen.getByLabelText('Sinun: Rasti 1: 15 p (tuomari Tuomari 2) · Rasti 2: 9 p · Koira loukkaantui (Rasti 2)')
      ).toBeInTheDocument()
    })

    it('says so of a version that holds nothing, as a post that cleared its score sends', () => {
      renderAtPost(version({ tasks: [task(1, 15)] }), version({ tasks: [task(1, null)] }))

      expect(screen.getByLabelText('Sinun: ei kirjausta')).toBeInTheDocument()
    })
  })
})
