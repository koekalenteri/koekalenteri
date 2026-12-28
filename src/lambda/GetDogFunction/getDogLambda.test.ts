import type { JsonDog, JsonEventType, JsonTestResult } from '../../types'
import type KLIntegraatio from '../lib/KLIntegraatio'
import type { KLIntKoetulos, KLIntKoira } from '../types/KLIntegraatio'
import { vi } from 'vitest'
import { constructAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockReadDog = vi.fn<(regNo: string) => Promise<JsonDog | undefined>>()
const mockWriteDog = vi.fn<(dog: JsonDog) => Promise<void>>()

vi.doMock('../lib/repositories/dogRepository', () => ({
  readDog: mockReadDog,
  writeDog: mockWriteDog,
}))

// The event types, read for the active ones the results are filtered by.
const mockReadAll = vi.fn<() => Promise<Pick<JsonEventType, 'active' | 'eventType'>[]>>()

vi.doMock('../lib/repositories/eventTypeRepository', () => ({
  readEventTypes: mockReadAll,
}))

const klint = {
  lueKoira: vi.fn<KLIntegraatio['lueKoira']>(),
  lueKoiranKoetulokset: vi.fn<KLIntegraatio['lueKoiranKoetulokset']>(),
}
vi.doMock('../lib/KLIntegraatio', async () => ({
  ...(await vi.importActual<typeof import('../lib/KLIntegraatio')>('../lib/KLIntegraatio')),
  getKLIntegraatio: () => klint,
}))

const { default: getDogHandler, filterDogResults } = await import('./handler')

describe('getDogHandler', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  const noDog = { status: 404, virheet: ['Ei tulosta'] }
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
  const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-06-20T10:00:00.000Z'))
  })

  beforeEach(() => {
    vi.clearAllMocks()
    klint.lueKoira.mockReset()
    klint.lueKoiranKoetulokset.mockReset()
    mockReadAll.mockResolvedValue([
      { active: true, eventType: 'NOU' },
      { active: true, eventType: 'NOME-B' },
      { active: true, eventType: 'NOME-A' },
      { active: true, eventType: 'NOWT' },
    ])
  })

  afterAll(() => {
    infoSpy.mockRestore()
    vi.useRealTimers()
  })

  it('filters dog results using active event types without mutating the stored dog', () => {
    const result: Omit<JsonTestResult, 'type'> = {
      class: 'ALO',
      date: '2024-01-01',
      judge: 'Judge',
      location: 'Helsinki',
      result: 'ALO1',
    }
    const dog = {
      regNo: 'FI12345/24',
      results: [
        { ...result, type: 'NOME-B' },
        { ...result, type: 'VEPE' },
        { ...result, type: 'NOU' },
      ],
    }

    const filtered = filterDogResults(dog, [
      { active: true, eventType: 'NOME-B' },
      { active: false, eventType: 'VEPE' },
      { active: true, eventType: 'NOU' },
    ])

    expect(filtered.results).toEqual([
      expect.objectContaining({ type: 'NOME-B' }),
      expect.objectContaining({ type: 'NOU' }),
    ])
    expect(dog.results).toHaveLength(3)
  })

  it('should handle basic 404', async () => {
    klint.lueKoira.mockResolvedValueOnce(noDog)
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(mockReadDog).toHaveBeenCalledWith('FI12345/24')
    expect(mockReadDog).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toBe(404)
    expect(res.body).toBe(JSON.stringify({ error: 'not found' }))

    expect(loggedLines(debugSpy)).toContainEqual(
      expect.objectContaining({ cached: false, itemAge: 0, message: 'cached dog', refresh: false })
    )
    // An unknown dog is an answer, not an error.
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('should handle multiple tildes in regNo', async () => {
    mockReadDog.mockResolvedValueOnce({ refreshDate: '2024-06-20T09:55:00.000Z', regNo: 'FI123/45/67' })
    await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI123~45~67' } }))
    expect(mockReadDog).toHaveBeenCalledWith('FI123/45/67')
  })

  it('should refresh data', async () => {
    mockReadDog.mockResolvedValueOnce({ refreshDate: '2023-01-01', regNo: 'FI12345/24' })
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      titles: '',
    }

    expect(mockReadDog).toHaveBeenCalledWith('FI12345/24')
    expect(mockReadDog).toHaveBeenCalledTimes(1)
    expect(mockWriteDog).toHaveBeenCalledWith(refreshedDog)
    expect(mockWriteDog).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual(refreshedDog)

    expect(loggedLines(debugSpy)).toContainEqual(
      expect.objectContaining({ cached: true, itemAge: 772440, message: 'cached dog', refresh: true })
    )
  })

  // Kennelliitto's days are stored as day keys (KOE-1548). Its empty date is an answer, no birth date, and
  // replaces the stored one; a missing date says nothing and does not.
  describe("Kennelliitto's days", () => {
    const refreshWith = async (syntymäaika: string | null, aika: string) => {
      mockReadDog.mockResolvedValueOnce({ dob: '2020-05-05', refreshDate: '2023-01-01', regNo: 'FI12345/24' })
      klint.lueKoira.mockResolvedValueOnce({
        json: {
          id: 123,
          id_Sukupuoli: 102,
          nimi: 'koera',
          rekisterinumero: 'FI12345/24',
          rotukoodi: '122',
          syntymäaika,
        } as KLIntKoira,
        status: 200,
      })
      klint.lueKoiranKoetulokset.mockResolvedValueOnce({
        json: [{ aika, koemuoto: 'NOU', luokka: '', paikkakunta: 'L', tulos: 'NOU1', tuomari: 'J' } as KLIntKoetulos],
        status: 200,
      })
      await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))
    }

    it.each([
      ['a stamp', '2021-01-01T00:00:00', '2024-06-01T00:00:00'],
      ['a bare day', '2021-01-01', '2024-06-01'],
    ])('stores the birth date and the result day of %s as keys', async (_name, syntymäaika, aika) => {
      await refreshWith(syntymäaika, aika)

      expect(mockWriteDog).toHaveBeenLastCalledWith(
        expect.objectContaining({ dob: '2021-01-01', results: [expect.objectContaining({ date: '2024-06-01' })] })
      )
    })

    it.each([
      ['no birth date for its empty date', '0001-01-01T00:00:00', undefined],
      ['the birth date it held for a missing one', null, '2020-05-05'],
    ])('stores %s', async (_name, syntymäaika, dob) => {
      await refreshWith(syntymäaika, '0001-01-01T00:00:00')

      expect(mockWriteDog).toHaveBeenLastCalledWith(
        expect.objectContaining({ dob, results: [expect.objectContaining({ date: '' })] })
      )
    })
  })

  it('should return dog with empty results when lueKoiranKoetulokset fails', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ error: 'timeout', status: 0 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      titles: '',
    }

    expect(mockReadDog).toHaveBeenCalledWith('FI12345/24')
    expect(mockReadDog).toHaveBeenCalledTimes(1)
    expect(mockWriteDog).toHaveBeenCalledWith(refreshedDog)
    expect(mockWriteDog).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual(refreshedDog)

    expect(loggedLines(errorSpy)).toContainEqual(
      expect.objectContaining({ error: 'timeout', message: 'lueKoiranKoetulokset failed', regNo: 'FI12345/24' })
    )
  })

  it('re-reads a stored dog that has no refreshDate and stamps it (KOE-1650)', async () => {
    mockReadDog.mockResolvedValueOnce({ regNo: 'FI12345/24', rfid: 'FIN12345' })
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2010-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: 'FIN12345',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })

    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(res.statusCode).toBe(200)
    expect(klint.lueKoira).toHaveBeenCalledTimes(1)
    expect(mockWriteDog).toHaveBeenCalledWith(
      expect.objectContaining({ refreshDate: '2024-06-20T10:00:00.000Z', regNo: 'FI12345/24', rfid: 'FIN12345' })
    )
  })

  it('should not refresh fresh data', async () => {
    const cachedDog = {
      refreshDate: '2024-06-20T09:55:00.000Z',
      regNo: 'FI12345/24',
    }

    mockReadDog.mockResolvedValueOnce(cachedDog)
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(klint.lueKoira).not.toHaveBeenCalled()

    expect(mockReadDog).toHaveBeenCalledWith('FI12345/24')
    expect(mockReadDog).toHaveBeenCalledTimes(1)
    expect(mockWriteDog).not.toHaveBeenCalled()

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual(JSON.stringify(cachedDog))

    expect(loggedLines(debugSpy)).toContainEqual(
      expect.objectContaining({ cached: true, itemAge: 5, message: 'cached dog', refresh: false })
    )
  })

  // `?refresh` needs no sign-in, and each one used to cost a Kennelliitto call (KOE-1620).
  describe('a forced refresh', () => {
    const klDog = {
      id: 123,
      id_Sukupuoli: 102,
      nimi: 'koera',
      rekisterinumero: 'FI12345/24',
      rotukoodi: '122',
      syntymäaika: '2010-01-01T00:00:00',
      tittelit: '',
      tunnistusmerkintä: 'FIN12345',
      väri: 'musta',
    } as KLIntKoira
    const refreshDog = () =>
      getDogHandler(
        constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' }, query: { refresh: 'true' } })
      )

    it('is ignored within a minute of the last one', async () => {
      const cachedDog = { refreshDate: '2024-06-20T09:59:30.000Z', regNo: 'FI12345/24' }
      mockReadDog.mockResolvedValueOnce(cachedDog)

      const res = await refreshDog()

      expect(klint.lueKoira).not.toHaveBeenCalled()
      expect(mockWriteDog).not.toHaveBeenCalled()
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.body)).toEqual(cachedDog)
    })

    it('reads Kennelliitto again once a minute has passed', async () => {
      mockReadDog.mockResolvedValueOnce({ refreshDate: '2024-06-20T09:58:00.000Z', regNo: 'FI12345/24' })
      klint.lueKoira.mockResolvedValueOnce({ json: klDog, status: 200 })
      klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })

      const res = await refreshDog()

      expect(res.statusCode).toBe(200)
      expect(klint.lueKoira).toHaveBeenCalledTimes(1)
      expect(mockWriteDog).toHaveBeenCalledWith(expect.objectContaining({ refreshDate: '2024-06-20T10:00:00.000Z' }))
    })
  })

  it('filters cached results in the endpoint response using active event types', async () => {
    const result: Omit<JsonTestResult, 'type'> = {
      class: 'ALO',
      date: '2024-01-01',
      judge: 'Judge',
      location: 'Helsinki',
      result: 'ALO1',
    }
    const cachedDog = {
      refreshDate: '2024-06-20T09:55:00.000Z',
      regNo: 'FI12345/24',
      results: [
        { ...result, type: 'NOME-B' },
        { ...result, type: 'VEPE' },
      ],
    }
    mockReadDog.mockResolvedValueOnce(cachedDog)
    mockReadAll.mockResolvedValueOnce([
      { active: true, eventType: 'NOME-B' },
      { active: false, eventType: 'VEPE' },
    ])

    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(mockReadAll).toHaveBeenCalledWith()
    expect(JSON.parse(res.body).results).toEqual([expect.objectContaining({ type: 'NOME-B' })])
    expect(mockWriteDog).not.toHaveBeenCalled()
  })

  it('should return dog with empty results when lueKoiranKoetulokset returns non-200', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 500 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      titles: '',
    }

    expect(JSON.parse(res.body)).toEqual(refreshedDog)
    expect(loggedLines(errorSpy)).toContainEqual(
      expect.objectContaining({ message: 'lueKoiranKoetulokset failed', regNo: 'FI12345/24', status: 500 })
    )
  })

  it('should parse results from Kennelliitto', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({
      json: [
        {
          aika: '2024-01-01',
          koemuoto: 'NOME-B',
          lisämerkinnät: 'sert',
          luokka: 'ALO',
          paikkakunta: 'Helsinki',
          pisteet: 95,
          sijoitus: 1,
          tapahtumantyyppiNimi: 'kansainvälinen',
          tarkenne: '',
          tulos: 'ALO1',
          tuomari: 'Tuomari A',
        },
        {
          aika: '2024-02-01',
          koemuoto: 'NOME-B',
          lisämerkinnät: 'vara-sert',
          luokka: 'AVO',
          paikkakunta: 'Espoo',
          pisteet: 85,
          sijoitus: 2,
          tapahtumantyyppiNimi: 'kansallinen',
          tarkenne: '',
          tulos: 'AVO2',
          tuomari: 'Tuomari B',
        },
        {
          aika: '2024-03-01',
          koemuoto: 'NOME-A',
          lisämerkinnät: 'cacit',
          luokka: 'VOI',
          paikkakunta: 'Vantaa',
          pisteet: 98,
          sijoitus: 1,
          tapahtumantyyppiNimi: 'kansainvälinen',
          tarkenne: '',
          tulos: 'VOI1',
          tuomari: 'Tuomari C',
        },
        {
          aika: '2024-04-01',
          koemuoto: 'NOME-A',
          lisämerkinnät: 'vara cacit',
          luokka: 'VOI',
          paikkakunta: 'Turku',
          pisteet: 97,
          sijoitus: 2,
          tapahtumantyyppiNimi: 'kansallinen',
          tarkenne: '',
          tulos: 'VOI1',
          tuomari: 'Tuomari D',
        },
        {
          aika: '2024-05-01',
          koemuoto: 'VEPE',
          lisämerkinnät: '',
          luokka: 'ALO',
          paikkakunta: 'Tampere',
          pisteet: 90,
          sijoitus: 1,
          tapahtumantyyppiNimi: 'kansallinen',
          tarkenne: '',
          tulos: 'ALO1',
          tuomari: 'Tuomari E',
        },
      ],
      status: 200,
    })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [
        {
          cacit: false,
          cert: true,
          class: 'ALO',
          date: '2024-01-01',
          ext: '',
          judge: 'Tuomari A',
          location: 'Helsinki',
          notes: 'sert',
          points: 95,
          rank: 1,
          resCacit: false,
          resCert: false,
          result: 'ALO1',
          subType: 'kansainvälinen',
          type: 'NOME-B',
        },
        {
          cacit: false,
          cert: false,
          class: 'AVO',
          date: '2024-02-01',
          ext: '',
          judge: 'Tuomari B',
          location: 'Espoo',
          notes: 'vara-sert',
          points: 85,
          rank: 2,
          resCacit: false,
          resCert: true,
          result: 'AVO2',
          subType: 'kansallinen',
          type: 'NOME-B',
        },
        {
          cacit: true,
          cert: false,
          class: 'VOI',
          date: '2024-03-01',
          ext: '',
          judge: 'Tuomari C',
          location: 'Vantaa',
          notes: 'cacit',
          points: 98,
          rank: 1,
          resCacit: false,
          resCert: false,
          result: 'VOI1',
          subType: 'kansainvälinen',
          type: 'NOME-A',
        },
        {
          cacit: false,
          cert: false,
          class: 'VOI',
          date: '2024-04-01',
          ext: '',
          judge: 'Tuomari D',
          location: 'Turku',
          notes: 'vara cacit',
          points: 97,
          rank: 2,
          resCacit: true,
          resCert: false,
          result: 'VOI1',
          subType: 'kansallinen',
          type: 'NOME-A',
        },
      ],
      rfid: '456',
      titles: '',
    }

    expect(JSON.parse(res.body)).toEqual(refreshedDog)
    expect(mockWriteDog).toHaveBeenCalledWith(
      expect.objectContaining({
        results: [...refreshedDog.results, expect.objectContaining({ type: 'VEPE' })],
      })
    )
  })

  it('should handle null results from Kennelliitto', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({
      // The wire can carry a literal null where the type says optional
      json: null as unknown as undefined,
      status: 200,
    })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      titles: '',
    }

    expect(JSON.parse(res.body)).toEqual(refreshedDog)
  })

  it('should refresh data when refresh query parameter is present', async () => {
    mockReadDog.mockResolvedValueOnce({ refreshDate: '2024-06-20T09:55:00.000Z', regNo: 'FI12345/24' })
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 102,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })
    const res = await getDogHandler(
      constructAPIGwEvent('test', {
        pathParameters: { regNo: 'FI12345~24' },
        query: { refresh: 'true' },
      })
    )

    expect(mockReadDog).toHaveBeenCalledWith('FI12345/24')
    expect(mockWriteDog).toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
    expect(loggedLines(debugSpy)).toContainEqual(
      expect.objectContaining({ itemAge: 5, message: 'cached dog', refresh: true })
    )
  })

  it('should handle sire and dam API failures', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira
      .mockResolvedValueOnce({
        json: {
          id: 123,
          id_Emä: 789,
          id_Isä: 456,
          id_Sukupuoli: 102,
          nimi: 'koera',
          rekisterinumero: 'FI12345/24',
          rotukoodi: '122',
          syntymäaika: '2021-01-01T00:00:00',
          tittelit: '',
          tunnistusmerkintä: '456',
        } as KLIntKoira,
        status: 200,
      })
      .mockResolvedValueOnce({ status: 404 }) // sire fails
      .mockResolvedValueOnce({ status: 404 }) // dam fails
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      titles: '',
      // sire and dam not set due to failures
    }

    expect(JSON.parse(res.body)).toEqual(refreshedDog)
  })

  it('should fetch and include sire and dam successfully', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira
      .mockResolvedValueOnce({
        json: {
          id: 123,
          id_Emä: 789,
          id_Isä: 456,
          id_Sukupuoli: 102,
          nimi: 'koera',
          rekisterinumero: 'FI12345/24',
          rotukoodi: '122',
          syntymäaika: '2021-01-01T00:00:00',
          tittelit: '',
          tunnistusmerkintä: '456',
        } as KLIntKoira,
        status: 200,
      })
      .mockResolvedValueOnce({
        json: {
          nimi: ' Dam Name ',
          rekisterinumero: 'FI99999/20',
          tittelit: ' ',
        } as KLIntKoira,
        status: 200,
      })
      .mockResolvedValueOnce({
        json: {
          nimi: ' Sire Name ',
          rekisterinumero: 'FI88888/19',
          tittelit: ' CH ',
        } as KLIntKoira,
        status: 200,
      })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    const refreshedDog = {
      breedCode: '122',
      dam: { name: 'Dam Name' },
      dob: '2021-01-01',
      gender: 'F',
      kcId: 123,
      name: 'koera',
      refreshDate: '2024-06-20T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [],
      rfid: '456',
      sire: { name: 'CH Sire Name' },
      titles: '',
    }

    expect(klint.lueKoira).toHaveBeenNthCalledWith(2, { id: 789 })
    expect(klint.lueKoira).toHaveBeenNthCalledWith(3, { id: 456 })
    expect(JSON.parse(res.body)).toEqual(refreshedDog)
  })

  // One after another, the calls' limits would add up to more than the gateway's 29 s.
  it('asks the parents and the results at the same time', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    const answers: (() => void)[] = []
    const pending = () => new Promise<{ status: number }>((resolve) => answers.push(() => resolve({ status: 500 })))
    klint.lueKoira
      .mockResolvedValueOnce({
        json: { id: 123, id_Emä: 789, id_Isä: 456, rekisterinumero: 'FI12345/24' } as KLIntKoira,
        status: 200,
      })
      .mockImplementation(pending)
    klint.lueKoiranKoetulokset.mockImplementationOnce(pending)

    const answer = getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toHaveLength(3)
    for (const give of answers) give()

    expect((await answer).statusCode).toBe(200)
  })

  it('asks the results by the number Kennelliitto gives, and no parent it does not know', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: { id: 123, id_Emä: null, id_Isä: null, rekisterinumero: 'FI99999/24' } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })

    await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(klint.lueKoira.mock.calls).toEqual([[{ rekisterinumero: 'FI12345/24' }]])
    expect(klint.lueKoiranKoetulokset).toHaveBeenCalledWith({ Kieli: 1, rekisterinumero: 'FI99999/24' })
  })

  it('should handle different gender mappings', async () => {
    mockReadDog.mockResolvedValueOnce(undefined)
    klint.lueKoira.mockResolvedValueOnce({
      json: {
        id: 123,
        id_Sukupuoli: 101,
        nimi: 'koera',
        rekisterinumero: 'FI12345/24',
        rotukoodi: '122',
        syntymäaika: '2021-01-01T00:00:00',
        tittelit: '',
        tunnistusmerkintä: '456',
      } as KLIntKoira,
      status: 200,
    })
    klint.lueKoiranKoetulokset.mockResolvedValueOnce({ json: [], status: 200 })
    const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

    expect(JSON.parse(res.body).gender).toBe('M')
  })

  describe('a dog Kennelliitto does not give', () => {
    type Answer = Awaited<ReturnType<KLIntegraatio['lueKoira']>>
    const anHourOld = '2024-06-20T09:00:00.000Z'
    const overAnHourOld = '2024-06-20T08:59:00.000Z'

    const storedAt = (refreshDate?: string) => ({ name: 'Stored', refreshDate, regNo: 'FI12345/24', results: [] })
    const lookup = async (refreshDate: string | undefined, answer: Answer, query?: Record<string, string>) => {
      mockReadDog.mockResolvedValueOnce(storedAt(refreshDate))
      klint.lueKoira.mockResolvedValueOnce(answer)
      const res = await getDogHandler(
        constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' }, ...(query ? { query } : {}) })
      )
      // The stored row stays as it was: a date that moved would show a dog Kennelliitto does not have.
      expect(mockWriteDog).not.toHaveBeenCalled()
      return { body: JSON.parse(res.body), status: res.statusCode }
    }

    it('is the stored dog for an hour after it was last given, without asking', async () => {
      expect(await lookup(anHourOld, noDog)).toEqual({ body: storedAt(anHourOld), status: 200 })
      expect(klint.lueKoira).not.toHaveBeenCalled()
    })

    it.each([overAnHourOld, undefined])('is not found when it has no such dog, stored at %s', async (date) => {
      expect(await lookup(date, noDog)).toEqual({ body: { error: 'not found' }, status: 404 })
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it('is not found on the refresh the user asks for either', async () => {
      expect(await lookup(anHourOld, noDog, { refresh: 'true' })).toEqual({ body: { error: 'not found' }, status: 404 })
    })

    describe.each<Answer>([
      { error: 'timeout', status: 0 },
      { status: 500 },
      { status: 503 },
      { status: 401, virheet: ['Virheelliset kirjautumistiedot'] },
      { status: 403, virheet: ['Ei käyttöoikeutta.'] },
      { status: 404 },
      { error: 'Response is not a dog', status: 502 },
    ])('when it fails with %j', (failure) => {
      it.each([overAnHourOld, '2020-01-01T00:00:00.000Z', undefined])(
        'is the stored dog of %s, and the failure is logged as an error',
        async (date) => {
          expect(await lookup(date, failure)).toEqual({ body: storedAt(date), status: 200 })
          expect(loggedLines(errorSpy)).toContainEqual(
            expect.objectContaining({ message: 'lueKoira failed', status: failure.status })
          )
        }
      )

      it('is the stored dog on the refresh the user asks for too', async () => {
        const answer = await lookup(anHourOld, failure, { refresh: 'true' })

        expect(answer).toEqual({ body: storedAt(anHourOld), status: 200 })
      })

      it('is not found when no dog is stored, so that it can be typed in the form', async () => {
        mockReadDog.mockResolvedValueOnce(undefined)
        klint.lueKoira.mockResolvedValueOnce(failure)

        const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))

        expect(res.statusCode).toBe(404)
      })
    })
  })

  describe('a found dog keeps what is stored', () => {
    const stored = {
      breedCode: '122',
      dam: { name: 'Dam' },
      gender: 'F',
      name: 'Stored',
      refreshDate: '2024-06-19T10:00:00.000Z',
      regNo: 'FI12345/24',
      results: [{ class: 'ALO', date: '2024-01-01', judge: 'J', location: 'L', result: 'ALO1', type: 'NOME-B' }],
      rfid: '456',
      sire: { name: 'Sire' },
      titles: 'CH',
    } as const satisfies Omit<JsonDog, 'results'> & { results: readonly JsonTestResult[] }
    const lookup = async (resultAnswer: { status: number; virheet?: string[] }) => {
      mockReadDog.mockResolvedValueOnce({ ...stored, results: [...stored.results] })
      klint.lueKoira
        .mockResolvedValueOnce({
          json: { id: 1, id_Emä: 2, id_Isä: 3, rekisterinumero: 'FI12345/24' } as KLIntKoira,
          status: 200,
        })
        .mockResolvedValueOnce(noDog)
        .mockResolvedValueOnce({ status: 500 })
      klint.lueKoiranKoetulokset.mockResolvedValueOnce(resultAnswer)
      const res = await getDogHandler(constructAPIGwEvent('test', { pathParameters: { regNo: 'FI12345~24' } }))
      return JSON.parse(res.body)
    }

    it('of a field not in the answer, a parent not found or not read, and results that failed', async () => {
      const kept = { ...stored, kcId: 1, refreshDate: '2024-06-20T10:00:00.000Z' }

      expect(await lookup({ status: 500 })).toEqual(kept)
      expect(await lookup({ status: 404 })).toEqual(kept)
      expect(mockWriteDog).toHaveBeenCalledWith({ ...kept, dob: undefined })
    })

    it('but not of the results when Kennelliitto has none for the dog', async () => {
      expect((await lookup(noDog)).results).toEqual([])
    })
  })
})
