import type { UserEvent } from '@testing-library/user-event'
import type { RouteObject } from 'react-router'
import type { TestStore } from 'test-utils/AtomProvider'
import type { Language } from '../../i18n'
import type { KcDogReport, KcDogStatus, KcPreviewResponse } from '../../lib/kennelliittoResults'
import type { ConfirmedEvent, EventResult, EventResultsResponse, EventType, Registration } from '../../types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { act, cleanup, screen, within } from '@testing-library/react'
import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates } from '../../__mockData__/events'
import { eventWithStations, RESULTS_EVENT_DAY, registrationsToEventWithStations } from '../../__mockData__/resultsEvent'
import { putEvent, searchEventKcIdChoices } from '../../api/event'
import { APIError } from '../../api/http'
import { getRegistrations, previewKennelliittoResults, putEventResults } from '../../api/registration'
import theme from '../../assets/Theme'
import { locales } from '../../i18n'
import { addDays } from '../../lib/day'
import { Path } from '../../routeConfig'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { describeInLanguage } from '../../test-utils/language'
import { DataMemoryRouter, flushPromises, renderSuspendedWithUserEvents, TEST_ID_TOKEN } from '../../test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import { idTokenAtom } from '../state'
import EventResultsPage from './EventResultsPage'
import { KC_DOGS_REREAD_MS } from './hooks/useKennelliittoDogs'
import {
  adminEventRegistrationsAtom,
  adminEventRegistrationsReloadAtom,
  adminEventsAtom,
  adminEventTypesAtom,
} from './state'

// Two release switches: the live entry link (KOE-1259) and the reason a round ended (KOE-1299). The
// tests describe both features with them on, and one test each checks what the switch alone takes away.
const features = vi.hoisted(() => ({ liveViewEnabled: true, outcomeReasonEnabled: true }))
vi.mock('../../lib/features', () => features)

vi.mock('../../api/user')
vi.mock('../../api/event')
vi.mock('../../api/eventType')
vi.mock('../../hooks/useEventSubscription', () => ({ useEventSubscription: vi.fn(() => ({ viewers: [] })) }))
vi.mock('../../api/judge')
vi.mock('../../api/official')
vi.mock('../../api/organizer')
vi.mock('../../api/registration')

const renderPage = (language: Language) => {
  const routes: RouteObject[] = [{ element: <EventResultsPage />, path: Path.admin.results() }]

  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <Provider initializeState={({ set }) => set(idTokenAtom, TEST_ID_TOKEN)}>
          <Suspense fallback={<div>loading...</div>}>
            <AppSnackbarProvider>
              <DataMemoryRouter initialEntries={[Path.admin.results(eventWithStaticDates.id)]} routes={routes} />
            </AppSnackbarProvider>
          </Suspense>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
}

// `clearMocks` leaves the answers a test queued with `mock…Once` and did not use, for the next test's save to get.
// A reset empties the queue and brings back the default of `__mocks__`.
beforeEach(() => {
  vi.mocked(putEventResults).mockReset()
})

/** The store the last scoring page was rendered with: what the socket or a reconnect's read writes lands here. */
let scoringStore: TestStore | undefined

/**
 * The same page against a working test that has a course and dogs on it: two posts, one of them split
 * in two, and an entry list with a reserve in it. Everything the table itself does needs a round to do
 * it to, so the seeded atoms stand in for the event and its entries.
 */
const renderScoringPage = (
  language: Language,
  registrations = registrationsToEventWithStations,
  event: ConfirmedEvent = eventWithStations
) => {
  const routes: RouteObject[] = [{ element: <EventResultsPage />, path: Path.admin.results() }]

  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <Provider
          initializeState={(store) => {
            scoringStore = store
            store.set(idTokenAtom, TEST_ID_TOKEN)
            store.set(adminEventsAtom, [event])
            store.set(adminEventRegistrationsAtom(event.id), registrations)
          }}
        >
          <Suspense fallback={<div>loading...</div>}>
            <AppSnackbarProvider>
              <DataMemoryRouter initialEntries={[Path.admin.results(event.id)]} routes={routes} />
            </AppSnackbarProvider>
          </Suspense>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
}

/**
 * The same page against a taipumuskoe: no posts and no tasks, so the result column is the entry — a
 * NOU is judged pass or fail, and there is nothing to derive either from.
 */
/** The store the last qualitative page was rendered with: what the socket would write lands here. */
let qualitativeStore: TestStore | undefined

/** The dogs of the qualitative page, with the results and the fields a test gives them. */
const qualitativeRegistrations = (
  event: ConfirmedEvent,
  storedResults: Record<string, EventResult>,
  extra: Record<string, Partial<Registration>>
): Registration[] =>
  registrationsToEventWithStations.map((reg) => ({
    ...reg,
    class: undefined,
    eventId: event.id,
    eventResult: storedResults[reg.id],
    eventType: event.eventType,
    ...extra[reg.id],
  }))

const renderQualitativePage = (
  language: Language,
  storedResults: Record<string, EventResult> = {},
  event: ConfirmedEvent = eventWithStaticDates,
  extra: Record<string, Partial<Registration>> = {},
  idToken: string = TEST_ID_TOKEN,
  eventTypes?: EventType[]
) => {
  const registrations = qualitativeRegistrations(event, storedResults, extra)
  const routes: RouteObject[] = [{ element: <EventResultsPage />, path: Path.admin.results() }]

  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <Provider
          initializeState={(store) => {
            qualitativeStore = store
            const { set } = store
            set(idTokenAtom, idToken)
            set(adminEventsAtom, [event])
            set(adminEventRegistrationsAtom(event.id), registrations)
            if (eventTypes) void set(adminEventTypesAtom, eventTypes)
          }}
        >
          <Suspense fallback={<div>loading...</div>}>
            <AppSnackbarProvider>
              <DataMemoryRouter initialEntries={[Path.admin.results(event.id)]} routes={routes} />
            </AppSnackbarProvider>
          </Suspense>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
}

/** Enter a score and let the debounced change reach the page before anything else happens. */
const score = async (user: UserEvent, input: HTMLElement, points: string) => {
  await user.type(input, points)
  await flushPromises()
}

/** The table row a dog is scored on. The page's own controls answer the same queries as the cells'. */
const rowFor = (dogName: string): HTMLElement => {
  const row = screen.getByText(dogName).closest('tr')
  if (!row) throw new Error(`no row for ${dogName}`)
  return row
}

const firstCellText = (row: HTMLElement): string => row.querySelectorAll('td')[0]?.textContent ?? ''

/** The dog as the venue drew it: a frozen number that need not match the working order it entered with. */
const drawn = (registration: Registration, number: number): Registration => ({
  ...registration,
  startGroup: { ...registration.group, date: registration.group?.date, key: registration.group?.key ?? '', number },
})

const SECOND_DAY = addDays(RESULTS_EVENT_DAY, 1)

const onSecondDay = (registration: Registration): Registration => ({
  ...registration,
  group: { ...registration.group, date: SECOND_DAY, key: registration.group?.key ?? '', number: 1 },
})

/** The list of a trial's registrations as the page reads it again: the call without a cursor, which answers the whole list. */
const listRegistrations =
  vi.mocked<(eventId: string, token: string, signal?: AbortSignal) => Promise<Registration[]>>(getRegistrations)

