import type { JsonDogEvent } from '../../../types'
import type { WebSocketConnection } from './types'
import { vi } from 'vitest'
import { patchMerge } from '../../../lib/utils'
import { loggedLines } from '../../test-utils/logs'

// The real audiences and payloads: only the stored connections and the wire are replaced.
const connections: WebSocketConnection[] = []
/** What went on the wire, and the event each connection was subscribed to at that moment. */
const sent: { connectionId: string; message: Record<string, unknown>; subscribedTo?: string }[] = []

const mockUnsubscribeConnection = vi.fn((connectionId: string) => {
  const connection = connections.find((candidate) => candidate.connectionId === connectionId)
  if (connection) delete connection.eventId
  return Promise.resolve()
})
const audienceOf = (audience: 'admin' | 'public') =>
  Promise.resolve(connections.filter((connection) => connection.audience === audience))

vi.doMock('./connectionRepository', () => ({
  queryAdminConnections: () => audienceOf('admin'),
  queryPublicConnections: () => audienceOf('public'),
  removeConnection: vi.fn(),
  unsubscribeConnection: mockUnsubscribeConnection,
}))
vi.doMock('./gatewaySender', () => ({
  sendToConnection: (connectionId: string, data: Buffer) => {
    const subscribedTo = connections.find((connection) => connection.connectionId === connectionId)?.eventId
    sent.push({ connectionId, message: JSON.parse(data.toString()), subscribedTo })
    return Promise.resolve('sent')
  },
}))
vi.doMock('../dataVersions', () => ({ bumpDataVersion: vi.fn() }))
vi.doMock('./publicStartList', () => ({ sendPublicStartList: vi.fn() }))

const mockReadEvent = vi.fn()
vi.doMock('../repositories/eventRepository', () => ({ readEvent: mockReadEvent, writeEventFields: vi.fn() }))
vi.doMock('../repositories/registrationRepository', () => ({}))

const { patchEvent } = await import('../event')
const { publishEventChange } = await import('./actions')
const { publishAuditRecord } = await import('./auditPublisher')

const EVENT_ID = 'event-1'

const eventOf = (organizer: JsonDogEvent['organizer'], state: JsonDogEvent['state']): JsonDogEvent => ({
  classes: [],
  cost: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'test',
  description: '',
  endDate: '2026-06-01',
  eventType: 'NOME-B',
  id: EVENT_ID,
  judges: [],
  location: 'Vaasa',
  modifiedAt: '2026-01-01T00:00:00.000Z',
  modifiedBy: 'test',
  name: 'Trial',
  official: {},
  organizer,
  places: 0,
  secretary: {},
  startDate: '2026-06-01',
  state,
})

const secretary = (connectionId: string, memberOf: string[]): WebSocketConnection => ({
  adminSubscribed: true,
  audience: 'admin',
  connectionId,
  memberOf,
})

const messagesTo = (connectionId: string) =>
  sent.filter((item) => item.connectionId === connectionId).map(({ message }) => message)

/** The save of an administrator who gives the event to another club, sent on as PutEvent sends it. */
const moveToNewClub = async (state: JsonDogEvent['state'] = 'confirmed', names?: JsonDogEvent['names']) => {
  const existing = { ...eventOf({ id: 'old-club', name: 'Old Club' }, state), names: { en: 'Trial', fi: 'Koe' } }
  const next = { ...eventOf({ id: 'new-club', name: 'New Club' }, state), names: names ?? existing.names }
  mockReadEvent.mockResolvedValue(next)
  const { change } = await patchEvent(EVENT_ID, existing, next)
  if (change) await publishEventChange(change)
  return { existing, next }
}

