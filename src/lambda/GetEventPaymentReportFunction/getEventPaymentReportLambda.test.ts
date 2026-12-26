import type { JsonPaymentTransaction, JsonUser } from '../../types'
import type { authorizeWithMemberOf } from '../lib/auth'
import { vi } from 'vitest'
import { expectConsoleOutput } from '../../test-utils/consoleGuard'
import { httpError } from '../lib/lambda'
import { asJsonConfirmedEvent, asJsonRegistration, constructPartialAPIGwEvent } from '../test-utils/helpers'

const mockAuthorizeWithMemberOf = vi.fn<typeof authorizeWithMemberOf>()
const mockGetEvent = vi.fn()
const mockReadEventRegistrations = vi.fn()
const mockReadTransactionsByReference = vi.fn()

// The event's own check (`authorizeEvent`) runs as it is, on the caller and the event it is given.
vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))
vi.doMock('../lib/event', () => ({ getEvent: mockGetEvent }))
vi.doMock('../lib/repositories/eventRepository', () => ({ readEvent: vi.fn() }))
vi.doMock('../lib/repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
  readRegistration: vi.fn(),
}))
vi.doMock('../lib/repositories/transactionRepository', () => ({
  readSettledTransactions: vi.fn(),
  readTransactionsByReference: mockReadTransactionsByReference,
}))

const { default: getEventPaymentReportLambda } = await import('./handler')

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

const request = constructPartialAPIGwEvent({ body: '', headers: {}, pathParameters: { eventId: 'event-1' } })

const expectRefused = async (statusCode: number) => {
  await expect(getEventPaymentReportLambda(request)).resolves.toMatchObject({ statusCode })
  expect(mockReadEventRegistrations).not.toHaveBeenCalled()
  expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
}

describe('getEventPaymentReportLambda', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: ['club-1'], user })
    mockGetEvent.mockResolvedValue(asJsonConfirmedEvent({ id: 'event-1', organizer: { id: 'club-1' } }))
    mockReadEventRegistrations.mockResolvedValue([asJsonRegistration({ dog: { name: 'Rekku' }, id: 'reg-1' })])
    mockReadTransactionsByReference.mockResolvedValue([payment])
  })

  it.each([
    ['a member of the organizer', { memberOf: ['club-1'], user }],
    ['an admin who is a member of no club', { memberOf: [], user: { ...user, admin: true } }],
  ])('answers the report to %s', async (_name, caller) => {
    mockAuthorizeWithMemberOf.mockResolvedValue(caller)

    const result = await getEventPaymentReportLambda(request)

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).toMatchObject({
      eventId: 'event-1',
      rows: [{ amount: 5000, dogName: 'Rekku', payerName: 'Maija Maksaja', transactionId: 'payment-1' }],
    })
    expect(mockGetEvent).toHaveBeenCalledWith('event-1')
    expect(mockReadEventRegistrations).toHaveBeenCalledWith('event-1')
  })

  it("refuses another club's secretary before reading any entry or payment", async () => {
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: ['club-2'], user })

    await expectRefused(403)
  })

  it('refuses a caller the authorization refuses', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expectRefused(401)
  })

  it('answers what the read of a missing event answers', async () => {
    mockGetEvent.mockRejectedValue(httpError(404, 'not found'))

    await expectRefused(404)
  })

  it('answers 500 and no rows when a read fails', async () => {
    expectConsoleOutput(/read failed/)
    mockReadTransactionsByReference.mockRejectedValue(new Error('read failed'))

    const result = await getEventPaymentReportLambda(request)

    expect(result).toMatchObject({ statusCode: 500 })
    expect(JSON.stringify(result)).not.toContain('Maija')
  })
})