describe('EventResultsPage', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  it('lists the dogs of a class with somewhere to record a result', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language)
    await flushPromises()

    expect(screen.queryByText('error.eventNotFound')).not.toBeInTheDocument()
    expect(screen.getByText('results.title')).toBeInTheDocument()
    // A result column exists even for an event type with no posts, which is the NOU and NOME-B case.
    expect(screen.getByText('results.column.result')).toBeInTheDocument()
  })

  it('has nothing to save until something is entered', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language)
    await flushPromises()

    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it('has nothing to save again once a change is taken back', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()
    const input = within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]

    await score(user, input, '10')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()

    // Cleared again, the row is what is stored: nothing to save, and nothing to warn about leaving.
    await user.clear(input)
    await flushPromises()
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it('takes a picked result back as no change for a qualitative type', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'results.resultNone' }))
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it("never lets a judge's stop be recorded beside a prize", async () => {
    const { i18n } = useTranslation()
    // NOME-A has a stop; a taipumuskoe has none (KOE-1643).
    const nomeA: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'NOME-A' }
    features.outcomeReasonEnabled = false
    try {
      const { user } = await renderQualitativePage(i18n.language as Language, {}, nomeA)
      await flushPromises()

      // A prize with "Kesk." beside it would say two things at once, so once a prize is picked the
      // interruption control is greyed out rather than offered (Minsu, KOE-1300).
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A1' }))
      expect(within(rowFor('Ensimmainen')).getByLabelText('results.interruption')).toHaveAttribute(
        'aria-disabled',
        'true'
      )

      // The nought opens it again, and the stop is recorded beside it.
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A0' }))
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.interruption'))
      await user.click(screen.getByRole('option', { name: 'results.retirement.judgeStopped' }))
      await flushPromises()
      expect(within(rowFor('Ensimmainen')).getByText('results.marks.interrupted')).toBeInTheDocument()

      // Picking a prize over a recorded stop takes the stop away with it, so the control never sits
      // greyed out while still showing one.
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A1' }))
      await flushPromises()
      expect(within(rowFor('Ensimmainen')).queryByText('results.marks.interrupted')).not.toBeInTheDocument()
      expect(within(rowFor('Ensimmainen')).getByLabelText('results.interruption')).toHaveAttribute(
        'aria-disabled',
        'true'
      )
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('keeps the result and the withheld laatuarvostelu of a NOME-A stop in step (KOE-1692)', async () => {
    const { i18n } = useTranslation()
    const nomeA: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'NOME-A' }
    features.outcomeReasonEnabled = false
    try {
      const { user } = await renderQualitativePage(i18n.language as Language, {}, nomeA)
      await flushPromises()
      const row = () => within(rowFor('Ensimmainen'))
      const result = () => row().getByLabelText('results.column.result')
      const box = () => row().getByRole('checkbox', { name: 'results.assessmentWithheld' })
      const pick = async (field: HTMLElement, name: string) => {
        await user.click(field)
        await user.click(screen.getByRole('option', { name }))
        await flushPromises()
      }

      // A dash entered first does not lock the stop: it says the laatuarvostelu was withheld.
      await pick(result(), 'A-')
      await pick(row().getByLabelText('results.interruption'), 'results.retirement.judgeStopped')
      expect(result()).toHaveTextContent('A-')
      expect(box()).toBeChecked()
      expect(row().getByText('results.marks.interrupted')).toBeInTheDocument()

      await user.click(box())
      expect(result()).toHaveTextContent('A0')

      await pick(result(), 'A-')
      expect(box()).toBeChecked()

      // Clearing the result says nothing of the stop, so what the stop says stays.
      await pick(result(), 'results.resultNone')
      expect(box()).toBeChecked()

      await pick(result(), 'A0')
      expect(box()).not.toBeChecked()

      // A prize still takes the stop away, and the question with it.
      await pick(result(), 'A2')
      expect(row().queryByRole('checkbox')).not.toBeInTheDocument()
      expect(row().queryByText('results.marks.interrupted')).not.toBeInTheDocument()
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('offers a way to record a round that was not scored', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language)
    await flushPromises()

    // A dog that is eliminated or withdrawn is common rather than exceptional, so the column exists
    // for every event type — the points grid alone could not record it.
    expect(screen.getByText('results.column.outcome')).toBeInTheDocument()
  })

  it('asks how a NOWT round ended, without the faults, while the reason is switched off (KOE-1669)', async () => {
    const { i18n } = useTranslation()
    features.outcomeReasonEnabled = false
    try {
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.interruption'))

      // The hylkäävät virheet are KOE-1299 and still switched off, and with them the headings that
      // would split the list; a round scored at posts derives its result from how it ended, so the
      // retirements are asked beside the judge's stop.
      const listbox = screen.getByRole('listbox')
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((option) => option.textContent)
      ).toEqual([
        'results.notInterrupted',
        'results.retirement.handlerChoice',
        'results.retirement.injury',
        'results.retirement.illness',
        'results.retirement.judgeStopped',
      ])
      expect(within(listbox).queryByText('results.outcomeRetired')).not.toBeInTheDocument()
      expect(within(listbox).queryByText('results.outcomeEliminated')).not.toBeInTheDocument()

      await user.click(screen.getByRole('option', { name: 'results.retirement.judgeStopped' }))
      await flushPromises()

      // A stop is published as the nought, with the mark beside it saying the trial ended early — the
      // shape the breeding database shows (ALO0, Kesk.).
      expect(within(rowFor('Ensimmainen')).getByText('ALO0')).toBeInTheDocument()
      expect(within(rowFor('Ensimmainen')).getByText('results.marks.interrupted')).toBeInTheDocument()
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('asks a NOME-B round only whether the judge stopped it while the reason is switched off (KOE-1669)', async () => {
    const { i18n } = useTranslation()
    const nomeB: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'NOME-B' }
    features.outcomeReasonEnabled = false
    try {
      const { user } = await renderQualitativePage(i18n.language as Language, {}, nomeB)
      await flushPromises()

      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.interruption'))

      // A qualitative result is the judge's decision, entered as such: nothing derives it from a retirement.
      const options = within(screen.getByRole('listbox')).getAllByRole('option')
      expect(options.map((option) => option.textContent)).toEqual([
        'results.notInterrupted',
        'results.retirement.judgeStopped',
      ])
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('does not ask about a stop in a taipumuskoe, which has none (KOE-1643)', async () => {
    const { i18n } = useTranslation()
    features.outcomeReasonEnabled = false
    try {
      await renderQualitativePage(i18n.language as Language)
      await flushPromises()

      // The judge's stop is the only thing the column asks while the reason is switched off, and NOU has
      // no stop: Kennelliitto lists only NOU1 and NOU0. So there is no column at all, not an empty select.
      expect(screen.getByRole('columnheader', { name: 'results.column.result' })).toBeInTheDocument()
      expect(screen.queryByRole('columnheader', { name: 'results.interruption' })).not.toBeInTheDocument()
      expect(within(rowFor('Ensimmainen')).queryByLabelText('results.interruption')).not.toBeInTheDocument()
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('leaves only the stop out of a taipumuskoe when the reasons are asked', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    // With KOE-1299's reasons on the column has something to ask in a NOU too; only the stop is gone.
    expect(screen.getByRole('columnheader', { name: 'results.column.outcome' })).toBeInTheDocument()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    expect(screen.getByRole('option', { name: 'results.retirement.handlerChoice' })).toBeInTheDocument()
    // An injury and an illness belong to the formats whose result is derived from them (KOE-1708).
    expect(screen.queryByRole('option', { name: 'results.retirement.injury' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'results.retirement.judgeStopped' })).not.toBeInTheDocument()
  })

  it('keeps a stored stop clearable in a taipumuskoe when the reasons are asked', async () => {
    const { i18n } = useTranslation()
    const stopped: EventResult = {
      result: 'NOU0',
      retirement: { cause: 'judgeStopped' },
      updatedAt: new Date('2026-09-26T09:00:00Z'),
      updatedBy: 'Sihteeri',
    }
    const { user } = await renderQualitativePage(i18n.language as Language, { 'run-1': stopped })
    await flushPromises()

    // The row that carries a stop still offers it, so the menu can show what is stored; the others do not.
    await user.click(within(rowFor('Toinen')).getByLabelText('results.outcome'))
    expect(screen.queryByRole('option', { name: 'results.retirement.judgeStopped' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    expect(screen.getByRole('option', { name: 'results.retirement.judgeStopped' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'results.outcomeNone' }))
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).queryByText('results.marks.interrupted')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
  })

  it('still lets a stop recorded on a taipumuskoe before KOE-1643 be cleared', async () => {
    const { i18n } = useTranslation()
    features.outcomeReasonEnabled = false
    const stopped: EventResult = {
      result: 'NOU0',
      retirement: { cause: 'judgeStopped' },
      updatedAt: new Date('2026-09-26T09:00:00Z'),
      updatedBy: 'Sihteeri',
    }
    try {
      const { user } = await renderQualitativePage(i18n.language as Language, { 'run-1': stopped })
      await flushPromises()

      // Only the row that carries one is asked, and only so the secretary can take it away.
      expect(within(rowFor('Toinen')).queryByLabelText('results.interruption')).not.toBeInTheDocument()
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.interruption'))
      await user.click(screen.getByRole('option', { name: 'results.notInterrupted' }))
      await flushPromises()

      expect(within(rowFor('Ensimmainen')).queryByText('results.marks.interrupted')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
    } finally {
      features.outcomeReasonEnabled = true
    }
  })

  it('shows that the trial is linked to Kennelliitto, so the secretary can see which event they are scoring', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language)
    await flushPromises()

    // KOE-72 asks for this outright: entering a whole class against the wrong event is a silent and
    // expensive mistake. The mock event is linked (it has a kcGuid), so the header says so rather than
    // offering the lookup that stands in its place.
    expect(screen.getByText('event.kcGuidLinked')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'event.kcIdLookup' })).not.toBeInTheDocument()
  })

  describe('an event without a GUID', () => {
    const legacy = {
      ...eventWithStaticDates,
      kcEvent: {
        classes: ['AVO'],
        endDate: eventWithStaticDates.endDate,
        eventType: 'NOU',
        judge: 'Tuomari A',
        judgeId: 1000001,
        location: 'Vantaa',
        startDate: eventWithStaticDates.startDate,
      },
      kcGuid: undefined,
    }

    it('shows its old koetunnus and offers the lookup', async () => {
      await renderQualitativePage('fi', {}, legacy)
      await flushPromises()

      expect(screen.getByText('event.kcIdLegacy id')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'event.kcIdLookup' })).toBeInTheDocument()
    })

    it('links the trial found, and sends null for every kcEvent field it lacks, so the old judge is not left behind', async () => {
      vi.mocked(searchEventKcIdChoices).mockResolvedValueOnce({
        choices: [
          {
            classes: ['ALO'],
            endDate: eventWithStaticDates.endDate,
            eventType: 'NOU',
            kcGuid: 'guid-b',
            name: '',
            organizer: 'Järjestäjä',
            startDate: eventWithStaticDates.startDate,
          },
        ],
      })
      const { user } = await renderQualitativePage('fi', {}, legacy)
      await flushPromises()

      await user.click(screen.getByRole('button', { name: 'event.kcIdLookup' }))
      await flushPromises()

      expect(putEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          kcEvent: expect.objectContaining({ classes: ['ALO'], judge: null, judgeId: null, location: null }),
          kcGuid: 'guid-b',
        }),
        expect.anything()
      )
    })
  })

  // The secretary browsing in English reads the trial's English name where one is kept (KOE-1453).
  it('names the trial in Finnish in a Finnish view', async () => {
    await renderQualitativePage('fi', {}, { ...eventWithStaticDates, name: 'Kevätkoe', names: { en: 'Spring trial' } })
    await flushPromises()

    expect(screen.getByText(/test location Kevätkoe$/)).toBeInTheDocument()
  })

  it('leaves the name out of the heading of a trial that has none', async () => {
    await renderQualitativePage('fi', {}, { ...eventWithStaticDates, name: '' })
    await flushPromises()

    expect(screen.getByText(/test location$/)).toBeInTheDocument()
  })

  describeInLanguage('en', () => {
    it.each([
      [
        'its English name',
        { ...eventWithStaticDates, name: 'Kevätkoe', names: { en: 'Spring trial' } },
        'Spring trial',
      ],
      ['its Finnish name when it has no English one', { ...eventWithStaticDates, name: 'Kevätkoe' }, 'Kevätkoe'],
    ])('names the trial by %s', async (_case, event, expected) => {
      await renderQualitativePage('en', {}, event)
      await flushPromises()

      expect(screen.getByText(new RegExp(`test location ${expected}$`))).toBeInTheDocument()
    })
  })

  it('lists the dogs that ran, one row each, with a slot for every task in the round', async () => {
    const { i18n } = useTranslation()
    await renderScoringPage(i18n.language as Language)
    await flushPromises()

    expect(screen.getByText('Ensimmainen')).toBeInTheDocument()
    expect(screen.getByText('Toinen')).toBeInTheDocument()
    // Post 2 splits its 20 points in two, so a two-post course is three scored slots, not two.
    expect(screen.getAllByText(/results\.column\.task/)).toHaveLength(3)
  })

  it('leaves out a reserve who never ran', async () => {
    const { i18n } = useTranslation()
    await renderScoringPage(i18n.language as Language)
    await flushPromises()

    // The dog is entered and not cancelled, which is why filtering on cancellation alone let it
    // through: there is simply no round to record for it.
    expect(screen.queryByText('Varalla')).not.toBeInTheDocument()
  })

  it('shows the class tabs of the classes that have dogs', async () => {
    const { i18n } = useTranslation()
    await renderScoringPage(i18n.language as Language)
    await flushPromises()

    expect(screen.getByRole('tab', { name: 'ALO' })).toBeInTheDocument()
    // AVO is on the event but nobody ran it, so there is nothing to score under it.
    expect(screen.queryByRole('tab', { name: 'AVO' })).not.toBeInTheDocument()
  })

  it('narrows to one post, and offers that post its own view', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    // The whole round is three slots; post 2 alone is the two it splits into.
    expect(screen.getAllByText(/results\.column\.task/)).toHaveLength(3)
    expect(screen.queryByRole('link', { name: 'results.openLiveEntry' })).not.toBeInTheDocument()

    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name: 'event.station 2' }))
    await flushPromises()

    expect(screen.getAllByText(/results\.column\.task/)).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'results.openLiveEntry' })).toBeInTheDocument()
  })

  it("offers only the day's own posts to narrow to (KOE-1665)", async () => {
    const { i18n } = useTranslation()
    const nextDay = { date: '2021-02-11' as const, id: 'post-next', number: 1 }
    const { user } = await renderScoringPage(i18n.language as Language, registrationsToEventWithStations, {
      ...eventWithStations,
      stations: [...(eventWithStations.stations ?? []), nextDay],
    })
    await flushPromises()

    await user.click(screen.getByLabelText('results.scope'))

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'results.scopeAll',
      'event.station 1',
      'event.station 2',
    ])
  })

  it('falls back to the whole round on a day without the post picked, and keeps it for its own day (KOE-1665)', async () => {
    const { i18n } = useTranslation()
    const nextDay = '2021-02-11' as const
    const [first, second] = registrationsToEventWithStations
    const twoDays: ConfirmedEvent = {
      ...eventWithStations,
      classes: [...eventWithStations.classes, { class: 'ALO', date: nextDay }],
      endDate: nextDay,
      stations: [...(eventWithStations.stations ?? []), { date: nextDay, id: 'post-next', number: 1 }],
    }
    const dogs = [first, { ...second, group: { date: nextDay, key: 'ALO-AP', number: 2, time: 'ap' as const } }]
    const { user } = await renderScoringPage(i18n.language as Language, dogs, twoDays)
    await flushPromises()

    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name: 'event.station 2' }))
    await flushPromises()
    // Post 2 alone: its two parts.
    expect(screen.getAllByRole('columnheader', { name: /results\.column\.task/ })).toHaveLength(2)

    const [, dayTwo] = screen.getAllByRole('button', { name: /dateFormat\.wdshort/ })
    await user.click(dayTwo)
    await flushPromises()
    // Day 2 has one post of its own, and the round is all of it.
    expect(screen.getByText('Toinen')).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader', { name: /results\.column\.task/ })).toHaveLength(1)

    await user.click(screen.getAllByRole('button', { name: /dateFormat\.wdshort/ })[0])
    await flushPromises()
    expect(screen.getAllByRole('columnheader', { name: /results\.column\.task/ })).toHaveLength(2)
  })

  it("lists in a post's own view only the dogs whose group comes to it (KOE-1665)", async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language, registrationsToEventWithStations, {
      ...eventWithStations,
      rotations: [
        { class: 'ALO', exercises: [{ stationId: 'post-1' }, { stationId: 'post-2' }], firstNumber: 1, lastNumber: 1 },
        { class: 'ALO', exercises: [{ stationId: 'post-1' }], firstNumber: 2, lastNumber: 9 },
      ],
    })
    await flushPromises()
    expect(screen.getByText('Toinen')).toBeInTheDocument()

    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name: 'event.station 2' }))
    await flushPromises()

    expect(screen.getByText('Ensimmainen')).toBeInTheDocument()
    expect(screen.queryByText('Toinen')).not.toBeInTheDocument()
  })

  it("shows each awarded dog's rank in the whole round, and none in a post's own view", async () => {
    const { i18n } = useTranslation()
    const at = new Date('2021-02-10T10:00:00Z')
    const stored = (points: number, result: string): EventResult => ({
      maxPoints: 40,
      points,
      result,
      updatedAt: at,
      updatedBy: 'Rasti 1',
    })
    const registrations = registrationsToEventWithStations.map((reg) => {
      if (reg.id === 'run-1') return { ...reg, eventResult: stored(40, 'ALO1') }
      if (reg.id === 'run-2') return { ...reg, eventResult: stored(25, 'ALO3') }
      return reg
    })
    const { user } = await renderScoringPage(i18n.language as Language, registrations)
    await flushPromises()

    expect(screen.getAllByText(/results\.placement/)).toHaveLength(2)

    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name: 'event.station 2' }))
    await flushPromises()

    expect(screen.queryByText(/results\.placement/)).not.toBeInTheDocument()
  })

  it('states a lone post judge rather than offering a choice', async () => {
    const { i18n } = useTranslation()
    await renderScoringPage(i18n.language as Language)
    await flushPromises()

    // Post 1 names one judge, so there is nothing to choose; post 2 names none and falls back to the
    // class's, which is the same single judge.
    expect(screen.getAllByText('Tuomari 2').length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('results.judge')).not.toBeInTheDocument()
  })

  it('derives the prize from what is on screen as it is typed', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    const row = rowFor('Ensimmainen')
    const [first, second, third] = within(row).getAllByRole('textbox')

    // The entry is debounced, so each score has to land before focus moves on — otherwise the blur
    // rewrites the field from a value the parent has not been told about yet.
    await score(user, first, '18')
    await score(user, second, '9')
    await score(user, third, '9')

    // 36 of 40 is 90 %, over the 80 % first-prize threshold, and the class prefixes the code.
    expect(screen.getByText('ALO1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
  })

  // 'failedRetrieve' and 'physicalContact' are §5.3.4's own (KOE-1678).
  it.each(['failedRetrieve', 'physicalContact', 'eyeWipe'])(
    'offers a reason for a task that scored nothing, and an empty reason is no error (%s)',
    async (code) => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      expect(screen.queryByLabelText('results.zeroFault')).not.toBeInTheDocument()

      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '0')

      // The reason is optional (KOE-1709): a zero saves without one, so the empty select looks like any
      // other empty field.
      const fault = within(rowFor('Ensimmainen')).getByLabelText('results.zeroFault')
      expect(fault).toBeInTheDocument()
      expect(fault.closest('.MuiFormControl-root')?.querySelector('.Mui-error')).toBeNull()

      await user.click(fault)
      await user.click(screen.getByRole('option', { name: `results.zeroFaults.${code}` }))
      await flushPromises()

      const chosen = within(rowFor('Ensimmainen')).getByLabelText('results.zeroFault')
      expect(chosen).toHaveTextContent(`results.zeroFaults.${code}`)
      expect(chosen.closest('.MuiFormControl-root')?.querySelector('.Mui-error')).toBeNull()
    }
  )

  it('clears a chosen reason with "not known", leaving the zero in place (KOE-1709)', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    const row = () => within(rowFor('Ensimmainen'))
    await score(user, row().getAllByRole('textbox')[0], '0')

    await user.click(row().getByLabelText('results.zeroFault'))
    await user.click(screen.getByRole('option', { name: 'results.zeroFaults.eyeWipe' }))
    await flushPromises()
    expect(row().getByLabelText('results.zeroFault')).toHaveTextContent('results.zeroFaults.eyeWipe')

    await user.click(row().getByLabelText('results.zeroFault'))
    // "Not known" is the empty option, first in the menu, and no stored code stands behind it.
    const [first] = screen.getAllByRole('option')
    expect(first).toHaveAccessibleName('results.zeroFaultUnknown')
    expect(screen.queryByRole('option', { name: 'results.zeroFaults.unknown' })).not.toBeInTheDocument()
    await user.click(first)
    await flushPromises()

    expect(row().getByLabelText('results.zeroFault')).not.toHaveTextContent('results.zeroFault')
    expect(row().getAllByRole('textbox')[0]).toHaveValue('0')

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    const [saved] = submissions?.[0].eventResult.tasks ?? []
    expect(saved).toMatchObject({ exercise: 1, points: 0 })
    expect(saved.zeroFault).toBeUndefined()
  })

  it('voids the round on an eliminating fault and asks where it happened', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    expect(screen.queryByLabelText('results.outcomeAt')).not.toBeInTheDocument()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.eliminatingFaults.hardMouth' }))
    await flushPromises()

    // An elimination is a nought (§5.4.1, KOE-1678), and which post threw the dog out is worth keeping
    // rather than losing.
    expect(screen.getByText('ALO0')).toBeInTheDocument()
    expect(within(rowFor('Ensimmainen')).getByLabelText('results.outcomeAt')).toBeInTheDocument()
  })

  it('keeps which visit to a post an elimination happened at (KOE-1665)', async () => {
    const { i18n } = useTranslation()
    // The first dog's group comes to post 1 twice; the elimination is at the first visit.
    const { user } = await renderScoringPage(i18n.language as Language, registrationsToEventWithStations, {
      ...eventWithStations,
      rotations: [
        {
          class: 'ALO',
          exercises: [{ stationId: 'post-1' }, { stationId: 'post-2' }, { stationId: 'post-1' }],
          firstNumber: 1,
          lastNumber: 9,
        },
      ],
    })
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.eliminatingFaults.hardMouth' }))
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcomeAt'))
    const [first] = screen.getAllByRole('option', { name: /^results\.outcomeAtExercise/ })
    const label = first.textContent ?? ''
    await user.click(first)
    await flushPromises()

    // Stored by its exercise, it reads back as the first visit, not the last one to the post.
    expect(within(rowFor('Ensimmainen')).getByLabelText('results.outcomeAt')).toHaveTextContent(label)

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(putEventResults).toHaveBeenCalledWith(
      expect.any(String),
      [
        expect.objectContaining({
          eventResult: expect.objectContaining({
            elimination: { exercise: 1, fault: 'hardMouth' },
          }),
          id: 'run-1',
        }),
      ],
      expect.any(String)
    )
  })

  it('asks of a handler withdrawal only whether a prize was still in reach', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.retirement.injury' }))
    await flushPromises()

    // An injured dog always takes the dash, so §5.4.1's question is not asked of it.
    expect(screen.queryByLabelText('results.couldStillHavePlaced')).not.toBeInTheDocument()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.retirement.handlerChoice' }))
    await flushPromises()

    expect(screen.getByLabelText('results.couldStillHavePlaced')).toBeInTheDocument()
  })

  it('sends an illness picked from the menu as its own cause, with the exercise it happened at (KOE-1669)', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '12')
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.retirement.illness' }))
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcomeAt'))
    // The places are the exercises of the dog's running order, the first at post 1.
    await user.click(screen.getAllByRole('option', { name: /^results\.outcomeAtExercise/ })[0])
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(putEventResults).toHaveBeenCalledWith(
      expect.any(String),
      [
        expect.objectContaining({
          eventResult: expect.objectContaining({ retirement: { cause: 'illness', exercise: 1 } }),
          id: 'run-1',
        }),
      ],
      expect.any(String)
    )
  })

  describe("an outcome at an exercise a change of the posts took out of the dog's round (KOE-1708)", () => {
    const onlyPost1: ConfirmedEvent = { ...eventWithStations, stations: eventWithStations.stations?.slice(0, 1) }
    const outcomeOfLastSave = () => {
      const { elimination, retirement } = vi.mocked(putEventResults).mock.lastCall?.[1][0].eventResult ?? {}
      return { elimination, retirement }
    }

    it.each([
      ['results.retirement.illness', { elimination: undefined, retirement: { cause: 'illness' } }],
      ['results.eliminatingFaults.hardMouth', { elimination: { fault: 'hardMouth' }, retirement: undefined }],
    ])('saves %s picked before the change without a place, as the row then shows it', async (option, outcome) => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
      await user.click(screen.getByRole('option', { name: option }))
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcomeAt'))
      await user.click(screen.getAllByRole('option', { name: /^results\.outcomeAtExercise/ })[1])
      await flushPromises()

      // Post 2 is taken away elsewhere, and the socket brings the change here with the edit unsaved.
      await act(async () => {
        await scoringStore?.set(adminEventsAtom, [onlyPost1])
      })
      await flushPromises()
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()

      expect(outcomeOfLastSave()).toEqual(outcome)
    })

    it('sends a stored one back as it is, since the server takes only an unchanged one', async () => {
      const { i18n } = useTranslation()
      const retirement = { cause: 'injury' as const, exercise: 2 }
      const updatedAt = new Date('2021-02-10T10:00:00Z')
      const { user } = await renderScoringPage(
        i18n.language as Language,
        registrationsToEventWithStations.map((reg) =>
          reg.id === 'run-1'
            ? { ...reg, eventResult: { retirement, tasks: [], updatedAt, updatedBy: 'Sihteeri' } }
            : reg
        ),
        onlyPost1
      )
      await flushPromises()

      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '12')
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()

      expect(outcomeOfLastSave().retirement).toEqual(retirement)
    })
  })

  it('sends only the dogs that were actually scored', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    // The other dog was left untouched, and an empty row is not a result worth writing.
    expect(putEventResults).toHaveBeenCalledOnce()
    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions).toHaveLength(1)
    expect(submissions?.[0]).toMatchObject({ id: 'run-1' })
  })

  it("shows another post's stored scores and carries them along, so a correction does not erase them", async () => {
    const { i18n } = useTranslation()
    const storedAt = new Date('2021-02-13T10:00:00Z')
    const registrations = registrationsToEventWithStations.map((reg) =>
      reg.id === 'run-1'
        ? {
            ...reg,
            eventResult: {
              tasks: [{ exercise: 1, part: 0, points: 17, updatedAt: storedAt, updatedBy: 'Rasti 1' }],
              updatedAt: storedAt,
              updatedBy: 'Rasti 1',
            },
          }
        : reg
    )
    const { user } = await renderScoringPage(i18n.language as Language, registrations)
    await flushPromises()

    // The stored score seeds the row rather than leaving it blank: the whole-round save replaces the
    // task array, so a row starting blank would erase post-1's work the moment post-2 was entered.
    const inputs = within(rowFor('Ensimmainen')).getAllByRole('textbox')
    expect(inputs[0]).toHaveValue('17')

    await score(user, inputs[1], '8')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0].eventResult.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ exercise: 1, points: 17 }),
        expect.objectContaining({ exercise: 2, part: 0, points: 8 }),
      ])
    )
  })

  describe('what another writer saved during an edit (KOE-1701)', () => {
    const atStart = new Date('2021-02-10T10:00:00Z')
    const later = new Date('2021-02-10T10:05:00Z')
    const task = (exercise: number, points: number, updatedAt: Date, updatedBy = 'Suorituspaikka 1') => ({
      exercise,
      part: 0,
      points,
      updatedAt,
      updatedBy,
    })
    const withResult = (eventResult: EventResult): Registration[] =>
      registrationsToEventWithStations.map((reg) => (reg.id === 'run-1' ? { ...reg, eventResult } : reg))
    const stored: EventResult = { tasks: [task(1, 17, atStart)], updatedAt: atStart, updatedBy: 'Suorituspaikka 1' }
    const corrected: EventResult = { tasks: [task(1, 18, later)], updatedAt: later, updatedBy: 'Suorituspaikka 1' }
    const render = async (eventResult: EventResult = stored) => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language, withResult(eventResult))
      await flushPromises()
      return user
    }
    /** A result saved elsewhere, as the socket's patch puts it on the page. */
    const savedElsewhere = async (eventResult: EventResult) => {
      await act(() => scoringStore?.set(adminEventRegistrationsAtom(eventWithStations.id), withResult(eventResult)))
      await flushPromises()
    }
    const inputsOfDog = () => within(rowFor('Ensimmainen')).getAllByRole('textbox')
    const saveButton = () => screen.getByRole('button', { name: 'results.save' })
    const save = async (user: UserEvent) => {
      await user.click(saveButton())
      await flushPromises()
    }
    const pickScope = async (user: UserEvent, name: string) => {
      await user.click(screen.getByLabelText('results.scope'))
      await user.click(screen.getByRole('option', { name }))
      await flushPromises()
    }
    const retype = async (user: UserEvent, input: HTMLElement, points: string) => {
      await user.clear(input)
      await score(user, input, points)
    }
    /** What the last save said of the dog: its version, and the score it holds at an exercise. */
    const lastSubmission = () => vi.mocked(putEventResults).mock.lastCall?.[1][0]
    const lastPoints = (exercise: number) =>
      lastSubmission()?.eventResult.tasks?.find((item) => item.exercise === exercise)?.points

    it('keeps the score a post corrected at an exercise the secretary did not touch, on screen and in the save', async () => {
      const user = await render()

      await score(user, inputsOfDog()[1], '8')
      await savedElsewhere(corrected)

      // The open row shows what the secretary has; what is saved is the edit on what is stored now.
      expect(inputsOfDog()[0]).toHaveValue('17')

      const savedRound: EventResult = {
        tasks: [task(1, 18, later), task(2, 8, later, 'Sihteeri')],
        updatedAt: later,
        updatedBy: 'Sihteeri',
      }
      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: savedRound, id: 'run-1' }],
        unchanged: [],
      })
      await save(user)

      expect(lastPoints(1)).toBe(18)
      expect(lastPoints(2)).toBe(8)
      expect(lastSubmission()?.basedOn).toEqual(later)
      expect(inputsOfDog()[0]).toHaveValue('18')
      expect(inputsOfDog()[1]).toHaveValue('8')
    })

    it('keeps an outcome a post recorded during the edit', async () => {
      const user = await render()
      const retirement = { cause: 'injury' as const, exercise: 1 }

      await score(user, inputsOfDog()[1], '8')
      await savedElsewhere({ ...stored, retirement, updatedAt: later })
      await save(user)

      expect(lastSubmission()?.eventResult.retirement).toEqual(retirement)
      expect(lastSubmission()?.basedOn).toEqual(later)
    })

    describe('the outcome the row shows (KOE-1775)', () => {
      const retirement = { cause: 'injury' as const, exercise: 2 }
      const outcome = () => within(rowFor('Ensimmainen')).getByRole('combobox', { name: /^results\.outcome\b/ })

      it.each([
        ['the whole round', 'results.scopeAll'],
        ["a post's own view", 'event.station 1'],
      ])('is the one a post recorded during the edit, in %s', async (_name, scope) => {
        const user = await render()

        await pickScope(user, scope)
        await retype(user, inputsOfDog()[0], '19')
        await savedElsewhere({ ...stored, retirement, updatedAt: later })

        expect(outcome()).toHaveTextContent('results.retirement.injury')
        expect(inputsOfDog()[0]).toHaveValue('19')
      })

      it.each([
        ['the whole round', 'results.scopeAll'],
        ["a post's own view", 'event.station 1'],
      ])('is the one of the version let stand, with nothing from the socket, in %s', async (_name, scope) => {
        const user = await render()
        const beat = { ...stored, retirement, updatedAt: later }
        vi.mocked(putEventResults).mockRejectedValueOnce(
          new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
            conflicts: [{ id: 'run-1', stored: beat, submitted: stored }],
            error: 'resultConflict',
            saved: [],
            unchanged: [],
          })
        )

        await pickScope(user, scope)
        await user.click(outcome())
        await user.click(screen.getByRole('option', { name: 'results.retirement.illness' }))
        await flushPromises()
        await save(user)
        await user.click(await screen.findByRole('radio', { name: /results\.conflictStored/ }))
        await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
        await flushPromises()

        expect(outcome()).toHaveTextContent('results.retirement.injury')
        expect(saveButton()).toBeDisabled()
      })

      // A post's save states a touched outcome; the whole round is saved by its version, so one changed back is no change.
      it.each([
        ['the stored one in the whole round', 'results.scopeAll', retirement],
        ["the secretary's own in a post's own view", 'event.station 1', undefined],
      ])('once changed and changed back is %s, and is saved so', async (_name, scope, expected) => {
        const user = await render()

        await pickScope(user, scope)
        await retype(user, inputsOfDog()[0], '19')
        for (const name of ['results.retirement.illness', 'results.outcomeNone']) {
          await user.click(outcome())
          await user.click(screen.getByRole('option', { name }))
          await flushPromises()
        }
        await savedElsewhere({ ...stored, retirement, updatedAt: later })
        expect(outcome().textContent?.includes('results.retirement.injury')).toBe(expected !== undefined)
        await save(user)

        expect(lastSubmission()?.eventResult.retirement).toEqual(expected)
      })

      it('stays the stored one as the secretary types on, and is saved so', async () => {
        const user = await render()

        await retype(user, inputsOfDog()[0], '19')
        await savedElsewhere({ ...stored, retirement, updatedAt: later })
        await score(user, inputsOfDog()[1], '8')
        expect(outcome()).toHaveTextContent('results.retirement.injury')

        // Taken back by the other writer, it goes from the row too: typing on did not make it the secretary's.
        await savedElsewhere({ ...stored, updatedAt: later })
        expect(outcome()).not.toHaveTextContent('results.retirement.injury')
        await save(user)

        expect(lastSubmission()?.eventResult.retirement).toBeUndefined()
        expect(lastPoints(2)).toBe(8)
      })

      it.each([
        ['the whole round', 'results.scopeAll'],
        ["a post's own view", 'event.station 1'],
      ])('can be cleared once it has come from another writer, in %s', async (_name, scope) => {
        const user = await render()

        await pickScope(user, scope)
        await retype(user, inputsOfDog()[0], '19')
        await savedElsewhere({ ...stored, retirement, updatedAt: later })
        await user.click(outcome())
        await user.click(screen.getByRole('option', { name: 'results.outcomeNone' }))
        await flushPromises()
        expect(outcome()).not.toHaveTextContent('results.retirement.injury')
        await save(user)

        expect(lastSubmission()?.eventResult.retirement).toBeUndefined()
        expect(lastSubmission()?.basedOn).toEqual(scope === 'results.scopeAll' ? later : atStart)
        expect(lastSubmission()?.outcomeBasedOn).toEqual(scope === 'results.scopeAll' ? undefined : { retirement })
      })

      it('is the first result of a dog that had none, and asks nothing of its own', async () => {
        const { i18n } = useTranslation()
        vi.mocked(putEventResults).mockClear()
        const { user } = await renderScoringPage(i18n.language as Language)
        await flushPromises()

        await score(user, inputsOfDog()[1], '8')
        await savedElsewhere({ retirement, updatedAt: later, updatedBy: 'Suorituspaikka 1' })
        expect(outcome()).toHaveTextContent('results.retirement.injury')
        await score(user, inputsOfDog()[2], '7')
        await save(user)

        expect(lastSubmission()?.eventResult.retirement).toEqual(retirement)
        expect(lastSubmission()?.basedOn).toEqual(later)
      })

      it("can be cleared once the secretary's own save, whose answer was lost, has reached the page", async () => {
        expectConsoleOutput(/reportError .*connection lost/)
        const user = await render()
        vi.mocked(putEventResults).mockRejectedValueOnce(new Error('connection lost'))
        await user.click(outcome())
        await user.click(screen.getByRole('option', { name: 'results.retirement.injury' }))
        await flushPromises()
        await save(user)
        const own = vi.mocked(putEventResults).mock.lastCall?.[1][0].eventResult.retirement
        await savedElsewhere({ ...stored, retirement: own, updatedAt: later })

        await score(user, inputsOfDog()[1], '8')
        await user.click(outcome())
        await user.click(screen.getByRole('option', { name: 'results.outcomeNone' }))
        await flushPromises()
        expect(outcome()).not.toHaveTextContent('results.retirement.injury')
        await save(user)

        expect(lastSubmission()?.eventResult.retirement).toBeUndefined()
        expect(lastSubmission()?.basedOn).toEqual(later)
      })

      it("is the secretary's own where the secretary changed it", async () => {
        const user = await render()

        await user.click(outcome())
        await user.click(screen.getByRole('option', { name: 'results.retirement.illness' }))
        await flushPromises()
        await savedElsewhere({ ...stored, retirement, updatedAt: later })

        expect(outcome()).toHaveTextContent('results.retirement.illness')
        await save(user)
        expect(lastSubmission()?.basedOn).toEqual(atStart)
      })
    })

    it('sends the version the edit started from when the secretary and a post changed the same score, so the server asks', async () => {
      const user = await render()

      await retype(user, inputsOfDog()[0], '19')
      await savedElsewhere(corrected)

      expect(inputsOfDog()[0]).toHaveValue('19')

      await save(user)

      expect(lastPoints(1)).toBe(19)
      expect(lastSubmission()?.basedOn).toEqual(atStart)
    })

    it('sends no version when a post saved the first score of a dog with nothing stored, so the server asks', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await score(user, inputsOfDog()[0], '19')
      await savedElsewhere(corrected)
      await save(user)

      expect(lastPoints(1)).toBe(19)
      expect(lastSubmission()?.basedOn).toBeUndefined()
    })

    it('sends the fresh version when the two arrived at the same score', async () => {
      const user = await render()

      await retype(user, inputsOfDog()[0], '18')
      // A score's judge is part of what it says, and the post's judge stands for both.
      await savedElsewhere({ ...corrected, tasks: [{ ...task(1, 18, later), judge: eventWithStations.judges[0] }] })
      await save(user)

      expect(lastSubmission()?.basedOn).toEqual(later)
    })

    it("resends 'mine' based on the version that beat it, what the secretary did not touch taken from that version", async () => {
      const user = await render()
      const beat = {
        tasks: [
          { ...task(1, 18, later), updatedAt: later.toISOString() },
          { ...task(2, 6, later, 'Suorituspaikka 2'), updatedAt: later.toISOString() },
        ],
        updatedAt: later.toISOString(),
        updatedBy: 'Suorituspaikka 2',
      }
      await retype(user, inputsOfDog()[0], '19')
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
          conflicts: [{ id: 'run-1', stored: beat, submitted: beat }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      )

      await save(user)
      await user.click(await screen.findByRole('radio', { name: /results\.conflictMine/ }))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(lastPoints(1)).toBe(19)
      expect(lastPoints(2)).toBe(6)
      expect(new Date(lastSubmission()?.basedOn ?? 0)).toEqual(later)
    })

    it("sends the post's version at the start in a post's own view, when the post changed the score the secretary did", async () => {
      const user = await render()

      await pickScope(user, 'event.station 1')
      await retype(user, inputsOfDog()[0], '19')
      await savedElsewhere(corrected)
      await save(user)

      expect(lastPoints(1)).toBe(19)
      expect(lastSubmission()?.stationId).toBe('post-1')
      expect(lastSubmission()?.basedOn).toEqual(atStart)
    })

    describe("the outcome in a post's own view (KOE-1491)", () => {
      const injured = { retirement: { cause: 'injury' as const, exercise: 2 } }
      const chooseOutcome = async (user: UserEvent, name: string) => {
        await user.click(within(rowFor('Ensimmainen')).getByRole('combobox', { name: /^results\.outcome\b/ }))
        await user.click(screen.getByRole('option', { name }))
        await flushPromises()
      }
      const clearOutcome = (user: UserEvent) => chooseOutcome(user, 'results.outcomeNone')

      /** Saves, and has the server answer with what is then stored for the dog. */
      const saveAndStore = async (user: UserEvent, eventResult: EventResult) => {
        vi.mocked(putEventResults).mockResolvedValueOnce({
          conflicts: [],
          saved: [{ eventResult, id: 'run-1' }],
          unchanged: [],
        })
        await save(user)
      }

      const expectCleared = (outcomeBasedOn: object) => {
        expect(lastSubmission()?.outcomeBasedOn).toEqual(outcomeBasedOn)
        expect(lastSubmission()?.eventResult).toEqual({ tasks: expect.any(Array) })
      }

      it('is left out of a save where the secretary did not change it, so one saved meanwhile stays', async () => {
        const user = await render({ ...stored, ...injured })

        await pickScope(user, 'event.station 1')
        await retype(user, inputsOfDog()[0], '19')
        await save(user)

        expect(lastSubmission()?.eventResult).toEqual({ tasks: [expect.objectContaining({ exercise: 1, points: 19 })] })
      })

      it('goes as cleared, with the one it was cleared from, where the secretary cleared it', async () => {
        const user = await render({ ...stored, ...injured })

        await pickScope(user, 'event.station 1')
        await clearOutcome(user)
        await save(user)

        expectCleared(injured)
      })

      const expectLeftOut = (points: number) => {
        expect(lastSubmission()?.eventResult).toEqual({ tasks: [expect.objectContaining({ exercise: 1, points })] })
        expect(lastSubmission()).not.toHaveProperty('outcomeBasedOn')
      }

      it.each([
        ['changed only a score', undefined, 19],
        ['changed only a score, before and after it', '18', 18],
      ])('is left out where another post has recorded one since and the secretary %s', async (_name, after, saved) => {
        const user = await render()

        await pickScope(user, 'event.station 1')
        await retype(user, inputsOfDog()[0], '19')
        await savedElsewhere({ ...stored, ...injured, updatedAt: later })
        if (after) await retype(user, inputsOfDog()[0], after)
        await save(user)

        expectLeftOut(saved)
      })

      it('is left out of the next save once a save has stored it', async () => {
        const user = await render()

        await pickScope(user, 'event.station 1')
        await chooseOutcome(user, 'results.retirement.injury')
        await saveAndStore(user, { ...stored, ...injured, updatedAt: later })
        await retype(user, inputsOfDog()[0], '19')
        await save(user)

        expectLeftOut(19)
      })

      it('is left out once the change to it has been cancelled', async () => {
        const user = await render()

        await pickScope(user, 'event.station 1')
        await chooseOutcome(user, 'results.retirement.injury')
        await user.click(screen.getByRole('button', { name: 'cancel' }))
        await flushPromises()
        await retype(user, inputsOfDog()[0], '19')
        await save(user)

        expectLeftOut(19)
      })

      describe("while the dog's edit stays open for a score of another post", () => {
        const typedAtPost2 = async () => {
          const user = await render()
          await score(user, inputsOfDog()[1], '8')
          await pickScope(user, 'event.station 1')
          await chooseOutcome(user, 'results.retirement.injury')
          return user
        }
        const saveInjury = async () => {
          const user = await typedAtPost2()
          await saveAndStore(user, { ...stored, ...injured, updatedAt: later })
          expect(screen.getByText('results.heldScores')).toBeInTheDocument()
          return user
        }

        // Stated again it would go on the outcome before the secretary's own save, over what another writer made of it.
        it('is left out of the next save once a save has stored it', async () => {
          const user = await saveInjury()

          await retype(user, inputsOfDog()[0], '19')
          await save(user)

          expectLeftOut(19)
        })

        it('goes, changed again, with the one the save stored as what it was changed from', async () => {
          const user = await saveInjury()

          await clearOutcome(user)
          await save(user)

          expectCleared(injured)
        })

        it('stands with the held score in a save of the whole round', async () => {
          const user = await saveInjury()

          await pickScope(user, 'results.scopeAll')
          await save(user)

          expect(lastSubmission()?.eventResult.retirement).toEqual(injured.retirement)
          expect(lastPoints(2)).toBe(8)
          expect(lastSubmission()?.basedOn).toEqual(later)
        })

        it('is stated again where the save did not take it', async () => {
          expectConsoleOutput(/reportError .*connection lost/)
          const user = await typedAtPost2()
          vi.mocked(putEventResults).mockRejectedValueOnce(new Error('connection lost'))
          await save(user)

          await clearOutcome(user)
          await save(user)

          expectCleared({})
        })
      })

      it('names the one the edit started from, where another post has changed it since', async () => {
        const user = await render({ ...stored, ...injured })

        await pickScope(user, 'event.station 1')
        await clearOutcome(user)
        await savedElsewhere({ ...stored, retirement: { cause: 'illness', exercise: 2 }, updatedAt: later })
        await save(user)

        expectCleared(injured)
      })

      it("goes on the outcome that beat it where the secretary chooses 'mine'", async () => {
        const beat = { retirement: { cause: 'handlerChoice' as const, exercise: 2 } }
        const user = await render({ ...stored, ...injured })
        vi.mocked(putEventResults).mockRejectedValueOnce(
          new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
            conflicts: [{ id: 'run-1', stored: { ...stored, ...beat }, submitted: stored }],
            error: 'resultConflict',
            saved: [],
            unchanged: [],
          })
        )

        await pickScope(user, 'event.station 1')
        await clearOutcome(user)
        await save(user)
        expectCleared(injured)
        await user.click(await screen.findByRole('radio', { name: /results\.conflictMine/ }))
        await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
        await flushPromises()

        expectCleared(beat)
      })

      it.each([
        ['the whole round', 'results.scopeAll'],
        ["a post's own view", 'event.station 1'],
      ])(
        'takes one saved meanwhile in a whole-round save, when it was changed and changed back in %s',
        async (_name, scope) => {
          const user = await render()

          await pickScope(user, scope)
          await retype(user, inputsOfDog()[0], '19')
          await chooseOutcome(user, 'results.retirement.injury')
          await clearOutcome(user)
          await pickScope(user, 'results.scopeAll')
          await savedElsewhere({ ...stored, ...injured, updatedAt: later })
          await save(user)

          expect(lastSubmission()?.eventResult.retirement).toEqual(injured.retirement)
          expect(lastSubmission()?.basedOn).toEqual(later)
        }
      )

      it("is stated in a post's own view where it was changed in the whole round", async () => {
        const user = await render({ ...stored, ...injured })

        await clearOutcome(user)
        await pickScope(user, 'event.station 1')
        await save(user)

        expectCleared(injured)
      })

      describe('removed by another writer after the save of a post stored it, while a score of another post waits (KOE-1774)', () => {
        const injuredHere = { retirement: { cause: 'injury' as const, exercise: 1 } }
        const removed = new Date('2021-02-10T10:10:00Z')
        const saveThenRemovedElsewhere = async () => {
          const user = await render()
          await score(user, inputsOfDog()[1], '8')
          await pickScope(user, 'event.station 1')
          await chooseOutcome(user, 'results.retirement.injury')
          await saveAndStore(user, { ...stored, ...injuredHere, updatedAt: later })
          expect(screen.getByText('results.heldScores')).toBeInTheDocument()
          await savedElsewhere({ ...stored, updatedAt: removed })
          return user
        }

        it('stays removed when the whole round saves the score that waited', async () => {
          const user = await saveThenRemovedElsewhere()

          await pickScope(user, 'results.scopeAll')
          await save(user)

          expect(lastPoints(2)).toBe(8)
          expect(lastSubmission()?.eventResult.retirement).toBeUndefined()
        })

        it('stays removed when the post saves its next score', async () => {
          const user = await saveThenRemovedElsewhere()

          await retype(user, inputsOfDog()[0], '19')
          await save(user)

          expectLeftOut(19)
        })
      })

      describe('taken back after a save whose answer was lost', () => {
        const unscored: EventResult = { updatedAt: atStart, updatedBy: 'Sihteeri' }
        /** Post 1's view, where the secretary records an injury, with a score or alone, and the answer is lost. */
        const loseTheAnswer = async (points?: string) => {
          expectConsoleOutput(/reportError .*connection lost/)
          const user = await render(unscored)
          vi.mocked(putEventResults).mockRejectedValueOnce(new Error('connection lost'))
          await pickScope(user, 'event.station 1')
          if (points) await score(user, inputsOfDog()[0], points)
          await chooseOutcome(user, 'results.retirement.injury')
          await save(user)
          return user
        }

        it('goes as cleared, though the row says what it said at the start', async () => {
          const user = await loseTheAnswer('15')

          await clearOutcome(user)
          await save(user)

          expectCleared({})
        })

        it('goes as cleared with a score typed after the row was back as it started', async () => {
          const user = await loseTheAnswer()

          await clearOutcome(user)
          await score(user, inputsOfDog()[0], '15')
          await save(user)

          expectCleared({})
          expect(lastPoints(1)).toBe(15)
        })

        it('goes as cleared after another dog has been saved in between', async () => {
          const user = await loseTheAnswer()

          await clearOutcome(user)
          await score(user, within(rowFor('Toinen')).getAllByRole('textbox')[0], '12')
          await save(user)
          expect(lastSubmission()?.id).toBe('run-2')
          await score(user, inputsOfDog()[0], '15')
          await save(user)

          expect(lastSubmission()?.id).toBe('run-1')
          expectCleared({})
        })

        it('goes as cleared once the lost save has reached the page, too', async () => {
          const user = await loseTheAnswer('15')

          await clearOutcome(user)
          await savedElsewhere({ ...unscored, ...injured, tasks: [task(1, 15, later, 'Sihteeri')], updatedAt: later })
          await save(user)

          expectCleared({})
        })
      })
    })

    it("does not make a post's own view ask about a score of another post", async () => {
      const both = (points: number, at: Date): EventResult => ({
        tasks: [task(1, points, at), task(2, 8, atStart, 'Suorituspaikka 2')],
        updatedAt: at,
        updatedBy: 'Suorituspaikka 1',
      })
      const user = await render(both(17, atStart))

      await retype(user, inputsOfDog()[0], '19')
      await pickScope(user, 'event.station 2')
      await retype(user, inputsOfDog()[0], '7')
      await savedElsewhere(both(18, later))
      await save(user)

      expect(lastSubmission()?.stationId).toBe('post-2')
      expect(lastSubmission()?.basedOn).toEqual(atStart)
    })

    it('reads a row taken back to what is stored as clean, after a post has changed another score', async () => {
      const user = await render()

      await score(user, inputsOfDog()[1], '8')
      await savedElsewhere(corrected)
      await user.clear(inputsOfDog()[1])
      await flushPromises()

      expect(saveButton()).toBeDisabled()
    })

    it("holds nothing back of a score the secretary never touched, when a post changed it and another post's view saves", async () => {
      const both = (points: number, at: Date): EventResult => ({
        tasks: [task(1, points, at), task(2, 8, atStart, 'Suorituspaikka 2')],
        updatedAt: at,
        updatedBy: 'Suorituspaikka 1',
      })
      const user = await render(both(17, atStart))

      await pickScope(user, 'event.station 2')
      await retype(user, inputsOfDog()[0], '7')
      await savedElsewhere(both(18, later))
      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: { updatedAt: later, updatedBy: 'Sihteeri' }, id: 'run-1' }],
        unchanged: [],
      })
      await save(user)

      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(saveButton()).toBeDisabled()
    })

    describe('of a qualitative type, whose result is whole', () => {
      const decided = (result: string, updatedAt: Date): EventResult => ({ result, updatedAt, updatedBy: 'Tuomari' })
      const renderWhole = async (results: Record<string, EventResult> = {}) => {
        const { i18n } = useTranslation()
        const { user } = await renderQualitativePage(i18n.language as Language, results)
        await flushPromises()
        return user
      }
      const decidedElsewhere = async (eventResult: EventResult) => {
        await act(() =>
          qualitativeStore?.set(
            adminEventRegistrationsAtom('test1'),
            qualitativeRegistrations(eventWithStaticDates, { 'run-1': eventResult }, {})
          )
        )
        await flushPromises()
      }
      const pickResult = async (user: UserEvent, name: string) => {
        await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
        await user.click(screen.getByRole('option', { name }))
        await flushPromises()
      }

      it('sends the version the edit started from when another writer recorded another result', async () => {
        const user = await renderWhole()

        await pickResult(user, 'NOU1')
        await decidedElsewhere(decided('NOU0', later))
        await save(user)

        expect(lastSubmission()?.eventResult.resultCode).toBe('1')
        expect(lastSubmission()?.basedOn).toBeUndefined()
      })

      it('sends the fresh version when the other writer recorded the same result', async () => {
        const user = await renderWhole({ 'run-1': decided('NOU1', atStart) })

        await pickResult(user, 'NOU0')
        await decidedElsewhere({ ...decided('NOU0', later), judge: eventWithStaticDates.judges[0] })
        await save(user)

        expect(lastSubmission()?.basedOn).toEqual(later)
      })
    })
  })

  describe('while a save is under way', () => {
    const conflict = () =>
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [{ id: 'run-1', stored: { result: 'ALO2' }, submitted: { result: 'ALO1' } }],
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    const locked = () =>
      new APIError(new Response(null, { status: 423 }), {
        conflicts: [],
        error: 'resultsLocked',
        saved: [],
        unchanged: [],
      })
    const stored: EventResultsResponse = {
      conflicts: [],
      saved: [{ eventResult: { updatedAt: new Date('2021-02-10T12:00:00Z'), updatedBy: 'Sihteeri' }, id: 'run-1' }],
      unchanged: [],
    }
    const pendingSave = () => {
      const answer = Promise.withResolvers<EventResultsResponse>()
      vi.mocked(putEventResults).mockReturnValueOnce(answer.promise)
      return answer
    }
    const click = async (user: UserEvent, name: string) => {
      await user.click(screen.getByRole('button', { name }))
      await flushPromises()
    }
    /** Every control of the rows, and what chooses which rows show. Under a dialog they are hidden, not gone. */
    const controls = () => [
      ...screen
        .getAllByRole('row', { hidden: true })
        .slice(1)
        .flatMap((row) => [
          ...within(row).getAllByRole('textbox', { hidden: true }),
          ...within(row).getAllByRole('combobox', { hidden: true }),
        ]),
      screen.getByLabelText('results.scope'),
      ...screen.getAllByRole('tab', { hidden: true }),
      ...screen.getAllByRole('button', { hidden: true, name: /dateFormat\.wdshort/ }),
    ]
    const isDisabled = (control: HTMLElement) =>
      control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true'
    const expectControls = (disabled: boolean) => {
      expect(controls().length).toBeGreaterThan(6)
      expect(controls().map(isDisabled)).toEqual(controls().map(() => disabled))
    }
    const startSave = async () => {
      const twoDays: ConfirmedEvent = {
        ...eventWithStations,
        classes: [...eventWithStations.classes, { class: 'ALO', date: SECOND_DAY }],
        endDate: SECOND_DAY,
      }
      const [first, second, ...others] = registrationsToEventWithStations
      const { user } = await renderScoringPage('fi', [first, onSecondDay(second), ...others], twoDays)
      await flushPromises()
      expectControls(false)
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '17')
      const answer = pendingSave()
      await click(user, 'results.save')
      expectControls(true)
      expect(screen.getByRole('button', { name: 'cancel' })).toBeDisabled()
      return { answer, user }
    }
    const settle = async (end: () => void) => {
      await act(async () => end())
      await flushPromises()
    }

    it('takes no entry until the answer has come, and then does', async () => {
      const { answer } = await startSave()

      await settle(() => answer.resolve(stored))

      expectControls(false)
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
      // Nothing is left to save, so the button cannot hold the focus of a keyboard user.
      expect(document.activeElement).toContainElement(rowFor('Ensimmainen'))
    })

    it('takes entries again after a lost connection, and the save can be tried again', async () => {
      const { answer, user } = await startSave()

      expectConsoleOutput(/reportError .*Failed to fetch/)
      await settle(() => answer.reject(new TypeError('Failed to fetch')))

      expectControls(false)
      expect(screen.getByRole('button', { name: 'results.save' })).toHaveFocus()
      expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]).toHaveValue('17')

      await click(user, 'results.save')
      expect(putEventResults).toHaveBeenCalledTimes(2)
      expectControls(false)
    })

    describe('the focus after a save that can be tried again', () => {
      const region = () => rowFor('Ensimmainen').closest<HTMLElement>('[tabindex]')
      const lose = async (answer: PromiseWithResolvers<EventResultsResponse>) => {
        expectConsoleOutput(/reportError .*Failed to fetch/)
        await settle(() => answer.reject(new TypeError('Failed to fetch')))
      }

      it('goes to the save button when it was left nowhere', async () => {
        const { answer } = await startSave()
        // A browser drops the focus of a button that is disabled; jsdom leaves it there and will not blur it.
        act(() => {
          region()?.focus()
          region()?.blur()
        })
        expect(document.body).toHaveFocus()

        await lose(answer)

        expect(screen.getByRole('button', { name: 'results.save' })).toHaveFocus()
      })

      it('stays where it was moved to during the save: the results can be scrolled by keyboard', async () => {
        const { answer } = await startSave()
        expect(region()).toHaveAttribute('tabindex', '0')
        act(() => region()?.focus())

        await lose(answer)

        expect(region()).toHaveFocus()
      })
    })

    it('takes entries again after a save refused as locked, where the trial turns out open', async () => {
      const { answer } = await startSave()

      await settle(() => answer.reject(locked()))

      expectControls(false)
    })

    it('takes entries again once a conflict is asked about, and after the dialog is closed', async () => {
      const { answer, user } = await startSave()

      await settle(() => answer.reject(conflict()))
      expectControls(false)
      expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)

      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'cancel' }))
      await flushPromises()
      expectControls(false)
    })

    it.each([
      ['a success', (answer: PromiseWithResolvers<EventResultsResponse>) => answer.resolve(stored), false],
      ['another conflict', (answer: PromiseWithResolvers<EventResultsResponse>) => answer.reject(conflict()), true],
    ])('takes no entry while a conflict is being resolved, and then does after %s', async (_name, end, asked) => {
      const { answer, user } = await startSave()
      await settle(() => answer.reject(conflict()))
      await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
      const resolved = pendingSave()

      await click(user, 'results.conflictResolve')
      expectControls(true)

      await settle(() => end(resolved))
      expectControls(false)
      expect(screen.queryAllByRole('radio')).toHaveLength(asked ? 2 : 0)
    })

    it('takes no second save while a conflict is being resolved, also once its dialog is closed', async () => {
      const { answer, user } = await startSave()
      await settle(() => answer.reject(conflict()))
      await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
      const resolved = pendingSave()
      await click(user, 'results.conflictResolve')

      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'cancel' }))
      await flushPromises()
      expect(screen.getByRole('button', { hidden: true, name: 'results.save' })).toBeDisabled()

      await settle(() => resolved.resolve(stored))
      expectControls(false)
    })
  })

  describe('a score the post on view cannot save (KOE-1696)', () => {
    const pickScope = async (user: UserEvent, name: string) => {
      await user.click(screen.getByLabelText('results.scope'))
      await user.click(screen.getByRole('option', { name }))
      await flushPromises()
    }

    it('keeps a score typed at another post, says so, and saves it in the whole-round view', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await pickScope(user, 'event.station 1')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '17')
      await pickScope(user, 'event.station 2')
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()

      // The post on view may not write exercise 1, so nothing of it goes out and nothing says it was stored.
      const [, scopedSave] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(scopedSave).toEqual([
        expect.objectContaining({
          eventResult: expect.objectContaining({ tasks: [] }),
          id: 'run-1',
          stationId: 'post-2',
        }),
      ])
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(screen.queryByText('results.alreadySaved')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()

      // Back in the whole round the score is on its row, and goes out with the next save.
      await pickScope(user, 'results.scopeAll')
      expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]).toHaveValue('17')
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()

      const [, wholeSave] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(wholeSave).toEqual([
        expect.objectContaining({
          eventResult: expect.objectContaining({
            tasks: [expect.objectContaining({ exercise: 1, part: 0, points: 17 })],
          }),
          id: 'run-1',
        }),
      ])
      expect(wholeSave?.[0]).not.toHaveProperty('stationId')
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    /** Types a score for each of the dogs at post 1, then moves to post 2, where they cannot be saved. */
    const typedAtPost1 = async (user: UserEvent, ...dogs: string[]) => {
      await pickScope(user, 'event.station 1')
      for (const dog of dogs) await score(user, within(rowFor(dog)).getAllByRole('textbox')[0], '17')
      await pickScope(user, 'event.station 2')
    }

    const save = async (user: UserEvent) => {
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()
    }

    /** What the whole round shows at exercise 1 of a dog. */
    const inWholeRound = async (user: UserEvent, dog: string) => {
      await pickScope(user, 'results.scopeAll')
      return within(rowFor(dog)).getAllByRole('textbox')[0]
    }

    /** The server's answer when a dog's part of the save was stored already. */
    const foundStored = (id: string): EventResultsResponse => ({
      conflicts: [],
      saved: [],
      unchanged: [{ eventResult: { updatedAt: new Date('2021-02-10T12:00:00Z'), updatedBy: 'Sihteeri' }, id }],
    })

    const conflictOn = (id: string, saved: string[] = []) =>
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [{ id, stored: { result: 'ALO2' }, submitted: { result: 'ALO1' } }],
        error: 'resultConflict',
        saved: saved.map((item) => ({ eventResult: {}, id: item })),
        unchanged: [],
      })

    it('keeps a score whose exercise moved to another post while it was being entered', async () => {
      const { i18n } = useTranslation()
      const withPosts = (first: number, second: number): ConfirmedEvent => ({
        ...eventWithStations,
        stations: [
          { date: RESULTS_EVENT_DAY, id: 'post-1', number: first, tasks: 1 },
          { date: RESULTS_EVENT_DAY, id: 'post-2', number: second, tasks: 1 },
        ],
      })
      const { user } = await renderScoringPage(
        i18n.language as Language,
        registrationsToEventWithStations,
        withPosts(1, 2)
      )
      await flushPromises()

      await pickScope(user, 'event.station 1')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '17')

      // The running order changes elsewhere, and the socket brings it here: exercise 1 is post 2's now.
      await act(async () => {
        await scoringStore?.set(adminEventsAtom, [withPosts(2, 1)])
      })
      await flushPromises()
      await save(user)

      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions).toEqual([
        expect.objectContaining({
          eventResult: expect.objectContaining({ tasks: [] }),
          id: 'run-1',
          stationId: 'post-1',
        }),
      ])
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
    })

    it('still holds a score after a reconnect read the list again (KOE-1698)', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations.map((row) => ({ ...row })))
      await act(async () => {
        await scoringStore?.set(adminEventRegistrationsReloadAtom, eventWithStations.id)
      })
      await flushPromises()
      await save(user)

      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(await inWholeRound(user, 'Ensimmainen')).toHaveValue('17')
    })

    it('holds nothing for a dog that has left the list by the time the save is answered', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await act(async () => {
        await scoringStore?.set(
          adminEventRegistrationsAtom(eventWithStations.id),
          registrationsToEventWithStations.filter(({ id }) => id !== 'run-1')
        )
      })
      await flushPromises()
      await save(user)

      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('says only that scores were held when nothing else was saved', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockResolvedValueOnce(foundStored('run-1'))
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await save(user)

      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(screen.queryByText('results.alreadySaved')).not.toBeInTheDocument()
      expect(screen.queryByText('results.saved')).not.toBeInTheDocument()
    })

    it('says both when something was saved beside the held score', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await score(user, within(rowFor('Toinen')).getAllByRole('textbox')[0], '8')
      await save(user)

      expect(screen.getByText('results.saved')).toBeInTheDocument()
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      // The dog saved in full has left the edits, and the held one has not.
      expect(await inWholeRound(user, 'Ensimmainen')).toHaveValue('17')
      await save(user)
      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions?.map(({ id }) => id)).toEqual(['run-1'])
    })

    it('clears a dog with nothing held, without the warning', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await pickScope(user, 'event.station 2')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '8')
      await save(user)

      expect(screen.getByText('results.saved')).toBeInTheDocument()
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('still says already saved when nothing was saved and nothing is held', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockResolvedValueOnce(foundStored('run-1'))
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await pickScope(user, 'event.station 2')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '8')
      await save(user)

      expect(screen.getByText('results.alreadySaved')).toBeInTheDocument()
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
    })

    it('saves an outcome with the post and does not read it as held', async () => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await pickScope(user, 'event.station 2')
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
      await user.click(screen.getByRole('option', { name: 'results.eliminatingFaults.hardMouth' }))
      await flushPromises()
      await save(user)

      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions?.[0].eventResult.elimination).toMatchObject({ fault: 'hardMouth' })
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('keeps the score of a dog with no exercises at the post, which goes out with none', async () => {
      const { i18n } = useTranslation()
      const nextDay = '2021-02-11' as const
      const [first, second] = registrationsToEventWithStations
      const twoDays: ConfirmedEvent = {
        ...eventWithStations,
        classes: [...eventWithStations.classes, { class: 'ALO', date: nextDay }],
        endDate: nextDay,
        stations: [...(eventWithStations.stations ?? []), { date: nextDay, id: 'post-next', number: 1 }],
      }
      const dogs = [first, { ...second, group: { date: nextDay, key: 'ALO-AP', number: 2, time: 'ap' as const } }]
      const { user } = await renderScoringPage(i18n.language as Language, dogs, twoDays)
      await flushPromises()

      await user.click(screen.getAllByRole('button', { name: /dateFormat\.wdshort/ })[1])
      await flushPromises()
      await score(user, within(rowFor('Toinen')).getAllByRole('textbox')[0], '17')

      await user.click(screen.getAllByRole('button', { name: /dateFormat\.wdshort/ })[0])
      await flushPromises()
      await pickScope(user, 'event.station 2')
      await save(user)

      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions).toEqual([
        expect.objectContaining({
          eventResult: expect.objectContaining({ tasks: [] }),
          id: 'run-2',
          stationId: 'post-2',
        }),
      ])
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      await user.click(screen.getAllByRole('button', { name: /dateFormat\.wdshort/ })[1])
      await flushPromises()
      expect(within(rowFor('Toinen')).getAllByRole('textbox')[0]).toHaveValue('17')
    })

    describe('held after a save of the post on view that nothing disputed', () => {
      const atStart = new Date('2021-02-10T10:00:00Z')
      const ownSave = new Date('2021-02-10T10:05:00Z')
      const afterThat = new Date('2021-02-10T10:10:00Z')
      const task = (exercise: number, points: number, updatedAt: Date, part = 0) => ({
        exercise,
        part,
        points,
        updatedAt,
        updatedBy: 'Sihteeri',
      })
      const result = (updatedAt: Date, ...tasks: ReturnType<typeof task>[]): EventResult => ({
        tasks,
        updatedAt,
        updatedBy: 'Sihteeri',
      })
      const withResult = (eventResult: EventResult): Registration[] =>
        registrationsToEventWithStations.map((reg) => (reg.id === 'run-1' ? { ...reg, eventResult } : reg))
      const boxes = () => within(rowFor('Ensimmainen')).getAllByRole('textbox')
      const retype = async (user: UserEvent, input: HTMLElement, points: string) => {
        await user.clear(input)
        await score(user, input, points)
      }
      const lastSubmission = () => vi.mocked(putEventResults).mock.lastCall?.[1][0]

      /** 9 typed over 5 at post 2 and 17 over 15 at post 1, where the save took the 17. */
      const heldAtPost2 = async (answer = result(ownSave, task(1, 17, ownSave), task(2, 5, atStart))) => {
        const stored = result(atStart, task(1, 15, atStart), task(2, 5, atStart))
        const { user } = await renderScoringPage('fi', withResult(stored))
        await flushPromises()
        await retype(user, boxes()[1], '9')
        await pickScope(user, 'event.station 1')
        await retype(user, boxes()[0], '17')
        vi.mocked(putEventResults).mockResolvedValueOnce({
          conflicts: [],
          saved: [{ eventResult: answer, id: 'run-1' }],
          unchanged: [],
        })
        await save(user)
        expect(screen.getByText('results.heldScores')).toBeInTheDocument()
        return user
      }

      it("sends the next score of the post on the version of the secretary's own save", async () => {
        const user = await heldAtPost2()

        await retype(user, boxes()[0], '19')
        await save(user)

        expect(lastSubmission()).toMatchObject({
          basedOn: ownSave,
          eventResult: { tasks: [{ exercise: 1, points: 19 }] },
          stationId: 'post-1',
        })
      })

      it('goes on the current version with the whole round where nobody else changed it', async () => {
        const user = await heldAtPost2()

        await pickScope(user, 'results.scopeAll')
        expect(boxes()[0]).toHaveValue('17')
        expect(boxes()[1]).toHaveValue('9')
        await save(user)

        expect(lastSubmission()?.basedOn).toEqual(ownSave)
        expect(lastSubmission()?.eventResult.tasks).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ exercise: 1, points: 17 }),
            expect.objectContaining({ exercise: 2, points: 9 }),
          ])
        )
      })

      describe.each([
        ['the whole round', 'results.scopeAll'],
        ['its own post', 'event.station 2'],
      ])('goes on the version it was typed on from %s', (_name, scope) => {
        // The other writer scored the other half of the exercise too, later than the disputed one.
        const changed = (updatedAt: Date) =>
          result(
            updatedAt,
            task(1, 17, ownSave),
            task(2, 7, new Date('2021-02-10T10:03:00Z')),
            task(2, 6, updatedAt, 1)
          )
        const saveFrom = async (user: UserEvent) => {
          await pickScope(user, scope)
          await save(user)
        }

        it('where another writer changed it after the save', async () => {
          const user = await heldAtPost2()
          const latest = withResult(changed(afterThat))
          await act(() => scoringStore?.set(adminEventRegistrationsAtom(eventWithStations.id), latest))
          await saveFrom(user)

          expect(lastSubmission()?.basedOn).toEqual(atStart)
        })

        it("where another writer had changed it by the save, so that the save's answer has the change", async () => {
          const user = await heldAtPost2(changed(ownSave))
          await saveFrom(user)

          expect(lastSubmission()?.basedOn).toEqual(atStart)
        })
      })
    })

    it('keeps the held score of a dog a conflict did not dispute', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-2', ['run-1']))
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await score(user, within(rowFor('Toinen')).getAllByRole('textbox')[0], '8')
      await save(user)

      expect(screen.getByText('results.conflictTitle')).toBeInTheDocument()
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()

      await user.click(screen.getByRole('radio', { name: /results\.conflictStored/ }))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(await inWholeRound(user, 'Ensimmainen')).toHaveValue('17')
      expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
    })

    it('keeps the held score of a disputed dog the secretary overruled for', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-1'))
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '8')
      await save(user)
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()

      await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(await inWholeRound(user, 'Ensimmainen')).toHaveValue('17')
    })

    it('clears a disputed dog the secretary left as stored, the score typed at another post with it', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-1'))
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '8')
      await save(user)

      await user.click(screen.getByRole('radio', { name: /results\.conflictStored/ }))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      // Kept, the edit would write the version just turned down back with the next save.
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('keeps a held score when the trial turns out locked', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 423 }), {
          conflicts: [],
          error: 'resultsLocked',
          saved: [{ eventResult: {}, id: 'run-1' }],
          unchanged: [],
        })
      )
      const { user } = await renderScoringPage(i18n.language as Language)
      await flushPromises()

      await typedAtPost1(user, 'Ensimmainen')
      await save(user)

      expect(screen.getByText('results.kennelliitto.lockedSave')).toBeInTheDocument()
      expect(screen.getByText('results.heldScores')).toBeInTheDocument()
      expect(await inWholeRound(user, 'Ensimmainen')).toHaveValue('17')
    })
  })

  it('keeps only the disputed dogs on screen when the save comes back a conflict', async () => {
    const { i18n } = useTranslation()
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [{ id: 'run-1', stored: { result: 'ALO2' }, submitted: { result: 'ALO1' } }],
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    )
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    // Losing a screenful of work to one contested dog would be its own bug, so the rest is already
    // written and only this one is put to the secretary.
    expect(screen.getByText('results.conflictTitle')).toBeInTheDocument()
    // Both versions are put side by side, since the secretary is the one who can tell them apart.
    expect(screen.getByRole('radio', { name: /results\.conflictStored/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /results\.conflictMine/ })).toBeInTheDocument()
    // Named, because a batch save can come back with several and "one of them" is not actionable.
    expect(within(screen.getByRole('dialog')).getByText('Ensimmainen')).toBeInTheDocument()
  })

  it('keeps the entered scores when a reconnect reads the list again (KOE-1698)', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')

    listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations.map((row) => ({ ...row })))
    await act(async () => {
      await scoringStore?.set(adminEventRegistrationsReloadAtom, eventWithStations.id)
    })
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]).toHaveValue('20')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
  })

  // Its rows read the post's own exercises (KOE-1697): the name is the writer of those, here nobody's.
  it("reads a conflict in a post's own view by that post's exercises", async () => {
    const { i18n } = useTranslation()
    const at = '2026-09-12T10:00:00.000Z'
    const otherPost = { tasks: [{ exercise: 99, part: 0, points: 12, updatedAt: at, updatedBy: 'Paikka 1' }] }
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [
          {
            id: 'run-1',
            stationId: 'post-2',
            stored: { ...otherPost, updatedAt: at, updatedBy: 'Paikka 1' },
            submitted: { updatedAt: at, updatedBy: 'Sihteeri' },
          },
        ],
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    )
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()
    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name: 'event.station 2' }))
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '5')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(screen.getByRole('radio', { name: /results\.conflictStoredUnnamed/ })).toBeChecked()
  })

  it('keeps the entered scores and says so when the save is refused', async () => {
    const { i18n } = useTranslation()
    // What the server answers for a dog that did not run: not a conflict, so there is nothing to
    // choose between and nothing the page can resolve on its own.
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 422, statusText: 'Unprocessable' }), 'did not run')
    )
    // The refusal is reported as an error before the page tells the user; that is the report.
    expectConsoleOutput(/reportError .*422/)
    // The list read again after the refusal still has the dog.
    listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations)
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(screen.getByText('results.saveFailed')).toBeInTheDocument()
    expect(screen.queryByText('results.conflictTitle')).not.toBeInTheDocument()
    // The work stays on screen: the button merely stopping would read as a successful save.
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
  })

  it('sends back only the dogs the secretary overruled', async () => {
    const { i18n } = useTranslation()
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [{ id: 'run-1', stored: { result: 'ALO2' }, submitted: { result: 'ALO1' } }],
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    )
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
    await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
    await flushPromises()

    // Sent again based on the version that beat it, so this save is no longer a conflict.
    expect(putEventResults).toHaveBeenCalledTimes(2)
    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0]).toMatchObject({ basedOn: undefined, id: 'run-1' })
    expect(screen.queryByText('results.conflictTitle')).not.toBeInTheDocument()
  })

  /** Saves a scored dog into a conflict, then resolves it as "mine" against the given answer (KOE-1488). */
  const resolveAgainst = async (resave: APIError) => {
    const { i18n } = useTranslation()
    const conflict = new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
      conflicts: [{ id: 'run-1', stored: { result: 'ALO2' }, submitted: { result: 'ALO1' } }],
      error: 'resultConflict',
      saved: [],
      unchanged: [],
    })
    vi.mocked(putEventResults).mockRejectedValueOnce(conflict).mockRejectedValueOnce(resave)
    const { user } = await renderScoringPage(i18n.language as Language)
    await flushPromises()

    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '20')
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
    await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
    await flushPromises()

    expect(putEventResults).toHaveBeenCalledTimes(2)
    return user
  }

  it('keeps the dialog and the scores and says so when the resolving save fails', async () => {
    expectConsoleOutput(/reportError .*500/)
    const user = await resolveAgainst(
      new APIError(new Response(null, { status: 500, statusText: 'Internal Server Error' }), 'boom')
    )

    // A failed resolve is a failed save: said out loud, never a dialog that just sits there.
    expect(screen.getByText('results.saveFailed')).toBeInTheDocument()
    expect(screen.getByText('results.conflictTitle')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'cancel' }))
    await flushPromises()
    expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]).toHaveValue('20')
  })

  it('puts the new conflict to the secretary when the resolving save is beaten again', async () => {
    const user = await resolveAgainst(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: [{ id: 'run-1', stored: { result: 'ALO3' }, submitted: { result: 'ALO1' } }],
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    )

    // A third writer got there first: the choice is asked again against the version that beat it.
    expect(screen.getByText('results.conflictTitle')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /results\.conflictStored/ })).toBeChecked()
    expect(screen.queryByText('results.saveFailed')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'cancel' }))
    await flushPromises()
    expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]).toHaveValue('20')
  })

  describe('the version the secretary let stand (KOE-1707)', () => {
    const at = '2026-09-12T10:00:00.000Z'
    const task = (exercise: number, part: number, points: number) => ({
      exercise,
      part,
      points,
      updatedAt: at,
      updatedBy: 'Toinen sihteeri',
    })
    /** What another secretary saved of a dog, both posts' exercises, as the server's conflict carries it. */
    const stored = {
      points: 27,
      tasks: [task(1, 0, 12), task(2, 0, 8), task(2, 1, 7)],
      updatedAt: at,
      updatedBy: 'Toinen sihteeri',
    }
    const conflictOn = (...ids: string[]) =>
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        conflicts: ids.map((id) => ({ id, stored, submitted: { points: 20, updatedAt: at, updatedBy: 'Sihteeri' } })),
        error: 'resultConflict',
        saved: [],
        unchanged: [],
      })
    const inputsOf = (dog: string) => within(rowFor(dog)).getAllByRole('textbox')
    const click = async (user: UserEvent, name: string) => {
      await user.click(screen.getByRole('button', { name }))
      await flushPromises()
    }
    const pickScope = async (user: UserEvent, name: string) => {
      await user.click(screen.getByLabelText('results.scope'))
      await user.click(screen.getByRole('option', { name }))
      await flushPromises()
    }
    const render = async (registrations = registrationsToEventWithStations) => {
      const { i18n } = useTranslation()
      const { user } = await renderScoringPage(i18n.language as Language, registrations)
      await flushPromises()
      return user
    }

    it('shows on the row at once, and the next save is based on it', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-1'))
      const user = await render()

      await score(user, inputsOf('Ensimmainen')[0], '20')
      await click(user, 'results.save')
      await click(user, 'results.conflictResolve')

      expect(inputsOf('Ensimmainen').map((input) => input.getAttribute('value'))).toEqual(['12', '8', '7'])
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()

      await user.clear(inputsOf('Ensimmainen')[0])
      await score(user, inputsOf('Ensimmainen')[0], '13')
      await click(user, 'results.save')

      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions).toEqual([
        expect.objectContaining({
          basedOn: new Date(at),
          eventResult: expect.objectContaining({
            tasks: expect.arrayContaining([
              expect.objectContaining({ exercise: 1, points: 13 }),
              expect.objectContaining({ exercise: 2, part: 0, points: 8 }),
              expect.objectContaining({ exercise: 2, part: 1, points: 7 }),
            ]),
          }),
          id: 'run-1',
        }),
      ])
    })

    it("holds the other posts' scores too when chosen in a post's own view", async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-1'))
      const user = await render()
      await pickScope(user, 'event.station 2')

      await score(user, inputsOf('Ensimmainen')[0], '5')
      await click(user, 'results.save')
      await click(user, 'results.conflictResolve')

      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      await pickScope(user, 'results.scopeAll')
      expect(inputsOf('Ensimmainen').map((input) => input.getAttribute('value'))).toEqual(['12', '8', '7'])
    })

    it('is settled also when the save of another dog of the dialog fails, which alone stays in it', async () => {
      expectConsoleOutput(/reportError .*500/)
      vi.mocked(putEventResults)
        .mockRejectedValueOnce(conflictOn('run-1', 'run-2'))
        .mockRejectedValueOnce(new APIError(new Response(null, { status: 500, statusText: 'Internal' }), 'boom'))
      const user = await render()

      await score(user, inputsOf('Ensimmainen')[0], '20')
      await score(user, inputsOf('Toinen')[0], '19')
      await click(user, 'results.save')
      await user.click(screen.getAllByRole('radio', { name: /results\.conflictMine/ })[1])
      await click(user, 'results.conflictResolve')

      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('Toinen')).toBeInTheDocument()
      expect(within(dialog).queryByText('Ensimmainen')).not.toBeInTheDocument()

      await click(user, 'cancel')
      expect(inputsOf('Ensimmainen').map((input) => input.getAttribute('value'))).toEqual(['12', '8', '7'])
      expect(inputsOf('Toinen')[0]).toHaveValue('19')
    })

    it('goes on the row beside the save of a dog the secretary overruled for, and says only that it was saved', async () => {
      const saved = { ...stored, tasks: [task(1, 0, 19)], updatedAt: new Date(at), updatedBy: 'Sihteeri' }
      vi.mocked(putEventResults)
        .mockRejectedValueOnce(conflictOn('run-1', 'run-2'))
        .mockResolvedValueOnce({
          conflicts: [],
          saved: [
            {
              eventResult: { ...saved, tasks: saved.tasks.map((item) => ({ ...item, updatedAt: new Date(at) })) },
              id: 'run-2',
            },
          ],
          unchanged: [],
        })
      const user = await render()

      await score(user, inputsOf('Ensimmainen')[0], '20')
      await score(user, inputsOf('Toinen')[0], '19')
      await click(user, 'results.save')
      await user.click(screen.getAllByRole('radio', { name: /results\.conflictMine/ })[1])
      await click(user, 'results.conflictResolve')

      const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
      expect(submissions?.map(({ id }) => id)).toEqual(['run-2'])
      expect(screen.getAllByText('results.saved')).toHaveLength(1)
      expect(screen.queryByText('results.alreadySaved')).not.toBeInTheDocument()
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
      expect(inputsOf('Ensimmainen').map((input) => input.getAttribute('value'))).toEqual(['12', '8', '7'])
      expect(inputsOf('Toinen')[0]).toHaveValue('19')
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('is asked of a dog of another class by its name', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(conflictOn('run-1'))
      const user = await render(
        registrationsToEventWithStations.map((reg) => (reg.id === 'run-2' ? { ...reg, class: 'AVO' } : reg))
      )

      await score(user, inputsOf('Ensimmainen')[0], '20')
      await user.click(screen.getByRole('tab', { name: 'AVO' }))
      await flushPromises()
      await click(user, 'results.save')

      expect(within(screen.getByRole('dialog')).getByText('Ensimmainen')).toBeInTheDocument()
    })
  })

  it('offers no scope selector for an event type that is not scored at posts', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language)
    await flushPromises()

    // The mock event is a NOU: there are no posts, so there is nothing to narrow to.
    expect(screen.queryByLabelText('results.scope')).not.toBeInTheDocument()
  })

  it('offers a single-post format its one post without asking which', async () => {
    const { i18n } = useTranslation()
    await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    // Nothing to narrow to, but the day is still run from the post: the clock and the queue live there.
    expect(screen.getByRole('link', { name: 'results.openLiveEntry' })).toHaveAttribute(
      'href',
      Path.admin.stationResults(eventWithStaticDates.id, '1')
    )
  })

  it('offers no way into the live entry view while the release switch is off', async () => {
    const { i18n } = useTranslation()
    features.liveViewEnabled = false
    try {
      await renderQualitativePage(i18n.language as Language)
      await flushPromises()

      expect(screen.queryByRole('link', { name: 'results.openLiveEntry' })).not.toBeInTheDocument()
    } finally {
      features.liveViewEnabled = true
    }
  })
})

