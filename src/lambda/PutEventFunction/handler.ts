import type { JsonConfirmedEvent, JsonUser, Patch } from '../../types'
import { eventBodySchema } from '../../lib/schema/event'
import { authorizeWithMemberOf } from '../lib/auth'
import { getEvent } from '../lib/event'
import { saveEventRequest } from '../lib/eventWorkflow'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, isPatchRequest, lambda, response } from '../lib/lambda'
import { validateBody } from '../lib/request'

const isMemberOfOrganizer = (memberOf: string[], organizerId: string | undefined) =>
  !!organizerId && memberOf.includes(organizerId)

/**
 * A club's members write its events, an admin any event. A stored event without an organizer has no
 * club whose members could change it, so only an admin may, and only by giving it one (KOE-1607).
 */
const isUserForbidden = (
  user: JsonUser,
  memberOf: string[],
  existing: Partial<JsonConfirmedEvent> | undefined,
  item: Patch<JsonConfirmedEvent>
): boolean => {
  if (user.admin) return false
  if (existing && !isMemberOfOrganizer(memberOf, existing.organizer?.id)) return true
  if (item?.organizer?.id && !isMemberOfOrganizer(memberOf, item.organizer.id)) return true

  return false
}

const putEventLambda = lambda('putEvent', async (event) => {
  const { memberOf, user } = await authorizeWithMemberOf(event)

  const timestamp = new Date().toISOString()
  const patchRequest = isPatchRequest(event)

  const item: Patch<JsonConfirmedEvent> = parseJSONWithFallback(event.body)
  validateBody(eventBodySchema, item)

  if (patchRequest && !item.id) {
    throw httpError(400, { message: 'Bad request: PATCH requires id' })
  }

  const existing = item.id ? await getEvent<JsonConfirmedEvent>(item.id) : undefined

  if (isUserForbidden(user, memberOf, existing, item)) {
    throw httpError(403, 'Forbidden')
  }

  const result = await saveEventRequest({
    confirmDrops: event.queryStringParameters?.confirmDrops,
    existing,
    item,
    patchRequest,
    timestamp,
    user,
  })

  // Do not expose the server-owned lock or its token in an admin response.
  const {
    registrationGroupsLock: _registrationGroupsLock,
    registrationPaymentsLock: _registrationPaymentsLock,
    ...responseData
  } = result
  return response(200, responseData, event)
})

export default putEventLambda
