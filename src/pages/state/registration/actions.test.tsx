import type React from 'react'
import type { ManualTestResult } from '@/types'
import { act, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { eventWithStaticDates } from '@/__mockData__/events'
import { paymentPictureWith } from '@/__mockData__/paymentPicture'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import { APIError } from '@/api/http'
import * as registrationApi from '@/api/registration'
import { idTokenAtom } from '../user/atoms'
import { useRegistrationActions } from './actions'

const mockEnqueueSnackbar = vi.fn()

vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: mockEnqueueSnackbar }),
}))

vi.mock('@/api/registration')

function wrapper({ children }: { readonly children: React.ReactNode }) {
  return <Provider>{children}</Provider>
}

describe('useRegistrationActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('cancels registration with patch operations', async () => {
    const registration = { ...registrationWithStaticDates, editToken: 'participant-token' }
    const savedRegistration = { ...registration, cancelled: true, cancelReason: 'dog-heat' }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(savedRegistration)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    let saved: Awaited<ReturnType<typeof result.current.cancel>> | undefined
    await act(async () => {
      saved = await result.current.cancel(registration, 'dog-heat')
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: registration.eventId,
        id: registration.id,
        operations: [
          { path: ['cancelReason'], type: 'CREATE', value: 'dog-heat' },
          { path: ['cancelled'], type: 'CREATE', value: true },
        ],
      },
      'participant-token',
      undefined
    )
    expect(saved).toBe(savedRegistration)
    expect(mockEnqueueSnackbar).toHaveBeenCalledWith('registration.cancelDialog.done', { variant: 'info' })
  })

  it('confirms registration with the participant edit token', async () => {
    const registration = { ...registrationWithStaticDates, editToken: 'participant-token' }
    const confirmedRegistration = { ...registration, confirmed: true }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(confirmedRegistration)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    await act(async () => {
      await result.current.confirm(registration, eventWithStaticDates)
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: registration.eventId,
        id: registration.id,
        operations: [{ path: ['confirmed'], type: 'CREATE', value: true }],
      },
      'participant-token',
      undefined
    )
  })

  it('says there is no place to confirm and answers with the entry as it is stored (KOE-1791)', async () => {
    const registration = { ...registrationWithStaticDates, editToken: 'participant-token', hasPlace: true }
    const stored = { ...registration, hasPlace: false }
    vi.spyOn(registrationApi, 'patchRegistration').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 410 }), { error: 'placeNotHeld' })
    )
    vi.spyOn(registrationApi, 'getRegistration').mockResolvedValueOnce(stored)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    await act(async () => {
      expect(await result.current.confirm(registration, eventWithStaticDates)).toBe(stored)
    })

    expect(registrationApi.getRegistration).toHaveBeenCalledWith(
      registration.eventId,
      registration.id,
      'participant-token'
    )
    expect(mockEnqueueSnackbar).toHaveBeenCalledExactlyOnceWith('registration.notifications.placeNotHeld', {
      variant: 'info',
    })
  })

  it('saves edited registration with patch operations', async () => {
    const savedRegistration = { ...registrationWithStaticDates, editToken: 'participant-token' }
    const editedRegistration = { ...savedRegistration, notes: 'changed notes' }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(editedRegistration)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    let saved: Awaited<ReturnType<typeof result.current.save>> | undefined
    await act(async () => {
      saved = await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: savedRegistration.eventId,
        id: savedRegistration.id,
        operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }],
      },
      'participant-token',
      undefined
    )
    expect(registrationApi.patchRegistration).not.toHaveBeenCalledWith(
      expect.objectContaining({ dog: expect.anything() })
    )
    expect(saved).toBe(editedRegistration)
  })

  // KOE-1530, a regression guard (it passes on the code before the picture too): a save never sends the
  // payment picture, even when the row the form holds carries another one than the saved row.
  it('never sends the payment picture, whatever the edited row holds', async () => {
    const savedRegistration = {
      ...registrationWithStaticDates,
      editToken: 'participant-token',
      payment: paymentPictureWith({ canPay: true, due: 7, status: 'partial' }),
    }
    const editedRegistration = {
      ...savedRegistration,
      notes: 'changed notes',
      payment: paymentPictureWith({ due: 99, status: 'unpaid' }),
    }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(editedRegistration)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })
    await act(async () => {
      await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: savedRegistration.eventId,
        id: savedRegistration.id,
        operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }],
      },
      'participant-token',
      undefined
    )
  })

  // The "saved" snackbar follows the picture the save answered, not the stored status of the row sent.
  it('says a saved place was paid by the picture the save answered', async () => {
    // No stored status on either row: only the picture can say it was paid.
    const savedRegistration = {
      ...registrationWithStaticDates,
      editToken: 'participant-token',
      paymentStatus: undefined,
    }
    const editedRegistration = { ...savedRegistration, notes: 'changed notes' }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce({
      ...editedRegistration,
      payment: paymentPictureWith(),
    })

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })
    await act(async () => {
      await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('registration.modified'),
      expect.objectContaining({ variant: 'success' })
    )
  })

  // A place paid, fully refunded, lifted and not yet paid again has a stored SUCCESS but no money
  // standing: it is not said to be paid (an intended change from reading the stored status).
  it('does not say a place with a stored SUCCESS but no money standing was paid', async () => {
    const savedRegistration = { ...registrationWithStaticDates, editToken: 'participant-token' }
    const editedRegistration = { ...savedRegistration, notes: 'changed notes', paymentStatus: 'SUCCESS' as const }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce({
      ...editedRegistration,
      payment: paymentPictureWith({ canPay: true, due: 123, standing: false, status: 'unpaid' }),
    })

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })
    await act(async () => {
      await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(mockEnqueueSnackbar).not.toHaveBeenCalled()
  })

  // The 304 answer (nothing changed) keeps the row as it is, with the picture it carries.
  it('says a place paid when the save answered 304 and the row carries a standing picture', async () => {
    const savedRegistration = {
      ...registrationWithStaticDates,
      editToken: 'participant-token',
      paymentStatus: undefined,
    }
    const editedRegistration = { ...savedRegistration, notes: 'changed notes', payment: paymentPictureWith() }
    vi.spyOn(registrationApi, 'patchRegistration').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 304, statusText: 'Not Modified' }), '')
    )

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })
    await act(async () => {
      await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('registration.modified'),
      expect.objectContaining({ variant: 'success' })
    )
  })

  // A new entry saved: the server's answer carries the picture, and it is the answer that says paid.
  it('says a new entry paid by the picture the create answered', async () => {
    const { id: _id, ...entry } = { ...registrationWithStaticDates, paymentStatus: undefined }
    vi.spyOn(registrationApi, 'postRegistration').mockResolvedValueOnce({
      ...registrationWithStaticDates,
      payment: paymentPictureWith(),
      paymentStatus: undefined,
    })

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })
    await act(async () => {
      await result.current.save({ ...entry, id: '' }, eventWithStaticDates)
    })

    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('registration.saved'),
      expect.objectContaining({ variant: 'success' })
    )
  })

  it('does not send client-derived qualification fields when adding a result', async () => {
    const savedRegistration = {
      ...registrationWithStaticDates,
      payment: paymentPictureWith({ canPay: true, due: 123, standing: false, status: 'unpaid' }),
      results: [],
      updatedAt: new Date('2026-08-16T12:21:00.000Z'),
    }
    const manualResult: ManualTestResult = {
      class: 'NOU',
      date: '2026-08-16',
      id: 'manual-result',
      judge: 'Judge',
      location: 'Location',
      official: false,
      regNo: registrationWithStaticDates.dog.regNo,
      result: 'NOU1',
      type: 'NOU',
    }
    const editedRegistration = {
      ...savedRegistration,
      group: { key: 'reserve', number: 1 },
      payment: paymentPictureWith(),
      qualifies: false,
      qualifyingResults: [{ ...manualResult, qualifying: true }],
      results: [manualResult],
      updatedAt: new Date('2026-08-16T12:19:41.030Z'),
    }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(editedRegistration)

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    await act(async () => {
      await result.current.save(editedRegistration, eventWithStaticDates, savedRegistration)
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: savedRegistration.eventId,
        id: savedRegistration.id,
        operations: [{ path: ['results', 0], type: 'CREATE', value: manualResult }],
      },
      undefined,
      undefined
    )
  })

  it('handles 304 from save action as a successful no-op', async () => {
    const editedRegistration = { ...registrationWithStaticDates, notes: 'changed notes' }
    vi.spyOn(registrationApi, 'patchRegistration').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 304, statusText: 'Not Modified' }), '')
    )

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    let saved: Awaited<ReturnType<typeof result.current.save>> | undefined
    await act(async () => {
      saved = await result.current.save(editedRegistration, eventWithStaticDates, registrationWithStaticDates)
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      {
        eventId: registrationWithStaticDates.eventId,
        id: registrationWithStaticDates.id,
        operations: [{ path: ['notes'], type: 'CHANGE', value: 'changed notes' }],
      },
      undefined,
      undefined
    )
    expect(saved).toEqual(editedRegistration)
  })

  it('handles save conflicts and returns undefined', async () => {
    vi.spyOn(registrationApi, 'postRegistration').mockRejectedValueOnce(
      new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), {
        email: 'owner@example.com',
        error: 'emailSuppressed',
        reason: 'smtp; 550 user unknown',
      })
    )

    const { result } = renderHook(() => useRegistrationActions(), { wrapper })

    let saved: Awaited<ReturnType<typeof result.current.save>>
    await act(async () => {
      saved = await result.current.save(registrationWithStaticDates, eventWithStaticDates)
    })

    expect(saved!).toBeUndefined()
    expect(mockEnqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining('registration.notifications.emailSuppressed'),
      {
        persist: true,
        variant: 'error',
      }
    )
  })
})

describe('useRegistrationActions when logged in', () => {
  const encodeBase64Url = (value: string) => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  const idToken = `header.${encodeBase64Url(JSON.stringify({ exp: Date.now() / 1000 + 3600 }))}.signature`

  it('sends the id token along with the edit token, so the rows carry the login', async () => {
    const store = createStore()
    store.set(idTokenAtom, idToken)
    const loggedIn = ({ children }: { readonly children: React.ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    )
    const savedRegistration = { ...registrationWithStaticDates, editToken: 'participant-token' }
    vi.spyOn(registrationApi, 'patchRegistration').mockResolvedValueOnce(savedRegistration)
    const { result } = renderHook(() => useRegistrationActions(), { wrapper: loggedIn })

    await act(async () => {
      await result.current.save(
        { ...savedRegistration, notes: 'changed notes' },
        eventWithStaticDates,
        savedRegistration
      )
    })

    expect(registrationApi.patchRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ id: savedRegistration.id }),
      'participant-token',
      idToken
    )
  })
})