describe('ResultSummary', () => {
  it('derives the prize with the same module the server saves with', async () => {
    const { deriveNowtResult, formatEventResult } = await import('../../lib/results')
    const { toScoredTasks } = await import('../../lib/resultTasks')
    const round = [1, 2, 3, 4].map((number) => ({
      exercise: number,
      maxPoints: 20,
      part: 0,
      parts: 1 as const,
      stationId: `post-${number}`,
    }))
    const tasks = [17, 18, 16, 14].map((points, index) => ({ exercise: index + 1, part: 0, points }))

    // 65 of 80 is 81.25 %: a first prize, though 65 is the rules' second-prize number.
    const code = deriveNowtResult({ tasks: toScoredTasks(round, tasks) })

    expect(code && formatEventResult(code, 'NOWT', 'AVO')).toBe('AVO1')
  })
})

describe('conflict handling', () => {
  it('reads a conflict out of a rejected 409 rather than a returned value', async () => {
    const { APIError } = await import('../../api/http')

    // http throws on any non-ok response, so the conflicts arrive on the error, not as a result. A
    // page reading them off a resolved value would have a branch it never reaches.
    const response = new Response(null, { status: 409, statusText: 'Conflict' })
    const error = new APIError(response, {
      conflicts: [{ id: 'reg-1', stored: { result: 'AVO2' }, submitted: { result: 'AVO1' } }],
      error: 'resultConflict',
      saved: [],
      unchanged: [],
    })

    expect(error.status).toBe(409)
    expect(error.body).toMatchObject({ conflicts: [{ id: 'reg-1' }] })
  })
})

