import type { CancelledRegistration } from '../lib/payment'
import { vi } from 'vitest'
import { httpError } from '../lib/lambda'
import { answerRejections, constructPartialAPIGwEvent } from '../test-utils/helpers'

const mockAuthorizeWithMemberOf = vi.fn()
const mockGetParam = vi.fn()
const mockGetEvent = vi.fn()
const mockLambda = vi.fn((_name, fn) => answerRejections(fn, mockResponse))
const mockResponse = vi.fn()
const mockReadTransactionsByReference = vi.fn()
const mockRefreshTransactionStatusesFromPaytrail = vi.fn()
const mockGetRegistration = vi.fn()
const mockPublishCancelledRegistration = vi.fn()

vi.doMock('../lib/auth', () => ({
  authorizeWithMemberOf: mockAuthorizeWithMemberOf,
}))

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  getParam: mockGetParam,
  LambdaError: class LambdaError extends Error {
    constructor(
      public statusCode: number,
      message: string
    ) {
      super(message)
    }
  },
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/event', () => ({
  getEvent: mockGetEvent,
}))

vi.doMock('../lib/payment', () => ({
  publishCancelledRegistration: mockPublishCancelledRegistration,
  refreshTransactionStatusesFromPaytrail: mockRefreshTransactionStatusesFromPaytrail,
}))

vi.doMock('../lib/registration', () => ({
  getRegistration: mockGetRegistration,
}))

vi.doMock('../lib/repositories/transactionRepository', () => ({
  readTransactionsByReference: mockReadTransactionsByReference,
}))

const { default: getRegistrationTransactionsLambda } = await import('./handler')

