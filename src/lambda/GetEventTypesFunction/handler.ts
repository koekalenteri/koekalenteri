import type { JsonEventType, JsonUser } from '../../types'
import { objectsDiffer } from '../../lib/diff'
import { authorize } from '../lib/auth'
import { collectionChangesSince, parseDateParam } from '../lib/incremental'
import { getKLIntegraatio } from '../lib/KLIntegraatio'
import { httpError, lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import { readEventTypes, updateEventTypeDescription, writeEventTypes } from '../lib/repositories/eventTypeRepository'
import { publishAdminDataInvalidation } from '../lib/ws/actions'
import { KLKieli, KLKieliToLang } from '../types/KLIntegraatio'

type Description = JsonEventType['description']

/**
 * The formats the Kennel Club lists, each with the names it has. Undefined when a language could not be
 * read: a type would be stored without that name, or lose the one it has.
 */
const readKennelClubTypes = async (): Promise<Map<string, Partial<Description>> | undefined> => {
  const klint = getKLIntegraatio()
  const languages = [KLKieli.Suomi, KLKieli.Ruotsi, KLKieli.Englanti]
  const lists = await Promise.all(
    languages.map(async (kieli) => ({ kieli, ...(await klint.lueKoemuodot({ Kieli: kieli })) }))
  )

  const types = new Map<string, Partial<Description>>()
  for (const { error, json, kieli, status } of lists) {
    if (status !== 200 || error || !Array.isArray(json) || !json.length) {
      logger.error('lueKoemuodot failed, aborting', { error, language: kieli, status })
      return undefined
    }
    for (const { koemuoto, nimi } of json) {
      // A name the Kennel Club does not have in the language is no news of the stored one.
      types.set(koemuoto, { ...types.get(koemuoto), ...(nimi ? { [KLKieliToLang[kieli]]: nimi } : {}) })
    }
  }
  return types
}

const refreshEventTypes = async (user: JsonUser) => {
  const types = await readKennelClubTypes()
  if (!types) return

  const existing = new Map((await readEventTypes()).map((eventType) => [eventType.eventType, eventType]))
  const stamp = { modifiedAt: new Date().toISOString(), modifiedBy: user.name }

  const insert = [...types]
    .filter(([eventType]) => !existing.has(eventType))
    .map(
      ([eventType, names]): JsonEventType => ({
        ...stamp,
        createdAt: stamp.modifiedAt,
        createdBy: user.name,
        description: { en: '', fi: '', sv: '', ...names },
        eventType,
        official: true,
      })
    )
  if (insert.length) {
    logger.info('new event types', { eventTypes: insert.map((et) => et.eventType) })
    await writeEventTypes(insert)
  }

  const updates = [...existing.values()]
    .map(({ description, eventType }) => ({
      description: { ...description, ...types.get(eventType) },
      eventType,
      previous: description,
    }))
    .filter(({ description, previous }) => objectsDiffer(previous, description))

  // Distinct keys, a handful of rows: the updates do not depend on each other.
  await Promise.all(
    updates.map((update) => {
      logger.info('event type description changed', update)
      return updateEventTypeDescription(update.eventType, { ...stamp, description: update.description })
    })
  )
}

const getEventTypesLambda = lambda('getEventTypes', async (event) => {
  const user = await authorize(event)
  if (!user) {
    throw httpError(401, 'Unauthorized')
  }

  if (event.queryStringParameters && 'refresh' in event.queryStringParameters) {
    if (!user?.admin) {
      throw httpError(401, 'Unauthorized')
    }
    await refreshEventTypes(user)
    await publishAdminDataInvalidation(['eventTypes'])
  }

  const items = await readEventTypes()
  const since = parseDateParam(event.queryStringParameters?.since)
  return response(200, since ? collectionChangesSince(items, since, (item) => item.eventType) : items, event)
})

export default getEventTypesLambda
