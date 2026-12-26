import type React from 'react'
import type { EventResult, Registration } from '@/types'
import { act, renderHook } from '@testing-library/react'
import { createStore, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Suspense } from 'react'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import { sendTemplatedEmail } from '@/api/email'
import { APIError } from '@/api/http'
import { createRefund } from '@/api/payment'
import * as registrationApi from '@/api/registration'
import { getPaymentPicture } from '@/lib/payment'
import { idTokenAtom } from '@/pages/state'
import { makeTestIdToken, TEST_ID_TOKEN } from '@/test-utils/utils'
import { releaseAdminEventAtoms } from '../eventScope'
import { adminEventAtom, adminEventsAtom } from '../events'
import { useAdminRegistrationActions, useKennelliittoResults, useStoreEventResults } from './actions'
import {
  adminDuplicatePaymentsRefreshAtom,
  adminEventRegistrationsAtom,
  adminEventRegistrationsCursorAtom,
  adminEventRegistrationsFetchedAtAtom,
  adminEventRegistrationsReloadAtom,
  adminPendingRegistrationGroupMovesAtom,
} from './atoms'
import { adminProjectedEventRegistrationsAtom } from './derivedAtoms'

/** The whole read, one of the signatures of the overloaded API call. */
const listRegistrations = vi.mocked<(eventId: string, token: string, signal?: AbortSignal) => Promise<Registration[]>>(
  registrationApi.getRegistrations
)

const mockEnqueueSnackbar = vi.fn()

vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: mockEnqueueSnackbar }),
}))

vi.mock('@/api/email')
vi.mock('@/api/payment')
vi.mock('@/api/registration')

function wrapper({ children }: { readonly children: React.ReactNode }) {
  return (
    <Provider
      initializeState={({ set }) => {
        set(idTokenAtom, TEST_ID_TOKEN)
        set(adminEventsAtom, [eventWithStaticDates])
        set(adminEventRegistrationsAtom(eventWithStaticDates.id), [registrationWithStaticDates])
      }}
    >
      {children}
    </Provider>
  )
}

const queuedRegistration = { ...registrationWithStaticDates, class: 'AVO' as const, id: 'queued-registration' }
const groupResponse = {
  cancelledFailed: [],
  cancelledOk: [],
  classes: eventWithStaticDates.classes,
  entries: eventWithStaticDates.entries,
  invitedFailed: [],
  invitedOk: [],
  items: [registrationWithStaticDates, queuedRegistration],
  pickedFailed: [],
  pickedOk: [],
  reserveFailed: [],
  reserveOk: [],
} as Awaited<ReturnType<typeof registrationApi.putRegistrationGroups>>

function groupQueueWrapper({ children }: { readonly children: React.ReactNode }) {
  return (
    <Provider
      initializeState={({ set }) => {
        set(idTokenAtom, TEST_ID_TOKEN)
        set(adminEventsAtom, [eventWithStaticDates])
        set(adminEventRegistrationsAtom(eventWithStaticDates.id), [registrationWithStaticDates, queuedRegistration])
      }}
    >
      {children}
    </Provider>
  )
}

