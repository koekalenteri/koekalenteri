import type { ComponentProps } from 'react'
import type { DogEvent, EventType, Registration } from '@/types'
import { ThemeProvider } from '@mui/material'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider'
import { act, screen, within } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { Suspense } from 'react'
import { eventWithEntryNotYetOpen, eventWithStaticDates } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import { getLocations } from '@/api/location'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { adminEventRegistrationsAtom, adminEventTypeClassesAtom, adminEventTypesAtom } from '@/pages/admin/state'
import { idTokenAtom } from '@/pages/state'
import { expectConsoleOutput } from '@/test-utils/consoleGuard'
import {
  DataMemoryRouter,
  flushPromises,
  renderSuspended,
  renderSuspendedWithUserEvents,
  runPendingTimers,
  TEST_ID_TOKEN,
} from '@/test-utils/utils'
import EventForm from './EventForm'

vi.mock('@/api/user')
vi.mock('@/api/event')
vi.mock('@/api/eventType')
vi.mock('@/api/judge')
vi.mock('@/api/location')
vi.mock('@/api/official')
vi.mock('@/api/organizer')
vi.mock('@/api/registration')

/** The form with `fill` having set what the app's state holds before it renders. */
const renderForm = (
  props: ComponentProps<typeof EventForm>,
  fill?: (store: ReturnType<typeof createStore>) => void
) => {
  const store = createStore()
  fill?.(store)
  return renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        <Provider store={store}>
          <Suspense fallback={<div>loading?...</div>}>
            <EventForm {...props} />
          </Suspense>
        </Provider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
}

const renderComponent = (event: DogEvent, onSave?: () => Promise<void>, onCancel?: () => void, onChange?: () => void) =>
  renderForm({ canSave: true, event, onCancel, onChange, onSave })

const eventType = (name: string, official: boolean) => ({
  active: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  createdBy: 'test',
  description: { en: name, fi: name, sv: name },
  eventType: name,
  modifiedAt: new Date('2026-01-01T00:00:00Z'),
  modifiedBy: 'test',
  official,
})

/** Renders the form over the given event type table and changes the type of the event. */
const changeEventType = async (event: DogEvent, types: EventType[], name: string) => {
  const changeHandler = vi.fn()
  const { user } = await renderForm({ canSave: true, event, onChange: changeHandler }, (store) => {
    void store.set(adminEventTypesAtom, types)
  })
  await flushPromises()

  await user.click(screen.getByRole('combobox', { name: 'event.eventType' }))
  await user.click(screen.getByRole('option', { name }))
  await flushPromises()
  return changeHandler
}

