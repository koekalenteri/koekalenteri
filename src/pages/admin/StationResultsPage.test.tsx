import type { UserEvent } from '@testing-library/user-event'
import type { RouteObject } from 'react-router'
import type { TestStore } from 'test-utils/AtomProvider'
import type { Language } from '../../i18n'
import type { ConfirmedEvent, EventType, Registration } from '../../types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { act, cleanup, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates } from '../../__mockData__/events'
import { eventWithStations, registrationsToEventWithStations } from '../../__mockData__/resultsEvent'
import { putEvent } from '../../api/event'
import { APIError } from '../../api/http'
import { getRegistrations, previewKennelliittoResults, putEventResults } from '../../api/registration'
import theme from '../../assets/Theme'
import { locales } from '../../i18n'
import { Path } from '../../routeConfig'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { describeInLanguage } from '../../test-utils/language'
import { DataMemoryRouter, flushPromises, renderSuspendedWithUserEvents, TEST_ID_TOKEN } from '../../test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import { idTokenAtom } from '../state'
import StationResultsPage from './StationResultsPage'
import {
  adminEventRegistrationsAtom,
  adminEventRegistrationsReloadAtom,
  adminEventsAtom,
  adminEventTypesAtom,
} from './state'

vi.mock('../../api/user')
vi.mock('../../api/event')
vi.mock('../../api/eventType')
vi.mock('../../hooks/useEventSubscription', () => ({ useEventSubscription: vi.fn(() => ({ viewers: [] })) }))
vi.mock('../../api/judge')
vi.mock('../../api/official')
vi.mock('../../api/organizer')
vi.mock('../../api/registration')
vi.mock('../../api/station')

const renderPage = (language: Language, stationId: string) => {
  const routes: RouteObject[] = [{ element: <StationResultsPage />, path: Path.admin.stationResults() }]

  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <Provider initializeState={({ set }) => set(idTokenAtom, TEST_ID_TOKEN)}>
          <Suspense fallback={<div>loading...</div>}>
            <AppSnackbarProvider>
              <DataMemoryRouter
                initialEntries={[Path.admin.stationResults(eventWithStaticDates.id, stationId)]}
                routes={routes}
              />
            </AppSnackbarProvider>
          </Suspense>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
}

/** The store of the last post page rendered: what a reconnect's read writes lands here. */
let stationStore: TestStore | undefined

