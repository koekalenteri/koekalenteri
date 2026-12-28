import type { JsonEventType, JsonUser } from '../../types'
import type KLIntegraatio from '../lib/KLIntegraatio'
import { vi } from 'vitest'
import { loggedLines } from '../test-utils/logs'

const mockPublishAdminDataInvalidation = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishAdminDataInvalidation: mockPublishAdminDataInvalidation,
}))

import { constructAPIGwEvent } from '../test-utils/helpers'

const mockLueKoemuodot = vi.fn<KLIntegraatio['lueKoemuodot']>()
vi.doMock('../lib/KLIntegraatio', () => ({
  getKLIntegraatio: () => ({ lueKoemuodot: mockLueKoemuodot }),
}))

vi.doMock('../lib/api-gw', () => ({
  getOrigin: vi.fn(),
}))

vi.doMock('../lib/auth', () => ({
  authorize: vi.fn(),
  getAndUpdateUserByEmail: vi.fn(),
}))

const mockReadEventTypes = vi.fn<() => Promise<Partial<JsonEventType>[]>>()
const mockWriteEventTypes = vi.fn<(eventTypes: JsonEventType[]) => Promise<void>>()
const mockUpdateEventTypeDescription = vi.fn<(eventType: string, change: JsonEventType) => Promise<void>>()

vi.doMock('../lib/repositories/eventTypeRepository', () => ({
  readEventTypes: mockReadEventTypes,
  updateEventTypeDescription: mockUpdateEventTypeDescription,
  writeEventTypes: mockWriteEventTypes,
}))

const { authorize } = await import('../lib/auth')
const authorizeMock = authorize as import('vitest').Mock<typeof authorize>

const { default: getEventTypesLambda } = await import('./handler')

const mockUser: JsonUser = {
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: '',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
}
const mockAdminUser: JsonUser = {
  ...mockUser,
  admin: true,
}

