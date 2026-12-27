import type {
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonSettlementRecord,
  JsonTransaction,
} from '../../../types'
import { vi } from 'vitest'
import { asJsonConfirmedEvent, asJsonRegistration } from '../../test-utils/helpers'
import { loggedLines } from '../../test-utils/logs'

vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00.000Z'), toFake: ['Date'] })

const mockReadOrganizer = vi.fn()
const mockReadSettlement = vi.fn()
const mockReadSettlements = vi.fn()
const mockClaim = vi.fn()
const mockRelease = vi.fn()
const mockReadEvent = vi.fn()
const mockReadRegistration = vi.fn()
const mockReadTransactions = vi.fn()
const mockReadTransactionsByReference = vi.fn()

vi.doMock('nanoid', () => ({ nanoid: () => 'request-1' }))
vi.doMock('../secrets', () => ({
  getPaytrailConfig: async () => ({ PAYTRAIL_MERCHANT_ID: '375917', PAYTRAIL_SECRET: 'SAIPPUAKAUPPIAS' }),
}))
vi.doMock('../repositories/organizerRepository', () => ({ readOrganizer: mockReadOrganizer }))
vi.doMock('../repositories/settlementRepository', () => ({
  claimSettlementRequest: mockClaim,
  readSettlement: mockReadSettlement,
  readSettlements: mockReadSettlements,
  releaseSettlementRequest: mockRelease,
}))
vi.doMock('../repositories/eventRepository', () => ({ readEvent: mockReadEvent }))
vi.doMock('../repositories/registrationRepository', () => ({
  readEventRegistrations: vi.fn(),
  readRegistration: mockReadRegistration,
}))
vi.doMock('../repositories/transactionRepository', () => ({
  readSettledTransactions: vi.fn(),
  readTransactions: mockReadTransactions,
  readTransactionsByReference: mockReadTransactionsByReference,
  recordTransactionSettlement: vi.fn(),
}))

const { getSettlementReport, listSettlements, requestSettlementReport } = await import('./settlement')

const LIST_URL = 'https://services.paytrail.com/settlements?submerchant=695874'
const REPORT_URL = 'https://services.paytrail.com/settlements/678/payments/report'

const newest = { createdAt: '2026-12-01T03:00:00.000Z', id: 678, settledAt: '2026-12-02', settlementReference: null }
const older = {
  createdAt: '2026-11-01T03:00:00.000Z',
  id: 677,
  settledAt: '2026-11-03',
  settlementReference: '45667372',
}

const settlement = {
  createdAt: '2026-12-01T03:00:00.000Z',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: null,
}
const record = (overrides: Partial<JsonSettlementRecord> = {}): JsonSettlementRecord => ({
  ...settlement,
  merchantId: '695874',
  organizerId: 'club-1',
  ...overrides,
})
const waiting = record({ requestedAt: '2026-12-26T09:50:00.000Z', requestId: 'request-of-another' })
const received = record({ receivedAt: '2026-12-26T09:00:00.000Z' })

const refusal = (status: number, headers?: Record<string, string>) =>
  new Response('{"message":"MAKSAJA MATTI"}', { headers, status })

