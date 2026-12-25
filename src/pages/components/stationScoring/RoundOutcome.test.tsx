import type { ResultEdit } from './types'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { eliminatingFaults } from '@/lib/results'
import { RoundOutcome } from './RoundOutcome'

const features = vi.hoisted(() => ({ outcomeReasonEnabled: false }))
vi.mock('@/lib/features', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/features')>()),
  get outcomeReasonEnabled() {
    return features.outcomeReasonEnabled
  },
}))

const judge = { id: 224, name: 'Tuomari 3' }
const tasks = [{ exercise: 1, part: 1, points: 15 }]

const renderOutcome = (value: ResultEdit, eventType = 'NOWT', disabled = false) => {
  const onChange = vi.fn()
  render(<RoundOutcome disabled={disabled} event={{ eventType }} onChange={onChange} stations={[]} value={value} />)
  return onChange
}

const choose = async (name: string) => {
  const user = userEvent.setup()
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name }))
}

describe('RoundOutcome', () => {
  // What the control does not own stays as it was, whatever else an edit comes to hold (KOE-1706).
  describe('choosing an outcome changes only the outcome', () => {
    it.each([
      ['a retirement', 'results.retirement.injury', { retirement: { cause: 'injury' } }],
      ['the judge stopping the trial', 'results.retirement.judgeStopped', { retirement: { cause: 'judgeStopped' } }],
      ['none', 'results.notInterrupted', {}],
    ])('with %s', async (_name, option, outcome) => {
      const onChange = renderOutcome({ judge, resultCode: '1', retirement: { cause: 'handlerChoice' }, tasks })

      await choose(option)

      expect(onChange).toHaveBeenCalledWith({ judge, resultCode: '1', tasks, ...outcome })
    })

    it('fills in the nought of a qualitative stop, and nothing else', async () => {
      const onChange = renderOutcome({ judge, tasks: [] }, 'NOME-B')

      await choose('results.retirement.judgeStopped')

      expect(onChange).toHaveBeenCalledWith({
        judge,
        resultCode: '0',
        retirement: { cause: 'judgeStopped' },
        tasks: [],
      })
    })

    it('leaves the nought when a qualitative stop is taken away', async () => {
      const onChange = renderOutcome(
        { judge, resultCode: '0', retirement: { cause: 'judgeStopped' }, tasks: [] },
        'NOME-B'
      )

      await choose('results.notInterrupted')

      expect(onChange).toHaveBeenCalledWith({ judge, resultCode: '0', tasks: [] })
    })
  })

  // §3.4: a NOME-A stop is the dash where the laatuarvostelu was withheld (KOE-1692).
  describe('a withheld laatuarvostelu', () => {
    const stopped = { cause: 'judgeStopped' as const, stationId: '1' }
    const withheld = { ...stopped, assessmentWithheld: true }
    const box = () => screen.queryByRole('checkbox', { name: 'results.assessmentWithheld' })

    it.each([
      ['ticking', stopped, '0', withheld, '-'],
      ['clearing', withheld, '-', stopped, '0'],
    ] as const)('%s it moves the result with it, and nothing else', async (_name, before, code, after, nextCode) => {
      const user = userEvent.setup()
      const onChange = renderOutcome({ judge, resultCode: code, retirement: before, tasks: [] }, 'NOME-A')

      await user.click(screen.getByRole('checkbox', { name: 'results.assessmentWithheld' }))

      expect(onChange).toHaveBeenCalledWith({ judge, resultCode: nextCode, retirement: after, tasks: [] })
    })

    it('is asked only of a stop, and only in a format that has it', () => {
      renderOutcome({ resultCode: '-', tasks: [] }, 'NOME-A')
      expect(box()).not.toBeInTheDocument()
    })

    it.each(['NOME-B', 'NKM', 'NOWT'])('is not asked of a stop in a %s', (eventType) => {
      renderOutcome({ retirement: stopped, tasks: [] }, eventType)
      expect(box()).not.toBeInTheDocument()
    })

    it.each(['NOME-A', 'NOME-A SM'])('is asked of a stop in a %s, unticked where nothing says so', (eventType) => {
      renderOutcome({ resultCode: '0', retirement: stopped, tasks: [] }, eventType)
      expect(box()).not.toBeChecked()
    })

    it.each([true, false])('is disabled with the outcome: %s', (disabled) => {
      renderOutcome({ resultCode: '0', retirement: stopped, tasks: [] }, 'NOME-A', disabled)

      expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(disabled)
    })

    it('is set by a stop chosen beside a dash already entered, which stays', async () => {
      const onChange = renderOutcome({ judge, resultCode: '-', tasks: [] }, 'NOME-A')

      await choose('results.retirement.judgeStopped')

      expect(onChange).toHaveBeenCalledWith({
        judge,
        resultCode: '-',
        retirement: { assessmentWithheld: true, cause: 'judgeStopped' },
        tasks: [],
      })
    })

    it('leaves a stop locked beside a dash in a NOME-B', () => {
      renderOutcome({ judge, resultCode: '-', tasks: [] }, 'NOME-B')
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-disabled', 'true')
    })
  })

  describe('where the hylkäävät virheet are on offer', () => {
    const [fault] = eliminatingFaults('NOWT')

    beforeEach(() => {
      features.outcomeReasonEnabled = true
    })

    afterEach(() => {
      features.outcomeReasonEnabled = false
    })

    it('an elimination replaces a retirement', async () => {
      const onChange = renderOutcome({ judge, retirement: { cause: 'injury' }, tasks })

      await choose(`results.eliminatingFaults.${fault}`)

      expect(onChange).toHaveBeenCalledWith({ elimination: { fault }, judge, tasks })
    })

    it('a retirement replaces an elimination', async () => {
      const onChange = renderOutcome({ elimination: { fault }, judge, tasks })

      await choose('results.retirement.illness')

      expect(onChange).toHaveBeenCalledWith({ judge, retirement: { cause: 'illness' }, tasks })
    })
  })

  describe("the handler's withdrawal", () => {
    it.each([
      ['ticking', false, true],
      ['clearing', true, false],
    ])('%s whether the dog could still have placed changes nothing else', async (_name, before, after) => {
      const user = userEvent.setup()
      const onChange = renderOutcome({
        judge,
        resultCode: '1',
        retirement: { cause: 'handlerChoice', couldStillHavePlaced: before },
        tasks,
      })

      await user.click(screen.getByRole('checkbox', { name: 'results.couldStillHavePlaced' }))

      expect(onChange).toHaveBeenCalledWith({
        judge,
        resultCode: '1',
        retirement: { cause: 'handlerChoice', couldStillHavePlaced: after },
        tasks,
      })
    })
  })
})