describe('useAdminRegistrationActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('handles save conflicts and leaves registration state unchanged', async () => {
    vi.spyOn(registrationApi, 'postAdminRegistration').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        email: 'owner@example.com',
        error: 'emailSuppressed',
        reason: 'smtp; 550 user unknown',
      })
    )

    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      { wrapper }
    )

    let saved: Awaited<ReturnType<typeof result.current.actions.save>>
    await act(async () => {
      saved = await result.current.actions.save({ ...registrationWithStaticDates, notes: 'changed notes' })
    })

    expect(saved!).toBeUndefined()
    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('registration.notifications.emailSuppressed'),
      {
        persist: true,
        variant: 'error',
      }
    )
    expect(result.current.registrations).toEqual([registrationWithStaticDates])
  })

  it('sends only locally edited registration fields as patch operations', async () => {
    vi.spyOn(registrationApi, 'patchAdminRegistration').mockResolvedValueOnce({
      ...registrationWithStaticDates,
      notes: 'changed notes',
    })
    const { result } = renderHook(() => useAdminRegistrationActions(eventWithStaticDates.id), { wrapper })

    await act(async () => {
      await result.current.save({ ...registrationWithStaticDates, notes: 'changed notes' }, registrationWithStaticDates)
    })

    expect(registrationApi.patchAdminRegistration).toHaveBeenCalledWith(
      {
        eventId: registrationWithStaticDates.eventId,
        id: registrationWithStaticDates.id,
        modifiedAt: registrationWithStaticDates.modifiedAt,
        operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }],
      },
      TEST_ID_TOKEN
    )
  })

  it('sends no money operations for a save after an optimistic refund (KOE-1531)', async () => {
    vi.mocked(createRefund).mockResolvedValueOnce({ provider: 'nordea', status: 'ok', transactionId: 'refund-1' })
    vi.spyOn(registrationApi, 'patchAdminRegistration').mockResolvedValueOnce({
      ...registrationWithStaticDates,
      notes: 'changed notes',
    })
    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        registrations: useAtomValue(adminEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      { wrapper }
    )

    await act(async () => {
      await result.current.actions.refund(registrationWithStaticDates, 'payment-1', 1000, 250)
    })
    // The dialog's row follows the list until the first edit, so the edit starts from the refunded row,
    // while the base it is compared with is the row as the dialog opened.
    const refunded = result.current.registrations.find(({ id }) => id === registrationWithStaticDates.id)
    expect(refunded).toMatchObject({ openRefunds: ['refund-1'], refundAmount: 10, refundHandlingCost: 2.5 })

    await act(async () => {
      await result.current.actions.save({ ...refunded!, notes: 'changed notes' }, registrationWithStaticDates)
    })

    expect(registrationApi.patchAdminRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }] }),
      TEST_ID_TOKEN
    )
  })

  it('sends no operations on fields the server moved after the dialog opened (KOE-1574)', async () => {
    vi.spyOn(registrationApi, 'patchAdminRegistration').mockResolvedValueOnce({
      ...registrationWithStaticDates,
      notes: 'changed notes',
    })
    const { result } = renderHook(() => useAdminRegistrationActions(eventWithStaticDates.id), { wrapper })
    // The dialog's row follows the list until the first edit, so a result sent to Kennelliitto (or a
    // payment) that lands meanwhile reaches the edit, while the base stays the row as the dialog opened.
    const movedByServer = {
      ...registrationWithStaticDates,
      kcResult: { at: new Date('2026-10-19T08:00:00.000Z'), by: 'secretary', status: 'sent' as const },
      updatedAt: new Date('2026-10-19T08:00:00.000Z'),
    }

    await act(async () => {
      await result.current.save({ ...movedByServer, notes: 'changed notes' }, registrationWithStaticDates)
    })

    expect(registrationApi.patchAdminRegistration).toHaveBeenCalledWith(
      {
        eventId: registrationWithStaticDates.eventId,
        id: registrationWithStaticDates.id,
        modifiedAt: registrationWithStaticDates.modifiedAt,
        operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }],
      },
      TEST_ID_TOKEN
    )
  })

  it('does not store pending group placement when updating an unrelated field', () => {
    const eventId = eventWithStaticDates.id
    const { result } = renderHook(
      () => ({
        base: useAtomValue(adminEventRegistrationsAtom(eventId)),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventId)),
        setPendingMoves: useSetAtom(adminPendingRegistrationGroupMovesAtom(eventId)),
        setRegistrations: useAtom(adminProjectedEventRegistrationsAtom(eventId))[1],
      }),
      { wrapper }
    )

    act(() => {
      result.current.setPendingMoves([
        { cancelReason: 'test', group: { key: 'cancelled' }, id: registrationWithStaticDates.id },
      ])
    })
    expect(result.current.registrations[0]).toMatchObject({ cancelled: true, group: { key: 'cancelled' } })

    act(() => {
      result.current.setRegistrations([{ ...result.current.registrations[0], internalNotes: 'updated' }])
    })

    expect(result.current.base[0]).toMatchObject({ internalNotes: 'updated' })
    expect(result.current.base[0].group).toBeUndefined()
    expect(result.current.base[0].cancelled).toBeUndefined()
    expect(result.current.registrations[0]).toMatchObject({ cancelled: true, group: { key: 'cancelled' } })
  })

  it('coalesces stale refreshes and keeps request freshness separate from the server cursor', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-24T12:00:00.000Z'))
    const eventId = eventWithStaticDates.id
    const cursor = new Date('2026-07-24T10:00:00.000Z')
    const fetchedAt = new Date('2026-07-24T11:00:00.000Z')
    const response = { cursor: cursor.getTime(), deletedIds: [], items: [] }
    vi.spyOn(registrationApi, 'getRegistrations').mockResolvedValueOnce(response)

    const staleWrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <Provider
        initializeState={({ set }) => {
          set(idTokenAtom, TEST_ID_TOKEN)
          set(adminEventsAtom, [eventWithStaticDates])
          set(adminEventRegistrationsAtom(eventId), [registrationWithStaticDates])
          set(adminEventRegistrationsCursorAtom(eventId), cursor)
          set(adminEventRegistrationsFetchedAtAtom(eventId), fetchedAt)
        }}
      >
        {children}
      </Provider>
    )

    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventId),
        fetchedAt: useAtomValue(adminEventRegistrationsFetchedAtAtom(eventId)),
        registrations: useAtomValue(adminEventRegistrationsAtom(eventId)),
      }),
      { wrapper: staleWrapper }
    )
    const registrationsBeforeRefresh = result.current.registrations

    await act(async () => {
      await Promise.all([result.current.actions.refreshIfStale(), result.current.actions.refreshIfStale()])
    })

    expect(registrationApi.getRegistrations).toHaveBeenCalledTimes(1)
    expect(registrationApi.getRegistrations).toHaveBeenCalledWith(eventId, TEST_ID_TOKEN, undefined, cursor)
    expect(result.current.registrations).toBe(registrationsBeforeRefresh)
    expect(result.current.fetchedAt).toEqual(new Date('2026-07-24T12:00:00.000Z'))

    await act(async () => {
      await result.current.actions.refreshIfStale()
    })
    expect(registrationApi.getRegistrations).toHaveBeenCalledTimes(1)

    vi.useRealTimers()
  })

  it('queues group moves by the latest registration classes', async () => {
    let resolveFirst!: (response: Awaited<ReturnType<typeof registrationApi.putRegistrationGroups>>) => void
    const firstResponse = new Promise<Awaited<ReturnType<typeof registrationApi.putRegistrationGroups>>>((resolve) => {
      resolveFirst = resolve
    })
    const putGroups = vi
      .spyOn(registrationApi, 'putRegistrationGroups')
      .mockReturnValueOnce(firstResponse)
      .mockResolvedValueOnce(groupResponse)

    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      { wrapper: groupQueueWrapper }
    )
    const firstMove = { group: { key: 'reserve' }, id: registrationWithStaticDates.id }
    const queuedMove = { group: { key: 'reserve' }, id: queuedRegistration.id }

    let firstRequest!: Promise<false | undefined>
    let queuedRequest!: Promise<false | undefined>
    await act(async () => {
      firstRequest = result.current.actions.saveGroups(eventWithStaticDates.id, [firstMove])
      await Promise.resolve()
      queuedRequest = result.current.actions.saveGroups(eventWithStaticDates.id, [queuedMove])
      expect(putGroups).toHaveBeenCalledTimes(1)
      resolveFirst(groupResponse)
      await firstRequest
      await queuedRequest
    })

    expect(putGroups).toHaveBeenCalledTimes(2)
    expect(putGroups).toHaveBeenNthCalledWith(2, expect.any(String), [queuedMove], expect.anything())
  })

  it('tells the secretary that a koekutsu waits for the place to be paid', async () => {
    vi.spyOn(registrationApi, 'putRegistrationGroups').mockResolvedValueOnce({
      ...groupResponse,
      invitationAwaitingPayment: ['handler@example.com'],
    })

    const { result } = renderHook(() => useAdminRegistrationActions(eventWithStaticDates.id), {
      wrapper: groupQueueWrapper,
    })

    await act(async () => {
      await result.current.saveGroups(eventWithStaticDates.id, [
        { group: { key: 'ALO-AP' }, id: registrationWithStaticDates.id },
      ])
    })

    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      'registration.notifications.groupMove.invitationAwaitingPayment\n\nhandler@example.com',
      expect.objectContaining({ variant: 'info' })
    )
  })

  it('refreshes authoritative registrations after a group move failure', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(registrationApi, 'putRegistrationGroups').mockRejectedValueOnce(new Error('network failure'))
    const refresh = listRegistrations.mockResolvedValueOnce([queuedRegistration])
    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      { wrapper: groupQueueWrapper }
    )

    let saved: false | undefined
    await act(async () => {
      saved = await result.current.actions.saveGroups(eventWithStaticDates.id, [
        { group: { key: 'reserve' }, id: registrationWithStaticDates.id },
      ])
    })

    expect(saved).toBe(false)
    expect(refresh).toHaveBeenCalledWith(eventWithStaticDates.id, TEST_ID_TOKEN)
    expect(result.current.registrations).toEqual([queuedRegistration])
    consoleError.mockRestore()
  })

  // KOE-1722: a move the class does not allow is refused with its reason, and the secretary reads why.
  it('tells the secretary why the server refused a move', async () => {
    const refusal = new APIError(new Response(null, { status: 409 }), {
      error: 'groupMoveRefused',
      reason: 'reserveAfterPicking',
    })
    vi.spyOn(registrationApi, 'putRegistrationGroups').mockRejectedValueOnce(refusal)
    listRegistrations.mockResolvedValueOnce([registrationWithStaticDates])
    const { result } = renderHook(() => useAdminRegistrationActions(eventWithStaticDates.id), {
      wrapper: groupQueueWrapper,
    })

    let saved: false | undefined
    await act(async () => {
      saved = await result.current.saveGroups(eventWithStaticDates.id, [
        { group: { key: 'reserve' }, id: registrationWithStaticDates.id },
      ])
    })

    expect(saved).toBe(false)
    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      'registration.groupMoveRefused context',
      expect.objectContaining({ variant: 'warning' })
    )
  })

  // KOE-1705: the move would lose scores, and the message names the dogs.
  it('tells the secretary which results refused a move', async () => {
    const dogs = [{ class: 'ALO', exercises: [1], id: registrationWithStaticDates.id, name: 'Koira A', number: 1 }]
    vi.spyOn(registrationApi, 'putRegistrationGroups').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409 }), { dogs, error: 'resultMoveRefused' })
    )
    listRegistrations.mockResolvedValueOnce([registrationWithStaticDates])
    const { result } = renderHook(() => useAdminRegistrationActions(eventWithStaticDates.id), {
      wrapper: groupQueueWrapper,
    })

    let saved: false | undefined
    await act(async () => {
      saved = await result.current.saveGroups(eventWithStaticDates.id, [
        { group: { key: 'ALO-AP' }, id: registrationWithStaticDates.id },
      ])
    })

    expect(saved).toBe(false)
    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('event.resultMoveRefused.lost'),
      expect.objectContaining({ persist: true, variant: 'error' })
    )
  })

  it('stores the start list flag the invitations settled, not the copy from before them', async () => {
    // An event from before the flag reads an absent flag as a published list. Sending the invitations
    // settles it to false on the server; the copy stored here has to say so too, or the panel keeps
    // reading the list as public until the next save answers with the truth (KOE-1432).
    const unsettled = { ...eventWithStaticDates, startListPublished: undefined, state: 'picked' as const }
    const settledWrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <Provider
        initializeState={({ set }) => {
          set(idTokenAtom, TEST_ID_TOKEN)
          set(adminEventsAtom, [unsettled])
          set(adminEventRegistrationsAtom(unsettled.id), [registrationWithStaticDates])
        }}
      >
        {children}
      </Provider>
    )
    vi.mocked(sendTemplatedEmail).mockResolvedValueOnce({
      classes: unsettled.classes,
      failed: [],
      ok: [registrationWithStaticDates.id],
      registrations: [registrationWithStaticDates],
      startListPublished: false,
      state: 'invited',
    })

    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(unsettled.id),
        event: useAtomValue(adminEventAtom(unsettled.id)),
      }),
      { wrapper: settledWrapper }
    )

    await act(async () => {
      await result.current.actions.sendMessage({
        contactInfo: undefined,
        eventId: unsettled.id,
        registrationIds: [registrationWithStaticDates.id],
        template: 'invitation',
        text: '',
      })
    })

    expect(result.current.event).toMatchObject({ startListPublished: false, state: 'invited' })
  })

  // A payment charged twice has no row on the secretary's list and must not get one (KOE-1693).
  it('leaves the list as it is and fetches its own again when refunding a payment charged twice', async () => {
    const duplicate = {
      ...registrationWithStaticDates,
      id: 'duplicate-row',
      paymentStatus: 'DUPLICATE' as const,
      state: 'creating' as const,
    }
    vi.mocked(createRefund).mockResolvedValueOnce({ provider: 'nordea', status: 'ok', transactionId: 'r-1' })
    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        refreshCount: useAtomValue(adminDuplicatePaymentsRefreshAtom(eventWithStaticDates.id)),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      {
        wrapper: ({ children }: { readonly children: React.ReactNode }) => (
          <Provider
            initializeState={({ set }) => {
              set(idTokenAtom, TEST_ID_TOKEN)
              set(adminEventsAtom, [eventWithStaticDates])
              set(adminEventRegistrationsAtom(eventWithStaticDates.id), [registrationWithStaticDates])
            }}
          >
            {children}
          </Provider>
        ),
      }
    )

    await act(async () => {
      await result.current.actions.refund(duplicate, 'payment-1', 5000, 0)
    })

    expect(result.current.registrations.map(({ id }) => id)).toEqual([registrationWithStaticDates.id])
    // What makes the section fetch its own list again.
    expect(result.current.refreshCount).toBe(1)
  })

  // KOE-1526 review: the row must read right after the click as it will once the refund is applied.
  // A reserve paid 50 and had 45 back with 5 kept: its fee went back, so nothing is missing.
  // KOE-1529: the server ADDs to openRefunds for every refund it creates, synchronous ones
  // included, but only a synchronous one is also written refundStatus SUCCESS -- a pending or
  // emailed one waits for refundSuccess to actually settle it.
  it.each<[string, { provider: string; status: 'ok' | 'pending'; transactionId: string }, boolean]>([
    ['an email refund', { provider: 'email refund', status: 'ok', transactionId: 'r-1' }, false],
    ['a pending refund', { provider: 'nordea', status: 'pending', transactionId: 'r-1' }, false],
    ['a refund made at once', { provider: 'nordea', status: 'ok', transactionId: 'r-1' }, true],
  ])('keeps the handling fee with %s', async (_name, response, isSynchronous) => {
    const reserve = {
      ...registrationWithStaticDates,
      group: { key: 'reserve', number: 1 },
      paidAmount: 50,
    }
    const event = { ...eventWithStaticDates, cost: 50 }
    vi.mocked(createRefund).mockResolvedValueOnce(response)
    const { result } = renderHook(
      () => ({
        actions: useAdminRegistrationActions(eventWithStaticDates.id),
        registrations: useAtomValue(adminProjectedEventRegistrationsAtom(eventWithStaticDates.id)),
      }),
      {
        wrapper: ({ children }: { readonly children: React.ReactNode }) => (
          <Provider
            initializeState={({ set }) => {
              set(idTokenAtom, TEST_ID_TOKEN)
              set(adminEventsAtom, [event])
              set(adminEventRegistrationsAtom(event.id), [reserve])
            }}
          >
            {children}
          </Provider>
        ),
      }
    )

    await act(async () => {
      await result.current.actions.refund(reserve, 'payment-1', 4500, 500)
    })

    const row = result.current.registrations.find((r) => r.id === reserve.id)
    expect(row).toMatchObject({ openRefunds: ['r-1'], refundAmount: 45, refundHandlingCost: 5 })
    expect(row?.refundStatus).toBe(isSynchronous ? 'SUCCESS' : undefined)
    expect(row && getPaymentPicture(event, row, []).unsettled).toBe(false)
  })
})

