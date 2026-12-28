import type { AdminDataCollection } from '../../types'
import type { KLIntegraatioResult, KLIntKoeHenkilö } from '../types/KLIntegraatio'
import type KLIntegraatio from './KLIntegraatio'
import { getChangedTopLevelKeys } from '../../lib/diff'
import { capitalize } from '../../lib/string'
import { mapWithConcurrency } from '../../lib/utils'
import { authorize } from './auth'
import { collectionChangesSince, parseDateParam } from './incremental'
import { httpError, lambda, response } from './lambda'
import { logger } from './log'
import { readEventTypes } from './repositories/eventTypeRepository'
import { updateUsersFromOfficialsOrJudges } from './user'

export interface OfficialDirectoryEntry {
  district: string
  email: string
  eventTypes: string[]
  id: number
  location?: string
  name: string
  phone?: string
}

interface StoredOfficialDirectoryEntry extends OfficialDirectoryEntry {
  deletedAt?: string
  deletedBy?: string
  modifiedAt: string
  modifiedBy: string
}

/** A person as the Kennel Club's lists give them: a field that was not in the answer is left out. */
export type FetchedPerson = Pick<OfficialDirectoryEntry, 'eventTypes' | 'id' | 'name'> & Partial<OfficialDirectoryEntry>

/** What one round of reads tells of the directory. */
export interface FetchedDirectory {
  people: FetchedPerson[]
  /** The event types whose list was read: who is not on it has no right to the type. */
  read: string[]
  /** The event types whose list could not be had. Nothing is known of their people. */
  unread: string[]
}

export type DirectoryApi = Pick<KLIntegraatio, 'lueKennelpiirit' | 'lueKoetoimitsijat' | 'lueYlituomarit'>

interface FetchOfficialDirectoryOptions {
  errorContext: string
  errorLabel: string
  fetch: (klint: DirectoryApi, eventType: string) => Promise<KLIntegraatioResult<KLIntKoeHenkilö[]>>
}

/** The lists are independent reads; a few at a time keep the refresh within the request's time. */
const READ_CONCURRENCY = 3

const isPerson = (row: Partial<KLIntKoeHenkilö> | null): boolean =>
  typeof row?.jäsennumero === 'number' && typeof row.nimi === 'string' && row.nimi.trim() !== ''

type ListOutcome = 'failed' | 'read' | 'unread'

/**
 * `unread` is a list the Kennel Club does not give us: a type our credentials have no right to (403;
 * MEJÄ and VEPE on Testi2, 28.12.2026), one it does not know or has nobody for (404), or an empty list.
 * Anything else that is not a list of people is a failure.
 */
const classifyList = ({ error, json, status }: KLIntegraatioResult<KLIntKoeHenkilö[]>): ListOutcome => {
  if (status === 403 || status === 404) return 'unread'
  if (status !== 200 || error || !Array.isArray(json) || !json.every(isPerson)) return 'failed'
  return json.length ? 'read' : 'unread'
}

/** An empty string is an answer (the person has none); a missing field or a null is not. */
const mapPerson = (item: KLIntKoeHenkilö, eventType: string, districts: Map<number, string>): FetchedPerson => {
  const district = districts.get(item.kennelpiiri)
  return {
    eventTypes: [eventType],
    id: item.jäsennumero,
    name: capitalize(item.nimi),
    ...(district === undefined ? {} : { district }),
    ...(typeof item.sähköposti === 'string' ? { email: item.sähköposti.toLocaleLowerCase() } : {}),
    ...(typeof item.paikkakunta === 'string' ? { location: capitalize(item.paikkakunta) } : {}),
    ...(typeof item.puhelin === 'string' ? { phone: item.puhelin } : {}),
  }
}

const readDistricts = async (klint: DirectoryApi): Promise<Map<number, string> | undefined> => {
  const { error, json, status } = await klint.lueKennelpiirit()
  if (status !== 200 || error || !Array.isArray(json) || !json.length) {
    logger.error('failed to fetch districts, aborting', { error, status })
    return undefined
  }
  return new Map(json.map(({ kennelpiiri, numero }) => [numero, kennelpiiri]))
}

/**
 * Reads the list of every event type and puts each person's types together from the lists they are on.
 * Undefined when a read failed: half a directory would delete the people of the other half.
 */
