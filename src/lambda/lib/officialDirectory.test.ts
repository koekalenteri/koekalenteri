import type { JsonEventType, JsonJudge, JsonUser } from '../../types'
import type { KLIntKoeHenkilö } from '../types/KLIntegraatio'
import type { PartialJsonJudge } from './judge'
import type { DirectoryApi, FetchedDirectory, FetchedPerson, SyncedDirectory } from './officialDirectory'
import { vi } from 'vitest'
import { constructAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockAuthorize = vi.fn<(event: unknown) => Promise<JsonUser | null>>()
vi.doMock('./auth', () => ({
  authorize: mockAuthorize,
}))

const mockReadEventTypes = vi.fn<() => Promise<Partial<JsonEventType>[]>>()
vi.doMock('./repositories/eventTypeRepository', () => ({
  readEventTypes: mockReadEventTypes,
}))

const mockUpdateUsers = vi.fn<(items: PartialJsonJudge[], role: 'judge' | 'officer') => Promise<void>>()
vi.doMock('./user', () => ({
  updateUsersFromOfficialsOrJudges: mockUpdateUsers,
}))

const { createOfficialDirectoryLambda, fetchOfficialDirectory, syncOfficialDirectory } = await import(
  './officialDirectory'
)
const { collectionChangesSince } = await import('./incremental')

const user: JsonUser = {
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: 'user-1',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
}
const admin: JsonUser = { ...user, admin: true }

const entry: PartialJsonJudge = {
  district: 'Helsinki',
  email: 'judge@example.com',
  eventTypes: ['NOME-B'],
  id: 123,
  name: 'Judge Person',
  official: true,
}
const stored: JsonJudge = {
  ...entry,
  active: true,
  createdAt: '2024-01-01T00:00:00.000Z',
  createdBy: 'system',
  languages: [],
  modifiedAt: '2024-01-01T00:00:00.000Z',
  modifiedBy: 'system',
}
const deleted: JsonJudge = { ...stored, deletedAt: '2024-01-02T00:00:00.000Z', id: 456 }

const readList = vi.fn<DirectoryApi['lueYlituomarit']>()
const readDistricts = vi.fn<DirectoryApi['lueKennelpiirit']>()
const klint: DirectoryApi = {
  lueKennelpiirit: readDistricts,
  lueKoetoimitsijat: vi.fn(),
  lueYlituomarit: readList,
}
const fetched: FetchedDirectory = { people: [entry], read: ['NOME-B'], unread: [] }
const fetch = vi.fn<(klint: DirectoryApi, eventTypes: string[]) => Promise<FetchedDirectory | undefined>>()
const update = vi.fn<(directory: FetchedDirectory) => Promise<SyncedDirectory<PartialJsonJudge>>>()
const readAll = vi.fn<() => Promise<JsonJudge[]>>()
const onRefreshed = vi.fn<(collections: string[]) => Promise<unknown>>()

const directoryLambda = createOfficialDirectoryLambda({
  collection: 'judges',
  fetch,
  klint: () => klint,
  onRefreshed,
  readAll,
  role: 'judge',
  service: 'getJudges',
  update,
})

const refresh = () => directoryLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))