describe('useStoreEventResults', () => {
  const written = (time: string, result: string): EventResult => ({
    result,
    updatedAt: new Date(`2026-10-21T${time}Z`),
    updatedBy: 'Sihteeri',
  })

  const beatASave = { unlessLater: true }

  it.each<[string, EventResult | undefined, string, { unlessLater: boolean } | undefined]>([
    ['replaces a row without a result', undefined, 'ALO2', beatASave],
    ['replaces a result written before it', written('09:59:00', 'ALO1'), 'ALO2', beatASave],
    ['replaces a result written at the same moment', written('10:00:00', 'ALO1'), 'ALO2', beatASave],
    [
      'keeps a result written after a version that beat a save (KOE-1707)',
      written('10:01:00', 'ALO1'),
      'ALO1',
      beatASave,
    ],
    ["replaces a result stamped after the server's own answer", written('10:01:00', 'ALO1'), 'ALO2', undefined],
  ])('%s', async (_what, onRow, expected, options) => {
    const eventId = eventWithStaticDates.id
    const { result } = renderHook(
      () => ({
        registrations: useAtomValue(adminEventRegistrationsAtom(eventId)),
        setRegistrations: useSetAtom(adminEventRegistrationsAtom(eventId)),
        store: useStoreEventResults(eventId),
      }),
      { wrapper }
    )
    act(() => result.current.setRegistrations([{ ...registrationWithStaticDates, eventResult: onRow }]))

    await act(() =>
      result.current.store([{ eventResult: written('10:00:00', 'ALO2'), id: registrationWithStaticDates.id }], options)
    )

    expect(result.current.registrations[0].eventResult?.result).toBe(expected)
  })
})

