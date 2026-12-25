import { LambdaError } from '../lambda'
import { readPublishedStartList } from '../startList'
import { broadcast } from './broadcast'
import { removeConnection } from './connectionRepository'
import { publicStartListAudience } from './connectionSelectors'

// API Gateway drops a WebSocket message over 128 KiB. A large trial's start list stays well under
// that, but rather than lose the update for the one trial that does not, an oversized message
// degrades into a request to fetch the list again.
const MAX_MESSAGE_BYTES = 120_000

const PUBLIC_START_LIST_SCOPE = 'public:start-list'

const NOTHING_SENT = { attempted: 0, failed: 0, gone: 0, sent: 0 }

/**
 * The list to send, or undefined for an event that is missing or deleted (KOE-1586): the public
 * reader answers those with a 404, and the organizer's write that asked for the broadcast has
 * already landed, so there is nothing to send rather than an error to throw.
 */
const readBroadcastList = async (eventId: string) => {
  try {
    return await readPublishedStartList(eventId)
  } catch (error) {
    if (error instanceof LambdaError && error.status === 404) return undefined
    throw error
  }
}

/**
 * `available` says whether the event has a published list at all, read with the rows and so ordered by
 * the same version: a page must not work it out from the event, whose patches come in any order
 * (KOE-1520). The stale form leaves it out: the fetch it asks for says it by its status.
 */
export const buildPublicStartListPayload = (
  eventId: string,
  { available, participants, version }: Awaited<ReturnType<typeof readPublishedStartList>>
) => {
  const payload = { available, eventId, participants, scope: PUBLIC_START_LIST_SCOPE, version }
  if (Buffer.byteLength(JSON.stringify(payload)) <= MAX_MESSAGE_BYTES) return payload

  return { eventId, scope: PUBLIC_START_LIST_SCOPE, stale: true, version }
}

/**
 * Sends the published start list to the readers watching this event (KOE-1358). The rows are
 * composed here, on the server, by the same reader as the public fetch (`readPublishedStartList`),
 * so nothing beyond the published truth leaves the Lambda.
 *
 * The subscriber lookup comes first, so an event nobody is watching costs the query and nothing
 * else. Then the event and its registrations are read again, consistently: the caller's copy was
 * read before its own write, and a save that ran beside it may have changed what is published
 * since (KOE-1516).
 *
 * Two senders working at once can deliver in either order, so every message carries `version`, the
 * server time taken just before those reads. A reader keeps the highest version it has seen: the
 * highest one read after every write that has a broadcast behind it.
 *
 * Rejects when the lookup or the read fails; callers publish through `publishPublicStartList` or
 * `publishPublicStartListStrict` in `actions.ts`.
 */
export const sendPublicStartList = async (eventId: string) => {
  const audience = await publicStartListAudience(eventId)
  if (!audience.length) return NOTHING_SENT

  // A start list that is not available is published as empty rather than skipped: unpublishing has
  // to take the rows away from the readers who already have them.
  const list = await readBroadcastList(eventId)
  if (!list) return NOTHING_SENT

  const payload = buildPublicStartListPayload(eventId, list)

  return broadcast({
    audience: () => Promise.resolve(audience),
    buildPayload: () => payload,
    onGoneConnection: async (id) => {
      await removeConnection(id)
    },
  })
}
