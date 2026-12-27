import type { JsonRefundTransaction, JsonRegistration } from '../../../types'
import { vi } from 'vitest'

const mockGetPayment = vi.fn()
const mockUpdateUnresolvedTransaction = vi.fn()
const mockFailUnfinishedTransaction = vi.fn()
const mockDropOpenTransactionId = vi.fn()
const mockReadRegistration = vi.fn()
const mockReadPaymentTransactions = vi.fn()
const mockAudit = vi.fn()
const mockGetEvent = vi.fn()

vi.doMock('./paytrail', () => ({
  paytrail: { getPayment: mockGetPayment },
}))

vi.doMock('../audit', () => ({
  audit: mockAudit,
  registrationAuditKey: (registration: { eventId: string; id: string }) => `${registration.eventId}:${registration.id}`,
}))

vi.doMock('../event', () => ({ getEvent: mockGetEvent }))

vi.doMock('../repositories/transactionRepository', () => ({
  failUnfinishedTransaction: mockFailUnfinishedTransaction,
  readPaymentTransactions: mockReadPaymentTransactions,
  updateUnresolvedTransaction: mockUpdateUnresolvedTransaction,
}))

vi.doMock('../repositories/registrationRepository', () => ({
  dropOpenTransactionId: mockDropOpenTransactionId,
  readRegistration: mockReadRegistration,
}))

const { refreshTransactionStatusesFromPaytrail } = await import('./payment')

const registration: JsonRegistration = { eventId: 'event123', id: 'reg456' } as JsonRegistration

