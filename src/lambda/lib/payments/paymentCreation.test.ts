import type { Mock } from 'vitest'
import type {
  CreatePaymentResponse,
  JsonConfirmedEvent,
  JsonDogEvent,
  JsonRegistration,
  Organizer,
} from '../../../types'
import { vi } from 'vitest'
import { freezeClockAt } from '../../../test-utils/freezeClock'
import { recordFinishedSteps } from '../../test-utils/steps'
import { LambdaError } from '../lambda'

// The fixture trial runs 1.-2.1.2025; whether paying is still open is read off today (KOE-1589).
freezeClockAt('2025-01-01')

// What starts a payment. What completes one mocks the whole of `../registration`, whose rule on the dog's
// other rows runs for real here, so it is tested in a file of its own (`paymentWorkflow.test.ts`).

// --- Mock setup ---
const mockReadUser = vi.fn<() => Promise<{ id: string; name: string } | null>>()
const mockCreatePayment = vi.fn<() => Promise<CreatePaymentResponse | null>>()
const mockReadTransactionsByReference = vi.fn<() => Promise<any[] | undefined>>()
const mockFailUnfinishedTransaction = vi.fn<() => Promise<boolean>>()
const mockDropOpenTransaction = vi.fn<() => Promise<boolean>>()
const mockReadOrganizer = vi.fn<(id: string) => Promise<Organizer | undefined>>()
const mockCreatePaymentTransaction = vi.fn<() => Promise<void>>()
const mockClaimTransactionCreation =
  vi.fn<typeof import('../repositories/registrationRepository').claimTransactionCreation>()
const mockReleaseTransactionCreation = vi.fn<() => Promise<void>>()
const mockReadEventRegistrations = vi.fn<(eventId: string, consistent?: boolean) => Promise<JsonRegistration[]>>()

vi.doMock('./paytrail', async () => ({
  ...(await vi.importActual<typeof import('./paytrail')>('./paytrail')),
  paytrail: { createPayment: mockCreatePayment },
}))

vi.doMock('./payment', () => ({
  dropOpenTransaction: mockDropOpenTransaction,
  paymentDescription: vi.fn(() => 'Test Type 1.–2.1. Test Location Test Event'),
}))

vi.doMock('../repositories/organizerRepository', () => ({
  readOrganizer: mockReadOrganizer,
}))

// The rule on the dog's other rows runs as it is, on rows from this repository (KOE-1695).
vi.doMock('../repositories/registrationRepository', () => ({
  claimTransactionCreation: mockClaimTransactionCreation,
  readEventRegistrations: mockReadEventRegistrations,
  releaseTransactionCreation: mockReleaseTransactionCreation,
}))

vi.doMock('../repositories/transactionRepository', () => ({
  createPaymentTransaction: mockCreatePaymentTransaction,
  failUnfinishedTransaction: mockFailUnfinishedTransaction,
  readTransactionsByReference: mockReadTransactionsByReference,
}))

const { createPayment } = await import('./paymentWorkflow')
const { PaytrailError } = await import('./paytrail')

// --- Test Data Factories ---

const createMockConfirmedEvent = (overrides: Partial<JsonConfirmedEvent> = {}): JsonConfirmedEvent => ({
  classes: [],
  contactInfo: {},
  cost: 50,
  costMember: 40,
  createdAt: '2025-01-01T00:00:00.000Z',
  createdBy: 'test-user',
  description: '',
  endDate: '2025-01-02',
  entries: 0,
  entryEndDate: '2025-01-01',
  entryStartDate: '2025-01-01',
  eventType: 'Test Type',
  id: 'event123',
  judges: [],
  location: 'Test Location',
  modifiedAt: '2025-01-01T00:00:00.000Z',
  modifiedBy: 'test-user',
  name: 'Test Event',
  official: { email: 'official@example.com', name: 'official' },
  organizer: { id: 'org789', name: 'Test Organizer' },
  places: 10,
  secretary: { email: 'secretary@example.com', name: 'secretary' },
  startDate: '2025-01-01',
  state: 'confirmed',
  ...overrides,
})