export const fetchOfficialDirectory = async (
  klint: DirectoryApi,
  eventTypes: string[],
  options: FetchOfficialDirectoryOptions
): Promise<FetchedDirectory | undefined> => {
  const directory: FetchedDirectory = { people: [], read: [], unread: [] }
  if (!eventTypes.length) return directory

  const districts = await readDistricts(klint)
  if (!districts) return undefined

  const lists = await mapWithConcurrency(eventTypes, READ_CONCURRENCY, async (eventType) => {
    const result = await options.fetch(klint, eventType)
    return { eventType, outcome: classifyList(result), result }
  })

  const failed = lists.filter(({ outcome }) => outcome === 'failed')
  if (failed.length) {
    for (const { eventType, result } of failed) {
      logger.error('failed to fetch official directory, aborting', {
        context: options.errorContext,
        error: result.error,
        eventType,
        label: options.errorLabel,
        status: result.status,
      })
    }
    return undefined
  }

  const people = new Map<number, FetchedPerson>()
  for (const { eventType, outcome, result } of lists) {
    if (outcome === 'unread') {
      logger.warn('no official directory for the event type, keeping its people', {
        eventType,
        label: options.errorLabel,
        status: result.status,
      })
      directory.unread.push(eventType)
      continue
    }
    directory.read.push(eventType)
    for (const item of result.json ?? []) {
      const known = people.get(item.jäsennumero)
      if (known) known.eventTypes.push(eventType)
      else people.set(item.jäsennumero, mapPerson(item, eventType, districts))
    }
  }

  return { ...directory, people: [...people.values()] }
}

interface SyncOfficialDirectoryOptions<
  TIncoming extends OfficialDirectoryEntry,
  TStored extends StoredOfficialDirectoryEntry,
> {
  create: (entry: TIncoming, now: string) => TStored
  label: string
  partialize: (entry: TStored) => TIncoming
  /** The directory as stored, the deleted entries included, from the table's repository. */
  readAll: () => Promise<TStored[]>
  /** The entry as this directory keeps it, with what the Kennel Club's list says by itself. */
  toEntry: (entry: OfficialDirectoryEntry) => TIncoming
  /** Stores the new, changed, restored and deleted entries, through the table's repository. */
  writeAll: (entries: TStored[]) => Promise<void>
}

/**
 * Updates a stored entry from the Kennel Club's list in place and says whether it needs writing. A
 * deleted entry back on the list is restored even when its fields did not change, and keeps what
 * the app stored for it (a judge's languages, say) rather than being created anew (KOE-1569).
 */
const updateStoredEntry = <TIncoming extends OfficialDirectoryEntry, TStored extends StoredOfficialDirectoryEntry>(
  existing: TStored,
  entry: TIncoming,
  options: Pick<SyncOfficialDirectoryOptions<TIncoming, TStored>, 'label' | 'partialize'>,
  now: string
): boolean => {
  const stamp = { modifiedAt: now, modifiedBy: 'system' }

  if (existing.deletedAt) {
    logger.info('restoring directory entry', { id: entry.id, label: options.label })
    // Undefined attributes are left out of the stored row (removeUndefinedValues).
    Object.assign(existing, entry, stamp, { deletedAt: undefined, deletedBy: undefined })
    return true
  }

  const partial = options.partialize(existing)
  const changes = getChangedTopLevelKeys(partial, { ...partial, ...entry })
  if (!changes.length) return false

  logger.info('updating directory entry', { changedKeys: changes, id: entry.id, label: options.label })
  Object.assign(existing, entry, stamp)
  return true
}

/**
 * The event types of a person on the lists. One whose list was read is theirs only if they are on it;
 * any other type they had stays, since nothing was learned of it. The stored order is kept, so that the
 * same rights are not a change.
 */
const mergeEventTypes = (listed: string[], stored: string[], read: Set<string>): string[] => [
  ...stored.filter((eventType) => listed.includes(eventType) || !read.has(eventType)),
  ...listed.filter((eventType) => !stored.includes(eventType)),
]

/** What the lists left out of a person is taken from what is stored of them. */
const completePerson = (
  person: FetchedPerson,
  stored: StoredOfficialDirectoryEntry | undefined,
  read: Set<string>
): OfficialDirectoryEntry => ({
  district: person.district ?? stored?.district ?? '',
  email: person.email ?? stored?.email ?? '',
  // The rights a deleted entry had are not known to hold any more.
  eventTypes:
    stored && !stored.deletedAt ? mergeEventTypes(person.eventTypes, stored.eventTypes, read) : person.eventTypes,
  id: person.id,
  location: person.location ?? stored?.location,
  name: person.name,
  phone: person.phone ?? stored?.phone,
})

/**
 * The directory as it is after the reads: the people on the lists, and those stored for an event type
 * whose list could not be had, with all that is stored of them but the types that were read without them.
 */
