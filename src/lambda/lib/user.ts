import type { JsonDogEvent, JsonUser, Official, UserRole } from '../../types'
import type { EmailHistoryEntry } from './emailHistory'
import type { PartialJsonJudge } from './judge'
import { nanoid } from 'nanoid'
import { getFixedT } from '../../i18n/lambda'
import { getChangedTopLevelKeys } from '../../lib/diff'
import { KNOWN_TLDS } from '../../lib/domains/topLevelDomains'
import { validEmail } from '../../lib/email'
import { reverseName } from '../../lib/string'
import { scoreUser } from '../../lib/user'
import { mapWithConcurrency } from '../../lib/utils'
import { CONFIG } from '../config'
import { bumpDataVersion } from './dataVersions'
import { sendTemplatedMail } from './email'
import { appendEmailHistory } from './emailHistory'
import { hashIdentity, logger } from './log'
import { readAllEvents, writeEventFields } from './repositories/eventRepository'
import { readOrganizer } from './repositories/organizerRepository'
import { readAllUserLinks } from './repositories/userLinkRepository'
import { queryUsersByEmail, readAllUsers, writeUser, writeUserRoles, writeUsers } from './repositories/userRepository'

const { emailFrom } = CONFIG

const normalizeUserId = (id: string | number | undefined): string | undefined => {
  if (id === undefined || id === null) return undefined
  return String(id)
}

const compressCanonicalMap = (duplicateIdToCanonicalId: Map<string, string>) => {
  const resolveFinalCanonicalId = (id: string): string => {
    const seen = new Set<string>()
    let current = id
    while (duplicateIdToCanonicalId.has(current) && !seen.has(current)) {
      seen.add(current)
      current = duplicateIdToCanonicalId.get(current) as string
    }
    return current
  }

  for (const [duplicateId, canonicalId] of duplicateIdToCanonicalId.entries()) {
    const resolved = resolveFinalCanonicalId(canonicalId)
    if (resolved !== canonicalId) duplicateIdToCanonicalId.set(duplicateId, resolved)
  }
}

type CanonicalUserCandidate = Pick<JsonUser, 'id' | 'roles' | 'officer' | 'judge' | 'admin'> & {
  modifiedAt?: string
}

export const compareUsersForCanonical = (
  a: CanonicalUserCandidate,
  b: CanonicalUserCandidate,
  linkedUserIds?: Set<string>
) => {
  const ds = scoreUser(b, linkedUserIds) - scoreUser(a, linkedUserIds)
  if (ds !== 0) return ds
  const ta = a.modifiedAt ? Date.parse(a.modifiedAt) : 0
  const tb = b.modifiedAt ? Date.parse(b.modifiedAt) : 0
  return tb - ta
}

export const pickCanonicalUserPreferLinked = (users: JsonUser[], linkedUserIds?: Set<string>): JsonUser => {
  return [...users].sort((a, b) => compareUsersForCanonical(a, b, linkedUserIds))[0]
}

export const pickCanonicalUser = (users: JsonUser[]): JsonUser => {
  return pickCanonicalUserPreferLinked(users)
}

export const preferCanonical = (a: JsonUser, b: JsonUser, linkedUserIds?: Set<string>) =>
  pickCanonicalUserPreferLinked([a, b], linkedUserIds)

export function dedupeUsersByEmail<
  T extends {
    id: string
    email?: string
    admin?: boolean
    officer?: unknown[]
    judge?: unknown[]
    roles?: Record<string, unknown>
    modifiedAt?: string
  },
>(users: T[]): T[] {
  const byEmail = new Map<string, T>()

  const shouldReplaceExisting = (existing: T, candidate: T): boolean => {
    const s1 = scoreUser(existing)
    const s2 = scoreUser(candidate)
    if (s2 > s1) return true
    if (s2 < s1) return false
    const t1 = existing.modifiedAt ? Date.parse(existing.modifiedAt) : 0
    const t2 = candidate.modifiedAt ? Date.parse(candidate.modifiedAt) : 0
    return t2 > t1
  }

  for (const u of users) {
    // Some legacy/system users might not have email; keep them and avoid crashing.
    if (!u.email) {
      byEmail.set(`__no_email__:${byEmail.size}`, u)
      continue
    }

    const key = u.email.toLocaleLowerCase()
    const existing = byEmail.get(key)
    if (!existing || shouldReplaceExisting(existing, u)) {
      byEmail.set(key, u)
    }
  }

  return [...byEmail.values()]
}

