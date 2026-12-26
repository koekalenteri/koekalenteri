import type { ConfirmedEvent, DayKey, Language } from '../../types'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { ConfirmProvider } from 'material-ui-confirm'
import { Suspense } from 'react'
import { MemoryRouter } from 'react-router'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { emptyEvent } from '../../__mockData__/emptyEvent'
import theme from '../../assets/Theme'
import { muiLocales } from '../../i18n'
import { TestProvider } from '../../test-utils/AtomProvider'
import { freezeClockAt } from '../../test-utils/freezeClock'
import { describeInLanguage } from '../../test-utils/language'
import { TEST_ID_TOKEN } from '../../test-utils/utils'
import { idTokenAtom } from '../state'
import EventListPage from './EventListPage'
import { adminEventsAtom, adminShowFinishedEventsAtom } from './state'

// The list is filtered by who is looking. The guide shows it to a secretary (before-entry-opens), so
// the screenshots are a club secretary's: an admin would also see admin-only actions (KOE-1471).
vi.mock(import('../../api/user'), async (importOriginal) => ({
  ...(await importOriginal()),
  getUser: async () => ({
    email: 'siiri@example.com',
    id: 'secretary',
    name: 'Siiri Sihteeri',
    // The organizer of every trial below, from emptyEvent; vi.mock is hoisted above the imports
    roles: { '1': 'secretary' },
  }),
}))

// The state column reads each trial against today, so the file names its own: after the entry closed
// on 27.9 and before the first trial starts on 10.10, every row reads "Ilmoittautuminen on päättynyt".
freezeClockAt('2026-10-01')

// A screen each, not the page's height: the grid sizes its page to the room it gets.
const PHONE = { height: 844, width: 390 }
const DESKTOP = { height: 800, width: 1200 }

// The grid's own texts in the reader's language, as App.tsx sets them; the app's locale bundle drags i18n init along.
const localizedTheme = (language: Language) => createTheme(theme, muiLocales[language])

// The Tila column says where each trial stands relative to today: after entry closed (27.9) and
// before the first trial (10.10), every row reads "entry closed", as the baselines show.
freezeClockAt('2026-09-29')

const day = (iso: DayKey): DayKey => iso

const trial = (
  id: string,
  name: string,
  eventType: string,
  start: DayKey,
  end: DayKey,
  location: string,
  classes: string[]
): ConfirmedEvent => ({
  ...emptyEvent,
  classes: classes.map((c) => ({ class: c, date: day(start) })),
  endDate: day(end),
  entries: 12,
  entryEndDate: day('2026-09-27'),
  entryStartDate: day('2026-09-01'),
  eventType,
  id,
  judges: [{ id: 123, name: 'Tuomari 1', official: true }],
  location,
  name,
  official: { email: '', id: 'official', name: 'Teemu Toimitsija', phone: '' },
  places: 30,
  secretary: { email: '', id: 'secretary', name: 'Siiri Sihteeri', phone: '' },
  startDate: day(start),
  state: 'confirmed',
})

const events = [
  {
    // The list reads the name in the viewer's language (KOE-1440).
    ...trial('syyskoe', 'Syyskoe', 'NOME-B', '2026-10-10', '2026-10-11', 'Hämeenlinna', ['ALO', 'AVO', 'VOI']),
    names: { en: 'Autumn trial' },
  },
  trial('taipumus', 'Taipumuskoe', 'NOU', '2026-10-17', '2026-10-17', 'Lahti', []),
  trial('vesikoe', 'Vesipelastuskoe', 'VEPE', '2026-10-24', '2026-10-25', 'Tampere', ['ALO', 'AVO']),
  trial('wt', 'Working test', 'NOWT', '2026-11-07', '2026-11-07', 'Espoo', ['ALO', 'AVO', 'VOI']),
]

/** The page as the admin layout shows it: a padded column the height of the screen. */
const renderAt = async (
  { height, width }: { height: number; width: number },
  language: Language = 'fi',
  rows: ConfirmedEvent[] = events
) => {
  await page.viewport(width, height)

  return render(
    <div
      data-testid="visual-root"
      style={{
        background: '#fff',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        height,
        padding: 8,
        width,
      }}
    >
      <ThemeProvider theme={localizedTheme(language)}>
        <TestProvider
          initializeState={({ set }) => {
            set(idTokenAtom, TEST_ID_TOKEN)
            set(adminEventsAtom, rows)
            // The fixtures have fixed dates, so the capture must not depend on today's.
            set(adminShowFinishedEventsAtom, true)
          }}
        >
          <MemoryRouter>
            <ConfirmProvider>
              <Suspense fallback={<div>loading...</div>}>
                <EventListPage />
              </Suspense>
            </ConfirmProvider>
          </MemoryRouter>
        </TestProvider>
      </ThemeProvider>
    </div>
  )
}

it('lists the events on a desktop', async () => {
  const screen = await renderAt(DESKTOP)

  await expect.element(screen.getByText('Syyskoe')).toBeVisible()
  expect(screen.getByText('Ilmoittautuminen on päättynyt', { exact: true }).elements()).toHaveLength(events.length)
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-list-desktop')
})

it('lists the events on a phone', async () => {
  const screen = await renderAt(PHONE)

  await expect.element(screen.getByText('Syyskoe')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-list-phone')
})

// Captions that do not fit on one row go to the next, not over each other or off the page (KOE-1527).
it('keeps the captions of the toolbar inside their buttons on a narrow screen', async () => {
  const screen = await renderAt({ height: 420, width: 600 })

  const report = screen.getByRole('button', { name: 'Maksuraportti' })
  await expect.element(report).toBeVisible()
  const root = screen.getByTestId('visual-root').element().getBoundingClientRect()
  const toolbar = [...(report.element().parentElement?.children ?? [])]
  expect(toolbar).toHaveLength(6)
  for (const button of toolbar) {
    expect(button.scrollWidth).toBe(button.clientWidth)
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(root.right)
  }
})

// event.classes keeps the order the classes were picked in, one entry per class and day: VOI picked
// first on a two-day trial still reads "ALO, AVO, VOI", each class once (KOE-1596).
it('lists the classes as ALO, AVO, VOI whatever order they were picked in (KOE-1596)', async () => {
  const pickedVoiFirst: ConfirmedEvent = {
    ...trial('luokat', 'Syyskoe', 'NOME-B', '2026-10-10', '2026-10-11', 'Hämeenlinna', []),
    classes: [
      { class: 'VOI', date: day('2026-10-10') },
      { class: 'ALO', date: day('2026-10-10') },
      { class: 'VOI', date: day('2026-10-11') },
      { class: 'AVO', date: day('2026-10-11') },
    ],
  }
  // Wide enough for the column to show all three classes untruncated.
  const screen = await renderAt({ height: 320, width: 1600 }, 'fi', [pickedVoiFirst])

  await expect.element(screen.getByText('ALO, AVO, VOI', { exact: true })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-list-class-order')
})

// The guide's English page shows the list in English (KOE-1437).
describeInLanguage('en', () => {
  it('lists the events on a desktop', async () => {
    const screen = await renderAt(DESKTOP, 'en')

    await expect.element(screen.getByText('Autumn trial')).toBeVisible()
    await expect.element(screen.getByText('Also show finished events')).toBeVisible()
    expect(screen.getByText('Entry is closed', { exact: true }).elements()).toHaveLength(events.length)
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-list-desktop-en')
  })
})
