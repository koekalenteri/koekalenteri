import type { APIGatewayProxyEvent } from 'aws-lambda'
import { authorizeWithMemberOf } from './auth'
import { httpError } from './lambda'

/**
 * The club the request is about, when the caller has a role in it or is an admin: 401, 400 for a request
 * that names none, or 403 otherwise.
 */
export const authorizeOrganizer = async (
  event: APIGatewayProxyEvent,
  organizerId: string | undefined
): Promise<string> => {
  const { user, memberOf } = await authorizeWithMemberOf(event)

  if (!organizerId) throw httpError(400, 'Missing organizerId')
  if (!user.admin && !memberOf.includes(organizerId)) throw httpError(403, 'Forbidden')

  return organizerId
}