/** Every user record belongs to this scope: it is what a global admin's cache compares against. */
export const GLOBAL_SCOPE = '*'
/** Admins, judges and officials are part of every caller's user list, whatever their organization. */
export const DIRECTORY_SCOPE = 'directory'

export const userIsMemberOf = (user: Pick<JsonUser, 'roles'>): string[] =>
  Object.keys(user?.roles ?? {}).filter((orgId) => !!user?.roles?.[orgId])

type ScopedUser = Pick<JsonUser, 'admin' | 'judge' | 'officer' | 'roles'>

/**
 * The scopes a user record belongs to, i.e. whose cached user lists contain it.
 *
 * Together with `callerScopes()` this *is* the relevance rule below: a record is relevant to a
 * caller exactly when the two scope sets intersect. The same pair decides which cached lists a
 * record invalidates (see lib/dataVersions.ts), so relevance and versioning cannot drift apart.
 */
export const userScopes = (user: ScopedUser): string[] => [
  GLOBAL_SCOPE,
  ...(user.admin || user.judge?.length || user.officer?.length ? [DIRECTORY_SCOPE] : []),
  ...Object.keys(user.roles ?? {}),
]

/** The scopes a caller's user list is assembled from. */
export const callerScopes = (user: ScopedUser, orgs?: string[]): string[] => {
  if (user.admin) return [GLOBAL_SCOPE]

  const memberOf = userIsMemberOf(user)

  return [DIRECTORY_SCOPE, ...(orgs ? orgs.filter((orgId) => memberOf.includes(orgId)) : memberOf)]
}

export const filterRelevantUsers = (users: JsonUser[], user: JsonUser, orgs: string[]) => {
  const scopes = new Set(callerScopes(user, orgs))

  return users.filter((u) => userScopes(u).some((scope) => scopes.has(scope)))
}

export const getAllUsers = async (): Promise<JsonUser[]> => readAllUsers()

export const findUserByEmail = async (email?: string): Promise<JsonUser | undefined> => {
  if (!email) {
    logger.warn('findUserByEmail called without email')
    return undefined
  }

  // Defensive normalization: DB emails are expected to be stored in lowercase.
  // Callers may pass mixed-case emails (e.g. from external IdPs).
  const normalizedEmail = email.toLocaleLowerCase().trim()

  const users = await queryUsersByEmail(normalizedEmail)

  const activeUsers = users.filter((user) => !user.deletedAt)

  const exact = activeUsers.find((user) => user.email === normalizedEmail)

  // Observability: a missing user is a meaningful condition in several flows.
  // Log a warning to make it visible in CloudWatch while keeping it non-fatal.
  if (!exact) {
    // If we got items back but none match exactly, highlight possible data-normalization issues.
    if (activeUsers.length) {
      logger.error('findUserByEmail: queried users but none matched normalized email', {
        emailHash: hashIdentity(normalizedEmail),
        resultCount: activeUsers.length,
      })
    } else {
      logger.warn('findUserByEmail: user not found', { emailHash: hashIdentity(normalizedEmail) })
    }
  }

  return exact
}

/**
 * @param previous the stored record this write replaces, when there is one. Its scopes are bumped
 * along with the new ones so a user that moves between organizations invalidates both sides.
 * A write that leaves `modifiedAt` alone (a lastSeen refresh, which happens on every login) is
 * deliberately not a version change.
 */
export const updateUser = async (user: JsonUser, previous?: JsonUser) => {
  const result = await writeUser(user)

  if (!previous || previous.modifiedAt !== user.modifiedAt) {
    await bumpDataVersion('users', [...userScopes(user), ...(previous ? userScopes(previous) : [])])
  }

  return result
}