describe('getRegistrationTransactionsLambda', () => {
  const event = constructPartialAPIGwEvent({
    body: '',
    headers: {},
    pathParameters: { eventId: 'event123', id: 'reg456' },
  })
  const registration = { eventId: 'event123', id: 'reg456' }

  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthorizeWithMemberOf.mockResolvedValue({
      memberOf: ['org1'],
      user: { id: 'user1', name: 'Test User' },
    })
    mockGetEvent.mockResolvedValue({ organizer: { id: 'org1' } })
    mockGetRegistration.mockResolvedValue(registration)
    mockRefreshTransactionStatusesFromPaytrail.mockImplementation((transactions: unknown) =>
      Promise.resolve({ cancelled: [], transactions })
    )
  })

  it('returns 401 if not authorized', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValueOnce(httpError(401, 'Unauthorized'))

    await getRegistrationTransactionsLambda(event)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).not.toHaveBeenCalled()
    expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
    expect(mockRefreshTransactionStatusesFromPaytrail).not.toHaveBeenCalled()
  })

  it('rejects users outside the event organizer before reading transactions', async () => {
    mockGetParam.mockReturnValueOnce('event123')
    mockGetEvent.mockResolvedValueOnce({ organizer: { id: 'org2' } })

    await expect(getRegistrationTransactionsLambda(event)).rejects.toMatchObject({
      message: 'Forbidden',
      statusCode: 403,
    })

    expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
    expect(mockRefreshTransactionStatusesFromPaytrail).not.toHaveBeenCalled()
  })

  it('returns transactions if authorized', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`
    const transactions = [
      {
        amount: 5000,
        createdAt: '2025-01-01T00:00:00.000Z',
        reference,
        status: 'ok',
        transactionId: 'tx1',
      },
      {
        amount: -5000,
        createdAt: '2025-01-02T00:00:00.000Z',
        reference,
        status: 'refunded',
        transactionId: 'tx2',
      },
    ]

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(transactions)
    mockRefreshTransactionStatusesFromPaytrail.mockResolvedValueOnce({
      cancelled: [],
      transactions: [
        transactions[0],
        {
          ...transactions[1],
          status: 'ok',
        },
      ],
    })

    await getRegistrationTransactionsLambda(event)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).toHaveBeenCalledWith(transactions, registration)
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      [
        transactions[0],
        {
          ...transactions[1],
          status: 'ok',
        },
      ],
      event
    )
  })

  // The sixth writer that can find a transaction failed: the refresh settles it like any other, and
  // the handler publishes whatever changed (KOE-1529).
  it('publishes a cancellation the refresh settled', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`
    const transactions = [
      { amount: 5000, createdAt: '2025-01-01T00:00:00.000Z', reference, status: 'pending', transactionId: 'tx1' },
    ]
    const cancelled = {
      eventId,
      field: 'openPayments',
      registrationId: regId,
    } satisfies CancelledRegistration

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(transactions)
    mockRefreshTransactionStatusesFromPaytrail.mockResolvedValueOnce({
      cancelled: [cancelled],
      transactions: [{ ...transactions[0], status: 'fail' }],
    })

    await getRegistrationTransactionsLambda(event)

    expect(mockPublishCancelledRegistration).toHaveBeenCalledWith(cancelled)
    expect(mockResponse).toHaveBeenCalledWith(200, [{ ...transactions[0], status: 'fail' }], event)
  })

  // They are for the club's payment report only (KOE-1527).
  it('leaves out the payer name Paytrail reported and the settlement, and only them', async () => {
    const transaction = {
      amount: 5000,
      createdAt: '2025-01-01T00:00:00.000Z',
      payerName: 'Maija Maksaja',
      reference: 'event123:reg456',
      status: 'ok',
      transactionId: 'tx1',
      type: 'payment',
    }
    mockGetParam.mockReturnValueOnce('event123').mockReturnValueOnce('reg456')
    mockReadTransactionsByReference.mockResolvedValueOnce([
      {
        ...transaction,
        reportedPayerName: 'MAKSAJA MATTI',
        settlement: { amount: 5000, fee: 55, settledAt: '2025-02-04', settlementId: '678', settlementReference: null },
      },
    ])

    await getRegistrationTransactionsLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(200, [transaction], event)
  })

  it('returns empty array if no transactions found', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`
    const emptyTransactions: any[] = []

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(emptyTransactions)

    await getRegistrationTransactionsLambda(event)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).toHaveBeenCalledWith(emptyTransactions, registration)
    expect(mockResponse).toHaveBeenCalledWith(200, emptyTransactions, event)
  })

  it('returns undefined if readTransactionsByReference returns undefined', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(undefined)

    await getRegistrationTransactionsLambda(event)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).toHaveBeenCalledWith(undefined, registration)
    expect(mockResponse).toHaveBeenCalledWith(200, undefined, event)
  })

  it('handles missing eventId or id parameters', async () => {
    const eventId = undefined
    const regId = undefined
    const reference = 'undefined:undefined'
    const emptyTransactions: any[] = []

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(emptyTransactions)

    await getRegistrationTransactionsLambda(event)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).toHaveBeenCalledWith(emptyTransactions, registration)
    expect(mockResponse).toHaveBeenCalledWith(200, emptyTransactions, event)
  })

  it('passes through errors from readTransactionsByReference', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`
    const error = new Error('Database error')

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockRejectedValueOnce(error)

    await expect(getRegistrationTransactionsLambda(event)).rejects.toThrow(error)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).not.toHaveBeenCalled()
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('passes through errors from refreshTransactionStatusesFromPaytrail', async () => {
    const eventId = 'event123'
    const regId = 'reg456'
    const reference = `${eventId}:${regId}`
    const transactions = [
      {
        amount: 5000,
        createdAt: '2025-01-01T00:00:00.000Z',
        reference,
        status: 'pending',
        transactionId: 'tx1',
        type: 'payment',
      },
    ]
    const error = new Error('Paytrail error')

    mockGetParam.mockReturnValueOnce(eventId).mockReturnValueOnce(regId)
    mockReadTransactionsByReference.mockResolvedValueOnce(transactions)
    mockRefreshTransactionStatusesFromPaytrail.mockRejectedValueOnce(error)

    await expect(getRegistrationTransactionsLambda(event)).rejects.toThrow(error)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(event)
    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetParam).toHaveBeenCalledWith(event, 'id')
    expect(mockReadTransactionsByReference).toHaveBeenCalledWith(reference)
    expect(mockRefreshTransactionStatusesFromPaytrail).toHaveBeenCalledWith(transactions, registration)
    expect(mockResponse).not.toHaveBeenCalled()
  })
})
