import type { TestStore } from 'test-utils/AtomProvider'
import type { ConfirmedEvent, Registration } from '@/types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { screen } from '@testing-library/react'
import { useAtom } from 'jotai'
import { ConfirmProvider } from 'material-ui-confirm'
import { Suspense } from 'react'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import { APIError } from '@/api/http'
import { patchRegistration } from '@/api/registration'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { applyPatchOperations } from '@/lib/patch'
import { expectConsoleOutput } from '@/test-utils/consoleGuard'
import { flushPromises, renderSuspendedWithUserEvents, TEST_ID_TOKEN } from '@/test-utils/utils'
import AppSnackbarProvider from '../../components/AppSnackbarProvider'
import { idTokenAtom } from '../../state'
import { adminEventViewDialogAtom } from '../state'
import RegistrationDialogBase from './RegistrationDialogBase'

vi.mock('@/api/email')
vi.mock('@/api/event')
vi.mock('@/api/registration')
vi.mock('@/api/user')

const PROMPT = 'eventManagement.paymentRequest.title'

/** A member pays 100, anyone else 123. */
const event: ConfirmedEvent = { ...eventWithStaticDates, cost: 123, costMember: 100 }
const { owner } = registrationWithStaticDates
if (!owner) throw new Error('the mock registration has an owner')

/** An entry paid at the member price, as it was when the dialog opened. */
const member: Registration = {
  ...registrationWithStaticDates,
  owner: { ...owner, membership: true },
  paidAmount: 100,
}
/** The secretary's edit: the membership is taken away. */
const membershipRemoved = { owner: { ...owner, membership: false } }

interface EditOptions {
  /** What the server does with the save; it applies the edit to the row the dialog opened on by default. */
  readonly answer?: typeof patchRegistration
  /** The entry is being created: there is no row the edit started from. */
  readonly created?: boolean
  readonly trial?: ConfirmedEvent
}

interface EditDialogProps extends Pick<EditOptions, 'created' | 'trial'> {
  readonly base: Registration
  readonly edit: Partial<Registration>
}

/** The dialog as the event page holds it: open while the page's dialog atom says so. */
const EditDialog = ({ base, created, edit, trial = event }: EditDialogProps) => {
  const [dialog, setDialog] = useAtom(adminEventViewDialogAtom)
  return (
    <RegistrationDialogBase
      changes
      event={trial}
      onClose={() => setDialog(undefined)}
      open={dialog?.kind === 'edit'}
      patchBase={created ? undefined : base}
      registration={{ ...base, ...edit }}
      resetRegistration={() => undefined}
      savedRegistration={created ? undefined : base}
      setRegistration={() => undefined}
    />
  )
}

/** A server that holds `stored`, whatever the dialog opened on. */
const applyTo =
  (stored: Registration): typeof patchRegistration =>
  async ({ operations }) =>
    applyPatchOperations(stored, operations)

/** Opens the dialog on `base`, saves the edit, and answers with what the page then has open. */
const saveEdit = async (
  base: Registration,
  edit: Partial<Registration>,
  { answer = applyTo(base), ...props }: EditOptions = {}
) => {
  let store: TestStore | undefined
  vi.mocked(patchRegistration).mockReset().mockImplementation(answer)
  const { user } = await renderSuspendedWithUserEvents(
    <ThemeProvider theme={theme}>
      <Provider
        initializeState={(initial) => {
          store = initial
          initial.set(idTokenAtom, TEST_ID_TOKEN)
          initial.set(adminEventViewDialogAtom, { kind: 'edit' })
        }}
      >
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <AppSnackbarProvider>
            <ConfirmProvider>
              <Suspense fallback={<>loading...</>}>
                <EditDialog base={base} edit={edit} {...props} />
              </Suspense>
            </ConfirmProvider>
          </AppSnackbarProvider>
        </LocalizationProvider>
      </Provider>
    </ThemeProvider>,
    undefined,
    { advanceTimers: vi.advanceTimersByTime }
  )
  await flushPromises()
  await user.click(screen.getByRole('button', { name: 'registration.cta.saveChanges' }))
  await flushPromises()
  return { openDialog: () => store?.get(adminEventViewDialogAtom), user }
}

describe('RegistrationDialogBase', () => {
  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2021-02-05T12:00:00Z'))
  })
  afterEach(() => vi.runOnlyPendingTimers())
  afterAll(() => vi.useRealTimers())

  describe('a save that changes the price of the entry (KOE-1493)', () => {
    it('offers a payment request, and opens the message to the entrant when the secretary takes it', async () => {
      const { openDialog, user } = await saveEdit(member, membershipRemoved)

      expect(screen.getByText(PROMPT)).toBeInTheDocument()
      expect(openDialog()).toBeUndefined()

      await user.click(screen.getByRole('button', { name: 'registration.actions.requestPayment' }))
      await flushPromises()

      expect(openDialog()).toEqual({
        kind: 'message',
        recipients: [expect.objectContaining({ id: member.id, ...membershipRemoved })],
        templateId: 'payment-request',
      })
    })

    it('opens nothing when the secretary declines', async () => {
      const { openDialog, user } = await saveEdit(member, membershipRemoved)

      await user.click(screen.getByRole('button', { name: 'eventManagement.paymentRequest.decline' }))
      await flushPromises()

      expect(openDialog()).toBeUndefined()
    })
  })

  it('does not take a part payment that came while the dialog was open for a price change (KOE-1493)', async () => {
    const { paidAmount: _amount, paidAt: _at, paymentStatus: _status, ...unpaid } = member
    const { openDialog } = await saveEdit(
      unpaid,
      { notes: 'edited' },
      { answer: applyTo({ ...member, paidAmount: 40 }) }
    )

    expect(patchRegistration).toHaveBeenCalledTimes(1)
    expect(openDialog()).toBeUndefined()
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
  })
  it('stays silent on a trial paid at confirmation while the entry waits for a place (KOE-1493)', async () => {
    const { paidAmount: _amount, paidAt: _at, paymentStatus: _status, ...unpaid } = member
    const { openDialog } = await saveEdit(unpaid, membershipRemoved, {
      trial: { ...event, paymentTime: 'confirmation' },
    })

    expect(patchRegistration).toHaveBeenCalledTimes(1)
    expect(openDialog()).toBeUndefined()
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
  })

  it('asks nothing of a new entry (KOE-1493)', async () => {
    const { openDialog } = await saveEdit(member, membershipRemoved, { created: true })

    expect(patchRegistration).not.toHaveBeenCalled()
    expect(openDialog()).toBeUndefined()
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
  })

  it('stays open and asks nothing when someone else saved the entry first (KOE-1493)', async () => {
    const { openDialog } = await saveEdit(member, membershipRemoved, {
      answer: async () => {
        throw new APIError(new Response(null, { status: 409 }), { error: 'staleData' })
      },
    })

    expect(screen.getByText('registration.notifications.staleData')).toBeInTheDocument()
    expect(openDialog()).toEqual({ kind: 'edit' })
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
  })

  it('stays open and asks nothing when the save fails (KOE-1493)', async () => {
    expectConsoleOutput(/no connection/)
    const { openDialog } = await saveEdit(member, membershipRemoved, {
      answer: async () => {
        throw new Error('no connection')
      },
    })

    expect(screen.getByText('registration.saveFailed')).toBeInTheDocument()
    expect(openDialog()).toEqual({ kind: 'edit' })
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
  })
})
