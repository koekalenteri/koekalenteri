import type { JsonConfirmedEvent, RegistrationGroupMove } from '../../types'
import { isDayKey } from '../../lib/day'
import { getFrontendOrigin } from '../lib/api-gw'
import { authorizeWithMemberOf } from '../lib/auth'
import { getAuthorizedEvent } from '../lib/eventAuth'
import { parseJSONWithFallback } from '../lib/json'
import { getParam, httpError, lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import { adminRegistrationResponse, getRegistrationEditToken } from '../lib/registration'
import { moveRegistrationGroups } from '../lib/registrationGroups'

const parseMoves = (json: string | null): RegistrationGroupMove[] => {
  const parsed = parseJSONWithFallback(json, [])
  if (!parsed || !Array.isArray(parsed) || parsed.length === 0) {
    return []
  }
  // Legacy RegistrationGroupInfo payloads may still contain eventId,
  // cancelled, and group.number. Accept those extra fields while cached
  // clients expire; group.number is intentionally ignored, so a legacy item
  // without beforeId uses the move API's append semantics.
  // TODO: Reject legacy RegistrationGroupInfo-only fields after cached clients
  // have expired.
  const filtered: RegistrationGroupMove[] = parsed.filter((move): move is RegistrationGroupMove =>
    Boolean(
      move &&
        typeof move === 'object' &&
        // `position` belongs to transient drag state, not the API command.
        !('position' in move) &&
        typeof move.id === 'string' &&
        move.group &&
        typeof move.group.key === 'string'
    )
  )

  if (filtered.length === 0) {
    logger.error('no valid registration group moves', { moves: parsed.length })
  } else if (filtered.length !== parsed.length) {
    logger.error('invalid registration group moves', { moves: parsed.length, valid: filtered.length })
    return []
  }
  // A move to the reserve or the cancelled list may name no day; a day it names is stored as it came.
  if (filtered.some(({ group }) => group.date && !isDayKey(group.date))) {
    throw httpError(400, { message: 'Bad request: group.date must be a day as yyyy-MM-dd' })
  }
  return filtered
}

const putRegistrationGroupsLambda = lambda('putRegistrationGroups', async (event) => {
  const { user, memberOf } = await authorizeWithMemberOf(event)

  const origin = getFrontendOrigin(event)
  const eventId = getParam(event, 'eventId')
  const moves = parseMoves(event.body)

  if (moves.length === 0) {
    throw httpError(422, 'no groups')
  }

  const authorizedEvent = await getAuthorizedEvent<JsonConfirmedEvent>(user, memberOf, eventId)
  const { confirmedEvent, emails, registrations } = await moveRegistrationGroups({
    event: authorizedEvent,
    moves,
    origin,
    user,
  })

  const items = registrations.map((registration) =>
    adminRegistrationResponse(registration, getRegistrationEditToken(registration))
  )

  return response(200, { classes: confirmedEvent.classes, entries: confirmedEvent.entries, items, ...emails }, event)
})

export default putRegistrationGroupsLambda