describe('useKennelliittoResults', () => {
  const id = eventWithStaticDates.id
  const sentResult = {
    at: '2026-09-26T10:00:00.000Z',
    by: 'Sihteeri',
    day: '2026-09-26',
    payloadHash: 'h',
    status: 'sent' as const,
  }

  const sendOne = (kcResult: typeof sentResult | Omit<typeof sentResult, 'day'>) => {
    vi.mocked(registrationApi.sendKennelliittoResults).mockResolvedValueOnce({
      blockers: [],
      notAttempted: [],
      patches: [{ id: registrationWithStaticDates.id, kcResult }],
      reports: [],
    })
    const rendered = renderHook(
      () => ({ kc: useKennelliittoResults(id), registrations: useAtomValue(adminEventRegistrationsAtom(id)) }),
      { wrapper }
    )
    return rendered
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('holds the stored result of a sent dog with its time as a Date and its day as the day key it is', async () => {
    const { result } = sendOne(sentResult)

    await act(async () => {
      await result.current.kc.send([registrationWithStaticDates.id], { force: false })
    })

    const { kcResult } = result.current.registrations[0]
    expect(kcResult?.at).toEqual(new Date('2026-09-26T10:00:00.000Z'))
    expect(kcResult?.day).toBe('2026-09-26')
  })

  it('takes the number Kennelliitto knows the dog by from the same patch as what was sent (KOE-1653)', async () => {
    vi.mocked(registrationApi.sendKennelliittoResults).mockResolvedValueOnce({
      blockers: [],
      notAttempted: [],
      patches: [
        {
          dog: { name: registrationWithStaticDates.dog.name, regNo: 'FI25555/20' },
          id: registrationWithStaticDates.id,
          kcResult: { ...sentResult, regNo: 'FI25555/20' },
          updatedAt: '2026-09-26T10:00:00.000Z',
        },
      ],
      reports: [],
    })
    const { result } = renderHook(
      () => ({ kc: useKennelliittoResults(id), registrations: useAtomValue(adminEventRegistrationsAtom(id)) }),
      { wrapper }
    )

    await act(async () => {
      await result.current.kc.send([registrationWithStaticDates.id], {
        force: false,
        switchRegNos: [registrationWithStaticDates.id],
      })
    })

    const [registration] = result.current.registrations
    expect(registration.dog).toMatchObject({ name: registrationWithStaticDates.dog.name, regNo: 'FI25555/20' })
    expect(registration.kcResult).toMatchObject({ at: new Date('2026-09-26T10:00:00.000Z'), regNo: 'FI25555/20' })
    expect(registration.updatedAt).toEqual(new Date('2026-09-26T10:00:00.000Z'))
  })

  it('sends the whole sending’s choices with every chunk, a retried one too (KOE-1653)', async () => {
    const switchRegNos = ['a', 'b']
    vi.mocked(registrationApi.sendKennelliittoResults)
      .mockResolvedValueOnce({
        blockers: [],
        notAttempted: ['b'],
        patches: [],
        reports: [{ id: 'a', name: 'A', outcome: 'sent', regNo: 'FI1/20' }],
      })
      .mockResolvedValueOnce({ blockers: [], notAttempted: [], patches: [], reports: [] })
    const { result } = renderHook(() => useKennelliittoResults(id), { wrapper })

    await act(async () => {
      await result.current.send(['a', 'b'], { force: false, switchRegNos })
    })

    expect(registrationApi.sendKennelliittoResults).toHaveBeenNthCalledWith(
      1,
      id,
      ['a', 'b'],
      { force: false, switchRegNos },
      expect.any(String)
    )
    expect(registrationApi.sendKennelliittoResults).toHaveBeenNthCalledWith(
      2,
      id,
      ['b'],
      { force: false, switchRegNos },
      expect.any(String)
    )
  })

  it('has no day to convert when the stored result has none', async () => {
    const { day: _day, ...withoutDay } = sentResult
    const { result } = sendOne(withoutDay)

    await act(async () => {
      await result.current.kc.send([registrationWithStaticDates.id], { force: false })
    })

    expect(result.current.registrations[0].kcResult?.at).toBeInstanceOf(Date)
    expect(result.current.registrations[0].kcResult).not.toHaveProperty('day')
  })

  // Some of the dogs may have been sent either way, so the list is read from the server in both cases;
  // only an answer the server gave says its status (KOE-1140).
  it.each([
    ['no answer came', new TypeError('Failed to fetch'), undefined],
    ['the browser stopped waiting', new APIError(new Response(null, { status: 408 }), {}), undefined],
    ['the gateway got a broken answer', new APIError(new Response(null, { status: 502 }), {}), undefined],
    ['the gateway could not reach the server', new APIError(new Response(null, { status: 503 }), {}), undefined],
    ['the gateway timed out', new APIError(new Response(null, { status: 504 }), {}), undefined],
    ['the server failed', new APIError(new Response(null, { status: 500 }), {}), 500],
    ['the server refused the request', new APIError(new Response(null, { status: 400 }), {}), 400],
  ])('reports a sending cut short when %s, and reads the list again', async (_case, error, errorStatus) => {
    vi.mocked(registrationApi.sendKennelliittoResults).mockRejectedValueOnce(error)
    const { result } = renderHook(() => useKennelliittoResults(id), { wrapper })

    let summary: Awaited<ReturnType<typeof result.current.send>> | undefined
    await act(async () => {
      summary = await result.current.send([registrationWithStaticDates.id], { force: false })
    })

    expect(summary).toEqual({
      blockers: [],
      ...(errorStatus === undefined ? {} : { errorStatus }),
      interrupted: true,
      notAttempted: [registrationWithStaticDates.id],
      reports: [],
    })
    expect(registrationApi.getRegistrations).toHaveBeenCalledWith(id, expect.any(String))
  })

  it('does not read the list of a trial without a token, since an empty answer would say it has no dogs', async () => {
    const { result } = renderHook(() => useKennelliittoResults(id), {
      wrapper: ({ children }: { readonly children: React.ReactNode }) => (
        <Provider initializeState={({ set }) => set(idTokenAtom, '')}>{children}</Provider>
      ),
    })

    await expect(result.current.reload()).rejects.toThrow('missing token')
    expect(registrationApi.getRegistrations).not.toHaveBeenCalled()
  })
})

describe('adminEventRegistrationsAtom', () => {
  const eventId = 'event-for-updates'
  const row = (notes: string) => ({ ...registrationWithStaticDates, eventId, notes })

  afterEach(() => releaseAdminEventAtoms(eventId))

  it('builds an update on the loaded list when nothing has written to it yet', async () => {
    listRegistrations.mockResolvedValueOnce([row('loaded')])
    const store = createStore()
    store.set(idTokenAtom, TEST_ID_TOKEN)
    const listAtom = adminEventRegistrationsAtom(eventId)
    await store.get(listAtom)

    store.set(listAtom, (current) => current.map((item) => ({ ...item, notes: 'updated' })))

    expect(store.get(listAtom)).toEqual([row('updated')])
  })

  it('refuses an update while the first load is on its way', () => {
    listRegistrations.mockReturnValueOnce(new Promise(() => undefined))
    const store = createStore()
    store.set(idTokenAtom, TEST_ID_TOKEN)

    expect(() => store.set(adminEventRegistrationsAtom(eventId), (current) => current)).toThrow(
      'Cannot update registrations before they have loaded'
    )
  })
})

describe('refreshIfStale on a list nothing has written to (KOE-1698)', () => {
  const eventId = eventWithStaticDates.id

  it('merges an incremental answer into the loaded list', async () => {
    const stale = new Date('2020-01-01T00:00:00.000Z')
    const changed = { ...registrationWithStaticDates, notes: 'changed' }
    listRegistrations.mockResolvedValueOnce([registrationWithStaticDates])
    vi.mocked(registrationApi.getRegistrations).mockResolvedValueOnce({
      cursor: stale.getTime(),
      deletedIds: [],
      items: [changed],
    })
    const unseededWrapper = ({ children }: { readonly children: React.ReactNode }) => (
      <Provider
        initializeState={({ set }) => {
          set(idTokenAtom, TEST_ID_TOKEN)
          set(adminEventsAtom, [eventWithStaticDates])
          set(adminEventRegistrationsCursorAtom(eventId), stale)
          set(adminEventRegistrationsFetchedAtAtom(eventId), stale)
        }}
      >
        <Suspense fallback={null}>{children}</Suspense>
      </Provider>
    )

    const rendered = await act(async () =>
      renderHook(
        () => ({
          actions: useAdminRegistrationActions(eventId),
          registrations: useAtomValue(adminEventRegistrationsAtom(eventId)),
        }),
        { wrapper: unseededWrapper }
      )
    )
    const { result } = rendered
    await vi.waitFor(() => expect(result.current?.registrations).toEqual([registrationWithStaticDates]))

    await act(async () => {
      await result.current.actions.refreshIfStale()
    })

    expect(result.current.registrations).toEqual([changed])
    releaseAdminEventAtoms(eventId)
  })
})

describe('adminEventRegistrationsReloadAtom', () => {
  const eventId = 'event-for-reload'
  const OTHER_TOKEN = makeTestIdToken({ sub: 'someone-else' })
  const row = (notes: string, updatedAt: string) => ({
    ...registrationWithStaticDates,
    eventId,
    modifiedAt: new Date(updatedAt),
    notes,
    updatedAt: new Date(updatedAt),
  })

  const signedInStore = () => {
    const store = createStore()
    store.set(idTokenAtom, TEST_ID_TOKEN)
    return store
  }

  const pendingRead = () => {
    let resolve: (registrations: Registration[]) => void = () => undefined
    const promise = new Promise<Registration[]>((res) => {
      resolve = res
    })
    listRegistrations.mockReturnValueOnce(promise)
    return { resolve }
  }

  beforeEach(() => {
    vi.mocked(registrationApi.getRegistrations).mockClear()
  })
  afterEach(() => releaseAdminEventAtoms(eventId))

  it('writes and returns the whole list, without a row the answer no longer has', async () => {
    const store = signedInStore()
    store.set(adminEventRegistrationsAtom(eventId), [
      row('kept', '2026-01-01'),
      { ...row('gone', '2026-01-01'), id: 'x' },
    ])
    const answer = [row('read', '2026-01-02')]
    listRegistrations.mockResolvedValueOnce(answer)

    await expect(store.set(adminEventRegistrationsReloadAtom, eventId)).resolves.toEqual(answer)

    expect(store.get(adminEventRegistrationsAtom(eventId))).toEqual(answer)
    expect(registrationApi.getRegistrations).toHaveBeenCalledWith(eventId, TEST_ID_TOKEN)
  })

  it('does not replace a row that became newer during the read', async () => {
    const store = signedInStore()
    store.set(adminEventRegistrationsAtom(eventId), [row('before', '2026-01-01')])
    const read = pendingRead()
    const reload = store.set(adminEventRegistrationsReloadAtom, eventId)

    const saved = row('saved', '2026-01-03')
    store.set(adminEventRegistrationsAtom(eventId), [saved])
    read.resolve([row('read', '2026-01-02')])
    await reload

    expect(store.get(adminEventRegistrationsAtom(eventId))).toEqual([saved])
  })

  it('takes the answer as it is while the first load is on its way', async () => {
    const store = signedInStore()
    listRegistrations
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValueOnce([row('read', '2026-01-02')])
    void store.get(adminEventRegistrationsAtom(eventId))

    await store.set(adminEventRegistrationsReloadAtom, eventId)

    expect(store.get(adminEventRegistrationsAtom(eventId))).toEqual([row('read', '2026-01-02')])
  })

  it('reads and writes nothing without a token', async () => {
    const store = createStore()
    store.set(idTokenAtom, undefined)

    await expect(store.set(adminEventRegistrationsReloadAtom, eventId)).resolves.toBeUndefined()

    expect(registrationApi.getRegistrations).not.toHaveBeenCalled()
  })

  it('drops the answer when the token changed during the read', async () => {
    const store = signedInStore()
    const before = [row('before', '2026-01-01')]
    store.set(adminEventRegistrationsAtom(eventId), before)
    const read = pendingRead()
    const reload = store.set(adminEventRegistrationsReloadAtom, eventId)

    store.set(idTokenAtom, OTHER_TOKEN)
    read.resolve([row('previous user', '2026-01-02')])

    await expect(reload).resolves.toBeUndefined()
    expect(store.get(adminEventRegistrationsAtom(eventId))).toBe(before)
  })

  it('does not put an instance back after the atoms were released, for the next login to find', async () => {
    const store = signedInStore()
    store.set(adminEventRegistrationsAtom(eventId), [row('before', '2026-01-01')])
    const read = pendingRead()
    const reload = store.set(adminEventRegistrationsReloadAtom, eventId)

    releaseAdminEventAtoms(eventId)
    read.resolve([row('read', '2026-01-02')])
    await reload

    expect([...adminEventRegistrationsAtom.getParams()]).not.toContain(eventId)
  })
})
