import type { Mock } from 'vitest'
import type { CreatePaymentResponse, JsonConfirmedEvent, JsonDogEvent, JsonRegistration, Organizer } from '../../types'
import { vi } from 'vitest'
import { freezeClockAt } from '../../test-utils/freezeClock'
import { CONFIG } from '../config'
import { LambdaError } from '../lib/lambda'
import { constructAPIGwEvent, deletedEvent, eventNotFound } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

// The fixture trial runs 1.-2.1.2025; whether paying is still open is read off today (KOE-1589).
freezeClockAt('2025-01-01')

// --- Mock setup ---
const mockAuthorize = vi.fn<() => Promise<{ id: string; name: string } | null>>()
const mockGetEvent = vi.fn()
const mockGetLiveEvent = vi.fn<() => Promise<JsonDogEvent | undefined>>()
const mockCreatePayment = vi.fn<() => Promise<CreatePaymentResponse | null>>()
const mockReadTransactionsByReference = vi.fn<() => Promise<any[] | undefined>>()
const mockFailUnfinishedTransaction = vi.fn<() => Promise<boolean>>()
const mockDropOpenTransaction = vi.fn<() => Promise<boolean>>()
const mockRead =
  vi.fn<(_key: Record<string, string>, _tableName: string) => Promise<JsonRegistration | Organizer | undefined>>()
const mockCreatePaymentTransaction = vi.fn<() => Promise<void>>()
const mockClaimTransactionCreation = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true))
const mockReleaseTransactionCreation = vi.fn<() => Promise<void>>(() => Promise.resolve())
const mockReadEventRegistrations = vi.fn<(eventId: string, consistent?: boolean) => Promise<JsonRegistration[]>>()
const mockAuthorizeRegistrationAccess = vi.fn<() => string>(() => 'test-edit-token')
const mockGetRegistration = vi.fn<(eventId: string, registrationId: string) => Promise<JsonRegistration>>(
  async (eventId, registrationId) => {
    const registration = await mockRead({ eventId, id: registrationId }, 'registration-table')
    if (!registration || !('eventId' in registration)) throw new LambdaError(404, 'not found')
    return registration
  }
)

class MockPaytrailError extends Error {
  status: number
  error: string | undefined

  constructor(status: number, error: string | undefined) {
    super(`${status} ${error}`)
    this.status = status
    this.error = error
  }
}

vi.doMock('../lib/auth', () => ({
  authorize: mockAuthorize,
}))

vi.doMock('../lib/event', () => ({
  getEvent: mockGetEvent,
  getLiveEvent: mockGetLiveEvent,
}))

vi.doMock('../lib/payments/paytrail', () => ({
  PaytrailError: MockPaytrailError,
  paytrail: { createPayment: mockCreatePayment },
}))

vi.doMock('../lib/payments/payment', () => ({
  dropOpenTransaction: mockDropOpenTransaction,
  paymentDescription: vi.fn(() => 'Test Type 1.–2.1. Test Location Test Event'),
}))

// The rule on the dog's other rows runs as it is, on rows from the repository below (KOE-1695).
vi.doMock('../lib/registration', async () => ({
  ...(await vi.importActual<typeof import('../lib/registration')>('../lib/registration')),
  authorizeRegistrationAccess: mockAuthorizeRegistrationAccess,
  getRegistration: mockGetRegistration,
}))

// The organizer read answers from the same queue as the registration read, in the order the handler reads.
vi.doMock('../lib/repositories/organizerRepository', () => ({
  readOrganizer: async (id: string) => mockRead({ id }, 'organizer-table'),
}))

vi.doMock('../lib/repositories/registrationRepository', () => ({
  claimTransactionCreation: mockClaimTransactionCreation,
  readEventRegistrations: mockReadEventRegistrations,
  releaseTransactionCreation: mockReleaseTransactionCreation,
}))

vi.doMock('../lib/repositories/transactionRepository', () => ({
  createPaymentTransaction: mockCreatePaymentTransaction,
  failUnfinishedTransaction: mockFailUnfinishedTransaction,
  readTransactionsByReference: mockReadTransactionsByReference,
}))

const { default: paymentCreateLambda } = await import('./handler')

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