describe('judge attribution', () => {
  it('carries the judge onto the score rather than asking again for every dog', async () => {
    const { mergeStationTasks } = await import('../../lib/resultTasks')
    const judge = { id: 1, name: 'Lappalainen Mika', official: true }

    // A post is manned by the same person all day, so the previous dog's judge is the likely answer
    // for the next one — the AC asks for it to be offered, not typed again.
    const scored = [{ exercise: 1, judge, part: 0, points: 17, updatedAt: 'x', updatedBy: 'y' }]

    expect(mergeStationTasks(undefined, scored, [1])[0].judge).toEqual(judge)
  })
})

describe('a NOME-A trial', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  // The page reads a classless dog's class as the event type, so the result column gets 'NOME-A' as the
  // class: the stored NOME-A1 must still read as KoiraNet lists it (KOE-1592).
  it('shows a stored result and offers the codes as Kennelliitto lists them', async () => {
    const { i18n } = useTranslation()
    const stored: EventResult = { result: 'NOME-A1', updatedAt: new Date('2026-10-21T10:00:00Z'), updatedBy: 'joku' }
    const nomeA: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'NOME-A' }
    const { user } = await renderQualitativePage(i18n.language as Language, { 'run-1': stored }, nomeA)
    await flushPromises()

    const result = within(rowFor('Ensimmainen')).getByLabelText('results.column.result')
    expect(result).toHaveTextContent('A1')
    expect(result).not.toHaveTextContent('NOME-A1')

    await user.click(result)
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'results.resultNone',
      'A1',
      'A2',
      'A3',
      'A0',
      'A-',
    ])
  })
})

