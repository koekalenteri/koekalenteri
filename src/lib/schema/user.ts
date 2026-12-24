import { record } from 'valibot'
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

/**
 * A user added by address, with the roles by organization; a null role takes the role away like
 * `none`. The client sends a whole user, so the keys not named here are let through and not read.
 */
export const putUserSchema = objectOf({
  email: str,
  roles: maybe(record(str, maybe(role), 'must be an object')),
})