describe('getEventTypesLambda', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('should return 401 if authorization fails', async () => {
    authorizeMock.mockResolvedValueOnce(null)
    const res = await getEventTypesLambda(constructAPIGwEvent({}))

    expect(res.statusCode).toEqual(401)
  })

  it('should return 401 with refresh if user is not admin', async () => {
    authorizeMock.mockResolvedValueOnce(mockUser)
    const res = await getEventTypesLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))

    expect(res.statusCode).toEqual(401)
  })

  it('adds the new event types and takes the changed names from the Kennel Club', async () => {
    authorizeMock.mockResolvedValueOnce(mockAdminUser)
    mockReadEventTypes.mockResolvedValueOnce([
      { description: { en: 'old en', fi: 'old fi', sv: 'old sv' }, eventType: 'y' },
    ])
    mockLueKoemuodot
      .mockResolvedValueOnce({
        json: [
          { koemuoto: 'x', nimi: 'fi' },
          { koemuoto: 'y', nimi: 'new fi' },
        ],
        status: 200,
      })
      .mockResolvedValueOnce({
        json: [
          { koemuoto: 'x', nimi: 'sv' },
          { koemuoto: 'y', nimi: 'old sv' },
        ],
        status: 200,
      })
      .mockResolvedValueOnce({
        json: [
          { koemuoto: 'x', nimi: 'en' },
          { koemuoto: 'y', nimi: 'new en' },
        ],
        status: 200,
      })
    const res = await getEventTypesLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))

    expect(mockLueKoemuodot).toHaveBeenCalledWith({ Kieli: 1 })
    expect(mockLueKoemuodot).toHaveBeenCalledWith({ Kieli: 2 })
    expect(mockLueKoemuodot).toHaveBeenCalledWith({ Kieli: 3 })
    expect(mockLueKoemuodot).toHaveBeenCalledTimes(3)

    expect(loggedLines(infoSpy)).toEqual([
      expect.objectContaining({ eventTypes: ['x'], message: 'new event types' }),
      expect.objectContaining({
        description: { en: 'new en', fi: 'new fi', sv: 'old sv' },
        eventType: 'y',
        message: 'event type description changed',
        previous: { en: 'old en', fi: 'old fi', sv: 'old sv' },
      }),
    ])

    expect(mockWriteEventTypes).toHaveBeenCalledWith([
      expect.objectContaining({
        createdBy: 'Test User',
        description: { en: 'en', fi: 'fi', sv: 'sv' },
        eventType: 'x',
        official: true,
      }),
    ])
    expect(mockWriteEventTypes).toHaveBeenCalledTimes(1)

    expect(mockUpdateEventTypeDescription).toHaveBeenCalledWith(
      'y',
      expect.objectContaining({
        description: { en: 'new en', fi: 'new fi', sv: 'old sv' },
        modifiedAt: expect.any(String),
        modifiedBy: 'Test User',
      })
    )
    expect(mockUpdateEventTypeDescription).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toEqual(200)
  })

  it('writes nothing when the Kennel Club lists no new or changed event types', async () => {
    authorizeMock.mockResolvedValueOnce(mockAdminUser)
    const stored = { description: { en: 'en', fi: 'fi', sv: 'sv' }, eventType: 'x' }
    mockReadEventTypes.mockResolvedValue([stored])
    mockLueKoemuodot
      .mockResolvedValueOnce({ json: [{ koemuoto: 'x', nimi: 'fi' }], status: 200 })
      .mockResolvedValueOnce({ json: [{ koemuoto: 'x', nimi: 'sv' }], status: 200 })
      .mockResolvedValueOnce({ json: [{ koemuoto: 'x', nimi: 'en' }], status: 200 })

    const res = await getEventTypesLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))

    expect(mockWriteEventTypes).not.toHaveBeenCalled()
    expect(mockUpdateEventTypeDescription).not.toHaveBeenCalled()
    expect(JSON.parse(res.body)).toEqual([stored])
  })

  const refresh = async (stored: Partial<JsonEventType>) => {
    authorizeMock.mockResolvedValueOnce(mockAdminUser)
    mockReadEventTypes.mockResolvedValue([stored])
    return getEventTypesLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))
  }

  it('keeps a stored name the Kennel Club has nothing for, and a type it does not list', async () => {
    mockLueKoemuodot
      .mockResolvedValueOnce({ json: [{ koemuoto: 'x', nimi: 'new fi' }], status: 200 })
      .mockResolvedValue({ json: [{ koemuoto: 'x', nimi: '' }], status: 200 })
    const own = { description: { en: 'own', fi: 'oma', sv: 'egen' }, eventType: 'own' }
    authorizeMock.mockResolvedValueOnce(mockAdminUser)
    mockReadEventTypes.mockResolvedValue([{ description: { en: 'en', fi: 'fi', sv: 'sv' }, eventType: 'x' }, own])

    await getEventTypesLambda(constructAPIGwEvent({}, { query: { refresh: 'true' } }))

    expect(mockUpdateEventTypeDescription.mock.calls).toEqual([
      ['x', expect.objectContaining({ description: { en: 'en', fi: 'new fi', sv: 'sv' } })],
    ])
    expect(mockWriteEventTypes).not.toHaveBeenCalled()
  })

  it('stores a new type whole, with an empty name where the Kennel Club has none', async () => {
    mockLueKoemuodot
      .mockResolvedValueOnce({ json: [{ koemuoto: 'new', nimi: 'fi' }], status: 200 })
      .mockResolvedValue({ json: [{ koemuoto: 'new', nimi: '' }], status: 200 })

    await refresh({ description: { en: 'en', fi: 'fi', sv: 'sv' }, eventType: 'x' })

    expect(mockWriteEventTypes.mock.calls).toEqual([
      [
        [
          {
            createdAt: expect.any(String),
            createdBy: 'Test User',
            description: { en: '', fi: 'fi', sv: '' },
            eventType: 'new',
            modifiedAt: expect.any(String),
            modifiedBy: 'Test User',
            official: true,
          },
        ],
      ],
    ])
  })

  it.each([{ status: 500 }, { error: 'timeout', status: 0 }, { status: 403 }, { json: [], status: 200 }])(
    'writes nothing when one language fails: %j',
    async (failure) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      mockLueKoemuodot
        .mockResolvedValue({ json: [{ koemuoto: 'new', nimi: 'name' }], status: 200 })
        .mockResolvedValueOnce({ json: [{ koemuoto: 'x', nimi: 'new fi' }], status: 200 })
        .mockResolvedValueOnce(failure)

      const res = await refresh({ description: { en: 'en', fi: 'fi', sv: 'sv' }, eventType: 'x' })

      expect(mockWriteEventTypes).not.toHaveBeenCalled()
      expect(mockUpdateEventTypeDescription).not.toHaveBeenCalled()
      expect(res.statusCode).toEqual(200)
      expect(loggedLines(errorSpy)).toEqual([
        expect.objectContaining({ language: 2, message: 'lueKoemuodot failed, aborting', status: failure.status }),
      ])
    }
  )

  it('should return all eventTypes', async () => {
    authorizeMock.mockResolvedValueOnce(mockUser)
    mockReadEventTypes.mockResolvedValue([{ eventType: 'a' }, { eventType: 'b' }])

    const res = await getEventTypesLambda(constructAPIGwEvent({}))
    expect(res.statusCode).toEqual(200)
    expect(res.body).toMatchInlineSnapshot('"[{"eventType":"a"},{"eventType":"b"}]"')
  })

  it('returns only event types changed since the requested time', async () => {
    authorizeMock.mockResolvedValueOnce(mockUser)
    mockReadEventTypes.mockResolvedValue([
      { eventType: 'old', modifiedAt: '2024-01-01T00:00:00.000Z' },
      { eventType: 'new', modifiedAt: '2024-01-03T00:00:00.000Z' },
    ])

    const res = await getEventTypesLambda(
      constructAPIGwEvent({}, { query: { since: String(new Date('2024-01-02T00:00:00.000Z').getTime()) } })
    )

    expect(JSON.parse(res.body)).toEqual({
      cursor: Date.parse('2024-01-03T00:00:00.000Z'),
      deletedIds: [],
      items: [{ eventType: 'new', modifiedAt: '2024-01-03T00:00:00.000Z' }],
    })
  })
})
