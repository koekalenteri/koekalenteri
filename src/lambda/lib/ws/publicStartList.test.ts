import type { JsonDogEvent } from '../../../types'
import type { WebSocketConnection } from './types'
import { vi } from 'vitest'
import { asJsonConfirmedEvent, asJsonRegistration, eventNotFound } from '../../test-utils/helpers'
import { LambdaError } from '../lambda'

const mockPublicStartListAudience = vi.fn()
const mockReadEventRegistrations = vi.fn()
const mockGetLiveEvent = vi.fn()
const mockRemoveConnection = vi.fn()

type BroadcastArgs = {
  audience: () => Promise<WebSocketConnection[]>
  buildPayload: (audience: WebSocketConnection[], recipient: WebSocketConnection) => unknown
}

let sentPayload: unknown
const mockBroadcast = vi.fn(async ({ audience, buildPayload }: BroadcastArgs) => {
  const recipients = await audience()
  sentPayload = buildPayload(recipients, recipients[0])
  return { attempted: recipients.length, failed: 0, gone: 0, sent: recipients.length }
})

vi.doMock('./broadcast', () => ({ broadcast: mockBroadcast }))
vi.doMock('./connectionRepository', () => ({ removeConnection: mockRemoveConnection }))
vi.doMock('./connectionSelectors', () => ({ publicStartListAudience: mockPublicStartListAudience }))
vi.doMock('../repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
}))
vi.doMock('../event', () => ({ getLiveEvent: mockGetLiveEvent }))

const { buildPublicStartListPayload, sendPublicStartList } = await import('./publicStartList')

const publishedEvent = asJsonConfirmedEvent({
  classes: [{ class: 'ALO', state: 'invited' }],
  id: 'event-1',
  organizer: { id: 'org-1', name: 'Org' },
  startDate: '2025-01-01' as const,
  startListPublished: { ALO: true },
  startNumbersPublished: { ALO: true },
  state: 'invited',
})

const registration = (name: string, number: number) =>
  asJsonRegistration({
    cancelled: false,
    class: 'ALO',
    dog: { name, regNo: `REG-${number}` },
    eventId: 'event-1',
    group: { date: '2025-01-01' as const, key: 'ALO', number },
    handler: { name: 'Handler' },
    owner: { name: 'Owner' },
    ownerHandles: false,
    startGroup: { date: '2025-01-01' as const, key: 'ALO', number },
  })

describe('ws/publicStartList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sentPayload = undefined
    mockPublicStartListAudience.mockResolvedValue([{ connectionId: 'reader' }])
    mockReadEventRegistrations.mockResolvedValue([registration('Aapo', 1)])
    mockGetLiveEvent.mockResolvedValue(publishedEvent)
    vi.useFakeTimers({ now: new Date('2025-01-01T10:00:00.000Z'), toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends the published rows to the readers watching the event', async () => {
    await expect(sendPublicStartList('event-1')).resolves.toEqual({
      attempted: 1,
      failed: 0,
      gone: 0,
      sent: 1,
    })

    expect(mockReadEventRegistrations).toHaveBeenCalledWith('event-1', true)
    expect(sentPayload).toEqual({
      available: true,
      eventId: 'event-1',
      participants: [
        expect.objectContaining({
          class: 'ALO',
          dog: { name: 'Aapo', regNo: 'REG-1' },
          group: { date: '2025-01-01' as const, key: 'ALO', number: 1 },
          handler: 'Handler',
          owner: 'Owner',
        }),
      ],
      scope: 'public:start-list',
      version: Date.parse('2025-01-01T10:00:00.000Z'),
    })
  })

  it('composes the rows from what is stored, read consistently, not from a copy the caller holds (KOE-1516)', async () => {
    // A hide that landed while the sender was still working: the stored event already says so.
    mockGetLiveEvent.mockResolvedValueOnce({ ...publishedEvent, startListPublished: { ALO: false } })

    await sendPublicStartList('event-1')

    expect(mockGetLiveEvent).toHaveBeenCalledWith('event-1', true)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(sentPayload).toEqual({
      available: false,
      eventId: 'event-1',
      participants: [],
      scope: 'public:start-list',
      version: Date.parse('2025-01-01T10:00:00.000Z'),
    })
  })

  it('stamps the version before reading, so a later stamp never describes an earlier read (KOE-1516)', async () => {
    mockGetLiveEvent.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2025-01-01T10:00:05.000Z'))
      return publishedEvent
    })

    await sendPublicStartList('event-1')

    expect(sentPayload).toEqual(expect.objectContaining({ version: Date.parse('2025-01-01T10:00:00.000Z') }))
  })

  it('costs nothing but the lookup when nobody is watching', async () => {
    mockPublicStartListAudience.mockResolvedValueOnce([])

    await expect(sendPublicStartList('event-1')).resolves.toEqual({
      attempted: 0,
      failed: 0,
      gone: 0,
      sent: 0,
    })

    expect(mockGetLiveEvent).not.toHaveBeenCalled()
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockBroadcast).not.toHaveBeenCalled()
  })

  // KOE-1586: an organizer's write on a deleted event asks for the broadcast after it has landed.
  it('sends nothing for a deleted or missing event, and does not throw', async () => {
    mockGetLiveEvent.mockRejectedValueOnce(eventNotFound('event-1'))

    await expect(sendPublicStartList('event-1')).resolves.toEqual({
      attempted: 0,
      failed: 0,
      gone: 0,
      sent: 0,
    })

    expect(mockGetLiveEvent).toHaveBeenCalledWith('event-1', true)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockBroadcast).not.toHaveBeenCalled()
  })

  it('passes on any other failure to read the list', async () => {
    mockGetLiveEvent.mockRejectedValueOnce(new LambdaError(500, 'boom'))

    await expect(sendPublicStartList('event-1')).rejects.toMatchObject({ status: 500 })
    expect(mockBroadcast).not.toHaveBeenCalled()
  })

  it('takes the rows away when the list is no longer available', async () => {
    const hidden: JsonDogEvent = { ...publishedEvent, startListPublished: { ALO: false } }
    mockGetLiveEvent.mockResolvedValueOnce(hidden)

    await sendPublicStartList('event-1')

    expect(sentPayload).toEqual({
      available: false,
      eventId: 'event-1',
      participants: [],
      scope: 'public:start-list',
      version: Date.parse('2025-01-01T10:00:00.000Z'),
    })
  })

  it('says a published list without rows is available (KOE-1520)', async () => {
    mockReadEventRegistrations.mockResolvedValueOnce([])

    await sendPublicStartList('event-1')

    expect(sentPayload).toEqual(expect.objectContaining({ available: true, participants: [] }))
  })

  it('asks for a fetch instead when the rows do not fit in one message', () => {
    const rows = Array.from({ length: 4000 }, (_, index) => ({
      breeder: 'Kasvattaja',
      class: 'ALO',
      dog: { name: `Koira ${index}`, regNo: `FI${index}/25` },
      group: { date: '2025-01-01' as const, key: 'ALO', number: index },
      handler: 'Ohjaaja',
      owner: 'Omistaja',
    }))

    expect(buildPublicStartListPayload('event-1', { available: true, participants: rows, version: 1234 })).toEqual({
      available: true,
      eventId: 'event-1',
      scope: 'public:start-list',
      stale: true,
      version: 1234,
    })
  })
})
