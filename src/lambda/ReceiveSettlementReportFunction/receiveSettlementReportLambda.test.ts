import type { JsonSettlementRecord, JsonTransaction, TransactionSettlement } from '../../types'
import { createHmac } from 'node:crypto'
import { vi } from 'vitest'
import paymentCreateResponse from '../../api/__mocks__/paymentCreate.response.json'
import { constructAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

vi.useFakeTimers({ now: new Date('2026-12-26T10:00:00.000Z'), toFake: ['Date'] })

const mockGetPaytrailConfig = vi.fn()
const mockReadSettlement = vi.fn()
const mockReceiveSettlement = vi.fn()
const mockReadTransactions = vi.fn()
const mockRecordTransactionSettlement = vi.fn()

vi.doMock('../lib/secrets', () => ({ getPaytrailConfig: mockGetPaytrailConfig }))
vi.doMock('../lib/repositories/organizerRepository', () => ({ readOrganizer: vi.fn() }))
vi.doMock('../lib/repositories/settlementRepository', () => ({
  claimSettlementRequest: vi.fn(),
  readSettlement: mockReadSettlement,
  readSettlements: vi.fn(),
  receiveSettlement: mockReceiveSettlement,
  releaseSettlementRequest: vi.fn(),
}))
vi.doMock('../lib/repositories/transactionRepository', () => ({
  readTransactions: mockReadTransactions,
  recordTransactionSettlement: mockRecordTransactionSettlement,
}))

const { default: receiveSettlementReportLambda } = await import('./handler')

// Paytrail's public Shop-in-Shop test account, which signed the parameters of paymentCreate.response.json.
const ACCOUNT = '695861'
const SECRET = 'MONISAIPPUAKAUPPIAS'

const signedHeaders = (body: string) => {
  const payload = `checkout-account:${ACCOUNT}\ncheckout-algorithm:sha256\ncheckout-method:POST\n${body}`
  return {
    'checkout-account': ACCOUNT,
    'checkout-algorithm': 'sha256',
    'checkout-method': 'POST',
    signature: createHmac('sha256', SECRET).update(payload).digest('hex'),
  }
}

const post = (
  rawBody: string,
  path: Record<string, string> = {},
  headers: Record<string, string> = signedHeaders(rawBody)
) =>
  receiveSettlementReportLambda(
    constructAPIGwEvent('', {
      headers,
      method: 'POST',
      pathParameters: { organizerId: 'club-1', requestId: 'request-1', settlementId: '678', ...path },
      rawBody,
    })
  )

const row = (overrides: Record<string, unknown> = {}) => ({
  amount: 45,
  originalTradeReference: null,
  payerName: 'MAKSAJA MATTI',
  paymentMethodCommission: 0.9,
  paymentMethodFee: 0.55,
  refunditems: [],
  settlementId: 678,
  shopInShopCommission: 0,
  transactionId: 'payment-1',
  ...overrides,
})
const refundRow = row({ amount: -40, originalTradeReference: 'payment-1', transactionId: 'refund-1' })
const unknownRow = row({ amount: 12.5, payerName: 'TUNTEMATON TIINA', transactionId: 'panel-1' })
const validBody = JSON.stringify([row(), refundRow, unknownRow])

const waiting: JsonSettlementRecord = {
  createdAt: '2026-12-01T03:00:00.000Z',
  merchantId: '695874',
  organizerId: 'club-1',
  // Over the 15 minutes a request is waited for before it can be made again.
  requestedAt: '2026-12-26T08:00:00.000Z',
  requestId: 'request-1',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: '45667372',
}
const { requestedAt: _requestedAt, requestId: _requestId, ...settlement } = waiting

const transaction = (type: JsonTransaction['type'], transactionId: string, amount: number): JsonTransaction => ({
  amount,
  createdAt: '2026-11-10T10:00:00.000Z',
  payerName: 'Maija Maksaja',
  reference: 'event-1:registration-1',
  stamp: `stamp-${transactionId}`,
  status: 'ok',
  transactionId,
  type,
})
const payment = transaction('payment', 'payment-1', 4500)
const refund = transaction('refund', 'refund-1', 4000)

/** What the settlement has of ours after `validBody`. */
const reported = [
  { amount: 4500, fee: 145, transactionId: 'payment-1' },
  { amount: -4000, fee: 145, transactionId: 'refund-1' },
]
const settled = { organizerId: 'club-1', settlementId: '678' }

describe('receiveSettlementReportLambda (KOE-1527)', () => {
  const spies = {
    debug: vi.spyOn(console, 'debug'),
    error: vi.spyOn(console, 'error'),
    info: vi.spyOn(console, 'info'),
    warn: vi.spyOn(console, 'warn'),
  }
  const logged = () => Object.values(spies).flatMap(loggedLines)

  /** The rows of the two tables, which the repositories' fakes keep as the real conditions would. */
  let settlements: Map<string, JsonSettlementRecord>
  let transactions: Map<string, JsonTransaction>
  const tablesNow = () => ({ settlements: structuredClone(settlements), transactions: structuredClone(transactions) })

  beforeEach(() => {
    for (const spy of Object.values(spies)) spy.mockReset().mockImplementation(() => {})
    settlements = new Map([['club-1/678', waiting]])
    transactions = new Map([payment, refund].map((stored) => [stored.transactionId, stored]))

    mockGetPaytrailConfig.mockReset().mockResolvedValue({ PAYTRAIL_MERCHANT_ID: ACCOUNT, PAYTRAIL_SECRET: SECRET })
    mockReadSettlement
      .mockReset()
      .mockImplementation(async (organizerId: string, settlementId: string) =>
        settlements.get(`${organizerId}/${settlementId}`)
      )
    mockReceiveSettlement
      .mockReset()
      .mockImplementation(
        async (organizerId: string, settlementId: string, requestId: string, report: Partial<JsonSettlementRecord>) => {
          const key = `${organizerId}/${settlementId}`
          const stored = settlements.get(key)
          if (stored?.requestId !== requestId) return false
          const { requestedAt: _at, requestId: _id, ...rest } = stored
          settlements.set(key, { ...rest, ...report })
          return true
        }
      )
    mockReadTransactions
      .mockReset()
      .mockImplementation(async (ids: string[]) => ids.flatMap((id) => transactions.get(id) ?? []))
    mockRecordTransactionSettlement
      .mockReset()
      .mockImplementation(async (id: string, recorded: TransactionSettlement, reportedPayerName?: string) => {
        const stored = transactions.get(id)
        if (!stored) throw new Error('no such transaction')
        if (stored.settlement && stored.settlement.settlementId !== recorded.settlementId) {
          throw new Error('in another settlement')
        }
        transactions.set(id, {
          ...stored,
          settlement: recorded,
          ...(reportedPayerName ? { reportedPayerName } : {}),
        })
      })
  })

  afterAll(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('stores a report on its transactions and its settlement, also when it comes late', async () => {
    const result = await post(validBody)

    expect(result.statusCode).toBe(200)
    expect(transactions.get('payment-1')).toEqual({
      ...payment,
      reportedPayerName: 'MAKSAJA MATTI',
      settlement: settled,
    })
    expect(transactions.get('refund-1')).toEqual({ ...refund, settlement: settled })
    expect(settlements.get('club-1/678')).toEqual({
      ...settlement,
      depositObstacles: [],
      receivedAt: '2026-12-26T10:00:00.000Z',
      transactions: reported,
      unknownTransactions: { amount: 1250, count: 1, fee: 145 },
    })
  })

  describe('when a payment was in another settlement first', () => {
    const inOther = {
      ...payment,
      reportedPayerName: 'ENSIMMÄINEN',
      settlement: { organizerId: 'club-1', settlementId: '677' },
    }

    it('leaves the payment there, and keeps the numbers of this one with the obstacle', async () => {
      transactions.set('payment-1', inOther)

      await expect(post(validBody)).resolves.toMatchObject({ statusCode: 200 })

      expect(transactions.get('payment-1')).toEqual(inOther)
      expect(settlements.get('club-1/678')).toMatchObject({
        depositObstacles: ['otherSettlement'],
        transactions: reported,
        unknownTransactions: { count: 1 },
      })
    })

    it('stays open when the other one takes the payment on the way, and a repeat finds it there', async () => {
      mockReadTransactions.mockImplementationOnce(async () => {
        transactions.set('payment-1', inOther)
        return [payment, refund]
      })

      await expect(post(validBody)).resolves.toMatchObject({ statusCode: 500 })
      expect(transactions.get('payment-1')).toEqual(inOther)
      expect(settlements.get('club-1/678')).toEqual(waiting)

      await expect(post(validBody)).resolves.toMatchObject({ statusCode: 200 })
      expect(transactions.get('payment-1')).toEqual(inOther)
      expect(settlements.get('club-1/678')).toMatchObject({
        depositObstacles: ['otherSettlement'],
        transactions: reported,
      })
    })
  })

  it('writes the settlement last', async () => {
    await post(validBody)

    expect(mockRecordTransactionSettlement).toHaveBeenCalledTimes(2)
    expect(mockRecordTransactionSettlement).toHaveBeenCalledBefore(mockReceiveSettlement)
  })

  it('names no one in the log, the answer or the settlement, nor the request', async () => {
    const result = await post(validBody)

    const told = JSON.stringify([logged(), result, [...settlements.values()]])
    expect(told).not.toMatch(/MATTI|TIINA|panel-1|request-1/)
    expect(logged()).toContainEqual(
      expect.objectContaining({
        message: 'settlement report received',
        settlementId: '678',
        transactions: 2,
        unknownTransactions: 1,
      })
    )
  })

  it('keeps the payer name a transaction has when the report gives none', async () => {
    transactions.set('payment-1', { ...payment, reportedPayerName: 'MAKSAJA MATTI' })

    await post(JSON.stringify([row({ payerName: '' })]))

    expect(transactions.get('payment-1')).toMatchObject({
      reportedPayerName: 'MAKSAJA MATTI',
      settlement: { settlementId: '678' },
    })
  })

  it('receives a report without rows, and tells that the deposit cannot be computed from it', async () => {
    await expect(post('[]')).resolves.toMatchObject({ statusCode: 200 })

    expect(mockReadTransactions).toHaveBeenCalledWith([])
    expect(settlements.get('club-1/678')).toEqual({
      ...settlement,
      depositObstacles: ['empty'],
      receivedAt: '2026-12-26T10:00:00.000Z',
      transactions: [],
      unknownTransactions: { amount: 0, count: 0, fee: 0 },
    })
  })

  it('stores why the deposit cannot be computed, and reads a repeated id once', async () => {
    await post(JSON.stringify([row({ amount: 44 }), row({ amount: 44, refunditems: [{ amount: -4 }] })]))

    // DynamoDB refuses a batch that names a key twice.
    expect(mockReadTransactions).toHaveBeenCalledWith(['payment-1'])
    expect(settlements.get('club-1/678')?.depositObstacles).toEqual(['difference', 'refundItems', 'repeated'])
    expect(settlements.get('club-1/678')?.transactions).toEqual([
      { amount: 4400, fee: 145, transactionId: 'payment-1' },
    ])
  })

  it('replaces the whole of an earlier report with one fetched again', async () => {
    await post(JSON.stringify([row({ amount: 44 }), row({ amount: 44 }), refundRow, unknownRow]))
    const received = settlements.get('club-1/678')
    expect(received?.depositObstacles).toEqual(['difference', 'repeated'])
    settlements.set('club-1/678', { ...settlement, ...received, requestId: 'request-2' })
    vi.setSystemTime('2026-12-26T11:00:00.000Z')
    onTestFinished(() => {
      vi.setSystemTime('2026-12-26T10:00:00.000Z')
    })

    await expect(post(JSON.stringify([row()]), { requestId: 'request-2' })).resolves.toMatchObject({ statusCode: 200 })

    expect(settlements.get('club-1/678')).toEqual({
      ...settlement,
      depositObstacles: [],
      receivedAt: '2026-12-26T11:00:00.000Z',
      transactions: [reported[0]],
      unknownTransactions: { amount: 0, count: 0, fee: 0 },
    })
  })

  describe('refuses without writing anything', () => {
    it.each([
      ['a signature that is not right', { ...signedHeaders(validBody), signature: signedHeaders('[]').signature }],
      ['no signature', {}],
    ])('%s, before reading anything', async (_name, headers) => {
      const stored = tablesNow()

      await expect(post(validBody, {}, headers)).resolves.toMatchObject({ statusCode: 500 })

      expect(mockReadSettlement).not.toHaveBeenCalled()
      expect({ settlements, transactions }).toEqual(stored)
      expect(loggedLines(spies.error)).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ message: 'Verifying settlement report signature failed' }),
        }),
      ])
      expect(JSON.stringify(logged())).not.toContain('MATTI')
    })

    it.each([
      ['an object', JSON.stringify(row())],
      ['a list of something else than rows', JSON.stringify(['MAKSAJA MATTI'])],
      ['text that is no JSON', 'MAKSAJA MATTI'],
      ['nothing', ''],
    ])('%s, signed', async (_name, body) => {
      const stored = tablesNow()

      await expect(post(body)).resolves.toMatchObject({ statusCode: 400 })

      expect({ settlements, transactions }).toEqual(stored)
      expect(JSON.stringify(logged())).not.toContain('MATTI')
    })

    // The payer's browser gets these with a signature of ours. Split into headers and a body it is right.
    // The other providers' parameters are signed by the bank or by another secret.
    it.each(['osuuspankki', 'collectorb2c', 'collectorb2b'])(
      "a payment's own signed parameters, of %s",
      async (provider) => {
        const parameters = paymentCreateResponse.providers.find(({ id }) => id === provider)?.parameters ?? []
        const stored = tablesNow()
        const isHeader = (name: string) =>
          ['checkout-account', 'checkout-algorithm', 'checkout-method', 'signature'].includes(name)
        const body = parameters
          .filter(({ name }) => name.startsWith('checkout-') && !isHeader(name))
          .map(({ name, value }) => `${name}:${value}\n`)
          .sort((a, b) => a.localeCompare(b))
          .join('')
        const headers = Object.fromEntries(
          parameters.filter(({ name }) => isHeader(name)).map(({ name, value }) => [name, value])
        )

        const result = await post(body, {}, headers)

        // 400 and not 500: the signature was accepted.
        expect(result.statusCode).toBe(400)
        expect({ settlements, transactions }).toEqual(stored)
        expect(JSON.stringify(logged())).not.toContain('checkout-')
      }
    )

    it.each([
      ['another request id', {}, { requestId: 'request-2' }],
      ['a settlement that was never asked for', {}, { settlementId: '679' }],
      ['another club', {}, { organizerId: 'club-2' }],
      ['a request a newer one has replaced', { requestId: 'request-2' }, {}],
      ['a request that was taken back', { requestedAt: undefined, requestId: undefined }, {}],
      ['a report already received', { receivedAt: '2026-12-26T09:00:00.000Z', requestId: undefined }, {}],
    ])('%s, with one answer', async (_name, overrides, path) => {
      settlements.set('club-1/678', { ...waiting, ...overrides })
      const stored = tablesNow()

      const result = await post('[]', path)

      expect(result).toMatchObject({ body: '"No such request"', statusCode: 404 })
      expect({ settlements, transactions }).toEqual(stored)
      expect(mockRecordTransactionSettlement).not.toHaveBeenCalled()
      expect(mockReceiveSettlement).not.toHaveBeenCalled()
    })

    it('a report with a row of another settlement, all of it', async () => {
      const stored = tablesNow()

      await expect(post(JSON.stringify([row(), row({ settlementId: 679 })]))).resolves.toMatchObject({
        statusCode: 400,
      })

      expect({ settlements, transactions }).toEqual(stored)
    })
  })

  // Told apart, the answer would say whether the request is there.
  it('answers a wrong request id the same way when the rows are of another settlement too', async () => {
    const result = await post(JSON.stringify([row({ settlementId: 679 })]), { requestId: 'request-2' })

    expect(result).toMatchObject({ body: '"No such request"', statusCode: 404 })
  })

  it('takes a request once: the same callback again changes nothing', async () => {
    await post(validBody)
    const stored = tablesNow()

    await expect(post(validBody)).resolves.toMatchObject({ body: '"No such request"', statusCode: 404 })

    expect({ settlements, transactions }).toEqual(stored)
  })

  it('leaves a request that replaces its own on the way', async () => {
    const replaced = { ...waiting, requestId: 'request-2' }
    mockReadTransactions.mockImplementationOnce(async () => {
      settlements.set('club-1/678', replaced)
      return [payment]
    })

    await expect(post(validBody)).resolves.toMatchObject({ body: '"No such request"', statusCode: 404 })

    expect(settlements.get('club-1/678')).toEqual(replaced)
  })

  it.each([
    ['a transaction', mockRecordTransactionSettlement],
    ['the settlement', mockReceiveSettlement],
  ])(
    'keeps the request open when the write of %s fails, and the same callback then stores all',
    async (_name, write) => {
      write.mockRejectedValueOnce(new Error('write failed'))

      await expect(post(validBody)).resolves.toMatchObject({ statusCode: 500 })
      expect(settlements.get('club-1/678')).toEqual(waiting)

      await expect(post(validBody)).resolves.toMatchObject({ statusCode: 200 })
      expect(transactions.get('payment-1')).toMatchObject({ reportedPayerName: 'MAKSAJA MATTI', settlement: settled })
      expect(transactions.get('refund-1')).toMatchObject({ settlement: settled })
      expect(settlements.get('club-1/678')).toMatchObject({ transactions: reported })
    }
  )
})
