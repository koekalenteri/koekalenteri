import type { KcIdLookupCriteria } from './kcTrial'
import { vi } from 'vitest'
import KLIntegraatio from './KLIntegraatio'
import kokeetSM from './KLIntegraatio-fixtures/kokeet-NOME-B-SM.json'
import kokeetNOU from './KLIntegraatio-fixtures/kokeet-NOU.json'
import kokeetNOUv101 from './KLIntegraatio-fixtures/kokeet-NOU-v1.01.json'
import { searchKcTrials } from './kcTrial'

vi.mock('./secrets', () => ({ getKLIntegraatioConfig: async () => ({}) }))

const config = {
  KL_API_PWD: 'pwd',
  KL_API_UID: 'uid',
  KL_INT_API_URL: 'https://rajapinta.example.test/Testi2/',
  KL_INT_SSO_URL: 'https://sso.example.test/token',
}

const criteria: KcIdLookupCriteria = {
  classes: [],
  endDate: '2026-09-27',
  eventType: 'NOU',
  location: 'Laukaa',
  name: '',
  organizer: { id: 'org-id' },
  startDate: '2026-09-26',
}

/** A server that takes the request and says nothing until the caller gives up. */
const hang = (signal?: AbortSignal | null) =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason))
  })

/** The token comes, the list comes or does not, and every Koe/Lue says nothing. */
const fakeFetch = (listAnswers: boolean | 'empty first') => {
  let lists = 0
  return (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('sso.example.test')) {
      return Promise.resolve(Response.json({ access_token: 't', expires_in: 3600, token_type: 'Bearer' }))
    }
    if (url.includes('Koe/Kokeet')) {
      lists++
      // The first list is empty, which is what widens the search by a week: the second says nothing.
      if (listAnswers === 'empty first' && lists === 1) {
        return Promise.resolve(Response.json({ virheet: ['Ei tulosta'] }, { status: 404 }))
      }
      if (listAnswers === true) return Promise.resolve(Response.json(kokeetNOU))
    }
    return hang(init?.signal)
  }
}

describe('searchKcTrials under the caller’s time', () => {
  const patient = () => new KLIntegraatio(async () => config, { timeoutMs: 60_000 })

  beforeAll(() => {
    // The client logs a call it gave up, which these tests cause on purpose.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  it('gives up the list when the caller does, as a service that did not answer', async () => {
    vi.stubGlobal('fetch', fakeFetch(false))

    await expect(
      searchKcTrials(patient(), criteria, 400294, { signal: AbortSignal.timeout(30) })
    ).rejects.toMatchObject({ status: 502 })
  })

  it('gives up the second list, the one with a week’s margin, when the caller does', async () => {
    vi.stubGlobal('fetch', fakeFetch('empty first'))

    await expect(
      searchKcTrials(patient(), criteria, 400294, { signal: AbortSignal.timeout(50) })
    ).rejects.toMatchObject({ status: 502 })
  })

  it('gives up the read of a trial’s details when the caller does, and answers with what the list gave', async () => {
    vi.stubGlobal('fetch', fakeFetch(true))

    const choices = await searchKcTrials(patient(), criteria, 400294, { signal: AbortSignal.timeout(80) })

    expect(choices.length).toBeGreaterThan(0)
    expect(choices.some((choice) => choice.kcGuid)).toEqual(true)
  })
})

/** The token comes and the list is the listings given; none has a GUID, so nothing is read with Koe/Lue. */
const listFetch = (listings: unknown[]) => (input: string | URL | Request) =>
  Promise.resolve(
    String(input).includes('sso.example.test')
      ? Response.json({ access_token: 't', expires_in: 3600, token_type: 'Bearer' })
      : Response.json(listings)
  )

