import type { JsonConfirmedEvent, JsonDogEvent, JsonUser } from '../../types'
import { vi } from 'vitest'
import { asJsonConfirmedEvent, constructAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockAuthorizeWithMemberOf = vi.fn<typeof import('../lib/auth').authorizeWithMemberOf>()
vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))

const mockGetEvent = vi.fn<(eventId: string) => Promise<JsonConfirmedEvent>>()
vi.doMock('../lib/event', () => ({ getEvent: mockGetEvent }))

// What refuses a save and what one writes, sends and logs is the workflow's own (lib/eventWorkflow.test.ts).
const mockSaveEventRequest = vi.fn<typeof import('../lib/eventWorkflow').saveEventRequest>()
vi.doMock('../lib/eventWorkflow', () => ({ saveEventRequest: mockSaveEventRequest }))

const { httpError } = await import('../lib/lambda')
const { default: putEventLambda } = await import('./handler')

describe('putEventLambda', () => {
  const infoSpy = vi.spyOn(console, 'info')

  const secretary: JsonUser = {
    createdAt: '',
    createdBy: 'test',
    email: 'test@example.com',
    id: '',
    modifiedAt: '',
    modifiedBy: 'test',
    name: 'Test User',
    roles: { 'org-id': 'secretary' },
  }
  const admin: JsonUser = { ...secretary, admin: true, roles: {} }

  const stored = asJsonConfirmedEvent({
    classes: [],
    eventType: '',
    id: 'existing',
    organizer: { id: 'org-id', name: 'org name' },
    organizerId: 'org-id',
    state: 'confirmed',
  })
  const othersEvent: JsonConfirmedEvent = { ...stored, organizer: { id: 'no-access', name: 'some org' } }
  // A row from before the organizer was required; the type says it always has one.
  const orphanEvent: JsonConfirmedEvent = { ...stored }
  Reflect.deleteProperty(orphanEvent, 'organizer')

  /** The caller as authorizeWithMemberOf answers for them: the user and the clubs they hold a role in. */
  const signIn = (user: JsonUser) =>
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: Object.keys(user.roles ?? {}), user })

  const patch = (item: object) => putEventLambda(constructAPIGwEvent(item, { method: 'PATCH' }))
  const post = (item: object, query?: Record<string, string>) =>
    putEventLambda(constructAPIGwEvent(item, { method: 'POST', query }))

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2025-03-22T10:45:33.000Z'), toFake: ['Date'] })
    infoSpy.mockReset()
    mockAuthorizeWithMemberOf.mockReset()
    mockGetEvent.mockReset().mockResolvedValue(stored)
    mockSaveEventRequest.mockReset().mockResolvedValue(stored)
    signIn(secretary)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('hands on a patch with the event it changes, the user and the time', async () => {
    const res = await patch({ eventType: 'TEST', id: 'existing' })

    expect(res.statusCode).toBe(200)
    expect(mockGetEvent).toHaveBeenCalledWith('existing')
    expect(mockSaveEventRequest).toHaveBeenCalledTimes(1)
    expect(mockSaveEventRequest).toHaveBeenCalledWith({
      confirmDrops: undefined,
      existing: stored,
      item: { eventType: 'TEST', id: 'existing' },
      patchRequest: true,
      timestamp: '2025-03-22T10:45:33.000Z',
      user: secretary,
    })
  })

  it('hands on a whole event as one, with the scores agreed to be lost', async () => {
    const res = await post({ eventType: 'TEST', id: 'existing' }, { confirmDrops: 'the confirmation' })

    expect(res.statusCode).toBe(200)
    expect(mockSaveEventRequest).toHaveBeenCalledWith(
      expect.objectContaining({ confirmDrops: 'the confirmation', existing: stored, patchRequest: false })
    )
  })

  it('hands on a new event without reading one', async () => {
    const created = { eventType: 'TEST', organizer: stored.organizer }

    const res = await post(created)

    expect(res.statusCode).toBe(200)
    expect(mockGetEvent).not.toHaveBeenCalled()
    expect(mockSaveEventRequest).toHaveBeenCalledWith(expect.objectContaining({ existing: undefined, item: created }))
  })

  it('answers the event as saved, without the locks only the server knows', async () => {
    const saved: JsonDogEvent = { ...stored, eventType: 'TEST' }
    mockSaveEventRequest.mockResolvedValue({
      ...saved,
      registrationGroupsLock: { expiresAt: 1, token: 'groups' },
      registrationPaymentsLock: { expiresAt: 1, token: 'payments' },
    })

    const res = await patch({ eventType: 'TEST', id: 'existing' })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual(saved)
  })

  it('answers a refusal of the workflow as it is, and logs it', async () => {
    const refusal = { error: 'kcIdConflict', message: 'Kennel Club ID is already linked to another event' }
    mockSaveEventRequest.mockRejectedValue(httpError(409, refusal))

    const res = await patch({ id: 'existing', kcId: 12345 })

    expect(res.statusCode).toBe(409)
    expect(JSON.parse(res.body)).toEqual(refusal)
    expect(loggedLines(infoSpy)).toContainEqual(expect.objectContaining({ message: 'request rejected' }))
  })

  it('answers 500 when the save fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockSaveEventRequest.mockRejectedValue(new Error('throttled'))

    const res = await patch({ id: 'existing', name: 'Uusi nimi' })

    expect(res.statusCode).toBe(500)
    errorSpy.mockRestore()
  })

  // KOE-1607: a club's members write its events, an admin any event.
  describe('who may write an event', () => {
    const otherClub = { ...othersEvent.organizer }

    it.each([
      ['another club has', othersEvent],
      ['without an organizer', orphanEvent],
    ])('lets an admin change an event %s', async (_name, event) => {
      signIn(admin)
      mockGetEvent.mockResolvedValue(event)

      const res = await patch({ id: 'existing', organizer: stored.organizer })

      expect(res.statusCode).toBe(200)
      expect(mockSaveEventRequest).toHaveBeenCalledWith(expect.objectContaining({ existing: event, user: admin }))
    })

    describe('refused', () => {
      afterEach(() => {
        expect(mockSaveEventRequest).not.toHaveBeenCalled()
      })

      it('should return 401 if authorization fails', async () => {
        mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

        const res = await post({})

        expect(res.statusCode).toBe(401)
      })

      it.each([
        ['a new event', {}],
        ['a change', { id: 'existing' }],
      ])('%s from a user with no role, before reading the event', async (_name, target) => {
        // The authorizer refuses a user with no role who is not an admin; src/lambda/lib/auth.test.ts holds it to that.
        mockAuthorizeWithMemberOf.mockRejectedValue(httpError(403, 'Forbidden'))

        const res = await post({ eventType: 'TEST', ...target })

        expect(res.statusCode).toBe(403)
        expect(mockGetEvent).not.toHaveBeenCalled()
      })

      it.each([
        ['a change to an event of another club', othersEvent, { id: 'existing' }],
        // Neither what else is wrong with the save: whether the event is stale is told to its club alone.
        [
          'a change made on an older version of an event of another club',
          { ...othersEvent, modifiedAt: '2025-03-01T09:00:00.000Z' },
          { id: 'existing', modifiedAt: '2025-03-01T08:00:00.000Z' },
        ],
        ['an event moved to a club the user is not in', stored, { id: 'existing', organizer: otherClub }],
        ['a new event for a club the user is not in', stored, { organizer: otherClub }],
        [
          'a change to a stored event without an organizer',
          orphanEvent,
          { id: 'existing', organizer: stored.organizer },
        ],
      ])('%s', async (_name, event, item) => {
        mockGetEvent.mockResolvedValue(event)

        const res = await post({ eventType: 'TEST', ...item })

        expect(res.statusCode).toBe(403)
        expect(JSON.parse(res.body)).toBe('Forbidden')
      })
    })
  })

  describe('a request it refuses before reading the event', () => {
    afterEach(() => {
      expect(mockGetEvent).not.toHaveBeenCalled()
      expect(mockSaveEventRequest).not.toHaveBeenCalled()
    })

    it('should return 400 for patch event without id', async () => {
      const res = await patch({ eventType: 'TEST' })

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toEqual({ message: 'Bad request: PATCH requires id' })
    })

    it('answers what is wrong with the body before the missing id', async () => {
      const res = await patch({ places: 'monta' })

      expect(JSON.parse(res.body)).toMatchObject({ message: 'Bad request: places must be a number' })
    })

    it.each([
      [{ places: 'monta' }, 'places must be a number'],
      [
        { state: 'julkaistu' },
        'state must be one of: draft, tentative, cancelled, confirmed, picked, invited, started, ended, completed',
      ],
      [{ paymentTime: 'later' }, 'paymentTime must be one of: registration, confirmation'],
      [{ organizer: { id: 2 } }, 'organizer.id must be a string'],
      [{ priority: 'members' }, 'priority must be an array'],
      [{ stations: [{ parts: 3 }] }, 'stations.0.parts must be 1 or 2'],
      [
        { rotations: [{ class: 'ALO', exercises: [{ parts: 3, stationId: 'post-1' }] }] },
        'rotations.0.exercises.0.parts must be 1 or 2',
      ],
      [
        { rotations: [{ class: 'ALO', exercises: [{ dogsAtOnce: 0, stationId: 'post-1' }] }] },
        'rotations.0.exercises.0.dogsAtOnce must be at least 1',
      ],
      [
        { rotations: [{ class: 'ALO', exercises: [{ dogsAtOnce: 11, stationId: 'post-1' }] }] },
        'rotations.0.exercises.0.dogsAtOnce must be at most 10',
      ],
    ])('should return 400 for %p', async (body, message) => {
      const res = await post({ id: 'existing', ...body })

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ message: `Bad request: ${message}` })
    })

    // DynamoDB marshalling makes an object of a sparse array.
    it.each(['classes', 'judges'])('should return 400 when %s is not an array', async (field) => {
      const res = await patch({ id: 'existing', [field]: { 0: { name: 'Invalid sparse array' } } })

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toEqual({
        errors: [{ field, message: 'must be an array' }],
        message: `Bad request: ${field} must be an array`,
      })
    })

    it.each([
      ['startDate', 'not-a-date'],
      ['endDate', 'not-a-date'],
      ['startDate', '0001-01-01T00:00:00.000Z'],
      ['endDate', '0001-01-01T00:00:00.000Z'],
      ['startDate', '12'],
      ['startDate', '2026-04-31T00:00:00.000Z'],
      ['endDate', '2026-06-28T00:00'],
    ])('rejects an invalid %s (%s)', async (field, value) => {
      // The other date is valid, so the refusal is this field's.
      const res = await post({
        endDate: '2026-06-02',
        eventType: 'TEST',
        organizer: stored.organizer,
        startDate: '2026-06-02',
        [field]: value,
      })

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ message: `Bad request: ${field} must be a day as yyyy-MM-dd` })
    })

    it.each<[string, string, unknown]>([
      // KOE-1587: a day is sent as a key. An instant is refused in every day field, never saved as it came.
      ['the start sent as an instant', 'startDate', '2025-05-31T21:00:00.000Z'],
      ['the entry start sent as an instant', 'entryStartDate', '2025-03-31T21:00:00.000Z'],
      ["a class's day sent as an instant", 'classes', [{ class: 'ALO', date: '2025-05-31T21:00:00.000Z' }]],
      ['a published day sent as an instant', 'resultsPublished', { ALO: ['2025-05-31T21:00:00.000Z'] }],
      ['own classes that are not a list of named codes', 'ownClasses', [{ code: 1, name: { fi: 'Derby' } }]],
      ['an official type followed that is none of the four', 'officialFormat', 'harjoitus'],
      ['a team without a list of dogs', 'teams', [{ name: 'Joukkue' }]],
      ['a team with a name that is not text', 'teams', [{ name: 1, registrationIds: [] }]],
      ['a team with a run-off mark that is not a boolean', 'teams', [{ registrationIds: [], runOffWon: 'yes' }]],
      ['a team with a first-team mark that is not true (KOE-1722)', 'teams', [{ primary: false, registrationIds: [] }]],
      ['competition settings with a series without an id', 'teamCompetition', { series: [{ name: { fi: 'Avoin' } }] }],
      [
        'competition settings with a series with an empty id',
        'teamCompetition',
        { series: [{ id: '', name: { fi: 'Avoin' } }] },
      ],
      [
        'competition settings with a series name that is not text',
        'teamCompetition',
        { series: [{ id: 'open', name: { fi: 1 } }] },
      ],
      ['competition settings with a question at entry that is not a boolean', 'teamCompetition', { askAtEntry: 'yes' }],
      ['competition settings with counted days that are not a list', 'teamCompetition', { days: '2025-06-01' }],
      ['competition settings with a counted day that is not a day', 'teamCompetition', { days: ['1.6.2025'] }],
    ])('refuses %s, and names the field', async (_name, field, value) => {
      const res = await patch({ id: 'existing', [field]: value })

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ message: expect.stringContaining(`Bad request: ${field}`) })
    })
  })
})
