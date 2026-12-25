import type { Registration } from '@/types'
import { ThemeProvider } from '@mui/material/styles'
import { ConfirmProvider } from 'material-ui-confirm'
import { Suspense } from 'react'
import { render } from 'vitest-browser-react'
import { eventWithStaticDatesAnd3Classes } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import theme from '@/assets/Theme'
import { eventRegistrationDateKey } from '@/lib/event'
import { GROUP_KEY_CANCELLED, GROUP_KEY_RESERVE } from '@/lib/registration'
import { TestProvider } from '@/test-utils/AtomProvider'
import { describeInLanguage } from '@/test-utils/language'
import AppSnackbarProvider from '../../components/AppSnackbarProvider'
import { idTokenAtom } from '../../state'
import ClassEntrySelection from './ClassEntrySelection'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children, width = 1200 }: { readonly children: React.ReactNode; readonly width?: number }) => (
  <div data-testid="visual-root" style={{ background: '#fff', width }}>
    <ThemeProvider theme={theme}>
      <AppSnackbarProvider>
        <ConfirmProvider>
          <Suspense fallback={<div>loading...</div>}>{children}</Suspense>
        </ConfirmProvider>
      </AppSnackbarProvider>
    </ThemeProvider>
  </div>
)

// ALO on 2021-02-10 with NOME-B splits into two groups (ap/ip); this exercises both, plus reserve.
const aloDate = eventWithStaticDatesAnd3Classes.classes[0].date
const apGroup = { date: aloDate, time: 'ap' as const }
const ipGroup = { date: aloDate, time: 'ip' as const }
const apKey = eventRegistrationDateKey(apGroup)
const ipKey = eventRegistrationDateKey(ipGroup)

// KOE-1454: the message column names what was sent in the language the list is read in.
const sentAt = new Date('2021-01-20T10:15:00Z')

const dog = (regNo: string, name: string) => ({ ...registrationWithStaticDates.dog, name, regNo })

const registrations: Registration[] = [
  {
    ...registrationWithStaticDates,
    class: 'ALO',
    dates: [apGroup],
    dog: dog('TESTDOG-0001', 'Aamun Aluke'),
    group: { ...apGroup, key: apKey, number: 1 },
    id: 'ap-1',
    lastEmail: { context: '', sentAt, template: 'picked' },
  },
  {
    ...registrationWithStaticDates,
    class: 'ALO',
    dates: [apGroup],
    dog: dog('TESTDOG-0002', 'Aamun Toinen'),
    group: { ...apGroup, key: apKey, number: 2 },
    id: 'ap-2',
  },
  {
    ...registrationWithStaticDates,
    class: 'ALO',
    dates: [ipGroup],
    dog: dog('TESTDOG-0003', 'Illan Aluke'),
    group: { ...ipGroup, key: ipKey, number: 1 },
    id: 'ip-1',
  },
  {
    ...registrationWithStaticDates,
    class: 'ALO',
    dates: [apGroup],
    dog: dog('TESTDOG-0004', 'Varasijan Koira'),
    group: { key: GROUP_KEY_RESERVE, number: 1 },
    id: 'reserve-1',
    lastEmail: { context: '', groupNumber: 1, sentAt, template: 'reserve' },
  },
]

const cancelledRegistration: Registration = {
  ...registrationWithStaticDates,
  cancelled: true,
  cancelReason: 'dog-heat',
  class: 'ALO',
  dates: [apGroup],
  // Longer than the column, as the Lithuanian and Latvian numbers are.
  dog: dog('LSVK LR 12345/19', 'Perunut Koira'),
  group: { key: GROUP_KEY_CANCELLED, number: 1 },
  id: 'cancelled-1',
}

/** The class at a desktop's width: the two time-of-day groups and the reserve list side by side. */
const renderGroups = () =>
  render(
    <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
      <Frame>
        <ClassEntrySelection event={eventWithStaticDatesAnd3Classes} eventClass="ALO" registrations={registrations} />
      </Frame>
    </TestProvider>
  )

