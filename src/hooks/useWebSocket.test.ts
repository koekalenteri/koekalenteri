import type { ReactNode } from 'react'
import type { TestStore } from '../test-utils/AtomProvider'
import type { DayKey, DogEvent, PublicDogEvent, Registration, User } from '../types'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { unwrap } from 'jotai/utils'
import { createElement } from 'react'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { getUsers } from '../api/user'
import { applyPatch, applyPatchOrInsert } from '../lib/utils'
import { adminEventsAtom } from '../pages/admin/state/events'
import {
  adminDuplicatePaymentsRefreshAtom,
  adminEventRegistrationsAtom,
} from '../pages/admin/state/registrations/atoms'
import { adminUsersAtom } from '../pages/admin/state/user/atoms'
import { canReadWebsocketAdminUsers } from '../pages/admin/state/user/derivedAtoms'
import { idTokenAtom } from '../pages/state'
import { eventsAtom } from '../pages/state/events/atoms'
import { recentlyUpdatedAtom } from '../pages/state/recentUpdates'
import {
  applyRegistrationPatches,
  applyRegistrations,
  applyViewers,
  getRegistrationPatchChangedIds,
  hasUnlistedRefundPatch,
  useWebSocket,
} from './useWebSocket'

vi.mock('../routeConfig', async () => ({
  WS_API_URL: 'wss://example.invalid/ws',
}))

vi.mock('../api/user', async () => ({
  getUsers: vi.fn(),
}))

vi.mock('../pages/admin/state/events', async () => {
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  return {
    adminEventsAtom: atom([]),
  }
})

vi.mock('../pages/admin/state/registrations/atoms', async () => {
  const { atomFamily } = await vi.importActual<typeof import('jotai-family')>('jotai-family')
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  return {
    adminDuplicatePaymentsRefreshAtom: atomFamily((_eventId: string) => atom(0)),
    adminEventRegistrationsAtom: atomFamily((_eventId: string) => atom([])),
  }
})

// Reads against the real state are in useWebSocket.reconnect.test.tsx; this file mocks that state in part.
vi.mock('../pages/admin/state/eventScope', async () => {
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  return { rereadHeldAdminEventsAtom: atom(null, () => undefined) }
})

vi.mock('../pages/admin/state/user/atoms', async () => {
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  return {
    adminUsersAtom: atom([]),
  }
})

vi.mock('../pages/state/user/derivedAtoms', async () => {
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  const { idTokenAtom } = await vi.importActual<typeof import('../pages/state/user/atoms')>('../pages/state/user/atoms')
  return {
    userAtom: atom(() => ({ id: 'user-1', name: 'User One', roles: { 'org-1': 'secretary' } })),
    validIdTokenAtom: atom((get: (value: unknown) => string | undefined) => get(idTokenAtom)),
  }
})

vi.mock('../pages/state/events/atoms', async () => {
  const { atom } = await vi.importActual<typeof import('jotai')>('jotai')
  return {
    eventsAtom: atom([]),
  }
})

const event1RegistrationsValueAtom = unwrap(adminEventRegistrationsAtom('event-1'))
let consoleDebugSpy: import('vitest').MockInstance

/**
 * These tests seed atoms with deliberately minimal events and stand-in sockets; the fixtures
 * convert to the full types at these named boundaries.
 */
const asDogEvent = (event: Partial<DogEvent>) => event as DogEvent
const asPublicEvent = (event: Partial<PublicDogEvent>) => event as PublicDogEvent
/** A test double cannot carry the WebSocket statics, so the constructor converts here. */
const asWebSocketConstructor = (mock: unknown) => mock as typeof WebSocket

describe('applyPatch', () => {
  const baseEvents = [
    { id: '1', name: 'Event 1' },
    { id: '2', name: 'Event 2' },
  ] as PublicDogEvent[]

  it('returns original array if eventId not found', () => {
    const result = applyPatch(baseEvents, '3', { name: 'Updated' })
    expect(result).toBe(baseEvents)
  })

  it('returns new array with patched event if event changes', () => {
    const patch = { name: 'Updated Event 1' }
    const result = applyPatch(baseEvents, '1', patch)
    expect(result).not.toBe(baseEvents)
    expect(result.find((e) => e.id === '1')?.name).toBe('Updated Event 1')
  })

  it('returns original array if event did not change', () => {
    const patch = { name: 'Event 1' }
    const result = applyPatch(baseEvents, '1', patch)
    expect(result).toBe(baseEvents)
  })
})

describe('canReadWebsocketAdminUsers', () => {
  it('requires a signed-in user with admin access', () => {
    expect(canReadWebsocketAdminUsers(undefined)).toBe(false)
    expect(canReadWebsocketAdminUsers(null)).toBe(false)
    expect(canReadWebsocketAdminUsers({ id: 'user-1' })).toBe(false)
    expect(canReadWebsocketAdminUsers({ id: 'user-1', roles: { 'org-1': 'secretary' } })).toBe(true)
    expect(canReadWebsocketAdminUsers({ admin: true, id: 'user-1' })).toBe(true)
  })
})

describe('applyPatchOrInsert', () => {
  const baseEvents = [
    { id: '1', name: 'Event 1' },
    { id: '2', name: 'Event 2' },
  ] as PublicDogEvent[]

  it('patches existing events', () => {
    const result = applyPatchOrInsert(baseEvents, '1', { name: 'Updated Event 1' })

    expect(result).not.toBe(baseEvents)
    expect(result.find((e) => e.id === '1')?.name).toBe('Updated Event 1')
  })

  it('inserts missing events from patches', () => {
    const result = applyPatchOrInsert(baseEvents, '3', { name: 'Event 3' })

    expect(result).toEqual([...baseEvents, { id: '3', name: 'Event 3' }])
  })
})

describe('applyRegistrations', () => {
  it('returns next registrations array', () => {
    const current = [{ id: '1' }] as Registration[]
    const next = [{ id: '2' }] as Registration[]

    expect(applyRegistrations(current, next)).toBe(next)
  })
})

