import type { DayKey, DogEvent } from '@/types'
import type { Language } from '../../i18n'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { act, fireEvent, screen } from '@testing-library/react'
import { createStore } from 'jotai'
import { Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { MemoryRouter } from 'react-router'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithEntryNotYetOpen } from '@/__mockData__/events'
import { putEvent } from '@/api/event'
import { addDays } from '@/lib/day'
import { copyDogEvent } from '@/lib/event'
import { idTokenAtom } from '@/pages/state'
import theme from '../../assets/Theme'
import { locales } from '../../i18n'
import {
  flushPromises,
  renderSuspended,
  renderSuspendedWithUserEvents,
  runPendingTimers,
  TEST_ID_TOKEN,
} from '../../test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import EventCreatePage from './EventCreatePage'
import { adminNewEventAtom } from './state'

vi.mock('../../api/event')
vi.mock('../../api/eventType')
vi.mock('../../api/judge')
vi.mock('../../api/location')
vi.mock('../../api/official')
vi.mock('../../api/organizer')
vi.mock('../../api/registration')
vi.mock('../../api/user')

describe('EventEditPage', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(runPendingTimers)
  afterAll(() => vi.useRealTimers())

  it('initializes a new event with an unpublished start list', async () => {
    const event = await createStore().get(adminNewEventAtom)

    expect(event.startListPublished).toBe(false)
  })

  it('renders properly when creating a new event', async () => {
    const { i18n } = useTranslation()
    const language = i18n.language as Language

    const eventDate: DayKey = '2021-04-23'
    const defaultValue = await createStore().get(adminNewEventAtom)
    const initialValue: typeof defaultValue = {
      ...defaultValue,
      cost: { normal: 0 },
      endDate: eventDate,
      entryEndDate: '2021-04-09',
      entryStartDate: '2021-03-23',
      startDate: eventDate,
    }

    await renderSuspended(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
          <Provider initializeState={({ set }) => set(adminNewEventAtom, initialValue)}>
            <MemoryRouter>
              <Suspense fallback={<div>loading...</div>}>
                <AppSnackbarProvider>
                  <EventCreatePage />
                </AppSnackbarProvider>
              </Suspense>
            </MemoryRouter>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )
    await flushPromises()
    expect(screen.getByRole('group', { name: 'event.startDate' })).toHaveTextContent('23.04.2021')
    expect(screen.getByRole('group', { name: 'event.endDate' })).toHaveTextContent('23.04.2021')
  })

  /** The create page holding a new event that is ready to save, so Tallenna is enabled from the start. */
  const renderReadyToSave = () =>
    renderSuspendedWithUserEvents(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider
            initializeState={({ set }) => {
              set(idTokenAtom, TEST_ID_TOKEN)
              set(adminNewEventAtom, { ...eventWithEntryNotYetOpen, id: '', name: '' })
            }}
          >
            <MemoryRouter>
              <Suspense fallback={<div>loading...</div>}>
                <AppSnackbarProvider>
                  <EventCreatePage />
                </AppSnackbarProvider>
              </Suspense>
            </MemoryRouter>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>,
      undefined,
      { advanceTimers: vi.advanceTimersByTime }
    )

  // KOE-1483: each change was merged into the event of the last render, so the second of two changes
  // arriving before the form rendered again put back the event without the first.
  it('keeps both of two changes that reach the form before it renders again', async () => {
    const { user } = await renderReadyToSave()
    await flushPromises()

    fireEvent.change(screen.getByLabelText('event.name (locale.fi)'), { target: { value: 'Syyskoe' } })
    fireEvent.change(screen.getByLabelText('event.name (locale.en)'), { target: { value: 'Autumn trial' } })
    // Both fields' debounces run out in one go, before React has rendered either change.
    act(() => {
      vi.advanceTimersByTime(300)
    })
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()

    expect(putEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Syyskoe', names: { en: 'Autumn trial' } }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  // KOE-1483: the name reaches the form 300 ms after the last key, and Tallenna pressed sooner saved
  // the event without it.
  it('saves a name typed just before Tallenna', async () => {
    const { user } = await renderReadyToSave()
    await flushPromises()

    await user.type(screen.getByLabelText('event.name (locale.fi)'), 'Syyskoe')
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()

    expect(putEvent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Syyskoe' }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  // KOE-1776: a contact detail and the location reached the form 100 ms after the last key, and Tallenna
  // pressed sooner saved the event with the old value.
  it.each(['name', 'email', 'phone'] as const)('saves a contact %s typed just before Tallenna', async (field) => {
    const { user } = await renderReadyToSave()
    await flushPromises()

    await user.click(screen.getByRole('button', { name: 'event.contactInfo' }))
    const [, secretaryField] = screen.getAllByRole('textbox', { name: `contact.${field}` })
    await user.clear(secretaryField)
    await user.type(secretaryField, 'typed last')
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()

    expect(putEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        contactInfo: expect.objectContaining({ secretary: expect.objectContaining({ [field]: 'typed last' }) }),
      }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  it('saves a location typed just before Tallenna', async () => {
    const { user } = await renderReadyToSave()
    await flushPromises()

    const location = screen.getByRole('combobox', { name: 'event.location' })
    await user.clear(location)
    await user.type(location, 'Kemi')
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()

    expect(putEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ location: 'Kemi' }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  /** The first section of a date field, a group of per-section spinbuttons: a pasted day fills them all. */
  const firstSection = (label: string) => {
    const section = screen.getByRole('group', { name: label }).querySelector<HTMLElement>('[role="spinbutton"]')
    if (!section) throw new Error(`Day section of ${label} not found`)
    return section
  }

  // KOE-1779: a day reached the form 100 ms after the last key, and Tallenna pressed sooner saved the
  // event with the old one.
  it.each([
    ['event.startDate', 'startDate', -1],
    ['event.endDate', 'endDate', 1],
    ['event.entryStart', 'entryStartDate', 1],
    ['event.entryEnd', 'entryEndDate', -1],
  ] as const)('saves the day typed into %s just before Tallenna', async (label, prop, change) => {
    const { user } = await renderReadyToSave()
    await flushPromises()
    if (prop.startsWith('entry')) await user.click(screen.getByRole('button', { name: 'event.entrySectionTitle' }))

    const day = addDays(eventWithEntryNotYetOpen[prop] ?? eventWithEntryNotYetOpen.startDate, change)
    await user.click(firstSection(label))
    await user.keyboard('{Control>}a{/Control}')
    await user.paste(day.split('-').reverse().join('.'))
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()

    expect(putEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ [prop]: day }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  /** The copy on the create page, its start moved on the form to `start`, and saved, `atOnce` with no pause between. */
  const saveCopyMovedTo = async (copy: DogEvent, start: DayKey, { atOnce = false } = {}) => {
    const { user } = await renderSuspendedWithUserEvents(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider
            initializeState={({ set }) => {
              set(idTokenAtom, TEST_ID_TOKEN)
              set(adminNewEventAtom, copy)
            }}
          >
            <MemoryRouter>
              <Suspense fallback={<div>loading...</div>}>
                <AppSnackbarProvider>
                  <EventCreatePage />
                </AppSnackbarProvider>
              </Suspense>
            </MemoryRouter>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>,
      undefined,
      { advanceTimers: vi.advanceTimersByTime }
    )
    await flushPromises()

    await user.click(firstSection('event.startDate'))
    await user.keyboard('{Control>}a{/Control}')
    await user.paste(start.split('-').reverse().join('.'))
    if (!atOnce) await flushPromises()
    await user.click(screen.getByRole('button', { name: 'save' }))
    await flushPromises()
  }

  // KOE-1741: a copy is saved as a new event, which has no stored posts for the save to move, so a start
  // changed on the form moves the copy's posts as it moves the classes. The save then keeps them all.
  // Saved at once the days move the same, and once (KOE-1779).
  it.each([
    ['chosen on the form', false],
    ['typed just before Tallenna', true],
  ])('saves the posts, classes and end of a copy on the start %s', async (_, atOnce) => {
    const source: DogEvent = {
      ...eventWithEntryNotYetOpen,
      rotations: [{ class: 'AVO', exercises: [{ stationId: 'post-1' }] }],
      stations: [
        { date: eventWithEntryNotYetOpen.startDate, id: 'post-1', number: 1 },
        { date: eventWithEntryNotYetOpen.endDate, id: 'post-2', number: 1 },
      ],
    }
    const copy = copyDogEvent(source)
    const start = addDays(copy.startDate, 7)
    await saveCopyMovedTo(copy, start, { atOnce })

    expect(putEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        classes: [expect.objectContaining({ class: 'AVO', date: start })],
        endDate: addDays(start, 1),
        rotations: source.rotations,
        startDate: start,
        stations: [
          { date: start, id: 'post-1', number: 1 },
          { date: addDays(start, 1), id: 'post-2', number: 1 },
        ],
      }),
      expect.anything(),
      undefined,
      undefined
    )
  })

  // KOE-1752: the day groups, the places per day and the counted days of a copy move with a start chosen
  // on the form before the first save, as its classes and posts do.
  it('saves the day groups, places per day and counted days of a copy on the start chosen on the form', async () => {
    const first = eventWithEntryNotYetOpen.startDate
    const second = eventWithEntryNotYetOpen.endDate
    const source: DogEvent = {
      ...eventWithEntryNotYetOpen,
      classes: [],
      dates: [
        { date: first, time: 'kp' },
        { date: second, time: 'ap' },
        { date: second, time: 'ip' },
      ],
      eventType: 'NOU',
      places: 30,
      placesPerDay: { [first]: 10, [second]: 20 },
      teamCompetition: { days: [second], litters: true },
    }
    const copy = copyDogEvent(source)
    const start = addDays(copy.startDate, 7)
    const next = addDays(start, 1)
    await saveCopyMovedTo(copy, start)

    expect(putEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        dates: [
          { date: start, time: 'kp' },
          { date: next, time: 'ap' },
          { date: next, time: 'ip' },
        ],
        placesPerDay: { [start]: 10, [next]: 20 },
        startDate: start,
        teamCompetition: { days: [next], litters: true },
      }),
      expect.anything(),
      undefined,
      undefined
    )
  })
})
