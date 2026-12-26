import type { EventDateSortKey } from '../lib/event'
import type {
  AdminDataCollection,
  AuditRecord,
  DogEvent,
  JsonEventPatch,
  JsonPublicRegistration,
  JsonRegistration,
  Patch,
  PublicDogEvent,
  PublicStartList,
  Registration,
} from '../types'
import { isValid } from 'date-fns/isValid'
import { useAtomValue, useSetAtom } from 'jotai'
import { unwrap, useAtomCallback } from 'jotai/utils'
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getEmailTemplates } from '../api/email'
import { getEventTypes } from '../api/eventType'
import { getJudges } from '../api/judge'
import { getLocations } from '../api/location'
import { getOfficials } from '../api/official'
import { getAdminOrganizers } from '../api/organizer'
import { getUsers } from '../api/user'
import { compareByLocalizedString } from '../lib/client/sort'
import { isDayKey } from '../lib/day'
import { compareEventsByDate, sanitizeDogEvent } from '../lib/event'
import { collectionResponseCursor, collectionSince, reconcileCollection } from '../lib/incremental'
import { getIdTokenDiagnostics } from '../lib/token'
import { applyPatch, applyPatchesById, applyPatchOrInsert, getPatchChangedIds, parseJSON } from '../lib/utils'
import { toAuditRecord, toDogEvent, toPublicDogEvent, toPublicRegistration, toRegistration } from '../lib/wire'
import { adminEmailTemplatesAtom, fetchEmailTemplates } from '../pages/admin/state/emailTemplates'
import { rereadHeldAdminEventsAtom } from '../pages/admin/state/eventScope'
import { adminEventsAtom } from '../pages/admin/state/events'
import { adminEventTypesAtom } from '../pages/admin/state/eventTypes'
import { adminJudgesAtom } from '../pages/admin/state/judges'
import { adminLocationsAtom } from '../pages/admin/state/locations'
import { adminOfficialsAtom } from '../pages/admin/state/officials'
import { adminOrganizersAtom } from '../pages/admin/state/organizers'
import {
  adminDuplicatePaymentsRefreshAtom,
  adminEventRegistrationsAtom,
} from '../pages/admin/state/registrations/atoms'
import { adminUsersAtom } from '../pages/admin/state/user'
import { websocketAdminUsersAtom } from '../pages/admin/state/user/derivedAtoms'
import { validIdTokenAtom } from '../pages/state'
import { eventsAtom } from '../pages/state/events/atoms'
import { useMarkRecentlyUpdated } from '../pages/state/recentUpdates'
import { userAtom } from '../pages/state/user/derivedAtoms'
import { WS_API_URL } from '../routeConfig'

const RECONNECT_INTERVAL = 1000
// API Gateway closes a WebSocket after 10 minutes without traffic, and every reconnect used to
// invoke two lambdas. Any client->server message resets the timer, so one ping well inside the
// window keeps the connection up. It is answered with `{ pong: true }`.
const KEEPALIVE_INTERVAL = 480_000
// A phone waking from sleep holds a socket that is dead but not closed: no close fires until a send
// fails, so the wake sends a ping and replaces the socket if this passes with nothing received. A warm
// connection answers in about 100 ms; a false alarm costs one reconnect and its re-read.
const WAKE_PROBE_TIMEOUT = 5000
const validIdTokenValueAtom = unwrap(validIdTokenAtom, (previous) => previous)
const websocketAdminUsersValueAtom = unwrap(websocketAdminUsersAtom, (previous) => previous ?? [])
const userValueAtom = unwrap(userAtom, (previous) => previous)

interface WebSocketHandlers {
  connectionId: number
  handleMessage: (data: unknown) => void
  isCurrent: () => boolean
  onOpen: () => void
  onReconnect: (delay: number) => void
  resendSubscriptions: (socket: WebSocket) => void
  send: (message: object, socket: WebSocket) => boolean
  shouldReconnect: () => boolean
  socket: WebSocket
  token?: string
}

