import { vi } from 'vitest'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { httpError } from '../lib/lambda'
import { PaytrailError } from '../lib/payments/paytrail'
import { constructAPIGwEvent } from '../test-utils/helpers'

// The configuration reads the stage once, as it is imported; the address Paytrail posts to has to carry it.
vi.hoisted(() => vi.stubEnv('STAGE_NAME', 'dev'))

const mockAuthorizeWithMemberOf = vi.fn()
const mockRequestSettlementReport = vi.fn()

vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))
vi.doMock('../lib/payments/settlement', () => ({ requestSettlementReport: mockRequestSettlementReport }))

const { default: requestSettlementReportLambda } = await import('./handler')

const settlement = {
  createdAt: '2026-12-01T03:00:00.000Z',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: null,
  status: 'new',
}

const request = (body: object) => ({
  ...constructAPIGwEvent(body, { method: 'POST' }),
  headers: { Host: 'api.example.com' },
})

describe('requestSettlementReportLambda', () => {
  beforeEach(() => {
    mockAuthorizeWithMemberOf.mockReset().mockResolvedValue({ memberOf: ['club-1'], user: { id: 'user-1' } })
    mockRequestSettlementReport.mockReset().mockResolvedValue({ ...settlement, status: 'requested' })
  })

  it("asks for the settlement's report, to be posted to this API", async () => {
    const result = await requestSettlementReportLambda(request({ organizerId: 'club-1', settlementId: '678' }))

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ ...settlement, status: 'requested' })
    expect(mockRequestSettlementReport).toHaveBeenCalledWith('club-1', '678', 'api.example.com/dev', false)
  })

  it('asks for a new one when told to, and answers that the present one stays', async () => {
    const both = {
      ...settlement,
      receivedAt: '2026-12-26T09:00:00.000Z',
      requestedAt: '2026-12-26T10:00:00.000Z',
      status: 'received',
    }
    mockRequestSettlementReport.mockResolvedValue(both)

    const result = await requestSettlementReportLambda(
      request({ again: true, organizerId: 'club-1', settlementId: '678' })
    )

    expect(JSON.parse(result.body)).toEqual(both)
    expect(mockRequestSettlementReport).toHaveBeenCalledWith('club-1', '678', 'api.example.com/dev', true)
  })

  it.each([
    [403, 'another club', { organizerId: 'club-2', settlementId: '678' }],
    [400, 'no club', { settlementId: '678' }],
    [400, 'no settlement', { organizerId: 'club-1' }],
    [400, 'an unclear again', { again: 'yes', organizerId: 'club-1', settlementId: '678' }],
  ])('answers %i to %s, before reading or sending anything', async (statusCode, _name, asked) => {
    await expect(requestSettlementReportLambda(request(asked))).resolves.toMatchObject({ statusCode })
    expect(mockRequestSettlementReport).not.toHaveBeenCalled()
  })

  it('answers 401 to a caller the authorization refuses', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expect(
      requestSettlementReportLambda(request({ organizerId: 'club-1', settlementId: '678' }))
    ).resolves.toMatchObject({ statusCode: 401 })
    expect(mockRequestSettlementReport).not.toHaveBeenCalled()
  })

  it("answers a failure of Paytrail's as a plain 500", async () => {
    expectConsoleOutput(/Paytrail request failed with 400/)
    mockRequestSettlementReport.mockRejectedValue(new PaytrailError(400, 'MAKSAJA MATTI'))

    const result = await requestSettlementReportLambda(request({ organizerId: 'club-1', settlementId: '678' }))

    expect(result.statusCode).toBe(500)
    expect(result.body).not.toContain('MAKSAJA')
  })
})