describe('EventForm', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(runPendingTimers)
  afterAll(() => vi.useRealTimers())

  it('should render', async () => {
    await renderComponent(eventWithStaticDates)
    await flushPromises()
    expect(screen.getByLabelText('event.name (locale.fi)')).toHaveValue(eventWithStaticDates.name)
  })

  // KOE-1440: the basic-info slice must carry the translations, or the saved English name reads as
  // empty while the form still holds it, and typing it again is no change to save.
  it('shows the saved English name', async () => {
    await renderComponent({ ...eventWithStaticDates, names: { en: 'Autumn trial' } })
    await flushPromises()
    expect(screen.getByLabelText('event.name (locale.fi)')).toHaveValue(eventWithStaticDates.name)
    expect(screen.getByLabelText('event.name (locale.en)')).toHaveValue('Autumn trial')
  })

  it('should fire onSave and onCancel', async () => {
    const saveHandler = vi.fn()
    const cancelHandler = vi.fn()
    const changeHandler = vi.fn()

    const { user } = await renderComponent(eventWithEntryNotYetOpen, saveHandler, cancelHandler, changeHandler)
    await flushPromises()

    // Find the save button by its role and icon
    const saveButton = screen.getAllByRole('button').find((button) => button.querySelector('[data-testid="SaveIcon"]'))
    expect(saveButton).toBeDefined()
    expect(saveButton).toBeEnabled()

    await user.click(saveButton as HTMLElement)
    await flushPromises()
    expect(saveHandler).toHaveBeenCalledTimes(1)

    // Find the cancel button by its role and icon
    const cancelButton = screen
      .getAllByRole('button')
      .find((button) => button.querySelector('[data-testid="CancelIcon"]'))
    expect(cancelButton).not.toBeUndefined()
    await user.click(cancelButton as HTMLElement)
    await flushPromises()
    expect(cancelHandler).toHaveBeenCalledTimes(1)
  })

  // KOE-1718: every section slice carries the official type an unofficial trial follows, so the judges
  // section reads the NOWT's layout: no judge per class. KOE-1723: and it asks for no number of judges.
  it('reads the judges section by the official type an unofficial trial follows', async () => {
    const { user } = await renderComponent({
      ...eventWithEntryNotYetOpen,
      eventType: 'WT-harjoitus',
      officialFormat: 'NOWT',
      state: 'confirmed',
    })
    await flushPromises()
    await user.click(screen.getByRole('button', { name: 'judges' }))
    await flushPromises()

    expect(screen.queryByText(/^validation\.event\.judgeCount/)).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'judge 1' })).toBeVisible()
    for (const picker of screen.getAllByLabelText('event.judgesEditor.classes')) expect(picker).not.toBeVisible()

    // The classes section offers NOWT's entry times: the whole day, and no half days.
    await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
    await flushPromises()
    await user.click(screen.getByRole('combobox', { name: 'registration.dates' }))
    const times = screen.getAllByRole('option').map((option) => option.textContent)
    expect(times.length).toBeGreaterThan(0)
    expect(times.every((time) => time?.includes('registration.timeLong.kp'))).toBe(true)
  })

  // KOE-674: the basic-info slice carries the own classes, or a change of type or format reads the
  // trial as having none: their days are dropped, and an official type is not told to drop the list.
  describe("an unofficial trial's own classes", () => {
    const ownClassEvent: DogEvent = {
      ...eventWithEntryNotYetOpen,
      classes: [{ class: 'DERBY', date: eventWithEntryNotYetOpen.startDate }],
      eventType: 'WT-harjoitus',
      ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
    }
    it('keeps their days when the format the trial follows changes', async () => {
      const changeHandler = vi.fn()
      const { user } = await renderComponent(ownClassEvent, undefined, undefined, changeHandler)
      await flushPromises()

      await user.click(screen.getByRole('combobox', { name: 'event.officialFormat' }))
      await user.click(screen.getByRole('option', { name: 'NOWT' }))
      await flushPromises()

      expect(changeHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ classes: [expect.objectContaining({ class: 'DERBY' })], officialFormat: 'NOWT' })
      )
    })

    // KOE-1768: an own class coded ALO showed as a chip among the official classes, as if the trial ran both.
    it('never shows among the official classes, which cannot be chosen beside them', async () => {
      const { user } = await renderComponent({
        ...ownClassEvent,
        classes: [{ class: 'ALO', date: ownClassEvent.startDate }],
        ownClasses: [{ code: 'ALO', name: { fi: 'Alo' } }],
      })
      await flushPromises()

      await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
      await flushPromises()

      const officialClasses = screen.getByRole('combobox', { name: 'event.classes' })
      // The chosen classes are chips beside the input.
      expect(officialClasses.parentElement).not.toHaveTextContent('ALO')
      expect(officialClasses).toBeDisabled()
    })

    // KOE-1766: the official and the own classes are in one section of the form.
    it('are edited in the classes section, beside the official classes', async () => {
      const { user } = await renderComponent(ownClassEvent)
      await flushPromises()

      await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
      await flushPromises()

      expect(screen.getByRole('combobox', { name: 'event.classes' })).toBeVisible()
      expect(screen.getByRole('textbox', { name: 'event.ownClasses.code' })).toBeVisible()
      expect(screen.getByLabelText('event.name (locale.fi)')).not.toBeVisible()
    })

    it('drops the list and the days when the trial becomes an official one', async () => {
      const types = [eventType('WT-harjoitus', false), eventType('NOWT', true)]
      const changeHandler = await changeEventType(ownClassEvent, types, 'NOWT')

      // The form drops a field sent as null, as it drops a cleared official format.
      expect(changeHandler).toHaveBeenLastCalledWith(expect.objectContaining({ classes: [], eventType: 'NOWT' }))
      expect(changeHandler).toHaveBeenLastCalledWith(expect.not.objectContaining({ ownClasses: expect.anything() }))
    })
  })

  // KOE-1766: the section reads all it needs from the form.
  describe('the classes section', () => {
    const unofficialEvent: DogEvent = { ...eventWithEntryNotYetOpen, classes: [], eventType: 'WT-harjoitus' }
    const picker = () => screen.getByRole('combobox', { name: 'event.classes' })
    const addOwnClass = () => screen.getByRole('button', { name: 'event.ownClasses.add' })

    type RenderForm = Parameters<typeof renderForm>
    const renderOpened = async (event: DogEvent, props?: Partial<RenderForm[0]>, fill?: RenderForm[1]) => {
      const { user } = await renderForm({ canSave: true, event, ...props }, fill)
      await flushPromises()
      await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
      await flushPromises()
      return user
    }
    const offered = async (user: Awaited<ReturnType<typeof renderOpened>>) => {
      await user.click(picker())
      return [...new Set(screen.getAllByRole('option').map((option) => option.textContent))]
    }

    it("offers an official trial its type's classes", async () => {
      const user = await renderOpened({ ...unofficialEvent, eventType: 'NOWT SM' })
      expect(await offered(user)).toEqual(['VOI'])
    })

    it('offers a Mock trial no ALO', async () => {
      const user = await renderOpened({ ...unofficialEvent, eventType: 'NOWT', mockTrial: true })
      expect(await offered(user)).toEqual(['AVO', 'VOI'])
    })

    // NOWT and the unofficial trials run the same classes today, so the two are told apart here.
    it('offers a trial following NOWT its classes', async () => {
      const user = await renderOpened({ ...unofficialEvent, officialFormat: 'NOWT' }, undefined, (store) =>
        store.set(adminEventTypeClassesAtom, { NOWT: ['AVO'], unofficialEvents: ['ALO', 'AVO', 'VOI'] })
      )
      expect(await offered(user)).toEqual(['AVO'])
    })

    it('shows what the validation says of the classes', async () => {
      await renderOpened({ ...unofficialEvent, eventType: 'NOME-B', state: 'confirmed' })

      expect(picker()).toBeRequired()
      // An empty required input is invalid to the browser by itself; this is the error of the form.
      expect(picker()).toHaveAttribute('aria-invalid', 'true')
      expect(picker()).toHaveAccessibleDescription(/^validation\.event\.classes/)
    })

    it('cannot be edited on a form that cannot', async () => {
      await renderOpened(unofficialEvent, { disabled: true })
      expect(picker()).toBeDisabled()
    })

    it('offers own classes to an unofficial trial without entries', async () => {
      await renderOpened(unofficialEvent)
      expect(addOwnClass()).toBeEnabled()
    })

    it('offers no own classes once a registration is in a class, cancelled ones too', async () => {
      await renderOpened(unofficialEvent, undefined, (store) => {
        store.set(idTokenAtom, TEST_ID_TOKEN)
        store.set(adminEventRegistrationsAtom(unofficialEvent.id), [
          { ...registrationWithStaticDates, cancelled: true, class: 'ALO' },
        ])
      })
      expect(addOwnClass()).toBeDisabled()
    })

    it('offers no own classes once the event counts entries', async () => {
      await renderOpened({ ...unofficialEvent, entries: 2 })
      expect(addOwnClass()).toBeDisabled()
    })

    it('offers no own classes to a type the type table has as official', async () => {
      await renderOpened(unofficialEvent, undefined, (store) => {
        void store.set(adminEventTypesAtom, [eventType(unofficialEvent.eventType, true)])
      })
      expect(picker()).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'event.ownClasses.add' })).not.toBeInTheDocument()
    })

    it('folds on a narrow screen when another section is opened', async () => {
      const user = await renderOpened(unofficialEvent)
      const field = picker()
      expect(field).toBeVisible()

      await user.click(screen.getByRole('button', { name: 'judges' }))
      await flushPromises()

      expect(field).not.toBeVisible()
    })
  })

  // KOE-1788: the groups and the places are the classes section's, also on a trial that has no classes.
  describe('the groups and the places', () => {
    const groups = () => screen.queryAllByRole('combobox', { name: 'registration.dates' })
    const places = () => screen.getByRole('textbox', { name: 'event.placesEditor.title' })

    it.each([
      { eventType: 'NOWT', groupPickers: 1, title: 'event.classesSectionTitle', trial: 'with classes' },
      { classes: [], eventType: 'NOU', groupPickers: 1, title: 'event.placesSectionTitle', trial: 'without classes' },
      // The type decides the times of day, so there are no groups to choose before it.
      { classes: [], eventType: '', groupPickers: 0, title: 'event.placesSectionTitle', trial: 'without a type yet' },
    ])('are in the section $title of a trial $trial', async ({ groupPickers, title, trial: _trial, ...trial }) => {
      const { user } = await renderComponent({ ...eventWithEntryNotYetOpen, ...trial })
      await flushPromises()

      await user.click(screen.getByRole('button', { name: title }))
      await flushPromises()

      const fields = [places(), ...groups()]
      expect(fields).toHaveLength(1 + groupPickers)
      for (const field of fields) expect(field).toBeVisible()

      await user.click(screen.getByRole('button', { name: 'event.entrySectionTitle' }))
      await flushPromises()

      expect(screen.getByRole('combobox', { name: 'event.priority' })).toBeVisible()
      for (const field of fields) expect(field).not.toBeVisible()
    })
  })

  // KOE-1788: a section's heading tells of an error in the fields it holds, and in no others.
  describe('the heading that tells of an error', () => {
    const { startDate } = eventWithEntryNotYetOpen
    const nowt: DogEvent = {
      ...eventWithEntryNotYetOpen,
      classes: [{ class: 'AVO', date: startDate, groups: ['kp'] }],
      eventType: 'NOWT',
      state: 'confirmed',
    }
    const marked = (title: string) => {
      const section = screen.getByRole('button', { name: title }).parentElement
      if (!section) throw new Error(`Section ${title} not found`)
      return within(section).queryByText('validation.event.errors') !== null
    }

    it.each<[string, Partial<DogEvent>, { classes: boolean; entry: boolean }]>([
      ['nothing', {}, { classes: false, entry: false }],
      ['the classes', { classes: [] }, { classes: true, entry: false }],
      ['the places', { places: 0 }, { classes: true, entry: false }],
      [
        "a class's groups",
        { classes: [{ class: 'AVO', date: startDate, groups: [] }] },
        { classes: true, entry: false },
      ],
      ['the entry start', { entryStartDate: undefined }, { classes: false, entry: true }],
      ['the entry end', { entryEndDate: undefined }, { classes: false, entry: true }],
    ])('is right when a published trial misses %s', async (_missing, change, { classes, entry }) => {
      await renderComponent({ ...nowt, ...change })
      await flushPromises()

      expect(marked('event.classesSectionTitle')).toBe(classes)
      expect(marked('event.entrySectionTitle')).toBe(entry)
    })

    it("names the class without groups beside its groups, not under the classes' picker", async () => {
      await renderComponent({ ...nowt, classes: [{ class: 'AVO', date: startDate, groups: [] }] })
      await flushPromises()

      const error = /^validation\.event\.classesGroups/
      expect(screen.getByLabelText('registration.dates')).toHaveAccessibleDescription(error)
      expect(screen.getByLabelText(/^event\.classes/, { selector: 'input' })).not.toHaveAccessibleDescription(error)
    })

    // Neither is needed before the trial is published, so an earlier publication lacks nothing.
    it('tells of nothing when a tentative trial has no classes, groups or places', async () => {
      await renderComponent({ ...nowt, classes: [], places: 0, state: 'tentative' })
      await flushPromises()
      expect(marked('event.classesSectionTitle')).toBe(false)
    })

    it('tells of nothing when a tentative trial has classes but no groups or places', async () => {
      const classes: DogEvent['classes'] = [{ class: 'AVO', date: startDate, groups: [] }]
      await renderComponent({ ...nowt, classes, places: 0, state: 'tentative' })
      await flushPromises()
      expect(marked('event.classesSectionTitle')).toBe(false)
    })
  })

  // KOE-1505: the event type table tells the form which types are official, so which have the choice.
  describe('game or dummies when the type changes', () => {
    const training: DogEvent = { ...eventWithEntryNotYetOpen, eventType: 'Koulutus', retrieveType: 'dummies' }
    const types = [eventType('Koulutus', false), eventType('WT-harjoitus', false), eventType('MEJÄ', true)]

    it('keeps the choice between two unofficial types', async () => {
      const changeHandler = await changeEventType(training, types, 'WT-harjoitus')

      expect(changeHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ eventType: 'WT-harjoitus', retrieveType: 'dummies' })
      )
    })

    it('drops the choice when the training becomes an official trial', async () => {
      const changeHandler = await changeEventType(training, types, 'MEJÄ')

      // The form drops a field sent as null, so the choice is absent and not null.
      expect(changeHandler).toHaveBeenLastCalledWith(expect.objectContaining({ eventType: 'MEJÄ' }))
      expect(changeHandler).toHaveBeenLastCalledWith(expect.not.objectContaining({ retrieveType: expect.anything() }))
    })
  })

  it('keeps an unsaved past event editable', async () => {
    const saveHandler = vi.fn()

    await renderComponent({ ...eventWithStaticDates, id: '' }, saveHandler)
    await flushPromises()

    const saveButton = screen.getAllByRole('button').find((button) => button.querySelector('[data-testid="SaveIcon"]'))
    expect(saveButton).toBeEnabled()
  })

  it('keeps a past draft editable', async () => {
    const saveHandler = vi.fn()

    await renderComponent({ ...eventWithStaticDates, state: 'draft' }, saveHandler)
    await flushPromises()

    const saveButton = screen.getAllByRole('button').find((button) => button.querySelector('[data-testid="SaveIcon"]'))
    expect(saveButton).toBeEnabled()
  })

  it('locks a saved non-draft past event', async () => {
    const saveHandler = vi.fn()

    await renderComponent(eventWithStaticDates, saveHandler)
    await flushPromises()

    const saveButton = screen.getAllByRole('button').find((button) => button.querySelector('[data-testid="SaveIcon"]'))
    expect(saveButton).toBeDisabled()
  })

  // KOE-1463: the form renders nothing until every list it offers has loaded, so a list that never
  // answers used to leave the secretary looking at the spinner for as long as she cared to wait.
  it('gives up on a load that never finishes instead of spinning forever', async () => {
    expectConsoleOutput(/loading the event form options timed out/)
    vi.mocked(getLocations).mockReturnValueOnce(new Promise(() => {}))
    const store = createStore()
    store.set(idTokenAtom, TEST_ID_TOKEN)

    await renderSuspended(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider store={store}>
            <DataMemoryRouter
              routes={[
                {
                  element: <EventForm event={eventWithStaticDates} canSave />,
                  errorElement: <p>error page</p>,
                  path: '/',
                },
              ]}
            />
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )
    expect(screen.queryByText('error page')).not.toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(screen.getByText('error page')).toBeInTheDocument()
  })

  // KOE-1568: the event's registrations lock its payment terms, and with an early-bird rate the entry
  // start the rate counts from.
  describe('payment terms locked by registrations', () => {
    const pricedEvent: DogEvent = {
      ...eventWithEntryNotYetOpen,
      cost: { earlyBird: { cost: 30, days: 7 }, normal: 40 },
      costMember: { normal: 35 },
      paymentTime: 'registration',
    }

    const ready: Registration = { ...registrationWithStaticDates, state: 'ready' }

    const renderWithRegistrations = async (event: DogEvent, registrations: Registration[]) => {
      const store = createStore()
      store.set(idTokenAtom, TEST_ID_TOKEN)
      store.set(adminEventRegistrationsAtom(event.id), registrations)
      await renderSuspended(
        <ThemeProvider theme={theme}>
          <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
            <Provider store={store}>
              <DataMemoryRouter routes={[{ element: <EventForm event={event} canSave />, path: '/' }]} />
            </Provider>
          </LocalizationProvider>
        </ThemeProvider>
      )
      await flushPromises()
    }

    it('locks the payment section and the entry start when the event has registrations', async () => {
      await renderWithRegistrations(pricedEvent, [ready])

      expect(screen.getByText('event.paymentLockedReason')).toBeInTheDocument()
      expect(screen.getByText('event.entryStartLockedReason')).toBeInTheDocument()
      expect(within(screen.getByTestId('cost.normal')).getByRole('textbox', { hidden: true })).toBeDisabled()
    })

    it('leaves the entry start open without an early-bird rate', async () => {
      await renderWithRegistrations({ ...pricedEvent, cost: { normal: 40 } }, [ready])

      expect(screen.getByText('event.paymentLockedReason')).toBeInTheDocument()
      expect(screen.queryByText('event.entryStartLockedReason')).not.toBeInTheDocument()
    })

    it('leaves the payment terms open while the event has no registrations', async () => {
      await renderWithRegistrations(pricedEvent, [])

      expect(screen.queryByText('event.paymentLockedReason')).not.toBeInTheDocument()
      expect(screen.queryByText('event.entryStartLockedReason')).not.toBeInTheDocument()
      expect(within(screen.getByTestId('cost.normal')).getByRole('textbox', { hidden: true })).toBeEnabled()
    })
  })
})