const configureWebSocket = ({
  connectionId,
  handleMessage,
  isCurrent,
  onOpen,
  onReconnect,
  resendSubscriptions,
  send,
  shouldReconnect,
  socket,
  token,
}: WebSocketHandlers) => {
  let keepAlive: ReturnType<typeof globalThis.setInterval> | undefined
  const stopKeepAlive = () => {
    if (keepAlive === undefined) return
    globalThis.clearInterval(keepAlive)
    keepAlive = undefined
  }

  socket.onopen = () => {
    if (!isCurrent()) {
      console.debug('ws: ignored stale open', { connectionId })
      socket.close()
      return
    }

    onOpen()
    keepAlive = globalThis.setInterval(() => send({ action: 'ping' }, socket), KEEPALIVE_INTERVAL)
    if (token) send({ action: 'authenticate', token }, socket)
    else resendSubscriptions(socket)
  }

  socket.onclose = () => {
    stopKeepAlive()
    if (!isCurrent()) {
      console.debug('ws: ignored stale close', { connectionId })
      return
    }
    if (shouldReconnect()) onReconnect(RECONNECT_INTERVAL)
  }

  socket.onerror = () => socket.close()
  socket.onmessage = (event) => {
    if (!isCurrent()) {
      console.debug('ws: ignored stale message', { connectionId })
      return
    }
    try {
      handleMessage(parseJSON(event.data))
    } catch {
      // Ignore invalid messages.
    }
  }
}

const websocketMessageDiagnostics = (message: object) =>
  'token' in message && typeof message.token === 'string'
    ? {
        ...message,
        token:
          'action' in message && message.action === 'authenticate'
            ? getIdTokenDiagnostics(message.token)
            : { present: true },
      }
    : message

const isAdminDataCollection = (value: unknown): value is AdminDataCollection =>
  value === 'emailTemplates' ||
  value === 'eventTypes' ||
  value === 'judges' ||
  value === 'locations' ||
  value === 'officials' ||
  value === 'organizers' ||
  value === 'users'

const eventTypeKey = (item: { eventType: string }) => item.eventType

export const applyRegistrations = (registrations: Registration[], next: Registration[]) => {
  if (registrations === next) return registrations
  return next
}

/**
 * A row off the list joins it only from a patch of a whole, finished registration. Every other patch
 * of such a row is a part of one the secretary has no list row for (an unfinished payment settling, a
 * payment charged twice refunded), and would land on the lists with no dog (KOE-1693).
 */
const isInsertableRegistrationPatch = (patch: Patch<Registration>) => patch.state === 'ready'

export const applyRegistrationPatches = (
  registrations: Registration[],
  patch: Patch<Registration>[]
): Registration[] => {
  const listed = new Set(registrations.map(({ id }) => id))
  return applyPatchesById(
    registrations,
    patch.filter((item) => (item.id && listed.has(item.id)) || isInsertableRegistrationPatch(item))
  )
}

/**
 * Whether a patch tells of a refund on a row off the list: a payment charged twice whose refund moved.
 * Unfinished payments of other rows settle all the time, and no open tab refetches for those.
 */
export const hasUnlistedRefundPatch = (registrations: Registration[], patch: Patch<Registration>[]): boolean => {
  const listed = new Set(registrations.map(({ id }) => id))
  return patch.some(
    (item) =>
      item.id &&
      !listed.has(item.id) &&
      !isInsertableRegistrationPatch(item) &&
      ('openRefunds' in item || 'refundAmount' in item)
  )
}

/**
 * An event list with one websocket patch applied, kept in the calendar order every fetch gives it:
 * an inserted event used to land last and a redated one stayed in its old slot until a reload (KOE-1591).
 */
const patchInDateOrder = <T extends EventDateSortKey, P extends Patch<T>>(
  events: T[],
  eventId: string,
  patch: P,
  insert: boolean
): T[] => {
  const next = insert ? applyPatchOrInsert(events, eventId, patch) : applyPatch(events, eventId, patch)
  // A changed list is already a fresh array, so it sorts in place.
  return next === events ? events : next.sort(compareEventsByDate)
}

const isInsertablePublicEventPatch = (
  patch: Patch<PublicDogEvent>
): patch is Patch<PublicDogEvent> & Pick<PublicDogEvent, 'state'> =>
  patch.state !== undefined &&
  patch.state !== null &&
  patch.state !== 'draft' &&
  !!patch.eventType &&
  !!patch.location &&
  !!patch.organizer?.id &&
  !!patch.organizer.name &&
  isDayKey(patch.startDate) &&
  isDayKey(patch.endDate) &&
  Array.isArray(patch.classes) &&
  Array.isArray(patch.judges)

export const getRegistrationPatchChangedIds = (registrations: Registration[], patch: Patch<Registration>[]): string[] =>
  getPatchChangedIds(registrations, patch)

interface EventViewer {
  userId: string
  name: string
}

/** An event patch as the server sends it: the event's fields on the wire, beside the address. */
type EventPatchMessage = { scope?: string } & JsonEventPatch

