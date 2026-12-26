import type { JsonSettlementRecord } from '../../types'
import { vi } from 'vitest'
import { loggedLines } from '../test-utils/logs'

vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00.000Z'), toFake: ['Date'] })

const mockReadOrganizer = vi.fn()
const mockReadSettlement = vi.fn()
const mockReadSettlements = vi.fn()
const mockClaim = vi.fn()
const mockRelease = vi.fn()

vi.doMock('nanoid', () => ({ nanoid: () => 'request-1' }))
vi.doMock('./secrets', () => ({
  getPaytrailConfig: async () => ({ PAYTRAIL_MERCHANT_ID: '375917', PAYTRAIL_SECRET: 'SAIPPUAKAUPPIAS' }),
}))
vi.doMock('./repositories/organizerRepository', () => ({ readOrganizer: mockReadOrganizer }))
vi.doMock('./repositories/settlementRepository', () => ({
  claimSettlementRequest: mockClaim,
  readSettlement: mockReadSettlement,
  readSettlements: mockReadSettlements,
  releaseSettlementRequest: mockRelease,
}))

const { listSettlements, requestSettlementReport } = await import('./settlement')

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
        '2026-12-26T09:45:00.000Z'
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
  })
})
