import type { PublicRegistration } from '../../types/Registration'
import { ThemeProvider } from '@mui/material/styles'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import { render } from 'vitest-browser-react'
import theme from '../../assets/Theme'
import { describeInLanguage } from '../../test-utils/language'
import { RegistrationDetails } from './RegistrationDetails'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width: 900 }}>
    <ThemeProvider theme={theme}>{children}</ThemeProvider>
  </div>
)

// The ticket's own example row: the full pedigree line a Koiranet screenshot omits, with the
// published result on its own bolded line under it.
const registration: PublicRegistration = {
  breeder: 'Inka Heller-Schedel',
  dog: {
    breedCode: '121',
    dam: { name: 'PORTLEDGE PENELOPE', titles: 'RO MVA' },
    dob: '2021-03-09',
    gender: 'M',
    name: "FLATGOLD'S ROCKET MAN",
    regNo: 'FI13775/22',
    sire: { name: "FLATGOLD'S LADIES LOVE COUNTRY BOYS" },
  },
  group: { date: '2026-09-12', key: 'AVO-AP', number: 1, time: 'ap' },
  handler: 'Minsu Rauramo',
  owner: 'Minsu Rauramo',
  ownerHandles: true,
  result: 'AVO1',
}

it('runs alphabetically without numbers until the start order is confirmed', async () => {
  // KOE-1006: the class header carries the note and the rows carry no number — the dogs are real,
  // the order is not yet a promise.
  const { ClassHeader } = await import('./ClassHeader')
  const event = { classes: [] } as never
  const second: PublicRegistration = {
    ...registration,
    dog: { ...registration.dog, name: "FLATGOLD'S SECOND IN LINE", regNo: 'FI13776/22' },
    group: { ...registration.group, number: undefined },
    result: undefined,
  }

  const screen = await render(
    <Frame>
      <Table>
        <TableBody>
          <ClassHeader classValue="AVO" event={event} numbersPublished={false} />
          <RegistrationDetails
            index={0}
            registration={{ ...registration, group: { ...registration.group, number: undefined }, result: undefined }}
          />
          <RegistrationDetails index={1} registration={second} />
        </TableBody>
      </Table>
    </Frame>
  )

  await expect.element(screen.getByText(/starttij/)).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-unconfirmed-order')
})

it("holds a cancelled dog's number as a bare POISSA row", async () => {
  // KOE-1017: the published number is the dog's own — a cancellation keeps the slot occupied and
  // publishes nothing else about who it was. The row mirrors the participating rows' layout, so the
  // number prints in the same position and the same bold as its neighbours'.
  const { CancelledRegistration } = await import('./CancelledRegistration')
  const second: PublicRegistration = {
    ...registration,
    dog: { ...registration.dog, name: "FLATGOLD'S SECOND IN LINE", regNo: 'FI13776/22' },
    group: { ...registration.group, number: 3 },
    result: undefined,
  }

  const screen = await render(
    <Frame>
      <Table>
        <TableBody>
          <RegistrationDetails index={0} registration={{ ...registration, result: undefined }} />
          <CancelledRegistration groupNumber={2} index={1} />
          <RegistrationDetails index={2} registration={second} />
        </TableBody>
      </Table>
    </Frame>
  )

  await expect.element(screen.getByText(/2\. POISSA/)).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-poissa-row')
})

it('greys a working-order number in the preview and flags it beside a drawn one', async () => {
  // KOE-1218: only an entered or frozen number is the dog's own. In the preview the working order
  // renders grey, and where the class already has drawn numbers, the undrawn dog gets a warning —
  // its provisional number can collide with a drawn one until the draw is finished.
  const drawn: PublicRegistration = {
    ...registration,
    group: { ...registration.group, number: 2 },
    numberProvisional: false,
    result: undefined,
  }
  const undrawn: PublicRegistration = {
    ...registration,
    dog: { ...registration.dog, name: "FLATGOLD'S SECOND IN LINE", regNo: 'FI13776/22' },
    group: { ...registration.group, number: 2 },
    numberProvisional: true,
    result: undefined,
  }

  const screen = await render(
    <Frame>
      <Table>
        <TableBody>
          <RegistrationDetails index={0} registration={drawn} />
          <RegistrationDetails index={1} registration={undrawn} warnNumberPending />
        </TableBody>
      </Table>
    </Frame>
  )

  await expect.element(screen.getByRole('img', { name: 'Starttinumeroa ei ole vielä arvottu' })).toBeInTheDocument()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-preview-number-pending')
})

/**
 * The row with its published working test result: the code, the points against the maximum with the
 * whole percentage, and the rank (KOE-1673).
 */
const awarded: PublicRegistration = {
  ...registration,
  maxPoints: 80,
  percentage: 81.25,
  placement: 2,
  points: 65,
}

const renderResultRow = () =>
  render(
    <Frame>
      <Table>
        <TableBody>
          <RegistrationDetails index={0} registration={awarded} />
        </TableBody>
      </Table>
    </Frame>
  )

it('publishes the result on its own line under the start list row', async () => {
  const screen = await renderResultRow()

  await expect.element(screen.getByText('AVO1 65/80 p 81 % Sija 2')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-result')
})

// The guide's English page shows the row in English (KOE-1437).
describeInLanguage('en', () => {
  it('publishes the result on its own line under the start list row', async () => {
    const screen = await renderResultRow()

    await expect.element(screen.getByText('AVO1 65/80 pts 81% Place 2')).toBeVisible()
    await expect.element(screen.getByText(/owner & handler/)).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-result-en')
  })
})

it('publishes the certificate beside the result, on the same line (KOE-1704)', async () => {
  const winner: PublicRegistration = {
    ...awarded,
    certificate: 'cert',
    class: 'VOI',
    percentage: 95,
    placement: 1,
    points: 76,
    result: 'VOI1',
  }
  const screen = await render(
    <Frame>
      <Table>
        <TableBody>
          <RegistrationDetails index={0} registration={winner} />
        </TableBody>
      </Table>
    </Frame>
  )

  await expect.element(screen.getByText('VOI1 SERT 76/80 p 95 % Sija 1')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-result-certificate')
})

it("carries a judge's stop beside the result, on the same line", async () => {
  // KOE-1300: the nought on its own says the dog was judged and went unplaced, which is not what
  // happened. "Kesk." is Koiranet's lisämerkintä, and it belongs where the result is rather than in a
  // note somewhere else: the breeding database prints the pair the same way. What the round earned
  // before the stop comes between the two, as Kennelliitto publishes it (KOE-1669, KOE-1673).
  const stopped: PublicRegistration = {
    ...registration,
    marks: ['interrupted'],
    maxPoints: 80,
    percentage: 28.75,
    points: 23,
    result: 'AVO0',
  }

  const screen = await render(
    <Frame>
      <Table>
        <TableBody>
          <RegistrationDetails index={0} registration={stopped} />
        </TableBody>
      </Table>
    </Frame>
  )

  await expect.element(screen.getByText('AVO0 23/80 p 29 % Kesk.')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('start-list-result-interrupted')
})
