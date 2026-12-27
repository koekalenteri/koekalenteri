import { vi } from 'vitest'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { httpError } from '../lib/lambda'
import { PaytrailError } from '../lib/payments/paytrail'
import { constructAPIGwEvent } from '../test-utils/helpers'

const mockAuthorizeWithMemberOf = vi.fn()
const mockListSettlements = vi.fn()

vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))
vi.doMock('../lib/payments/settlement', () => ({ listSettlements: mockListSettlements }))

const { default: getSettlementsLambda } = await import('./handler')

const settlement = {
  createdAt: '2026-12-01T03:00:00.000Z',
  settledAt: '2026-12-02',
  settlementId: '678',
  settlementReference: null,
  status: 'new',
}

const request = (query: Record<string, string>) => constructAPIGwEvent({}, { method: 'GET', query })

describe('getSettlementsLambda', () => {
  beforeEach(() => {
    mockAuthorizeWithMemberOf.mockReset().mockResolvedValue({ memberOf: ['club-1'], user: { id: 'user-1' } })
    mockListSettlements.mockReset().mockResolvedValue([settlement])
  })

  it("answers the club's settlements", async () => {
    const result = await getSettlementsLambda(request({ organizerId: 'club-1' }))

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).toEqual([settlement])
    expect(mockListSettlements).toHaveBeenCalledWith('club-1')
  })

  it.each([
    [403, 'another club', { organizerId: 'club-2' }],
    [400, 'no club', {}],
  ])('answers %i to %s, before reading or sending anything', async (statusCode, _name, asked) => {
    await expect(getSettlementsLambda(request(asked))).resolves.toMatchObject({ statusCode })
    expect(mockListSettlements).not.toHaveBeenCalled()
  })

  it('answers 401 to a caller the authorization refuses', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expect(getSettlementsLambda(request({ organizerId: 'club-1' }))).resolves.toMatchObject({ statusCode: 401 })
    expect(mockListSettlements).not.toHaveBeenCalled()
  })

  it("answers a failure of Paytrail's as a plain 500", async () => {
    expectConsoleOutput(/Paytrail request failed with 400/)
    mockListSettlements.mockRejectedValue(new PaytrailError(400, 'MAKSAJA MATTI'))

    const result = await getSettlementsLambda(request({ organizerId: 'club-1' }))

    expect(result.statusCode).toBe(500)
    expect(result.body).not.toContain('MAKSAJA')
  })
})
