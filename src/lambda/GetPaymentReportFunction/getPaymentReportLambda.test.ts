import type { JsonPaymentTransaction, JsonUser } from '../../types'
import type { authorizeWithMemberOf } from '../lib/auth'
import { vi } from 'vitest'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { httpError } from '../lib/lambda'
import { asJsonConfirmedEvent, asJsonRegistration, constructAPIGwEvent } from '../test-utils/helpers'

const mockAuthorizeWithMemberOf = vi.fn<typeof authorizeWithMemberOf>()
const mockReadEvent = vi.fn()
const mockReadRegistration = vi.fn()
const mockReadSettledTransactions = vi.fn()

vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))
vi.doMock('../lib/repositories/eventRepository', () => ({ readEvent: mockReadEvent }))
vi.doMock('../lib/repositories/registrationRepository', () => ({ readRegistration: mockReadRegistration }))
vi.doMock('../lib/repositories/transactionRepository', () => ({
  readSettledTransactions: mockReadSettledTransactions,
  readTransactionsByReference: vi.fn(),
}))

const { default: getPaymentReportLambda } = await import('./handler')

const user: JsonUser = {
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: 'user-1',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
}

const payment: JsonPaymentTransaction = {
  amount: 5000,
  createdAt: '2026-05-10T10:00:00.000Z',
  payerName: 'Maija Maksaja',
  reference: 'event-1:reg-1',
  stamp: 'stamp-1',
  status: 'ok',
  statusAt: '2026-05-10T10:01:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
}

const request = (query: Record<string, string>) => constructAPIGwEvent({}, { method: 'GET', query })

const expectRefused = async (query: Record<string, string>, statusCode: number) => {
  await expect(getPaymentReportLambda(request(query))).resolves.toMatchObject({ statusCode })
  expect(mockReadSettledTransactions).not.toHaveBeenCalled()
}

describe('getPaymentReportLambda', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: ['club-1'], user })
    mockReadSettledTransactions.mockResolvedValue([payment])
    mockReadEvent.mockResolvedValue(asJsonConfirmedEvent({ id: 'event-1', organizer: { id: 'club-1' } }))
    mockReadRegistration.mockResolvedValue(asJsonRegistration({ dog: { name: 'Rekku' } }))
  })

  it.each([
    ['a member of the club', { memberOf: ['club-1'], user }],
    ['an admin who is a member of no club', { memberOf: [], user: { ...user, admin: true } }],
  ])('answers the report to %s', async (_name, caller) => {
    mockAuthorizeWithMemberOf.mockResolvedValue(caller)

    const result = await getPaymentReportLambda(request({ month: '2026-05', organizerId: 'club-1' }))

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).toMatchObject({
      eventMissing: { payments: 0, refunds: 0 },
      month: '2026-05',
      organizerId: 'club-1',
      rows: [{ amount: 5000, payerName: 'Maija Maksaja', transactionId: 'payment-1' }],
    })
  })

  it('refuses a club the caller is not a member of, before reading anything', async () => {
    await expectRefused({ month: '2026-05', organizerId: 'club-2' }, 403)
  })

  it('refuses a caller the authorization refuses', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expectRefused({ month: '2026-05', organizerId: 'club-1' }, 401)
  })

  it.each([
    ['a missing organizer', { month: '2026-05' }],
    ['a missing month', { organizerId: 'club-1' }],
    ['a month that is none', { month: '2026-13', organizerId: 'club-1' }],
    ['a day for a month', { month: '2026-05-01', organizerId: 'club-1' }],
  ])('answers 400 to %s', async (_name, query) => {
    await expectRefused(query, 400)
  })

  it('answers 400 to a request without query parameters', async () => {
    const event = { ...request({}), queryStringParameters: null }

    await expect(getPaymentReportLambda(event)).resolves.toMatchObject({ statusCode: 400 })
    expect(mockReadSettledTransactions).not.toHaveBeenCalled()
  })

  it('answers 500 and no rows when a read fails', async () => {
    expectConsoleOutput(/read failed/)
    mockReadRegistration.mockRejectedValue(new Error('read failed'))

    const result = await getPaymentReportLambda(request({ month: '2026-05', organizerId: 'club-1' }))

    expect(result).toMatchObject({ statusCode: 500 })
    expect(JSON.stringify(result)).not.toContain('payment-1')
  })
})
