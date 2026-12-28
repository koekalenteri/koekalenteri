import type { JsonJudge } from '../../types'
import type { PartialJsonJudge } from './judge'
import type { DirectoryApi, FetchedDirectory } from './officialDirectory'
import { vi } from 'vitest'
import { loggedLines } from '../test-utils/logs'

vi.useFakeTimers()
vi.setSystemTime(new Date('2024-05-30T20:00:00Z'))
vi.doMock('nanoid', () => ({ nanoid: () => 'test-id' }))

// The rows the table holds, deleted ones included. The two readers see them the way the real
// client does: the live reader without the deleted rows, the other with them (KOE-1569).
const mockReadAll = vi.fn<() => Promise<JsonJudge[]>>().mockResolvedValue([])
const readLive = async () => (await mockReadAll()).filter((row) => !row.deletedAt)
const mockBatchWrite = vi.fn<(items: JsonJudge[]) => Promise<void>>().mockResolvedValue(undefined)
vi.doMock('./repositories/judgeRepository', () => ({
  readJudges: readLive,
  readJudgesIncludingDeleted: mockReadAll,
  writeJudges: mockBatchWrite,
}))

/** The lists of both types as read, with these people on them. */
const listed = (people: FetchedDirectory['people']): FetchedDirectory => ({
  people,
  read: ['NOME-A', 'NOME-B'],
  unread: [],
})

const { fetchJudgesForEventTypes, partializeJudge, updateJudges } = await import('./judge')

