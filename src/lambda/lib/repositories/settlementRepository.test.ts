import type { JsonSettlementRecord } from '../../../types'
import { vi } from 'vitest'
import { loggedLines } from '../../test-utils/logs'

const mockQuery = vi.fn()
const mockRead = vi.fn()
const mockUpdate = vi.fn()
const mockConstructor = vi.fn()

vi.doMock('../../config', () => ({ CONFIG: { settlementTable: 'settlement-table' } }))
vi.doMock('../../utils/CustomDynamoClient', () => ({
  default: class MockCustomDynamoClient {
    constructor(table: string) {
      mockConstructor(table)
    }
    query = (...args: unknown[]) => mockQuery(...args)
    read = (...args: unknown[]) => mockRead(...args)
    update = (...args: unknown[]) => mockUpdate(...args)
  },
}))

const { claimSettlementRequest, readSettlement, readSettlements, receiveSettlement, releaseSettlementRequest } =
  await import('./settlementRepository')

const request = {
  createdAt: '2026-12-01T03:00:00.000Z',
  merchantId: '695874',
  organizerId: 'club-1',
  requestedAt: '2026-12-26T10:00:00.000Z',
  requestId: 'request-1',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: null,
} satisfies JsonSettlementRecord

const report = {
  depositObstacles: [],
  receivedAt: '2026-12-26T10:01:00.000Z',
  transactions: [{ amount: 4500, fee: 55, transactionId: 'payment-1' }],
  unknownTransactions: { amount: 0, count: 0, fee: 0 },
} satisfies Partial<JsonSettlementRecord>

const key = { organizerId: 'club-1', settlementId: '678' }
const conditionFailure = Object.assign(new Error('refused'), {
  $metadata: {},
  name: 'ConditionalCheckFailedException',
})

describe('settlementRepository', () => {
  const errorSpy = vi.spyOn(console, 'error')

  beforeEach(() => {
    mockQuery.mockReset()
    mockRead.mockReset()
    mockUpdate.mockReset().mockResolvedValue({})
    errorSpy.mockReset().mockImplementation(() => {})
  })

  it('opens its client on the settlement table', () => {
    expect(mockConstructor).toHaveBeenCalledExactlyOnceWith('settlement-table')
  })

  it("readSettlements reads the club's settlements", async () => {
    mockQuery.mockResolvedValueOnce([request])

    await expect(readSettlements('club-1')).resolves.toEqual([request])
    expect(mockQuery).toHaveBeenCalledWith({
      key: 'organizerId = :organizerId',
      values: { ':organizerId': 'club-1' },
    })
  })

  it('readSettlements answers an empty list for a club that has asked for none', async () => {
    mockQuery.mockResolvedValueOnce(undefined)

    await expect(readSettlements('club-1')).resolves.toEqual([])
  })

  it('readSettlement reads the settlement as last written', async () => {
    mockRead.mockResolvedValueOnce(request)

    await expect(readSettlement('club-1', '678')).resolves.toEqual(request)
    expect(mockRead).toHaveBeenCalledWith(key, true)
  })

  it('claimSettlementRequest stores the request where no live or received one is', async () => {
    await expect(claimSettlementRequest(request, '2026-12-26T09:45:00.000Z')).resolves.toBe(true)

    const { organizerId, settlementId, ...set } = request
    expect(mockUpdate).toHaveBeenCalledWith({ organizerId, settlementId }, { set }, undefined, {
      expression:
        'attribute_not_exists(receivedAt) AND (attribute_not_exists(requestId) OR requestedAt < :staleBefore)',
      values: { ':staleBefore': '2026-12-26T09:45:00.000Z' },
    })
  })

  it('claimSettlementRequest stores a request made again beside a received report, unless one is live', async () => {
    await expect(claimSettlementRequest(request, '2026-12-26T09:45:00.000Z', true)).resolves.toBe(true)

    const { organizerId, settlementId, ...set } = request
    expect(mockUpdate).toHaveBeenCalledWith({ organizerId, settlementId }, { set }, undefined, {
      expression: '(attribute_not_exists(requestId) OR requestedAt < :staleBefore)',
      values: { ':staleBefore': '2026-12-26T09:45:00.000Z' },
    })
  })

  it('claimSettlementRequest answers false when the condition fails, and passes another failure on', async () => {
    mockUpdate.mockRejectedValueOnce(conditionFailure)
    await expect(claimSettlementRequest(request, '')).resolves.toBe(false)

    mockUpdate.mockRejectedValueOnce(new Error('write failed'))
    await expect(claimSettlementRequest(request, '')).rejects.toThrow('write failed')
  })

  it('receiveSettlement stores the report and removes its request, on condition that it is still the same', async () => {
    await expect(receiveSettlement('club-1', '678', 'request-1', report)).resolves.toBe(true)

    expect(mockUpdate).toHaveBeenCalledWith(key, { remove: ['requestId', 'requestedAt'], set: report }, undefined, {
      expression: 'requestId = :requestId',
      values: { ':requestId': 'request-1' },
    })
  })

  it('receiveSettlement answers false when the condition fails, and passes another failure on', async () => {
    mockUpdate.mockRejectedValueOnce(conditionFailure)
    await expect(receiveSettlement('club-1', '678', 'request-1', report)).resolves.toBe(false)

    mockUpdate.mockRejectedValueOnce(new Error('write failed'))
    await expect(receiveSettlement('club-1', '678', 'request-1', report)).rejects.toThrow('write failed')
  })

  it('releaseSettlementRequest removes the request on condition that it is still the same', async () => {
    await releaseSettlementRequest('club-1', '678', 'request-1')

    expect(mockUpdate).toHaveBeenCalledWith(key, { remove: ['requestId', 'requestedAt'] }, undefined, {
      expression: 'requestId = :requestId',
      values: { ':requestId': 'request-1' },
    })
  })

  it("releaseSettlementRequest leaves another's request without a word", async () => {
    mockUpdate.mockRejectedValueOnce(conditionFailure)

    await expect(releaseSettlementRequest('club-1', '678', 'request-1')).resolves.toBeUndefined()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('releaseSettlementRequest logs a failure, without the id that lets a report in', async () => {
    mockUpdate.mockRejectedValueOnce(new Error('write failed'))

    await expect(releaseSettlementRequest('club-1', '678', 'request-1')).resolves.toBeUndefined()
    expect(loggedLines(errorSpy)).toEqual([
      expect.objectContaining({ message: 'failed to release settlement request', ...key }),
    ])
    expect(JSON.stringify(loggedLines(errorSpy))).not.toContain('request-1')
  })
})
