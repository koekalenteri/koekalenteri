import type { JsonTransaction } from '../../types'
import type { CancelledRegistration } from '../lib/payments/payment'
import { vi } from 'vitest'
import { answerRejections, constructPartialAPIGwEvent } from '../test-utils/helpers'

const mockLambda = vi.fn((_name, fn) => answerRejections(fn, mockResponse))
const mockResponse = vi.fn()
const mockParseParams = vi.fn()
const mockVerifyParams = vi.fn()
const mockUpdateTransactionStatus = vi.fn()
const mockSettleFailedTransaction = vi.fn()
const mockPublishCancelledRegistration = vi.fn()
const mockCompleteSuccessfulPayment = vi.fn()
const mockGetRegistration = vi.fn()
const mockReadTransaction = vi.fn()

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  LambdaError: class LambdaError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  },
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/payments/payment', async () => ({
  parseParams: mockParseParams,
  publishCancelledRegistration: mockPublishCancelledRegistration,
  // The real read and check, over the mocked repository: a stored transaction of the wrong type is
  // refused before anything is written (KOE-1608).
  readCallbackTransaction: (await vi.importActual<typeof import('../lib/payments/payment')>('../lib/payments/payment'))
    .readCallbackTransaction,
  settleFailedTransaction: mockSettleFailedTransaction,
  updateTransactionStatus: mockUpdateTransactionStatus,
  verifyParams: mockVerifyParams,
}))

// What a captured payment sets off is the workflow's own (lib/payments/paymentWorkflow.test.ts).
vi.doMock('../lib/payments/paymentWorkflow', () => ({ completeSuccessfulPayment: mockCompleteSuccessfulPayment }))

vi.doMock('../lib/registration', () => ({ getRegistration: mockGetRegistration }))

vi.doMock('../lib/repositories/transactionRepository', () => ({ readTransaction: mockReadTransaction }))

const { default: paymentSuccessLambda } = await import('./handler')

