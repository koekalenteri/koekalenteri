import type { CancelledRegistration } from '../lib/payments/payment'
import { vi } from 'vitest'
import { answerRejections, constructPartialAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockLambda = vi.fn((_name, fn) => answerRejections(fn, mockResponse))
const mockResponse = vi.fn().mockImplementation((statusCode: number, body: unknown) => ({
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json' },
  statusCode,
}))
const mockParseParams = vi.fn()
const mockVerifyParams = vi.fn()
const mockGetRegistration = vi.fn()
const mockGetRegistrationEditToken = vi.fn()
const mockReadTransaction = vi.fn()
const mockGetEvent = vi.fn()
const mockPublishCancelledRegistration = vi.fn()
const mockSettleFailedTransaction = vi.fn()

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  LambdaError: class LambdaError extends Error {},
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/event', () => ({
  getEvent: mockGetEvent,
}))

// The settle is the shared step every other failure writer uses too, tested in lib/payments/payment.test.ts; this
// handler only has to hand it the row and send on whatever it answers with (KOE-1526, KOE-1529).
vi.doMock('../lib/payments/payment', async () => ({
  // The real class: the handler tells a refusal from a failure by it (KOE-1484).
  CallbackRefusedError: (await vi.importActual<typeof import('../lib/payments/payment')>('../lib/payments/payment'))
    .CallbackRefusedError,
  // The real check: a refund's parameters never settle a payment (KOE-1608).
  parseParams: mockParseParams,
  publishCancelledRegistration: mockPublishCancelledRegistration,
  // The real read and check, over the mocked repository: a stored transaction of the wrong type is
  // refused before anything is written (KOE-1608).
  readCallbackTransaction: (await vi.importActual<typeof import('../lib/payments/payment')>('../lib/payments/payment'))
    .readCallbackTransaction,
  settleFailedTransaction: mockSettleFailedTransaction,
  verifyParams: mockVerifyParams,
}))

vi.doMock('../lib/secrets', async () => ({
  ...(await vi.importActual<typeof import('../lib/secrets')>('../lib/secrets')),
  getPaytrailConfig: () => Promise.resolve({ PAYTRAIL_SECRET: 'the-real-secret' }),
}))

vi.doMock('../lib/registration', () => ({
  getRegistration: mockGetRegistration,
  getRegistrationEditToken: mockGetRegistrationEditToken,
}))

vi.doMock('../lib/repositories/transactionRepository', () => ({
  readTransaction: mockReadTransaction,
}))

const { default: paymentVerifyLambda } = await import('./handler')
const { CallbackRefusedError, verifyParams: realVerifyParams } =
  await vi.importActual<typeof import('../lib/payments/payment')>('../lib/payments/payment')
const { paytrail } = await import('../lib/payments/paytrail')