describe('createOfficialDirectoryLambda', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    readAll.mockResolvedValue([stored, deleted])
    mockReadEventTypes.mockResolvedValue([
      { active: true, eventType: 'NOME-B', official: true },
      { active: false, eventType: 'NOME-A', official: true },
      { active: true, eventType: 'TEST', official: false },
    ])
  })

  it('refuses a caller who is not signed in', async () => {
    mockAuthorize.mockResolvedValueOnce(null)

    const res = await directoryLambda(constructAPIGwEvent({}))

    expect(res.statusCode).toEqual(401)
    expect(readAll).not.toHaveBeenCalled()
  })

  it('refuses a refresh from someone who is not an admin', async () => {
    mockAuthorize.mockResolvedValueOnce(user)

    const res = await refresh()

    expect(res.statusCode).toEqual(401)
    expect(mockReadEventTypes).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns the stored directory without the deleted entries when not refreshing', async () => {
    mockAuthorize.mockResolvedValueOnce(user)

    const res = await directoryLambda(constructAPIGwEvent({}))

    expect(res.statusCode).toEqual(200)
    expect(JSON.parse(res.body)).toEqual([stored])
    expect(mockReadEventTypes).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reports the entries deleted since the requested time as deletedIds', async () => {
    mockAuthorize.mockResolvedValueOnce(user)

    const res = await directoryLambda(
      constructAPIGwEvent({}, { query: { since: String(Date.parse('2024-01-01T12:00:00.000Z')) } })
    )

    expect(res.statusCode).toEqual(200)
    expect(JSON.parse(res.body)).toEqual({
      cursor: Date.parse('2024-01-02T00:00:00.000Z'),
      deletedIds: ['456'],
      items: [],
    })
  })

  it('refreshes from the active official event types, then syncs the directory and its users', async () => {
    mockAuthorize.mockResolvedValueOnce(admin)
    fetch.mockResolvedValueOnce(fetched)
    // What the directory became, not what the lists said, is what the users follow.
    const synced = { ...entry, eventTypes: ['NOME-B', 'MEJÄ'] }
    const unlisted = { ...entry, eventTypes: ['MEJÄ'], id: 789 }
    update.mockResolvedValueOnce({ kept: [unlisted], listed: [synced] })

    const res = await refresh()

    expect(fetch).toHaveBeenCalledWith(klint, ['NOME-B'])
    expect(update).toHaveBeenCalledWith(fetched)
    expect(mockUpdateUsers).toHaveBeenCalledWith([synced], 'judge', [unlisted])
    expect(onRefreshed).toHaveBeenCalledWith(['judges', 'users'])
    expect(res.statusCode).toEqual(200)
    expect(JSON.parse(res.body)).toEqual([stored])
  })

  it.each<[string, FetchedDirectory | undefined]>([
    ['a read failed', undefined],
    ['no list could be had', { people: [], read: [], unread: ['NOME-B'] }],
  ])('leaves the directory and the users alone when %s', async (_, directory) => {
    mockAuthorize.mockResolvedValueOnce(admin)
    fetch.mockResolvedValueOnce(directory)

    const res = await refresh()

    expect(update).not.toHaveBeenCalled()
    expect(mockUpdateUsers).not.toHaveBeenCalled()
    expect(onRefreshed).toHaveBeenCalledWith(['judges', 'users'])
    expect(res.statusCode).toEqual(200)
  })
})

