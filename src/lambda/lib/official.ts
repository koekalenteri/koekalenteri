import type { JsonOfficial, Official } from '../../types'
import type { DirectoryApi, FetchedDirectory, SyncedDirectory } from './officialDirectory'
import { fetchOfficialDirectory, syncOfficialDirectory } from './officialDirectory'
import { readOfficialsIncludingDeleted, writeOfficials } from './repositories/officialRepository'

export const fetchOfficialsForEventTypes = async (
  klint: DirectoryApi,
  eventTypes: string[]
): Promise<FetchedDirectory | undefined> =>
  fetchOfficialDirectory(klint, eventTypes, {
    errorContext: 'fetchOfficialsForEventTypes',
    errorLabel: 'officials',
    fetch: (client, eventType) => client.lueKoetoimitsijat({ koemuoto: eventType }),
  })

export const updateOfficials = (directory: FetchedDirectory): Promise<SyncedDirectory<Official>> =>
  syncOfficialDirectory<Official, JsonOfficial>(directory, {
    create: (official, now): JsonOfficial => ({
      createdAt: now,
      createdBy: 'system',
      modifiedAt: now,
      modifiedBy: 'system',
      ...official,
    }),
    label: 'official',
    partialize: (official) => ({
      district: official.district,
      email: official.email,
      eventTypes: official.eventTypes,
      id: official.id,
      location: official.location,
      name: official.name,
      phone: official.phone,
    }),
    readAll: readOfficialsIncludingDeleted,
    toEntry: (entry): Official => entry,
    writeAll: writeOfficials,
  })
