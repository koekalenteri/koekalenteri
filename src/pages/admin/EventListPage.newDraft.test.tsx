import type { DogEvent } from '@/types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { ConfirmProvider } from 'material-ui-confirm'
import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { eventWithEntryClosed, eventWithEntryNotYetOpen } from '@/__mockData__/events'
import { putEvent } from '@/api/event'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { Path } from '@/routeConfig'
import { TestProvider } from '@/test-utils/AtomProvider'
import { describeWithTranslations } from '@/test-utils/language'
import { flushPromises, renderSuspendedWithUserEvents, runPendingTimers, TEST_ID_TOKEN } from '@/test-utils/utils'
import AppSnackbarProvider from '../components/AppSnackbarProvider'
import { idTokenAtom } from '../state'
import EventCreatePage from './EventCreatePage'
import EventListPage from './EventListPage'
import { adminEventIdAtom, adminEventsAtom } from './state'

vi.mock('react-i18next', async (importOriginal) =>
  (await import('@/test-utils/language')).spyOnUseTranslation(importOriginal)
)
vi.mock('@/api/event')
vi.mock('@/api/eventType')
vi.mock('@/api/judge')
vi.mock('@/api/location')
vi.mock('@/api/official')
vi.mock('@/api/organizer')
vi.mock('@/api/registration')
vi.mock('@/api/user')

const DRAFT_KEY = 'newEvent'
const MINUTE = 60_000
/** Last edited long before any draft here is made from it. */
const source: DogEvent = { ...eventWithEntryClosed, modifiedAt: new Date('2020-01-01T10:00:00.000Z'), name: 'Syyskoe' }

/** The list and the create page as the app routes between them, on whatever draft the browser holds. */
const renderAt = async (path: string) => {
  const view = await renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.en}>
        <TestProvider
          initializeState={({ set }) => {
            set(idTokenAtom, TEST_ID_TOKEN)
            set(adminEventsAtom, [source])
            set(adminEventIdAtom, source.id)
          }}
        >
          <MemoryRouter initialEntries={[path]}>
            <Suspense fallback={<div>loading...</div>}>
              <AppSnackbarProvider>
                <ConfirmProvider>
                  <Routes>
                    <Route path={Path.admin.events} element={<EventListPage />} />
                    <Route path={Path.admin.newEvent} element={<EventCreatePage />} />
                  </Routes>
                </ConfirmProvider>
              </AppSnackbarProvider>
            </Suspense>
          </MemoryRouter>
        </TestProvider>
      </LocalizationProvider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
  await flushPromises()
  return view
}

/** Opening the form suspends on the way; an awaited act waits for it. */
const press = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button)
  })
  await flushPromises()
}

const pressCreate = () => press(screen.getByRole('button', { name: 'Create event' }))
const pressCopy = () => press(screen.getByRole('button', { name: 'Copy' }))
const answer = (button: string) => press(within(screen.getByRole('dialog')).getByRole('button', { name: button }))
const pressEscape = async () => {
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  await flushPromises()
}
/** The dialog closes on a press that both starts and ends outside its paper. */
const clickOutside = async () => {
  const outside = screen.getByRole('dialog').parentElement
  if (!outside) throw new Error('The dialog has nothing outside it')
  fireEvent.mouseDown(outside)
  fireEvent.click(outside)
  await flushPromises()
}
const nameField = () => screen.getByRole('textbox', { name: 'Name (In Finnish)' })