describe('a pass/fail event type', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  it('keeps a saved result on screen: the row re-seeds from what the server stored', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()
    const judge = { id: 223, name: 'Tuomari 2' }
    vi.mocked(putEventResults).mockResolvedValueOnce({
      conflicts: [],
      saved: [{ eventResult: { judge, result: 'NOU1', updatedAt: new Date(), updatedBy: 'x' }, id: 'run-1' }],
      unchanged: [],
    })

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    // Nothing is being edited any more, and the stored result is what the row shows.
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    expect(within(rowFor('Ensimmainen')).getByLabelText('results.column.result')).toHaveTextContent('NOU1')
  })

  it('offers the codes the type can award, and sends the chosen one', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))

    // A NOU is pass or fail: 1 or 0, and no dash — there is nothing to place against.
    expect(screen.getByRole('option', { name: 'NOU1' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'NOU0' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'NOU2' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'NOU-' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions).toHaveLength(1)
    expect(submissions?.[0]).toMatchObject({ eventResult: { resultCode: '1' }, id: 'run-1' })
  })

  it('keeps the stored result when only the lisätieto changes', async () => {
    const { i18n } = useTranslation()
    const stored: EventResult = { result: 'NOU1', updatedAt: new Date('2026-08-30T10:00:00Z'), updatedBy: 'joku' }
    const { user } = await renderQualitativePage(i18n.language as Language, { 'run-1': stored })
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.outcome'))
    await user.click(screen.getByRole('option', { name: 'results.retirement.handlerChoice' }))
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    // The edit only added the keskeytys; the recorded NOU1 must not fall off the save.
    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0]).toMatchObject({
      eventResult: { resultCode: '1', retirement: { cause: 'handlerChoice' } },
      id: 'run-1',
    })
  })

  it('shows the registration number beside the dog, as the AC lists it', async () => {
    const { i18n } = useTranslation()
    await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).getByText(/REG-run-1/)).toBeInTheDocument()
  })

  it('states a lone event judge and attributes the result to them', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    // One judge is a fact to state, not a choice to offer — same shape as a post's judge control.
    expect(within(rowFor('Ensimmainen')).getByText('Tuomari 1')).toBeInTheDocument()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0]).toMatchObject({
      eventResult: { judge: { id: 123, name: 'Tuomari 1' }, resultCode: '1' },
      id: 'run-1',
    })
  })

  it('offers a choice of judges when the event names several, and sends the chosen one', async () => {
    const { i18n } = useTranslation()
    const twoJudges = {
      ...eventWithStaticDates,
      judges: [
        { id: 123, name: 'Tuomari 1' },
        { id: 223, name: 'Tuomari 2' },
      ],
    }
    const { user } = await renderQualitativePage(i18n.language as Language, {}, twoJudges)
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.judge'))
    await user.click(screen.getByRole('option', { name: 'Tuomari 2' }))
    await flushPromises()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU0' }))
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0]).toMatchObject({
      eventResult: { judge: { id: 223, name: 'Tuomari 2' }, resultCode: '0' },
      id: 'run-1',
    })
  })

  it('discards the entered results on cancel rather than saving them', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderQualitativePage(i18n.language as Language)
    await flushPromises()

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'cancel' }))
    await flushPromises()

    // The AC's secondary CTA: everything typed is dropped, and there is nothing left to save.
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it('offers no result entry for a post-scored type, whose result is derived instead', async () => {
    const { i18n } = useTranslation()
    await renderScoringPage(i18n.language as Language)
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).queryByLabelText('results.column.result')).not.toBeInTheDocument()
  })

  it('numbers the dogs by the drawn start number, not the working order (KOE-1353)', async () => {
    const { i18n } = useTranslation()
    // The draw put the second dog first: the row order and the number shown both follow it, because
    // the number on the collar is what the secretary reads off the sheet in front of them.
    await renderScoringPage(i18n.language as Language, [
      drawn(registrationsToEventWithStations[0], 12),
      drawn(registrationsToEventWithStations[1], 7),
    ])
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).getByText('12')).toBeInTheDocument()
    expect(within(rowFor('Toinen')).getByText('7')).toBeInTheDocument()
    // The working-order numbers the dogs carried (1 and 2) are gone from the column.
    const numbers = screen.getAllByRole('row').slice(1).map(firstCellText)
    expect(numbers).toEqual(['7', '12'])
  })

  it('splits a multi-day class into its days (KOE-1353)', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderScoringPage(i18n.language as Language, [
      registrationsToEventWithStations[0],
      onSecondDay(registrationsToEventWithStations[1]),
    ])
    await flushPromises()

    // The first day stands alone: the other day's dog is not on the sheet being scored.
    expect(screen.getByText('Ensimmainen')).toBeInTheDocument()
    expect(screen.queryByText('Toinen')).not.toBeInTheDocument()

    // The key-echoing translation mock gives both day buttons the same label, so the day itself picks it.
    const [, secondDay] = screen.getAllByRole('button', { name: 'dateFormat.wdshort date' })
    expect(secondDay).toHaveValue('2021-02-11')
    await user.click(secondDay)
    await flushPromises()

    expect(screen.getByText('Toinen')).toBeInTheDocument()
    expect(screen.queryByText('Ensimmainen')).not.toBeInTheDocument()
  })
})

