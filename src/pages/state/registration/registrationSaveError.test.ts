import type { TFunction } from 'i18next'
import type { Registration } from '@/types'
import { APIError } from '@/api/http'
import { showRegistrationSaveConflict } from './registrationSaveError'

const registration = {
  dog: {
    name: 'Test Dog',
    regNo: 'FI12345/24',
  },
} as Registration

const t = vi.fn()
// A branded TFunction cannot be satisfied by a plain mock; converted at this one boundary.
const translate = t as unknown as TFunction
const enqueueSnackbar = vi.fn()

const conflict = (body: Record<string, unknown>) =>
  new APIError(new Response(null, { status: 409, statusText: 'Conflict' }), body)

describe('showRegistrationSaveConflict', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    t.mockImplementation((key: string, options?: Record<string, unknown>) => `${key} ${JSON.stringify(options)}`)
  })

  it('shows a persistent error for suppressed email addresses', () => {
    const handled = showRegistrationSaveConflict(
      conflict({ email: 'handler@example.com', error: 'emailSuppressed', reason: 'smtp; 550 user unknown' }),
      { enqueueSnackbar, event: {}, registration, t: translate }
    )

    expect(handled).toBe(true)
    expect(t).toHaveBeenCalledWith('registration.notifications.emailSuppressed', {
      email: 'handler@example.com',
      reason: 'smtp; 550 user unknown',
    })
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining('emailSuppressed'), {
      persist: true,
      variant: 'error',
    })
  })

  it('shows a duplicate registration message for other conflict responses', () => {
    const handled = showRegistrationSaveConflict(conflict({ cancelled: true }), {
      enqueueSnackbar,
      event: {
        contactInfo: {
          secretary: {
            email: 'secretary@example.com',
            name: 'Secretary',
            phone: '050 123',
          },
        },
      },
      registration,
      t: translate,
    })

    expect(handled).toBe(true)
    expect(t).toHaveBeenCalledWith('registration.notifications.alreadyRegistered', {
      contact: 'Secretary, 050 123, secretary@example.com',
      context: 'cancel',
      reg: registration,
    })
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining('alreadyRegistered'), {
      persist: true,
      variant: 'info',
    })
  })

  it('shows an edit conflict instead of a duplicate registration message for stale data', () => {
    const handled = showRegistrationSaveConflict(conflict({ error: 'staleData' }), {
      enqueueSnackbar,
      event: {},
      registration,
      t: translate,
    })

    expect(handled).toBe(true)
    expect(t).toHaveBeenCalledWith('registration.notifications.staleData')
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining('staleData'), {
      persist: true,
      variant: 'error',
    })
  })

  it('shows a temporary self-service message for an active payment reservation', () => {
    const handled = showRegistrationSaveConflict(conflict({ error: 'paymentInProgress' }), {
      enqueueSnackbar,
      event: {},
      registration,
      t: translate,
    })

    expect(handled).toBe(true)
    expect(t).toHaveBeenCalledWith('registration.notifications.paymentInProgress')
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining('paymentInProgress'), {
      variant: 'info',
    })
  })

  // KOE-1705: a class the dog's result cannot follow it to is no duplicate registration.
  it.each([
    [
      409,
      { dogs: [{ class: 'ALO', exercises: [1], id: 'a', name: 'Test Dog', number: 1 }], error: 'resultMoveRefused' },
      'event.resultMoveRefused.lost',
    ],
    [423, { error: 'resultsLocked' }, 'event.resultsLocked'],
  ])('tells why the results refuse the save (%i)', (status, body, key) => {
    const handled = showRegistrationSaveConflict(new APIError(new Response(null, { status }), body), {
      enqueueSnackbar,
      event: {},
      registration,
      t: translate,
    })

    expect(handled).toBe(true)
    expect(enqueueSnackbar).toHaveBeenCalledTimes(1)
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.stringContaining(key), { persist: true, variant: 'error' })
  })

  it('returns false for non-conflict errors', () => {
    const handled = showRegistrationSaveConflict(new Error('boom'), {
      enqueueSnackbar,
      event: {},
      registration,
      t: translate,
    })

    expect(handled).toBe(false)
    expect(enqueueSnackbar).not.toHaveBeenCalled()
  })
})