const createMockRegistration = (overrides: Partial<JsonRegistration> = {}): JsonRegistration => ({
  agreeToTerms: true,
  breeder: { name: 'Test Breeder' },
  cancelled: false,
  class: 'AVO',
  createdAt: '2025-01-01T00:00:00.000Z',
  createdBy: 'test-user',
  dates: [],
  dog: { name: 'Test Dog', regNo: 'TEST-123' },
  eventId: 'event123',
  eventType: 'Test Type',
  handler: { email: 'handler@exmaple.com', membership: true, name: 'Test Handler' },
  id: 'reg456',
  language: 'fi',
  modifiedAt: '2025-01-01T00:00:00.000Z',
  modifiedBy: 'test-user',
  notes: '',
  owner: { email: 'owner@example.com', membership: false, name: 'Test Owner' },
  // A separate handler and payer, as the migration stores a row holding its own (KOE-1598).
  ownerHandles: false,
  ownerPays: false,
  paidAmount: 0,
  payer: {
    email: 'test@example.com',
    name: 'Test Payer',
    phone: '1234567890',
  },
  paymentStatus: 'PENDING',
  qualifyingResults: [],
  reserve: '',
  state: 'ready',
  ...overrides,
})

const createMockOrganizer = (overrides: Partial<Organizer> = {}): Organizer => ({
  id: 'org789',
  name: 'Test Organizer',
  paytrailMerchantId: 'merchant123',
  ...overrides,
})

const createMockPaymentResponse = (overrides: Partial<CreatePaymentResponse> = {}): CreatePaymentResponse => ({
  customProviders: {},
  groups: [],
  href: 'https://payment.example.com/tx123',
  providers: [],
  reference: 'ref123',
  terms: 'terms',
  transactionId: 'tx123',
  ...overrides,
})

// --- Test Suite ---

const APP = 'https://koekalenteri.example'