describe('paymentSuccessLambda', () => {
  const callback = {
    'checkout-amount': '5000',
    'checkout-provider': 'paytrail',
    'checkout-reference': 'event123:reg456',
    'checkout-status': 'ok',
    'checkout-transaction-id': 'tx123',
  }
  const eventOf = (queryStringParameters: Record<string, string>) =>
    constructPartialAPIGwEvent({ body: '', headers: {}, queryStringParameters })
  const event = eventOf(callback)

  const storedTransaction: JsonTransaction = {
    amount: 5000,
    createdAt: '2025-01-01T00:00:00.000Z',
    reference: 'event123:reg456',
    stamp: 'stamp-1',
    status: 'pending',
    transactionId: 'tx123',
    type: 'payment',
    user: 'user123',
  }

  /** What `parseParams` reads from a callback of this status. */
  const parsed = (status: string) => ({
    eventId: 'event123',
    provider: 'paytrail',
    registrationId: 'reg456',
    status,
    transactionId: 'tx123',
  })

  const expectNothingWritten = () => {
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockCompleteSuccessfulPayment).not.toHaveBeenCalled()
    expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
    expect(mockUpdateTransactionStatus).not.toHaveBeenCalled()
    expect(mockPublishCancelledRegistration).not.toHaveBeenCalled()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockParseParams.mockReturnValue(parsed('ok'))
    mockVerifyParams.mockResolvedValue(undefined)
    mockReadTransaction.mockResolvedValue(storedTransaction)
    mockGetRegistration.mockResolvedValue({ eventId: 'event123', id: 'reg456' })
    mockCompleteSuccessfulPayment.mockResolvedValue(undefined)
    mockUpdateTransactionStatus.mockResolvedValue(true)
    mockSettleFailedTransaction.mockResolvedValue({ changed: false, moved: false })
  })

  it('verifies a successful callback and completes its payment', async () => {
    await paymentSuccessLambda(event)

    expect(mockParseParams).toHaveBeenCalledWith(callback)
    expect(mockVerifyParams).toHaveBeenCalledWith(callback)
    expect(mockReadTransaction).toHaveBeenCalledWith('tx123')
    expect(mockCompleteSuccessfulPayment).toHaveBeenCalledTimes(1)
    expect(mockCompleteSuccessfulPayment).toHaveBeenCalledWith(
      'event123',
      'reg456',
      storedTransaction,
      'paytrail',
      true
    )
    expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
    expect(mockUpdateTransactionStatus).not.toHaveBeenCalled()
    expect(mockResponse).toHaveBeenCalledWith(200, undefined, event)
  })

  it.each([
    ['its stamp', { 'checkout-stamp': 'stamp-2' }, 'stamp-2'],
    ['its id for a stamp it does not carry', {}, 'tx123'],
  ])('reconstructs a missing transaction from a verified success callback, with %s', async (_name, params, stamp) => {
    mockReadTransaction.mockResolvedValueOnce(null)

    await paymentSuccessLambda(eventOf({ ...callback, ...params }))

    expect(mockCompleteSuccessfulPayment).toHaveBeenCalledWith(
      'event123',
      'reg456',
      {
        amount: 5000,
        createdAt: expect.any(String),
        reference: 'event123:reg456',
        stamp,
        status: 'new',
        transactionId: 'tx123',
        type: 'payment',
      },
      'paytrail',
      false
    )
  })

  it('fails the callback when the workflow fails, so that the provider retries it', async () => {
    const error = new Error('Failed to send email')
    mockCompleteSuccessfulPayment.mockRejectedValueOnce(error)

    await expect(paymentSuccessLambda(event)).rejects.toThrow(error)

    expect(mockResponse).not.toHaveBeenCalled()
  })

  it.each(['pending', 'delayed'])('only writes the status of a %s payment', async (status) => {
    mockParseParams.mockReturnValueOnce(parsed(status))

    await paymentSuccessLambda(event)

    expect(mockUpdateTransactionStatus).toHaveBeenCalledWith(storedTransaction, status, 'paytrail')
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockCompleteSuccessfulPayment).not.toHaveBeenCalled()
    expect(mockSettleFailedTransaction).not.toHaveBeenCalled()
    expect(mockResponse).toHaveBeenCalledWith(200, undefined, event)
  })

  // The fourth writer that settles through the shared step (KOE-1529): a success callback
  // reporting fail is as final as the provider's own cancel callback.
  it('settles a failed payment through the shared step and publishes whatever changed', async () => {
    const cancelled = {
      eventId: 'event123',
      field: 'openPayments',
      registrationId: 'reg456',
    } satisfies CancelledRegistration
    mockParseParams.mockReturnValueOnce(parsed('fail'))
    mockSettleFailedTransaction.mockResolvedValueOnce({ cancelled, changed: true, moved: true })

    await paymentSuccessLambda(event)

    expect(mockUpdateTransactionStatus).not.toHaveBeenCalled()
    expect(mockCompleteSuccessfulPayment).not.toHaveBeenCalled()
    expect(mockGetRegistration).toHaveBeenCalledWith('event123', 'reg456')
    expect(mockSettleFailedTransaction).toHaveBeenCalledWith(
      storedTransaction,
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      { auditActor: expect.any(Function), auditMessage: expect.any(Function), provider: 'paytrail' }
    )
    expect(mockPublishCancelledRegistration).toHaveBeenCalledWith(cancelled)
    expect(mockResponse).toHaveBeenCalledWith(200, undefined, event)
  })

  it('does not publish when the settle step found nothing changed', async () => {
    mockParseParams.mockReturnValueOnce(parsed('fail'))

    await paymentSuccessLambda(event)

    expect(mockSettleFailedTransaction).toHaveBeenCalledTimes(1)
    expect(mockPublishCancelledRegistration).not.toHaveBeenCalled()
    expect(mockResponse).toHaveBeenCalledWith(200, undefined, event)
  })

  // The mirror of the refund route's replay: a refund's signed parameters name the registration and the
  // amount of the refund itself, so only the stored type tells them apart (KOE-1608).
  it.each(['ok', 'fail', 'pending'])('refuses a refund transaction reported %s and writes nothing', async (status) => {
    mockParseParams.mockReturnValueOnce(parsed(status))
    mockReadTransaction.mockResolvedValueOnce({ ...storedTransaction, type: 'refund', user: 'secretary' })

    await expect(paymentSuccessLambda(event)).rejects.toMatchObject({ status: 400 })

    expectNothingWritten()
  })

  it('passes through errors from verifyParams, before anything is read', async () => {
    const error = new Error('Verification failed')
    mockVerifyParams.mockRejectedValueOnce(error)

    await expect(paymentSuccessLambda(event)).rejects.toThrow(error)

    expect(mockVerifyParams).toHaveBeenCalledWith(callback)
    expect(mockReadTransaction).not.toHaveBeenCalled()
    expectNothingWritten()
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('refuses a callback that names no transaction', async () => {
    mockParseParams.mockReturnValueOnce({ ...parsed('ok'), transactionId: undefined })

    await expect(paymentSuccessLambda(event)).rejects.toThrow('Missing transaction id')

    expect(mockReadTransaction).not.toHaveBeenCalled()
    expectNothingWritten()
  })

  it.each(['fail', 'pending'])('refuses a %s callback of a transaction that is not stored', async (status) => {
    mockParseParams.mockReturnValueOnce(parsed(status))
    mockReadTransaction.mockResolvedValueOnce(null)

    await expect(paymentSuccessLambda(event)).rejects.toThrow("Transaction with id 'tx123' was not found")

    expectNothingWritten()
  })

  it.each(['', '0', '-5000', 'abc'])("refuses the amount '%s'", async (amount) => {
    await expect(paymentSuccessLambda(eventOf({ ...callback, 'checkout-amount': amount }))).rejects.toThrow(
      "Transaction 'tx123' callback amount is invalid"
    )

    expectNothingWritten()
  })

  it('refuses an amount that is not the stored one', async () => {
    await expect(paymentSuccessLambda(eventOf({ ...callback, 'checkout-amount': '4999' }))).rejects.toThrow(
      "Transaction 'tx123' callback amount does not match the stored amount"
    )

    expectNothingWritten()
  })

  it('refuses a transaction of another registration', async () => {
    mockReadTransaction.mockResolvedValueOnce({ ...storedTransaction, reference: 'event123:other' })

    await expect(paymentSuccessLambda(event)).rejects.toThrow(
      "Transaction 'tx123' has reference 'event123:other', expected 'event123:reg456'"
    )

    expectNothingWritten()
  })
})
