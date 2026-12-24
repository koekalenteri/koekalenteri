import { check, pipe, record, unknown } from 'valibot'
import { USER_ROLES } from '../../types'
import { maybe, objectOf, oneOf, str } from './common'

/** A role in an organization, or `none`, which takes the role away. */
const role = oneOf([...USER_ROLES, 'none'])

/** The role one user is given in one organization. */
export const setRoleSchema = objectOf({
  orgId: str,
  role,
  userId: str,
})

/** Roles by organization; a null role takes the role away like `none`. */
const roles = pipe(
  unknown(),
  // A record takes an array too, and would read its indexes as organizations.
  check((value) => !Array.isArray(value), 'must be an object'),
  record(str, maybe(role), 'must be an object')
)

/**
 * A user added by address, with a name for a new one. The client sends a whole user, so the keys not
 * named here are let through and not read.
 */
export const putUserSchema = objectOf({
  email: str,
  name: maybe(str),
  roles: maybe(roles),
})
