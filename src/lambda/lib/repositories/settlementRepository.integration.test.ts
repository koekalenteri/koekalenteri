import { uniqueId } from '../../test-utils/integration'
import CustomDynamoClient from '../../utils/CustomDynamoClient'
import {
  claimSettlementRequest,
  readSettlement,
  readSettlements,
  receiveSettlement,
  releaseSettlementRequest,
} from './settlementRepository'

describe('settlement requests against DynamoDB-local (KOE-1527)', () => {
  const client = new CustomDynamoClient('SettlementTable')
  const staleBefore = '2026-12-26T09:45:00.000Z'

  const requestOf = (organizerId: string, overrides: { requestedAt?: string; settlementId?: string } = {}) => ({
    createdAt: '2026-12-01T03:00:00.000Z',
    merchantId: '695874',
    organizerId,
    requestedAt: '2026-12-26T10:00:00.000Z',
    requestId: uniqueId('request'),
    settledAt: '2026-12-02',
    settlementId: '678',
    settlementReference: null,
    ...overrides,
  })

  it('stores one of two requests made at once', async () => {
    const organizerId = uniqueId('club')
    const requests = [requestOf(organizerId), requestOf(organizerId)]

    const claimed = await Promise.all(requests.map((request) => claimSettlementRequest(request, staleBefore)))

    expect(claimed.toSorted()).toEqual([false, true])
    await expect(readSettlement(organizerId, '678')).resolves.toEqual(requests[claimed.indexOf(true)])
  })

  it('stores a request over one that has run out, and not over one that has not', async () => {
    const organizerId = uniqueId('club')
    const first = requestOf(organizerId, { requestedAt: staleBefore })
    const second = requestOf(organizerId)
    await claimSettlementRequest(first, staleBefore)

    await expect(claimSettlementRequest(second, staleBefore)).resolves.toBe(false)
    await expect(claimSettlementRequest(second, '2026-12-26T09:45:00.001Z')).resolves.toBe(true)
    await expect(readSettlement(organizerId, '678')).resolves.toEqual(second)
  })

  it('stores no request over a received report', async () => {
    const organizerId = uniqueId('club')
    const { requestedAt: _requestedAt, requestId: _requestId, ...settlement } = requestOf(organizerId)
    const received = { ...settlement, receivedAt: '2026-12-26T10:01:00.000Z' }
    await client.write(received)

    await expect(claimSettlementRequest(requestOf(organizerId), staleBefore)).resolves.toBe(false)
    await expect(readSettlement(organizerId, '678')).resolves.toEqual(received)
  })

  it("releases its own request and leaves another's", async () => {
    const organizerId = uniqueId('club')
    const request = requestOf(organizerId)
    await claimSettlementRequest(request, staleBefore)

    await releaseSettlementRequest(organizerId, '678', 'another request')
    await expect(readSettlement(organizerId, '678')).resolves.toEqual(request)

    await releaseSettlementRequest(organizerId, '678', request.requestId)
    await expect(claimSettlementRequest(requestOf(organizerId), staleBefore)).resolves.toBe(true)
  })

  it('releases nothing, and creates no row, where there is no request', async () => {
    const organizerId = uniqueId('club')

    await releaseSettlementRequest(organizerId, '678', 'request')

    await expect(readSettlement(organizerId, '678')).resolves.toBeUndefined()
  })

  const report = {
    depositObstacles: [],
    receivedAt: '2026-12-26T10:01:00.000Z',
    transactions: [{ amount: 4500, fee: 14.4, transactionId: 'payment-1' }, { transactionId: 'payment-2' }],
    unknownTransactions: { amount: -1000, count: 1, fee: 14.4 },
  }

  it('receives a report once, and takes its request with it (KOE-1527)', async () => {
    const organizerId = uniqueId('club')
    const request = requestOf(organizerId)
    await claimSettlementRequest(request, staleBefore)

    const received = await Promise.all(
      [report, report].map((each) => receiveSettlement(organizerId, '678', request.requestId, each))
    )

    expect(received.toSorted()).toEqual([false, true])
    const { requestedAt: _requestedAt, requestId: _requestId, ...settlement } = request
    await expect(readSettlement(organizerId, '678')).resolves.toEqual({ ...settlement, ...report })
  })

  describe('fetched again', () => {
    const storeReceived = async (organizerId: string) => {
      const first = requestOf(organizerId)
      await claimSettlementRequest(first, staleBefore)
      await receiveSettlement(organizerId, '678', first.requestId, { ...report, depositObstacles: ['fee', 'repeated'] })
      return readSettlement(organizerId, '678')
    }

    it('keeps the report whole beside one new request, and after it is taken back', async () => {
      const organizerId = uniqueId('club')
      const received = await storeReceived(organizerId)
      const requests = [requestOf(organizerId), requestOf(organizerId)]

      const claimed = await Promise.all(requests.map((request) => claimSettlementRequest(request, staleBefore, true)))

      expect(claimed.toSorted()).toEqual([false, true])
      const { requestedAt, requestId } = requests[claimed.indexOf(true)]
      await expect(readSettlement(organizerId, '678')).resolves.toEqual({ ...received, requestedAt, requestId })

      await releaseSettlementRequest(organizerId, '678', requestId)
      await expect(readSettlement(organizerId, '678')).resolves.toEqual(received)
    })

    it('leaves nothing of the earlier report once the new one is stored', async () => {
      const organizerId = uniqueId('club')
      await storeReceived(organizerId)
      const again = requestOf(organizerId)
      await claimSettlementRequest(again, staleBefore, true)
      const replacing = {
        depositObstacles: [],
        receivedAt: '2026-12-26T11:00:00.000Z',
        transactions: [{ transactionId: 'payment-3' }],
        unknownTransactions: { amount: 0, count: 0, fee: 0 },
      }

      await expect(receiveSettlement(organizerId, '678', again.requestId, replacing)).resolves.toBe(true)

      const { requestedAt: _requestedAt, requestId: _requestId, ...settlement } = again
      await expect(readSettlement(organizerId, '678')).resolves.toEqual({ ...settlement, ...replacing })
    })
  })

  it('receives no report for another request, and creates no row for one that is not there', async () => {
    const organizerId = uniqueId('club')
    const request = requestOf(organizerId)
    await claimSettlementRequest(request, staleBefore)

    await expect(receiveSettlement(organizerId, '678', 'another request', report)).resolves.toBe(false)
    await expect(readSettlement(organizerId, '678')).resolves.toEqual(request)

    await expect(receiveSettlement(organizerId, '679', 'request', report)).resolves.toBe(false)
    await expect(readSettlement(organizerId, '679')).resolves.toBeUndefined()
  })

  it("reads the club's settlements only", async () => {
    const organizerId = uniqueId('club')
    const own = [requestOf(organizerId), requestOf(organizerId, { settlementId: '679' })]
    await Promise.all(
      [...own, requestOf(uniqueId('club'))].map((request) => claimSettlementRequest(request, staleBefore))
    )

    await expect(readSettlements(organizerId)).resolves.toEqual(own)
  })
})
