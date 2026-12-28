import type { Location } from '../../types'
import type { KLIntPaikkakunta } from '../types/KLIntegraatio'
import type KLIntegraatio from './KLIntegraatio'
import { capitalize } from '../../lib/string'
import { logger } from './log'
import { readLocationSnapshot, writeLocationSnapshot } from './repositories/locationRepository'

/** Only the call this module makes, so a test double is a plain object rather than a cast. */
type LocationApi = Pick<KLIntegraatio, 'luePaikkakunnat'>

const mapLocation = (item: KLIntPaikkakunta): Location => ({
  district: capitalize(item.kennelpiiri),
  id: item.kuntanumero,
  name: capitalize(item.paikkakunta_FI),
})

/** @returns the towns by name, or undefined when the Kennel Club did not answer with a list of them */
export const fetchLocations = async (klint: LocationApi): Promise<Location[] | undefined> => {
  const { error, json, status } = await klint.luePaikkakunnat()
  if (status !== 200 || !Array.isArray(json)) {
    logger.error('fetchLocations: failed to fetch locations, aborting', { error, status })
    return undefined
  }

  const towns = json.filter((item) => item?.paikkakunta_FI)
  // A field that is not in the answer would take the stored one away.
  if (towns.some(({ kennelpiiri, kuntanumero }) => !kennelpiiri || !kuntanumero)) {
    logger.error('fetchLocations: a town without a number or a district, aborting')
    return undefined
  }

  // Keyed by name: a town listed under two districts is one option to the person filling in the form.
  const byName = new Map<string, Location>()
  for (const location of towns.map(mapLocation)) {
    if (!byName.has(location.name)) byName.set(location.name, location)
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'fi'))
}

/**
 * Writes the snapshot only when the list actually changed: an unchanged modifiedAt is what keeps
 * every browser from refetching the list after a sync that found nothing new.
 *
 * @returns true when the snapshot was written
 */
export const syncLocations = async (locations: Location[]): Promise<boolean> => {
  if (!locations.length) return false

  const existing = await readLocationSnapshot()
  if (existing?.items && JSON.stringify(existing.items) === JSON.stringify(locations)) {
    logger.info('locations unchanged, not writing', { count: locations.length })
    return false
  }

  logger.info('writing locations', { count: locations.length, previously: existing?.count ?? 0 })
  await writeLocationSnapshot({
    count: locations.length,
    items: locations,
    modifiedAt: new Date().toISOString(),
  })

  return true
}
