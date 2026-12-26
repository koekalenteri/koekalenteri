import { vi } from 'vitest'

const mockQueryAdminConnections = vi.fn()
const mockQueryPublicConnections = vi.fn()
const mockCanReceiveAdminEvent = vi.fn()
const mockCanReceiveAnyAdminEvent = vi.fn()
const mockIsConnectionExpired = vi.fn()

vi.doMock('./connectionRepository', () => ({
  queryAdminConnections: mockQueryAdminConnections,
  queryPublicConnections: mockQueryPublicConnections,
}))

vi.doMock('./connectionPolicy', () => ({
  canReceiveAdminEvent: mockCanReceiveAdminEvent,
  canReceiveAnyAdminEvent: mockCanReceiveAnyAdminEvent,
  isConnectionExpired: mockIsConnectionExpired,
}))

const {
  adminAudience,
  eventAudience,
  eventSubscriberAudience,
  formerOrganizerAudience,
  organizerAudience,
  publicAudience,
  publicStartListAudience,
  registrationsAudience,
} = await import('./connectionSelectors')

describe('ws/connectionSelectors', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mockQueryAdminConnections.mockResolvedValue([])
    mockQueryPublicConnections.mockResolvedValue([])
    mockIsConnectionExpired.mockReturnValue(false)
  })

  it('filters public audience from indexed public connections only', async () => {
    mockQueryPublicConnections.mockResolvedValueOnce([{ audience: 'public', connectionId: 'a' }])

    await expect(publicAudience()).resolves.toEqual([{ audience: 'public', connectionId: 'a' }])
    expect(mockQueryAdminConnections).not.toHaveBeenCalled()
  })

  it('excludes admin-subscribed connections from public audience', async () => {
    mockQueryPublicConnections.mockResolvedValueOnce([{ audience: 'public', connectionId: 'p1' }])
    mockQueryAdminConnections.mockResolvedValueOnce([{ audience: 'admin', connectionId: 'admin-1' }])

    await expect(publicAudience()).resolves.toEqual([{ audience: 'public', connectionId: 'p1' }])
    expect(mockQueryAdminConnections).not.toHaveBeenCalled()
  })

  it('collects public start list readers from both audiences', async () => {
    mockQueryPublicConnections.mockResolvedValueOnce([
      { connectionId: 'reader', publicEventId: 'e1' },
      { connectionId: 'other-event', publicEventId: 'e2' },
      { connectionId: 'no-subscription' },
    ])
    mockQueryAdminConnections.mockResolvedValueOnce([
      // The organizer's own tab shares the socket, and the start list they opened is the public one.
      { adminSubscribed: true, connectionId: 'organizer', publicEventId: 'e1' },
    ])

    await expect(publicStartListAudience('e1')).resolves.toEqual([
      { connectionId: 'reader', publicEventId: 'e1' },
      { adminSubscribed: true, connectionId: 'organizer', publicEventId: 'e1' },
    ])
  })

  it('leaves an expired connection out of the public start list audience', async () => {
    mockQueryPublicConnections.mockResolvedValueOnce([{ connectionId: 'gone', publicEventId: 'e1' }])
    mockIsConnectionExpired.mockReturnValueOnce(true)

    await expect(publicStartListAudience('e1')).resolves.toEqual([])
  })

  it('filters organizer audience from admin connections — adminSubscribed', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([{ adminSubscribed: true, connectionId: 'a' }])
    mockCanReceiveAdminEvent.mockReturnValueOnce(true)
    await expect(organizerAudience('org-1', 'e1')).resolves.toEqual([{ adminSubscribed: true, connectionId: 'a' }])
  })

  it('filters organizer audience from admin connections — eventId match', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { connectionId: 'a', eventId: 'e1' },
      { connectionId: 'b', eventId: 'e2' },
    ])
    mockCanReceiveAdminEvent.mockReturnValueOnce(true).mockReturnValueOnce(true)
    await expect(organizerAudience('org-1', 'e1')).resolves.toEqual([{ connectionId: 'a', eventId: 'e1' }])
  })

  // The event went from org-1 to org-2 (KOE-1784).
  it('selects those who received the event from the former club and do not receive it now', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { adminSubscribed: true, connectionId: 'listed', memberOf: ['org-1'] },
      { connectionId: 'on-event', eventId: 'e1', memberOf: ['org-1'] },
      { connectionId: 'on-other-event', eventId: 'e2', memberOf: ['org-1'] },
      { adminSubscribed: true, connectionId: 'both', memberOf: ['org-1', 'org-2'] },
      { adminSubscribed: true, connectionId: 'new', memberOf: ['org-2'] },
    ])
    mockCanReceiveAdminEvent.mockImplementation((connection: { memberOf: string[] }, organizerId: string) =>
      connection.memberOf.includes(organizerId)
    )

    const audience = await formerOrganizerAudience('org-1', 'org-2', 'e1')

    expect(audience.map(({ connectionId }) => connectionId)).toEqual(['listed', 'on-event'])
  })

  it('filters admin audience from admin connections — requires adminSubscribed', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { adminSubscribed: true, connectionId: 'a' },
      { connectionId: 'b' },
    ])
    mockCanReceiveAnyAdminEvent.mockReturnValueOnce(true).mockReturnValueOnce(true)
    await expect(adminAudience()).resolves.toEqual([{ adminSubscribed: true, connectionId: 'a' }])
  })

  it('filters event audience by eventId and admin policy', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { connectionId: 'a', eventId: 'e1' },
      { connectionId: 'b', eventId: 'e2' },
    ])
    mockCanReceiveAdminEvent.mockReturnValue(true)
    await expect(eventAudience('e1', 'org-1')).resolves.toEqual([{ connectionId: 'a', eventId: 'e1' }])
  })

  it('filters audit audience by active event subscription', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { connectionId: 'a', eventId: 'e1' },
      { connectionId: 'b', eventId: 'e2' },
      { connectionId: 'expired', eventId: 'e1' },
    ])
    mockIsConnectionExpired.mockImplementation(
      (connection: { connectionId: string }) => connection.connectionId === 'expired'
    )

    await expect(eventSubscriberAudience('e1')).resolves.toEqual([{ connectionId: 'a', eventId: 'e1' }])
  })

  it('selects the subscribers of several registrations of one event from one scan (KOE-1553)', async () => {
    mockQueryPublicConnections.mockResolvedValueOnce([
      { connectionId: 'p1', registrationEventId: 'e1', registrationId: 'r1' },
      { connectionId: 'p2', registrationEventId: 'e1', registrationId: 'r2' },
      { connectionId: 'other-reg', registrationEventId: 'e1', registrationId: 'r3' },
      { connectionId: 'other-event', registrationEventId: 'e2', registrationId: 'r1' },
      { connectionId: 'no-reg', publicEventId: 'e1' },
    ])
    mockQueryAdminConnections.mockResolvedValueOnce([
      { connectionId: 'a1', registrationEventId: 'e1', registrationId: 'r2' },
      { connectionId: 'expired', registrationEventId: 'e1', registrationId: 'r1' },
    ])
    mockIsConnectionExpired.mockImplementation(
      (connection: { connectionId: string }) => connection.connectionId === 'expired'
    )

    await expect(registrationsAudience('e1', ['r1', 'r2'])).resolves.toEqual([
      { connectionId: 'p1', registrationEventId: 'e1', registrationId: 'r1' },
      { connectionId: 'p2', registrationEventId: 'e1', registrationId: 'r2' },
      { connectionId: 'a1', registrationEventId: 'e1', registrationId: 'r2' },
    ])
    expect(mockQueryPublicConnections).toHaveBeenCalledTimes(1)
    expect(mockQueryAdminConnections).toHaveBeenCalledTimes(1)
  })

  it('includes provided subscribed connection when index query has not caught up', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([])
    mockCanReceiveAdminEvent.mockReturnValue(true)

    await expect(
      eventAudience('e1', 'org-1', { include: { connectionId: 'subscribed', eventId: 'e1' } })
    ).resolves.toEqual([{ connectionId: 'subscribed', eventId: 'e1' }])
  })

  it('does not duplicate provided subscribed connection', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([{ connectionId: 'subscribed', eventId: 'e1' }])
    mockCanReceiveAdminEvent.mockReturnValue(true)

    await expect(
      eventAudience('e1', 'org-1', { include: { connectionId: 'subscribed', eventId: 'e1' } })
    ).resolves.toEqual([{ connectionId: 'subscribed', eventId: 'e1' }])
  })

  it('excludes provided unsubscribed connection when index query has not caught up', async () => {
    mockQueryAdminConnections.mockResolvedValueOnce([
      { connectionId: 'stale', eventId: 'e1' },
      { connectionId: 'other', eventId: 'e1' },
    ])
    mockCanReceiveAdminEvent.mockReturnValue(true)

    await expect(eventAudience('e1', 'org-1', { excludeConnectionId: 'stale' })).resolves.toEqual([
      { connectionId: 'other', eventId: 'e1' },
    ])
  })
})