describe('EventResultsPage and Kennelliitto (KOE-1140)', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  const noon = new Date('2021-02-10T12:00:00Z')
  const stored = (result: string, updatedAt = noon): EventResult => ({ result, updatedAt, updatedBy: 'Sihteeri' })
  const sentOk = { at: noon, by: 'Sihteeri', payloadHash: 'h', status: 'sent' as const }
  /** A handled-over trial: Kennelliitto has it with the chief judge. */
  const handedOver = { ...eventWithStaticDates, kcState: { code: 1253, name: 'x', readAt: noon } }

  it('shows the Omakoira column for a format Kennelliitto knows, and leaves the sending to the event view (KOE-1579)', async () => {
    await renderQualitativePage('fi', { 'run-1': stored('NOU1') }, eventWithStaticDates, {
      'run-1': { kcResult: sentOk },
    })
    await flushPromises()

    expect(screen.getByText('results.kennelliitto.column')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'results.kennelliitto.send' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'results.kennelliitto.handOverButton' })).not.toBeInTheDocument()
  })

  describe('an event type of its own', () => {
    const custom: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'TEST1' }
    const eventType = (official: boolean): EventType => ({
      active: true,
      createdAt: noon,
      createdBy: 'test',
      description: { en: '', fi: '', sv: '' },
      eventType: 'TEST1',
      modifiedAt: noon,
      modifiedBy: 'test',
      official,
    })

    it.each([
      [true, 'shows'],
      [false, 'leaves out'],
    ])('reads the type’s own official flag (%s): %s the Omakoira column', async (official) => {
      await renderQualitativePage('fi', {}, custom, {}, TEST_ID_TOKEN, [eventType(official)])
      await flushPromises()

      expect(screen.queryByText('results.kennelliitto.column') !== null).toBe(official)
    })
  })

  it('shows it for NOWT as well, whose placement goes with the result', async () => {
    await renderScoringPage('fi')
    await flushPromises()

    expect(screen.getByText('results.kennelliitto.column')).toBeInTheDocument()
  })

  describe('where each dog stands beside it', () => {
    const dog = (id: string, status: KcDogStatus): KcDogReport => ({ id, name: id, problems: [], regNo: id, status })
    const answer = (first: KcDogStatus, second: KcDogStatus): KcPreviewResponse => ({
      blockers: [],
      dogs: [dog('run-1', first), dog('run-2', second)],
    })
    const sentBoth = { 'run-1': { kcResult: sentOk }, 'run-2': { kcResult: sentOk } }
    const badgeOf = (name: string) => within(rowFor(name)).getByText(/^results\.kennelliitto\.badge\./).textContent
    const saveFirst = async (user: UserEvent) => {
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'NOU1' }))
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()
    }
    /** The time the page waits after the dogs change before it reads the preview again. */
    const waitForReread = async () => {
      act(() => vi.advanceTimersByTime(KC_DOGS_REREAD_MS))
      await flushPromises()
    }
    /** A result saved elsewhere (a post, another secretary), as the socket's patch puts it on the page. */
    const savedElsewhere = (results: Record<string, EventResult>) =>
      act(() =>
        qualitativeStore?.set(
          adminEventRegistrationsAtom('test1'),
          qualitativeRegistrations(eventWithStaticDates, results, sentBoth)
        )
      )
    const later = new Date('2021-02-10T13:00:00Z')

    it('says of each dog what the send dialog says, from the preview of every dog read when the page opens', async () => {
      vi.mocked(previewKennelliittoResults).mockClear().mockResolvedValueOnce(answer('unchanged', 'changed'))
      await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU1'), 'run-2': stored('NOU0') },
        eventWithStaticDates,
        sentBoth
      )
      await flushPromises()

      // Without Kennelliitto's word on the foreign dogs: the send dialog asks that when it opens.
      expect(previewKennelliittoResults).toHaveBeenCalledWith('test1', undefined, expect.anything(), undefined, {
        withoutDogLookup: true,
      })
      expect([badgeOf('Ensimmainen'), badgeOf('Toinen')]).toEqual([
        'results.kennelliitto.badge.sent',
        'results.kennelliitto.badge.changed',
      ])
    })

    it('reads a dog saved again as it was sent as sent once the preview is read again after the save', async () => {
      vi.mocked(previewKennelliittoResults)
        .mockResolvedValueOnce(answer('changed', 'unchanged'))
        .mockResolvedValueOnce(answer('unchanged', 'unchanged'))
      const { user } = await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU0'), 'run-2': stored('NOU1') },
        eventWithStaticDates,
        sentBoth
      )
      await flushPromises()
      expect(badgeOf('Ensimmainen')).toEqual('results.kennelliitto.badge.changed')

      await saveFirst(user)
      await waitForReread()

      expect(badgeOf('Ensimmainen')).toEqual('results.kennelliitto.badge.sent')
    })

    it("reads a dog whose rank another dog's save moved as changed once the preview is read again", async () => {
      vi.mocked(previewKennelliittoResults)
        .mockResolvedValueOnce(answer('ready', 'unchanged'))
        .mockResolvedValueOnce(answer('ready', 'changed'))
      const { user } = await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU0'), 'run-2': stored('NOU1') },
        eventWithStaticDates,
        { 'run-2': { kcResult: sentOk } }
      )
      await flushPromises()
      expect(badgeOf('Toinen')).toEqual('results.kennelliitto.badge.sent')

      await saveFirst(user)
      await waitForReread()

      expect(badgeOf('Toinen')).toEqual('results.kennelliitto.badge.changed')
    })

    it('reads the preview again when a result saved elsewhere reaches the page, once for several', async () => {
      vi.mocked(previewKennelliittoResults)
        .mockClear()
        .mockResolvedValueOnce(answer('unchanged', 'unchanged'))
        .mockResolvedValueOnce(answer('changed', 'changed'))
      await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU1'), 'run-2': stored('NOU1') },
        eventWithStaticDates,
        sentBoth
      )
      await flushPromises()

      // A post saves one dog after another: the page waits for the burst to end.
      savedElsewhere({ 'run-1': stored('NOU0', later), 'run-2': stored('NOU1') })
      await flushPromises()
      savedElsewhere({ 'run-1': stored('NOU0', later), 'run-2': stored('NOU0', later) })
      await flushPromises()
      expect([badgeOf('Ensimmainen'), badgeOf('Toinen')]).toEqual([
        'results.kennelliitto.badge.sent',
        'results.kennelliitto.badge.sent',
      ])
      await waitForReread()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(2)
      expect([badgeOf('Ensimmainen'), badgeOf('Toinen')]).toEqual([
        'results.kennelliitto.badge.changed',
        'results.kennelliitto.badge.changed',
      ])
    })

    const bothSent = { 'run-1': stored('NOU1'), 'run-2': stored('NOU1') }
    const openWithBothSent = async () => {
      vi.mocked(previewKennelliittoResults).mockClear().mockResolvedValueOnce(answer('unchanged', 'unchanged'))
      await renderQualitativePage('fi', bothSent, eventWithStaticDates, sentBoth)
      await flushPromises()
    }

    it.each([
      ['a sending recorded from the event view', { kcResult: { ...sentOk, at: later, payloadHash: 'other' } }],
      ['a dog cancelled', { cancelled: true }],
    ])('reads the preview again once for any change of a dog that reaches the page: %s', async (_case, change) => {
      await openWithBothSent()

      act(() =>
        qualitativeStore?.set(
          adminEventRegistrationsAtom('test1'),
          qualitativeRegistrations(eventWithStaticDates, bothSent, {
            ...sentBoth,
            'run-2': { ...sentBoth['run-2'], ...change },
          })
        )
      )
      await waitForReread()
      await waitForReread()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(2)
    })

    it('reads the preview again once when the event is edited, its judges say', async () => {
      await openWithBothSent()

      await act(async () => {
        await qualitativeStore?.set(adminEventsAtom, [
          { ...eventWithStaticDates, judges: [{ id: 456, name: 'Toinen tuomari' }], modifiedAt: later },
        ])
      })
      await waitForReread()
      await waitForReread()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(2)
    })

    it('settles after one read: the state the preview writes onto the event reads nothing more', async () => {
      vi.mocked(previewKennelliittoResults)
        .mockClear()
        .mockImplementationOnce(async () => {
          // The state read reaches the page as the event patch the server publishes, which moves only updatedAt.
          qualitativeStore?.set(adminEventsAtom, [
            { ...eventWithStaticDates, kcState: { code: 754, name: 'Hyväksytty', readAt: later }, updatedAt: later },
          ])
          return answer('unchanged', 'unchanged')
        })
      await renderQualitativePage('fi', bothSent, eventWithStaticDates, sentBoth)
      await flushPromises()
      await waitForReread()
      await waitForReread()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(1)
    })

    it('reports a read again that fails, and keeps what the last one said', async () => {
      expectConsoleOutput(/reportError .*unreachable/)
      vi.mocked(previewKennelliittoResults)
        .mockResolvedValueOnce(answer('unchanged', 'changed'))
        .mockRejectedValueOnce(new Error('unreachable'))
      await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU1'), 'run-2': stored('NOU0') },
        eventWithStaticDates,
        sentBoth
      )
      await flushPromises()

      savedElsewhere({ 'run-1': stored('NOU0', later), 'run-2': stored('NOU0') })
      await waitForReread()

      expect([badgeOf('Ensimmainen'), badgeOf('Toinen')]).toEqual([
        'results.kennelliitto.badge.sent',
        'results.kennelliitto.badge.changed',
      ])
    })

    it('keeps the answer to the read asked for last, when an earlier read answers after it', async () => {
      let answerFirst: (response: KcPreviewResponse) => void = () => {}
      vi.mocked(previewKennelliittoResults)
        .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
        .mockResolvedValueOnce(answer('changed', 'unchanged'))
      const { user } = await renderQualitativePage(
        'fi',
        { 'run-1': stored('NOU0'), 'run-2': stored('NOU1') },
        eventWithStaticDates,
        sentBoth
      )
      await flushPromises()

      await saveFirst(user)
      await waitForReread()
      answerFirst(answer('unchanged', 'unchanged'))
      await flushPromises()

      expect(badgeOf('Ensimmainen')).toEqual('results.kennelliitto.badge.changed')
    })

    it('reads what was stored of the last sending when the preview has no dogs', async () => {
      vi.mocked(previewKennelliittoResults).mockResolvedValueOnce({ blockers: [{ code: 'kcUnavailable' }], dogs: [] })
      await renderQualitativePage('fi', { 'run-1': stored('NOU1'), 'run-2': stored('NOU0') }, eventWithStaticDates, {
        'run-1': { kcResult: sentOk },
      })
      await flushPromises()

      expect([badgeOf('Ensimmainen'), badgeOf('Toinen')]).toEqual([
        'results.kennelliitto.badge.sent',
        'results.kennelliitto.badge.unsent',
      ])
    })
  })

  it('says a trial has been sent but not handed over, without offering the hand-over here', async () => {
    await renderQualitativePage('fi', { 'run-1': stored('NOU1') }, eventWithStaticDates, {
      'run-1': { kcResult: sentOk },
    })
    await flushPromises()

    expect(screen.getByText('results.kennelliitto.sentNotHandedOver count')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'results.kennelliitto.handOverButton' })).not.toBeInTheDocument()
  })

  describe('a trial handed to the chief judge', () => {
    it('cannot be edited, and says why', async () => {
      await renderQualitativePage('fi', { 'run-1': stored('NOU1') }, handedOver)
      await flushPromises()

      expect(screen.getByText('results.kennelliitto.locked')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('reads the state afresh, so a trial the judge sent back opens again', async () => {
      const { user } = await renderQualitativePage('fi', { 'run-1': stored('NOU1') }, handedOver)
      await flushPromises()
      vi.mocked(previewKennelliittoResults).mockClear()

      await user.click(screen.getByRole('button', { name: 'results.kennelliitto.refreshState' }))
      await flushPromises()

      expect(previewKennelliittoResults).toHaveBeenCalledWith('test1', undefined, expect.anything(), undefined, {
        withoutDogLookup: true,
      })
    })
  })

  describe('a trial handed over or confirmed outside Koekalenteri (KOE-1222)', () => {
    /** Kennelliitto's state as stored when the results were last sent: open for editing. */
    const approved = { ...eventWithStaticDates, kcState: { code: 754, name: 'Hyväksytty', readAt: noon } }

    it('reads the state when the page opens, and turns read-only when the read finds the trial with the judge', async () => {
      vi.mocked(previewKennelliittoResults)
        .mockClear()
        .mockImplementationOnce(async () => {
          // The read writes the state it finds on the event, and the open pages get it over the socket.
          qualitativeStore?.set(adminEventsAtom, [
            { ...approved, kcState: { code: 304, name: 'Valmis', readAt: noon } },
          ])
          return { blockers: [], dogs: [] }
        })
      await renderQualitativePage('fi', { 'run-1': stored('NOU1') }, approved)
      await flushPromises()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(1)
      expect(previewKennelliittoResults).toHaveBeenCalledWith('test1', undefined, expect.anything(), undefined, {
        withoutDogLookup: true,
      })
      expect(screen.getByText('results.kennelliitto.locked')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })

    it('asks nothing of Kennelliitto for a trial it does not know', async () => {
      const custom: ConfirmedEvent = { ...approved, eventType: 'TEST1' }
      const unofficial: EventType = {
        active: true,
        createdAt: noon,
        createdBy: 'test',
        description: { en: '', fi: '', sv: '' },
        eventType: 'TEST1',
        modifiedAt: noon,
        modifiedBy: 'test',
        official: false,
      }
      vi.mocked(previewKennelliittoResults).mockClear()
      await renderQualitativePage('fi', {}, custom, {}, TEST_ID_TOKEN, [unofficial])
      await flushPromises()

      expect(previewKennelliittoResults).not.toHaveBeenCalled()
    })
  })

  it('says the results are locked when a save finds the trial handed over from elsewhere', async () => {
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 423 }), { error: 'resultsLocked' })
    )
    const { user } = await renderQualitativePage('fi', {})
    await flushPromises()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(screen.getByText('results.kennelliitto.lockedSave')).toBeInTheDocument()
  })
  it('folds in the dogs a refused batch had saved before the lock, and takes them off the screen, before it reads the state', async () => {
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 423 }), {
        conflicts: [],
        error: 'resultsLocked',
        saved: [{ eventResult: { result: 'NOU1', updatedAt: noon, updatedBy: 'Sihteeri' }, id: 'run-1' }],
        unchanged: [],
      })
    )
    const { user } = await renderQualitativePage('fi', {})
    await flushPromises()
    // The page read the state when it opened; only the read the refused save makes counts here.
    vi.mocked(previewKennelliittoResults).mockClear()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    // The dog is stored as the server says, and nothing of it is left to save.
    expect(within(rowFor('Ensimmainen')).getByLabelText('results.column.result')).toHaveTextContent('NOU1')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    expect(previewKennelliittoResults).toHaveBeenCalledWith('test1', undefined, expect.anything(), undefined, {
      withoutDogLookup: true,
    })
  })

  it('folds in a dog the batch found stored already, and takes it off the screen, when it finds the trial locked', async () => {
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 423 }), {
        conflicts: [],
        error: 'resultsLocked',
        saved: [],
        unchanged: [{ eventResult: { result: 'NOU1', updatedAt: noon, updatedBy: 'Sihteeri' }, id: 'run-1' }],
      })
    )
    const { user } = await renderQualitativePage('fi', {})
    await flushPromises()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(within(rowFor('Ensimmainen')).getByLabelText('results.column.result')).toHaveTextContent('NOU1')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it('reads the state of a trial found locked even when folding in the saved dogs fails, and reports that', async () => {
    vi.mocked(putEventResults).mockRejectedValueOnce(
      new APIError(new Response(null, { status: 423 }), {
        conflicts: [],
        error: 'resultsLocked',
        saved: [null],
        unchanged: [],
      })
    )
    expectConsoleOutput(/reportError .*TypeError/)
    const { user } = await renderQualitativePage('fi', {})
    await flushPromises()
    // The page read the state when it opened; only the read the refused save makes counts here.
    vi.mocked(previewKennelliittoResults).mockClear()
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'NOU1' }))
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(screen.getByText('results.kennelliitto.lockedSave')).toBeInTheDocument()
    expect(previewKennelliittoResults).toHaveBeenCalledWith('test1', undefined, expect.anything(), undefined, {
      withoutDogLookup: true,
    })
  })

  describe('a batch refused because a dog is no longer on the trial', () => {
    const pick = async (user: UserEvent, dog: string, option: string) => {
      await user.click(within(rowFor(dog)).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: option }))
    }

    it.each([404, 422])(
      'drops the dog that is gone and keeps the others, so they can be saved (%i)',
      async (status) => {
        vi.mocked(putEventResults).mockRejectedValueOnce(
          new APIError(new Response(null, { status, statusText: 'Refused' }), 'did not run')
        )
        expectConsoleOutput(new RegExp(`reportError .*${status}`))
        // The list read again has only the second dog: the first was cancelled while the page was open.
        listRegistrations.mockResolvedValueOnce(
          registrationsToEventWithStations.filter((registration) => registration.id !== 'run-1')
        )
        const { user } = await renderQualitativePage('fi', {})
        await flushPromises()
        await pick(user, 'Ensimmainen', 'NOU1')
        await pick(user, 'Toinen', 'NOU0')
        await flushPromises()

        await user.click(screen.getByRole('button', { name: 'results.save' }))
        await flushPromises()

        expect(screen.getByText('results.saveFailed')).toBeInTheDocument()
        expect(screen.queryByText('Ensimmainen')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()

        await user.click(screen.getByRole('button', { name: 'results.save' }))
        await flushPromises()

        expect(putEventResults).toHaveBeenLastCalledWith(
          'test1',
          [expect.objectContaining({ id: 'run-2' })],
          expect.anything()
        )
      }
    )

    it('keeps every edit when the list cannot be read for want of a token: nothing says a dog is gone', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 404, statusText: 'Not found' }), 'not found')
      )
      // The refusal and the list that could not be read are both reported.
      expectConsoleOutput(/reportError .*404/, /reportError .*missing token/)
      const { user } = await renderQualitativePage('fi', {}, eventWithStaticDates, {}, '')
      await flushPromises()
      await pick(user, 'Ensimmainen', 'NOU1')
      await pick(user, 'Toinen', 'NOU0')
      await flushPromises()

      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()

      expect(screen.getByText('results.saveFailed')).toBeInTheDocument()
      expect(screen.getByText('Ensimmainen')).toBeInTheDocument()
      expect(screen.getByText('Toinen')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
    })
  })
})

