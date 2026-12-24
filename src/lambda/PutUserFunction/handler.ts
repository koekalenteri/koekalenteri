import type { JsonUser } from '../../types'
import { putUserSchema } from '../../lib/schema/user'
import { getFrontendOrigin } from '../lib/api-gw'
import { authorize, getAndUpdateUserByEmail } from '../lib/auth'
import { normalizeEmail } from '../lib/email'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import { validateBody } from '../lib/request'
import { findUserByEmail, setUserRole } from '../lib/user'
import { publishAdminDataInvalidation } from '../lib/ws/actions'

const userIsAdminFor = (user: JsonUser) =>
  Object.keys(user?.roles ?? {}).filter((orgId) => user?.roles?.[orgId] === 'admin')

const canSetRoleFor = (user: JsonUser, orgId: string) => user.admin || user.roles?.[orgId] === 'admin'

/**
 * Whether the address is the user's own: the same one, or one whose stored row is the user's. An old
 * row may lack an address.
 */
const isOwnEmail = async (user: JsonUser, email: string) =>
  (!!user.email && normalizeEmail(email) === normalizeEmail(user.email)) ||
  (await findUserByEmail(email))?.id === user.id

const putUserLambda = lambda('putUser', async (event) => {
  const user = await authorize(event)
  if (!user) {
    throw httpError(401, 'Unauthorized')
  }
  const adminFor = userIsAdminFor(user)
  if (!adminFor.length && !user?.admin) {
    throw httpError(403, 'Forbidden')
  }
  const item: JsonUser | null = parseJSONWithFallback(event.body)

  for (const orgId of Object.keys(item?.roles ?? {})) {
    if (!canSetRoleFor(user, orgId)) {
      logger.warn('user does not have right to set role', { orgId, targetUserId: item?.id, userId: user.id })
      throw httpError(403, 'Forbidden')
    }
  }

  const { email, roles } = validateBody(putUserSchema, item)
  const roleChanges = Object.entries(roles ?? {})

  // Decided before getAndUpdateUserByEmail, which already writes the name.
  if (roleChanges.length && (await isOwnEmail(user, email))) {
    logger.warn('trying to set own roles', { roles, userId: user.id })
    throw httpError(403, 'Forbidden')
  }

  let newUser = await getAndUpdateUserByEmail(email, { name: item?.name })

  // The origin ends up in the access-granted email as a link, so it must never
  // be taken from the client-controlled Origin header as-is.
  const origin = getFrontendOrigin(event)
  for (const [orgId, role] of roleChanges) {
    newUser = await setUserRole(newUser, orgId, role ?? 'none', user.name, origin)
  }

  await publishAdminDataInvalidation(['users'])

  return response(200, newUser, event)
})

export default putUserLambda