describe('refreshTransactionStatusesFromPaytrail', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('refreshes a failed refund transaction from Paytrail', async () => {
    const transaction: JsonRefundTransaction = {
      amount: 1000,
      createdAt: '2025-01-01T00:00:00.000Z',
      reference: 'event123:reg456',
      stamp: 'stamp123',
      status: 'fail',
      transactionId: 'refund123',
      type: 'refund',
      user: 'Admin',
    }

    mockGetPayment.mockResolvedValueOnce({
      provider: 'paytrail',
      status: 'ok',
      transactionId: 'refund123',
    })
    mockUpdateUnresolvedTransaction.mockResolvedValueOnce(true)

    const refreshed = await refreshTransactionStatusesFromPaytrail([transaction], registration)

    expect(mockGetPayment).toHaveBeenCalledWith('refund123')
    expect(mockUpdateUnresolvedTransaction).toHaveBeenCalledWith('refund123', {
      remove: ['paymentResponse'],
      set: {
        provider: 'paytrail',
        status: 'ok',
        statusAt: expect.any(String),
      },
    })
    expect(refreshed).toEqual({
      cancelled: [],
      transactions: [
        {
          ...transaction,
          provider: 'paytrail',
          status: 'ok',
          statusAt: expect.any(String),
        },
      ],
    })
  })

  // The sixth writer that can find a transaction failed (rule 4, KOE-1529): a refund Paytrail now
  // reports fail settles through the same shared step, not a bare status write.
  it('settles a refund Paytrail now reports fail, through the shared step', async () => {
    const transaction: JsonRefundTransaction = {
      amount: 1000,
      createdAt: '2025-01-01T00:00:00.000Z',
      reference: 'event123:reg456',
      stamp: 'stamp123',
      status: 'pending',
      transactionId: 'refund123',
      type: 'refund',
      user: 'Admin',
    }

    mockGetPayment.mockResolvedValueOnce({
      provider: 'paytrail',
      status: 'fail',
      transactionId: 'refund123',
    })
    mockFailUnfinishedTransaction.mockResolvedValueOnce(true)
    mockDropOpenTransactionId.mockResolvedValueOnce(['refund123'])
    mockReadRegistration.mockResolvedValueOnce({ ...registration, openRefunds: [] })
    mockGetEvent.mockResolvedValueOnce({
      cost: 50,
      costMember: 50,
      entryStartDate: '2025-01-01T00:00:00.000Z',
      organizer: { id: 'org-1' },
      state: 'confirmed',
    })
    mockReadPaymentTransactions.mockResolvedValueOnce([])

    const refreshed = await refreshTransactionStatusesFromPaytrail([transaction], registration)

    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({ auditKey: 'event123:reg456', messageKey: 'audit.messages.refundFailed' })
    )
    expect(mockFailUnfinishedTransaction).toHaveBeenCalledWith('refund123', 'paytrail', expect.any(String))
    expect(mockDropOpenTransactionId).toHaveBeenCalledWith(
      'event123',
      'reg456',
      'openRefunds',
      'refund123',
      expect.any(String)
    )
    expect(mockUpdateUnresolvedTransaction).not.toHaveBeenCalled()
    expect(refreshed.cancelled).toHaveLength(1)
    expect(refreshed.cancelled[0]).toMatchObject({ eventId: 'event123', registrationId: 'reg456' })
    expect(refreshed.transactions).toEqual([
      { ...transaction, provider: 'paytrail', status: 'fail', statusAt: expect.any(String) },
    ])
  })

  // Paytrail answers `ok` for an email refund that still waits for the customer's account number, and
  // `ok` with a statusAt means settled: only the callback may write it (KOE-1527).
  it.each([
    ['stored as one', 'email refund', 'email refund'],
    ['Paytrail turned into one', 'nordea', 'email refund'],
    ['Paytrail reports by another provider', 'email refund', 'paytrail'],
  ])('leaves an email refund %s unsettled until its callback', async (_name, stored, reported) => {
    const transaction: JsonRefundTransaction = {
      amount: 1000,
      createdAt: '2025-01-01T00:00:00.000Z',
      provider: stored,
      reference: 'event123:reg456',
      stamp: 'stamp123',
      status: 'pending',
      transactionId: 'refund123',
      type: 'refund',
      user: 'Admin',
    }
    mockGetPayment.mockResolvedValueOnce({ provider: reported, status: 'ok', transactionId: 'refund123' })

    const refreshed = await refreshTransactionStatusesFromPaytrail([transaction], registration)

    expect(mockUpdateUnresolvedTransaction).not.toHaveBeenCalled()
    expect(refreshed).toEqual({ cancelled: [], transactions: [transaction] })
  })

  // Only its `ok` is left to the callback: a failure is final however the refund was to be paid.
  it('settles an email refund Paytrail now reports fail', async () => {
    const transaction: JsonRefundTransaction = {
      amount: 1000,
      createdAt: '2025-01-01T00:00:00.000Z',
      provider: 'email refund',
      reference: 'event123:reg456',
      stamp: 'stamp123',
      status: 'pending',
      transactionId: 'refund123',
      type: 'refund',
      user: 'Admin',
    }
    mockGetPayment.mockResolvedValueOnce({ provider: 'email refund', status: 'fail', transactionId: 'refund123' })
    mockFailUnfinishedTransaction.mockResolvedValueOnce(true)
    mockDropOpenTransactionId.mockResolvedValueOnce(['refund123'])

    const refreshed = await refreshTransactionStatusesFromPaytrail([transaction], registration)

    expect(mockFailUnfinishedTransaction).toHaveBeenCalledWith('refund123', 'email refund', expect.any(String))
    expect(refreshed).toEqual({
      cancelled: [{ eventId: 'event123', field: 'openRefunds', registrationId: 'reg456' }],
      transactions: [{ ...transaction, status: 'fail', statusAt: expect.any(String) }],
    })
  })

  it('does not refresh an already ok refund transaction', async () => {
    const transaction: JsonRefundTransaction = {
      amount: 1000,
      createdAt: '2025-01-01T00:00:00.000Z',
      reference: 'event123:reg456',
      stamp: 'stamp123',
      status: 'ok',
      transactionId: 'refund123',
      type: 'refund',
      user: 'Admin',
    }

    const refreshed = await refreshTransactionStatusesFromPaytrail([transaction], registration)

    expect(mockGetPayment).not.toHaveBeenCalled()
    expect(mockUpdateUnresolvedTransaction).not.toHaveBeenCalled()
    expect(refreshed).toEqual({ cancelled: [], transactions: [transaction] })
  })
})