describe('the certificates (KOE-1704)', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  const atStart = new Date('2021-02-10T10:00:00Z')
  const later = new Date('2021-02-10T10:05:00Z')
  const nomeA: ConfirmedEvent = { ...eventWithStaticDates, eventType: 'NOME-A' }
  const decided = (more: Partial<EventResult> = {}, updatedAt = atStart): EventResult => ({
    result: 'NOME-A1',
    updatedAt,
    updatedBy: 'Sihteeri',
    ...more,
  })
  const voiEvent: ConfirmedEvent = {
    ...eventWithStations,
    classes: [{ class: 'VOI', date: RESULTS_EVENT_DAY }],
  }
  const voiDogs = (eventResult?: EventResult): Registration[] =>
    registrationsToEventWithStations.map((reg) => ({
      ...reg,
      class: 'VOI',
      ...(reg.id === 'run-1' ? { eventResult } : {}),
    }))
  const field = (dog = 'Ensimmainen') => within(rowFor(dog)).queryByRole('combobox', { name: 'results.certificate' })
  const pick = async (user: UserEvent, name: string, dog = 'Ensimmainen') => {
    await user.click(within(rowFor(dog)).getByRole('combobox', { name: 'results.certificate' }))
    await user.click(screen.getByRole('option', { name }))
    await flushPromises()
  }
  const save = async (user: UserEvent) => {
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()
  }
  const pickScope = async (user: UserEvent, name: string) => {
    await user.click(screen.getByLabelText('results.scope'))
    await user.click(screen.getByRole('option', { name }))
    await flushPromises()
  }
  const lastSubmission = () => vi.mocked(putEventResults).mock.lastCall?.[1][0]
  const renderNomeA = async (results: Record<string, EventResult> = {}) => {
    const { user } = await renderQualitativePage('fi', results, nomeA)
    await flushPromises()
    return user
  }
  /** The first dog's result saved elsewhere, as the socket's patch puts it on the page. */
  const decidedElsewhere = async (eventResult: EventResult, others: Record<string, EventResult> = {}) => {
    await act(() =>
      qualitativeStore?.set(
        adminEventRegistrationsAtom(nomeA.id),
        qualitativeRegistrations(nomeA, { ...others, 'run-1': eventResult }, {})
      )
    )
    await flushPromises()
  }

  it.each([
    ['sets SERT', {}, 'results.certificates.cert', { cert: true, resCert: false }],
    ['switches SERT to vara-SERT', { cert: true }, 'results.certificates.resCert', { cert: false, resCert: true }],
    ['switches vara-SERT to SERT', { resCert: true }, 'results.certificates.cert', { cert: true, resCert: false }],
    ['clears one', { cert: true }, 'results.certificateNone', { cert: false, resCert: false }],
  ])('%s with both fields named', async (_name, stored, option, sent) => {
    const user = await renderNomeA({ 'run-1': decided(stored) })

    await pick(user, option)
    await save(user)

    expect(lastSubmission()).toMatchObject({ basedOn: atStart, eventResult: { ...sent, resultCode: '1' }, id: 'run-1' })
  })

  it('leaves an unchanged certificate out of a save, and it stays on screen', async () => {
    const user = await renderNomeA({ 'run-1': decided({ cert: true }) })
    expect(field()).toHaveTextContent('results.certificates.cert')

    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'A2' }))
    await flushPromises()
    await save(user)

    expect(lastSubmission()?.eventResult).toMatchObject({ resultCode: '2' })
    expect(lastSubmission()?.eventResult).not.toHaveProperty('cert')
    expect(lastSubmission()?.eventResult).not.toHaveProperty('resCert')
  })

  it('has nothing to save once a picked certificate is taken back', async () => {
    const user = await renderNomeA({ 'run-1': decided() })

    await pick(user, 'results.certificates.cert')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeEnabled()
    await pick(user, 'results.certificateNone')

    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  it('asks for a dog of VOI in NOWT, and saves it with the round', async () => {
    const { user } = await renderScoringPage('fi', voiDogs(), voiEvent)
    await flushPromises()

    await pick(user, 'results.certificates.resCert')
    await save(user)

    expect(lastSubmission()?.eventResult).toEqual(expect.objectContaining({ cert: false, resCert: true, tasks: [] }))
  })

  it('does not ask in a class that awards none, nor in a format that has none', async () => {
    await renderScoringPage('fi')
    await flushPromises()
    expect(screen.queryByText('results.certificate')).not.toBeInTheDocument()
    cleanup()

    await renderQualitativePage('fi')
    await flushPromises()
    expect(screen.queryByText('results.certificate')).not.toBeInTheDocument()
  })

  it('lets a stored one be cleared, and nothing else be picked, where the class awards none', async () => {
    const eventResult: EventResult = { cert: true, tasks: [], updatedAt: atStart, updatedBy: 'Sihteeri' }
    const dogs = registrationsToEventWithStations.map((reg) => (reg.id === 'run-1' ? { ...reg, eventResult } : reg))
    const { user } = await renderScoringPage('fi', dogs)
    await flushPromises()

    expect(field('Toinen')).not.toBeInTheDocument()
    await user.click(within(rowFor('Ensimmainen')).getByRole('combobox', { name: 'results.certificate' }))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'results.certificateNone',
      'results.certificates.cert',
    ])
    await user.click(screen.getByRole('option', { name: 'results.certificateNone' }))
    await flushPromises()

    // Cleared by mistake, it can be chosen again until the clearing is saved.
    await pick(user, 'results.certificates.cert')
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    await pick(user, 'results.certificateNone')
    await save(user)

    expect(lastSubmission()?.eventResult).toMatchObject({ cert: false, resCert: false })
  })

  it("keeps a certificate a post's own view cannot save, says so, and saves it with the whole round", async () => {
    const { user } = await renderScoringPage('fi', voiDogs(), voiEvent)
    await flushPromises()
    await pick(user, 'results.certificates.cert')

    await pickScope(user, 'event.station 1')
    expect(field()).not.toBeInTheDocument()
    await save(user)

    expect(lastSubmission()).toMatchObject({ stationId: 'post-1' })
    expect(lastSubmission()?.eventResult).not.toHaveProperty('cert')
    expect(lastSubmission()?.eventResult).not.toHaveProperty('resCert')
    expect(screen.getByText('results.heldCertificate')).toBeInTheDocument()
    expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()

    await pickScope(user, 'results.scopeAll')
    expect(field()).toHaveTextContent('results.certificates.cert')
    await save(user)

    expect(lastSubmission()?.eventResult).toMatchObject({ cert: true, resCert: false })
  })

  it("holds nothing of a stored certificate a post's save leaves as it was", async () => {
    const stored: EventResult = { cert: true, tasks: [], updatedAt: atStart, updatedBy: 'Sihteeri' }
    const { user } = await renderScoringPage('fi', voiDogs(stored), voiEvent)
    await flushPromises()

    await pickScope(user, 'event.station 1')
    await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[0], '17')
    await save(user)

    expect(lastSubmission()).toMatchObject({ stationId: 'post-1' })
    expect(screen.queryByText('results.heldCertificate')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
  })

  describe("chosen before a post's save that also changed how the round ended (KOE-1491)", () => {
    const ended = (cause: 'illness' | 'injury'): EventResult => ({
      retirement: { cause, exercise: 1 },
      tasks: [{ exercise: 1, part: 0, points: 15, updatedAt: later, updatedBy: 'Sihteeri' }],
      updatedAt: later,
      updatedBy: 'Sihteeri',
    })
    const savePost = async () => {
      const { user } = await renderScoringPage('fi', voiDogs({ ...ended('injury'), retirement: undefined }), voiEvent)
      await flushPromises()
      await pick(user, 'results.certificates.cert')
      await pickScope(user, 'event.station 1')
      await user.click(within(rowFor('Ensimmainen')).getByRole('combobox', { name: /^results\.outcome\b/ }))
      await user.click(screen.getByRole('option', { name: 'results.retirement.injury' }))
      await flushPromises()
      await save(user)
      return user
    }
    /** The post's next save says nothing of the outcome, and the whole round's says the stored one. */
    const expectSettled = async (user: UserEvent, cause: string) => {
      expect(screen.getByText('results.heldCertificate')).toBeInTheDocument()
      const input = within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]
      await user.clear(input)
      await score(user, input, '17')
      await save(user)

      expect(lastSubmission()?.eventResult).toEqual({ tasks: [expect.objectContaining({ exercise: 1, points: 17 })] })
      expect(lastSubmission()).not.toHaveProperty('outcomeBasedOn')

      await pickScope(user, 'results.scopeAll')
      await save(user)

      expect(lastSubmission()?.eventResult).toMatchObject({ cert: true, retirement: { cause } })
    }

    it('leaves the outcome the save stored settled', async () => {
      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: ended('injury'), id: 'run-1' }],
        unchanged: [],
      })
      const user = await savePost()

      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: ended('injury'), id: 'run-1' }],
        unchanged: [],
      })
      await expectSettled(user, 'injury')
    })

    it('leaves the outcome that beat it settled, the dog left as stored', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
          conflicts: [{ id: 'run-1', stationId: 'post-1', stored: ended('illness'), submitted: ended('injury') }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      )
      const user = await savePost()
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: ended('illness'), id: 'run-1' }],
        unchanged: [],
      })
      await expectSettled(user, 'illness')
    })
  })

  describe("chosen before a post's save that a dispute over the scores stopped, the dog left as stored", () => {
    const scored = (points: number, at: Date, more: Partial<EventResult> = {}): EventResult => ({
      tasks: [{ exercise: 1, part: 0, points, updatedAt: at, updatedBy: 'Suorituspaikka 1' }],
      updatedAt: at,
      updatedBy: 'Suorituspaikka 1',
      ...more,
    })
    const firstScore = () => within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]
    /** The list may have got the version that beat the save over the socket, or not yet. */
    const leaveAsStored = async (
      stored: EventResult,
      { before, caughtUp = true, elsewhere }: { before?: EventResult; caughtUp?: boolean; elsewhere?: string }
    ) => {
      const { user } = await renderScoringPage('fi', voiDogs(before), voiEvent)
      await flushPromises()
      await pick(user, 'results.certificates.cert')
      if (elsewhere) await score(user, within(rowFor('Ensimmainen')).getAllByRole('textbox')[1], elsewhere)
      await pickScope(user, 'event.station 1')
      await user.clear(firstScore())
      await score(user, firstScore(), '17')
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
          conflicts: [{ id: 'run-1', stationId: 'post-1', stored, submitted: scored(17, later) }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      )
      await save(user)
      if (caughtUp) await act(() => scoringStore?.set(adminEventRegistrationsAtom(voiEvent.id), voiDogs(stored)))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()
      return user
    }

    describe.each([
      ['a dog with a result before the edit', { before: scored(15, atStart) }],
      ['a dog with no result before the edit', { before: undefined }],
      ['a list that has not caught up', { before: scored(15, atStart), caughtUp: false }],
    ])('%s', (_name, given) => {
      it('shows the stored score in both views, and saves the certificate on the current version', async () => {
        const user = await leaveAsStored(scored(18, later), given)

        expect(putEventResults).toHaveBeenCalledTimes(1)
        expect(screen.getByText('results.heldCertificate')).toBeInTheDocument()
        expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()
        expect(firstScore()).toHaveValue('18')

        await pickScope(user, 'results.scopeAll')
        expect(field()).toHaveTextContent('results.certificates.cert')
        expect(firstScore()).toHaveValue('18')
        await save(user)

        expect(lastSubmission()).toMatchObject({
          basedOn: later,
          eventResult: { cert: true, resCert: false, tasks: [{ exercise: 1, points: 18 }] },
        })
        expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
      })

      it('sends a score typed over the stored one on the current version', async () => {
        const user = await leaveAsStored(scored(18, later), given)

        await user.clear(firstScore())
        await score(user, firstScore(), '19')
        await save(user)

        expect(lastSubmission()).toMatchObject({
          basedOn: later,
          eventResult: { tasks: [{ exercise: 1, points: 19 }] },
          stationId: 'post-1',
        })
      })

      it('is still asked about when the stored result has another', async () => {
        const user = await leaveAsStored(scored(18, later, { resCert: true }), given)

        await pickScope(user, 'results.scopeAll')
        await save(user)

        expect(lastSubmission()?.basedOn).toEqual(given.before?.updatedAt)
        expect(lastSubmission()?.eventResult).toMatchObject({ cert: true, resCert: false })
      })
    })

    it('is held alone: a score typed at another post goes with the version turned down', async () => {
      const user = await leaveAsStored(scored(18, later), { before: scored(15, atStart), elsewhere: '8' })
      expect(screen.getByText('results.heldCertificate')).toBeInTheDocument()
      expect(screen.queryByText('results.heldScores')).not.toBeInTheDocument()

      await pickScope(user, 'results.scopeAll')
      expect(field()).toHaveTextContent('results.certificates.cert')
      expect(within(rowFor('Ensimmainen')).getAllByRole('textbox')[1]).toHaveValue('')
      await save(user)

      expect(lastSubmission()?.eventResult).toMatchObject({ cert: true })
      expect(lastSubmission()?.eventResult.tasks).toEqual([expect.objectContaining({ exercise: 1, points: 18 })])
    })

    it("is no part of the version a post's next score goes on after an undisputed save", async () => {
      const { user } = await renderScoringPage('fi', voiDogs(scored(15, atStart)), voiEvent)
      await flushPromises()
      await pick(user, 'results.certificates.cert')
      await pickScope(user, 'event.station 1')
      await user.clear(firstScore())
      await score(user, firstScore(), '17')
      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [{ eventResult: scored(17, later), id: 'run-1' }],
        unchanged: [],
      })
      await save(user)
      expect(screen.getByText('results.heldCertificate')).toBeInTheDocument()

      await user.clear(firstScore())
      await score(user, firstScore(), '19')
      await save(user)

      expect(lastSubmission()).toMatchObject({ basedOn: later, eventResult: { tasks: [{ points: 19 }] } })
    })

    it('leaves a result later than the one that beat the save on the row', async () => {
      const { user } = await renderScoringPage('fi', voiDogs(scored(15, atStart)), voiEvent)
      await flushPromises()
      await user.clear(firstScore())
      await score(user, firstScore(), '17')
      vi.mocked(putEventResults).mockImplementationOnce(async () => {
        const latest = scored(20, new Date('2021-02-10T10:06:00Z'))
        await scoringStore?.set(adminEventRegistrationsAtom(voiEvent.id), voiDogs(latest))
        throw new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
          conflicts: [{ id: 'run-1', stored: scored(18, later), submitted: scored(17, later) }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      })
      await save(user)
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(firstScore()).toHaveValue('20')
    })
  })

  it('keeps what another writer awarded during an edit of the result', async () => {
    const user = await renderNomeA({ 'run-1': decided({ result: 'NOME-A2' }) })
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'A1' }))
    await flushPromises()

    await decidedElsewhere(decided({ cert: true, result: 'NOME-A2' }, later))
    await save(user)

    expect(lastSubmission()?.basedOn).toEqual(later)
    expect(lastSubmission()?.eventResult).toMatchObject({ resultCode: '1' })
    expect(lastSubmission()?.eventResult).not.toHaveProperty('cert')
  })

  describe('on a row with an unsaved edit (KOE-1775)', () => {
    const editResult = async (stored: Partial<EventResult> = {}) => {
      const user = await renderNomeA({ 'run-1': decided({ result: 'NOME-A2', ...stored }) })
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A1' }))
      await flushPromises()
      return user
    }

    it('is the one another writer awarded, and goes with it when taken back', async () => {
      const user = await editResult()

      await decidedElsewhere(decided({ cert: true, result: 'NOME-A2' }, later))
      expect(field()).toHaveTextContent('results.certificates.cert')
      expect(within(rowFor('Ensimmainen')).getByLabelText('results.column.result')).toHaveTextContent('A1')

      // A further change of the secretary's does not make the certificate the secretary's own.
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A3' }))
      await flushPromises()
      await decidedElsewhere(decided({ result: 'NOME-A2' }, new Date('2021-02-10T10:10:00Z')))
      expect(field()).not.toHaveTextContent('results.certificates.cert')
      await save(user)

      expect(lastSubmission()?.eventResult).toMatchObject({ resultCode: '3' })
      expect(lastSubmission()?.eventResult).not.toHaveProperty('cert')
    })

    it('is none once another writer has taken away the one the row started with', async () => {
      const user = await editResult({ cert: true })

      await decidedElsewhere(decided({ result: 'NOME-A2' }, later))
      expect(field()).not.toHaveTextContent('results.certificates.cert')
      expect(field()).not.toHaveAccessibleDescription()
      await save(user)

      expect(lastSubmission()?.eventResult).not.toHaveProperty('cert')
    })

    it('can be cleared once it has come from another writer', async () => {
      const user = await editResult()

      await decidedElsewhere(decided({ cert: true, result: 'NOME-A2' }, later))
      await pick(user, 'results.certificateNone')
      expect(field()).not.toHaveTextContent('results.certificates.cert')
      await save(user)

      expect(lastSubmission()).toMatchObject({ basedOn: later, eventResult: { cert: false, resCert: false } })
    })

    it("is the secretary's own where the secretary changed it", async () => {
      const user = await renderNomeA({ 'run-1': decided() })

      await pick(user, 'results.certificates.cert')
      await decidedElsewhere(decided({ resCert: true }, later))
      expect(field()).toHaveTextContent('results.certificates.cert')

      // A further change keeps the start of the certificate, so the server still asks about it.
      await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'A3' }))
      await flushPromises()
      await save(user)

      expect(lastSubmission()).toMatchObject({ basedOn: atStart, eventResult: { cert: true, resCert: false } })
    })

    it('comes beside unsaved scores in NOWT', async () => {
      const { user } = await renderScoringPage('fi', voiDogs(), voiEvent)
      await flushPromises()
      const firstScore = () => within(rowFor('Ensimmainen')).getAllByRole('textbox')[0]
      await score(user, firstScore(), '17')

      const awarded: EventResult = { resCert: true, updatedAt: later, updatedBy: 'Toinen' }
      await act(() => scoringStore?.set(adminEventRegistrationsAtom(voiEvent.id), voiDogs(awarded)))
      await flushPromises()

      expect(field()).toHaveTextContent('results.certificates.resCert')
      expect(firstScore()).toHaveValue('17')
    })
  })

  describe('awarded otherwise by another writer during the edit', () => {
    const disputed = async () => {
      const user = await renderNomeA({ 'run-1': decided() })
      await pick(user, 'results.certificates.cert')
      const stored = decided({ resCert: true }, later)
      await decidedElsewhere(stored)
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
          conflicts: [{ id: 'run-1', stored, submitted: decided({ cert: true }, later) }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      )
      await save(user)
      return user
    }

    it('sends the version the edit started from, so the server asks', async () => {
      await disputed()

      expect(lastSubmission()?.basedOn).toEqual(atStart)
    })

    it("sends the secretary's on 'mine', based on the version that beat it", async () => {
      const user = await disputed()

      await user.click(screen.getByRole('radio', { name: /results\.conflictMine/ }))
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(putEventResults).toHaveBeenCalledTimes(2)
      expect(lastSubmission()).toMatchObject({ basedOn: later, eventResult: { cert: true, resCert: false } })
    })

    it("leaves the other on 'stored', and sends nothing", async () => {
      const user = await disputed()

      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(putEventResults).toHaveBeenCalledTimes(1)
      expect(field()).toHaveTextContent('results.certificates.resCert')
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })
  })

  it('says under the field what to check of what is on screen, and saves all the same', async () => {
    const user = await renderNomeA({ 'run-1': decided(), 'run-2': decided({ result: 'NOME-A2' }) })

    await pick(user, 'results.certificates.cert')
    expect(field()).toHaveAccessibleDescription('results.certificateWarning.tooFewDogs')
    await pick(user, 'results.certificates.cert', 'Toinen')

    expect(field()).toHaveAccessibleDescription(
      'results.certificateWarning.tooFewDogs results.certificateWarning.sameCertificate'
    )
    expect(field('Toinen')).toHaveAccessibleDescription(
      'results.certificateWarning.noFirstPrize results.certificateWarning.tooFewDogs results.certificateWarning.sameCertificate'
    )
    await save(user)

    expect(vi.mocked(putEventResults).mock.lastCall?.[1]).toHaveLength(2)
  })

  it('checks the placement of a NOWT dog by the scores on screen', async () => {
    const round = (points: number): EventResult => ({
      cert: points === 18,
      maxPoints: 40,
      points: points * 2,
      result: 'VOI1',
      tasks: [
        { exercise: 1, part: 0, points, updatedAt: atStart, updatedBy: 'Sihteeri' },
        { exercise: 2, part: 0, points, updatedAt: atStart, updatedBy: 'Sihteeri' },
      ],
      updatedAt: atStart,
      updatedBy: 'Sihteeri',
    })
    const oneExerciseEach: ConfirmedEvent = {
      ...voiEvent,
      stations: voiEvent.stations?.map((station) => ({ ...station, tasks: 1 })),
    }
    const dogs = voiDogs().map((reg) => ({ ...reg, eventResult: round(reg.id === 'run-1' ? 18 : 17) }))
    const { user } = await renderScoringPage('fi', dogs, oneExerciseEach)
    await flushPromises()
    expect(field()).not.toHaveAccessibleDescription(/otherPlacement/)

    for (const input of within(rowFor('Toinen')).getAllByRole('textbox')) {
      await user.clear(input)
      await score(user, input, '20')
    }

    expect(field()).toHaveAccessibleDescription(/otherPlacement/)
  })

  it('checks the stored certificates without a pick, and a picked one against them', async () => {
    const user = await renderNomeA({ 'run-1': decided(), 'run-2': decided({ cert: true }) })
    expect(field('Toinen')).toHaveAccessibleDescription('results.certificateWarning.tooFewDogs')

    await pick(user, 'results.certificates.cert')

    for (const dog of ['Ensimmainen', 'Toinen']) {
      expect(field(dog)).toHaveAccessibleDescription(/sameCertificate/)
    }
  })

  it('checks a certificate against one another writer gave a dog with an unsaved edit', async () => {
    const second = decided({ cert: true })
    const user = await renderNomeA({ 'run-1': decided({ result: 'NOME-A2' }), 'run-2': second })
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'A1' }))
    await flushPromises()
    expect(field('Toinen')).not.toHaveAccessibleDescription(/sameCertificate/)

    await decidedElsewhere(decided({ cert: true, result: 'NOME-A2' }, later), { 'run-2': second })

    expect(field('Toinen')).toHaveAccessibleDescription(/sameCertificate/)
    // The edited row shows it too (KOE-1775), so it says the same there, of the result the secretary picked.
    expect(field()).toHaveAccessibleDescription(
      'results.certificateWarning.tooFewDogs results.certificateWarning.sameCertificate'
    )
  })

  it('checks the certificate stored since in place of the one the edited row started with', async () => {
    const user = await renderNomeA({
      'run-1': decided({ cert: true, result: 'NOME-A2' }),
      'run-2': decided({ resCert: true }),
    })
    await user.click(within(rowFor('Ensimmainen')).getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'A1' }))
    await flushPromises()
    expect(field()).toHaveAccessibleDescription('results.certificateWarning.tooFewDogs')

    await decidedElsewhere(decided({ resCert: true, result: 'NOME-A2' }, later), {
      'run-2': decided({ resCert: true }),
    })

    expect(field()).toHaveTextContent('results.certificates.resCert')
    expect(field()).toHaveAccessibleDescription(/sameCertificate/)
    expect(field('Toinen')).toHaveAccessibleDescription(/sameCertificate/)
  })

  it('names the default judge with a certificate given to a dog that has none', async () => {
    const user = await renderNomeA({ 'run-1': decided() })

    await pick(user, 'results.certificates.cert')
    await save(user)

    expect(lastSubmission()?.eventResult.judge).toEqual(nomeA.judges[0])
  })

  it('cannot be changed while a save is under way', async () => {
    const user = await renderNomeA({ 'run-1': decided() })
    const answer = Promise.withResolvers<EventResultsResponse>()
    vi.mocked(putEventResults).mockReturnValueOnce(answer.promise)
    await pick(user, 'results.certificates.cert')
    await save(user)
    expect(field()).toHaveAttribute('aria-disabled', 'true')

    const saved = [{ eventResult: decided({ cert: true }, later), id: 'run-1' }]
    await act(async () => answer.resolve({ conflicts: [], saved, unchanged: [] }))
    await flushPromises()
    expect(field()).not.toHaveAttribute('aria-disabled')
  })

  it('cannot be changed once the trial is with the chief judge', async () => {
    const handedOver = { ...nomeA, kcState: { code: 1253, name: 'x', readAt: atStart } }
    await renderQualitativePage('fi', { 'run-1': decided({ cert: true }) }, handedOver)
    await flushPromises()

    expect(field()).toHaveAttribute('aria-disabled', 'true')
  })

  it('reads the prize of a NOWT dog off the scores as they are typed', async () => {
    const { user } = await renderScoringPage('fi', voiDogs(), voiEvent)
    await flushPromises()
    await pick(user, 'results.certificates.cert')
    expect(field()).toHaveAccessibleDescription(/noFirstPrize/)

    const inputs = within(rowFor('Ensimmainen')).getAllByRole('textbox')
    await score(user, inputs[0], '20')
    await score(user, inputs[1], '10')
    await score(user, inputs[2], '10')

    expect(field()).toHaveAccessibleDescription('results.certificateWarning.tooFewDogs')
  })

  it('reads a dog sent to Omakoira as changed once a certificate is saved', async () => {
    const kcResult = { at: atStart, by: 'Sihteeri', payloadHash: 'h', status: 'sent' as const }
    const answer = (status: KcDogStatus): KcPreviewResponse => ({
      blockers: [],
      dogs: [{ id: 'run-1', name: 'run-1', problems: [], regNo: 'run-1', status }],
    })
    vi.mocked(previewKennelliittoResults)
      .mockResolvedValueOnce(answer('unchanged'))
      .mockResolvedValueOnce(answer('changed'))
    const { user } = await renderQualitativePage('fi', { 'run-1': decided() }, nomeA, { 'run-1': { kcResult } })
    await flushPromises()
    const row = () => within(rowFor('Ensimmainen'))
    expect(row().getByText('results.kennelliitto.badge.sent')).toBeInTheDocument()

    vi.mocked(putEventResults).mockResolvedValueOnce({
      conflicts: [],
      saved: [{ eventResult: decided({ cert: true }, later), id: 'run-1' }],
      unchanged: [],
    })
    await pick(user, 'results.certificates.cert')
    await save(user)
    act(() => vi.advanceTimersByTime(KC_DOGS_REREAD_MS))
    await flushPromises()

    expect(row().getByText('results.kennelliitto.badge.changed')).toBeInTheDocument()
  })
})
