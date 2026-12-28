import type { JsonOfficial, Official } from '../../types'
import type { DirectoryApi, FetchedDirectory } from './officialDirectory'
import { vi } from 'vitest'
import { loggedLines } from '../test-utils/logs'

vi.useFakeTimers()
vi.setSystemTime(new Date('2024-05-30T20:00:00Z'))
vi.doMock('nanoid', () => ({ nanoid: () => 'test-id' }))

// The rows the table holds, deleted ones included. The two readers see them the way the real
// client does: the live reader without the deleted rows, the other with them (KOE-1569).
const mockReadAll = vi.fn<() => Promise<JsonOfficial[]>>().mockResolvedValue([])
const readLive = async () => (await mockReadAll()).filter((row) => !row.deletedAt)
const mockBatchWrite = vi.fn<(items: JsonOfficial[]) => Promise<void>>().mockResolvedValue(undefined)
vi.doMock('./repositories/officialRepository', () => ({
  readOfficials: readLive,
  readOfficialsIncludingDeleted: mockReadAll,
  writeOfficials: mockBatchWrite,
}))

/** The lists of both types as read, with these people on them. */
const listed = (people: FetchedDirectory['people']): FetchedDirectory => ({
  people,
  read: ['NOME-A', 'NOME-B'],
  unread: [],
})

const { fetchOfficialsForEventTypes, updateOfficials } = await import('./official')

describe('official', () => {
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('fetchOfficialsForEventTypes', () => {
    it("reads the officials' own list of each event type", async () => {
      const person = {
        jäsennumero: 1,
        kennelpiiri: 5,
        nimi: 'testinen testi',
        paikkakunta: 'jossain',
        puhelin: '040',
        sähköposti: 'Testi1@example.com',
      }
      const read = vi.fn<DirectoryApi['lueKoetoimitsijat']>().mockResolvedValue({ json: [person], status: 200 })
      const klint: DirectoryApi = {
        lueKennelpiirit: async () => ({ json: [{ kennelpiiri: 'Piiri', numero: 5 }], status: 200 }),
        lueKoetoimitsijat: read,
        lueYlituomarit: vi.fn(),
      }

      const result = await fetchOfficialsForEventTypes(klint, ['NOME-A', 'NOME-B'])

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

  describe('updateOfficials', () => {
    it('should do nothing with empty array', async () => {
      await updateOfficials(listed([]))

      expect(mockReadAll).not.toHaveBeenCalled()
      expect(mockBatchWrite).not.toHaveBeenCalled()
    })

    it('should add new officials', async () => {
      await updateOfficials(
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
          createdAt: '2024-05-30T20:00:00.000Z',
          createdBy: 'system',
          district: 'some district',
          email: 'test@example.com',
          eventTypes: ['NOME-B'],
          id: 0,
          modifiedAt: '2024-05-30T20:00:00.000Z',
          modifiedBy: 'system',
          name: 'test',
        },
      ])
      expect(loggedLines(infoSpy)).toEqual([
        expect.objectContaining({ id: 0, label: 'official', message: 'new directory entry' }),
      ])
    })

    it('should update officials', async () => {
      const existing: JsonOfficial = {
        createdAt: '2024-05-30T20:00:00.000Z',
        createdBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        modifiedAt: '2024-05-30T20:00:00.000Z',
        modifiedBy: 'system',
        name: 'test',
      }
      mockReadAll.mockResolvedValueOnce([existing])

      await updateOfficials(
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
          label: 'official',
          message: 'updating directory entry',
        }),
      ])
    })

    it('should delete officials', async () => {
      const existing: JsonOfficial = {
        createdAt: '2024-05-30T20:00:00.000Z',
        createdBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        modifiedAt: '2024-05-30T20:00:00.000Z',
        modifiedBy: 'system',
        name: 'test',
      }
      mockReadAll.mockResolvedValueOnce([existing])

      const added: Official = {
        district: 'other district',
        email: 'other@example.com',
        eventTypes: ['NOME-A'],
        id: 222,
        name: 'other',
      }

      await updateOfficials(listed([added]))

      expect(mockReadAll).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledTimes(1)
      expect(mockBatchWrite).toHaveBeenCalledWith([
        {
          ...added,
          createdAt: new Date().toISOString(),
          createdBy: 'system',
          modifiedAt: new Date().toISOString(),
          modifiedBy: 'system',
        },
        {
          ...existing,
          deletedAt: new Date().toISOString(),
          deletedBy: 'system',
        },
      ])
      expect(loggedLines(infoSpy)).toEqual([
        expect.objectContaining({ id: 222, label: 'official', message: 'new directory entry' }),
        expect.objectContaining({ id: 123, label: 'official', message: 'deleting directory entry' }),
      ])
    })

    describe('a deleted official back on the Kennel Club list', () => {
      const deleted: JsonOfficial = {
        createdAt: '2024-01-01T00:00:00.000Z',
        createdBy: 'system',
        deletedAt: '2024-03-01T00:00:00.000Z',
        deletedBy: 'system',
        district: 'some district',
        email: 'test@example.com',
        eventTypes: ['NOME-B'],
        id: 123,
        modifiedAt: '2024-01-01T00:00:00.000Z',
        modifiedBy: 'admin',
        name: 'test',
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

        await updateOfficials(listed([back]))

        expect(mockBatchWrite).toHaveBeenCalledTimes(1)
        expect(mockBatchWrite).toHaveBeenCalledWith([
          {
            createdAt: '2024-01-01T00:00:00.000Z',
            createdBy: 'system',
            district: 'some district',
            email: 'test@example.com',
            eventTypes: ['NOME-B'],
            id: 123,
            modifiedAt: '2024-05-30T20:00:00.000Z',
            modifiedBy: 'system',
            name: 'test',
          },
        ])
        expect(loggedLines(infoSpy)).toEqual([
          expect.objectContaining({ id: 123, label: 'official', message: 'restoring directory entry' }),
        ])
      })

      it('is restored with the changed Kennel Club fields', async () => {
        mockReadAll.mockResolvedValueOnce([structuredClone(deleted)])

        await updateOfficials(listed([{ ...back, location: 'home' }]))

        expect(mockBatchWrite).toHaveBeenCalledTimes(1)
        expect(mockBatchWrite).toHaveBeenCalledWith([
          {
            createdAt: '2024-01-01T00:00:00.000Z',
            createdBy: 'system',
            district: 'some district',
            email: 'test@example.com',
            eventTypes: ['NOME-B'],
            id: 123,
            location: 'home',
            modifiedAt: '2024-05-30T20:00:00.000Z',
            modifiedBy: 'system',
            name: 'test',
          },
        ])
      })
    })
  })
})
