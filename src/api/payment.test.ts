import { API_BASE_URL } from '../routeConfig'
import fetchMock from '../test-utils/fetchMock'
import mockResponse from './__mocks__/paymentCreate.response.json'
import {
  createPayment,
  getEventPaymentReport,
  getPaymentReport,
  getSettlementReport,
  getSettlements,
  requestSettlementReport,
} from './payment'

fetchMock.enableMocks()

describe('payment', () => {
  let consoleErrorSpy: import('vitest').MockInstance

  beforeEach(() => {
    fetchMock.resetMocks()
    fetchMock.enableMocks()
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  describe('paymentCreate', () => {
    it('should not modify the response returned from backend', async () => {
      fetchMock.mockResponse((req) =>
        req.method === 'POST'
          ? Promise.resolve(JSON.stringify(mockResponse))
          : Promise.reject(new Error(`${req.method} !== 'POST'`))
      )

      const res = await createPayment('test', 'test')

      expect(res).toEqual({ response: mockResponse, status: 200 })
    })

    it('should authorize payment creation with the registration edit token', async () => {
      fetchMock.mockResponseOnce(JSON.stringify(mockResponse))

      await createPayment('event-id', 'registration-id', 'edit-token')

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/payment/create'),
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer edit-token' }) })
      )
    })

    it('should use the logged-in route with the id token and the edit token in its own header', async () => {
      fetchMock.mockResponseOnce(JSON.stringify(mockResponse))

      await createPayment('event-id', 'registration-id', 'edit-token', 'id-token')

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/user/payment/create'),
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer id-token', 'X-Registration-Token': 'edit-token' }),
        })
      )
    })

    it('should fall back to the public route when the id token is refused', async () => {
      fetchMock.mockResponseOnce('', { status: 401 })
      fetchMock.mockResponseOnce(JSON.stringify(mockResponse))

      const res = await createPayment('event-id', 'registration-id', 'edit-token', 'id-token')

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock).toHaveBeenLastCalledWith(
        expect.stringContaining('/payment/create'),
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer edit-token' }) })
      )
      expect(res).toEqual({ response: mockResponse, status: 200 })
    })

    // A refusal marked as Paytrail's hands its words on as they came, for the page to put in the
    // payer's language (KOE-1513); every other error is this API's own and the page names it by status.
    it.each([
      ["Paytrail's JSON answer", { error: '{"message":"Rejected"}', provider: 'paytrail' }, '{"message":"Rejected"}'],
      ["Paytrail's plain-text answer", { error: 'Service Unavailable', provider: 'paytrail' }, 'Service Unavailable'],
      ["Paytrail's empty answer", { error: '', provider: 'paytrail' }, ''],
      ["the API's own error", { error: 'Registration not found' }, undefined],
      ['a validation error with an English message', { errors: ['eventId'], message: 'Invalid body' }, undefined],
      ['an error that is not text', { error: { code: 'E1' } }, undefined],
    ])('reads %s', async (_case, body, paytrailError) => {
      fetchMock.mockResponse(JSON.stringify(body), { status: 400 })

      const res = await createPayment('test', 'test')

      expect(res).toEqual({ paytrailError, response: undefined, status: 400 })
    })
  })

  it("asks for one club's month with the id token (KOE-1527)", async () => {
    const report = {
      eventMissing: { payments: 0, refunds: 0 },
      month: '2026-11',
      organizerId: 'club & co',
      rows: [],
    }
    fetchMock.mockResponseOnce(JSON.stringify(report))

    expect(await getPaymentReport('club & co', '2026-11', 'id-token')).toEqual(report)
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/admin/payment-report?month=2026-11&organizerId=club+%26+co`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer id-token' }) })
    )
  })

  it('asks for one event with the id token (KOE-1527)', async () => {
    const report = { eventId: 'event-1', rows: [] }
    fetchMock.mockResponseOnce(JSON.stringify(report))

    expect(await getEventPaymentReport('event-1', 'id-token')).toEqual(report)
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/admin/payment-report/event-1`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer id-token' }) })
    )
  })

  it("asks for a club's settlements with the id token (KOE-1527)", async () => {
    fetchMock.mockResponseOnce('[]')

    expect(await getSettlements('club & co', 'id-token')).toEqual([])
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/admin/payment-report/settlements?organizerId=club+%26+co`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer id-token' }) })
    )
  })

  it("asks where one settlement's report stands with the id token (KOE-1527)", async () => {
    const settlement = { organizerId: 'club', settlementId: 'a/1', status: 'requested' }
    fetchMock.mockResponseOnce(JSON.stringify(settlement))

    expect(await getSettlementReport('club', 'a/1', 'id-token')).toEqual(settlement)
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/admin/payment-report/settlements/a%2F1?organizerId=club`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer id-token' }) })
    )
  })

  it("has a settlement's report sent, again when asked to (KOE-1527)", async () => {
    const settlement = { settlementId: '1', status: 'received' }
    fetchMock.mockResponseOnce(JSON.stringify(settlement))

    expect(await requestSettlementReport('club', '1', true, 'id-token')).toEqual(settlement)
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_BASE_URL}/admin/payment-report/settlements`,
      expect.objectContaining({
        body: JSON.stringify({ again: true, organizerId: 'club', settlementId: '1' }),
        headers: expect.objectContaining({ Authorization: 'Bearer id-token' }),
        method: 'POST',
      })
    )
  })
})
