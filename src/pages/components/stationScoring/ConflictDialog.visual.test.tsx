import { ThemeProvider } from '@mui/material/styles'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import theme from '@/assets/Theme'
import { ConflictDialog } from './ConflictDialog'
import { nomeAConflictRegistrations, nomeAConflicts } from './conflictDialogFixtures'

const noop = () => {}

it('names both versions of a NOME-A result as Kennelliitto lists them (KOE-1592)', async () => {
  await page.viewport(900, 700)
  // The dialog renders through a portal, so the capture is the dialog itself.
  const screen = await render(
    <ThemeProvider theme={theme}>
      <ConflictDialog
        choices={{}}
        conflicts={nomeAConflicts}
        event={{ eventType: 'NOME-A' }}
        onChoose={noop}
        onClose={noop}
        onResolve={async () => {}}
        registrations={nomeAConflictRegistrations}
      />
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Sinun: A1')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('results-conflict-nome-a')
})

it('names the certificate the versions differ in, on a phone (KOE-1704)', async () => {
  await page.viewport(390, 700)
  const [conflict] = nomeAConflicts
  const screen = await render(
    <ThemeProvider theme={theme}>
      <ConflictDialog
        choices={{}}
        conflicts={[
          {
            ...conflict,
            stored: { ...conflict.submitted, resCert: true, updatedBy: 'Toinen sihteeri' },
            submitted: { ...conflict.submitted, cert: true },
          },
        ]}
        event={{ eventType: 'NOME-A' }}
        onChoose={noop}
        onClose={noop}
        onResolve={async () => {}}
        registrations={nomeAConflictRegistrations}
      />
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Sinun: A1 · SERT')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('results-conflict-certificate')
})

it("shows a post's own scores and how the round ended, on a phone (KOE-1697)", async () => {
  await page.viewport(390, 700)
  const at = new Date('2026-10-21T10:00:00Z')
  const screen = await render(
    <ThemeProvider theme={theme}>
      <ConflictDialog
        choices={{}}
        conflicts={[
          {
            id: 'dog',
            stored: {
              retirement: { cause: 'injury', exercise: 2 },
              tasks: [
                { exercise: 1, part: 0, points: 15, updatedAt: at },
                { exercise: 2, part: 0, points: 8, updatedAt: at },
                { exercise: 2, part: 1, points: 7, updatedAt: at },
              ],
              updatedAt: at,
            },
            submitted: { tasks: [{ exercise: 1, part: 0, points: 18, updatedAt: at }], updatedAt: at },
          },
        ]}
        event={{ eventType: 'NOWT' }}
        exercisesOf={() => [1, 2]}
        onChoose={noop}
        onClose={noop}
        onResolve={async () => {}}
        registrations={[{ dog: { name: 'Rekku' }, id: 'dog' }]}
      />
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Sinun: Rasti 1: 18 p')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('results-conflict-post')
})

it('shows what two versions of a whole round disagree on, on a phone (KOE-1707)', async () => {
  await page.viewport(390, 700)
  const at = new Date('2026-10-21T10:00:00Z')
  const round = (...points: number[]) =>
    points.map((score, index) => ({ exercise: index + 1, part: 0, points: score, updatedAt: at }))
  const [first, second] = [
    { id: 1, name: 'Tuomari 1' },
    { id: 2, name: 'Tuomari 2' },
  ]
  const judgedBy = (judge: typeof first) => round(17, 18, 16, 14).map((task) => ({ ...task, judge }))
  const screen = await render(
    <ThemeProvider theme={theme}>
      <ConflictDialog
        choices={{ judged: 'mine' }}
        conflicts={[
          {
            id: 'scored',
            stored: {
              points: 60,
              result: 'ALO0',
              retirement: { cause: 'judgeStopped', exercise: 4 },
              tasks: round(15, 15, 16, 14),
              updatedAt: at,
              updatedBy: 'Toinen sihteeri',
            },
            submitted: { points: 60, result: 'ALO2', tasks: round(20, 10, 16, 14), updatedAt: at },
          },
          {
            id: 'judged',
            stored: {
              points: 65,
              result: 'ALO1',
              tasks: judgedBy(first).with(1, { ...round(17, 18)[1], judge: second }),
              updatedAt: at,
              updatedBy: 'Toinen sihteeri',
            },
            submitted: { points: 65, result: 'ALO1', tasks: judgedBy(first), updatedAt: at },
          },
        ]}
        event={{ eventType: 'NOWT' }}
        onChoose={noop}
        onClose={noop}
        onResolve={async () => {}}
        registrations={[
          { class: 'ALO', dog: { name: 'Rekku' }, id: 'scored' },
          { class: 'ALO', dog: { name: 'Halli' }, id: 'judged' },
        ]}
      />
    </ThemeProvider>
  )

  await expect.element(screen.getByText('Sinun: ALO2 · 60 p · Rasti 1: 20 p · Rasti 2: 10 p')).toBeVisible()
  await expect(screen.getByRole('dialog')).toMatchScreenshot('results-conflict-whole-round')
})