describe('searchKcTrials ranking a one-day trial', () => {
  const oneDay: KcIdLookupCriteria = {
    ...criteria,
    endDate: '2026-09-26',
    name: 'Syyskoe',
    startDate: '2026-09-26',
  }
  const listing = { ...kokeetNOU[0], alku: '2026-09-26T00:00:00', koeGUID: null }
  // Two days at the event's place: it scores on the place, and misses on the last day.
  const twoDaysAtTheEventsPlace = {
    ...listing,
    loppu: '2026-09-27T00:00:00',
    paikkakunta: 'Laukaa',
    tapahtumanNimi: 'Kevät',
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    { loppu: '2026-09-26T00:00:00', name: 'its first day as the end' },
    { loppu: '', name: 'no end at all' },
    { loppu: '0001-01-01T00:00:00', name: "KL's empty date as the end" },
  ])('ranks a listing with $name as ending on its first day', async ({ loppu }) => {
    const oneDayElsewhere = { ...listing, loppu, paikkakunta: 'Jyväskylä', tapahtumanNimi: 'Syyskoe' }
    vi.stubGlobal('fetch', listFetch([twoDaysAtTheEventsPlace, oneDayElsewhere]))

    const choices = await searchKcTrials(new KLIntegraatio(async () => config), oneDay, 400294)

    expect(choices.map((choice) => choice.name)).toEqual(['Syyskoe', 'Kevät'])
  })
})

describe('searchKcTrials with the Koe/Kokeet answer of either version of the API', () => {
  const search = (event: KcIdLookupCriteria, listings: unknown[]) => {
    vi.stubGlobal('fetch', listFetch(listings))
    return searchKcTrials(new KLIntegraatio(async () => config), event, 400294)
  }

  /** The championship as v1.02 lists it, without the GUID so that the list alone gives the choice. */
  const championship = { ...kokeetSM[0], koeGUID: null }
  const { tapahtuma: _number, tapahtumanNimi, tapahtumantyyppiNimi, tilaNimi, ...common } = championship
  // CONSTRUCTED: the same trial under the names v1.01 gave the fields (kokeet-NOU-v1.01.json).
  const championshipV101 = {
    ...common,
    koemuoto: 'Noutajien B-metsästyskoe',
    tapahtuma: tapahtumanNimi,
    tilanNimi: tilaNimi,
    tyyppi: tapahtumantyyppiNimi,
  }
  const championshipEvent: KcIdLookupCriteria = {
    ...criteria,
    endDate: '2026-09-06',
    eventType: 'NOME-B SM',
    location: 'Siikalatva',
    name: 'SM-NOME-B',
    startDate: '2026-09-04',
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    { listed: championship, version: 1.02 },
    { listed: championshipV101, version: 1.01 },
  ])('gives the name, the state and " SM" of a championship in v$version', async ({ listed }) => {
    expect(await search(championshipEvent, [listed])).toEqual([
      {
        classes: [],
        endDate: '2026-09-06',
        eventType: 'NOME-B SM',
        judge: 'Testi Tuomari',
        judgeId: 1000001,
        kcGuid: null,
        location: 'Siikalatva',
        name: 'SM-NOME-B',
        organizer: 'OULUN SEUDUN NOUTAJAKOIRAYHD. R.Y.',
        startDate: '2026-09-04',
        status: 'Hyväksytty',
      },
    ])
  })

  it.each([
    { named: championship, unnamed: { ...championship, tapahtuma: 0, tapahtumanNimi: '' }, version: 1.02 },
    { named: championshipV101, unnamed: { ...championshipV101, tapahtuma: '' }, version: 1.01 },
  ])("ranks the trial with the event's name first in v$version", async ({ named, unnamed }) => {
    const choices = await search(championshipEvent, [unnamed, named])

    expect(choices.map((choice) => choice.name)).toEqual(['SM-NOME-B', ''])
  })

  it.each([
    { listed: kokeetNOU[1], version: 1.02 },
    { listed: kokeetNOUv101[1], version: 1.01 },
  ])('gives a trial without a name none in v$version, also when the event has one', async ({ listed }) => {
    expect(await search({ ...criteria, name: 'Syyskoe' }, [{ ...listed, koeGUID: null }])).toEqual([
      expect.objectContaining({ eventType: 'NOU', name: '', status: 'Hyväksytty' }),
    ])
  })
})