/**
 * How a patch lands on an event list. `deleted` takes the event off it: a deleted one off the public
 * events, as a reverted draft goes, and one given to another club off the admin list (KOE-1784). Only a
 * whole event is inserted, so a later patch of a removed one cannot put back a partial row (KOE-1648).
 */
interface EventPatchOptions {
  deleted: boolean
  insert: boolean
}

const getViewerPayloads = (viewers: unknown[]): EventViewer[] =>
  viewers
    .map((viewer) => {
      if (typeof viewer === 'string') {
        return { name: viewer, userId: viewer }
      }

      if (!viewer || typeof viewer !== 'object') {
        return undefined
      }

      const { name, userId } = viewer as Partial<EventViewer>
      if (typeof userId !== 'string') {
        return undefined
      }

      return { name: typeof name === 'string' && name.trim() ? name : userId, userId }
    })
    .filter((viewer): viewer is EventViewer => !!viewer)

const mapEventViewers = (
  viewers: EventViewer[],
  adminUsers: Array<{ id: string; name?: string }>,
  currentUser?: { id: string; name?: string }
) => {
  const usersById = new Map(adminUsers.map((user) => [user.id, user] as const))
  if (currentUser?.id) {
    usersById.set(currentUser.id, currentUser)
  }

  return viewers.map((viewer) => ({
    name: viewer.name === viewer.userId ? (usersById.get(viewer.userId)?.name ?? viewer.name) : viewer.name,
    userId: viewer.userId,
  }))
}

export const applyViewers = (current: EventViewer[], next: EventViewer[]) => {
  if (
    current.length === next.length &&
    current.every((viewer, index) => viewer.userId === next[index]?.userId && viewer.name === next[index]?.name)
  ) {
    return current
  }

  return next
}

// ── Context ──────────────────────────────────────────────────────────────────

/**
 * Receives the published start list of the subscribed event, its rows with whether the event has a
 * published list at all (KOE-1520), or `undefined` when it has to be fetched instead: the rows did not
 * fit in one message, the message came from a backend that does not say whether the list is available,
 * or the subscription was just acknowledged, so a read started now misses nothing sent before it and
 * anything later arrives here. `version` is the server time the rows were read (KOE-1516), `undefined`
 * from a backend that sends none. `eventId` is the event the message was addressed to, which a
 * listener replaced on render may no longer be watching. Ordering is the listener's job, since it also
 * orders its own fetches against the messages.
 */
export type PublicStartListListener = (
  list: Omit<PublicStartList, 'version'> | undefined,
  version: number | undefined,
  eventId: string
) => void

export interface WebSocketContextValue {
  viewers: EventViewer[]
  subscribeAdmin: () => void
  subscribeEvent: (eventId: string) => void
  subscribePublicStartList: (eventId: string, listener: PublicStartListListener) => void
  subscribeRegistration: (
    eventId: string,
    registrationId: string,
    editToken: string,
    listener: (patch: Patch<Registration>) => void
  ) => void
  unsubscribeEvent: () => void
  unsubscribePublicStartList: () => void
  unsubscribeRegistration: () => void
  subscribeAuditRecords: (listener: (record: AuditRecord) => void) => () => void
}

export const WebSocketContext = createContext<WebSocketContextValue | null>(null)

// ── Hook ─────────────────────────────────────────────────────────────────────

