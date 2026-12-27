import { vi } from 'vitest'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { httpError } from '../lib/lambda'
import { constructAPIGwEvent } from '../test-utils/helpers'

const mockAuthorizeWithMemberOf = vi.fn()
const mockGetSettlementReport = vi.fn()

vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))
vi.doMock('../lib/payments/settlement', () => ({ getSettlementReport: mockGetSettlementReport }))

const { default: getSettlementReportLambda } = await import('./handler')

const settlement = {
  createdAt: '2026-12-01T03:00:00.000Z',
  organizerId: 'club-1',
  requestedAt: '2026-12-26T09:50:00.000Z',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: null,
  status: 'requested',
}

const request = (query: Record<string, string>) => ({
  ...constructAPIGwEvent({}, { method: 'GET', query }),
  pathParameters: { settlementId: '678' },
})

describe('getSettlementReportLambda (KOE-1527)', () => {
  beforeEach(() => {
    mockAuthorizeWithMemberOf.mockReset().mockResolvedValue({ memberOf: ['club-1'], user: { id: 'user-1' } })
    mockGetSettlementReport.mockReset().mockResolvedValue(settlement)
  })

  it.each([
    ['a member of the club', { memberOf: ['club-1'], user: { id: 'user-1' } }],
    ['an admin who is a member of no club', { memberOf: [], user: { admin: true, id: 'user-1' } }],
  ])('answers the settlement to %s', async (_name, caller) => {
    mockAuthorizeWithMemberOf.mockResolvedValue(caller)

    const result = await getSettlementReportLambda(request({ organizerId: 'club-1' }))

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).toEqual(settlement)
    expect(mockGetSettlementReport).toHaveBeenCalledWith('club-1', '678')
  })

  it.each([
    [403, 'another club', { organizerId: 'club-2' }],
    [400, 'no club', {}],
  ])('answers %i to %s, before reading anything', async (statusCode, _name, asked) => {
    await expect(getSettlementReportLambda(request(asked))).resolves.toMatchObject({ statusCode })
    expect(mockGetSettlementReport).not.toHaveBeenCalled()
  })

  it('answers 401 to a caller the authorization refuses', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expect(getSettlementReportLambda(request({ organizerId: 'club-1' }))).resolves.toMatchObject({
      statusCode: 401,
    })
    expect(mockGetSettlementReport).not.toHaveBeenCalled()
  })

  it('answers 404 to a settlement the club does not have, and 500 to a failed read', async () => {
    mockGetSettlementReport.mockRejectedValueOnce(httpError(404, 'Settlement not found'))
    await expect(getSettlementReportLambda(request({ organizerId: 'club-1' }))).resolves.toMatchObject({
      statusCode: 404,
    })

    expectConsoleOutput(/read failed/)
    mockGetSettlementReport.mockRejectedValueOnce(new Error('read failed'))
    await expect(getSettlementReportLambda(request({ organizerId: 'club-1' }))).resolves.toMatchObject({
      statusCode: 500,
    })
  })
})