it('lays out two time-of-day groups and a reserve list side by side', async () => {
  const screen = await renderGroups()

  await expect.element(screen.getByText('Aamun Aluke')).toBeVisible()
  await expect.element(screen.getByText('Varasijan Koira')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('class-entry-selection-groups-and-reserve')
})

// KOE-1592: a NOME-A trial's results read as KoiraNet lists them, A1 and A-, and fit the result column
// that cut the stored NOME-A1 down to "NOM…".
// A NOME-A trial runs no classes and one group a day, the whole day.
const kpGroup = { date: aloDate, time: 'kp' as const }
const nomeAEvent = { ...eventWithStaticDatesAnd3Classes, classes: [], dates: [kpGroup], eventType: 'NOME-A' }
const nomeARegistration = (index: number, result: string): Registration => ({
  ...registrations[index],
  class: undefined,
  dates: [kpGroup],
  eventResult: { result, updatedAt: sentAt, updatedBy: 'Sihteeri' },
  eventType: 'NOME-A',
  group: { ...kpGroup, key: eventRegistrationDateKey(kpGroup), number: index + 1 },
})
const nomeARegistrations = [
  nomeARegistration(0, 'NOME-A1'),
  nomeARegistration(1, 'NOME-A-'),
  nomeARegistration(2, 'NOME-A0'),
]

it('shows a NOME-A result as Kennelliitto lists it', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
      <Frame>
        <ClassEntrySelection event={nomeAEvent} eventClass="NOME-A" registrations={nomeARegistrations} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('A1', { exact: true })).toBeVisible()
  await expect.element(screen.getByText('A-', { exact: true })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('class-entry-selection-nome-a-results')
})

// The guide's English page shows the groups in English (KOE-1437).
describeInLanguage('en', () => {
  it('lays out two time-of-day groups and a reserve list side by side', async () => {
    const screen = await renderGroups()

    await expect.element(screen.getByText('Varasijan Koira')).toBeVisible()
    await expect.element(screen.getByRole('columnheader', { name: 'Breed' }).first()).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('class-entry-selection-groups-and-reserve-en')
  })
})

/**
 * KOE-1420: a phone shows a fraction of a row that runs to some 950px, and the grids clip their own
 * horizontal overflow, so there is no gesture that reaches the far right. The actions kebab lives
 * there, which left a cancelled entry with no way to be refunded. It is pinned to the right edge now.
 */
it('keeps the actions menu in reach at phone width, cancelled entries included', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
      <Frame width={393}>
        <ClassEntrySelection
          event={eventWithStaticDatesAnd3Classes}
          eventClass="ALO"
          registrations={[...registrations, cancelledRegistration]}
        />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Perunut Koira')).toBeVisible()

  // Visible is not enough: the matcher counts an element the grid has clipped away as visible, so
  // the kebab's own box has to be inside the grid the reader is looking at.
  const cancelledRow = screen.getByText('Perunut Koira').element().closest('.MuiDataGrid-row')
  const kebab = cancelledRow?.querySelector('[data-field="actions"] button')
  const grid = cancelledRow?.closest('.MuiDataGrid-root')
  expect(kebab).toBeTruthy()
  const kebabBox = kebab!.getBoundingClientRect()
  const gridBox = grid!.getBoundingClientRect()
  expect(kebabBox.right).toBeLessThanOrEqual(gridBox.right)
  expect(kebabBox.left).toBeGreaterThanOrEqual(gridBox.left)

  // KOE-856: a number too long for its column is cut, but never the link to Koiranet with it.
  const link = cancelledRow?.querySelector('[data-field="dog.regNo"] a')
  expect(link).toBeTruthy()
  const linkBox = link!.getBoundingClientRect()
  const cellBox = link!.closest('[data-field="dog.regNo"]')!.getBoundingClientRect()
  expect(linkBox.width).toBeGreaterThan(0)
  expect(linkBox.right).toBeLessThanOrEqual(cellBox.right)

  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('class-entry-selection-phone-width')
})