describe('paymentVerifyLambda', () => {
  const now = new Date('2026-12-24T12:00:00.000Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  const MINUTE = 60 * 1000
  const HOUR = 60 * MINUTE

  const event = constructPartialAPIGwEvent({
    body: JSON.stringify({
      'checkout-amount': '5000',
      'checkout-provider': 'paytrail',
      'checkout-reference': 'event123:reg456',
      'checkout-status': 'ok',
      'checkout-transaction-id': 'tx123',
    }),
    headers: {},
  })

  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] })
    vi.clearAllMocks()

    // Default mock implementations
    mockParseParams.mockReturnValue({
      eventId: 'event123',
      provider: 'paytrail',
      registrationId: 'reg456',
      status: 'ok',
      transactionId: 'tx123',
    })

    mockVerifyParams.mockResolvedValue(undefined)
    mockGetEvent.mockResolvedValue({ organizer: { id: 'org-1' } })

    mockReadTransaction.mockResolvedValue({
      amount: 5000,
      createdAt: ago(5 * MINUTE),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'tx123',
      type: 'payment',
      user: 'user123',
    })

    mockGetRegistration.mockResolvedValue({
      eventId: 'event123',
      id: 'reg456',
      openPayments: ['tx123'],
    })
    mockGetRegistrationEditToken.mockReturnValue('edit-token')

    mockSettleFailedTransaction.mockResolvedValue({ changed: false, moved: false })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers an error and settles nothing for a refund transaction (KOE-1608)', async () => {
    mockParseParams.mockReturnValueOnce({
      eventId: 'event123',
      provider: 'paytrail',
      registrationId: 'reg456',
      status: 'fail',
      transactionId: 'tx123',
    })
    mockReadTransaction.mockResolvedValueOnce({
      amount: 5000,
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'tx123',
      type: 'refund',
      user: 'secretary',
    })
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await paymentVerifyLambda(event)

    expect(loggedLines(consoleSpy)).toContainEqual(expect.objectContaining({ message: 'failed to verify payment' }))
    consoleSpy.mockRestore()
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
    expect(mockPublishCancelledRegistration).not.toHaveBeenCalled()
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      { eventId: 'event123', paymentStatus: 'fail', registrationId: 'reg456', status: 'error' },
      event
    )
  })

  it('verifies a successful payment correctly', async () => {
    const result = await paymentVerifyLambda(event)

    // Verify params were parsed and verified
    expect(mockParseParams).toHaveBeenCalledWith({
      'checkout-amount': '5000',
      'checkout-provider': 'paytrail',
      'checkout-reference': 'event123:reg456',
      'checkout-status': 'ok',
      'checkout-transaction-id': 'tx123',
    })
    expect(mockVerifyParams).toHaveBeenCalledWith({
      'checkout-amount': '5000',
      'checkout-provider': 'paytrail',
      'checkout-reference': 'event123:reg456',
      'checkout-status': 'ok',
      'checkout-transaction-id': 'tx123',
    })

    // Verify transaction was retrieved
    expect(mockReadTransaction).toHaveBeenCalledWith('tx123')

    expect(mockGetRegistration).toHaveBeenCalledWith('event123', 'reg456')
    expect(mockGetRegistrationEditToken).toHaveBeenCalledWith({
      eventId: 'event123',
      id: 'reg456',
      openPayments: ['tx123'],
    })

    // Verify the settle step was never reached for a successful payment
    expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
    expect(mockPublishCancelledRegistration).not.toHaveBeenCalled()

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        editToken: 'edit-token',
        eventId: 'event123',
        paymentStatus: 'ok',
        registrationId: 'reg456',
        status: 'ok',
      },
      event
    )

    // Verify the result
    expect(result).toEqual(
      expect.objectContaining({
        body: expect.any(String),
        statusCode: 200,
      })
    )
  })

  it('handles a failed payment correctly', async () => {
    const cancelled = {
      eventId: 'event123',
      field: 'openPayments',
      registrationId: 'reg456',
    } satisfies CancelledRegistration
    mockSettleFailedTransaction.mockResolvedValueOnce({ cancelled, changed: true, moved: true })
    mockParseParams.mockReturnValueOnce({
      eventId: 'event123',
      provider: 'paytrail',
      registrationId: 'reg456',
      status: 'fail',
      transactionId: 'tx123',
    })

    await paymentVerifyLambda(event)

    // Verify transaction was retrieved
    expect(mockReadTransaction).toHaveBeenCalledWith('tx123')

    // Verify registration was retrieved for a failed payment
    expect(mockGetRegistration).toHaveBeenCalledWith('event123', 'reg456')

    // Settled through the one step the provider's own cancel callback uses too (KOE-1526, KOE-1529).
    expect(mockSettleFailedTransaction).toHaveBeenCalledWith(
      {
        amount: 5000,
        createdAt: ago(5 * MINUTE),
        reference: 'event123:reg456',
        status: 'pending',
        transactionId: 'tx123',
        type: 'payment',
        user: 'user123',
      },
      { eventId: 'event123', id: 'reg456', openPayments: ['tx123'] },
      'openPayments',
      {
        auditActor: expect.any(Function),
        auditMessage: expect.any(Function),
        provider: 'paytrail',
      }
    )
    expect(mockPublishCancelledRegistration).toHaveBeenCalledWith(cancelled)

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        editToken: 'edit-token',
        eventId: 'event123',
        paymentStatus: 'fail',
        registrationId: 'reg456',
        status: 'error',
      },
      event
    )
  })

  // A toistettu (retried) or racing fail return finds the settle step has nothing left to change
  // (rule 4): the handler still calls it every time, idempotently, and just does not publish again.
  it('calls the settle step every time, but publishes nothing once the transaction has already settled', async () => {
    mockParseParams.mockReturnValueOnce({
      eventId: 'event123',
      provider: 'paytrail',
      registrationId: 'reg456',
      status: 'fail',
      transactionId: 'tx123',
    })

    mockGetRegistration.mockResolvedValueOnce({
      eventId: 'event123',
      id: 'reg456',
      openPayments: [],
    })

    await paymentVerifyLambda(event)

    expect(mockGetRegistration).toHaveBeenCalledWith('event123', 'reg456')
    expect(mockSettleFailedTransaction).toHaveBeenCalledTimes(1)
    expect(mockPublishCancelledRegistration).not.toHaveBeenCalled()

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        editToken: 'edit-token',
        eventId: 'event123',
        paymentStatus: 'fail',
        registrationId: 'reg456',
        status: 'error',
      },
      event
    )
  })

  describe('a step that fails after the return was verified (KOE-1625)', () => {
    const cancelled = {
      eventId: 'event123',
      field: 'openPayments',
      registrationId: 'reg456',
    } satisfies CancelledRegistration

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mockParseParams.mockReturnValueOnce({
        eventId: 'event123',
        provider: 'paytrail',
        registrationId: 'reg456',
        status: 'fail',
        transactionId: 'tx123',
      })
    })

    afterEach(() => {
      vi.mocked(console.error).mockRestore()
    })

    it.each([
      {
        fail: () => mockSettleFailedTransaction.mockRejectedValueOnce(new Error('write failed')),
        step: 'settling the transaction',
      },
      {
        fail: () => {
          mockSettleFailedTransaction.mockResolvedValueOnce({ cancelled, changed: true, moved: true })
          mockPublishCancelledRegistration.mockRejectedValueOnce(new Error('publish failed'))
        },
        step: 'publishing the registration',
      },
    ])('answers error with the edit token when $step fails', async ({ fail }) => {
      fail()

      await paymentVerifyLambda(event)

      expect(mockResponse).toHaveBeenCalledTimes(1)
      expect(mockResponse).toHaveBeenCalledWith(
        200,
        {
          editToken: 'edit-token',
          eventId: 'event123',
          paymentStatus: 'fail',
          registrationId: 'reg456',
          status: 'error',
        },
        event
      )
    })

    it('answers error without an edit token when the registration could not be read', async () => {
      mockGetRegistration.mockRejectedValueOnce(new Error('read failed'))

      await paymentVerifyLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        200,
        { eventId: 'event123', paymentStatus: 'fail', registrationId: 'reg456', status: 'error' },
        event
      )
    })

    it('never answers refused with an edit token, whichever step refuses', async () => {
      mockSettleFailedTransaction.mockRejectedValueOnce(new CallbackRefusedError('refused'))

      await paymentVerifyLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        200,
        { eventId: 'event123', paymentStatus: 'fail', registrationId: 'reg456', status: 'refused' },
        event
      )
    })
  })

  // The time is the stored row's: when its payment last moved, else when it was created.
  describe('how long a return is answered with the edit token (KOE-1625)', () => {
    const returnWith = async (status: string, row: Record<string, unknown>) => {
      mockParseParams.mockReturnValueOnce({
        eventId: 'event123',
        provider: 'paytrail',
        registrationId: 'reg456',
        status,
        transactionId: 'tx123',
      })
      mockReadTransaction.mockResolvedValueOnce({
        amount: 5000,
        createdAt: ago(3 * HOUR),
        reference: 'event123:reg456',
        transactionId: 'tx123',
        type: 'payment',
        ...row,
      })
      await paymentVerifyLambda(event)
    }
    const answer = (paymentStatus: string, status: string) => ({
      eventId: 'event123',
      paymentStatus,
      registrationId: 'reg456',
      status,
    })

    it.each([
      {
        name: 'an ok payment settled just under an hour ago',
        returned: 'ok',
        row: { status: 'ok', statusAt: ago(HOUR - 1) },
      },
      { name: 'an ok payment the callback has not reached', returned: 'ok', row: { status: 'new' } },
      {
        name: 'an ok payment whose attempt was given up on hours ago, before the callback',
        returned: 'ok',
        row: { status: 'fail', statusAt: ago(2 * HOUR) },
      },
      { name: 'a pending payment the callback has not reached', returned: 'pending', row: { status: 'new' } },
      {
        name: 'a pending payment recorded a minute ago',
        returned: 'pending',
        row: { status: 'pending', statusAt: ago(MINUTE) },
      },
      { name: 'a failed payment this return settles', returned: 'fail', row: { status: 'new' } },
      {
        name: 'a payment pending for hours that this return settles as failed',
        returned: 'fail',
        row: { status: 'pending', statusAt: ago(2 * HOUR) },
      },
      {
        name: 'a payment failed just under an hour ago',
        returned: 'fail',
        row: { status: 'fail', statusAt: ago(HOUR - 1) },
      },
    ])('has it for $name', async ({ returned, row }) => {
      await returnWith(returned, row)

      expect(mockResponse).toHaveBeenCalledWith(
        200,
        { ...answer(returned, returned === 'fail' ? 'error' : 'ok'), editToken: 'edit-token' },
        event
      )
    })

    it.each([
      { name: 'an ok payment settled exactly an hour ago', returned: 'ok', row: { status: 'ok', statusAt: ago(HOUR) } },
      {
        name: 'an ok payment settled over an hour ago',
        returned: 'ok',
        row: { status: 'ok', statusAt: ago(2 * HOUR) },
      },
      { name: 'an ok payment without a status time', returned: 'ok', row: { status: 'ok' } },
      { name: 'an unreadable status time', returned: 'ok', row: { status: 'ok', statusAt: 'not a date' } },
      { name: 'a missing creation time', returned: 'ok', row: { createdAt: undefined, status: 'new' } },
      {
        name: 'an ok payment the callback has not reached in a day',
        returned: 'ok',
        row: { createdAt: ago(24 * HOUR), status: 'new' },
      },
      {
        name: 'a day-old payment this return settles as failed',
        returned: 'fail',
        row: { createdAt: ago(24 * HOUR), status: 'pending', statusAt: ago(MINUTE) },
      },
      {
        name: 'a delayed payment settled days after it was created',
        returned: 'ok',
        row: { createdAt: ago(72 * HOUR), status: 'ok', statusAt: ago(MINUTE) },
      },
      { name: 'a payment pending for an hour', returned: 'pending', row: { status: 'pending', statusAt: ago(HOUR) } },
      { name: 'a payment delayed for days', returned: 'delayed', row: { status: 'delayed', statusAt: ago(48 * HOUR) } },
      { name: 'a payment failed exactly an hour ago', returned: 'fail', row: { status: 'fail', statusAt: ago(HOUR) } },
      { name: 'a payment failed over an hour ago', returned: 'fail', row: { status: 'fail', statusAt: ago(2 * HOUR) } },
    ])('leaves it out for $name, and answers the status as before', async ({ returned, row }) => {
      await returnWith(returned, row)

      // toHaveBeenCalledWith takes a key that is undefined for a missing one, as JSON does.
      expect(mockResponse).toHaveBeenCalledWith(200, answer(returned, returned === 'fail' ? 'error' : 'ok'), event)
      expect(mockSettleFailedTransaction).toHaveBeenCalledTimes(returned === 'fail' ? 1 : 0)
    })

    // The first call settles the row, which gives it a new status time.
    it('leaves it out each time the same failed return comes on a payment over a day old', async () => {
      const createdAt = ago(25 * HOUR)

      await returnWith('fail', { createdAt, status: 'pending', statusAt: ago(24 * HOUR) })
      await returnWith('fail', { createdAt, status: 'fail', statusAt: ago(0) })

      expect(mockResponse).toHaveBeenCalledTimes(2)
      expect(mockResponse).toHaveBeenNthCalledWith(1, 200, answer('fail', 'error'), event)
      expect(mockResponse).toHaveBeenNthCalledWith(2, 200, answer('fail', 'error'), event)
      expect(mockSettleFailedTransaction).toHaveBeenCalledTimes(2)
    })

    it('leaves it out of the error answer after an hour', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      mockSettleFailedTransaction.mockRejectedValueOnce(new Error('write failed'))

      await returnWith('fail', { status: 'fail', statusAt: ago(HOUR) })

      expect(loggedLines(consoleSpy)).toContainEqual(expect.objectContaining({ message: 'failed to verify payment' }))
      consoleSpy.mockRestore()
      expect(mockResponse).toHaveBeenCalledWith(200, answer('fail', 'error'), event)
    })
  })

  it('throws error if transaction is not found', async () => {
    mockReadTransaction.mockResolvedValueOnce(null)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await paymentVerifyLambda(event)

    // Verify transaction was attempted to be retrieved
    expect(mockReadTransaction).toHaveBeenCalledWith('tx123')

    // Verify error was logged
    expect(consoleSpy).toHaveBeenCalled()
    consoleSpy.mockRestore()

    // Verify response was returned with error status
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        eventId: 'event123',
        paymentStatus: 'ok',
        registrationId: 'reg456',
        status: 'error',
      },
      event
    )
  })

  it('handles verification errors gracefully', async () => {
    const error = new Error('Verification failed')
    mockVerifyParams.mockRejectedValueOnce(error)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await paymentVerifyLambda(event)

    // Verify error was logged
    expect(loggedLines(consoleSpy)).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ message: 'Verification failed' }),
        message: 'failed to verify payment',
      })
    )

    // Verify response was returned with error status
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        eventId: 'event123',
        paymentStatus: 'ok',
        registrationId: 'reg456',
        status: 'error',
      },
      event
    )

    consoleSpy.mockRestore()
  })

  describe('the real signature check (KOE-1484)', () => {
    beforeEach(() => {
      mockVerifyParams.mockImplementationOnce(realVerifyParams)
    })

    it('answers refused, with no edit token, for a signature that does not match', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await paymentVerifyLambda(event)

      expect(loggedLines(consoleSpy)).toContainEqual(
        expect.objectContaining({ message: 'verifying payment signature failed' })
      )
      consoleSpy.mockRestore()
      expect(mockGetRegistration).not.toHaveBeenCalled()
      expect(mockGetRegistrationEditToken).not.toHaveBeenCalled()
      expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
      expect(mockResponse).toHaveBeenCalledWith(
        200,
        { eventId: 'event123', paymentStatus: 'ok', registrationId: 'reg456', status: 'refused' },
        event
      )
    })

    it('still answers error when the secret could not be read', async () => {
      vi.spyOn(paytrail, 'verifyCallbackSignature').mockRejectedValueOnce(new Error('SSM unavailable'))
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await paymentVerifyLambda(event)

      expect(loggedLines(consoleSpy)).toContainEqual(
        expect.objectContaining({
          error: expect.objectContaining({ message: 'SSM unavailable' }),
          message: 'failed to verify payment',
        })
      )
      consoleSpy.mockRestore()
      expect(mockResponse).toHaveBeenCalledWith(
        200,
        { eventId: 'event123', paymentStatus: 'ok', registrationId: 'reg456', status: 'error' },
        event
      )
    })
  })

  it('handles other errors gracefully', async () => {
    const error = new Error('Unexpected error')
    mockReadTransaction.mockRejectedValueOnce(error)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await paymentVerifyLambda(event)

    // Verify error was logged
    expect(loggedLines(consoleSpy)).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ message: 'Unexpected error' }),
        message: 'failed to verify payment',
      })
    )

    // Verify response was returned with error status
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      {
        eventId: 'event123',
        paymentStatus: 'ok',
        registrationId: 'reg456',
        status: 'error',
      },
      event
    )

    consoleSpy.mockRestore()
  })
})