describe('fetchOfficialDirectory', () => {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

  const row: KLIntKoeHenkilö = {
    jäsennumero: 1,
    kennelpiiri: 5,
    nimi: 'testinen testi',
    paikkakunta: 'jossain',
    puhelin: '040',
    sähköposti: 'Testi1@Example.com',
  }
  const refused = { status: 403, virheet: ['Ei käyttöoikeutta koemuotoon'] }

  type ListResult = Awaited<ReturnType<DirectoryApi['lueYlituomarit']>>
  const read = (lists: Record<string, ListResult>) => {
    readList.mockImplementation(async ({ koemuoto }) => lists[koemuoto])
    return fetchOfficialDirectory(klint, Object.keys(lists), {
      errorContext: 'test',
      errorLabel: 'judges',
      fetch: (client, eventType) => client.lueYlituomarit({ koemuoto: eventType }),
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    readDistricts.mockResolvedValue({ json: [{ kennelpiiri: 'Helsingin kennelpiiri', numero: 5 }], status: 200 })
  })

  it('gives each person once, with every type whose list they are on and the name of their district', async () => {
    const other = { ...row, jäsennumero: 2 }

    const directory = await read({
      'NOME-A': { json: [row], status: 200 },
      'NOME-B': { json: [other, row], status: 200 },
    })

    const person = {
      district: 'Helsingin kennelpiiri',
      email: 'testi1@example.com',
      location: 'Jossain',
      name: 'Testinen Testi',
      phone: '040',
    }
    expect(directory).toEqual({
      people: [
        { ...person, eventTypes: ['NOME-A', 'NOME-B'], id: 1 },
        { ...person, eventTypes: ['NOME-B'], id: 2 },
      ],
      read: ['NOME-A', 'NOME-B'],
      unread: [],
    })
  })

  it('tells an empty contact field from one that is not in the answer', async () => {
    const directory = await read({
      'NOME-B': {
        json: [
          { ...row, paikkakunta: '', puhelin: '', sähköposti: '' },
          { jäsennumero: 2, kennelpiiri: 5, nimi: 'ilman kenttiä' },
          { ...row, jäsennumero: 3, kennelpiiri: 99, paikkakunta: null, puhelin: null, sähköposti: null },
        ],
        status: 200,
      },
    })

    // toStrictEqual: a key holding undefined is not a key left out.
    expect(directory?.people).toStrictEqual([
      {
        district: 'Helsingin kennelpiiri',
        email: '',
        eventTypes: ['NOME-B'],
        id: 1,
        location: '',
        name: 'Testinen Testi',
        phone: '',
      },
      { district: 'Helsingin kennelpiiri', eventTypes: ['NOME-B'], id: 2, name: 'Ilman Kenttiä' },
      { eventTypes: ['NOME-B'], id: 3, name: 'Testinen Testi' },
    ])
  })

  it.each<[string, ListResult]>([
    ['refused', refused],
    ['not found', { status: 404, virheet: ['Ei tulosta'] }],
    ['empty', { json: [], status: 200 }],
  ])('goes on past a list that is %s, and says that nothing is known of its people', async (_, result) => {
    const directory = await read({ MEJÄ: result, 'NOME-B': { json: [row], status: 200 } })

    expect(directory).toMatchObject({ people: [{ eventTypes: ['NOME-B'], id: 1 }], read: ['NOME-B'], unread: ['MEJÄ'] })
    expect(loggedLines(warnSpy)).toEqual([
      expect.objectContaining({ eventType: 'MEJÄ', label: 'judges', status: result.status }),
    ])
  })

  it.each<[string, ListResult]>([
    ['a server error', { status: 500 }],
    ['a refusal for too many calls', { status: 429 }],
    ['a call that got no answer', { error: 'timeout', status: 0 }],
    ['an answer that is not JSON', { error: 'Response is not JSON', status: 200 }],
    ['an answer without a body', { status: 200 }],
    // What the API could send against its types: the cast is the point of these two.
    ['an answer that is not a list', { json: {} as KLIntKoeHenkilö[], status: 200 }],
    ['a row without a member number', { json: [row, { nimi: 'x' } as KLIntKoeHenkilö], status: 200 }],
    ['a row without a name', { json: [{ ...row, nimi: ' ' }], status: 200 }],
  ])('gives nothing at all after %s', async (_, result) => {
    await expect(read({ 'NOME-A': { json: [row], status: 200 }, 'NOME-B': result })).resolves.toBeUndefined()

    expect(loggedLines(errorSpy)).toEqual([
      expect.objectContaining({ context: 'test', eventType: 'NOME-B', label: 'judges', status: result.status }),
    ])
  })

  it.each([{ status: 500 }, { json: [], status: 200 }])('gives nothing without the districts: %j', async (result) => {
    readDistricts.mockResolvedValue(result)

    await expect(read({ 'NOME-B': { json: [row], status: 200 } })).resolves.toBeUndefined()

    expect(readList).not.toHaveBeenCalled()
    expect(loggedLines(errorSpy)).toEqual([
      expect.objectContaining({ message: 'failed to fetch districts, aborting', status: result.status }),
    ])
  })
})

describe('syncOfficialDirectory', () => {
  const now = '2024-05-30T20:00:00.000Z'
  const returning: JsonJudge = {
    ...stored,
    deletedAt: '2024-03-01T00:00:00.000Z',
    deletedBy: 'system',
    languages: ['fi'],
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(now))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const run = async (rows: JsonJudge[], directory: FetchedDirectory) => {
    const written: JsonJudge[] = []
    const { kept, listed: live } = await syncOfficialDirectory<PartialJsonJudge, JsonJudge>(directory, {
      create: (entry, at): JsonJudge => ({
        active: true,
        createdAt: at,
        createdBy: 'system',
        languages: [],
        modifiedAt: at,
        modifiedBy: 'system',
        ...entry,
      }),
      label: 'judge',
      partialize: ({ district, email, eventTypes, id, location, name, official, phone }) => ({
        district,
        email,
        eventTypes,
        id,
        location,
        name,
        official,
        phone,
      }),
      readAll: async () => rows,
      toEntry: (complete) => ({ ...complete, official: true }),
      writeAll: async (entries) => {
        written.push(...entries)
      },
    })
    return { kept, live, written }
  }
  const sync = async (rows: JsonJudge[], people: FetchedPerson[]) =>
    (await run(rows, { people, read: ['NOME-B'], unread: [] })).written

  it('restores a deleted entry that is back on the list, in place, once', async () => {
    const row = structuredClone(returning)

    const written = await sync([row], [entry])

    expect(written).toHaveLength(1)
    expect(written[0]).toBe(row)
    expect(written[0]).toEqual({ ...stored, languages: ['fi'], modifiedAt: now, modifiedBy: 'system' })
    expect(written[0].deletedAt).toBeUndefined()
    expect(written[0].deletedBy).toBeUndefined()
  })

  it('gives the restored entry a stamp that brings it back to a client that saw the deletion', async () => {
    const written = await sync([structuredClone(returning)], [entry])

    expect(Date.parse(written[0].modifiedAt)).toBeGreaterThan(Date.parse('2024-03-01T00:00:00.000Z'))
    expect(collectionChangesSince(written, new Date('2024-03-01T00:00:00.000Z'))).toEqual({
      cursor: Date.parse(now),
      deletedIds: [],
      items: written,
    })
  })

  it('writes nothing for a live entry whose Kennel Club fields did not change', async () => {
    await expect(sync([structuredClone(stored)], [entry])).resolves.toEqual([])
  })

  it('restores a deleted entry with the contacts it had, when the answer has none', async () => {
    const row = { ...returning, location: 'Espoo', phone: '040' }

    const written = await sync([row], [{ eventTypes: ['NOME-B'], id: entry.id, name: entry.name }])

    expect(written).toEqual([expect.objectContaining({ email: stored.email, location: 'Espoo', phone: '040' })])
  })

  it('takes the right to a type away from a person who is no longer on its list', async () => {
    const { live } = await run([{ ...stored, eventTypes: ['NOME-B', 'NOU'] }], {
      people: [entry],
      read: ['NOME-B', 'NOU'],
      unread: [],
    })

    expect(live).toEqual([entry])
  })

  it('leaves a type nobody asked for with a person who stays', async () => {
    const listed: JsonJudge = { ...stored, eventTypes: ['NOME-B', 'NKM'] }
    const unlisted: JsonJudge = { ...stored, eventTypes: ['MEJÄ', 'NKM'], id: 789 }

    const { live, written } = await run([listed, unlisted], { people: [entry], read: ['NOME-B'], unread: ['MEJÄ'] })

    expect(written).toEqual([])
    expect(live).toEqual([{ ...entry, eventTypes: ['NOME-B', 'NKM'] }])
  })

  it('leaves an entry deleted earlier alone while it stays off the list', async () => {
    const written = await sync([structuredClone(returning)], [{ ...entry, id: 789 }])

    expect(written).toEqual([expect.objectContaining({ id: 789 })])
  })

  describe('a type whose list could not be had', () => {
    const read = { read: ['NOME-B', 'NOU'], unread: ['MEJÄ'] }
    const other: FetchedPerson = { ...entry, id: 789 }

    it('keeps a person known for it alone as they are, and tells them from the listed', async () => {
      const row: JsonJudge = { ...stored, eventTypes: ['MEJÄ'], phone: '040' }

      // VEPE could not be read either, but that gives it to nobody.
      const { kept, live, written } = await run([structuredClone(row)], {
        people: [other],
        read: read.read,
        unread: ['MEJÄ', 'VEPE'],
      })

      expect(written).toEqual([expect.objectContaining({ id: 789 })])
      expect(live).toEqual([expect.objectContaining({ id: 789 })])
      expect(kept).toEqual([expect.objectContaining({ eventTypes: ['MEJÄ'], id: row.id })])
    })

    it('stays with a person who is on another list', async () => {
      const row: JsonJudge = { ...stored, eventTypes: ['MEJÄ', 'NOME-B'] }

      const { live, written } = await run([row], { people: [{ ...entry, eventTypes: ['NOME-B', 'NOU'] }], ...read })

      expect(written).toEqual([{ ...stored, eventTypes: ['MEJÄ', 'NOME-B', 'NOU'], modifiedAt: now }])
      expect(live).toEqual([{ ...entry, eventTypes: ['MEJÄ', 'NOME-B', 'NOU'] }])
    })

    it('is all that is left to a person off the lists that were read', async () => {
      const row: JsonJudge = { ...stored, eventTypes: ['NOME-B', 'MEJÄ'] }

      const { kept, written } = await run([row], { people: [other], ...read })

      expect(written).toContainEqual({ ...stored, eventTypes: ['MEJÄ'], modifiedAt: now })
      expect(kept).toEqual([expect.objectContaining({ eventTypes: ['MEJÄ'], id: row.id })])
      expect(row.deletedAt).toBeUndefined()
    })

    it('does not bring back a person deleted earlier, nor the rights of one who comes back', async () => {
      const gone: JsonJudge = { ...returning, eventTypes: ['MEJÄ'], id: 456 }
      const back: JsonJudge = { ...returning, eventTypes: ['MEJÄ', 'NOME-B'] }

      const { live, written } = await run([gone, back], { people: [entry], ...read })

      expect(written).toEqual([{ ...back, eventTypes: ['NOME-B'], modifiedAt: now, modifiedBy: 'system' }])
      expect(live).toEqual([entry])
    })
  })

  it('deletes a person off every list that was read, whatever types nobody asked for they had', async () => {
    const row: JsonJudge = { ...stored, eventTypes: ['NOME-B', 'NKM'] }

    const written = await sync([row], [{ ...entry, id: 789 }])

    expect(written).toContainEqual({ ...row, deletedAt: now, deletedBy: 'system' })
  })

  it('writes nothing for the same rights listed in another order', async () => {
    const row: JsonJudge = { ...stored, eventTypes: ['NOU', 'NOME-B'] }

    const { written } = await run([row], {
      people: [{ ...entry, eventTypes: ['NOME-B', 'NOU'] }],
      read: ['NOME-B', 'NOU'],
      unread: [],
    })

    expect(written).toEqual([])
  })

  describe('a contact field', () => {
    const row: JsonJudge = { ...stored, location: 'Espoo', phone: '040' }

    it('that is not in the answer stays as stored', async () => {
      const { live, written } = await run([structuredClone(row)], {
        people: [{ eventTypes: ['NOME-B'], id: entry.id, name: entry.name }],
        read: ['NOME-B'],
        unread: [],
      })

      expect(written).toEqual([])
      expect(live).toEqual([{ ...entry, location: 'Espoo', phone: '040' }])
    })

    it('that is empty in the answer is emptied', async () => {
      const written = await sync([structuredClone(row)], [{ ...entry, email: '', location: '', phone: '' }])

      expect(written).toEqual([{ ...row, email: '', location: '', modifiedAt: now, phone: '' }])
    })

    it('that is not in the answer is empty for a new person', async () => {
      const written = await sync([], [{ eventTypes: ['NOME-B'], id: 789, name: 'New Person' }])

      expect(written).toEqual([expect.objectContaining({ district: '', email: '', id: 789, name: 'New Person' })])
    })
  })
})