describe('settlement (KOE-1527)', () => {
  const mockFetch = vi.spyOn(globalThis, 'fetch')
  const errorSpy = vi.spyOn(console, 'error')
  let answers: Record<string, () => Response>

  beforeEach(() => {
    for (const mock of [mockReadOrganizer, mockReadSettlement, mockReadSettlements, mockClaim, mockRelease]) {
      mock.mockReset()
    }
    errorSpy.mockReset().mockImplementation(() => {})
    mockReadOrganizer.mockResolvedValue({ id: 'club-1', name: 'Kerho', paytrailMerchantId: '695874' })
    mockReadSettlements.mockResolvedValue([])
    mockClaim.mockResolvedValue(true)
    answers = {
      [LIST_URL]: () => Response.json([newest, older]),
      [REPORT_URL]: () => Response.json({ requestId: 'paytrail-1' }),
    }
    mockFetch.mockReset().mockImplementation(async (url) => answers[String(url)]())
  })

  afterAll(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('listSettlements', () => {
    it("lists Paytrail's settlements in its order, a missing reference included", async () => {
      await expect(listSettlements('club-1')).resolves.toEqual([
        { ...settlement, status: 'new' },
        {
          createdAt: '2026-11-01T03:00:00.000Z',
          settledAt: '2026-11-03',
          settlementId: '677',
          settlementReference: '45667372',
          status: 'new',
        },
      ])
      expect(mockReadSettlements).toHaveBeenCalledWith('club-1')
      expect(mockClaim).not.toHaveBeenCalled()
    })

    it.each([
      ['a received report', received, { receivedAt: '2026-12-26T09:00:00.000Z', status: 'received' }],
      ['one waited for', waiting, { requestedAt: '2026-12-26T09:50:00.000Z', status: 'requested' }],
      [
        'one asked for 15 minutes ago',
        { ...waiting, requestedAt: '2026-12-26T09:45:00.000Z' },
        { requestedAt: '2026-12-26T09:45:00.000Z', status: 'requested' },
      ],
      ['one that never came', { ...waiting, requestedAt: '2026-12-26T09:44:59.999Z' }, { status: 'new' }],
      [
        'a received report while a new one is waited for',
        { ...received, requestedAt: '2026-12-26T09:50:00.000Z', requestId: 'request-of-another' },
        { receivedAt: '2026-12-26T09:00:00.000Z', requestedAt: '2026-12-26T09:50:00.000Z', status: 'received' },
      ],
      [
        'a received report whose new one never came',
        { ...received, requestedAt: '2026-12-26T09:44:59.999Z', requestId: 'request-of-another' },
        { receivedAt: '2026-12-26T09:00:00.000Z', status: 'received' },
      ],
      ['one whose request was taken back', record(), { status: 'new' }],
    ])('tells where the report stands: %s', async (_name, stored, expected) => {
      mockReadSettlements.mockResolvedValue([stored])

      const settlements = await listSettlements('club-1')

      expect(settlements[0]).toEqual({ ...settlement, ...expected })
      expect(settlements[1].status).toBe('new')
      expect(JSON.stringify(settlements)).not.toContain('request-of-another')
    })

    it('takes a Paytrail id saved with spaces around it', async () => {
      mockReadOrganizer.mockResolvedValue({ id: 'club-1', name: 'Kerho', paytrailMerchantId: ' 695874 ' })

      await expect(listSettlements('club-1')).resolves.toHaveLength(2)
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith(LIST_URL, expect.anything())
    })

    it.each([
      ['a club without a Paytrail id', { id: 'club-1', name: 'Kerho' }],
      ['a club whose Paytrail id is no number', { id: 'club-1', name: 'Kerho', paytrailMerchantId: '6958x' }],
      ['a club that is not stored', undefined],
    ])('answers 412 to %s without asking Paytrail', async (_name, organizer) => {
      mockReadOrganizer.mockResolvedValue(organizer)

      await expect(listSettlements('club-1')).rejects.toMatchObject({ status: 412 })
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('answers 412 when Paytrail does not know the account', async () => {
      answers[LIST_URL] = () => refusal(404)

      await expect(listSettlements('club-1')).rejects.toMatchObject({ status: 412 })
    })

    it('answers 429 with the wait', async () => {
      answers[LIST_URL] = () => refusal(429, { 'Retry-After': '120' })

      await expect(listSettlements('club-1')).rejects.toMatchObject({
        body: { error: 'Too many requests to Paytrail', retryAfter: 120 },
        status: 429,
      })
    })
  })

  describe('requestSettlementReport', () => {
    const request = () => requestSettlementReport('club-1', '678', 'api.example.com/dev')

    it("asks for one of the club's settlements, the request stored first", async () => {
      const steps: string[] = []
      mockClaim.mockImplementation(async () => steps.push('stored') > 0)
      answers[REPORT_URL] = () => {
        steps.push('asked')
        return Response.json({ requestId: 'paytrail-1' })
      }

      await expect(request()).resolves.toEqual({
        ...settlement,
        requestedAt: '2026-12-26T10:00:00.000Z',
        status: 'requested',
      })

      expect(mockClaim).toHaveBeenCalledWith(
        { ...record(), requestedAt: '2026-12-26T10:00:00.000Z', requestId: 'request-1' },
        '2026-12-26T09:45:00.000Z',
        false
      )
      expect(mockFetch).toHaveBeenLastCalledWith(
        REPORT_URL,
        expect.objectContaining({
          body: expect.stringContaining(
            '"callbackUrl":"https://api.example.com/dev/payment/settlement/club-1/678/request-1"'
          ),
          method: 'POST',
        })
      )
      expect(steps).toEqual(['stored', 'asked'])
      expect(mockRelease).not.toHaveBeenCalled()
    })

    it("answers 404 to a settlement that is not on the club's list, and asks for nothing", async () => {
      await expect(requestSettlementReport('club-1', '999', 'api.example.com/dev')).rejects.toMatchObject({
        status: 404,
      })
      expect(mockClaim).not.toHaveBeenCalled()
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith(LIST_URL, expect.anything())
    })

    it.each([
      ['received', received],
      ['waited for', waiting],
    ])('does not call Paytrail for a report already %s', async (_name, stored) => {
      mockReadSettlement.mockResolvedValue(stored)

      const { status } = await request()

      expect(status).toBe(stored.receivedAt ? 'received' : 'requested')
      expect(mockClaim).not.toHaveBeenCalled()
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('asks again for a report that never came', async () => {
      mockReadSettlement.mockResolvedValue({ ...waiting, requestedAt: '2026-12-26T09:44:59.999Z' })

      await expect(request()).resolves.toMatchObject({ status: 'requested' })
      expect(mockFetch).toHaveBeenCalledWith(REPORT_URL, expect.anything())
    })

    it('asks Paytrail once when two ask at once, and answers both that the report is waited for', async () => {
      const stored: JsonSettlementRecord[] = []
      const asked = vi.fn(() => Response.json({ requestId: 'paytrail-1' }))
      answers[REPORT_URL] = asked
      mockClaim.mockImplementation(async (claimed: JsonSettlementRecord) => {
        if (stored.length) return false
        stored.push(claimed)
        return true
      })
      mockReadSettlement.mockImplementation(async () => stored[0])

      const answered = await Promise.all([request(), request()])

      expect(answered.map(({ status }) => status)).toEqual(['requested', 'requested'])
      expect(mockClaim).toHaveBeenCalledTimes(2)
      expect(asked).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        '404 when Paytrail does not know the settlement',
        () => refusal(404),
        { body: 'Settlement not found', status: 404 },
      ],
      [
        '429 with the wait',
        () => refusal(429, { 'Retry-After': '60' }),
        { body: { error: 'Too many requests to Paytrail', retryAfter: 60 }, status: 429 },
      ],
      ["Paytrail's own failure as it is", () => refusal(400), { name: 'Error', status: 400 }],
    ])('takes the request back and passes on %s', async (_name, answer, expected) => {
      answers[REPORT_URL] = answer

      await expect(request()).rejects.toMatchObject(expected)
      expect(mockRelease).toHaveBeenCalledExactlyOnceWith('club-1', '678', 'request-1')
      expect(JSON.stringify(loggedLines(errorSpy))).not.toContain('MAKSAJA')
    })

    it('has taken the request back by the time it answers the refusal', async () => {
      answers[REPORT_URL] = () => refusal(404)
      const steps: string[] = []
      mockRelease.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        steps.push('taken back')
      })

      await request().catch(() => steps.push('refused'))

      expect(steps).toEqual(['taken back', 'refused'])
    })

    it('answers the report as it stands when it came just before the request was stored', async () => {
      mockClaim.mockResolvedValue(false)
      mockReadSettlement.mockResolvedValueOnce(undefined).mockResolvedValueOnce(received)

      await expect(request()).resolves.toEqual({
        ...settlement,
        receivedAt: '2026-12-26T09:00:00.000Z',
        status: 'received',
      })
      expect(mockFetch).toHaveBeenCalledExactlyOnceWith(LIST_URL, expect.anything())
    })

    it('keeps the request when the answer to it cannot be read: Paytrail took it', async () => {
      answers[REPORT_URL] = () => new Response('')

      await expect(request()).resolves.toMatchObject({ status: 'requested' })
      expect(mockRelease).not.toHaveBeenCalled()
    })

    describe('again', () => {
      const requestAgain = () => requestSettlementReport('club-1', '678', 'api.example.com/dev', true)
      const receivedAt = '2026-12-26T09:00:00.000Z'

      it('asks for a new report beside the one received, and tells of both', async () => {
        mockReadSettlement.mockResolvedValue(received)

        await expect(requestAgain()).resolves.toEqual({
          ...settlement,
          receivedAt,
          requestedAt: '2026-12-26T10:00:00.000Z',
          status: 'received',
        })
        expect(mockClaim).toHaveBeenCalledExactlyOnceWith(
          { ...record(), requestedAt: '2026-12-26T10:00:00.000Z', requestId: 'request-1' },
          '2026-12-26T09:45:00.000Z',
          true
        )
        expect(mockFetch).toHaveBeenLastCalledWith(REPORT_URL, expect.anything())
      })

      it.each([
        ['a new one', { ...waiting, receivedAt }, 'received'],
        ['the first one', waiting, 'requested'],
      ])('does not call Paytrail while %s is waited for', async (_name, stored, status) => {
        mockReadSettlement.mockResolvedValue(stored)

        await expect(requestAgain()).resolves.toMatchObject({ requestedAt: waiting.requestedAt, status })
        expect(mockClaim).not.toHaveBeenCalled()
        expect(mockFetch).not.toHaveBeenCalled()
      })

      it('asks once more when the new one never came', async () => {
        mockReadSettlement.mockResolvedValue({ ...waiting, receivedAt, requestedAt: '2026-12-26T09:44:59.999Z' })

        await expect(requestAgain()).resolves.toMatchObject({ requestedAt: '2026-12-26T10:00:00.000Z' })
        expect(mockFetch).toHaveBeenCalledWith(REPORT_URL, expect.anything())
      })

      it('takes the request back on 429 and answers the wait', async () => {
        mockReadSettlement.mockResolvedValue(received)
        answers[REPORT_URL] = () => refusal(429, { 'Retry-After': '60' })

        await expect(requestAgain()).rejects.toMatchObject({
          body: { error: 'Too many requests to Paytrail', retryAfter: 60 },
          status: 429,
        })
        expect(mockRelease).toHaveBeenCalledExactlyOnceWith('club-1', '678', 'request-1')
      })
    })
  })

  describe('getSettlementReport', () => {
    const warnSpy = vi.spyOn(console, 'warn')

    const payment = (overrides: Partial<JsonPaymentTransaction> = {}): JsonPaymentTransaction => ({
      amount: 4500,
      bankReference: '12344',
      createdAt: '2026-11-10T10:00:00.000Z',
      items: [{ amount: 4500, stamp: 'line-1' }],
      payerName: 'Maija Maksaja',
      provider: 'nordea',
      reference: 'event-1:reg-1',
      stamp: 'stamp-1',
      status: 'ok',
      statusAt: '2026-11-10T10:01:00.000Z',
      transactionId: 'payment-1',
      type: 'payment',
      ...overrides,
    })
    const refund: JsonRefundTransaction = {
      ...payment(),
      amount: 4000,
      bankReference: undefined,
      handlingCost: 500,
      statusAt: '2026-11-20T10:01:00.000Z',
      transactionId: 'refund-1',
      type: 'refund',
      user: 'Sirpa Sihteeri',
    }
    const nothing = { amount: 0, count: 0, fee: 0 }
    const receivedReport = (overrides: Partial<JsonSettlementRecord> = {}) => ({
      ...received,
      depositObstacles: [],
      transactions: [
        { amount: -4000, fee: 35, transactionId: 'refund-1' },
        { amount: 4500, fee: 14.4, transactionId: 'payment-1' },
      ],
      unknownTransactions: { amount: -1000, count: 1, fee: 14.4 },
      ...overrides,
    })

    const store = (...stored: JsonTransaction[]) => {
      mockReadTransactions.mockImplementation(async (ids: string[]) =>
        stored.filter(({ transactionId }) => ids.includes(transactionId))
      )
      mockReadTransactionsByReference.mockImplementation(async (reference: string) =>
        stored.filter((transaction) => transaction.reference === reference)
      )
    }

    beforeEach(() => {
      for (const mock of [mockReadEvent, mockReadRegistration]) mock.mockReset()
      warnSpy.mockReset().mockImplementation(() => {})
      store(refund, payment())
      mockReadSettlement.mockResolvedValue(receivedReport())
      mockReadEvent.mockImplementation(async (id: string) =>
        id === 'event-gone'
          ? undefined
          : asJsonConfirmedEvent({
              id,
              name: 'Kevätkoe',
              organizer: { id: id === 'event-moved' ? 'club-2' : 'club-1' },
            })
      )
      mockReadRegistration.mockImplementation(async (eventId: string, id: string) =>
        asJsonRegistration({ dog: { name: 'Rekku' }, eventId, id })
      )
    })

    it('lists our payments and refunds in the order they settled, with the fees and the unknown sums', async () => {
      const answered = await getSettlementReport('club-1', '678')

      expect(answered).toEqual({
        ...settlement,
        organizerId: 'club-1',
        receivedAt: '2026-12-26T09:00:00.000Z',
        report: {
          depositObstacles: [],
          rows: [
            expect.objectContaining({ amount: 4500, dogName: 'Rekku', fee: 14.4, transactionId: 'payment-1' }),
            expect.objectContaining({
              amount: -4000,
              bankReference: '12344',
              fee: 35,
              handlingCost: 500,
              paymentTransactionId: 'payment-1',
              transactionId: 'refund-1',
            }),
          ],
          unknown: { amount: -1000, count: 1, fee: 14.4 },
          unlisted: nothing,
        },
        status: 'received',
      })
      expect(answered.report?.rows.map(({ reportedAmount }) => reportedAmount)).toEqual([undefined, undefined])
      expect(mockReadSettlement).toHaveBeenCalledWith('club-1', '678')
      expect(mockFetch).not.toHaveBeenCalled()
      expect(warnSpy).not.toHaveBeenCalled()
    })

    it("gives Paytrail's amount where it is not ours, with the obstacles", async () => {
      mockReadSettlement.mockResolvedValue(
        receivedReport({
          depositObstacles: ['difference', 'amount'],
          transactions: [{ transactionId: 'refund-1' }, { amount: 4400, fee: 14.4, transactionId: 'payment-1' }],
        })
      )

      const { report } = await getSettlementReport('club-1', '678')

      expect(report?.depositObstacles).toEqual(['difference', 'amount'])
      expect(report?.rows.map(({ amount, reportedAmount }) => [amount, reportedAmount])).toEqual([
        [4500, 4400],
        [-4000, null],
      ])
    })

    it('keeps the row of an event that has moved to another club', async () => {
      store(
        payment({
          reference: 'event-moved:reg-1',
          reportedPayerName: 'MAKSAJA MATTI',
          settlement: { organizerId: 'club-1', settlementId: '678' },
        })
      )
      mockReadSettlement.mockResolvedValue(
        receivedReport({ transactions: [{ amount: 4500, fee: 14.4, transactionId: 'payment-1' }] })
      )

      const { report } = await getSettlementReport('club-1', '678')

      expect(report).toMatchObject({
        rows: [{ event: { id: 'event-moved' }, reportedPayerName: 'MAKSAJA MATTI' }],
        unlisted: nothing,
      })
    })

    it("gives the name the club's own settlement gave, and none that another club's did", async () => {
      const named = (organizerId: string) =>
        payment({ reportedPayerName: 'MAKSAJA MATTI', settlement: { organizerId, settlementId: '678' } })
      const namesOf = async () =>
        (await getSettlementReport('club-1', '678')).report?.rows.map(({ reportedPayerName }) => reportedPayerName)

      store(refund, named('club-1'))
      await expect(namesOf()).resolves.toEqual(['MAKSAJA MATTI', 'MAKSAJA MATTI'])

      store(refund, named('club-2'))
      await expect(namesOf()).resolves.toEqual([undefined, undefined])
    })

    it('counts what cannot be a row, with its amount and fee, and logs the ids and no names', async () => {
      store(
        payment(),
        payment({ reference: 'event-gone:reg-7', transactionId: 'payment-gone' }),
        payment({ status: 'fail', transactionId: 'payment-failed' }),
        payment({ statusAt: undefined, transactionId: 'payment-untimed' })
      )
      mockReadSettlement.mockResolvedValue(
        receivedReport({
          transactions: [
            { amount: 4500, fee: 14.4, transactionId: 'payment-1' },
            { amount: 1000, fee: 0.1, transactionId: 'payment-gone' },
            { amount: 200, fee: 0.2, transactionId: 'payment-failed' },
            { amount: 30, fee: 1, transactionId: 'payment-untimed' },
            { amount: -4, transactionId: 'refund-not-stored' },
          ],
        })
      )

      const { report } = await getSettlementReport('club-1', '678')

      expect(report?.rows.map(({ transactionId }) => transactionId)).toEqual(['payment-1'])
      expect(report?.unlisted).toEqual({ amount: 1226, count: 4, fee: 1.3 })
      const ids = { organizerId: 'club-1', settlementId: '678' }
      expect(loggedLines(warnSpy)).toEqual([
        expect.objectContaining({
          ...ids,
          message: 'payment report left out transactions whose event is missing',
          transactions: [{ eventId: 'event-gone', transactionId: 'payment-gone' }],
        }),
        expect.objectContaining({
          ...ids,
          message: 'settlement report left out transactions that are not settled in our books',
          transactions: [
            { transactionId: 'payment-failed' },
            { transactionId: 'payment-untimed' },
            { transactionId: 'refund-not-stored' },
          ],
        }),
      ])
      expect(JSON.stringify(loggedLines(warnSpy))).not.toContain('Maija')
    })

    it('lists a payment whose entry is gone as a row that says so', async () => {
      mockReadRegistration.mockResolvedValue(undefined)

      const { report } = await getSettlementReport('club-1', '678')

      expect(report).toMatchObject({
        rows: [{ registrationMissing: true }, { registrationMissing: true }],
        unlisted: nothing,
      })
      expect(loggedLines(warnSpy)).toHaveLength(1)
    })

    it('answers the report received while a new one is waited for, and never the id of the request', async () => {
      const { requestedAt, requestId } = waiting
      mockReadSettlement.mockResolvedValue(receivedReport({ requestedAt, requestId }))

      const answered = await getSettlementReport('club-1', '678')

      expect(answered).toMatchObject({
        receivedAt: '2026-12-26T09:00:00.000Z',
        report: { rows: [{ transactionId: 'payment-1' }, { transactionId: 'refund-1' }] },
        requestedAt,
        status: 'received',
      })
      expect(JSON.stringify(answered)).not.toContain('request-of-another')
    })

    it.each([
      ['waited for', waiting, { requestedAt: waiting.requestedAt, status: 'requested' }],
      ['that never came', { ...waiting, requestedAt: '2026-12-26T09:44:59.999Z' }, { status: 'new' }],
      ['whose request was taken back', record(), { status: 'new' }],
    ])('answers only the state of a report %s', async (_name, stored, expected) => {
      mockReadSettlement.mockResolvedValue(stored)

      await expect(getSettlementReport('club-1', '678')).resolves.toEqual({
        ...settlement,
        organizerId: 'club-1',
        ...expected,
      })
    })

    it('answers 404 to a settlement whose report the club has not asked for', async () => {
      mockReadSettlement.mockResolvedValue(undefined)

      await expect(getSettlementReport('club-1', '678')).rejects.toMatchObject({ status: 404 })
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('fails rather than answer sums of a report that is not whole', async () => {
      mockReadSettlement.mockResolvedValue(receivedReport({ unknownTransactions: undefined }))

      await expect(getSettlementReport('club-1', '678')).rejects.toThrow("The report of settlement '678' is not whole")
    })
  })
})