export const setUserRole = async (
  user: JsonUser,
  orgId: string,
  role: UserRole | 'none',
  modifiedBy: string,
  origin?: string
): Promise<JsonUser> => {
  const t = getFixedT('fi')
  const roles = { ...user.roles }
  if (role === 'none') {
    delete roles[orgId]
  } else {
    roles[orgId] = role
  }

  const timestamp = new Date().toISOString()

  await writeUserRoles(user.id, roles, timestamp, modifiedBy)

  // The role change moves the record between scopes, so both sides are invalidated.
  await bumpDataVersion('users', [...userScopes(user), ...userScopes({ ...user, roles })])

  const org = await readOrganizer(orgId)

  if (role !== 'none') {
    await sendTemplatedMail('access', 'fi', emailFrom, [user.email], {
      admin: role === 'admin',
      link: `${origin}/login`,
      orgName: org?.name ?? 'Tuntematon',
      roleName: t(`user.roles.${role}`),
      secretary: role === 'secretary',
      user: {
        email: user.email,
        firstName: (user.name ?? 'Nimetön').split(' ')[0],
      },
    })
  }

  return { ...user, roles }
}

const mergeEventTypes = (a?: string[], b?: string[]) => {
  const set = new Set<string>()
  for (const v of a ?? []) set.add(v)
  for (const v of b ?? []) set.add(v)
  return set.size ? [...set].sort((a, b) => a.localeCompare(b)) : undefined
}

const mergeRoles = (a?: Record<string, UserRole>, b?: Record<string, UserRole>) => {
  if (!a && !b) return undefined
  return { ...a, ...b }
}

