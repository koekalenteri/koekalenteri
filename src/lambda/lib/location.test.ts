import type { Location } from '../../types'
import type { LocationSnapshot } from './repositories/locationRepository'
import { vi } from 'vitest'

const read = vi.fn<() => Promise<LocationSnapshot | undefined>>()
const write = vi.fn<(snapshot: Omit<LocationSnapshot, 'id'>) => Promise<void>>()
vi.doMock('./repositories/locationRepository', () => ({
  readLocationSnapshot: read,
  writeLocationSnapshot: write,
}))

const { fetchLocations, syncLocations } = await import('./location')

const town = (paikkakunta_FI: string, kuntanumero: number, kennelpiiri = 'Uudenmaan kennelpiiri') => ({
  kennelpiiri,
  kennelpiirinumero: 1,
  kuntanumero,
  paikkakunta_FI,
  paikkakunta_SV: `${paikkakunta_FI} sv`,
})

describe('fetchLocations', () => {
  const luePaikkakunnat = vi.fn()
  const fetch = () => fetchLocations({ luePaikkakunnat })

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('capitalizes, dedupes by name and sorts the municipalities', async () => {
    luePaikkakunnat.mockResolvedValueOnce({
      json: [
        town('VANTAA', 2),
        town('Ähtäri', 3, 'POHJANMAAN KENNELPIIRI'),
        town('Espoo', 1),
        town('ESPOO', 1, 'Pohjanmaan kennelpiiri'),
        { paikkakunta_FI: '' },
      ],
      status: 200,
    })

    await expect(fetch()).resolves.toEqual([
      { district: 'Uudenmaan Kennelpiiri', id: 1, name: 'Espoo' },
      { district: 'Uudenmaan Kennelpiiri', id: 2, name: 'Vantaa' },
      { district: 'Pohjanmaan Kennelpiiri', id: 3, name: 'Ähtäri' },
    ])
  })

  it.each([
    { status: 403 },
    { error: 'timeout', status: 0 },
    { json: [town('Espoo', 1)], status: 500 },
    { status: 200 },
    { json: [town('Espoo', 1), { ...town('Vantaa', 2), kuntanumero: undefined }], status: 200 },
    { json: [town('Espoo', 1), town('Vantaa', 2, '')], status: 200 },
  ])('returns undefined when the list can not be fetched: %j', async (answer) => {
    luePaikkakunnat.mockResolvedValueOnce(answer)

    await expect(fetch()).resolves.toBeUndefined()
  })
})

describe('syncLocations', () => {
  const locations: Location[] = [{ district: 'Uudenmaan Kennelpiiri', id: 1, name: 'Espoo' }]

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    read.mockReset()
    write.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not write when the list is unchanged', async () => {
    read.mockResolvedValueOnce({ count: 1, id: 'fi', items: locations, modifiedAt: 'earlier' })

    await expect(syncLocations(locations)).resolves.toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('writes a new snapshot when the list changed', async () => {
    read.mockResolvedValueOnce({ count: 1, id: 'fi', items: locations, modifiedAt: 'earlier' })
    const changed = [...locations, { district: 'Uudenmaan Kennelpiiri', id: 2, name: 'Vantaa' }]

    await expect(syncLocations(changed)).resolves.toBe(true)
    expect(write).toHaveBeenCalledWith({
      count: 2,
      items: changed,
      modifiedAt: expect.any(String),
    })
  })

  it('writes the first snapshot when there is nothing stored', async () => {
    read.mockResolvedValueOnce(undefined)

    await expect(syncLocations(locations)).resolves.toBe(true)
    expect(write).toHaveBeenCalled()
  })

  it('never empties the snapshot', async () => {
    await expect(syncLocations([])).resolves.toBe(false)
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
})
