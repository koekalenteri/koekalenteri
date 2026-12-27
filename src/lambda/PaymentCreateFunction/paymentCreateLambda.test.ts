import type { CreatePaymentResponse, JsonConfirmedEvent, JsonRegistration } from '../../types'
import { vi } from 'vitest'
import { eventWithStaticDates } from '../../__mockData__/events'
import { registrationWithStaticDates } from '../../__mockData__/registrations'
import { CONFIG } from '../config'
import { httpError, LambdaError } from '../lib/lambda'
import { constructAPIGwEvent, eventNotFound, storedRegistrationJson } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockAuthorize = vi.fn<() => Promise<{ name: string } | null>>()
vi.doMock('../lib/auth', () => ({ authorize: mockAuthorize }))

const mockGetLiveEvent = vi.fn<(eventId: string) => Promise<JsonConfirmedEvent>>()
vi.doMock('../lib/event', () => ({ getLiveEvent: mockGetLiveEvent }))

const mockGetRegistration = vi.fn<(eventId: string, registrationId: string) => Promise<JsonRegistration>>()
const mockAuthorizeRegistrationAccess = vi.fn(() => 'test-edit-token')
vi.doMock('../lib/registration', () => ({
  authorizeRegistrationAccess: mockAuthorizeRegistrationAccess,
  getRegistration: mockGetRegistration,
}))

// What refuses a payment and what starting one writes is the workflow's own (lib/payments/paymentCreation.test.ts).
const mockCreatePayment = vi.fn<typeof import('../lib/payments/paymentWorkflow').createPayment>()
vi.doMock('../lib/payments/paymentWorkflow', () => ({ createPayment: mockCreatePayment }))

const { PaytrailError } = await import('../lib/payments/paytrail')
const { default: paymentCreateLambda } = await import('./handler')