const completeDirectory = <TIncoming extends OfficialDirectoryEntry, TStored extends StoredOfficialDirectoryEntry>(
  { people, read, unread }: FetchedDirectory,
  storedEntries: TStored[],
  options: Pick<SyncOfficialDirectoryOptions<TIncoming, TStored>, 'partialize' | 'toEntry'>
): TIncoming[] => {
  const readTypes = new Set(read)
  const unreadTypes = new Set(unread)
  const listedIds = new Set(people.map(({ id }) => id))
  const storedById = new Map(storedEntries.map((entry) => [entry.id, entry]))

  const listed = people.map((person) => options.toEntry(completePerson(person, storedById.get(person.id), readTypes)))
  const kept = storedEntries
    .filter(
      ({ deletedAt, eventTypes, id }) =>
        !deletedAt && !listedIds.has(id) && eventTypes.some((eventType) => unreadTypes.has(eventType))
    )
    .map((entry) => ({
      ...options.partialize(entry),
      eventTypes: entry.eventTypes.filter((eventType) => !readTypes.has(eventType)),
    }))
  return [...listed, ...kept]
}

/** @returns the directory's live entries, for the users to be brought in line with */
export const syncOfficialDirectory = async <
  TIncoming extends OfficialDirectoryEntry,
  TStored extends StoredOfficialDirectoryEntry,
>(
  directory: FetchedDirectory,
  options: SyncOfficialDirectoryOptions<TIncoming, TStored>
): Promise<TIncoming[]> => {
  if (!directory.people.length) return []

  const existingEntries = await options.readAll()
  const entries = completeDirectory(directory, existingEntries, options)
  const incomingIds = new Set(entries.map((entry) => entry.id))
  const existingById = new Map(existingEntries.map((entry) => [entry.id, entry]))
  const write: TStored[] = []
  const now = new Date().toISOString()

  for (const entry of entries) {
    const existing = existingById.get(entry.id)
    if (!existing) {
      // The id, not the name: a judge's or officer's name is personal data that has no business
      // sitting in CloudWatch for the whole retention period.
      logger.info('new directory entry', { id: entry.id, label: options.label })
      write.push(options.create(entry, now))
      continue
    }

    if (updateStoredEntry(existing, entry, options, now)) write.push(existing)
  }

  for (const existing of existingEntries) {
    if (existing.deletedAt || incomingIds.has(existing.id)) continue
    logger.info('deleting directory entry', { id: existing.id, label: options.label })
    existing.deletedAt = now
    existing.deletedBy = 'system'
    write.push(existing)
  }

  if (write.length) await options.writeAll(write)
  return entries
}

interface OfficialDirectoryLambdaOptions<
  TIncoming extends OfficialDirectoryEntry,
  TStored extends StoredOfficialDirectoryEntry,
> {
  collection: 'judges' | 'officials'
  fetch: (klint: DirectoryApi, eventTypes: string[]) => Promise<FetchedDirectory | undefined>
  klint: () => DirectoryApi
  /**
   * Tells open admin clients their copy of this collection is stale. Handed in rather than reached
   * for, so this module -- and every lambda built from it -- stays clear of the WebSocket sender
   * (KOE-1340).
   */
  onRefreshed: (collections: AdminDataCollection[]) => Promise<unknown>
  /**
   * The directory as stored, the deleted entries included, from the table's repository: a `since`
   * response reports them as deletedIds, the full list leaves them out (KOE-1569).
   */
  readAll: () => Promise<TStored[]>
  role: 'judge' | 'officer'
  service: string
  update: (directory: FetchedDirectory) => Promise<TIncoming[]>
}

export const createOfficialDirectoryLambda = <
  TIncoming extends OfficialDirectoryEntry,
  TStored extends StoredOfficialDirectoryEntry,
>(
  options: OfficialDirectoryLambdaOptions<TIncoming, TStored>
) =>
  lambda(options.service, async (event) => {
    const user = await authorize(event)
    if (!user) throw httpError(401, 'Unauthorized')

    if (event.queryStringParameters && 'refresh' in event.queryStringParameters) {
      if (!user.admin) throw httpError(401, 'Unauthorized')

      const allEventTypes = await readEventTypes()
      const eventTypes = allEventTypes.filter((eventType) => eventType.official && eventType.active)
      const directory = await options.fetch(
        options.klint(),
        eventTypes.map((eventType) => eventType.eventType)
      )

      if (directory?.people.length) {
        const entries = await options.update(directory)
        await updateUsersFromOfficialsOrJudges(entries, options.role)
      }
      await options.onRefreshed([options.collection, 'users'])
    }

    const items = await options.readAll()
    const since = parseDateParam(event.queryStringParameters?.since)
    return response(200, since ? collectionChangesSince(items, since) : items.filter((item) => !item.deletedAt), event)
  })