const mergeEmailHistory = (
  ...all: Array<JsonUser['emailHistory'] | undefined>
): JsonUser['emailHistory'] | undefined => {
  const merged: EmailHistoryEntry[] = []
  const seen = new Set<string>()
  for (const list of all) {
    for (const e of list ?? []) {
      // De-dupe by (email, changedAt, source) to avoid runaway growth during merges.
      const key = `${e.email}|${e.changedAt}|${e.source}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(e)
    }
  }
  if (!merged.length) return undefined
  // Keep at most 10 entries, newest last.
  return merged.slice(-10)
}

const mergeUsersByKcId = (kcId: number, users: JsonUser[], nowIso: string, linkedUserIds?: Set<string>): JsonUser[] => {
  if (users.length <= 1) return []

  const canonical = pickCanonicalUserPreferLinked(users, linkedUserIds)
  const duplicates = users.filter((u) => u.id !== canonical.id)

  const merged: JsonUser = {
    ...canonical,
    admin: users.some((u) => u.admin) || canonical.admin,
    emailHistory: mergeEmailHistory(...users.map((u) => u.emailHistory)),
    judge: mergeEventTypes(...users.map((u) => u.judge)),
    kcId,
    modifiedAt: nowIso,
    modifiedBy: 'system',
    officer: mergeEventTypes(...users.map((u) => u.officer)),
    roles: mergeRoles(...users.map((u) => u.roles)),
  }

  const write: JsonUser[] = [merged]

  // Mark duplicates deleted, while keeping the records for traceability.
  for (const dupe of duplicates) {
    write.push({
      ...dupe,
      deletedAt: nowIso,
      modifiedAt: nowIso,
      modifiedBy: 'system',
    })
  }

  return write
}

const toEventUser = (
  user: JsonUser | undefined,
  fallback:
    | Partial<{ id?: string; name?: string; email?: string; phone?: string; location?: string; kcId?: number }>
    | undefined
) => {
  if (!user) return fallback ?? {}
  // Event stores a Partial<User>; keep it small but consistent.
  return {
    email: user.email,
    id: user.id,
    kcId: user.kcId,
    location: user.location,
    name: user.name,
    phone: user.phone,
  }
}

const buildItemIndexMaps = (itemsWithEmail: Official[]) => {
  const itemByEmail = new Map<string, Official>()
  const itemByKcId = new Map<number, Official>()
  for (const item of itemsWithEmail) {
    itemByEmail.set(item.email.toLocaleLowerCase(), item)
    if (typeof item.id === 'number') itemByKcId.set(item.id, item)
  }
  return { itemByEmail, itemByKcId }
}

const createNewUserFromItem = (item: Official, dateString: string, eventTypesFiled: 'officer' | 'judge'): JsonUser => {
  const modifiedBy = 'system'
  const normalizedEmail = item.email.toLocaleLowerCase()
  const newUser: JsonUser = {
    createdAt: dateString,
    createdBy: modifiedBy,
    email: normalizedEmail,
    id: nanoid(10),
    kcEmail: normalizedEmail,
    kcId: item.id,
    modifiedAt: dateString,
    modifiedBy,
    name: reverseName(item.name),
    [eventTypesFiled]: item.eventTypes,
  }

  if (item.location) newUser.location = item.location
  if (item.phone) newUser.phone = item.phone

  return newUser
}

const updateExistingUserFromItem = (
  existing: JsonUser,
  item: Official,
  dateString: string,
  eventTypesFiled: 'officer' | 'judge',
  linkedUserIds: Set<string>
): JsonUser | null => {
  const modifiedBy = 'system'
  const normalizedEmail = item.email.toLocaleLowerCase()
  const keepExistingEmail = linkedUserIds.has(existing.id)
  const nextEmail = keepExistingEmail ? existing.email : normalizedEmail
  const emailHistory = keepExistingEmail
    ? undefined
    : appendEmailHistory(existing, existing.email, normalizedEmail, dateString, 'kl')

  const updated: JsonUser = {
    ...existing,
    email: nextEmail,
    kcEmail: normalizedEmail,
    kcId: item.id,
    location: item.location ?? existing.location,
    name: reverseName(item.name),
    phone: item.phone ?? existing.phone,
    [eventTypesFiled]: item.eventTypes,
    ...(emailHistory ? { emailHistory } : {}),
  }
  const changes = getChangedTopLevelKeys(existing, updated)
  if (changes.length > 0) {
    logger.info('updating user from official directory', { changedKeys: changes, userId: existing.id })
    return {
      ...updated,
      modifiedAt: dateString,
      modifiedBy,
    }
  }
  return null
}

const buildUserUpdates = (
  itemsWithEmail: Official[],
  newItems: Official[],
  existingUsers: JsonUser[],
  eventTypesFiled: 'officer' | 'judge',
  linkedUserIds: Set<string>
) => {
  const write: JsonUser[] = []
  const dateString = new Date().toISOString()

  const { itemByEmail, itemByKcId } = buildItemIndexMaps(itemsWithEmail)

  for (const item of newItems) {
    logger.info('creating user from official directory', { sourceId: item.id })
    write.push(createNewUserFromItem(item, dateString, eventTypesFiled))
  }

  for (const existing of existingUsers) {
    const item =
      (typeof existing.kcId === 'number' ? itemByKcId.get(existing.kcId) : undefined) ??
      itemByEmail.get(existing.email.toLocaleLowerCase())
    if (!item) continue

    const updated = updateExistingUserFromItem(existing, item, dateString, eventTypesFiled, linkedUserIds)
    if (updated) write.push(updated)
  }

  return write
}

type KeptPerson = Pick<Official, 'eventTypes' | 'id'>

/** Only the types: the rest of such a user may come from the other directory, and be newer than this one's. */
const buildKeptUserUpdates = (
  users: JsonUser[],
  eventTypesById: Map<number, string[]>,
  eventTypesFiled: 'officer' | 'judge',
  dateString: string
): JsonUser[] =>
  users.flatMap((user) => {
    const eventTypes = user.deletedAt || !user.kcId ? undefined : eventTypesById.get(user.kcId)
    const updated: JsonUser = { ...user, [eventTypesFiled]: eventTypes }
    if (!eventTypes || !getChangedTopLevelKeys(user, updated).length) return []
    logger.info('updating user from official directory', { changedKeys: [eventTypesFiled], userId: user.id })
    return [{ ...updated, modifiedAt: dateString, modifiedBy: 'system' }]
  })

const normalizeItemsWithEmail = (items: Official[] | PartialJsonJudge[]): Official[] => {
  const itemsWithEmail: Official[] = []
  for (const item of items) {
    if (validEmail(item.email, KNOWN_TLDS)) {
      itemsWithEmail.push({ ...item, email: item.email.toLocaleLowerCase() })
    } else {
      logger.warn('official directory row dropped: no usable email', {
        hasEmail: item.email.trim() !== '',
        sourceId: item.id,
      })
    }
  }
  return itemsWithEmail
}

const mergeDuplicateUsersByKcId = (allUsers: JsonUser[], linkedUserIds: Set<string>, dateString: string) => {
  const userGroupsByKcId = new Map<number, JsonUser[]>()
  for (const u of allUsers) {
    if (typeof u.kcId !== 'number') continue
    userGroupsByKcId.set(u.kcId, [...(userGroupsByKcId.get(u.kcId) ?? []), u])
  }

  const duplicateIdToCanonicalId = new Map<string, string>()
  const mergeWrites: JsonUser[] = []

  for (const [kcId, group] of userGroupsByKcId) {
    if (group.length <= 1) continue

    const canonical = pickCanonicalUserPreferLinked(group, linkedUserIds)
    for (const dupe of group) {
      if (dupe.id !== canonical.id) duplicateIdToCanonicalId.set(dupe.id, canonical.id)
    }

    mergeWrites.push(...mergeUsersByKcId(kcId, group, dateString, linkedUserIds))
  }

  // Canonical-id path compression:
  // if A -> B and B -> C, collapse to A -> C before rewriting references.
  // This defends against any ordering/tie edge cases where an intermediate canonical
  // may itself be superseded within the same sync run.
  compressCanonicalMap(duplicateIdToCanonicalId)

  return { duplicateIdToCanonicalId, mergeWrites }
}

const applyMergeWrites = (allUsers: JsonUser[], mergeWrites: JsonUser[]) => {
  const effectiveUsersById = new Map<string, JsonUser>()
  for (const u of allUsers) effectiveUsersById.set(u.id, u)
  for (const u of mergeWrites) effectiveUsersById.set(u.id, u)
  const effectiveUsers = [...effectiveUsersById.values()]
  const effectiveUsersWithEmail = effectiveUsers.filter((u) => !u.deletedAt && validEmail(u.email, KNOWN_TLDS))
  return { effectiveUsers, effectiveUsersWithEmail }
}

const updateEventReferences = async (
  duplicateIdToCanonicalId: Map<string, string>,
  allUsers: JsonUser[],
  mergeWrites: JsonUser[],
  dateString: string
) => {
  const mergedUserMap = new Map<string, JsonUser>()
  for (const u of allUsers) mergedUserMap.set(u.id, u)
  for (const u of mergeWrites) mergedUserMap.set(u.id, u)

  const events = await readAllEvents()

  const mapEventUserRefs = (evt: JsonDogEvent) => {
    const oldOfficialId = normalizeUserId(evt.official?.id)
    const oldSecretaryId = normalizeUserId(evt.secretary?.id)
    const newOfficialId = oldOfficialId ? duplicateIdToCanonicalId.get(oldOfficialId) : undefined
    const newSecretaryId = oldSecretaryId ? duplicateIdToCanonicalId.get(oldSecretaryId) : undefined

    if (!newOfficialId && !newSecretaryId) return undefined

    const updatedOfficial = newOfficialId ? toEventUser(mergedUserMap.get(newOfficialId), evt.official) : evt.official
    const updatedSecretary = newSecretaryId
      ? toEventUser(mergedUserMap.get(newSecretaryId), evt.secretary)
      : evt.secretary

    return { updatedOfficial, updatedSecretary }
  }

  const remapped = events.flatMap((evt) => {
    const mapped = mapEventUserRefs(evt)
    return mapped ? [{ id: evt.id, ...mapped }] : []
  })

  // One event at a time, in table order, stopping at the first failed write.
  await mapWithConcurrency(remapped, 1, ({ id, updatedOfficial, updatedSecretary }) =>
    writeEventFields(id, {
      set: {
        modifiedAt: dateString,
        modifiedBy: 'system',
        official: updatedOfficial,
        secretary: updatedSecretary,
      },
    })
  )
}

const matchIncomingItems = (
  itemsWithEmail: Official[],
  effectiveUsers: JsonUser[],
  effectiveUsersWithEmail: JsonUser[],
  linkedUserIds: Set<string>
) => {
  const existingByKcId = new Map<number, JsonUser>()
  for (const u of effectiveUsers) {
    if (typeof u.kcId !== 'number') continue
    const prev = existingByKcId.get(u.kcId)
    existingByKcId.set(u.kcId, prev ? preferCanonical(prev, u, linkedUserIds) : u)
  }

  const existingByEmail = new Map<string, JsonUser>()
  for (const u of effectiveUsersWithEmail) {
    existingByEmail.set(u.email.toLocaleLowerCase(), u)
  }

  const matchedExisting: JsonUser[] = []
  const newItems: Official[] = []
  for (const item of itemsWithEmail) {
    const byKcId = existingByKcId.get(item.id)
    const byEmail = existingByEmail.get(item.email)
    const existing = byKcId ?? byEmail
    if (existing) {
      matchedExisting.push(existing)
    } else {
      newItems.push(item)
    }
  }

  return { matchedExisting, newItems }
}

type UserSyncContext = {
  dateString: string
  allUsers: JsonUser[]
  linkedUserIds: Set<string>
  itemsWithEmail: Official[]
}

type UserSyncPlan = {
  duplicateIdToCanonicalId: Map<string, string>
  mergeWrites: JsonUser[]
  upsertWrites: JsonUser[]
}

const loadSyncContext = async (items: Official[] | PartialJsonJudge[]): Promise<UserSyncContext> => {
  const dateString = new Date().toISOString()
  const allUsers = await readAllUsers()

  // Prefer keeping user records that have actually been used to log in.
  const userLinks = await readAllUserLinks()
  const linkedUserIds = new Set<string>(userLinks.map((l) => String(l.userId)))

  const itemsWithEmail = normalizeItemsWithEmail(items)
  return { allUsers, dateString, itemsWithEmail, linkedUserIds }
}

const planUserSync = (
  ctx: UserSyncContext,
  eventTypesFiled: 'officer' | 'judge',
  kept: KeptPerson[] = []
): UserSyncPlan => {
  const { duplicateIdToCanonicalId, mergeWrites } = mergeDuplicateUsersByKcId(
    ctx.allUsers,
    ctx.linkedUserIds,
    ctx.dateString
  )
  const { effectiveUsers, effectiveUsersWithEmail } = applyMergeWrites(ctx.allUsers, mergeWrites)

  const { matchedExisting, newItems } = matchIncomingItems(
    ctx.itemsWithEmail,
    effectiveUsers,
    effectiveUsersWithEmail,
    ctx.linkedUserIds
  )

  const keptTypesById = new Map(kept.map(({ eventTypes, id }) => [id, eventTypes]))
  const upsertWrites = [
    ...buildUserUpdates(
      ctx.itemsWithEmail,
      newItems,
      // A listed person with the email of a kept one does not take over their user.
      matchedExisting.filter(({ kcId }) => !kcId || !keptTypesById.has(kcId)),
      eventTypesFiled,
      ctx.linkedUserIds
    ),
    ...buildKeptUserUpdates(effectiveUsers, keptTypesById, eventTypesFiled, ctx.dateString),
  ]
  return { duplicateIdToCanonicalId, mergeWrites, upsertWrites }
}

const applyUserSyncPlan = async (ctx: UserSyncContext, plan: UserSyncPlan) => {
  if (plan.duplicateIdToCanonicalId.size) {
    await updateEventReferences(plan.duplicateIdToCanonicalId, ctx.allUsers, plan.mergeWrites, ctx.dateString)
  }

  // Merge + upsert may both produce writes for the same user id.
  const writeById = new Map<string, JsonUser>()
  for (const u of plan.mergeWrites) writeById.set(u.id, u)
  for (const u of plan.upsertWrites) writeById.set(u.id, u)
  const write = [...writeById.values()]

  if (write.length) {
    try {
      await writeUsers(write)
    } catch (e) {
      logger.error('failed to batch write user sync', { error: e, userCount: write.length })
      throw e
    }

    const previousById = new Map(ctx.allUsers.map((u) => [u.id, u]))
    const scopes = write.flatMap((u) => [...userScopes(u), ...userScopes(previousById.get(u.id) ?? u)])
    await bumpDataVersion('users', scopes)
  }
}

export const updateUsersFromOfficialsOrJudges = async (
  items: Official[] | PartialJsonJudge[],
  eventTypesFiled: 'officer' | 'judge',
  kept: KeptPerson[] = []
) => {
  if (!items.length) return

  const context = await loadSyncContext(items)
  const plan = planUserSync(context, eventTypesFiled, kept)
  await applyUserSyncPlan(context, plan)
}

// Expose internal helpers for unit testing (no runtime usage elsewhere)
export const __testables = {
  compressCanonicalMap,
  loadSyncContext,
  matchIncomingItems,
  mergeEventTypes,
  mergeRoles,
  mergeUsersByKcId,
  normalizeUserId,
  planUserSync,
  toEventUser,
}