describe('paymentCreateLambda', () => {
  const confirmedEvent: JsonConfirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
  const registration = storedRegistrationJson(registrationWithStaticDates)
  const payment: CreatePaymentResponse = {
    customProviders: {},
    groups: [],
    href: 'https://payment.example.com/tx123',
    providers: [],
    reference: 'ref123',
    terms: 'terms',
    transactionId: 'tx123',
  }
  const requestFrom = (origin: string) =>
    constructAPIGwEvent(
      { eventId: registration.eventId, registrationId: registration.id },
      { headers: { Host: 'api.example.com', origin }, method: 'POST' }
    )
  const request = requestFrom('https://attacker.example')

  beforeEach(() => {
    mockAuthorize.mockReset().mockResolvedValue(null)
    mockAuthorizeRegistrationAccess.mockReset()
    mockGetLiveEvent.mockReset().mockResolvedValue(confirmedEvent)
    mockGetRegistration.mockReset().mockResolvedValue(registration)
    mockCreatePayment.mockReset().mockResolvedValue({ kind: 'open', payment })
  })

  describe('what it hands on', () => {
    it('hands on the entry, the trial and the addresses Paytrail answers to', async () => {
      await paymentCreateLambda(request)

      expect(mockGetRegistration).toHaveBeenCalledWith(registration.eventId, registration.id)
      expect(mockAuthorizeRegistrationAccess).toHaveBeenCalledWith(request, registration)
      expect(mockGetLiveEvent).toHaveBeenCalledWith(registration.eventId)
      expect(mockCreatePayment).toHaveBeenCalledTimes(1)
      expect(mockCreatePayment).toHaveBeenCalledWith({
        apiHost: `api.example.com/${CONFIG.stageName}`,
        confirmedEvent,
        origin: CONFIG.frontendURL,
        readUser: expect.any(Function),
        registration,
      })
    })

    it('leaves the user for the workflow to read, since the read can write the row of the user', async () => {
      const user = { name: 'Test User' }
      mockAuthorize.mockResolvedValue(user)
      mockCreatePayment.mockImplementation(async ({ readUser }) => {
        expect(mockAuthorize).not.toHaveBeenCalled()
        expect(await readUser()).toEqual(user)
        return { kind: 'open', payment }
      })

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(200)
      expect(mockAuthorize).toHaveBeenCalledWith(request)
    })

    describe('in the dev stage', () => {
      const { stageName } = CONFIG
      beforeEach(() => {
        CONFIG.stageName = 'dev'
      })
      afterEach(() => {
        CONFIG.stageName = stageName
      })

      it('uses the local frontend for Paytrail redirects', async () => {
        await paymentCreateLambda(requestFrom('http://localhost:3000'))

        expect(mockCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ origin: 'http://localhost:3000' }))
      })
    })
  })

  describe('what it answers', () => {
    it('answers the payment to go on with', async () => {
      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(200)
      expect(JSON.parse(result.body)).toEqual(payment)
    })

    it('answers 204 when nothing is owed', async () => {
      mockCreatePayment.mockResolvedValue({ kind: 'paid' })

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(204)
      expect(JSON.parse(result.body)).toBe('Already paid')
    })

    it('answers 500 without a body when Paytrail answers without a payment', async () => {
      mockCreatePayment.mockResolvedValue({ kind: 'unanswered' })

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(500)
      expect(result.body).toBeUndefined()
    })

    it('answers a refusal of the workflow as it is', async () => {
      mockCreatePayment.mockRejectedValue(httpError(409, 'Payment already in progress'))

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(409)
      expect(JSON.parse(result.body)).toBe('Payment already in progress')
    })

    // Paytrail's own words at its own status, marked as Paytrail's: the payment page puts them in the
    // payer's language (KOE-1513). No Finnish sentence is written here, and nothing goes to the error log.
    it.each([
      ['its JSON answer', 400, JSON.stringify({ message: 'Provider rejected payment', status: 'error' })],
      ['a plain-text 5xx', 503, 'Service Unavailable'],
      ['an empty error for a 5xx without words', 502, undefined],
    ])('answers a Paytrail refusal with %s', async (_case, status, paytrailError) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      mockCreatePayment.mockRejectedValue(new PaytrailError(status, paytrailError))

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(status)
      expect(JSON.parse(result.body)).toEqual({ error: paytrailError ?? '', provider: 'paytrail' })
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it('logs any other failure and answers 500', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      mockCreatePayment.mockRejectedValue(new Error('socket hang up'))

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(500)
      expect(JSON.parse(result.body)).toMatchObject({ error: 'Internal server error' })
      expect(loggedLines(errorSpy)).toEqual([expect.objectContaining({ message: 'unhandled error' })])
    })
  })

  describe('what it refuses itself', () => {
    afterEach(() => {
      expect(mockCreatePayment).not.toHaveBeenCalled()
      expect(mockAuthorize).not.toHaveBeenCalled()
    })

    it.each([
      [{}, 'eventId is required'],
      [{ eventId: 'test1' }, 'registrationId is required'],
      [{ eventId: '', registrationId: '' }, 'eventId is required'],
      [{ eventId: 1, registrationId: 2 }, 'eventId must be a string'],
    ])('rejects %p with 400 before looking the registration up', async (body, message) => {
      const result = await paymentCreateLambda(constructAPIGwEvent(body, { method: 'POST' }))

      expect(result.statusCode).toBe(400)
      expect(JSON.parse(result.body).message).toBe(`Bad request: ${message}`)
      expect(mockGetRegistration).not.toHaveBeenCalled()
      expect(mockAuthorizeRegistrationAccess).not.toHaveBeenCalled()
    })

    it('refuses a request without a valid edit token before reading the event', async () => {
      mockAuthorizeRegistrationAccess.mockImplementation(() => {
        throw new LambdaError(404, 'no access')
      })
      mockGetLiveEvent.mockRejectedValue(eventNotFound(registration.eventId))

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(404)
      expect(JSON.parse(result.body)).toEqual({ error: 'no access' })
      expect(mockGetLiveEvent).not.toHaveBeenCalled()
    })

    // A deleted event is a missing one too (KOE-1586): `getLiveEvent` refuses both alike.
    it('answers 404 for an event that is not found', async () => {
      mockGetLiveEvent.mockRejectedValue(eventNotFound(registration.eventId))

      const result = await paymentCreateLambda(request)

      expect(result.statusCode).toBe(404)
      expect(JSON.parse(result.body)).toEqual({ error: eventNotFound(registration.eventId).error })
    })
  })
})