describe('applyRegistrationPatches', () => {
  it('returns original registrations when patch is empty', () => {
    const current = [{ id: '1', notes: 'old' }] as Registration[]

    expect(applyRegistrationPatches(current, [])).toBe(current)
  })

  it('patches matching registrations by id', () => {
    const current = [
      { id: '1', notes: 'old' },
      { id: '2', notes: 'keep' },
    ] as Registration[]

    expect(applyRegistrationPatches(current, [{ id: '1', notes: 'new' }])).toEqual([
      { id: '1', notes: 'new' },
      { id: '2', notes: 'keep' },
    ])
  })

  it('inserts a missing registration from the patch of a whole, finished one', () => {
    const current = [{ id: '1', notes: 'old' }] as Registration[]

    expect(applyRegistrationPatches(current, [{ id: '2', notes: 'new', state: 'ready' }])).toEqual([
      { id: '1', notes: 'old' },
      { id: '2', notes: 'new', state: 'ready' },
    ])
  })

  // A refund's patch on a payment charged twice names a row the list never held (KOE-1693).
  it('does not insert a patch of a row that is not on the list', () => {
    const current = [{ id: '1', notes: 'old' }] as Registration[]

    expect(applyRegistrationPatches(current, [{ id: '2', openRefunds: [], refundAmount: 50 }])).toBe(current)
  })

  it('returns changed registration ids', () => {
    const current = [
      { id: '1', notes: 'old' },
      { id: '2', notes: 'keep' },
    ] as Registration[]

    expect(
      getRegistrationPatchChangedIds(current, [
        { id: '1', notes: 'new' },
        { id: '2', notes: 'keep' },
      ])
    ).toEqual(['1'])
  })
})

// The patches a payment charged twice gets as its refund moves: its own list is fetched again, and
// every other unfinished row settling is left alone, or every open tab would refetch (KOE-1693).
describe('hasUnlistedRefundPatch', () => {
  const current = [{ id: '1' }] as Registration[]

  it.each([
    ['a refund applied', { id: '2', openRefunds: [], refundAmount: 50 }, true],
    ['a refund failed', { id: '2', openRefunds: [] }, true],
    ['an unfinished payment settled on another row', { id: '2', openPayments: [] }, false],
    ['a delivery status on another row', { emailDeliveryStatus: undefined, id: '2' }, false],
    ['a refund on a row on the list', { id: '1', openRefunds: [] }, false],
    ['a whole new row', { id: '2', openRefunds: [], state: 'ready' as const }, false],
  ])('%s: %s', (_name, patch, expected) => {
    expect(hasUnlistedRefundPatch(current, [patch])).toBe(expected)
  })
})

describe('applyViewers', () => {
  it('returns current viewers when payload is identical', () => {
    const current = [{ name: 'User 1', userId: '1' }]

    expect(applyViewers(current, [{ name: 'User 1', userId: '1' }])).toBe(current)
  })

  it('returns next viewers when payload changes', () => {
    const current = [{ name: 'User 1', userId: '1' }]
    const next = [{ name: 'User 2', userId: '2' }]

    expect(applyViewers(current, next)).toBe(next)
  })
})