describe('judge', () => {
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('fetchJudgesForEventTypes', () => {
    it("reads the judges' own list of each event type", async () => {
      const person = {
        jäsennumero: 1,
        kennelpiiri: 5,
        nimi: 'testinen testi',
        paikkakunta: 'jossain',
        puhelin: '040',
        sähköposti: 'Testi1@example.com',
      }
      const read = vi.fn<DirectoryApi['lueYlituomarit']>().mockResolvedValue({ json: [person], status: 200 })
      const klint: DirectoryApi = {
        lueKennelpiirit: async () => ({ json: [{ kennelpiiri: 'Piiri', numero: 5 }], status: 200 }),
        lueKoetoimitsijat: vi.fn(),
        lueYlituomarit: read,
      }

      const result = await fetchJudgesForEventTypes(klint, ['NOME-A', 'NOME-B'])

      expect(read.mock.calls).toEqual([[{ koemuoto: 'NOME-A' }], [{ koemuoto: 'NOME-B' }]])
      expect(result).toEqual({
        people: [
          {
            district: 'Piiri',
            email: 'testi1@example.com',
            eventTypes: ['NOME-A', 'NOME-B'],
            id: 1,
            location: 'Jossain',
            name: 'Testinen Testi',
            phone: '040',
          },
        ],
        read: ['NOME-A', 'NOME-B'],
        unread: [],
      })
    })
  })

  describe('partializeJudge', () => {
    it('should remove excess properties', () => {
      const fullJudge: Required<JsonJudge> = {
        active: false,
        createdAt: 'createdAt',
        createdBy: 'createdBy',
        deletedAt: 'deletedAt',
        deletedBy: 'deletedBy',
        district: 'district',
        email: 'email',
        eventTypes: [],
        id: 0,
        languages: [],
        location: 'location',
        mockTrial: true,
        modifiedAt: 'modifiedAt',
        modifiedBy: 'modifiedBy',
        name: 'name',
        official: false,
        phone: 'phone',
        updatedAt: 'updatedAt',
      }
      // `mockTrial` is the app's own (KOE-1357), like `active`: the Kennel Club sync must not compare or overwrite it.
      expect(partializeJudge(fullJudge)).toMatchInlineSnapshot(`
        {
          "district": "district",
          "email": "email",
          "eventTypes": [],
          "id": 0,
          "location": "location",
          "name": "name",
          "official": false,
          "phone": "phone",
        }
      `)
    })
    it('should include optional properties', () => {
      const judge: JsonJudge = {
        createdAt: 'createdAt',
        createdBy: 'createdBy',
        deletedAt: 'deletedAt',
        deletedBy: 'deletedBy',
        district: 'district',
        email: 'email',
        eventTypes: [],
        id: 0,
        languages: [],
        modifiedAt: 'modifiedAt',
        modifiedBy: 'modifiedBy',
        name: 'name',
      }
      expect(partializeJudge(judge)).toMatchInlineSnapshot(`
        {
          "district": "district",
          "email": "email",
          "eventTypes": [],
          "id": 0,
          "location": undefined,
          "name": "name",
          "official": undefined,
          "phone": undefined,
        }
      `)
    })
  })

  describe('updateJudges', () => {
    it('should do nothing with empty array', async () => {
      await updateJudges(listed([]))

      expect(mockReadAll).not.toHaveBeenCalled()
      expect(mockBatchWrite).not.toHaveBeenCalled()
    })

    it('should add new judges', async () => {
      await updateJudges(
        listed([
          {
            district: 'some district',
            email: 'test@example.com',
            eventTypes: ['NOME-B'],
            id: 0,
            name: 'test',
          },
        ])
      )

      expect(mockReadAll).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledWith([
        {
          active: true,
          createdAt: '2024-05-30T20:00:00.000Z',
          createdBy: 'system',
          district: 'some district',
          email: 'test@example.com',
          eventTypes: ['NOME-B'],
          id: 0,
          languages: [],
          modifiedAt: '2024-05-30T20:00:00.000Z',
          modifiedBy: 'system',
          name: 'test',
          official: true,
        },
      ])
      expect(loggedLines(infoSpy)).toEqual([
        expect.objectContaining({ id: 0, label: 'judge', message: 'new directory entry' }),
      ])
    })

    it('should update judges', async () => {
      const existing: JsonJudge = {
        active: true,
        createdAt: '2024-05-30T20:00:00.000Z',
        createdBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        languages: [],
        modifiedAt: '2024-05-30T20:00:00.000Z',
        modifiedBy: 'system',
        name: 'test',
        official: true,
      }
      mockReadAll.mockResolvedValueOnce([existing])

      await updateJudges(
        listed([
          {
            district: existing.district,
            email: existing.email,
            eventTypes: ['NOME-B', 'NOME-A'],
            id: existing.id,
            location: 'home',
            name: existing.name,
          },
        ])
      )

      expect(mockReadAll).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledWith([
        {
          ...existing,
          eventTypes: ['NOME-B', 'NOME-A'],
          location: 'home',
        },
      ])
      expect(loggedLines(infoSpy)).toEqual([
        expect.objectContaining({
          changedKeys: ['eventTypes', 'location'],
          id: 123,
          label: 'judge',
          message: 'updating directory entry',
        }),
      ])
    })

    it('should delete judges', async () => {
      const existing: JsonJudge = {
        active: true,
        createdAt: '2024-05-30T20:00:00.000Z',
        createdBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        languages: [],
        modifiedAt: '2024-05-30T20:00:00.000Z',
        modifiedBy: 'system',
        name: 'test',
        official: true,
      }
      mockReadAll.mockResolvedValueOnce([existing])

      const added: PartialJsonJudge = {
        district: 'other district',
        email: 'other@example.com',
        eventTypes: ['NOME-A'],
        id: 222,
        name: 'other',
      }

      await updateJudges(listed([added]))

      expect(mockReadAll).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledWith([
        {
          ...added,
          active: true,
          createdAt: new Date().toISOString(),
          createdBy: 'system',
          languages: [],
          modifiedAt: new Date().toISOString(),
          modifiedBy: 'system',
          official: true,
        },
        {
          ...existing,
          deletedAt: new Date().toISOString(),
          deletedBy: 'system',
        },
      ])
      expect(loggedLines(infoSpy)).toEqual([
        expect.objectContaining({ id: 222, label: 'judge', message: 'new directory entry' }),
        expect.objectContaining({ id: 123, label: 'judge', message: 'deleting directory entry' }),
      ])
    })

    describe('a deleted judge back on the Kennel Club list', () => {
      const deleted: JsonJudge = {
        active: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        createdBy: 'system',
        deletedAt: '2024-03-01T00:00:00.000Z',
        deletedBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        languages: ['fi', 'sv'],
        mockTrial: true,
        modifiedAt: '2024-01-01T00:00:00.000Z',
        modifiedBy: 'admin',
        name: 'test',
        official: true,
      }
      const back = {
        district: deleted.district,
        email: deleted.email,
        eventTypes: deleted.eventTypes,
        id: deleted.id,
        name: deleted.name,
      }

      it('is restored with what the app stored for it, though the Kennel Club fields did not change', async () => {
        mockReadAll.mockResolvedValueOnce([structuredClone(deleted)])

        await updateJudges(listed([back]))

        expect(mockBatchWrite).toHaveBeenCalledTimes(1)
        expect(mockBatchWrite).toHaveBeenCalledWith([
          {
            active: false,
            createdAt: '2024-01-01T00:00:00.000Z',
            createdBy: 'system',
            district: 'some district',
            email: 'test@example.com',
            eventTypes: ['NOME-B'],
            id: 123,
            languages: ['fi', 'sv'],
            mockTrial: true,
            modifiedAt: '2024-05-30T20:00:00.000Z',
            modifiedBy: 'system',
            name: 'test',
            official: true,
          },
        ])
        expect(loggedLines(infoSpy)).toEqual([
          expect.objectContaining({ id: 123, label: 'judge', message: 'restoring directory entry' }),
        ])
      })

      it('is restored with the changed Kennel Club fields', async () => {
        mockReadAll.mockResolvedValueOnce([structuredClone(deleted)])

        await updateJudges(listed([{ ...back, location: 'home' }]))

        expect(mockBatchWrite).toHaveBeenCalledTimes(1)
        expect(mockBatchWrite).toHaveBeenCalledWith([
          {
            active: false,
            createdAt: '2024-01-01T00:00:00.000Z',
            createdBy: 'system',
            district: 'some district',
            email: 'test@example.com',
            eventTypes: ['NOME-B'],
            id: 123,
            languages: ['fi', 'sv'],
            location: 'home',
            mockTrial: true,
            modifiedAt: '2024-05-30T20:00:00.000Z',
            modifiedBy: 'system',
            name: 'test',
            official: true,
          },
        ])
      })
    })
  })
})