describe('an event given to another club (KOE-1784)', () => {
  beforeEach(() => {
    sent.length = 0
    connections.length = 0
    mockUnsubscribeConnection.mockClear()
  })

  describe.each(['draft', 'confirmed'] as const)('a %s event', (state) => {
    it('tells the old club only that the event is no longer theirs', async () => {
      connections.push(secretary('old', ['old-club']))

      await moveToNewClub(state)

      expect(messagesTo('old')).toEqual([{ deleted: true, eventId: EVENT_ID, scope: 'admin:event-patch' }])
    })

    it('sends the new club the whole event, which its list has never held', async () => {
      connections.push(secretary('new', ['new-club']))

      const { next } = await moveToNewClub(state)

      expect(messagesTo('new')).toEqual([{ ...next, eventId: EVENT_ID, scope: 'admin:event-patch' }])
    })

    it.each([
      ['a secretary of both clubs', secretary('kept', ['old-club', 'new-club'])],
      ['an administrator', { ...secretary('kept', []), admin: true }],
      ['an administrator who is a member of the old club', { ...secretary('kept', ['old-club']), admin: true }],
    ])('keeps the event with %s', async (_who, connection) => {
      connections.push(connection)

      await moveToNewClub(state)

      expect(messagesTo('kept')).toEqual([
        expect.objectContaining({ organizer: { id: 'new-club', name: 'New Club' }, scope: 'admin:event-patch' }),
      ])
      expect(messagesTo('kept')).not.toContainEqual(expect.objectContaining({ deleted: true }))
    })

    // A page that has the event merges the patch, which keeps a key left out: the whole event alone would
    // leave the English name of the save before on it.
    it('takes a name the same save removed off a page that keeps the event', async () => {
      connections.push({ ...secretary('kept', []), admin: true })

      const { existing, next } = await moveToNewClub(state, { fi: 'Koe' })

      const [{ eventId: _eventId, scope: _scope, ...patch }] = messagesTo('kept')
      expect(patchMerge(existing, patch)).toEqual(next)
    })
  })

  it('takes a name the same save removed off the public calendar', async () => {
    connections.push({ audience: 'public', connectionId: 'reader' })

    await moveToNewClub('confirmed', { fi: 'Koe' })

    expect(messagesTo('reader')).toEqual([
      expect.objectContaining({ names: { en: null, fi: 'Koe' }, scope: 'public:event-patch' }),
    ])
  })

  it('sends a club that has nothing to do with the event nothing', async () => {
    connections.push(secretary('third', ['third-club']))

    await moveToNewClub()

    expect(messagesTo('third')).toEqual([])
  })

  // The audit records go to every subscriber of the event without a look at the club, and the save's
  // own record follows the push at once: the old club's page must be off the event by then.
  it("ends the old club's subscription to the event, so its changes stop there", async () => {
    connections.push(
      { ...secretary('old', ['old-club']), eventId: EVENT_ID },
      { ...secretary('both', ['old-club', 'new-club']), eventId: EVENT_ID }
    )

    await moveToNewClub()
    sent.length = 0
    await publishAuditRecord({
      auditKey: `event:${EVENT_ID}`,
      message: 'changed',
      timestamp: '2026-01-02T00:00:00.000Z',
      user: 'admin',
    })

    expect(messagesTo('old')).toEqual([])
    expect(messagesTo('both')).toHaveLength(1)
  })

  // A message that fails or hangs must not leave the subscription, and the audit records with it, open.
  it("ends the old club's subscription before telling the club", async () => {
    connections.push({ ...secretary('old', ['old-club']), eventId: EVENT_ID })

    await moveToNewClub()

    expect(sent).toEqual([
      {
        connectionId: 'old',
        message: { deleted: true, eventId: EVENT_ID, scope: 'admin:event-patch' },
        subscribedTo: undefined,
      },
    ])
  })

  // The old club's page leaves the event by itself, but its unsubscribe finds no event any more and
  // publishes no viewers.
  it('shows the other pages of the event once that its viewers have changed', async () => {
    connections.push(
      { ...secretary('old', ['old-club']), eventId: EVENT_ID, userId: 'old-user', userName: 'Old' },
      { ...secretary('old-2', ['old-club']), eventId: EVENT_ID, userId: 'old-user-2', userName: 'Old 2' },
      { ...secretary('both', ['old-club', 'new-club']), eventId: EVENT_ID, userId: 'both-user', userName: 'Both' }
    )

    await moveToNewClub()

    expect(messagesTo('both').filter(({ scope }) => scope === 'admin:event-viewers')).toEqual([
      { eventId: EVENT_ID, scope: 'admin:event-viewers', viewers: [{ name: 'Both', userId: 'both-user' }] },
    ])
  })

  it('sends no viewers when the old club had no page of the event open', async () => {
    connections.push(
      { ...secretary('old', ['old-club']), eventId: 'event-2' },
      { ...secretary('both', ['old-club', 'new-club']), eventId: EVENT_ID }
    )

    await moveToNewClub()

    expect(mockUnsubscribeConnection).not.toHaveBeenCalled()
    expect(messagesTo('both')).toHaveLength(1)
    expect(connections[0].eventId).toBe('event-2')
  })

  it('tells the old club, and ends the other subscriptions, when one subscription cannot be ended', async () => {
    connections.push(
      { ...secretary('old', ['old-club']), eventId: EVENT_ID },
      { ...secretary('old-2', ['old-club']), eventId: EVENT_ID }
    )
    mockUnsubscribeConnection.mockRejectedValueOnce(new Error('throttled'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await moveToNewClub()

    expect(messagesTo('old')).toContainEqual({ deleted: true, eventId: EVENT_ID, scope: 'admin:event-patch' })
    expect(connections[1].eventId).toBeUndefined()
    expect(loggedLines(errorSpy)).toEqual([
      expect.objectContaining({ message: 'live push failed', publication: 'event unsubscribe' }),
    ])
    errorSpy.mockRestore()
  })
})