describe('useWebSocket', () => {
  // Mock WebSocket
  let mockWebSocketInstance: any

  function wrapperWithToken(token?: string) {
    return function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, token)
          set(adminUsersAtom, [
            { id: 'user-2', modifiedAt: new Date('2024-01-02T00:00:00.000Z'), name: 'User Two' },
          ] as User[])
        },
      })
    }
  }

  /** The connection opens and the server answers that it knows the user. */
  const openAuthenticated = () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    act(() => {
      mockWebSocketInstance.onopen?.()
      mockWebSocketInstance.onmessage?.({ data: JSON.stringify({ authenticated: true }) })
    })
  }

  beforeEach(() => {
    vi.useRealTimers()
    consoleDebugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Create mock WebSocket instance
    mockWebSocketInstance = {
      close: vi.fn(),
      onclose: null,
      onerror: null,
      onmessage: null,
      onopen: null,
      send: vi.fn(),
    }

    // Mock WebSocket constructor
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        return mockWebSocketInstance
      })
    )
  })

  afterEach(() => {
    consoleDebugSpy.mockRestore()
    vi.restoreAllMocks()
  })

  it('should set up event handlers on the WebSocket instance', async () => {
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    // Verify event handlers were set
    await waitFor(() => expect(global.WebSocket).toHaveBeenCalledWith(expect.any(String)))
    expect(mockWebSocketInstance.onopen).toBeDefined()
    expect(mockWebSocketInstance.onclose).toBeDefined()
    expect(mockWebSocketInstance.onerror).toBeDefined()
    expect(mockWebSocketInstance.onmessage).toBeDefined()
  })

  it('should ignore invalid JSON messages', () => {
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    expect(() => {
      act(() => {
        mockWebSocketInstance.onmessage?.({ data: '{invalid-json' })
      })
    }).not.toThrow()
  })

  it('should ignore messages without eventId', () => {
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    expect(() => {
      act(() => {
        mockWebSocketInstance.onmessage?.({ data: JSON.stringify({ scope: 'admin:event-viewers' }) })
      })
    }).not.toThrow()
  })

  it('refetches invalidated admin reference data with the authenticated API', async () => {
    const freshUsers = [{ id: 'user-3', name: 'Fresh User' }] as User[]
    vi.mocked(getUsers)
      .mockResolvedValueOnce({
        cursor: Date.parse('2024-01-03T00:00:00.000Z'),
        deletedIds: ['user-2'],
        items: freshUsers,
      })
      .mockResolvedValueOnce({
        cursor: Date.parse('2024-01-03T00:00:00.000Z'),
        deletedIds: [],
        items: [],
      })

    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(adminUsersAtom)
      },
      { wrapper: wrapperWithToken('token-1') }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ collections: ['users', 'unknown'], scope: 'admin:data-invalidation' }),
      })
    })

    await waitFor(() => expect(result.current).toEqual(freshUsers))
    expect(getUsers).toHaveBeenCalledWith('token-1', undefined, new Date('2024-01-02T00:00:00.000Z'))

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ collections: ['users'], scope: 'admin:data-invalidation' }),
      })
    })

    await waitFor(() => expect(getUsers).toHaveBeenCalledTimes(2))
    expect(getUsers).toHaveBeenLastCalledWith('token-1', undefined, new Date('2024-01-03T00:00:00.000Z'))
  })

  it('should keep the connection alive with a periodic ping', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    mockWebSocketInstance.readyState = WebSocket.OPEN
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      mockWebSocketInstance.onopen?.({} as Event)
    })

    expect(mockWebSocketInstance.send).not.toHaveBeenCalledWith(JSON.stringify({ action: 'ping' }))

    act(() => {
      vi.advanceTimersByTime(480_000)
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(JSON.stringify({ action: 'ping' }))
  })

  it('should stop pinging once the connection closes', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    mockWebSocketInstance.readyState = WebSocket.OPEN
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      mockWebSocketInstance.onopen?.({} as Event)
      mockWebSocketInstance.onclose?.({} as CloseEvent)
    })
    mockWebSocketInstance.send.mockClear()

    act(() => {
      vi.advanceTimersByTime(480_000 * 3)
    })

    expect(mockWebSocketInstance.send).not.toHaveBeenCalledWith(JSON.stringify({ action: 'ping' }))
  })

  it('should ignore subscribe acknowledgements without mutating viewer state', () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', subscribed: true }),
      })
    })

    expect(result.current.viewers).toEqual([])
  })

  it('should not patch a public event from an unscoped acknowledgement', async () => {
    const event = { entries: 1, id: 'event-1', name: 'Public Name' }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return { events: useAtomValue(eventsAtom) }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', subscribed: true }),
      })
    })

    await waitFor(() => expect(result.current.events).toEqual([event]))
  })

  it('should authenticate over websocket message when token is available', async () => {
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    expect(global.WebSocket).toHaveBeenCalledWith('wss://example.invalid/ws')

    act(() => {
      mockWebSocketInstance.onopen?.({} as Event)
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'authenticate', token: 'id-token' })
    )
  })

  it('should close and stop reconnecting when authentication fails', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    expect(global.WebSocket).toHaveBeenCalledWith('wss://example.invalid/ws')

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ error: 'Unauthorized', ok: false, status: 401 }),
      })
    })

    expect(mockWebSocketInstance.close).toHaveBeenCalled()

    act(() => {
      mockWebSocketInstance.onclose?.({} as CloseEvent)
      vi.runOnlyPendingTimers()
    })

    expect(global.WebSocket).toHaveBeenCalledTimes(1)
  })

  it('should subscribe to event channel when subscribeEvent is called', async () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })
    openAuthenticated()

    act(() => {
      result.current.subscribeEvent('event-1')
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'event', eventId: 'event-1' })
    )
  })

  it('subscribes to a participant registration and applies matching patches', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribeRegistration('event-1', 'registration-1', 'edit-token', listener)
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({
        action: 'subscribe',
        channel: 'registration',
        eventId: 'event-1',
        registrationId: 'registration-1',
        token: 'edit-token',
      })
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          patch: { paidAt: '2026-05-03T08:00:00.000Z', paymentStatus: 'SUCCESS' },
          registrationId: 'registration-1',
          scope: 'participant:registration-patch',
        }),
      })
    })

    expect(listener).toHaveBeenCalledWith({ paidAt: new Date('2026-05-03T08:00:00.000Z'), paymentStatus: 'SUCCESS' })
  })

  it('ignores participant registration patches for another registration', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribeRegistration('event-1', 'registration-1', 'edit-token', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          patch: { paymentStatus: 'SUCCESS' },
          registrationId: 'registration-2',
          scope: 'participant:registration-patch',
        }),
      })
    })

    expect(listener).not.toHaveBeenCalled()
  })

  it('subscribes an anonymous reader to a public start list and applies the rows it brings', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'public-event', eventId: 'event-1' })
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          available: true,
          eventId: 'event-1',
          participants: [
            {
              class: 'ALO',
              dog: { name: 'Aapo', regNo: 'REG1' },
              group: { date: '2026-09-11T21:00:00.000Z', key: 'ALO', number: 1 },
            },
          ],
          scope: 'public:start-list',
          version: 200,
        }),
      })
    })

    // The version goes with the rows: the page orders them against its fetches by it (KOE-1516).
    expect(listener).toHaveBeenCalledWith(
      {
        available: true,
        participants: [
          {
            class: 'ALO',
            dog: { name: 'Aapo', regNo: 'REG1' },
            group: { date: '2026-09-12', key: 'ALO', number: 1 },
          },
        ],
      },
      200,
      'event-1'
    )
  })

  // A Lambda of the previous deploy: the event's patches must not answer for it (KOE-1520).
  it('passes on rows that do not say whether the list is available as nothing to apply', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', participants: [], scope: 'public:start-list', version: 300 }),
      })
    })

    expect(listener).toHaveBeenCalledWith(undefined, 300, 'event-1')
  })

  it('passes on a message without a usable version as unversioned', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          available: false,
          eventId: 'event-1',
          participants: [],
          scope: 'public:start-list',
          version: 'soon',
        }),
      })
    })

    expect(listener).toHaveBeenCalledWith({ available: false, participants: [] }, undefined, 'event-1')
  })

  it('passes on a start list that did not fit in one message as nothing to apply', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', scope: 'public:start-list', stale: true, version: 300 }),
      })
    })

    expect(listener).toHaveBeenCalledWith(undefined, 300, 'event-1')
  })

  it('ignores a start list message that carries neither rows nor a request to fetch them', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', scope: 'public:start-list', version: 300 }),
      })
    })

    expect(listener).not.toHaveBeenCalled()
  })

  it('ignores a start list for another event', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', listener)
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-2', participants: [], scope: 'public:start-list' }),
      })
    })

    expect(listener).not.toHaveBeenCalled()
  })

  it('re-sends the public start list subscription after a reconnect, and not after unsubscribing', () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      result.current.subscribePublicStartList('event-1', vi.fn())
    })
    mockWebSocketInstance.send.mockClear()

    act(() => {
      mockWebSocketInstance.onopen?.()
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'public-event', eventId: 'event-1' })
    )

    act(() => {
      result.current.unsubscribePublicStartList()
    })
    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'unsubscribe', channel: 'public-event' })
    )
    mockWebSocketInstance.send.mockClear()

    act(() => {
      mockWebSocketInstance.onopen?.()
    })

    expect(mockWebSocketInstance.send).not.toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'public-event', eventId: 'event-1' })
    )
  })

  it('should subscribe to admin channel when subscribeAdmin is called', async () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })
    openAuthenticated()

    act(() => {
      result.current.subscribeAdmin()
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(JSON.stringify({ action: 'subscribe', channel: 'admin' }))
  })

  it('should notify audit record subscribers', () => {
    const listener = vi.fn()
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })
    result.current.subscribeAuditRecords(listener)

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          record: {
            auditKey: 'event:event-1',
            message: 'changed',
            timestamp: '2026-07-14T12:00:00.000Z',
            user: 'admin',
          },
          scope: 'admin:audit-record',
        }),
      })
    })

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ auditKey: 'event:event-1', timestamp: new Date('2026-07-14T12:00:00.000Z') })
    )
  })

  it('should send unsubscribe on unsubscribeEvent call', () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })
    openAuthenticated()

    act(() => {
      result.current.subscribeEvent('event-1')
    })

    act(() => {
      result.current.unsubscribeEvent()
    })

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(JSON.stringify({ action: 'unsubscribe', channel: 'event' }))
  })

  it('should not re-send event subscription after unsubscribe and reconnect', () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    openAuthenticated()
    act(() => {
      result.current.subscribeEvent('event-1')
    })
    act(() => {
      result.current.unsubscribeEvent()
    })

    mockWebSocketInstance.send.mockClear()

    openAuthenticated()

    expect(mockWebSocketInstance.send).not.toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'event', eventId: 'event-1' })
    )
  })

  it('should re-send event subscription after reconnect', () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    openAuthenticated()
    act(() => {
      result.current.subscribeEvent('event-1')
    })
    mockWebSocketInstance.send.mockClear()

    // Simulate reconnect: onopen fires again
    openAuthenticated()

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'event', eventId: 'event-1' })
    )
  })

  it('should re-send admin subscription after reconnect', () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    openAuthenticated()
    act(() => {
      result.current.subscribeAdmin()
    })
    mockWebSocketInstance.send.mockClear()

    // Simulate reconnect: onopen fires again
    openAuthenticated()

    expect(mockWebSocketInstance.send).toHaveBeenCalledWith(JSON.stringify({ action: 'subscribe', channel: 'admin' }))
  })

  it('should close websocket on errors', () => {
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      mockWebSocketInstance.onerror?.()
    })

    expect(mockWebSocketInstance.close).toHaveBeenCalledTimes(1)
  })

  it('should close websocket and prevent reconnect on cleanup', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { unmount } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    unmount()
    act(() => {
      mockWebSocketInstance.onclose?.()
      vi.runOnlyPendingTimers()
    })

    expect(mockWebSocketInstance.close).toHaveBeenCalledTimes(1)
    expect(global.WebSocket).toHaveBeenCalledTimes(1)
  })

  it('should reconnect after close while mounted', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    act(() => {
      mockWebSocketInstance.onclose?.()
      vi.advanceTimersByTime(1000)
    })

    expect(global.WebSocket).toHaveBeenCalledTimes(2)
  })

  it('should expose event viewers from websocket messages', async () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          scope: 'admin:event-viewers',
          viewers: [{ name: 'Payload User', userId: 'user-2' }],
        }),
      })
    })

    expect(result.current.viewers).toEqual([{ name: 'Payload User', userId: 'user-2' }])
  })

  it('should still resolve legacy string event viewer payloads from admin users', async () => {
    const { result } = renderHook(() => useWebSocket(), { wrapper: wrapperWithToken('id-token') })

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          scope: 'admin:event-viewers',
          viewers: ['user-2'],
        }),
      })
    })

    expect(result.current.viewers).toEqual([{ name: 'User Two', userId: 'user-2' }])
  })

  it('should update admin events from scoped admin event patch messages', async () => {
    const event: Partial<DogEvent> = {
      classes: [],
      endDate: '2026-01-02',
      eventType: 'NOME-B',
      id: 'event-1',
      judges: [{ id: 1, name: 'Old Judge', official: true }],
      organizer: { id: 'org-1', name: 'Organizer' },
      startDate: '2026-01-01',
    }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventsAtom, [asDogEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          events: useAtomValue(adminEventsAtom),
          recentlyUpdated: useAtomValue(recentlyUpdatedAtom),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          judges: [{ id: 2, name: 'New Judge', official: true }],
          scope: 'admin:event-patch',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current.events[0]?.judges?.[0]?.name).toBe('New Judge')
      expect(result.current.recentlyUpdated['admin:event:event-1']).toEqual(expect.any(Number))
    })
  })

  it('reads the days of an admin event patch as day keys and leaves a text that looks like a day alone (KOE-1546, KOE-1547)', async () => {
    const event: Partial<DogEvent> = {
      classes: [],
      endDate: '2026-01-02',
      eventType: 'NOME-B',
      id: 'event-1',
      judges: [],
      organizer: { id: 'org-1', name: 'Organizer' },
      startDate: '2026-01-01',
    }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventsAtom, [asDogEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(adminEventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          // A description the secretary typed, and a published-days list of day keys: strings, as written.
          description: '2024-05-01',
          endDate: '2026-03-14T22:00:00.000Z',
          eventId: 'event-1',
          scope: 'admin:event-patch',
          startDate: '2026-03-09T22:00:00.000Z',
          startNumbersPublished: { ALO: ['2026-03-10'] },
        }),
      })
    })

    await waitFor(() => {
      const updated = result.current[0]
      // A row not yet migrated sends its Finnish midnights; the model holds their days.
      expect(updated?.startDate).toBe('2026-03-10')
      expect(updated?.endDate).toBe('2026-03-15')
      expect(updated?.description).toBe('2024-05-01')
      expect(updated?.startNumbersPublished).toEqual({ ALO: ['2026-03-10'] })
    })
  })

  it('should insert new admin events from scoped admin event patch messages', async () => {
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventsAtom, [])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(adminEventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-2',
          eventType: 'NOME-A',
          judges: [{ id: 2, name: 'New Judge', official: true }],
          organizer: { id: 'org-1', name: 'Organizer' },
          scope: 'admin:event-patch',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current).toHaveLength(1)
      expect(result.current[0]).toEqual(
        expect.objectContaining({ eventType: 'NOME-A', id: 'event-2', organizer: { id: 'org-1', name: 'Organizer' } })
      )
    })
  })

  // A copied or new event arrives over the socket; both lists keep the calendar order a fetch gives
  // them, so it does not sit after next year's events until a reload (KOE-1591).
  describe('keeps the event lists in date order', () => {
    const datedEvent = (id: string, startDate: DayKey, endDate = startDate) => ({
      classes: [],
      endDate,
      eventType: 'NOME-A',
      id,
      judges: [],
      location: 'Somewhere',
      organizer: { id: 'org-1', name: 'Organizer' },
      startDate,
      state: 'confirmed' as const,
    })
    const september = datedEvent('september', '2026-09-01')
    const nextYear = datedEvent('next-year', '2027-01-10')

    const renderLists = () => {
      const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
        return createElement(Provider, {
          children,
          initializeState: ({ set }: TestStore) => {
            set(idTokenAtom, 'id-token')
            set(adminEventsAtom, [asDogEvent(september), asDogEvent(nextYear)])
            set(eventsAtom, [asPublicEvent(september), asPublicEvent(nextYear)])
          },
        })
      }
      return renderHook(
        () => {
          useWebSocket()
          return {
            admin: useAtomValue(adminEventsAtom).map((event) => event.id),
            events: useAtomValue(eventsAtom).map((event) => event.id),
          }
        },
        { wrapper }
      )
    }
    const send = (message: Record<string, unknown>) =>
      act(() => {
        mockWebSocketInstance.onmessage?.({ data: JSON.stringify(message) })
      })

    it('inserts an admin event before the later ones', async () => {
      const { result } = renderLists()
      const { id, ...copied } = datedEvent('copied', '2026-10-21')

      send({ ...copied, eventId: id, scope: 'admin:event-patch' })

      await waitFor(() => expect(result.current.admin).toEqual(['september', 'copied', 'next-year']))
      expect(result.current.events).toEqual(['september', 'copied', 'next-year'])
    })

    it('inserts a public event before the later ones', async () => {
      const { result } = renderLists()
      const { id, ...published } = datedEvent('published', '2026-10-21')

      send({ ...published, eventId: id, scope: 'public:event-patch' })

      await waitFor(() => expect(result.current.events).toEqual(['september', 'published', 'next-year']))
    })

    // A deleted event's later counts patch, from a stale admin tab or a cancellation under it, must
    // not put back a row without its type, dates or organizer (KOE-1648).
    it('leaves a public patch of an event it does not hold out of the list unless it is whole', () => {
      const { result } = renderLists()

      send({
        classes: [],
        entries: 3,
        eventId: 'deleted',
        scope: 'public:event-patch',
        updatedAt: '2026-10-27T10:00:00.000Z',
      })

      expect(result.current.events).toEqual(['september', 'next-year'])
    })

    // The event has gone to another club (KOE-1784). It is no deletion: the public calendar keeps it.
    it('takes an event the secretary has no right to any more off the admin list only', async () => {
      const { result } = renderLists()

      send({ deleted: true, eventId: 'september', scope: 'admin:event-patch' })

      await waitFor(() => expect(result.current.admin).toEqual(['next-year']))
      expect(result.current.events).toEqual(['september', 'next-year'])
    })

    // A save that read the event before it went to another club still sends to the old one.
    it('leaves an admin patch of an event it does not hold out of the list unless it is whole', async () => {
      const { result } = renderLists()

      send({ classes: [], entries: 3, eventId: 'moved', scope: 'admin:event-patch' })
      await act(() => new Promise<void>((resolve) => setTimeout(resolve)))

      expect(result.current.admin).toEqual(['september', 'next-year'])
    })

    it('moves a redated event to its new slot', async () => {
      const { result } = renderLists()

      send({ endDate: '2027-02-01', eventId: 'september', scope: 'admin:event-patch', startDate: '2027-02-01' })

      await waitFor(() => expect(result.current.admin).toEqual(['next-year', 'september']))
      expect(result.current.events).toEqual(['next-year', 'september'])
    })
  })

  // An admin patch of an event the public calendar does not hold yet is inserted there only whole, its
  // days the keys they are (KOE-1547): a day missing or unreadable keeps it out.
  it.each([
    ['both days', { endDate: '2026-03-15', startDate: '2026-03-14' }, 1],
    ['no start', { endDate: '2026-03-15' }, 0],
    ['an unreadable start', { endDate: '2026-03-15', startDate: 'garbage' }, 0],
    ['no end', { startDate: '2026-03-14' }, 0],
    ['an unreadable end', { endDate: 'garbage', startDate: '2026-03-14' }, 0],
  ])('inserts a new event into the public calendar from an admin patch with %s: %s', async (_label, days, count) => {
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventsAtom, [])
          set(eventsAtom, [])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return { admin: useAtomValue(adminEventsAtom), events: useAtomValue(eventsAtom) }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          classes: [],
          eventId: 'event-2',
          eventType: 'NOME-A',
          judges: [],
          location: 'Somewhere',
          organizer: { id: 'org-1', name: 'Organizer' },
          scope: 'admin:event-patch',
          state: 'confirmed',
          ...days,
        }),
      })
    })

    await waitFor(() => expect(result.current.admin).toHaveLength(1))
    expect(result.current.events).toHaveLength(count)
  })

  it('drops an admin event patch when the admin event list failed to load', async () => {
    // The patch has nothing to apply to; it must not turn into an unhandled rejection either.
    const failedLoad = Promise.reject(new Error('admin events failed to load'))
    failedLoad.catch(() => undefined)
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventsAtom, failedLoad as unknown as DogEvent[])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useStore()
      },
      { wrapper }
    )

    await act(async () => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', name: 'Patched', scope: 'admin:event-patch' }),
      })
    })

    expect(result.current.get(adminEventsAtom)).toBe(failedLoad)
    expect(result.current.get(recentlyUpdatedAtom)['admin:event:event-1']).toBeUndefined()
  })

  it('should update public events from scoped public event patch messages', async () => {
    const event = { entries: 1, id: 'event-1', name: 'Old Public Name' }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          events: useAtomValue(eventsAtom),
          recentlyUpdated: useAtomValue(recentlyUpdatedAtom),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          entries: 2,
          eventId: 'event-1',
          scope: 'public:event-patch',
          startDate: '2026-03-09T22:00:00.000Z',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current.events[0]?.entries).toBe(2)
      expect(result.current.events[0]?.startDate).toBe('2026-03-10')
      expect(result.current.recentlyUpdated['public:event:event-1']).toEqual(expect.any(Number))
    })
  })

  it('should remove public events from scoped public draft event patch messages', async () => {
    const event = { entries: 1, id: 'event-1', name: 'Old Public Name', state: 'tentative' as const }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          events: useAtomValue(eventsAtom),
          recentlyUpdated: useAtomValue(recentlyUpdatedAtom),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', scope: 'public:event-patch', state: 'draft' }),
      })
    })

    await waitFor(() => {
      expect(result.current.events).toEqual([])
      expect(result.current.recentlyUpdated['public:event:event-1']).toEqual(expect.any(Number))
    })
  })

  it('should merge public data from scoped admin event patch messages without losing existing fields', async () => {
    const event = {
      entries: 1,
      id: 'event-1',
      name: 'Old Public Name',
      organizer: { id: 'org-1', name: 'Organizer' },
    }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(eventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ entries: 2, eventId: 'event-1', scope: 'admin:event-patch' }),
      })
    })

    await waitFor(() => {
      expect(result.current[0]).toEqual({
        entries: 2,
        id: 'event-1',
        name: 'Old Public Name',
        organizer: { id: 'org-1', name: 'Organizer' },
      })
    })
  })

  it('should not insert partial public data from scoped admin event patch messages', async () => {
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(eventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-2', name: 'Draft Name', scope: 'admin:event-patch' }),
      })
    })

    expect(result.current).toEqual([])
  })

  it('should insert public data from full non-draft scoped admin event patch messages', async () => {
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(eventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          classes: [],
          endDate: '2026-01-02',
          eventId: 'event-2',
          eventType: 'NOME-A',
          judges: [],
          location: 'Helsinki',
          name: 'New Public Event',
          organizer: { id: 'org-1', name: 'Organizer' },
          scope: 'admin:event-patch',
          startDate: '2026-01-01',
          state: 'tentative',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current).toHaveLength(1)
      expect(result.current[0]).toEqual(
        expect.objectContaining({ eventType: 'NOME-A', id: 'event-2', name: 'New Public Event', state: 'tentative' })
      )
    })
  })

  it('should remove public events from scoped admin draft event patch messages', async () => {
    const event = { entries: 1, id: 'event-1', name: 'Old Public Name', state: 'tentative' as const }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(eventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', scope: 'admin:event-patch', state: 'draft' }),
      })
    })

    await waitFor(() => {
      expect(result.current).toEqual([])
    })
  })

  // A delete's public half holds only timestamps besides the mark, since deletedAt is not a public
  // field; an admin's tab reads deletedAt from its own patch (KOE-1648).
  it.each([
    [
      'a public',
      {
        deleted: true,
        eventId: 'event-1',
        modifiedAt: '2026-10-27T10:00:00.000Z',
        scope: 'public:event-patch',
        updatedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
    [
      'an admin',
      {
        deletedAt: '2026-10-27T10:00:00.000Z',
        deletedBy: 'Admin',
        eventId: 'event-1',
        modifiedAt: '2026-10-27T10:00:00.000Z',
        scope: 'admin:event-patch',
        updatedAt: '2026-10-27T10:00:00.000Z',
      },
    ],
  ])('should remove a deleted event from the public events on %s patch', async (_audience, message) => {
    const deleted = { entries: 1, id: 'event-1', name: 'Deleted', state: 'tentative' as const }
    const kept = { entries: 1, id: 'event-2', name: 'Kept', state: 'tentative' as const }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(deleted), asPublicEvent(kept)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          events: useAtomValue(eventsAtom),
          recentlyUpdated: useAtomValue(recentlyUpdatedAtom),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({ data: JSON.stringify(message) })
    })

    await waitFor(() => {
      expect(result.current.events.map(({ id }) => id)).toEqual(['event-2'])
      expect(result.current.recentlyUpdated['public:event:event-1']).toEqual(expect.any(Number))
    })
  })

  it('should not mark unchanged public event patches as recently updated', async () => {
    const event = { entries: 1, id: 'event-1', name: 'Old Public Name' }
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [asPublicEvent(event)])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(recentlyUpdatedAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ entries: 1, eventId: 'event-1', scope: 'public:event-patch' }),
      })
    })

    expect(result.current['public:event:event-1']).toBeUndefined()
  })

  // An event that becomes public arrives whole (`patchEvent` sends the full event then); only such
  // a patch is inserted (KOE-1648).
  it('should insert new public events from scoped public event patch messages', async () => {
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(eventsAtom, [])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return useAtomValue(eventsAtom)
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          classes: [],
          endDate: '2026-03-15',
          entries: 2,
          eventId: 'event-2',
          eventType: 'NOME-A',
          judges: [],
          location: 'Somewhere',
          name: 'New Public Event',
          organizer: { id: 'org-1', name: 'Organizer' },
          scope: 'public:event-patch',
          startDate: '2026-03-14',
          state: 'confirmed',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current).toHaveLength(1)
      expect(result.current[0]).toEqual(
        expect.objectContaining({ entries: 2, eventType: 'NOME-A', id: 'event-2', name: 'New Public Event' })
      )
    })
  })

  it('should apply registration patches from websocket messages', async () => {
    const registration = { id: 'reg-1', notes: 'old' } as Registration
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventRegistrationsAtom('event-1'), [registration])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          recentlyUpdated: useAtomValue(recentlyUpdatedAtom),
          registrations: useAtomValue(adminEventRegistrationsAtom('event-1')),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          // A note that looks like a day stays the text it is; the payment stamp is made a Date.
          patch: [{ id: 'reg-1', notes: '2024-05-01', paidAt: '2026-05-03T08:00:00.000Z' }],
          scope: 'admin:event-registrations',
        }),
      })
    })

    await waitFor(() => {
      expect(result.current.registrations[0]?.notes).toBe('2024-05-01')
      expect(result.current.registrations[0]?.paidAt).toEqual(new Date('2026-05-03T08:00:00.000Z'))
      expect(result.current.recentlyUpdated['admin:registration:reg-1']).toEqual(expect.any(Number))
    })
  })

  // A refund moving on a payment charged twice reaches its own list and leaves the lists alone
  // (KOE-1693); another unfinished row settling costs no open tab a fetch.
  it.each([
    ['a refund on a row off the list', { id: 'reg-2', openRefunds: [] }, 1],
    ['a payment settling on a row off the list', { id: 'reg-2', openPayments: [] }, 0],
    ['a refund on a row on the list', { id: 'reg-1', openRefunds: [] }, 0],
  ])('fetches the payments charged twice again after %s: %s', async (_name, patch, refreshes) => {
    const registration = { id: 'reg-1' } as Registration
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          set(adminEventRegistrationsAtom('event-1'), [registration])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          refreshCount: useAtomValue(adminDuplicatePaymentsRefreshAtom('event-1')),
          registrations: useAtomValue(adminEventRegistrationsAtom('event-1')),
        }
      },
      { wrapper }
    )

    await act(async () => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({ eventId: 'event-1', patch: [patch], scope: 'admin:event-registrations' }),
      })
    })

    await waitFor(() => expect(result.current.refreshCount).toBe(refreshes))
    expect(result.current.registrations.map(({ id }) => id)).toEqual(['reg-1'])
  })

  it('should apply registration patches that arrive while registrations are loading', async () => {
    const registration = { confirmed: false, id: 'reg-1', notes: 'old' } as Registration
    let resolveRegistrations: (value: Registration[]) => void = () => undefined
    const registrationsPromise = new Promise<Registration[]>((resolve) => {
      resolveRegistrations = resolve
    })
    const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
      return createElement(Provider, {
        children,
        initializeState: ({ set }: TestStore) => {
          set(idTokenAtom, 'id-token')
          // Deliberately a pending promise in a Registration[] atom, to cover the loading race
          set(adminEventRegistrationsAtom('event-1'), registrationsPromise as unknown as Registration[])
        },
      })
    }
    const { result } = renderHook(
      () => {
        useWebSocket()
        return {
          registrations: useAtomValue(event1RegistrationsValueAtom),
        }
      },
      { wrapper }
    )

    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          patch: [{ confirmed: true, id: 'reg-1' }],
          scope: 'admin:event-registrations',
        }),
      })
    })

    await act(async () => {
      resolveRegistrations([registration])
      await registrationsPromise
    })

    await waitFor(() => {
      expect(result.current.registrations?.[0]?.confirmed).toBe(true)
    })
  })

  it('should clear viewers when switching to another event via subscribeEvent', async () => {
    mockWebSocketInstance.readyState = WebSocket.OPEN
    const { result } = renderHook(() => useWebSocket(), {
      wrapper: wrapperWithToken('id-token'),
    })

    // First subscribe to event-1 so eventIdRef is set
    act(() => {
      result.current.subscribeEvent('event-1')
    })

    // Receive viewers for event-1
    act(() => {
      mockWebSocketInstance.onmessage?.({
        data: JSON.stringify({
          eventId: 'event-1',
          scope: 'admin:event-viewers',
          viewers: ['user-2'],
        }),
      })
    })

    expect(result.current.viewers).toEqual([{ name: 'User Two', userId: 'user-2' }])

    // Now switch to event-2 — viewers must be cleared immediately
    act(() => {
      result.current.subscribeEvent('event-2')
    })

    expect(result.current.viewers).toEqual([])
  })

  it('should not open a new WebSocket connection when State state changes (e.g. adminUsersAtom update)', async () => {
    // Regression test: adminUsers / currentUser were previously listed in
    // connect's useCallback deps.  Any State update (e.g. adminUsersAtom
    // changing after an event save) produced a new array ref, gave connect a
    // new identity, triggered the useEffect, closed the existing socket and
    // opened a fresh one – causing duplicate WS broadcast messages to be
    // processed and logged multiple times per browser tab.
    const { result } = renderHook(
      () => {
        const setUsers = useSetAtom(adminUsersAtom)
        useWebSocket()
        return { setUsers }
      },
      { wrapper: wrapperWithToken('id-token') }
    )

    await waitFor(() => expect(global.WebSocket).toHaveBeenCalledTimes(1))

    // Simulate adminUsersAtom being updated (e.g. admin user list loaded after
    // an event save triggers a re-render of the hook consumer)
    act(() => {
      result.current.setUsers([{ id: 'user-3', name: 'User Three' }] as User[])
    })

    // connect must remain stable – no second WebSocket should be opened
    expect(global.WebSocket).toHaveBeenCalledTimes(1)
  })

  it('should reconnect and authenticate when token changes after initial connection', async () => {
    const wsInstances: (typeof mockWebSocketInstance)[] = []
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        const instance = {
          close: vi.fn(),
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          onopen: null as (() => void) | null,
          readyState: WebSocket.OPEN,
          send: vi.fn(),
        }
        wsInstances.push(instance)
        return instance
      })
    )

    const { result } = renderHook(
      () => {
        const [token, setToken] = useAtom(idTokenAtom)
        useWebSocket()
        return { setToken, token }
      },
      { wrapper: wrapperWithToken(undefined) }
    )

    await waitFor(() => expect(global.WebSocket).toHaveBeenCalledTimes(1))

    act(() => {
      result.current.setToken('new-token')
    })

    expect(wsInstances[0].close).toHaveBeenCalledTimes(1)
    expect(global.WebSocket).toHaveBeenCalledTimes(2)

    act(() => {
      wsInstances[1].onopen?.()
    })

    expect(wsInstances[1].send).toHaveBeenCalledWith(JSON.stringify({ action: 'authenticate', token: 'new-token' }))
  })

  it('ignores a late authentication failure from the socket that used the previous token', async () => {
    const wsInstances: (typeof mockWebSocketInstance)[] = []
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        const instance = {
          close: vi.fn(),
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          onopen: null as (() => void) | null,
          readyState: WebSocket.OPEN,
          send: vi.fn(),
        }
        wsInstances.push(instance)
        return instance
      })
    )

    const { result } = renderHook(
      () => {
        const [, setToken] = useAtom(idTokenAtom)
        useWebSocket()
        return { setToken }
      },
      { wrapper: wrapperWithToken(undefined) }
    )

    expect(wsInstances).toHaveLength(1)
    const staleOnMessage = wsInstances[0].onmessage

    act(() => {
      result.current.setToken('new-token-stale-test')
    })
    await waitFor(() => expect(wsInstances).toHaveLength(2))

    act(() => {
      staleOnMessage?.({ data: JSON.stringify({ ok: false, status: 401 }) })
    })

    expect(wsInstances[1].close).not.toHaveBeenCalled()

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    act(() => {
      wsInstances[1].onclose?.()
      vi.advanceTimersByTime(1000)
    })

    expect(wsInstances).toHaveLength(3)
  })

  it('should close authenticated socket and clear subscriptions when token is removed', async () => {
    const wsInstances: (typeof mockWebSocketInstance)[] = []
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        const instance = {
          close: vi.fn(),
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          onopen: null as (() => void) | null,
          readyState: WebSocket.OPEN,
          send: vi.fn(),
        }
        wsInstances.push(instance)
        return instance
      })
    )

    const { result } = renderHook(
      () => {
        const [token, setToken] = useAtom(idTokenAtom)
        const websocket = useWebSocket()
        return { setToken, token, websocket }
      },
      { wrapper: wrapperWithToken('id-token') }
    )

    await waitFor(() => expect(global.WebSocket).toHaveBeenCalledTimes(1))

    act(() => {
      result.current.websocket.subscribeAdmin()
      result.current.websocket.subscribeEvent('event-1')
      result.current.setToken(undefined)
    })

    expect(wsInstances[0].close).toHaveBeenCalledTimes(1)
    expect(global.WebSocket).toHaveBeenCalledTimes(2)

    wsInstances[1].send.mockClear()

    act(() => {
      wsInstances[1].onopen?.()
    })

    expect(wsInstances[1].send).not.toHaveBeenCalledWith(JSON.stringify({ action: 'subscribe', channel: 'admin' }))
    expect(wsInstances[1].send).not.toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'event', eventId: 'event-1' })
    )
  })

  it('should keep event subscription while the token atom is pending during token refresh', async () => {
    const wsInstances: (typeof mockWebSocketInstance)[] = []
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        const instance = {
          close: vi.fn(),
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          onopen: null as (() => void) | null,
          readyState: WebSocket.OPEN,
          send: vi.fn(),
        }
        wsInstances.push(instance)
        return instance
      })
    )

    const loadingToken = new Promise<string>(() => undefined)

    const { result } = renderHook(
      () => {
        const setToken = useSetAtom(idTokenAtom)
        const websocket = useWebSocket()
        return { setToken, websocket }
      },
      { wrapper: wrapperWithToken('id-token') }
    )

    await waitFor(() => expect(global.WebSocket).toHaveBeenCalledTimes(1))

    act(() => {
      result.current.websocket.subscribeEvent('event-1')
      // Deliberately a pending promise in the string atom, to model a token refresh in flight
      result.current.setToken(loadingToken as unknown as string)
    })

    expect(wsInstances[0].close).not.toHaveBeenCalled()

    act(() => {
      result.current.setToken('new-token')
    })

    expect(wsInstances[0].close).toHaveBeenCalledTimes(1)
    expect(global.WebSocket).toHaveBeenCalledTimes(2)

    act(() => {
      wsInstances[1].onopen?.()
    })
    act(() => {
      wsInstances[1].onmessage?.({ data: JSON.stringify({ authenticated: true }) })
    })

    expect(wsInstances[1].send).toHaveBeenCalledWith(JSON.stringify({ action: 'authenticate', token: 'new-token' }))
    expect(wsInstances[1].send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', channel: 'event', eventId: 'event-1' })
    )
  })

  it('should not schedule a reconnect when a stale onclose fires after a new connection is already established', () => {
    // Regression test for the React StrictMode double-mount race condition.
    //
    // StrictMode tears down and re-mounts effects synchronously.  The sequence:
    //   1. mount  → connect() → WS1 created, wsRef = WS1
    //   2. cleanup → shouldReconnect=false, WS1.close()
    //   3. re-mount → shouldReconnect=true, connect() → WS2 created, wsRef = WS2
    //   4. WS1.onclose fires asynchronously (close is async)
    //      Before the fix: shouldReconnect===true, schedules connect() → WS3
    //      After  the fix: wsRef.current (WS2) !== ws (WS1) → early return, no WS3
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })

    // Override the shared mock so each construction returns a distinct instance
    const wsInstances: (typeof mockWebSocketInstance)[] = []
    global.WebSocket = asWebSocketConstructor(
      vi.fn(function MockWebSocket() {
        const instance = {
          close: vi.fn(),
          onclose: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onmessage: null as ((e: { data: string }) => void) | null,
          onopen: null as (() => void) | null,
          readyState: WebSocket.CONNECTING,
          send: vi.fn(),
        }
        wsInstances.push(instance)
        return instance
      })
    )

    renderHook(() => useWebSocket(), { wrapper: wrapperWithToken(undefined) })

    // WS1 should now be in wsInstances[0]
    expect(wsInstances).toHaveLength(1)
    const ws1OnClose = wsInstances[0].onclose

    // Legitimate close → reconnect timer fires → WS2 created
    act(() => {
      ws1OnClose?.()
      vi.advanceTimersByTime(1000)
    })
    expect(wsInstances).toHaveLength(2)

    // Stale WS1 onclose fires again (simulates the async close from StrictMode
    // unmount arriving after WS2 is already in wsRef)
    act(() => {
      ws1OnClose?.()
      vi.advanceTimersByTime(1000)
    })

    // No third WebSocket should have been created
    expect(wsInstances).toHaveLength(2)
  })
})