/** The post's own screen, on a course that exists and has dogs queued for it. */
const renderStation = (
  language: Language,
  stationId = 'post-2',
  event = eventWithStations,
  eventTypes?: EventType[]
) => {
  const routes: RouteObject[] = [{ element: <StationResultsPage />, path: Path.admin.stationResults() }]

  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
        <Provider
          initializeState={(store) => {
            stationStore = store
            store.set(idTokenAtom, TEST_ID_TOKEN)
            store.set(adminEventsAtom, [event])
            store.set(adminEventRegistrationsAtom(event.id), registrationsToEventWithStations)
            if (eventTypes) void store.set(adminEventTypesAtom, eventTypes)
          }}
        >
          <Suspense fallback={<div>loading...</div>}>
            <AppSnackbarProvider>
              <DataMemoryRouter initialEntries={[Path.admin.stationResults(event.id, stationId)]} routes={routes} />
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
 * A NOME-B: the same dogs, but no course laid out, because the format runs its day at one post that
 * nobody configures. Its own screen is the implicit post, numbered 1.
 */
const singlePostEvent: ConfirmedEvent = { ...eventWithStations, eventType: 'NOME-B', stations: undefined }

/** Enter a score and let the debounced change land before anything else happens. */
const score = async (user: UserEvent, input: HTMLElement, points: string) => {
  await user.type(input, points)
  await flushPromises()
}

/** The list of a trial's registrations as the page reads it again: the call without a cursor, which answers the whole list. */
const listRegistrations =
  vi.mocked<(eventId: string, token: string, signal?: AbortSignal) => Promise<Registration[]>>(getRegistrations)

describe('StationResultsPage', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  it('copies the tokenized station link for sharing', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language)
    await flushPromises()

    // Defined after render on purpose: userEvent's setup installs its own clipboard stub, and this
    // must land on top of it to observe the page's write.
    const writeText = vi.fn()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    await user.click(screen.getByRole('button', { name: 'results.copyLiveEntryLink' }))
    await flushPromises()

    const { getStationLink } = await import('../../api/station')
    expect(getStationLink).toHaveBeenCalledWith('test-results', 'post-2', TEST_ID_TOKEN)
    // The mock mints `token-<stationId>`; what lands on the clipboard is the shareable public path.
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('/live-entry/test-results/post-2/access/token-post-2')
    )
  })

  it('opens on the implicit post of a format that lays out no course', async () => {
    const { i18n } = useTranslation()
    await renderStation(i18n.language as Language, '1', singlePostEvent)
    await flushPromises()

    // Nothing is stored for the post, yet the day is run from here: the queue is up and the link is
    // there to hand out.
    expect(screen.getByRole('button', { name: '1 Ensimmainen' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'results.copyLiveEntryLink' })).toBeInTheDocument()
  })

  it('writes the implicit post onto the event when its link is revoked, so the version has a home', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language, '1', singlePostEvent)
    await flushPromises()
    // The mock store knows nothing of this event; the save only has to be observed, not stored.
    vi.mocked(putEvent).mockResolvedValueOnce(singlePostEvent)

    await user.click(screen.getByRole('button', { name: 'results.revokeLiveEntryLink' }))
    await flushPromises()

    expect(putEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: singlePostEvent.id,
        stations: [{ date: singlePostEvent.startDate, id: '1', number: 1, tokenVersion: 2 }],
      }),
      TEST_ID_TOKEN
    )
  })

  it("writes the phases of a B trial's day onto its post, as the secretary types them", async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language, '1', singlePostEvent)
    await flushPromises()
    vi.mocked(putEvent).mockResolvedValueOnce(singlePostEvent)

    await user.type(screen.getByLabelText('liveStatus.phases'), 'Markkeeraus, Haku')
    await user.tab()
    await flushPromises()

    expect(putEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        stations: [expect.objectContaining({ id: '1', phases: ['Markkeeraus', 'Haku'] })],
      }),
      TEST_ID_TOKEN
    )
  })

  it('marks a dog as done the moment its result is stored, so the post does not score it twice', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language, '1', singlePostEvent)
    await flushPromises()
    const judge = { id: 223, name: 'Tuomari 2' }
    vi.mocked(putEventResults).mockResolvedValueOnce({
      conflicts: [],
      saved: [{ eventResult: { judge, result: 'ALO1', updatedAt: new Date(), updatedBy: 'x' }, id: 'run-1' }],
      unchanged: [],
    })

    await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
    await user.click(screen.getByLabelText('results.column.result'))
    await user.click(screen.getByRole('option', { name: 'ALO1' }))
    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(screen.getByRole('button', { name: '1 Ensimmainen' })).toHaveClass('MuiChip-filled')
    expect(screen.getByRole('button', { name: '2 Toinen' })).toHaveClass('MuiChip-outlined')
  })

  describe('a form open while the row moves (KOE-1701)', () => {
    const judge = { id: 223, name: 'Tuomari 2' }
    const scoredAt = (exercise: number, points: number, updatedAt: Date) => ({
      exercise,
      judge,
      part: 0,
      points,
      updatedAt,
      updatedBy: 'x',
    })
    const readAt = new Date('2021-02-10T10:00:00Z')
    const savedAt = new Date('2021-02-10T10:05:00Z')
    /** One dog that does two exercises at post 1. */
    const twiceAtPost: ConfirmedEvent = {
      ...eventWithStations,
      rotations: [
        {
          class: 'ALO',
          exercises: [{ stationId: 'post-1' }, { stationId: 'post-1' }],
          firstNumber: 1,
          lastNumber: 8,
        },
      ],
    }
    const onlyFirstDog = (eventResult?: Registration['eventResult']) =>
      act(() =>
        stationStore?.set(
          adminEventRegistrationsAtom(eventWithStations.id),
          registrationsToEventWithStations.slice(0, 1).map((reg) => ({ ...reg, eventResult }))
        )
      )
    const save = async (user: UserEvent) => {
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()
    }

    it('keeps the score just saved, and bases the next on its version, when the same dog comes next', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockClear()
      const { user } = await renderStation(i18n.language as Language, 'post-1', twiceAtPost)
      await flushPromises()
      await onlyFirstDog()
      await flushPromises()
      vi.mocked(putEventResults).mockResolvedValueOnce({
        conflicts: [],
        saved: [
          {
            eventResult: { tasks: [scoredAt(1, 15, savedAt)], updatedAt: savedAt, updatedBy: 'x' },
            id: 'run-1',
          },
        ],
        unchanged: [],
      })

      await user.click(screen.getAllByRole('button', { name: /^1 Ensimmainen/ })[0])
      await score(user, screen.getAllByRole('textbox')[0], '15')
      await save(user)
      await score(user, screen.getAllByRole('textbox')[0], '12')
      await save(user)

      expect(putEventResults).toHaveBeenLastCalledWith(
        eventWithStations.id,
        [
          expect.objectContaining({
            basedOn: savedAt,
            eventResult: expect.objectContaining({
              tasks: expect.arrayContaining([
                expect.objectContaining({ exercise: 1, points: 15 }),
                expect.objectContaining({ exercise: 2, points: 12 }),
              ]),
            }),
          }),
        ],
        expect.anything()
      )
    })

    it('sends the version the form was opened on when the socket brings another score at the post', async () => {
      const { i18n } = useTranslation()
      vi.mocked(putEventResults).mockClear()
      const { user } = await renderStation(i18n.language as Language, 'post-1')
      await flushPromises()
      const atStart = { tasks: [scoredAt(1, 15, readAt)], updatedAt: readAt, updatedBy: 'x' }
      await onlyFirstDog(atStart)
      await flushPromises()

      await user.click(screen.getByRole('button', { name: /^1 Ensimmainen/ }))
      await onlyFirstDog({ tasks: [scoredAt(1, 18, savedAt)], updatedAt: savedAt, updatedBy: 'x' })
      await flushPromises()
      await save(user)

      expect(putEventResults).toHaveBeenLastCalledWith(
        eventWithStations.id,
        [expect.objectContaining({ basedOn: readAt, id: 'run-1' })],
        expect.anything()
      )
    })
  })

  it('leads back to the results page the secretary came from', async () => {
    const { i18n } = useTranslation()
    await renderStation(i18n.language as Language)
    await flushPromises()

    expect(screen.getByRole('link', { name: 'results.backToResults' })).toHaveAttribute(
      'href',
      Path.admin.results(eventWithStations.id)
    )
  })

  it('titles a one-post trial as the results page does, with the trial beneath (KOE-1699)', async () => {
    await renderStation('fi', 'post-2', { ...eventWithStations, eventType: 'NOME-B' })
    await flushPromises()

    expect(screen.getByRole('heading', { level: 1, name: 'results.title' })).toBeInTheDocument()
    expect(screen.getByText(/ NOME-B test Tuloskoe$/)).toBeInTheDocument()
  })

  it('titles a trial of many posts by the post (KOE-1699)', async () => {
    await renderStation('fi')
    await flushPromises()

    expect(screen.getByRole('heading', { level: 1, name: 'event.station 2' })).toBeInTheDocument()
  })

  it('says which trial this is: its day, type, place and name (KOE-1699)', async () => {
    await renderStation('fi')
    await flushPromises()

    const line = `${eventWithStations.eventType} ${eventWithStations.location} ${eventWithStations.name}`
    expect(screen.getByText(new RegExp(`^dateFormat\\.datespan.* ${line}$`))).toBeInTheDocument()
  })

  it('will not open on a post the event does not have', async () => {
    const { i18n } = useTranslation()
    await renderPage(i18n.language as Language, 'no-such-post')
    await flushPromises()

    // The post is part of the address, so a stale link must not land on an empty scoring screen.
    expect(screen.getByText('error.eventNotFound')).toBeInTheDocument()
  })

  // The post's screen names the trial the way the results page does: in English for a secretary
  // browsing in English where an English name is kept (KOE-1453), the event type when it has no name.
  const namedStations: ConfirmedEvent = {
    ...eventWithStations,
    kcGuid: undefined,
    kcId: undefined,
    names: { en: 'Results trial' },
  }

  it('names the trial in Finnish in a Finnish view', async () => {
    await renderStation('fi', 'post-2', namedStations)
    await flushPromises()

    expect(screen.getByText(/ Tuloskoe$/)).toBeInTheDocument()
  })

  describeInLanguage('en', () => {
    it.each([
      ['its English name', namedStations, / Results trial$/],
      [
        'its Finnish name when it has no English one',
        { ...eventWithStations, kcGuid: undefined, kcId: undefined },
        / Tuloskoe$/,
      ],
      [
        'its type and place when it has no name',
        { ...eventWithStations, kcGuid: undefined, kcId: undefined, name: '' },
        / NOWT test$/,
      ],
    ])('names the trial by %s', async (_case, event, expected) => {
      await renderStation('en', 'post-2', event)
      await flushPromises()

      expect(screen.getByText(expected)).toBeInTheDocument()
    })
  })

  it('marks a trial that is linked to Kennelliitto, by its GUID', async () => {
    await renderStation('fi', 'post-2', { ...eventWithStations, kcGuid: '2b81e6a1-559b-407c-87c7-b8a9b89b1987' })
    await flushPromises()

    expect(screen.getByText('event.kcGuidLinked')).toBeInTheDocument()
  })

  it('does not take the old kcId alone for a link', async () => {
    await renderStation('fi', 'post-2', { ...eventWithStations, kcGuid: undefined, kcId: 451859 })
    await flushPromises()

    expect(screen.queryByText('event.kcGuidLinked')).not.toBeInTheDocument()
    expect(screen.queryByText(/451859/)).not.toBeInTheDocument()
  })

  it('names the post and queues the dogs due through it', async () => {
    const { i18n } = useTranslation()
    await renderStation(i18n.language as Language)
    await flushPromises()

    expect(screen.getByText(/event\.station/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1 Ensimmainen' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2 Toinen' })).toBeInTheDocument()
    // A reserve that was never called up is not in anyone's queue.
    expect(screen.queryByRole('button', { name: /Varalla/ })).not.toBeInTheDocument()
  })

  it('scores only the tasks its own post sets', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language)
    await flushPromises()

    await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
    await flushPromises()

    // Post 2 splits its 20 points in two. Post 1's task belongs to whoever is standing there.
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
  })

  it('withholds the prize, which depends on posts it cannot see', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language)
    await flushPromises()

    await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
    await flushPromises()
    await score(user, screen.getAllByRole('textbox')[0], '10')

    // A partial figure here would read as a verdict, and it would be the wrong one.
    expect(screen.queryByText('ALO1')).not.toBeInTheDocument()
    expect(screen.queryByText(/results\.runningTotal/)).not.toBeInTheDocument()
  })

  it('keeps the points being entered when a reconnect reads the list again (KOE-1698)', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language)
    await flushPromises()

    await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
    await flushPromises()
    await score(user, screen.getAllByRole('textbox')[0], '10')

    listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations.map((row) => ({ ...row })))
    await act(async () => {
      await stationStore?.set(adminEventRegistrationsReloadAtom, eventWithStations.id)
    })
    await flushPromises()

    expect(screen.getByRole('heading', { name: /Ensimmainen/ })).toBeInTheDocument()
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('10')
  })

  it('moves on to the next dog that has not been through, since at a post the queue is the job', async () => {
    const { i18n } = useTranslation()
    const { user } = await renderStation(i18n.language as Language)
    await flushPromises()

    await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
    await flushPromises()
    await score(user, screen.getAllByRole('textbox')[0], '10')
    await score(user, screen.getAllByRole('textbox')[1], '10')

    await user.click(screen.getByRole('button', { name: 'results.save' }))
    await flushPromises()

    expect(putEventResults).toHaveBeenCalledOnce()
    // Scoped to this post, so the save cannot carry away what another post recorded for the same dog.
    const [, submissions] = vi.mocked(putEventResults).mock.lastCall ?? []
    expect(submissions?.[0]).toMatchObject({ id: 'run-1', stationId: 'post-2' })

    // The dog just scored is behind us; the screen is already on the next one in the queue.
    expect(screen.getByRole('heading', { name: /Toinen/ })).toBeInTheDocument()
  })
  describe('a save that is refused', () => {
    const pickFirstDog = async (user: UserEvent) => {
      await user.click(screen.getByRole('button', { name: '1 Ensimmainen' }))
      await user.click(screen.getByLabelText('results.column.result'))
      await user.click(screen.getByRole('option', { name: 'ALO1' }))
      await user.click(screen.getByRole('button', { name: 'results.save' }))
      await flushPromises()
    }

    it('reads the state when the trial turns out to be handed over, so an open post page does not stay editable', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 423 }), { error: 'resultsLocked' })
      )
      const { user } = await renderStation('fi', '1', singlePostEvent)
      await flushPromises()
      // The page read the state when it opened; only the read the refused save makes counts here.
      vi.mocked(previewKennelliittoResults).mockClear()

      await pickFirstDog(user)

      expect(screen.getByText('results.kennelliitto.lockedSave')).toBeInTheDocument()
      expect(previewKennelliittoResults).toHaveBeenCalledWith(
        eventWithStations.id,
        [],
        expect.anything(),
        undefined,
        undefined
      )
    })

    it('keeps the scores on screen when a dog is gone, reads the list again and lets another dog be picked', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 422, statusText: 'Unprocessable' }), 'did not run')
      )
      expectConsoleOutput(/reportError .*422/)
      vi.mocked(getRegistrations).mockClear()
      // The list read again still has both dogs.
      listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations)
      const { user } = await renderStation('fi', '1', singlePostEvent)
      await flushPromises()

      await pickFirstDog(user)

      expect(screen.getByText('results.saveFailed')).toBeInTheDocument()
      expect(getRegistrations).toHaveBeenCalledTimes(1)
      // The result chosen is still there, and so is the next dog of the queue to pick.
      expect(screen.getByLabelText('results.column.result')).toHaveTextContent('ALO1')
      expect(screen.getByRole('button', { name: '2 Toinen' })).toBeInTheDocument()
    })

    it("folds the other writer's version into the row on choosing it, without reading the list (KOE-1697)", async () => {
      const at = '2026-09-12T10:05:00.000Z'
      const judge = { id: 223, name: 'Tuomari 2' }
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409 }), {
          conflicts: [
            {
              id: 'run-1',
              stored: { judge, result: 'ALO2', updatedAt: at, updatedBy: 'Toinen sihteeri' },
              submitted: { judge, result: 'ALO1', updatedAt: at, updatedBy: 'Sihteeri' },
            },
          ],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      )
      vi.mocked(getRegistrations).mockClear()
      const { i18n } = useTranslation()
      const { user } = await renderStation(i18n.language as Language, '1', singlePostEvent)
      await flushPromises()

      await pickFirstDog(user)
      expect(screen.getByText('results.conflictTitle')).toBeInTheDocument()
      // The modal hides the page from the accessibility tree while it is up.
      expect(screen.getByRole('button', { hidden: true, name: '1 Ensimmainen' })).toHaveClass('MuiChip-outlined')

      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      expect(screen.queryByText('results.conflictTitle')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '1 Ensimmainen' })).toHaveClass('MuiChip-filled')
      expect(getRegistrations).not.toHaveBeenCalled()
    })

    it('leaves a result later than the one that beat the save on the row (KOE-1707)', async () => {
      const judge = { id: 223, name: 'Tuomari 2' }
      const version = (result: string, at: string) => ({
        judge,
        result,
        updatedAt: new Date(at),
        updatedBy: 'Toinen sihteeri',
      })
      const latest = version('ALO3', '2026-09-12T10:06:00.000Z')
      const beat = version('ALO2', '2026-09-12T10:05:00.000Z')
      vi.mocked(putEventResults).mockImplementationOnce(async () => {
        await stationStore?.set(
          adminEventRegistrationsAtom(singlePostEvent.id),
          registrationsToEventWithStations.map((reg) => (reg.id === 'run-1' ? { ...reg, eventResult: latest } : reg))
        )
        throw new APIError(new Response(null, { status: 409 }), {
          conflicts: [{ id: 'run-1', stored: beat, submitted: beat }],
          error: 'resultConflict',
          saved: [],
          unchanged: [],
        })
      })
      const { i18n } = useTranslation()
      const { user } = await renderStation(i18n.language as Language, '1', singlePostEvent)
      await flushPromises()

      await pickFirstDog(user)
      await user.click(screen.getByRole('button', { name: 'results.conflictResolve' }))
      await flushPromises()

      const stored = await stationStore?.get(adminEventRegistrationsAtom(singlePostEvent.id))
      expect(stored?.find(({ id }) => id === 'run-1')?.eventResult).toEqual(latest)
    })

    it('says the running order changed and reads the list again, letting go of the dog (KOE-1694)', async () => {
      vi.mocked(putEventResults).mockRejectedValueOnce(
        new APIError(new Response(null, { status: 409 }), { error: 'staleData', message: 'layout changed' })
      )
      vi.mocked(getRegistrations).mockClear()
      listRegistrations.mockResolvedValueOnce(registrationsToEventWithStations)
      const { user } = await renderStation('fi', '1', singlePostEvent)
      await flushPromises()

      await pickFirstDog(user)

      expect(screen.getByText('results.layoutChanged')).toBeInTheDocument()
      expect(getRegistrations).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
    })
  })

  describe('a trial handed to the chief judge (KOE-1140)', () => {
    const handedOver: ConfirmedEvent = {
      ...eventWithStations,
      kcState: { code: 1253, name: 'x', readAt: new Date('2021-02-10T12:00:00Z') },
    }

    it('says so in the words of a page that can read the state, and reads it when it opens', async () => {
      vi.mocked(previewKennelliittoResults).mockClear()
      await renderStation('fi', 'post-2', handedOver)
      await flushPromises()

      expect(screen.getByText('results.kennelliitto.lockedPost')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'results.save' })).toBeDisabled()
      // A judge who has sent the trial back opens the post again without anyone asking for it.
      expect(previewKennelliittoResults).toHaveBeenCalledTimes(1)
      expect(previewKennelliittoResults).toHaveBeenCalledWith(
        eventWithStations.id,
        [],
        expect.anything(),
        undefined,
        undefined
      )
    })

    it('reads the state of a trial stored open when it opens, so a trial handed over in Omakoira locks the post too (KOE-1222)', async () => {
      vi.mocked(previewKennelliittoResults).mockClear()
      await renderStation('fi')
      await flushPromises()

      expect(previewKennelliittoResults).toHaveBeenCalledTimes(1)
      expect(previewKennelliittoResults).toHaveBeenCalledWith(
        eventWithStations.id,
        [],
        expect.anything(),
        undefined,
        undefined
      )
    })

    it('asks nothing of Kennelliitto for a trial of a type it does not know (KOE-1222)', async () => {
      const at = new Date('2021-02-10T12:00:00Z')
      const unofficial: EventType = {
        active: true,
        createdAt: at,
        createdBy: 'test',
        description: { en: '', fi: '', sv: '' },
        eventType: 'TEST1',
        modifiedAt: at,
        modifiedBy: 'test',
        official: false,
      }
      vi.mocked(previewKennelliittoResults).mockClear()
      await renderStation('fi', 'post-2', { ...eventWithStations, eventType: 'TEST1' }, [unofficial])
      await flushPromises()

      expect(screen.getByRole('button', { name: 'results.save' })).toBeInTheDocument()
      expect(previewKennelliittoResults).not.toHaveBeenCalled()
    })
  })
})