export const useWebSocket = () => {
  const resolvedIdToken = useAtomValue(validIdTokenValueAtom)
  const adminUsers = useAtomValue(websocketAdminUsersValueAtom)
  const resolvedCurrentUser = useAtomValue(userValueAtom)
  const markRecentlyUpdated = useMarkRecentlyUpdated()
  const rereadHeldAdminEvents = useSetAtom(rereadHeldAdminEventsAtom)
  const shouldReconnectRef = useRef(true)

  // Subscription state — persisted across reconnects
  const adminSubscribedRef = useRef(false)
  const adminAckConnectionRef = useRef<number | undefined>(undefined)
  const eventIdRef = useRef<string | undefined>(undefined)
  const registrationSubscriptionRef = useRef<
    | {
        editToken: string
        eventId: string
        listener: (patch: Patch<Registration>) => void
        registrationId: string
      }
    | undefined
  >(undefined)
  const publicStartListRef = useRef<{ eventId: string; listener: PublicStartListListener } | undefined>(undefined)
  const rawViewersRef = useRef<EventViewer[]>([])
  const auditRecordListenersRef = useRef(new Set<(record: AuditRecord) => void>())
  const adminDataCursorsRef = useRef<Partial<Record<AdminDataCollection, number | null>>>({})

  // Mutable refs for values only needed inside callbacks
  const idTokenRef = useRef<string | undefined>(undefined)
  const adminUsersRef = useRef<Array<{ id: string; name?: string }>>([])
  const currentUserRef = useRef<{ id: string; name?: string } | undefined>(undefined)
  const authFailedTokenRef = useRef<string | undefined>(undefined)
  /** The socket the server has said it knows the user of. Another socket, also a new one, is not it. */
  const authenticatedSocketRef = useRef<WebSocket | undefined>(undefined)

  const currentUser = resolvedCurrentUser?.id ? resolvedCurrentUser : undefined
  const idToken = resolvedIdToken

  idTokenRef.current = idToken
  adminUsersRef.current = adminUsers
  currentUserRef.current = currentUser

  const setPublicEvents = useAtomCallback(
    useCallback(
      (get, set, eventId: string, patch: Patch<PublicDogEvent>, { deleted, insert }: EventPatchOptions) => {
        const events = get(eventsAtom)

        if (patch.state === 'draft' || deleted) {
          const next = events.filter((event) => event.id !== eventId)
          if (next.length === events.length) return

          markRecentlyUpdated('public:event', eventId)
          set(eventsAtom, next)
          return
        }

        const next = patchInDateOrder(events, eventId, patch, insert)
        if (next !== events) markRecentlyUpdated('public:event', eventId)
        set(eventsAtom, next)
      },
      [markRecentlyUpdated]
    )
  )
  const setAdminEvents = useAtomCallback(
    useCallback(
      async (get, set, eventId: string, patch: Patch<DogEvent>, { deleted, insert }: EventPatchOptions) => {
        try {
          await get(adminEventsAtom)
        } catch {
          return
        }
        let changed = false
        // An update, so the patch lands on the list of the current fetch, even one still pending
        await set(adminEventsAtom, (events) => {
          if (deleted) return events.filter((event) => event.id !== eventId)

          const next = patchInDateOrder(events, eventId, patch, insert)
          changed = next !== events
          return next
        })
        if (changed) markRecentlyUpdated('admin:event', eventId)
      },
      [markRecentlyUpdated]
    )
  )
  const patchRegistrations = useAtomCallback(
    useCallback(
      async (get, set, nextEventId: string, patch: Patch<Registration>[]) => {
        let registrations: Registration[]
        try {
          registrations = await get(adminEventRegistrationsAtom(nextEventId))
        } catch {
          return
        }

        const next = applyRegistrationPatches(registrations, patch)
        if (next !== registrations) {
          for (const registrationId of getRegistrationPatchChangedIds(registrations, patch)) {
            markRecentlyUpdated('admin:registration', registrationId)
          }
        }

        set(adminEventRegistrationsAtom(nextEventId), next)
        if (hasUnlistedRefundPatch(registrations, patch)) {
          set(adminDuplicatePaymentsRefreshAtom(nextEventId), (count) => count + 1)
        }
      },
      [markRecentlyUpdated]
    )
  )
  const refreshAdminData = useAtomCallback(
    useCallback(async (get, set, collections: AdminDataCollection[], token: string) => {
      await Promise.all(
        collections.map(async (collection) => {
          switch (collection) {
            case 'users': {
              const current = await get(adminUsersAtom)
              const since = collectionSince(current, adminDataCursorsRef.current.users)
              const response = since ? await getUsers(token, undefined, since) : await getUsers(token)
              adminDataCursorsRef.current.users = collectionResponseCursor(response)
              await set(adminUsersAtom, (latest) => reconcileCollection(latest, response))
              break
            }
            case 'organizers':
              await set(
                adminOrganizersAtom,
                [...(await getAdminOrganizers(token))].sort(compareByLocalizedString('name'))
              )
              break
            // Refreshed weekly and never edited, so there is nothing incremental to reconcile.
            case 'locations':
              await set(adminLocationsAtom, [...(await getLocations(token))].sort(compareByLocalizedString('name')))
              break
            case 'judges': {
              const current = await get(adminJudgesAtom)
              const since = collectionSince(current, adminDataCursorsRef.current.judges)
              const response = since ? await getJudges(token, undefined, undefined, since) : await getJudges(token)
              adminDataCursorsRef.current.judges = collectionResponseCursor(response)
              await set(adminJudgesAtom, (latest) =>
                reconcileCollection(latest, response).sort(compareByLocalizedString('name'))
              )
              break
            }
            case 'officials': {
              const current = await get(adminOfficialsAtom)
              const since = collectionSince(current, adminDataCursorsRef.current.officials)
              const response = since
                ? await getOfficials(token, undefined, undefined, since)
                : await getOfficials(token)
              adminDataCursorsRef.current.officials = collectionResponseCursor(response)
              await set(adminOfficialsAtom, (latest) =>
                reconcileCollection(latest, response).sort(compareByLocalizedString('name'))
              )
              break
            }
            case 'eventTypes': {
              const current = await get(adminEventTypesAtom)
              const since = collectionSince(current, adminDataCursorsRef.current.eventTypes)
              const response = since
                ? await getEventTypes(token, undefined, undefined, since)
                : await getEventTypes(token)
              adminDataCursorsRef.current.eventTypes = collectionResponseCursor(response)
              await set(adminEventTypesAtom, (latest) =>
                reconcileCollection(latest, response, eventTypeKey).sort(compareByLocalizedString('eventType'))
              )
              break
            }
            case 'emailTemplates': {
              const current = await get(adminEmailTemplatesAtom)
              const since = collectionSince(current, adminDataCursorsRef.current.emailTemplates)
              const response = since
                ? await getEmailTemplates(token, undefined, since)
                : await fetchEmailTemplates(token)
              adminDataCursorsRef.current.emailTemplates = collectionResponseCursor(response)
              await set(adminEmailTemplatesAtom, (latest) =>
                reconcileCollection(latest, response).sort(compareByLocalizedString('id'))
              )
              break
            }
          }
        })
      )
    }, [])
  )

  const [viewers, setViewers] = useState<EventViewer[]>([])
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimeoutRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null)
  const wakeProbeTimeoutRef = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const reconnectAttempts = useRef(0)
  const connectionSequenceRef = useRef(0)
  const previousTokenRef = useRef<string | undefined>(idTokenRef.current)
  const tokenEffectInitializedRef = useRef(false)

  const resolvedViewers = useMemo(
    () => mapEventViewers(rawViewersRef.current, adminUsers, currentUser),
    [adminUsers, currentUser]
  )

  const sendIfOpen = useCallback((msg: object, socket = wsRef.current) => {
    if (socket?.readyState === WebSocket.OPEN) {
      const payload = JSON.stringify(msg)
      console.debug('ws: send', websocketMessageDiagnostics(msg))
      socket.send(payload)
      return true
    }
    console.debug('ws: send skipped, socket not open', {
      message: websocketMessageDiagnostics(msg),
      readyState: socket?.readyState,
    })
    return false
  }, [])

  /**
   * For the channels that need a role. The server handles the messages of a socket side by side, so
   * one sent before the authentication is answered is refused with 403 (KOE-1777). Nothing is lost
   * by not sending it: the answer sends every subscription the page holds by then.
   */
  const sendIfAuthenticated = useCallback(
    (msg: object) => authenticatedSocketRef.current === wsRef.current && sendIfOpen(msg),
    [sendIfOpen]
  )

  const resendActiveSubscriptions = useCallback(
    (socket = wsRef.current) => {
      if (adminSubscribedRef.current) {
        sendIfOpen({ action: 'subscribe', channel: 'admin' }, socket)
      }
      if (eventIdRef.current) {
        sendIfOpen({ action: 'subscribe', channel: 'event', eventId: eventIdRef.current }, socket)
      }
      const publicStartList = publicStartListRef.current
      if (publicStartList) {
        sendIfOpen({ action: 'subscribe', channel: 'public-event', eventId: publicStartList.eventId }, socket)
      }
      const registration = registrationSubscriptionRef.current
      if (registration) {
        sendIfOpen(
          {
            action: 'subscribe',
            channel: 'registration',
            eventId: registration.eventId,
            registrationId: registration.registrationId,
            token: registration.editToken,
          },
          socket
        )
      }
    },
    [sendIfOpen]
  )

  const subscribeAdmin = useCallback(() => {
    adminSubscribedRef.current = true
    sendIfAuthenticated({ action: 'subscribe', channel: 'admin' })
  }, [sendIfAuthenticated])

  const subscribeEvent = useCallback(
    (eventId: string) => {
      const previous = eventIdRef.current
      console.debug('ws:event subscribe requested', { eventId, previous })
      if (previous && previous !== eventId) {
        rawViewersRef.current = []
        setViewers([])
      }
      eventIdRef.current = eventId
      const sent = sendIfAuthenticated({ action: 'subscribe', channel: 'event', eventId })
      console.debug('ws:event subscribe state updated', { eventId, sent })
    },
    [sendIfAuthenticated]
  )

  const unsubscribeEvent = useCallback(() => {
    const eventId = eventIdRef.current
    console.debug('ws:event unsubscribe requested', { eventId })
    if (!eventId) return
    const sent = sendIfOpen({ action: 'unsubscribe', channel: 'event' })
    eventIdRef.current = undefined
    rawViewersRef.current = []
    setViewers([])
    console.debug('ws:event unsubscribe state cleared', { eventId, sent })
  }, [sendIfOpen])

  const subscribePublicStartList = useCallback(
    (eventId: string, listener: PublicStartListListener) => {
      publicStartListRef.current = { eventId, listener }
      sendIfOpen({ action: 'subscribe', channel: 'public-event', eventId })
    },
    [sendIfOpen]
  )

  const unsubscribePublicStartList = useCallback(() => {
    if (!publicStartListRef.current) return
    sendIfOpen({ action: 'unsubscribe', channel: 'public-event' })
    publicStartListRef.current = undefined
  }, [sendIfOpen])

  const subscribeRegistration = useCallback(
    (eventId: string, registrationId: string, editToken: string, listener: (patch: Patch<Registration>) => void) => {
      registrationSubscriptionRef.current = { editToken, eventId, listener, registrationId }
      sendIfOpen({ action: 'subscribe', channel: 'registration', eventId, registrationId, token: editToken })
    },
    [sendIfOpen]
  )

  const unsubscribeRegistration = useCallback(() => {
    if (!registrationSubscriptionRef.current) return
    sendIfOpen({ action: 'unsubscribe', channel: 'registration' })
    registrationSubscriptionRef.current = undefined
  }, [sendIfOpen])

  const subscribeAuditRecords = useCallback((listener: (record: AuditRecord) => void) => {
    auditRecordListenersRef.current.add(listener)
    return () => auditRecordListenersRef.current.delete(listener)
  }, [])

  const handleEventPatchMessage = useCallback(
    ({ deleted, eventId, scope, ...patch }: EventPatchMessage) => {
      if (scope === 'admin:event-patch') {
        // The wire patch carries the event's fields as the server wrote them; the typed boundary
        // (`lib/wire.ts`) makes the named dates Dates, and only those.
        const eventPatch = toDogEvent(patch)
        // The club comes with a whole event only. A save that read the event before it was given to
        // another club still sends its part of it to the former one, whose list no longer holds it.
        void setAdminEvents(eventId, eventPatch, { deleted: deleted === true, insert: !!patch.organizer?.id })
        const publicPatch = sanitizeDogEvent(eventPatch)
        if (Object.keys(publicPatch).length > 0) {
          setPublicEvents(eventId, publicPatch, {
            deleted: !!eventPatch.deletedAt,
            insert: isInsertablePublicEventPatch(publicPatch),
          })
        }
        return
      }

      // Only an explicitly scoped message is a patch. Command acknowledgements arrive on the same
      // socket and carry an eventId with no scope -- `{ eventId, subscribed: true }` from an event
      // subscribe would otherwise be written into the public event.
      if (scope === 'public:event-patch') {
        const publicPatch = toPublicDogEvent(patch)
        setPublicEvents(eventId, publicPatch, {
          deleted: deleted === true,
          insert: isInsertablePublicEventPatch(publicPatch),
        })
      }
    },
    [setAdminEvents, setPublicEvents]
  )

  const handleAdminMessage = useCallback(
    (data: any, token: string | undefined): boolean => {
      if (data.scope === 'admin:event-registrations' && data.eventId && Array.isArray(data.patch)) {
        const patches: Patch<JsonRegistration>[] = data.patch
        void patchRegistrations(data.eventId, patches.map(toRegistration))
        return true
      }
      if (data.scope === 'admin:audit-record' && data.record?.auditKey) {
        const record = toAuditRecord(data.record)
        if (isValid(record.timestamp)) for (const listener of auditRecordListenersRef.current) listener(record)
        return true
      }
      if (data.scope === 'admin:data-invalidation' && Array.isArray(data.collections) && token) {
        const collections = data.collections.filter(isAdminDataCollection)
        if (collections.length) void refreshAdminData(collections, token).catch(console.error)
        return true
      }
      if (data.scope !== 'admin:event-viewers' || !data.eventId || !Array.isArray(data.viewers)) return false

      const viewerPayloads = getViewerPayloads(data.viewers)
      rawViewersRef.current = viewerPayloads
      const nextViewers = mapEventViewers(viewerPayloads, adminUsersRef.current, currentUserRef.current)
      setViewers((current) => applyViewers(current, nextViewers))
      return true
    },
    [patchRegistrations, refreshAdminData]
  )

  /**
   * The admin channel is subscribed again on a new connection: every event patch reaches this socket
   * from here on, so a read started now closes what it missed while it was away. The first connection
   * reads nothing, the page has just read. A subscribe sent again on the same connection lost nothing.
   */
  const handleAdminAck = useCallback(
    (data: { adminSubscribed?: unknown }, connectionId: number): boolean => {
      if (data.adminSubscribed !== true) return false
      const previous = adminAckConnectionRef.current
      adminAckConnectionRef.current = connectionId
      if (previous !== undefined && previous !== connectionId) void rereadHeldAdminEvents()
      return true
    },
    [rereadHeldAdminEvents]
  )

  const handlePublicStartListMessage = useCallback((data: any): boolean => {
    const subscription = publicStartListRef.current
    if (!subscription || data.eventId !== subscription.eventId) return false

    // Subscribed: nothing sent before this reached the page and the server sends no state with a
    // subscribe, so the list is fetched (KOE-1523). A scoped message with the flag is not an ack.
    if (data.subscribed === true && !data.scope) {
      subscription.listener(undefined, undefined, subscription.eventId)
      return true
    }
    if (data.scope !== 'public:start-list') return false

    // The rows were composed and sanitized by the server; the typed boundary makes their dates Dates,
    // as for an event patch. `stale` means they did not fit in one message; rows without `available`
    // are from a Lambda of the previous deploy, and a fetch says by its status what they do not.
    const version = typeof data.version === 'number' ? data.version : undefined
    const hasRows = Array.isArray(data.participants)
    if (hasRows && typeof data.available === 'boolean') {
      const participants: JsonPublicRegistration[] = data.participants
      const list = { available: data.available, participants: participants.map(toPublicRegistration) }
      subscription.listener(list, version, subscription.eventId)
    } else if (hasRows || data.stale === true) {
      subscription.listener(undefined, version, subscription.eventId)
    }

    return true
  }, [])

  const handleRefusal = useCallback(
    (data: { ok?: unknown; status?: unknown }, token: string | undefined, ws: WebSocket, connectionId: number) => {
      if (data.ok !== false || (data.status !== 401 && data.status !== 403)) return false

      // The server knows the user and refuses one channel: another club's event, or a role that is
      // gone. The connection and its other subscriptions go on.
      if (data.status === 403 && authenticatedSocketRef.current === ws) {
        console.warn('ws: subscription refused', { connectionId })
        return true
      }

      console.warn('ws: authentication failed', {
        connectionId,
        status: data.status,
        token: token ? getIdTokenDiagnostics(token) : undefined,
      })
      if (token) authFailedTokenRef.current = token
      shouldReconnectRef.current = false
      ws.close()
      return true
    },
    []
  )

  const handleMessageData = useCallback(
    (data: any, token: string | undefined, ws: WebSocket, connectionId: number) => {
      console.debug('ws: ', data)

      if (handleAdminMessage(data, token)) return
      if (handleAdminAck(data, connectionId)) return
      if (handlePublicStartListMessage(data)) return

      const registrationSubscription = registrationSubscriptionRef.current
      if (
        registrationSubscription &&
        data.scope === 'participant:registration-patch' &&
        data.patch &&
        typeof data.patch === 'object' &&
        data.eventId === registrationSubscription.eventId &&
        data.registrationId === registrationSubscription.registrationId
      ) {
        const patch: Patch<JsonRegistration> = data.patch
        registrationSubscription.listener(toRegistration(patch))
        return
      }

      if (data.authenticated === true) {
        console.debug('ws: authentication succeeded', {
          connectionId,
          token: token ? getIdTokenDiagnostics(token) : undefined,
        })
        authFailedTokenRef.current = undefined
        authenticatedSocketRef.current = ws
        resendActiveSubscriptions(ws)
        return
      }

      if (handleRefusal(data, token, ws, connectionId)) return

      if (data.eventId) {
        handleEventPatchMessage(data)
      }
    },
    [
      handleAdminAck,
      handleAdminMessage,
      handleEventPatchMessage,
      handlePublicStartListMessage,
      handleRefusal,
      resendActiveSubscriptions,
    ]
  )

  const clearWakeProbe = useCallback(() => {
    clearTimeout(wakeProbeTimeoutRef.current)
    wakeProbeTimeoutRef.current = undefined
  }, [])

  const connect = useCallback(() => {
    if (!shouldReconnectRef.current) return

    const token = idTokenRef.current
    if (token && authFailedTokenRef.current === token) return

    const connectionId = ++connectionSequenceRef.current
    console.debug('ws: connecting', {
      connectionId,
      token: token ? getIdTokenDiagnostics(token) : undefined,
    })
    const ws = new WebSocket(WS_API_URL)
    wsRef.current = ws
    configureWebSocket({
      connectionId,
      handleMessage: (data) => {
        clearWakeProbe()
        handleMessageData(data, token, ws, connectionId)
      },
      isCurrent: () => wsRef.current === ws,
      onOpen: () => {
        reconnectAttempts.current = 0
      },
      onReconnect: () => {
        const delay = Math.min(30000, RECONNECT_INTERVAL * 2 ** reconnectAttempts.current)
        console.debug('ws: reconnect scheduled', { connectionId, delay })
        reconnectAttempts.current++
        reconnectTimeoutRef.current = globalThis.setTimeout(connect, delay)
      },
      resendSubscriptions: resendActiveSubscriptions,
      send: sendIfOpen,
      shouldReconnect: () => shouldReconnectRef.current,
      socket: ws,
      token,
    })
  }, [clearWakeProbe, handleMessageData, resendActiveSubscriptions, sendIfOpen])

  /** A new connection in place of the current one, which is not waited for: a dead socket may never close. */
  const replaceConnection = useCallback(() => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current)
      reconnectTimeoutRef.current = null
    }

    const previousSocket = wsRef.current
    wsRef.current = null
    previousSocket?.close()

    if (WS_API_URL) {
      connect()
    }
  }, [connect])

  useEffect(() => {
    setViewers((current) => applyViewers(current, resolvedViewers))
  }, [resolvedViewers])

  useEffect(() => {
    shouldReconnectRef.current = true

    if (WS_API_URL) {
      connect()
    }

    return () => {
      shouldReconnectRef.current = false
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current)
        reconnectTimeoutRef.current = null
      }
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [connect])

  useEffect(() => {
    const previousToken = previousTokenRef.current
    const nextToken = idToken

    if (!tokenEffectInitializedRef.current) {
      tokenEffectInitializedRef.current = true
      previousTokenRef.current = nextToken
      return
    }

    if (previousToken === nextToken) return

    console.debug('ws: auth token changed', {
      next: nextToken ? getIdTokenDiagnostics(nextToken) : undefined,
      previous: previousToken ? getIdTokenDiagnostics(previousToken) : undefined,
    })

    previousTokenRef.current = nextToken
    adminDataCursorsRef.current = {
      emailTemplates: null,
      eventTypes: null,
      judges: null,
      officials: null,
      users: null,
    }
    authFailedTokenRef.current = undefined
    shouldReconnectRef.current = true

    if (!nextToken) {
      adminSubscribedRef.current = false
      adminAckConnectionRef.current = undefined
      eventIdRef.current = undefined
      rawViewersRef.current = []
      setViewers([])
    }

    replaceConnection()
  }, [idToken, replaceConnection])

  useEffect(() => {
    const probeOnWake = () => {
      const socket = wsRef.current
      if (document.visibilityState !== 'visible' || socket?.readyState !== WebSocket.OPEN) return
      if (wakeProbeTimeoutRef.current !== undefined) return

      sendIfOpen({ action: 'ping' }, socket)
      wakeProbeTimeoutRef.current = globalThis.setTimeout(() => {
        wakeProbeTimeoutRef.current = undefined
        if (wsRef.current === socket) replaceConnection()
      }, WAKE_PROBE_TIMEOUT)
    }
    document.addEventListener('visibilitychange', probeOnWake)

    return () => {
      document.removeEventListener('visibilitychange', probeOnWake)
      clearWakeProbe()
    }
  }, [clearWakeProbe, replaceConnection, sendIfOpen])

  return {
    subscribeAdmin,
    subscribeAuditRecords,
    subscribeEvent,
    subscribePublicStartList,
    subscribeRegistration,
    unsubscribeEvent,
    unsubscribePublicStartList,
    unsubscribeRegistration,
    viewers,
  }
}