describe('a new event over an unfinished draft (KOE-1782)', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => {
    runPendingTimers()
    localStorage.clear()
    sessionStorage.clear()
  })
  afterAll(() => vi.useRealTimers())

  describeWithTranslations('en', () => {
    /** A name typed on the blank form, which is then left for the list, and some minutes pass. */
    const leaveScratchDraft = async (minutes: number) => {
      const { unmount, user } = await renderAt(Path.admin.newEvent)
      await user.type(nameField(), 'Talvikoe')
      await flushPromises()
      unmount()
      vi.setSystemTime(Date.now() + minutes * MINUTE)
      await renderAt(Path.admin.events)
    }

    it('asks about a draft started from the blank form, and tells when it was edited', async () => {
      await leaveScratchDraft(5)
      await pressCreate()

      expect(screen.getByRole('dialog')).toHaveTextContent(
        '(edited 5 minutes ago). Do you want to continue editing or create an entirely new event?'
      )
    })

    it('opens the draft when the secretary continues it', async () => {
      await leaveScratchDraft(5)
      await pressCreate()
      await answer('Keep editing')

      expect(nameField()).toHaveValue('Talvikoe')
    })

    it('opens a blank form when the secretary starts a new one, which is then not asked about', async () => {
      await leaveScratchDraft(5)
      await pressCreate()
      await answer('Create a new event')

      expect(nameField()).toHaveValue('')
      expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    })

    it('asks nothing after a form that was only opened', async () => {
      const { unmount } = await renderAt(Path.admin.newEvent)
      unmount()
      await renderAt(Path.admin.events)
      await pressCreate()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(nameField()).toHaveValue('')
    })

    it('asks about a copy not edited yet by the time it was made, not the time of its source', async () => {
      const { unmount } = await renderAt(Path.admin.events)
      await pressCopy()
      expect(nameField()).toHaveValue('Kopio - Syyskoe')
      unmount()
      vi.setSystemTime(Date.now() + 7 * MINUTE)
      await renderAt(Path.admin.events)
      await pressCreate()

      expect(screen.getByRole('dialog')).toHaveTextContent('edited 7 minutes ago')
    })

    // KOE-1786: anything but the explicit answers leaves the draft, and the secretary on the list.
    it.each([
      ['Esc', 'Create event', pressCreate, pressEscape],
      ['a click outside', 'Create event', pressCreate, clickOutside],
      ['Esc', 'Copy', pressCopy, pressEscape],
      ['a click outside', 'Copy', pressCopy, clickOutside],
    ])('only closes the question on %s after %s', async (_dismissal, _button, ask, dismiss) => {
      await leaveScratchDraft(5)
      await ask()
      await dismiss()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Create event' })).toBeInTheDocument()
      expect(localStorage.getItem(DRAFT_KEY)).toContain('Talvikoe')
    })

    it('asks before a copy replaces the draft, and opens the draft when the secretary continues it', async () => {
      await leaveScratchDraft(5)
      await pressCopy()
      expect(screen.getByRole('dialog')).toHaveTextContent(
        '(edited 5 minutes ago). Do you want to continue editing or copy the selected event over the draft?'
      )
      await answer('Keep editing')

      expect(nameField()).toHaveValue('Talvikoe')
    })

    it('makes the copy over the draft when the secretary says so', async () => {
      await leaveScratchDraft(5)
      await pressCopy()
      await answer('Copy')

      expect(nameField()).toHaveValue('Kopio - Syyskoe')
    })

    const NOTICE = /^Correction/

    // 2.3.0 stored a draft without a time: nothing is asked about it, and it must not be lost for that.
    it('opens a draft stored without a time as it was', async () => {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ ...eventWithEntryNotYetOpen, id: '', modifiedAt: undefined, name: 'Talvikoe' })
      )
      await renderAt(Path.admin.events)
      await pressCreate()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(nameField()).toHaveValue('Talvikoe')
    })

    const storeDraftWithClassPlaces = (places: number) => {
      const draft: DogEvent = { ...eventWithEntryNotYetOpen, id: '' }
      draft.classes = draft.classes.map((eventClass) => ({ ...eventClass, places }))
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
    }

    // The form is done with once saved or cancelled: it neither corrects the places nor says it did (KOE-1786).
    it.each([
      ['cancelled', 'Cancel', 0],
      ['saved', 'Save', 1],
    ])('leaves no draft and no notice behind a %s form with places per class', async (_, button, saves) => {
      vi.mocked(putEvent).mockClear()
      storeDraftWithClassPlaces(eventWithEntryNotYetOpen.places)
      await renderAt(Path.admin.newEvent)
      await press(screen.getByRole('button', { name: button }))
      expect(putEvent).toHaveBeenCalledTimes(saves)
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
      await pressCreate()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('tells of a total that does not match the places per class', async () => {
      storeDraftWithClassPlaces(eventWithEntryNotYetOpen.places - 3)
      await renderAt(Path.admin.newEvent)

      expect(screen.getByText(NOTICE)).toHaveTextContent('10 -> 7')
    })
  })
})