describe('paymentCreateLambda', () => {
  const event = constructAPIGwEvent(
    {
      eventId: 'event123',
      registrationId: 'reg456',
    },
    {
      headers: {
        Host: 'api.example.com',
        origin: 'https://attacker.example',
      },
    }
  )

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'debug').mockImplementation(() => {})

    // Default mock implementations
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent())
    // A test answered before the organizer read leaves its queued answer behind; clearAllMocks keeps it.
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration()) // for getRegistration
      .mockResolvedValueOnce(createMockOrganizer()) // for organizer
    mockCreatePayment.mockResolvedValue(createMockPaymentResponse())
    mockAuthorize.mockResolvedValue({ id: 'user123', name: 'Test User' })
    mockReadTransactionsByReference.mockResolvedValue([])
    mockFailUnfinishedTransaction.mockResolvedValue(true)
    mockDropOpenTransaction.mockResolvedValue(true)
    mockReadEventRegistrations.mockResolvedValue([])
  })

  it('creates a payment successfully for a member', async () => {
    const result = await paymentCreateLambda(event)

    expect(mockAuthorizeRegistrationAccess).toHaveBeenCalledWith(event, createMockRegistration())
    expect(mockGetLiveEvent).toHaveBeenCalledWith('event123')
    expect(mockRead).toHaveBeenCalledWith({ eventId: 'event123', id: 'reg456' }, expect.any(String))
    expect(mockRead).toHaveBeenCalledWith({ id: 'org789' }, expect.any(String))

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
      origin: CONFIG.frontendURL,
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

    expect(result.statusCode).toEqual(200)
    expect(JSON.parse(result.body)).toEqual(createMockPaymentResponse())
  })

  it('uses the local frontend for Paytrail redirects in the dev stage', async () => {
    const originalStageName = CONFIG.stageName
    CONFIG.stageName = 'dev'
    const localEvent = constructAPIGwEvent(
      { eventId: 'event123', registrationId: 'reg456' },
      { headers: { Host: 'api.example.com', origin: 'http://localhost:3000' } }
    )

    try {
      await paymentCreateLambda(localEvent)

      expect(mockCreatePayment).toHaveBeenCalledWith(
        expect.objectContaining({
          origin: 'http://localhost:3000',
        })
      )
    } finally {
      CONFIG.stageName = originalStageName
    }
  })

  it.each([
    [{}, 'eventId is required'],
    [{ eventId: 'test1' }, 'registrationId is required'],
    [{ eventId: '', registrationId: '' }, 'eventId is required'],
    [{ eventId: 1, registrationId: 2 }, 'eventId must be a string'],
  ])('rejects %p with 400 before looking the registration up', async (body, message) => {
    const result = await paymentCreateLambda(constructAPIGwEvent(body, { method: 'POST' }))

    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body).message).toEqual(`Bad request: ${message}`)
    expect(mockRead).not.toHaveBeenCalled()
    expect(mockAuthorizeRegistrationAccess).not.toHaveBeenCalled()
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('rejects requests without a valid registration edit token before inspecting payment state', async () => {
    const error = new LambdaError(404, 'not found')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAuthorizeRegistrationAccess.mockImplementationOnce(() => {
      throw error
    })

    try {
      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toBe(404)
      expect(mockAuthorizeRegistrationAccess).toHaveBeenCalledWith(event, createMockRegistration())
      expect(mockGetLiveEvent).not.toHaveBeenCalled()
      expect(mockRead).toHaveBeenCalledTimes(1)
      expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
      expect(mockClaimTransactionCreation).not.toHaveBeenCalled()
      expect(mockCreatePayment).not.toHaveBeenCalled()
      expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('does not create another payment after a duplicate payment was captured', async () => {
    mockRead.mockReset()
    mockRead.mockResolvedValueOnce(createMockRegistration({ paymentStatus: 'DUPLICATE' }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual('A payment charged twice cannot be paid again')
    expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
    expect(mockCreatePayment).not.toHaveBeenCalled()
    expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
  })

  // It reads `refunded` by now, and owes nothing, but an old unfinished transaction's Paytrail link is
  // handed back before the amount is looked at (KOE-1693).
  it('does not hand a refunded duplicate the link of an unfinished transaction', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ paymentStatus: 'DUPLICATE', refundAmount: 50 }))
      .mockResolvedValueOnce(createMockOrganizer())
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

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual('A payment charged twice cannot be paid again')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('rejects a concurrent payment creation before calling Paytrail', async () => {
    mockClaimTransactionCreation.mockResolvedValueOnce(false)

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual('Payment already in progress')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('creates a payment with regular price for non-member', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(
        createMockRegistration({ handler: { email: 'handler@exmaple.com', membership: false, name: 'Test Handler' } })
      )
      .mockResolvedValueOnce(createMockOrganizer())

    await paymentCreateLambda(event)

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
      origin: CONFIG.frontendURL,
      reference: 'event123:reg456',
      stamp: expect.any(String),
    })
  })

  it('returns 404 if registration is cancelled', async () => {
    mockRead.mockReset()
    mockRead.mockResolvedValueOnce(createMockRegistration({ cancelled: true }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(404)
    expect(JSON.parse(result.body)).toEqual('Registration not found')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 412 if organizer does not have MerchantId', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration())
      .mockResolvedValueOnce(createMockOrganizer({ paytrailMerchantId: undefined }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(412)
    expect(JSON.parse(result.body)).toEqual('Organizer org789 does not have MerchantId!')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('charges the part still owed after a member price was paid by a non-member (KOE-722)', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(
        createMockRegistration({
          handler: { email: 'handler@exmaple.com', membership: false, name: 'Test Handler' },
          paidAmount: 40,
          paymentStatus: 'SUCCESS',
        })
      )
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000 }))
  })

  it('charges a refunded fee again once the entry holds a place', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(
        createMockRegistration({ group: { key: '2026-08-15-ap', number: 1 }, paidAmount: 40, refundAmount: 40 })
      )
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 4000 }))
  })

  it('does not charge a reserve whose fee was refunded (KOE-1526)', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(
        createMockRegistration({ group: { key: 'reserve', number: 1 }, paidAmount: 40, refundAmount: 40 })
      )
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(204)
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  // KOE-1586: the payment link of a deleted event answers as for a missing one.
  it('answers a deleted event with the 404 of a missing one, and charges nothing', async () => {
    mockRead.mockReset()
    mockRead.mockResolvedValueOnce(createMockRegistration())
    mockGetEvent.mockResolvedValueOnce(deletedEvent(createMockConfirmedEvent()))
    mockGetLiveEvent.mockRejectedValueOnce(eventNotFound('event123'))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(404)
    expect(mockGetLiveEvent).toHaveBeenCalledWith('event123')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  // KOE-1526 review: a trial that is not confirmed asks nothing, and its link charges nothing.
  it('refuses to charge for a trial that has been cancelled', async () => {
    mockGetLiveEvent.mockResolvedValue({ ...createMockConfirmedEvent(), state: 'cancelled' })

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(404)
    expect(JSON.parse(result.body)).toEqual('Event is not open for payment')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  // KOE-1589: a payment may be started through the 7th day after the trial's last day, whatever
  // the classes' state, and no later.
  it('creates a payment on the 7th day after the trial', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ endDate: '2024-12-25', startDate: '2024-12-24' }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalledTimes(1)
  })

  it('refuses to charge from the 8th day after the trial', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ endDate: '2024-12-24', startDate: '2024-12-23' }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(404)
    expect(JSON.parse(result.body)).toEqual('Event is closed for payment')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it.each(['ended', 'completed'] as const)('creates a payment for an entry whose class is %s', async (state) => {
    mockGetLiveEvent.mockResolvedValue(
      createMockConfirmedEvent({
        classes: [{ class: 'AVO', date: '2024-12-31', state }],
        endDate: '2024-12-31',
        startDate: '2024-12-31',
        state,
      })
    )

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalledTimes(1)
  })

  it('returns 204 if registration is already paid', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ paidAmount: 40 })) // cost is 40 for member
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(204)
    expect(JSON.parse(result.body)).toEqual('Already paid')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 500 if payment creation fails', async () => {
    mockCreatePayment.mockResolvedValue(null)

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(500)
    expect(result.body).toBeUndefined()
    expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
  })

  // Paytrail's own words at its own status, marked as Paytrail's: the payment page puts them in the
  // payer's language (KOE-1513). No Finnish sentence is written here.
  it.each([
    ['its JSON answer', 400, JSON.stringify({ message: 'Provider rejected payment', status: 'error' })],
    ['a plain-text 5xx', 503, 'Service Unavailable'],
  ])('answers a Paytrail refusal with %s', async (_case, status, paytrailError) => {
    mockCreatePayment.mockRejectedValueOnce(new MockPaytrailError(status, paytrailError))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(status)
    expect(JSON.parse(result.body)).toEqual({ error: paytrailError, provider: 'paytrail' })
    expect(mockReleaseTransactionCreation).toHaveBeenCalledTimes(1)
    expect(mockCreatePaymentTransaction).not.toHaveBeenCalled()
  })

  it('marks a Paytrail 5xx without words as Paytrail, with an empty error', async () => {
    mockCreatePayment.mockRejectedValueOnce(new MockPaytrailError(502, undefined))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(502)
    expect(JSON.parse(result.body)).toEqual({ error: '', provider: 'paytrail' })
  })

  it('calculates partial payment correctly if some amount is already paid', async () => {
    mockRead.mockReset()
    mockGetLiveEvent.mockResolvedValue(
      createMockConfirmedEvent({
        cost: { earlyBird: { cost: 30, days: 1 }, normal: 50 },
        costMember: { earlyBird: { cost: 25, days: 1 }, normal: 40 },
      })
    )
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ createdAt: '2024-12-31T00:00:00.000Z', paidAmount: 20 })) // member, earlybird
      .mockResolvedValueOnce(createMockOrganizer())

    await paymentCreateLambda(event)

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

  it('uses payer name for transaction if authorization fails', async () => {
    mockAuthorize.mockResolvedValue(null)

    await paymentCreateLambda(event)

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'Test Payer', userSource: 'registration' }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('records the payer the payment was made for, whoever is logged in (KOE-1765)', async () => {
    mockAuthorize.mockResolvedValue({ id: 'user123', name: 'Test User' })

    await paymentCreateLambda(event)

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ payerName: 'Test Payer', user: 'Test User' }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('does not mark a logged-in user as named from the registration', async () => {
    mockAuthorize.mockResolvedValue({ id: 'user123', name: 'Test User' })

    await paymentCreateLambda(event)

    expect(mockCreatePaymentTransaction).toHaveBeenCalledWith(
      expect.not.objectContaining({ userSource: expect.anything() }),
      'event123',
      'reg456',
      expect.any(String)
    )
  })

  it('creates a payment with custom cost', async () => {
    mockGetLiveEvent.mockResolvedValue(
      createMockConfirmedEvent({
        cost: { custom: { cost: 60, description: { en: 'custom', fi: 'custom' } }, normal: 50 },
        costMember: { custom: { cost: 60, description: { en: 'custom', fi: 'custom' } }, normal: 40 },
      })
    )
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ selectedCost: 'custom' }))
      .mockResolvedValueOnce(createMockOrganizer())

    await paymentCreateLambda(event)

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
      origin: CONFIG.frontendURL,
      reference: 'event123:reg456',
      stamp: expect.any(String),
    })
  })

  it('should handle undefined paidAmount', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ paidAmount: undefined }))
      .mockResolvedValueOnce(createMockOrganizer())

    await paymentCreateLambda(event)

    expect(mockCreatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 4000, // 40 EUR * 100
        language: 'FI',
      })
    )
  })

  it('should respect registration language', async () => {
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ language: 'en' }))
      .mockResolvedValueOnce(createMockOrganizer())

    await paymentCreateLambda(event)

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

    await paymentCreateLambda(event)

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

    await paymentCreateLambda(event)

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

    const result = await paymentCreateLambda(event)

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
    expect(result.statusCode).toEqual(409)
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

    const result = await paymentCreateLambda(event)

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
    expect(result.statusCode).toEqual(200)
    expect(JSON.parse(result.body)).toEqual(existingResponse)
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

    await paymentCreateLambda(event)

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

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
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

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(409)
    expect(JSON.parse(result.body)).toEqual('Payment already in progress')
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

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(JSON.parse(result.body)).toEqual(existingResponse)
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

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(JSON.parse(result.body)).toEqual(existingResponse)
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 403 if payment is after confirmation but registration is not picked', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ paymentTime: 'confirmation' }))
    mockRead.mockReset()
    mockRead.mockResolvedValueOnce(createMockRegistration({ group: undefined }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(403)
    expect(JSON.parse(result.body)).toEqual('Payment not allowed - registration must be picked first')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('returns 403 if payment is after confirmation and registration is in reserve', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ paymentTime: 'confirmation' }))
    mockRead.mockReset()
    mockRead.mockResolvedValueOnce(createMockRegistration({ group: { key: 'reserve', number: 1 } }))

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(403)
    expect(JSON.parse(result.body)).toEqual('Payment not allowed - registration must be picked first')
    expect(mockCreatePayment).not.toHaveBeenCalled()
  })

  it('allows payment if payment is after confirmation and registration is picked', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ paymentTime: 'confirmation' }))
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ group: { date: '2025-01-15', key: 'participants', number: 1 } }))
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalled()
  })

  it('allows payment if payment is at registration time regardless of group state', async () => {
    mockGetLiveEvent.mockResolvedValue(createMockConfirmedEvent({ paymentTime: 'registration' }))
    mockRead.mockReset()
    mockRead
      .mockResolvedValueOnce(createMockRegistration({ group: undefined }))
      .mockResolvedValueOnce(createMockOrganizer())

    const result = await paymentCreateLambda(event)

    expect(result.statusCode).toEqual(200)
    expect(mockCreatePayment).toHaveBeenCalled()
  })

  // An old entry left unpaid, whose dog has since been entered again and that entry paid: paying the
  // old one would only be found a duplicate in PaymentSuccess, with the money charged (KOE-1695).
  describe('a creating row', () => {
    const GONE = { message: 'Gone: the dog already has another registration to this event' }
    const creating = (overrides: Partial<JsonRegistration> = {}) =>
      createMockRegistration({ state: 'creating', ...overrides })
    const other = (overrides: Partial<JsonRegistration> = {}) => createMockRegistration({ id: 'reg789', ...overrides })

    const readsRow = (registration: JsonRegistration) => {
      mockRead.mockReset()
      mockRead.mockResolvedValueOnce(registration).mockResolvedValueOnce(createMockOrganizer())
    }

    it('is refused when its dog has a ready row in the trial, before Paytrail is asked', async () => {
      readsRow(creating())
      mockReadEventRegistrations.mockResolvedValue([creating(), other()])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(410)
      expect(JSON.parse(result.body)).toEqual(GONE)
      expect(mockReadEventRegistrations).toHaveBeenCalledWith('event123', true)
      expect(mockClaimTransactionCreation).not.toHaveBeenCalled()
      expect(mockCreatePayment).not.toHaveBeenCalled()
    })

    it('is refused the same when the ready row has been cancelled', async () => {
      readsRow(creating())
      mockReadEventRegistrations.mockResolvedValue([other({ cancelled: true })])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(410)
      expect(JSON.parse(result.body)).toEqual(GONE)
      expect(mockCreatePayment).not.toHaveBeenCalled()
    })

    it('does not hand back its old Paytrail link, and leaves its transactions as they are', async () => {
      readsRow(creating())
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

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(410)
      expect(JSON.parse(result.body)).toEqual(GONE)
      expect(mockFailUnfinishedTransaction).not.toHaveBeenCalled()
      expect(mockDropOpenTransaction).not.toHaveBeenCalled()
      expect(mockReleaseTransactionCreation).not.toHaveBeenCalled()
    })

    it('pays when the ready row is another dog', async () => {
      readsRow(creating())
      mockReadEventRegistrations.mockResolvedValue([other({ dog: { name: 'Other Dog', regNo: 'OTHER-456' } })])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(200)
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('pays when its dog has only another creating row', async () => {
      readsRow(creating())
      mockReadEventRegistrations.mockResolvedValue([creating(), other({ state: 'creating' })])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(200)
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('pays when the ready row is itself, read after it turned ready', async () => {
      readsRow(creating())
      mockReadEventRegistrations.mockResolvedValue([createMockRegistration()])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(200)
      expect(mockCreatePayment).toHaveBeenCalled()
    })

    it('that was charged twice keeps its own answer', async () => {
      readsRow(creating({ paymentStatus: 'DUPLICATE' }))
      mockReadEventRegistrations.mockResolvedValue([other()])

      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(409)
      expect(JSON.parse(result.body)).toEqual('A payment charged twice cannot be paid again')
    })

    it('is the only state that pays for reading the trial', async () => {
      const result = await paymentCreateLambda(event)

      expect(result.statusCode).toEqual(200)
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
    /** The organizer read answers after the registration's, from the same queue. */
    const reads = (registration: Partial<JsonRegistration> = {}, organizer: Partial<Organizer> = {}) => {
      mockRead.mockReset()
      mockRead
        .mockResolvedValueOnce(createMockRegistration(registration))
        .mockResolvedValueOnce(createMockOrganizer(organizer))
    }

    describe('what it reads, claims, asks and writes', () => {
      /** Names each step once it has finished, so a step started without waiting shows out of its place. */
      const recordSteps = () => {
        const steps: string[] = []
        const record = <A extends unknown[], R>(step: string, mock: Mock<(...args: A) => Promise<R>>) => {
          const answer = mock.getMockImplementation()
          mock.mockImplementation(async (...args) => {
            try {
              await Promise.resolve()
              if (!answer) throw new Error(`${step} has no answer`)
              return await answer(...args)
            } finally {
              steps.push(step)
            }
          })
        }
        mockGetRegistration.mockImplementation(async () => createMockRegistration({ state: 'creating' }))
        mockRead.mockReset()
        mockRead.mockImplementation(async () => createMockOrganizer())
        record('read registration', mockGetRegistration)
        record('read event', mockGetLiveEvent)
        record("read the dog's rows", mockReadEventRegistrations)
        record('read organizer', mockRead)
        record('read transactions', mockReadTransactionsByReference)
        record('fail stale transaction', mockFailUnfinishedTransaction)
        record('drop stale transaction', mockDropOpenTransaction)
        record('claim', mockClaimTransactionCreation)
        record('ask Paytrail', mockCreatePayment)
        record('release claim', mockReleaseTransactionCreation)
        record('read user', mockAuthorize)
        record('write transaction', mockCreatePaymentTransaction)
        return steps
      }
      const untilClaimed = [
        'read registration',
        'read event',
        "read the dog's rows",
        'read organizer',
        'read transactions',
        'claim',
        'ask Paytrail',
      ]
      const readRegistration = mockGetRegistration.getMockImplementation()
      const claim = mockClaimTransactionCreation.getMockImplementation()
      const release = mockReleaseTransactionCreation.getMockImplementation()

      beforeEach(() => {
        mockCreatePaymentTransaction.mockResolvedValue(undefined)
      })
      // These answer for the whole file; the recording ones must not outlive their test.
      afterEach(() => {
        if (readRegistration) mockGetRegistration.mockImplementation(readRegistration)
        if (claim) mockClaimTransactionCreation.mockImplementation(claim)
        if (release) mockReleaseTransactionCreation.mockImplementation(release)
      })

      it('claims the creation before Paytrail is asked, and names the user only after it', async () => {
        const steps = recordSteps()

        const result = await paymentCreateLambda(event)

        expect(result.statusCode).toBe(200)
        expect(steps).toEqual([...untilClaimed, 'read user', 'write transaction'])
      })

      it('settles a stale transaction before it claims the new one', async () => {
        mockReadTransactionsByReference.mockResolvedValue([unfinished('new', 60)])
        const steps = recordSteps()

        const result = await paymentCreateLambda(event)

        expect(result.statusCode).toBe(200)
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

        const result = await paymentCreateLambda(event)

        expect(JSON.parse(result.body)).toMatchObject({ transactionId: 'new' })
        expect(steps).toEqual([...untilClaimed.slice(0, -2), 'fail stale transaction', 'drop stale transaction'])
      })

      it.each([
        ['Paytrail refuses', () => mockCreatePayment.mockRejectedValue(new MockPaytrailError(400, 'no')), 400, []],
        ['Paytrail answers nothing', () => mockCreatePayment.mockResolvedValue(null), 500, []],
        [
          'the request fails otherwise',
          () => mockCreatePayment.mockRejectedValue(new Error('socket hang up')),
          500,
          [expect.objectContaining({ message: 'unhandled error' })],
        ],
      ])('releases the claim and writes nothing when %s', async (_case, arrange, status, logged) => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        arrange()
        const steps = recordSteps()

        const result = await paymentCreateLambda(event)

        expect(result.statusCode).toBe(status)
        expect(steps).toEqual([...untilClaimed, 'release claim'])
        expect(loggedLines(errorSpy)).toEqual(logged)
        // The mark released is the one claimed.
        const mark = ['payment', 'event123', 'reg456', expect.any(String)]
        expect(mockReleaseTransactionCreation).toHaveBeenCalledWith(...mark)
        expect(mockClaimTransactionCreation).toHaveBeenCalledWith(
          ...(mockReleaseTransactionCreation.mock.lastCall ?? []),
          expect.any(Number)
        )
      })
    })

    describe('which answer a request that several apply to gets', () => {
      interface Situation {
        event?: Partial<JsonDogEvent>
        eventMissing?: boolean
        claimed?: boolean
        now?: string
        organizer?: Partial<Organizer>
        registration?: Partial<JsonRegistration>
        rows?: JsonRegistration[]
        tokenRefused?: boolean
        transactions?: ReturnType<typeof unfinished>[]
      }
      type Answer = [status: number, body: unknown]

      const answerTo = async (...situations: Situation[]): Promise<Answer> => {
        const all: Situation = Object.assign({}, ...situations)
        const merged = <T extends object>(pick: (situation: Situation) => T | undefined): T =>
          Object.assign({}, ...situations.map(pick))
        vi.setSystemTime(new Date(all.now ?? '2025-01-01'))
        reads(
          merged((situation) => situation.registration),
          merged((situation) => situation.organizer)
        )
        mockGetLiveEvent.mockResolvedValue({ ...createMockConfirmedEvent(), ...merged((situation) => situation.event) })
        if (all.eventMissing) mockGetLiveEvent.mockRejectedValue(eventNotFound('event123'))
        mockReadEventRegistrations.mockResolvedValue(all.rows ?? [])
        mockReadTransactionsByReference.mockResolvedValue(all.transactions ?? [])
        mockAuthorizeRegistrationAccess.mockImplementation(() => {
          if (all.tokenRefused) throw new LambdaError(404, 'no access')
          return 'test-edit-token'
        })
        mockClaimTransactionCreation.mockResolvedValue(!all.claimed)

        const result = await paymentCreateLambda(event)
        return [result.statusCode, JSON.parse(result.body)]
      }
      afterEach(() => {
        vi.setSystemTime(new Date('2025-01-01'))
        mockAuthorizeRegistrationAccess.mockImplementation(() => 'test-edit-token')
        mockClaimTransactionCreation.mockResolvedValue(true)
      })

      const noMerchant: Situation = { organizer: { paytrailMerchantId: undefined } }
      const noMerchantAnswer: Answer = [412, 'Organizer org789 does not have MerchantId!']
      const paid: Situation = { registration: { paidAmount: 40 } }

      // In the order they are checked. No two neighbours answer alike.
      const situations: [name: string, situation: Situation, answer: Answer][] = [
        ['the edit token', { tokenRefused: true }, [404, { error: 'no access' }]],
        ['a missing event', { eventMissing: true }, [404, { error: "Event with id 'event123' was not found" }]],
        ['a cancelled entry', { registration: { cancelled: true } }, [404, 'Registration not found']],
        ['a cancelled trial', { event: { state: 'cancelled' } }, [404, 'Event is not open for payment']],
        ['the time to pay gone', { now: '2025-02-01' }, [404, 'Event is closed for payment']],
        [
          'a payment charged twice',
          { registration: { paymentStatus: 'DUPLICATE' } },
          [409, 'A payment charged twice cannot be paid again'],
        ],
        [
          'another entry of the dog',
          { registration: { state: 'creating' }, rows: [createMockRegistration({ id: 'reg789' })] },
          [410, { message: 'Gone: the dog already has another registration to this event' }],
        ],
        [
          'no place yet',
          { event: { paymentTime: 'confirmation' } },
          [403, 'Payment not allowed - registration must be picked first'],
        ],
        ['no merchant id', noMerchant, noMerchantAnswer],
        ['a payment in progress', { transactions: [unfinished('pending', 1)] }, [409, 'Payment already in progress']],
        ['a fee already paid', paid, [204, 'Already paid']],
        ['another creation under way', { claimed: true }, [409, 'Payment already in progress']],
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
        ['before the fee is looked at', paid, [200, createMockPaymentResponse()]],
      ])('hands back the link of an unfinished payment %s', async (_name, other, answer) => {
        const link = { transactions: [unfinished('new', 1, 'tx123')] }

        expect(await answerTo(link)).toEqual([200, createMockPaymentResponse()])
        expect(await answerTo(link, other)).toEqual(answer)
      })
    })
  })
})