describe('createPayment', () => {
  let confirmedEvent: JsonConfirmedEvent
  let registration: JsonRegistration

  /** What comes of the request, a refusal included; any other error is thrown. */
  const create = async () => {
    try {
      return await createPayment({
        apiHost: 'api.example.com/',
        confirmedEvent,
        origin: APP,
        readUser: mockReadUser,
        registration,
      })
    } catch (error) {
      if (error instanceof LambdaError) return refused(error.status, error.body)
      throw error
    }
  }
  const refused = (status: number, body: unknown) => ({ body, kind: 'refused' as const, status })

  beforeEach(() => {
    vi.clearAllMocks()

    // Default mock implementations
    confirmedEvent = createMockConfirmedEvent()
    registration = createMockRegistration()
    mockReadOrganizer.mockResolvedValue(createMockOrganizer())
    mockCreatePayment.mockResolvedValue(createMockPaymentResponse())
    mockReadUser.mockResolvedValue({ id: 'user123', name: 'Test User' })
    mockReadTransactionsByReference.mockResolvedValue([])
    mockFailUnfinishedTransaction.mockResolvedValue(true)
    mockDropOpenTransaction.mockResolvedValue(true)
    mockReadEventRegistrations.mockResolvedValue([])
    mockCreatePaymentTransaction.mockResolvedValue(undefined)
    mockClaimTransactionCreation.mockResolvedValue(true)
    mockReleaseTransactionCreation.mockResolvedValue(undefined)
  })

  it('creates a payment successfully for a member', async () => {
    const result = await create()

    expect(mockReadOrganizer).toHaveBeenCalledWith('org789')

    const expectedAmount = 4000 // 40 EUR * 100

    expect(mockCreatePayment).toHaveBeenCalledWith({
      amount: 4000,
      apiHost: 'api.example.com/',
      customer: { email: 'test@example.com.local', firstName: 'Test', lastName: 'Payer', phone: '1234567890' },
      items: [
        {
          description: 'Test Type 1.–2.1. Test Location Test Event',
          merchant: 'merchant123',
          productCode: 'event123',
          reference: 'reg456',
          stamp: expect.any(String),
          unitPrice: 4000,
          units: 1,
          vatPercentage: 0,
        },
      ],
      language: 'FI',
      origin: APP,
      reference: 'event123:reg456',
      stamp: expect.any(String),
    })

    // What the transaction holds; the write itself, with the registration's open set, is the
    // repository's (transactionRepository.test.ts).
    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: expectedAmount,
        bankReference: 'ref123',
        // What is kept is the application's own shape, not Paytrail's: the provider's line
        // shape is built from this on the way out (KOE-1337).
        items: [
          {
            amount: expectedAmount,
            description: 'Test Type 1.–2.1. Test Location Test Event',
            eventId: 'event123',
            merchantId: 'merchant123',
            registrationId: 'reg456',
            stamp: expect.any(String),
          },
        ],
        paymentResponse: createMockPaymentResponse(),
        reference: 'event123:reg456',
        status: 'new',
        transactionId: 'tx123',
        type: 'payment',
        user: 'Test User',
      }),
      'event123',
      'reg456',
      expect.any(String)
    )

    expect(result).toEqual({ kind: 'open', payment: createMockPaymentResponse() })
  })

  it('does not create another payment after a duplicate payment was captured', async () => {
    registration = createMockRegistration({ paymentStatus: 'DUPLICATE' })

    const result = await create()

    expect(result).toEqual(refused(409, 'A payment charged twice cannot be paid again'))
    expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
    expect(mockCreatePayment).not.toHaveBeenCalled()
    expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
  })

  // It reads `refunded` by now, and owes nothing, but an old unfinished transaction's Paytrail link is
  // handed back before the amount is looked at (KOE-1693).
  it('does not hand a refunded duplicate the link of an unfinished transaction', async () => {
    registration = createMockRegistration({ paymentStatus: 'DUPLICATE', refundAmount: 50 })
    mockReadTransactionsByReference.mockResolvedValue([
      {
        createdAt: new Date(Date.now() - 90 * 1000).toISOString(),
        paymentResponse: createMockPaymentResponse({ transactionId: 'reusableTx' }),
        reference: 'event123:reg456',
        status: 'new',
        transactionId: 'reusableTx',
        type: 'payment',
      },
    ])

    const result = await create()

    expect(result).toEqual(refused(409, 'A payment charged twice cannot be paid again'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('rejects a concurrent payment creation before calling Paytrail', async () => {
    mockClaimTransactionCreation.mockResolvedValueOnce(false)

    const result = await create()

    expect(result).toEqual(refused(409, 'Payment already in progress'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('creates a payment with regular price for non-member', async () => {
    registration = createMockRegistration({
      handler: { email: 'handler@exmaple.com', membership: false, name: 'Test Handler' },
    })

    await create()

    expect(mockCreatePayment).toHaveBeenCalledWith({
      amount: 5000,
      apiHost: 'api.example.com/',
      customer: { email: 'test@example.com.local', firstName: 'Test', lastName: 'Payer', phone: '1234567890' },
      items: [
        {
          description: 'Test Type 1.–2.1. Test Location Test Event',
          merchant: 'merchant123',
          productCode: 'event123',
          reference: 'reg456',
          stamp: expect.any(String),
          unitPrice: 5000,
          units: 1,
          vatPercentage: 0,
        },
      ],
      language: 'FI',
      origin: APP,
      reference: 'event123:reg456',
      stamp: expect.any(String),
    })
  })

  it('returns 404 if registration is cancelled', async () => {
    registration = createMockRegistration({ cancelled: true })

    const result = await create()

    expect(result).toEqual(refused(404, 'Registration not found'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 412 if organizer does not have MerchantId', async () => {
    registration = createMockRegistration()
    mockReadOrganizer.mockResolvedValue(createMockOrganizer({ paytrailMerchantId: undefined }))

    const result = await create()

    expect(result).toEqual(refused(412, 'Organizer org789 does not have MerchantId!'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('charges the part still owed after a member price was paid by a non-member (KOE-722)', async () => {
    registration = createMockRegistration({
      handler: { email: 'handler@exmaple.com', membership: false, name: 'Test Handler' },
      paidAmount: 40,
      paymentStatus: 'SUCCESS',
    })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000 }))
  })

  it('charges a refunded fee again once the entry holds a place', async () => {
    registration = createMockRegistration({
      group: { key: '2026-08-15-ap', number: 1 },
      paidAmount: 40,
      refundAmount: 40,
    })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 4000 }))
  })

  it('does not charge a reserve whose fee was refunded (KOE-1526)', async () => {
    registration = createMockRegistration({ group: { key: 'reserve', number: 1 }, paidAmount: 40, refundAmount: 40 })

    const result = await create()

    expect(result).toEqual({ kind: 'paid' })
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  // KOE-1526 review: a trial that is not confirmed asks nothing, and its link charges nothing.
  it('refuses to charge for a trial that has been cancelled', async () => {
    confirmedEvent = Object.assign(createMockConfirmedEvent(), { state: 'cancelled' })

    const result = await create()

    expect(result).toEqual(refused(404, 'Event is not open for payment'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  // KOE-1589: a payment may be started through the 7th day after the trial's last day, whatever
  // the classes' state, and no later.
  it('creates a payment on the 7th day after the trial', async () => {
    confirmedEvent = createMockConfirmedEvent({ endDate: '2024-12-25', startDate: '2024-12-24' })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalledTimes(1)
  })

  it('refuses to charge from the 8th day after the trial', async () => {
    confirmedEvent = createMockConfirmedEvent({ endDate: '2024-12-24', startDate: '2024-12-23' })

    const result = await create()

    expect(result).toEqual(refused(404, 'Event is closed for payment'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it.each(['ended', 'completed'] as const)('creates a payment for an entry whose class is %s', async (state) => {
    confirmedEvent = createMockConfirmedEvent({
      classes: [{ class: 'AVO', date: '2024-12-31', state }],
      endDate: '2024-12-31',
      startDate: '2024-12-31',
      state,
    })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalledTimes(1)
  })

  it('returns 204 if registration is already paid', async () => {
    registration = createMockRegistration({ paidAmount: 40 })

    const result = await create()

    expect(result).toEqual({ kind: 'paid' })
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('calculates partial payment correctly if some amount is already paid', async () => {
    confirmedEvent = createMockConfirmedEvent({
      cost: { earlyBird: { cost: 30, days: 1 }, normal: 50 },
      costMember: { earlyBird: { cost: 25, days: 1 }, normal: 40 },
    })
    registration = createMockRegistration({ createdAt: '2024-12-31T00:00:00.000Z', paidAmount: 20 })

    await create()

    expect(mockCreatePayment).toHaveBeenCalledWith({
      amount: 500, // (25 EUR - 20 EUR) * 100
      apiHost: expect.any(String),
      customer: expect.any(Object),
      items: expect.any(Array),
      language: 'FI',
      origin: expect.any(String),
      reference: expect.any(String),
      stamp: expect.any(String),
    })
  })

  it('uses payer name for transaction if nobody is logged in', async () => {
    mockReadUser.mockResolvedValue(null)

    await create()

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'Test Payer', userSource: 'registration' }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('records the payer the payment was made for, whoever is logged in (KOE-1765)', async () => {
    mockReadUser.mockResolvedValue({ id: 'user123', name: 'Test User' })

    await create()

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ payerName: 'Test Payer', user: 'Test User' }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('does not mark a logged-in user as named from the registration', async () => {
    mockReadUser.mockResolvedValue({ id: 'user123', name: 'Test User' })

    await create()

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.not.objectContaining({ userSource: expect.anything() }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('creates a payment with custom cost', async () => {
    confirmedEvent = createMockConfirmedEvent({
      cost: { custom: { cost: 60, description: { en: 'custom', fi: 'custom' } }, normal: 50 },
      costMember: { custom: { cost: 60, description: { en: 'custom', fi: 'custom' } }, normal: 40 },
    })
    registration = createMockRegistration({ selectedCost: 'custom' })

    await create()

    expect(mockCreatePayment).toHaveBeenCalledWith({
      amount: 6000,
      apiHost: 'api.example.com/',
      customer: {
        email: 'test@example.com.local',
        firstName: 'Test',
        lastName: 'Payer',
        phone: '1234567890',
      },
      items: [
        {
          description: 'Test Type 1.–2.1. Test Location Test Event',
          merchant: 'merchant123',
          productCode: 'event123',
          reference: 'reg456',
          stamp: expect.any(String),
          unitPrice: 6000,
          units: 1,
          vatPercentage: 0,
        },
      ],
      language: 'FI',
      origin: APP,
      reference: 'event123:reg456',
      stamp: expect.any(String),
    })
  })

  it('should handle undefined paidAmount', async () => {
    registration = createMockRegistration({ paidAmount: undefined })

    await create()

    expect(mockCreatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 4000, // 40 EUR * 100
        language: 'FI',
      })
    )
  })

  it('should respect registration language', async () => {
    registration = createMockRegistration({ language: 'en' })

    await create()

    expect(mockCreatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 4000, // 40 EUR * 100
        language: 'EN',
      })
    )
  })

  it('should cancel existing stale new transactions for the same reference', async () => {
    const existingTransaction = {
      createdAt: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
      paymentResponse: createMockPaymentResponse({ transactionId: 'oldTx' }),
      reference: 'event123:reg456',
      status: 'new',
      transactionId: 'oldTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([existingTransaction])

    await create()

    expect(mockReadTransactionsByReference).toHaveBeenCalledWith('event123:reg456')
    // Resolved and dropped, with no audit row: nothing failed here, the attempt was simply never
    // finished (KOE-1529).
    expect(mockFailUnfinishedTransaction).toHaveBeenCalledWith(existingTransaction.transactionId)
    expect(mockDropOpenTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'oldTx'
    )
  })

  it('should cancel existing stale pending transactions for the same reference', async () => {
    const existingTransaction = {
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      paymentResponse: createMockPaymentResponse({ transactionId: 'oldPendingTx' }),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'oldPendingTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([existingTransaction])

    await create()

    expect(mockFailUnfinishedTransaction).toHaveBeenCalledWith(existingTransaction.transactionId)
    expect(mockDropOpenTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'oldPendingTx'
    )
  })

  it('settles two stale transactions one at a time, leaving the fresh-pending decision unaffected', async () => {
    const staleTx1 = {
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      paymentResponse: createMockPaymentResponse({ transactionId: 'staleTx1' }),
      reference: 'event123:reg456',
      status: 'new',
      transactionId: 'staleTx1',
      type: 'payment',
    }
    const staleTx2 = {
      createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'staleTx2',
      type: 'payment',
    }
    const freshPendingTx = {
      createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'freshPendingTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([staleTx1, staleTx2, freshPendingTx])

    const result = await create()

    expect(mockFailUnfinishedTransaction).toHaveBeenNthCalledWith(1, staleTx1.transactionId)
    expect(mockFailUnfinishedTransaction).toHaveBeenNthCalledWith(2, staleTx2.transactionId)
    expect(mockDropOpenTransaction).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'staleTx1'
    )
    expect(mockDropOpenTransaction).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'staleTx2'
    )
    // One at a time (mapWithConcurrency(staleTransactions, 1, ...), never Promise.all): the first
    // pair settles fully -- its fail write, then its drop write -- before the second one even
    // starts, so the two mocks' calls interleave fail/drop/fail/drop. A concurrent implementation
    // would instead call both fails before either drop (KOE-1529, round 4).
    const [fail1, fail2] = mockFailUnfinishedTransaction.mock.invocationCallOrder
    const [drop1, drop2] = mockDropOpenTransaction.mock.invocationCallOrder
    expect(fail1).toBeLessThan(drop1)
    expect(drop1).toBeLessThan(fail2)
    expect(fail2).toBeLessThan(drop2)

    // The unrelated fresh pending transaction still blocks with 409, same as it would alone: adding
    // stale transactions to the mix changes nothing about that decision.
    expect(result).toEqual(refused(409, 'Payment already in progress'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('settles two stale transactions one at a time, leaving the reusable-new decision unaffected', async () => {
    const staleTx1 = {
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      paymentResponse: createMockPaymentResponse({ transactionId: 'staleTx1' }),
      reference: 'event123:reg456',
      status: 'new',
      transactionId: 'staleTx1',
      type: 'payment',
    }
    const staleTx2 = {
      createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'staleTx2',
      type: 'payment',
    }
    const existingResponse = createMockPaymentResponse({ transactionId: 'reusableTx' })
    const reusableTx = {
      createdAt: new Date(Date.now() - 90 * 1000).toISOString(),
      paymentResponse: existingResponse,
      reference: 'event123:reg456',
      status: 'new',
      transactionId: 'reusableTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([staleTx1, staleTx2, reusableTx])

    const result = await create()

    expect(mockFailUnfinishedTransaction).toHaveBeenNthCalledWith(1, staleTx1.transactionId)
    expect(mockFailUnfinishedTransaction).toHaveBeenNthCalledWith(2, staleTx2.transactionId)
    expect(mockDropOpenTransaction).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'staleTx1'
    )
    expect(mockDropOpenTransaction).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ eventId: 'event123', id: 'reg456' }),
      'openPayments',
      'staleTx2'
    )
    const [fail1, fail2] = mockFailUnfinishedTransaction.mock.invocationCallOrder
    const [drop1, drop2] = mockDropOpenTransaction.mock.invocationCallOrder
    expect(fail1).toBeLessThan(drop1)
    expect(drop1).toBeLessThan(fail2)
    expect(fail2).toBeLessThan(drop2)

    // The unrelated reusable new transaction's response is still returned as-is, same as it would
    // alone: adding stale transactions to the mix changes nothing about that decision.
    expect(result).toEqual({ kind: 'open', payment: existingResponse })
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('should not cancel fresh pending transactions within safety margin', async () => {
    const existingTransaction = {
      createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'freshPendingTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([existingTransaction])

    await create()

    expect(mockFailUnfinishedTransaction).not.toHaveBeenCalled()
    expect(mockDropOpenTransaction).not.toHaveBeenCalled()
  })

  // KOE-1526 review: refunds share the payment's reference; a refund Paytrail is working on is not
  // a payment in progress, and PaymentCreate leaves it alone, stale or not.
  it.each([
    ['fresh', 2],
    ['stale', 10],
  ])('neither waits for nor touches a %s pending refund', async (_name, minutes) => {
    mockReadTransactionsByReference.mockResolvedValue([
      {
        createdAt: new Date(Date.now() - minutes * 60 * 1000).toISOString(),
        reference: 'event123:reg456',
        status: 'pending',
        transactionId: 'pendingRefundTx',
        type: 'refund',
      },
    ])

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockFailUnfinishedTransaction).not.toHaveBeenCalledWith('pendingRefundTx')
  })

  it('returns 409 if there is a non-stale pending transaction', async () => {
    const existingTransaction = {
      createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      reference: 'event123:reg456',
      status: 'pending',
      transactionId: 'freshPendingTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([existingTransaction])

    const result = await create()

    expect(result).toEqual(refused(409, 'Payment already in progress'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('reuses a fresh new transaction response instead of creating a new payment', async () => {
    const existingResponse = createMockPaymentResponse({ transactionId: 'existingTx' })
    const existingTransaction = {
      createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      paymentResponse: existingResponse,
      reference: 'event123:reg456',
      status: 'new',
      transactionId: 'existingTx',
      type: 'payment',
    }
    mockReadTransactionsByReference.mockResolvedValue([existingTransaction])

    const result = await create()

    expect(result).toEqual({ kind: 'open', payment: existingResponse })
    expect(mockCreatePayment).not.toHaveBeenCalled()
    expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
  })

  it('prefers reusing a fresh new transaction over returning 409 when both fresh new and pending exist', async () => {
    const existingResponse = createMockPaymentResponse({ transactionId: 'existingTx' })
    mockReadTransactionsByReference.mockResolvedValue([
      {
        createdAt: new Date(Date.now() - 90 * 1000).toISOString(),
        paymentResponse: existingResponse,
        reference: 'event123:reg456',
        status: 'new',
        transactionId: 'existingTx',
        type: 'payment',
      },
      {
        createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
        reference: 'event123:reg456',
        status: 'pending',
        transactionId: 'freshPendingTx',
        type: 'payment',
      },
    ])

    const result = await create()

    expect(result).toEqual({ kind: 'open', payment: existingResponse })
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 403 if payment is after confirmation but registration is not picked', async () => {
    confirmedEvent = createMockConfirmedEvent({ paymentTime: 'confirmation' })
    registration = createMockRegistration({ group: undefined })

    const result = await create()

    expect(result).toEqual(refused(403, 'Payment not allowed - registration must be picked first'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 403 if payment is after confirmation and registration is in reserve', async () => {
    confirmedEvent = createMockConfirmedEvent({ paymentTime: 'confirmation' })
    registration = createMockRegistration({ group: { key: 'reserve', number: 1 } })

    const result = await create()

    expect(result).toEqual(refused(403, 'Payment not allowed - registration must be picked first'))
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('allows payment if payment is after confirmation and registration is picked', async () => {
    confirmedEvent = createMockConfirmedEvent({ paymentTime: 'confirmation' })
    registration = createMockRegistration({ group: { date: '2025-01-15', key: 'participants', number: 1 } })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalled()
  })

  it('allows payment if payment is at registration time regardless of group state', async () => {
    confirmedEvent = createMockConfirmedEvent({ paymentTime: 'registration' })
    registration = createMockRegistration({ group: undefined })

    const result = await create()

    expect(result.kind).toBe('open')
    expect(mockCreatePayment).toHaveBeenCalled()
  })

  // An old entry left unpaid, whose dog has since been entered again and that entry paid: paying the
  // old one would only be found a duplicate in PaymentSuccess, with the money charged (KOE-1695).
  describe('a creating row', () => {
    const GONE = { message: 'Gone: the dog already has another registration to this event' }
    const creating = (overrides: Partial<JsonRegistration> = {}) =>
      createMockRegistration({ state: 'creating', ...overrides })
    const other = (overrides: Partial<JsonRegistration> = {}) => createMockRegistration({ id: 'reg789', ...overrides })

    it('is refused when its dog has a ready row in the trial, before Paytrail is asked', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([creating(), other()])

      const result = await create()

      expect(result).toEqual(refused(410, GONE))
      expect(mockReadEventRegistrations).toHaveBeenCalledWith('event123', true)
      expect(mockClaimTransactionCreation).not.toHaveBeenCalled()
      expect(mockCreatePayment).not.toHaveBeenCalled()
    })

    it('is refused the same when the ready row has been cancelled', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([other({ cancelled: true })])

      const result = await create()

      expect(result).toEqual(refused(410, GONE))
      expect(mockCreatePayment).not.toHaveBeenCalled()
    })

    it('does not hand back its old Paytrail link, and leaves its transactions as they are', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([other()])
      mockReadTransactionsByReference.mockResolvedValue([
        {
          createdAt: new Date().toISOString(),
          paymentResponse: createMockPaymentResponse({ transactionId: 'reusableTx' }),
          reference: 'event123:reg456',
          status: 'new',
          transactionId: 'reusableTx',
          type: 'payment',
        },
      ])

      const result = await create()

      expect(result).toEqual(refused(410, GONE))
      expect(mockFailUnfinishedTransaction).not.toHaveBeenCalled()
      expect(mockDropOpenTransaction).not.toHaveBeenCalled()
      expect(mockReleaseTransactionCreation).not.toHaveBeenCalled()
    })

    it('pays when the ready row is another dog', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([other({ dog: { name: 'Other Dog', regNo: 'OTHER-456' } })])

      const result = await create()

      expect(result.kind).toBe('open')
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('pays when its dog has only another creating row', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([creating(), other({ state: 'creating' })])

      const result = await create()

      expect(result.kind).toBe('open')
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('pays when the ready row is itself, read after it turned ready', async () => {
      registration = creating()
      mockReadEventRegistrations.mockResolvedValue([createMockRegistration()])

      const result = await create()

      expect(result.kind).toBe('open')
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('that was charged twice keeps its own answer', async () => {
      registration = creating({ paymentStatus: 'DUPLICATE' })
      mockReadEventRegistrations.mockResolvedValue([other()])

      const result = await create()

      expect(result).toEqual(refused(409, 'A payment charged twice cannot be paid again'))
    })

    it('is the only state that pays for reading the trial', async () => {
      const result = await create()

      expect(result.kind).toBe('open')
      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })
  })

  describe('the order of its steps', () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000).toISOString()
    const unfinished = (status: 'new' | 'pending', minutes: number, transactionId: string = status) => ({
      createdAt: minutesAgo(minutes),
      paymentResponse: status === 'new' ? createMockPaymentResponse({ transactionId }) : undefined,
      reference: 'event123:reg456',
      status,
      transactionId,
      type: 'payment',
    })

    describe('what it reads, claims, asks and writes', () => {
      const recordSteps = () => {
        const { finish, steps } = recordFinishedSteps()
        const record = <A extends unknown[], R>(step: string, mock: Mock<(...args: A) => Promise<R>>) => {
          const answer = mock.getMockImplementation()
          mock.mockImplementation(async (...args) => {
            try {
              if (!answer) throw new Error(`${step} has no answer`)
              return await answer(...args)
            } finally {
              await finish(step)
            }
          })
        }
        record("read the dog's rows", mockReadEventRegistrations)
        record('read organizer', mockReadOrganizer)
        record('read transactions', mockReadTransactionsByReference)
        record('fail stale transaction', mockFailUnfinishedTransaction)
        record('drop stale transaction', mockDropOpenTransaction)
        record('claim', mockClaimTransactionCreation)
        record('ask Paytrail', mockCreatePayment)
        record('release claim', mockReleaseTransactionCreation)
        record('read user', mockReadUser)
        record('write transaction', mockCreatePaymentTransaction)
        return steps
      }
      const untilClaimed = ["read the dog's rows", 'read organizer', 'read transactions', 'claim', 'ask Paytrail']
      // The dog's rows are read for a creating row only.
      beforeEach(() => {
        registration = createMockRegistration({ state: 'creating' })
      })

      it('claims the creation before Paytrail is asked, and names the user only after it', async () => {
        const steps = recordSteps()

        const result = await create()

        expect(result.kind).toBe('open')
        expect(steps).toEqual([...untilClaimed, 'read user', 'write transaction'])
      })

      it('settles a stale transaction before it claims the new one', async () => {
        mockReadTransactionsByReference.mockResolvedValue([unfinished('new', 60)])
        const steps = recordSteps()

        const result = await create()

        expect(result.kind).toBe('open')
        expect(steps).toEqual([
          ...untilClaimed.slice(0, -2),
          'fail stale transaction',
          'drop stale transaction',
          'claim',
          'ask Paytrail',
          'read user',
          'write transaction',
        ])
      })

      it('settles a stale transaction also when it hands back a fresh one', async () => {
        mockReadTransactionsByReference.mockResolvedValue([unfinished('new', 60, 'stale'), unfinished('new', 1)])
        const steps = recordSteps()

        const result = await create()

        expect(result).toMatchObject({ kind: 'open', payment: { transactionId: 'new' } })
        expect(steps).toEqual([...untilClaimed.slice(0, -2), 'fail stale transaction', 'drop stale transaction'])
      })

      describe('when Paytrail makes no payment', () => {
        let claimed: string | undefined
        beforeEach(() => {
          claimed = undefined
          mockClaimTransactionCreation.mockImplementation(async (_kind, _eventId, _registrationId, stamp) => {
            claimed = stamp
            return true
          })
        })
        // The mark released is the one claimed.
        const expectClaimReleased = () => {
          expect(claimed).toEqual(expect.any(String))
          expect(mockReleaseTransactionCreation).toHaveBeenCalledTimes(1)
          expect(mockReleaseTransactionCreation).toHaveBeenCalledWith('payment', 'event123', 'reg456', claimed)
        }

        it.each([
          ['cannot be reached', new Error('socket hang up')],
          ['refuses', new PaytrailError(400, 'Provider rejected payment')],
        ])('releases the claim, writes nothing and lets the error out when it %s', async (_case, error) => {
          mockCreatePayment.mockRejectedValue(error)
          const steps = recordSteps()

          await expect(create()).rejects.toBe(error)

          expect(steps).toEqual([...untilClaimed, 'release claim'])
          expectClaimReleased()
        })

        it('releases the claim and writes nothing when it answers without a payment', async () => {
          mockCreatePayment.mockResolvedValue(null)
          const steps = recordSteps()

          expect(await create()).toEqual({ kind: 'unanswered' })

          expect(steps).toEqual([...untilClaimed, 'release claim'])
          expectClaimReleased()
        })
      })
    })

    describe('which answer a request that several apply to gets', () => {
      interface Situation {
        event?: Partial<JsonDogEvent>
        claimed?: boolean
        now?: string
        organizer?: Partial<Organizer>
        registration?: Partial<JsonRegistration>
        rows?: JsonRegistration[]
        transactions?: ReturnType<typeof unfinished>[]
      }
      type Answer = Awaited<ReturnType<typeof create>>

      const answerTo = async (...situations: Situation[]): Promise<Answer> => {
        const all: Situation = Object.assign({}, ...situations)
        const merged = <T extends object>(pick: (situation: Situation) => T | undefined): T =>
          Object.assign({}, ...situations.map(pick))
        vi.setSystemTime(new Date(all.now ?? '2025-01-01'))
        registration = createMockRegistration(merged((situation) => situation.registration))
        // An event's state may be one no confirmed event has.
        confirmedEvent = Object.assign(
          createMockConfirmedEvent(),
          merged((situation) => situation.event)
        )
        mockReadOrganizer.mockResolvedValue(createMockOrganizer(merged((situation) => situation.organizer)))
        mockReadEventRegistrations.mockResolvedValue(all.rows ?? [])
        mockReadTransactionsByReference.mockResolvedValue(all.transactions ?? [])
        mockClaimTransactionCreation.mockResolvedValue(!all.claimed)

        return create()
      }
      afterEach(() => {
        vi.setSystemTime(new Date('2025-01-01'))
      })

      const noMerchant: Situation = { organizer: { paytrailMerchantId: undefined } }
      const noMerchantAnswer: Answer = refused(412, 'Organizer org789 does not have MerchantId!')
      const paid: Situation = { registration: { paidAmount: 40 } }

      // In the order they are checked. No two neighbours answer alike.
      const situations: [name: string, situation: Situation, answer: Answer][] = [
        ['a cancelled entry', { registration: { cancelled: true } }, refused(404, 'Registration not found')],
        ['a cancelled trial', { event: { state: 'cancelled' } }, refused(404, 'Event is not open for payment')],
        ['the time to pay gone', { now: '2025-02-01' }, refused(404, 'Event is closed for payment')],
        [
          'a payment charged twice',
          { registration: { paymentStatus: 'DUPLICATE' } },
          refused(409, 'A payment charged twice cannot be paid again'),
        ],
        [
          'another entry of the dog',
          { registration: { state: 'creating' }, rows: [createMockRegistration({ id: 'reg789' })] },
          refused(410, { message: 'Gone: the dog already has another registration to this event' }),
        ],
        [
          'no place yet',
          { event: { paymentTime: 'confirmation' } },
          refused(403, 'Payment not allowed - registration must be picked first'),
        ],
        ['no merchant id', noMerchant, noMerchantAnswer],
        [
          'a payment in progress',
          { transactions: [unfinished('pending', 1)] },
          refused(409, 'Payment already in progress'),
        ],
        ['a fee already paid', paid, { kind: 'paid' }],
        ['another creation under way', { claimed: true }, refused(409, 'Payment already in progress')],
      ]
      const neighbours = situations.slice(1).map((second, index) => {
        const first = situations[index]
        return { first, name: `${first[0]} before ${second[0]}`, second }
      })

      it.each(neighbours)('answers $name', async ({ first, second }) => {
        expect(await answerTo(second[1])).toEqual(second[2])
        expect(await answerTo(first[1], second[1])).toEqual(first[2])
      })

      it.each([
        ['after the merchant id is found', noMerchant, noMerchantAnswer],
        ['before the fee is looked at', paid, { kind: 'open', payment: createMockPaymentResponse() }],
      ])('hands back the link of an unfinished payment %s', async (_name, other, answer) => {
        const link = { transactions: [unfinished('new', 1, 'tx123')] }

        expect(await answerTo(link)).toEqual({ kind: 'open', payment: createMockPaymentResponse() })
        expect(await answerTo(link, other)).toEqual(answer)
      })
    })
  })
})
