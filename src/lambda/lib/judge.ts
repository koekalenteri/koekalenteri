import type { JsonJudge, Judge, RequireAllKeys } from '../../types'
import type { DirectoryApi, FetchedDirectory, SyncedDirectory } from './officialDirectory'
import { fetchOfficialDirectory, syncOfficialDirectory } from './officialDirectory'
import { readJudgesIncludingDeleted, writeJudges } from './repositories/judgeRepository'

export type PartialJsonJudge = Omit<Judge, 'languages' | 'active' | 'mockTrial'>

export const fetchJudgesForEventTypes = async (
  klint: DirectoryApi,
  eventTypes: string[]
): Promise<FetchedDirectory | undefined> =>
  fetchOfficialDirectory(klint, eventTypes, {
    errorContext: 'fetchJudgesForEventTypes',
    errorLabel: 'judges',
    fetch: (client, eventType) => client.lueYlituomarit({ koemuoto: eventType }),
  })

export const partializeJudge = (judge: JsonJudge): RequireAllKeys<PartialJsonJudge> => ({
  district: judge.district,
  email: judge.email,
  eventTypes: judge.eventTypes,
  id: judge.id,
  location: judge.location,
  name: judge.name,
  official: judge.official,
  phone: judge.phone,
})

export const updateJudges = (directory: FetchedDirectory): Promise<SyncedDirectory<PartialJsonJudge>> =>
  syncOfficialDirectory<PartialJsonJudge, JsonJudge>(directory, {
    create: (judge, now): JsonJudge => ({
      active: true,
      createdAt: now,
      createdBy: 'system',
      languages: [],
      modifiedAt: now,
      modifiedBy: 'system',
      ...judge,
    }),
    label: 'judge',
    partialize: partializeJudge,
    readAll: readJudgesIncludingDeleted,
    toEntry: (entry): PartialJsonJudge => ({ ...entry, official: true }),
    writeAll: writeJudges,
  })
