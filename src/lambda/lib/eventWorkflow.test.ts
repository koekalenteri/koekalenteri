import type { SubmittedTask } from '../../lib/results'
import type {
  EventRotationGroup,
  EventStation,
  EventTeam,
  JsonConfirmedEvent,
  JsonDogEvent,
  JsonEventResult,
  JsonRegistration,
  JsonUser,
  Patch,
  TeamCompetition,
} from '../../types'
import { vi } from 'vitest'
import { eventWithParticipantsInvited } from '../../__mockData__/events'
import { jsonRegistrationsToEventWithParticipantsInvited } from '../../__mockData__/registrations'
import { copyDogEvent } from '../../lib/event'
import { eventBodySchema } from '../../lib/schema/event'
import { getChanges } from '../../lib/utils'
import { legacyDayValue } from '../../test-utils/finnishDays'
import { asJsonConfirmedEvent } from '../test-utils/helpers'
import { conditionalCheckFailure, registrationStore } from '../test-utils/registrationStore'
import { recordFinishedSteps } from '../test-utils/steps'
import koemuotoNOWT from './KLIntegraatio-fixtures/koemuoto-NOWT.json'
import { LambdaError } from './lambda'
import { validateBody } from './request'
// Loaded before the clock is faked: @date-fns/tz's TZDate extends the Date it finds at load, and on a
// fake Date it formats in the host zone, so a CI runner in UTC read Finnish midnight as the day before.
import '../../i18n/dates'

vi.useFakeTimers()
vi.setSystemTime(new Date('2025-03-22T12:45:33+0200'))

vi.doMock('nanoid', () => ({ nanoid: () => 'new-id' }))

const mockGetEventAuditMessages = vi.fn()
vi.doMock('./audit', () => ({
  audit: vi.fn(),
  eventAuditKey: vi.fn((event: Pick<JsonDogEvent, 'id'>) => `event:${event.id}`),
  getEventAuditMessages: mockGetEventAuditMessages,
  registrationAuditKey: vi.fn(
    (registration: Pick<JsonRegistration, 'eventId' | 'id'>) => `${registration.eventId}:${registration.id}`
  ),
}))

vi.doMock('./event', () => ({
  findEventWithKcGuid: vi.fn(),
  findEventWithKcId: vi.fn(),
  findQualificationStartDate: vi.fn(),
  getEvent: vi.fn(),
  patchEvent: vi.fn(),
  repairReadyRegistrationGroups: vi.fn().mockResolvedValue([]),
  saveEvent: vi.fn(),
  updateRegistrations: vi.fn(),
}))

const mockReadEventRegistrations = vi.fn()
/**
 * The registration rows of the results tests (KOE-1666), as the table would hold them: the result save
 * and the event save write here, and the readers read back what was written.
 */
const storedRegistrations = new Map<string, JsonRegistration>()
/** Writes over the result it was worked out from only, as the repository's condition does. */
const results = registrationStore(storedRegistrations)
const mockWriteEventResult = vi.fn(results.writeEventResult)
vi.doMock('./repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
  readRegistration: results.readRegistration,
  writeEventResult: mockWriteEventResult,
}))

/** A dog picked into a group of the class, and invited: nothing left for the start list to wait on. */
const invitedParticipant = (eventClass?: string) => ({
  class: eventClass,
  eventType: '',
  group: { date: '2025-06-01', key: 'group-1', number: 1 },
  messagesSent: { invitation: true },
})

const mockReadOrganizer = vi.fn()
vi.doMock('./repositories/organizerRepository', () => ({
  readOrganizer: mockReadOrganizer,
}))

const mockPublishEventChange = vi.fn()
const mockPublishEventCounts = vi.fn()
const mockPublishPublicStartList = vi.fn()
const mockPublishRegistrationPatches = vi.fn()
vi.doMock('./ws/actions', () => ({
  publishEventChange: mockPublishEventChange,
  publishEventCounts: mockPublishEventCounts,
  publishPublicStartList: mockPublishPublicStartList,
  publishRegistrationPatches: mockPublishRegistrationPatches,
}))

const { audit, eventAuditKey } = await import('./audit')
const auditMock = audit as import('vitest').Mock<typeof audit>
const eventAuditKeyMock = eventAuditKey as import('vitest').Mock<typeof eventAuditKey>

const {
  findEventWithKcGuid,
  findEventWithKcId,
  findQualificationStartDate,
  getEvent,
  patchEvent,
  repairReadyRegistrationGroups,
  saveEvent,
  updateRegistrations,
} = await import('./event')
const repairReadyRegistrationGroupsMock = repairReadyRegistrationGroups as import('vitest').Mock<
  typeof repairReadyRegistrationGroups
>
const findEventWithKcGuidMock = findEventWithKcGuid as import('vitest').Mock<typeof findEventWithKcGuid>
const findEventWithKcIdMock = findEventWithKcId as import('vitest').Mock<typeof findEventWithKcId>
const findQualificationStartDateMock = findQualificationStartDate as import('vitest').Mock<
  typeof findQualificationStartDate
>
const getEventMock = getEvent as import('vitest').Mock<typeof getEvent>
const patchEventMock = patchEvent as import('vitest').Mock<typeof patchEvent>
const saveEventMock = saveEvent as import('vitest').Mock<typeof saveEvent>
const updateRegistrationsMock = updateRegistrations as import('vitest').Mock<typeof updateRegistrations>

const { CONFIG } = await import('../config')
const { saveEventRequest } = await import('./eventWorkflow')
const { processResultSubmissions } = await import('./eventResults')
const { createPatch } = await import('./patch')
const { buildKcResult, KC_STATE_HANDED_OVER } = await import('../../lib/kennelliittoResults')
const { deriveNowtResult, formatEventResult, nowtTotals, placementsFor } = await import('../../lib/results')
const { dogRound, isResultTasksDroppedBody, toScoredTasks } = await import('../../lib/resultTasks')
const { patchMerge } = await import('../../lib/utils')
const { rotationDogOf } = await import('../../lib/rotation')

const mockSecretary: JsonUser = {
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: '',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
  roles: {
    'org-id': 'secretary',
  },
}

const mockAdmin: JsonUser = {
  admin: true,
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: '',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
}

const mockEvent: JsonDogEvent = {
  classes: [],
  cost: 0,
  costMember: 0,
  createdAt: '2024-12-12T21:42:42.000Z',
  createdBy: 'system',
  description: '',
  endDate: '2025-06-02',
  eventType: '',
  id: 'existing',
  judges: [],
  location: '',
  modifiedAt: '',
  modifiedBy: '',
  name: '',
  official: {},
  organizer: {
    id: 'org-id',
    name: 'org name',
  },
  organizerId: 'org-id',
  places: 0,
  season: '2025',
  secretary: {},
  startDate: '2025-06-01',
  state: 'draft',
}
const confirmedDates: Pick<JsonDogEvent, 'endDate' | 'startDate'> = { endDate: '2025-06-02', startDate: '2025-06-01' }

interface Save {
  confirmDrops?: string
  /** A patch, whose nulls clear, or the whole event. */
  patchRequest?: boolean
  user?: JsonUser
}

/** Saves over the stored event what a request carries: the item as it comes off the wire, its shape checked. */
const saveOver = async (
  stored: JsonDogEvent | undefined,
  item: object,
  { confirmDrops, patchRequest = false, user = mockSecretary }: Save = {}
) => {
  const body: Patch<JsonConfirmedEvent> = JSON.parse(JSON.stringify({ id: stored?.id, ...item }))
  validateBody(eventBodySchema, body)

  return saveEventRequest({
    confirmDrops,
    existing: stored && asJsonConfirmedEvent(stored),
    item: body,
    patchRequest,
    timestamp: new Date().toISOString(),
    user,
  })
}

const patch = (stored: JsonDogEvent, item: object, save: Omit<Save, 'patchRequest'> = {}) =>
  saveOver(stored, item, { ...save, patchRequest: true })

const create = (item: object, save: Save = {}) => saveOver(undefined, item, save)

/** How the workflow refuses, as the handler answers it. */
const refusalOf = async (saving: Promise<unknown>) => {
  try {
    await saving
  } catch (error) {
    if (error instanceof LambdaError) return { body: error.body ?? { error: error.error }, status: error.status }
    throw error
  }
  throw new Error('The save was not refused')
}

describe('saveEventRequest', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    getEventMock.mockReset()
    mockReadOrganizer.mockImplementation(async (id: string) => ({ id, kcId: 1, name: `Club ${id}` }))
    patchEventMock.mockImplementation(async (_id, _existing, next) => ({ event: next }))
    // A test's queued answer it did not consume must not reach the next test.
    mockReadEventRegistrations.mockReset()
    mockReadEventRegistrations.mockResolvedValue([
      invitedParticipant(),
      invitedParticipant('ALO'),
      invitedParticipant('AVO'),
    ])
    mockGetEventAuditMessages.mockImplementation((_existing: unknown, item: Partial<JsonDogEvent>) => {
      if (!_existing) return [{ message: 'Tapahtuma luotu' }]
      if (item.startListPublished) return [{ message: 'ALO starttilista julkaistu' }]
      if (item.eventType) {
        return [
          {
            changes: [
              {
                field: 'eventType',
                labelKey: 'event.eventType',
                next: { text: 'TEST' },
                previous: { state: 'empty' },
              },
            ],
            message: 'Muutti: eventType',
          },
        ]
      }
      return [{ message: 'Tapahtuma tallennettu' }]
    })
  })

  it('should return 403 when trying to delete non-deletable event', async () => {
    vi.spyOn(console, 'log').mockImplementationOnce(() => undefined)

    const res = await refusalOf(saveOver({ ...mockEvent, state: 'invited' }, { deletedAt: new Date().toISOString() }))

    expect(res.status).toEqual(403)
  })

  it('should allow deleting a draft event', async () => {
    await saveOver({ ...mockEvent, state: 'draft' }, { deletedAt: new Date().toISOString() })

    expect(patchEventMock).toHaveBeenCalledTimes(1)
  })

  // The admin list's incremental fetch reads deletedAt as a stamp of the row, so a browser clock
  // ahead must not reach the table (KOE-1668).
  // The file's clock stands at 2025-03-22T10:45:33.000Z.
  describe('the time of a deletion', () => {
    it('is the server time, not the one the browser sent', async () => {
      await saveOver({ ...mockEvent, state: 'draft' }, { deletedAt: '2025-03-22T12:45:33.000Z' })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ deletedAt: '2025-03-22T10:45:33.000Z', updatedAt: '2025-03-22T10:45:33.000Z' })
      )
    })

    it('stays the time stored for an event deleted before', async () => {
      await saveOver(
        { ...mockEvent, deletedAt: '2025-03-01T08:00:00.000Z', state: 'draft' },
        { deletedAt: '2025-03-22T12:45:33.000Z' }
      )

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ deletedAt: '2025-03-01T08:00:00.000Z' })
      )
    })
  })

  describe('deleting by stage (KOE-1640)', () => {
    const { stageName } = CONFIG
    const copiedFrom = { at: '2025-03-01T10:00:00.000Z', by: 'admin', eventId: 'source', stage: 'prod' }
    const deletion = { deletedAt: new Date().toISOString() }

    afterEach(() => {
      CONFIG.stageName = stageName
    })

    it('deletes a confirmed event in dev', async () => {
      CONFIG.stageName = 'dev'

      await saveOver({ ...mockEvent, state: 'confirmed' }, deletion)

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ deletedAt: expect.any(String) })
      )
    })

    it('deletes a copy from another environment in test, whatever its state', async () => {
      CONFIG.stageName = 'test'

      await saveOver({ ...mockEvent, copiedFrom, state: 'confirmed' }, deletion)

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    it("refuses test's own confirmed event, and writes nothing", async () => {
      CONFIG.stageName = 'test'

      const res = await refusalOf(saveOver({ ...mockEvent, state: 'confirmed' }, deletion))

      expect(res.status).toEqual(403)
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses a confirmed event in prod even when it carries copiedFrom', async () => {
      CONFIG.stageName = 'prod'

      const res = await refusalOf(saveOver({ ...mockEvent, copiedFrom, state: 'confirmed' }, deletion))

      expect(res.status).toEqual(403)
      expect(patchEventMock).not.toHaveBeenCalled()
    })
  })

  // KOE-1607: every event names the organizer whose members may change it. Who they are is the handler's to
  // check (PutEventFunction).
  describe('what an event must hold', () => {
    const newEventBody: Partial<JsonDogEvent> = {
      ...confirmedDates,
      eventType: 'TEST',
      name: 'Koe',
      state: 'confirmed',
    }
    // A row from before the organizer was required; the type says it always has one.
    const orphanEvent: JsonDogEvent = { ...mockEvent }
    delete orphanEvent.organizerId
    Reflect.deleteProperty(orphanEvent, 'organizer')

    it.each([
      ['a secretary', mockSecretary],
      ['an admin', mockAdmin],
    ])('refuses a new event without an organizer from %s', async (_label, user) => {
      const res = await refusalOf(create(newEventBody, { user }))

      expect(res.status).toEqual(400)
      expect(res.body).toEqual({
        error: 'organizerRequired',
        message: 'Bad request: the event needs an organizer',
      })
      expect(saveEventMock).not.toHaveBeenCalled()
    })

    it('refuses a change that drops the organizer of an event', async () => {
      const res = await refusalOf(patch(mockEvent, { organizer: null }))

      expect(res.status).toEqual(400)
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses rotation groups that do not fit the posts, read on the merged event (KOE-1665)', async () => {
      const res = await refusalOf(
        patch(
          {
            ...mockEvent,
            eventType: 'NOWT',
            stations: [{ date: '2025-06-01', id: 'post-1', number: 1 }],
          },
          {
            rotations: [{ class: 'ALO', exercises: [{ stationId: 'post-1' }, { stationId: 'gone' }] }],
          }
        )
      )

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({
        error: 'invalidRotation',
        errors: [{ group: 0, kind: 'unknownPost', stationId: 'gone' }],
      })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    describe('rotation groups against the merged event (KOE-1665)', () => {
      const posts: EventStation[] = [
        { date: '2025-06-01', id: 'post-1', number: 1 },
        { date: '2025-06-01', id: 'post-2', number: 2 },
      ]
      const rotations: EventRotationGroup[] = [
        { class: 'ALO', exercises: [{ stationId: 'post-1' }, { stationId: 'post-2' }] },
      ]
      const stored = { ...mockEvent, eventType: 'NOWT', rotations, stations: posts }

      it('refuses a patch of the posts alone that removes a post a stored group visits', async () => {
        const res = await refusalOf(patch(stored, { stations: [posts[0]] }))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({
          error: 'invalidRotation',
          errors: [{ group: 0, kind: 'unknownPost', stationId: 'post-2' }],
        })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('checks a whole event that carries both, a range included', async () => {
        const res = await refusalOf(
          saveOver(mockEvent, {
            ...mockEvent,
            // A whole event carries its classes, and a save of the classes keeps only the groups of the classes it runs.
            classes: [{ class: 'ALO', date: '2025-06-01' }],
            eventType: 'NOWT',
            rotations: [{ class: 'ALO', exercises: [{ stationId: 'post-1' }], firstNumber: 9, lastNumber: 1 }],
            stations: posts,
          })
        )

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({ errors: [{ group: 0, kind: 'range' }] })
      })

      it('leaves the rotation of a type not scored at posts unchecked: nothing reads it', async () => {
        await patch({ ...stored, eventType: 'NOME-B' }, { stations: [posts[0]] })

        expect(patchEventMock).toHaveBeenCalled()
      })

      it('leaves a patch that touches neither alone, whatever is stored', async () => {
        await patch({ ...stored, stations: [posts[0]] }, { name: 'Uusi nimi' })

        expect(patchEventMock).toHaveBeenCalledTimes(1)
      })

      it('accepts a rotation that fits the posts', async () => {
        await patch(mockEvent, { rotations, stations: posts })

        expect(patchEventMock).toHaveBeenCalled()
      })
    })

    it('lets an admin save a stored event without an organizer only by giving it one', async () => {
      const refused = await refusalOf(patch(orphanEvent, { eventType: 'TEST' }, { user: mockAdmin }))

      expect(refused.status).toEqual(400)
      expect(patchEventMock).not.toHaveBeenCalled()

      await patch(orphanEvent, { organizer: mockEvent.organizer }, { user: mockAdmin })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ organizer: mockEvent.organizer, organizerId: 'org-id' })
      )
    })
  })

  it('should create a new event', async () => {
    await create({
      endDate: '2025-06-02',
      eventType: 'TEST',
      organizer: mockEvent.organizer,
      startDate: '2025-06-01',
    })

    expect(updateRegistrationsMock).not.toHaveBeenCalled()
    expect(saveEventMock).toHaveBeenCalledWith({
      createdAt: '2025-03-22T10:45:33.000Z',
      createdBy: 'Test User',
      endDate: '2025-06-02',
      eventType: 'TEST',
      id: 'new-id',
      modifiedAt: '2025-03-22T10:45:33.000Z',
      modifiedBy: 'Test User',
      organizer: mockEvent.organizer,
      organizerId: 'org-id',
      season: '2025',
      startDate: '2025-06-01',
      startListPublished: false,
      startNumbersPublished: false,
      updatedAt: '2025-03-22T10:45:33.000Z',
    })
    expect(auditMock).toHaveBeenCalledWith({
      auditKey: 'event:new-id',
      message: 'Tapahtuma luotu',
      user: 'Test User',
    })
  })

  // KOE-1580: an event on an organizer id this environment's table does not hold shows the club twice
  // in the admin list and has no merchant for its payments.
  describe('the organizer must be one the table holds', () => {
    it('refuses a new event on an organizer the table does not hold', async () => {
      mockReadOrganizer.mockResolvedValueOnce(undefined)

      const res = await refusalOf(
        create(
          {
            ...confirmedDates,
            eventType: 'TEST',
            organizer: { id: 'prod-id', name: 'AURAN NUUSKUT RY' },
          },
          { user: mockAdmin }
        )
      )

      expect(res.status).toEqual(400)
      expect(res.body).toEqual({ error: 'unknownOrganizer', message: expect.stringContaining('prod-id') })
      expect(mockReadOrganizer).toHaveBeenCalledWith('prod-id')
      expect(saveEventMock).not.toHaveBeenCalled()
    })

    it('refuses moving an event to an organizer the table does not hold', async () => {
      mockReadOrganizer.mockResolvedValueOnce(undefined)

      const res = await refusalOf(
        saveOver(mockEvent, { organizer: { id: 'prod-id', name: 'Seura' } }, { user: mockAdmin })
      )

      expect(res.status).toEqual(400)
      expect(patchEventMock).not.toHaveBeenCalled()
      expect(saveEventMock).not.toHaveBeenCalled()
    })

    it('saves a new event on an organizer the table holds', async () => {
      await create({
        ...confirmedDates,
        eventType: 'TEST',
        organizer: { id: 'org-id', name: 'org name' },
      })

      expect(mockReadOrganizer).toHaveBeenCalledWith('org-id')
    })

    it('does not read the organizer when a patch renames the organizer it keeps', async () => {
      await patch(mockEvent, { organizer: { id: 'org-id', name: 'renamed org' } })

      expect(mockReadOrganizer).not.toHaveBeenCalled()
    })

    it('does not read the organizer when the event keeps its own', async () => {
      await saveOver(mockEvent, {
        eventType: 'TEST',
        organizer: mockEvent.organizer,
      })

      expect(mockReadOrganizer).not.toHaveBeenCalled()
    })
  })

  it('creates a new event without the results flag a copy carried (KOE-1510)', async () => {
    await create({
      endDate: '2025-06-02',
      eventType: 'TEST',
      organizer: mockEvent.organizer,
      resultsPublished: true,
      startDate: '2025-06-01',
    })

    expect(saveEventMock).toHaveBeenCalledWith(expect.not.objectContaining({ resultsPublished: expect.anything() }))
    expect(saveEventMock).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'TEST', id: 'new-id' }))
  })

  it('should update an event', async () => {
    patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, eventType: 'TEST', kcId: undefined } })

    const res = await saveOver(mockEvent, { eventType: 'TEST' })

    expect(updateRegistrationsMock).not.toHaveBeenCalled()
    expect(patchEventMock).toHaveBeenCalledWith('existing', mockEvent, {
      ...mockEvent,
      eventType: 'TEST',
      modifiedAt: '2025-03-22T10:45:33.000Z',
      modifiedBy: 'Test User',
      updatedAt: '2025-03-22T10:45:33.000Z',
    })
    expect(eventAuditKeyMock).toHaveBeenCalledWith({ ...mockEvent, eventType: 'TEST', kcId: undefined })
    expect(auditMock).toHaveBeenCalledWith({
      auditKey: 'event:existing',
      changes: [
        {
          field: 'eventType',
          labelKey: 'event.eventType',
          next: { text: 'TEST' },
          previous: { state: 'empty' },
        },
      ],
      message: 'Muutti: eventType',
      user: 'Test User',
    })
    expect(res).toEqual({ ...mockEvent, eventType: 'TEST' })
  })

  const clientLock = { expiresAt: Date.now() + 24 * 60 * 60 * 1000, token: 'client-controlled' }

  it.each([
    ['registration group lock', { registrationGroupsLock: clientLock }],
    ['registration payments lock', { registrationPaymentsLock: clientLock }],
    [
      'live timeline',
      { turns: [{ dogs: [], id: 'turn-1', registrationIds: ['run-1'], startedAt: 'x', stationId: 'post-1' }] },
    ],
    ['start numbers publish state', { startNumbersPublished: true }],
  ])('does not persist a client-provided %s where none is stored', async (_name, sent) => {
    const [field] = Object.keys(sent)

    await saveOver(mockEvent, sent)

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      mockEvent,
      expect.not.objectContaining({ [field]: expect.anything() })
    )
  })

  it('preserves an existing server-owned registration group lock', async () => {
    const storedLock = { expiresAt: Date.now() + 60_000, token: 'server-owned' }

    await saveOver(
      { ...mockEvent, registrationGroupsLock: storedLock },
      {
        registrationGroupsLock: { expiresAt: Date.now() + 24 * 60 * 60 * 1000, token: 'client-controlled' },
      }
    )

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({ registrationGroupsLock: storedLock }),
      expect.objectContaining({ registrationGroupsLock: storedLock })
    )
  })

  describe('what Kennelliitto said of the trial (KOE-1140)', () => {
    const stored = { code: 1253, name: 'Ylituomarin hyväksyttäväksi', readAt: '2026-09-26T10:00:00.000Z' }

    it('restores the stored state over a copy that rides an event save, without refusing the save', async () => {
      await saveOver(
        { ...mockEvent, kcState: stored },
        {
          kcState: { code: 754, name: 'Hyväksytty', readAt: '2026-09-26T09:00:00.000Z' },
        }
      )

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.objectContaining({ kcState: stored }),
        expect.objectContaining({ kcState: stored })
      )
    })

    it('does not let a client write a state where none is stored', async () => {
      await saveOver(mockEvent, { kcState: { code: 1253, name: 'x', readAt: 'y' } })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        mockEvent,
        expect.not.objectContaining({ kcState: expect.anything() })
      )
    })

    describe('the link to the Kennelliitto trial', () => {
      const GUID = '2b81e6a1-559b-407c-87c7-b8a9b89b1987'
      const linked = { ...mockEvent, kcGuid: GUID }

      it.each([
        ['changed', { kcGuid: 'another-guid' }],
        ['cleared', { kcGuid: null }],
      ])('refuses a link %s once the state of the trial has been read', async (_name, change) => {
        const res = await refusalOf(saveOver({ ...linked, kcState: stored }, { ...change }))

        expect(res.status).toEqual(409)
        expect(res.body).toMatchObject({ error: 'kcGuidLocked' })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('refuses a changed link once a result has been sent for any dog', async () => {
        mockReadEventRegistrations.mockResolvedValueOnce([
          { id: 'a' },
          { id: 'b', kcResult: { at: 'x', by: 'y', status: 'failed' } },
        ])

        const res = await refusalOf(saveOver(linked, { kcGuid: 'another-guid' }))

        expect(res.status).toEqual(409)
        expect(res.body).toMatchObject({ error: 'kcGuidLocked' })
      })

      it('lets the link change while nothing has been sent or read', async () => {
        mockReadEventRegistrations.mockResolvedValueOnce([{ id: 'a' }])
        patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, kcGuid: 'another-guid' } })

        await saveOver(linked, { kcGuid: 'another-guid' })

        expect(patchEventMock).toHaveBeenCalledTimes(1)
      })

      it('lets a save repeat the stored link, as the results page does', async () => {
        patchEventMock.mockResolvedValueOnce({ event: linked })

        await saveOver({ ...linked, kcState: stored }, { eventType: 'TEST', kcGuid: GUID })

        expect(patchEventMock).toHaveBeenCalledTimes(1)
      })
    })
  })

  it('keeps the server-owned live timeline over whatever an event save carries', async () => {
    // KOE-1259: a stale copy riding an event save must not clobber the spans a post recorded meanwhile.
    const storedTurns = [
      {
        dogs: [{ name: 'Dog', number: 1 }],
        id: 'turn-1',
        registrationIds: ['run-1'],
        startedAt: '2026-09-12T08:00:00.000Z',
        stationId: 'post-1',
      },
    ]

    await saveOver(
      { ...mockEvent, turns: storedTurns },
      {
        turns: [],
      }
    )

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({ turns: storedTurns }),
      expect.objectContaining({ turns: storedTurns })
    )
  })

  it('freezes an absent start number state when the start list publish state changes', async () => {
    // KOE-1266: absent means published, so publishing the list would otherwise publish the numbers too.
    const stored: JsonDogEvent = {
      ...mockEvent,
      classes: [
        { class: 'ALO', date: '2025-06-01' },
        { class: 'AVO', date: '2025-06-01' },
      ],
      startListPublished: { ALO: true },
      state: 'invited',
    }

    await saveOver(stored, {
      startListPublished: { ALO: true, AVO: true },
    })

    // ALO's numbers were already riding its published list and must stay out; AVO's were not.
    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      stored,
      expect.objectContaining({ startNumbersPublished: { ALO: true, AVO: false } })
    )
  })

  it('sends the change, start list and all, only after the event is written (KOE-1516)', async () => {
    // The published list's version is the time it was read, so it has to be read after the write.
    const steps: string[] = []
    const stored: JsonDogEvent = { ...mockEvent, startListPublished: false, state: 'invited' }
    patchEventMock.mockImplementationOnce(async (eventId, _existing, next) => {
      await Promise.resolve()
      steps.push('write event')
      return {
        change: { audience: 'public', organizerId: next.organizer.id, patch: { eventId }, startList: true },
        event: next,
      }
    })
    mockPublishEventChange.mockImplementationOnce(async () => {
      steps.push('publish change')
    })

    await saveOver(stored, { startListPublished: true })

    expect(steps).toEqual(['write event', 'publish change'])
  })

  it('freezes an absent start number state for a classless event', async () => {
    const stored: JsonDogEvent = { ...mockEvent, startListPublished: false, state: 'invited' }

    await saveOver(stored, { startListPublished: true })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      stored,
      expect.objectContaining({ startNumbersPublished: false })
    )
  })

  it('leaves an explicit start number state alone when the start list is published', async () => {
    const stored: JsonDogEvent = {
      ...mockEvent,
      startListPublished: false,
      startNumbersPublished: false,
      state: 'invited',
    }

    await saveOver(stored, { startListPublished: true })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      stored,
      expect.objectContaining({ startNumbersPublished: false })
    )
  })

  it('does not invent a start number state when the start list state is untouched', async () => {
    await saveOver({ ...mockEvent, state: 'invited' }, { eventType: 'TEST' })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.anything(),
      expect.not.objectContaining({ startNumbersPublished: expect.anything() })
    )
  })

  // A second quick press of a publish button repeats what the first one stored, and a form may be saved as it was.
  describe('a PATCH that changes nothing (KOE-1772)', () => {
    const turns = [
      {
        dogs: [{ name: 'Dog', number: 1 }],
        id: 'turn-1',
        registrationIds: ['run-1'],
        startedAt: '2025-06-01T08:00:00.000Z',
        stationId: 'post-1',
      },
    ]
    const classes: JsonDogEvent['classes'] = [
      { class: 'ALO', date: '2025-06-01' },
      { class: 'AVO', date: '2025-06-01' },
    ]
    const published: JsonDogEvent = { ...mockEvent, startListPublished: true, state: 'invited' }
    const publishedByClass: JsonDogEvent = {
      ...mockEvent,
      classes,
      startListPublished: { ALO: true, AVO: false },
      state: 'invited',
    }
    /** The stamps every save writes. */
    const stamps = {
      modifiedAt: '2025-03-22T10:45:33.000Z',
      modifiedBy: 'Test User',
      updatedAt: '2025-03-22T10:45:33.000Z',
    }

    /** Saves the patch over the stored event: the answer, and the fields the write sets and removes. */
    const save = async (stored: JsonDogEvent, change: Patch<JsonDogEvent>) => {
      let written: Pick<ReturnType<typeof createPatch>, 'remove' | 'set'> | undefined
      patchEventMock.mockImplementationOnce(async (_id, before, next) => {
        const { remove, set } = createPatch(next, before)
        written = { remove, set }
        return { event: next }
      })
      const saved = await patch(structuredClone(stored), change)
      return { saved, written }
    }

    it.each<[string, JsonDogEvent]>([
      ['the start numbers of a classless event unpublished', { ...published, startNumbersPublished: false }],
      [
        'the start numbers of every class unpublished',
        { ...publishedByClass, startListPublished: { ALO: true, AVO: true }, startNumbersPublished: false },
      ],
      [
        'the start numbers as published by class and by day',
        { ...publishedByClass, startNumbersPublished: { ALO: ['2025-06-01/ap'], AVO: false } },
      ],
      ['the live timeline', { ...published, startNumbersPublished: false, turns }],
      [
        'what Kennelliitto said of the trial',
        {
          ...published,
          kcState: { code: 1253, name: 'Ylituomarin hyväksyttäväksi', readAt: '2025-06-02T10:00:00.000Z' },
          startNumbersPublished: false,
        },
      ],
    ])('keeps %s when the stored start list state is sent again', async (_name, stored) => {
      const { saved, written } = await save(stored, { startListPublished: stored.startListPublished })

      expect(written).toEqual({ remove: undefined, set: stamps })
      expect(saved).toEqual({ ...stored, ...stamps })
    })

    it.each(['registrationGroupsLock', 'registrationPaymentsLock'] as const)('keeps the %s', async (lock) => {
      const stored: JsonDogEvent = {
        ...published,
        startNumbersPublished: false,
        [lock]: { expiresAt: Date.now() + 60_000, token: 'server-owned' },
      }
      const { saved, written } = await save(stored, { startListPublished: true })

      expect(written).toEqual({ remove: undefined, set: stamps })
      expect(saved).toEqual({ ...stored, ...stamps })
    })

    it('keeps the start numbers unpublished when the patch holds nothing but the id', async () => {
      // Without the field the numbers read as published (KOE-1006).
      const { written } = await save({ ...published, startNumbersPublished: false }, {})

      expect(written).toEqual({ remove: undefined, set: stamps })
    })

    it.each<[string, JsonDogEvent, JsonDogEvent['startNumbersPublished']]>([
      ['a classless event', published, true],
      ['the classes', publishedByClass, { ALO: true, AVO: false }],
    ])('still freezes the absent start number state of %s (KOE-1266)', async (_name, stored, startNumbersPublished) => {
      const { written } = await save(stored, { startListPublished: stored.startListPublished })

      expect(written).toEqual({ remove: undefined, set: { ...stamps, startNumbersPublished } })
    })

    it('publishes the start list when the save drops a counted day the trial no longer has', async () => {
      const { written } = await save(
        {
          ...published,
          startNumbersPublished: false,
          teamCompetition: { days: ['2025-06-01', '2025-07-01'] },
        },
        { startDate: published.startDate }
      )

      expect(written).toEqual({ remove: undefined, set: { ...stamps, 'teamCompetition.days': ['2025-06-01'] } })
      expect(mockPublishPublicStartList).toHaveBeenCalledTimes(1)
      expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
    })
  })

  it('should reject an event edit based on stale modification data', async () => {
    const res = await refusalOf(
      saveOver(
        { ...mockEvent, modifiedAt: '2025-03-22T09:00:00.000Z' },
        {
          eventType: 'TEST',
          modifiedAt: '2025-03-22T08:00:00.000Z',
        }
      )
    )

    expect(res.status).toEqual(409)
    expect(res.body).toEqual({
      error: 'staleData',
      message: 'Event has been modified since it was loaded',
    })
    expect(patchEventMock).not.toHaveBeenCalled()
  })

  it('should reject a kcId already linked to another event', async () => {
    findEventWithKcIdMock.mockResolvedValueOnce({ id: 'other-event' })

    const res = await refusalOf(saveOver(mockEvent, { kcId: 12345 }))

    expect(findEventWithKcIdMock).toHaveBeenCalledWith(12345, 'existing')
    expect(res.status).toEqual(409)
    expect(res.body).toEqual({
      error: 'kcIdConflict',
      message: 'Kennel Club ID is already linked to another event',
    })
    expect(patchEventMock).not.toHaveBeenCalled()
  })

  it('should allow saving a kcId that is not used by any other event', async () => {
    findEventWithKcIdMock.mockResolvedValueOnce(undefined)
    patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, kcId: 12345 } })

    await saveOver(mockEvent, { kcId: 12345 })

    expect(findEventWithKcIdMock).toHaveBeenCalledWith(12345, 'existing')
  })

  it('should not check for kcId conflicts when kcId is unchanged', async () => {
    patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, eventType: 'TEST', kcId: 12345 } })

    await saveOver({ ...mockEvent, kcId: 12345 }, { eventType: 'TEST', kcId: 12345 })

    expect(findEventWithKcIdMock).not.toHaveBeenCalled()
  })

  describe('kcGuid (KOE-1534)', () => {
    const GUID = '2b81e6a1-559b-407c-87c7-b8a9b89b1987'

    it('should reject a kcGuid already linked to another event', async () => {
      findEventWithKcGuidMock.mockResolvedValueOnce({ id: 'other-event' })

      const res = await refusalOf(saveOver(mockEvent, { kcGuid: GUID }))

      expect(findEventWithKcGuidMock).toHaveBeenCalledWith(GUID, 'existing')
      expect(res.status).toEqual(409)
      expect(res.body).toEqual({
        error: 'kcGuidConflict',
        message: 'Kennel Club trial is already linked to another event',
      })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('should allow saving a kcGuid that no other event has', async () => {
      findEventWithKcGuidMock.mockResolvedValueOnce(undefined)
      patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, kcGuid: GUID } })

      await saveOver(mockEvent, { kcGuid: GUID })

      expect(findEventWithKcGuidMock).toHaveBeenCalledWith(GUID, 'existing')
    })

    it('should not scan for conflicts when the kcGuid is unchanged, as on a results page save', async () => {
      patchEventMock.mockResolvedValueOnce({ event: { ...mockEvent, eventType: 'TEST', kcGuid: GUID } })

      await saveOver({ ...mockEvent, kcGuid: GUID }, { eventType: 'TEST', kcGuid: GUID })

      expect(findEventWithKcGuidMock).not.toHaveBeenCalled()
    })

    it('should not scan when the kcGuid is cleared with null', async () => {
      patchEventMock.mockResolvedValueOnce({ event: mockEvent })

      await saveOver({ ...mockEvent, kcGuid: GUID }, { kcGuid: null })

      expect(findEventWithKcGuidMock).not.toHaveBeenCalled()
    })
  })

  it('should audit start list class publishing without a generic change message', async () => {
    const existing = {
      ...mockEvent,
      classes: [{ class: 'ALO' }, { class: 'AVO' }],
      startListPublished: { ALO: false, AVO: false },
      state: 'invited',
    } as JsonDogEvent

    await patch(existing, { startListPublished: { ALO: true, AVO: false } })

    expect(auditMock).toHaveBeenCalledWith({
      auditKey: 'event:existing',
      message: 'ALO starttilista julkaistu',
      user: 'Test User',
    })
    expect(auditMock).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'Muutti: startListPublished' }))
  })

  describe('publishing rules (KOE-1466)', () => {
    const classless = { ...mockEvent, startListPublished: false, state: 'invited' } as JsonDogEvent

    it('refuses a start list whose participants have not had the invitation', async () => {
      mockReadEventRegistrations.mockResolvedValueOnce([{ ...invitedParticipant(), messagesSent: {} }])

      const res = await refusalOf(patch(classless, { startListPublished: true }))

      expect(res.status).toEqual(422)
      expect(res.body).toMatchObject({ publish: 'startList', reason: 'invitations' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses a start list with nobody picked', async () => {
      mockReadEventRegistrations.mockResolvedValueOnce([])

      const res = await refusalOf(patch(classless, { startListPublished: true }))

      expect(res.body).toMatchObject({ reason: 'participants' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it("lets a past trial's start list out though its invitations never went (KOE-1465)", async () => {
      mockReadEventRegistrations.mockResolvedValueOnce([{ ...invitedParticipant(), messagesSent: {} }])

      await patch({ ...classless, endDate: '2025-03-01', startDate: '2025-03-01' }, { startListPublished: true })

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    it('judges the first publish of a past trial that never sent invitations and has no flag (KOE-1465)', async () => {
      // No flag reads as published only where the workflow invited; read as published here, the
      // publish looked like a flag left as it was and skipped the rules.
      const pastPicked: JsonDogEvent = {
        ...mockEvent,
        endDate: '2025-03-01',
        startDate: '2025-03-01',
        startListPublished: undefined,
        state: 'picked',
      }
      mockReadEventRegistrations.mockResolvedValueOnce([])

      const res = await refusalOf(patch(pastPicked, { startListPublished: true }))

      expect(res.body).toMatchObject({ publish: 'startList', reason: 'participants' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('publishes the start list of a past trial that never sent invitations and has no flag (KOE-1465)', async () => {
      const pastPicked: JsonDogEvent = {
        ...mockEvent,
        endDate: '2025-03-01',
        startDate: '2025-03-01',
        startListPublished: undefined,
        state: 'picked',
      }
      mockReadEventRegistrations.mockResolvedValueOnce([{ ...invitedParticipant(), messagesSent: {} }])

      await patch(pastPicked, { startListPublished: true })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ startListPublished: true })
      )
    })

    it('always lets a start list be hidden', async () => {
      mockReadEventRegistrations.mockResolvedValueOnce([])

      await patch({ ...classless, startListPublished: true }, { startListPublished: false })

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    /**
     * Results go out a day at a time only through PutResultsPublishedFunction (KOE-1510). A save still
     * carrying the flag comes from a tab loaded before that: the stored flag is never changed by it.
     */
    describe('a save carrying the results flag', () => {
      const firstDayOut: JsonDogEvent = {
        ...classless,
        resultsPublished: ['2025-06-01'],
        startListPublished: true,
        state: 'ended',
      }

      it('drops the same days and saves the rest', async () => {
        await patch(firstDayOut, { name: 'Uusi nimi', resultsPublished: ['2025-06-01'] })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          expect.anything(),
          expect.objectContaining({ name: 'Uusi nimi', resultsPublished: ['2025-06-01'] })
        )
      })

      it.each([
        ['a hide', false],
        ['a publish of every day', true],
        ['another day', ['2025-06-02']],
        ['a class map, which has nothing for a classless trial', { ALO: true }],
      ])('refuses %s, so the old panel cannot report a change that never happened', async (_name, resultsPublished) => {
        const res = await refusalOf(patch(firstDayOut, { resultsPublished }))

        expect(res.status).toEqual(409)
        // The answer the old tab's form already reads as "reload and redo".
        expect(res.body).toMatchObject({ error: 'staleData' })
        expect(patchEventMock).not.toHaveBeenCalled()
      })
    })

    it('does not let an event save publish the start numbers', async () => {
      // Numbers go out only through PutStartNumbersFunction, which freezes them as it publishes.

      await patch({ ...classless, startNumbersPublished: false }, { startNumbersPublished: true })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ startNumbersPublished: false })
      )
    })
  })

  it('should merge partial patch payloads before diffing and saving', async () => {
    const existing = {
      ...mockEvent,
      official: { id: 'official-id', name: 'Old Official' },
    }

    await patch(existing, { official: { name: 'New Official' } })

    expect(patchEventMock).toHaveBeenCalledWith('existing', existing, {
      ...existing,
      modifiedAt: '2025-03-22T10:45:33.000Z',
      modifiedBy: 'Test User',
      official: { id: 'official-id', name: 'New Official' },
      updatedAt: '2025-03-22T10:45:33.000Z',
    })
  })

  it('should update registrations if entries differs', async () => {
    updateRegistrationsMock.mockResolvedValueOnce({
      ...mockEvent,
      entries: 11,
      entryEndDate: legacyDayValue(''),
      entryStartDate: legacyDayValue(''),
      state: 'confirmed',
    })

    await saveOver({ ...mockEvent, entries: 10 }, { entries: 11 })

    expect(updateRegistrationsMock).toHaveBeenCalledWith('existing')
    // The recount's counters reach open clients only if the save sends them (KOE-1340).
    expect(mockPublishEventCounts).toHaveBeenCalledWith(expect.objectContaining({ entries: 11, id: 'existing' }))
    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      { ...mockEvent, entries: 10 },
      {
        ...mockEvent,
        entries: 11,
        modifiedAt: '2025-03-22T10:45:33.000Z',
        modifiedBy: 'Test User',
        updatedAt: '2025-03-22T10:45:33.000Z',
      }
    )
  })

  it('should store the original entryEndDate for a confirmed event', async () => {
    await saveOver(
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-03-25',
        entryStartDate: '2025-03-01',
        state: 'confirmed',
      },
      { entryEndDate: '2025-04-01' }
    )

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-03-25',
        entryStartDate: '2025-03-01',
        state: 'confirmed',
      }),
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-04-01',
        entryOrigEndDate: '2025-03-25',
        entryStartDate: '2025-03-01',
        modifiedAt: '2025-03-22T10:45:33.000Z',
        modifiedBy: 'Test User',
        season: '2025',
        state: 'confirmed',
        updatedAt: '2025-03-22T10:45:33.000Z',
      }
    )
  })

  it('should not store the original entryEndDate when moved backward', async () => {
    await saveOver(
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-02-02',
        state: 'confirmed',
      },
      { entryEndDate: '2025-01-01' }
    )

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-02-02',
        state: 'confirmed',
      },
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-01-01',
        modifiedAt: '2025-03-22T10:45:33.000Z',
        modifiedBy: 'Test User',
        season: '2025',
        state: 'confirmed',
        updatedAt: '2025-03-22T10:45:33.000Z',
      }
    )
  })

  it('should not update original entryEndDate', async () => {
    await saveOver(
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-01-01',
        entryOrigEndDate: '2024-06-01',
        state: 'confirmed',
      },
      { entryEndDate: '2025-02-02' }
    )

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-01-01',
        entryOrigEndDate: '2024-06-01',
        state: 'confirmed',
      },
      {
        ...mockEvent,
        ...confirmedDates,
        entryEndDate: '2025-02-02',
        entryOrigEndDate: '2024-06-01',
        modifiedAt: '2025-03-22T10:45:33.000Z',
        modifiedBy: 'Test User',
        season: '2025',
        state: 'confirmed',
        updatedAt: '2025-03-22T10:45:33.000Z',
      }
    )
  })

  it('should update season when startDate is changed', async () => {
    await saveOver({ ...mockEvent, season: '2024', startDate: '2024-06-15' }, { startDate: '2025-01-01' })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({ ...mockEvent, season: '2024', startDate: '2024-06-15' }),
      expect.objectContaining({
        season: '2025',
        startDate: '2025-01-01',
      })
    )
  })

  it('should not update season when startDate is unchanged', async () => {
    await saveOver({ ...mockEvent, season: '2024', startDate: '2024-06-15' }, { location: 'New Location' })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({ ...mockEvent, season: '2024', startDate: '2024-06-15' }),
      expect.objectContaining({
        season: '2024',
        startDate: '2024-06-15',
      })
    )
  })

  it('should add missing season when updating without changing startDate', async () => {
    await saveOver({ ...mockEvent, startDate: '2025-01-01' }, { location: 'New Location' })

    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({ ...mockEvent, startDate: '2025-01-01' }),
      expect.objectContaining({
        location: 'New Location',
        season: '2025',
        startDate: '2025-01-01',
      })
    )
  })

  it("gives a copied NOME-B SM the period of its own entry, not its source's (KOE-1780)", async () => {
    const copy = copyDogEvent({
      ...eventWithParticipantsInvited,
      eventType: 'NOME-B SM',
      organizer: mockEvent.organizer,
      qualificationStartDate: '2024-02-02',
    })
    findQualificationStartDateMock.mockResolvedValueOnce('2025-02-02')

    await create(copy)

    expect(findQualificationStartDateMock).toHaveBeenCalledWith('NOME-B SM', copy.entryEndDate)
    expect(saveEventMock).toHaveBeenCalledWith(expect.objectContaining({ qualificationStartDate: '2025-02-02' }))
  })

  it('should set qualificationStartDate for existing NOME-B SM', async () => {
    const qualificationStartDate = '2024-02-02'
    const entryEndDate = '2025-01-01'
    findQualificationStartDateMock.mockResolvedValueOnce(qualificationStartDate)

    await saveOver({ ...mockEvent, entryEndDate, eventType: 'NOME-B SM' }, { description: 'testing' })

    expect(findQualificationStartDateMock).toHaveBeenCalledWith('NOME-B SM', entryEndDate)
    expect(updateRegistrationsMock).not.toHaveBeenCalled()
    expect(patchEventMock).toHaveBeenCalledWith(
      'existing',
      expect.objectContaining({
        ...mockEvent,
        entryEndDate,
        eventType: 'NOME-B SM',
      }),
      {
        ...mockEvent,
        description: 'testing',
        entryEndDate,
        eventType: 'NOME-B SM',
        modifiedAt: '2025-03-22T10:45:33.000Z',
        modifiedBy: 'Test User',
        qualificationStartDate,
        updatedAt: '2025-03-22T10:45:33.000Z',
      }
    )
  })

  // A row may lack a day, which no migration counts: a change that does not touch its days goes through.
  it.each(['startDate', 'endDate'] as const)(
    'takes a change without dates to a row that lacks its %s',
    async (field) => {
      const row: JsonDogEvent = JSON.parse(JSON.stringify({ ...mockEvent, [field]: undefined }))

      await patch(row, { name: 'Uusi nimi' })

      expect(patchEventMock).toHaveBeenCalledWith('existing', row, expect.objectContaining({ name: 'Uusi nimi' }))
    }
  )

  it.each(['startDate', 'endDate'] as const)('refuses an update that takes %s away', async (field) => {
    const res = await refusalOf(patch(mockEvent, { [field]: null }))

    expect(res.status).toEqual(400)
    expect(res.body).toEqual({ message: `Bad request: ${field} must be a valid date` })
    expect(patchEventMock).not.toHaveBeenCalled()
  })

  it.each<[Partial<JsonDogEvent>, string]>([
    [{ endDate: '2025-06-02', state: 'draft' }, 'startDate'],
    [{ startDate: '2025-06-01', state: 'draft' }, 'endDate'],
  ])('rejects a draft event with only %s before saving', async (payload, field) => {
    const res = await refusalOf(create({ ...payload, organizer: mockEvent.organizer }))

    expect(res.status).toEqual(400)
    expect(res.body).toEqual({ message: `Bad request: ${field} must be a valid date` })
    expect(saveEventMock).not.toHaveBeenCalled()
  })

  // KOE-1761: the event form offers the question for the dog's team to an unofficial trial alone.
  describe('the question for the team at entry (KOE-1761)', () => {
    const practice: JsonDogEvent = { ...mockEvent, eventType: 'Talvinome' }

    it('is stored for an unofficial trial', async () => {
      await patch(practice, { teamCompetition: { askAtEntry: true } })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ teamCompetition: { askAtEntry: true } })
      )
    })

    // The form shows no such choice, so a save that turns it on comes from a page loaded before KOE-1761.
    it.each<[string, Record<string, unknown>, unknown]>([
      ['no settings at all', { askAtEntry: true }, expect.toSatisfy((event: object) => !('teamCompetition' in event))],
      [
        'the other settings',
        { askAtEntry: true, litters: true },
        expect.objectContaining({ teamCompetition: { litters: true } }),
      ],
    ])('is left out of an official trial that did not ask before, with %s stored', async (_name, sent, stored) => {
      await patch({ ...mockEvent, eventType: 'NOWT' }, { teamCompetition: sent })

      expect(patchEventMock).toHaveBeenCalledWith('existing', expect.anything(), stored)
    })

    it.each([
      ['left out of an official one', 'NOWT', undefined],
      ['stored for an unofficial one', 'Talvinome', { askAtEntry: true }],
    ])('is %s when the trial is created', async (_name, eventType, teamCompetition) => {
      const { id: _id, ...created } = mockEvent

      const res = await create({ ...created, eventType, teamCompetition: { askAtEntry: true } })

      expect(res.teamCompetition).toEqual(teamCompetition)
    })

    it('stays on an official trial that asked before, whose other settings change', async () => {
      const stored: JsonDogEvent = { ...mockEvent, eventType: 'NOWT', teamCompetition: { askAtEntry: true } }

      await patch(stored, { teamCompetition: { askAtEntry: true, litters: true } })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ teamCompetition: { askAtEntry: true, litters: true } })
      )
    })

    // The type is the secretary's to change: the save is not refused, and the other settings stay.
    it('goes when the trial becomes an official one, also by a save that leaves it out', async () => {
      const stored: JsonDogEvent = { ...practice, teamCompetition: { askAtEntry: true, litters: true } }

      await patch(stored, { eventType: 'NOWT' })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ eventType: 'NOWT', teamCompetition: { litters: true } })
      )
    })
  })

  // KOE-1736: an exercise's own maximum and half points, only for an unofficial trial following NOWT.
  describe('the exercise scoring of an unofficial trial (KOE-1736)', () => {
    const hankinome: JsonDogEvent = { ...mockEvent, eventType: 'Hankinome', officialFormat: 'NOWT' }

    it('stores a maximum and half points for a trial following NOWT', async () => {
      const exerciseScoring = { halfPoints: true, maxPoints: 30 }
      await patch(hankinome, { exerciseScoring })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ exerciseScoring })
      )
    })

    it('keeps the setting once a post has run a turn', async () => {
      const turn = {
        dogs: [{ name: 'Dog', number: 1 }],
        id: 'turn-1',
        registrationIds: ['run-1'],
        startedAt: '2026-09-12T08:00:00.000Z',
        stationId: 'post-1',
      }
      const run: JsonDogEvent = { ...hankinome, exerciseScoring: { maxPoints: 30 }, turns: [turn] }
      const res = await refusalOf(patch(run, { exerciseScoring: { maxPoints: 24 } }))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'exerciseScoringLocked' })
    })

    it.each([
      ['an official trial', { ...mockEvent, eventType: 'NOWT' }],
      ['a trial following no NOWT', { ...hankinome, officialFormat: 'NOU' as const }],
    ])('refuses the setting on %s', async (_name, stored) => {
      const res = await refusalOf(patch(stored, { exerciseScoring: { maxPoints: 30 } }))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ error: 'invalidExerciseScoring' })
    })

    it('refuses an odd maximum in whole points', async () => {
      const res = await refusalOf(patch(hankinome, { exerciseScoring: { maxPoints: 25 } }))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ errors: [{ kind: 'oddWithoutHalves' }] })
    })

    // The trial's format is the secretary's to change: a setting the trial no longer qualifies for is
    // removed, the save is not refused.
    describe('once the trial no longer follows NOWT', () => {
      const scored: JsonDogEvent = { ...hankinome, exerciseScoring: { halfPoints: true, maxPoints: 30 } }
      const savedWithoutScoring = () =>
        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          expect.anything(),
          expect.not.objectContaining({ exerciseScoring: expect.anything() })
        )

      it.each<[string, JsonDogEvent, Record<string, unknown>]>([
        ['a save of another format', scored, { officialFormat: 'NOME-B' }],
        ['a save that clears the format', scored, { officialFormat: null }],
        // A whole event repeats the stored setting beside the new format.
        ['a whole-event save of another format', scored, { ...scored, officialFormat: 'NOME-B' }],
        // A row a save left with the setting while it took another format.
        ['any later save', { ...scored, officialFormat: 'NOME-B' }, { name: 'Uusi nimi' }],
      ])('drops the setting on %s', async (_name, stored, body) => {
        await patch(stored, body)

        savedWithoutScoring()
      })

      it('drops a setting left behind even when a post has run a turn', async () => {
        const turn = {
          dogs: [{ name: 'Dog', number: 1 }],
          id: 'turn-1',
          registrationIds: ['run-1'],
          startedAt: '2026-09-12T08:00:00.000Z',
          stationId: 'post-1',
        }
        await patch({ ...scored, officialFormat: 'NOME-B', turns: [turn] }, { name: 'Uusi nimi' })

        savedWithoutScoring()
      })
    })
  })

  // KOE-1505: an unofficial event may say whether it is held with game or dummies; no other official type
  // than the B-trials keeps the choice.
  describe('the game-or-dummies choice (KOE-1505)', () => {
    const training: JsonDogEvent = { ...mockEvent, eventType: 'Koulutus', retrieveType: 'dummies' }
    const save = (stored: JsonDogEvent, body: Record<string, unknown>, method: 'PATCH' | 'POST') =>
      saveOver(stored, body, { patchRequest: method === 'PATCH' })

    it('is stored for a training', async () => {
      await save({ ...mockEvent, eventType: 'Koulutus' }, { retrieveType: 'game' }, 'PATCH')

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ retrieveType: 'game' })
      )
    })

    it.each<[string, JsonDogEvent, Record<string, unknown>, 'PATCH' | 'POST']>([
      ['a patch that clears it', training, { retrieveType: null }, 'PATCH'],
      ['a whole-event save that clears it', training, { ...training, retrieveType: null }, 'POST'],
      ['a change to an official type that has no choice', training, { eventType: 'NOWT' }, 'PATCH'],
      // The next two are what the form sends: it clears the choice with the type.
      [
        'a change of a B-trial to a training',
        { ...mockEvent, eventType: 'NOME-B', retrieveType: 'game' },
        { eventType: 'Koulutus', retrieveType: null },
        'PATCH',
      ],
      [
        'a change to a type only the event type table flags official',
        training,
        { eventType: 'MEJÄ', retrieveType: null },
        'PATCH',
      ],
    ])('is gone from the stored event after %s', async (_name, stored, body, method) => {
      await save(stored, body, method)

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.not.objectContaining({ retrieveType: expect.toBeOneOf(['game', 'dummies', null]) })
      )
    })
  })

  // KOE-674: an unofficial event's own classes, checked on the merged event through the real rule.
  describe('the own classes of an unofficial event (KOE-674)', () => {
    const derby = { code: 'DERBY', name: { fi: 'Derby' } }
    const veterans = { code: 'VET10', name: { fi: 'Veteraanit' } }
    const own: JsonDogEvent = {
      ...mockEvent,
      classes: [
        { class: 'DERBY', date: '2025-06-01' },
        { class: 'VET10', date: '2025-06-02' },
      ],
      eventType: 'Labradorien derby',
      ownClasses: [derby, veterans],
    }

    it('stores own classes, each with its class day, without reading the entries of an event with none', async () => {
      const { classes, ownClasses } = own

      await patch({ ...mockEvent, eventType: own.eventType }, { classes, ownClasses })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ ownClasses })
      )
      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    it.each([
      ['on an official type', { eventType: 'NOWT' }, { kind: 'officialType' }],
      [
        'with a code that is no code',
        { ownClasses: [{ ...derby, code: 'DERBY 1' }, veterans] },
        { code: 'DERBY 1', kind: 'badCode' },
      ],
      [
        'without a class day',
        { classes: [{ class: 'DERBY', date: '2025-06-01' }] },
        { code: 'VET10', kind: 'noClassDay' },
      ],
      [
        'without a Finnish name',
        { ownClasses: [derby, { ...veterans, name: { en: 'Veterans' } }] },
        { code: 'VET10', kind: 'unnamed' },
      ],
      [
        'with a code twice',
        { ownClasses: [derby, veterans, { ...derby, name: { fi: 'Toinen' } }] },
        { code: 'DERBY', kind: 'codeTwice' },
      ],
      [
        'with a class day of no own class',
        { classes: [...own.classes, { class: 'ALO', date: '2025-06-02' }] },
        { code: 'ALO', kind: 'notOwnClass' },
      ],
      ['taken away while their class days stay', { ownClasses: [] }, { code: 'DERBY', kind: 'notOwnClass' }],
    ])('refuses own classes %s', async (_name, body, error) => {
      const res = await refusalOf(patch(own, body))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({
        error: 'invalidOwnClasses',
        errors: expect.arrayContaining([error]),
      })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    // The patch the event form saves when a day is taken off a class's row (KOE-1768).
    it('stores the event without a class day taken off an own class', async () => {
      const stored: JsonDogEvent = { ...own, classes: [...own.classes, { class: 'DERBY', date: '2025-06-02' }] }
      const edited: JsonDogEvent = { ...stored, classes: own.classes }

      await patch(stored, JSON.parse(JSON.stringify(getChanges(stored, edited))))

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ classes: own.classes })
      )
    })

    // The event's count of entries holds neither a cancelled nor an unpaid registration; both keep their class.
    const renamed = {
      classes: [own.classes[0], { class: 'VET', date: '2025-06-02' }],
      ownClasses: [derby, { ...veterans, code: 'VET' }],
    }

    it.each([
      ['an entry', {}],
      ['a cancelled entry', { cancelled: true }],
      ['an unpaid entry', { state: 'creating' }],
    ])('refuses changing a code %s holds, whatever the count of entries', async (_name, registration) => {
      mockReadEventRegistrations.mockResolvedValue([
        { ...invitedParticipant(), class: 'DERBY' },
        { ...invitedParticipant(), ...registration, class: 'VET10' },
      ])

      const res = await refusalOf(patch({ ...own, entries: 0 }, renamed))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({
        error: 'invalidOwnClasses',
        errors: [{ code: 'VET10', kind: 'registered' }],
      })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('stores a changed code once no registration holds it', async () => {
      mockReadEventRegistrations.mockResolvedValue([{ ...invitedParticipant(), class: 'DERBY' }])

      await patch(own, renamed)

      expect(patchEventMock).toHaveBeenCalled()
    })

    it.each([
      ['an empty list', []],
      ['a null', null],
    ])('refuses taking the own classes away with %s while an entry holds one', async (_name, ownClasses) => {
      mockReadEventRegistrations.mockResolvedValue([{ ...invitedParticipant(), cancelled: true, class: 'DERBY' }])

      const res = await refusalOf(patch(own, { classes: [{ class: 'ALO', date: '2025-06-01' }], ownClasses }))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ errors: [{ code: 'DERBY', kind: 'registered' }] })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('stores the own classes taken away once no registration holds one', async () => {
      mockReadEventRegistrations.mockResolvedValue([{ ...invitedParticipant(), class: 'ALO' }])

      await patch(own, { classes: [{ class: 'ALO', date: '2025-06-01' }], ownClasses: null })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        own,
        expect.not.objectContaining({ ownClasses: expect.anything() })
      )
    })

    it('refuses a class day of no official class on an event without own classes', async () => {
      const res = await refusalOf(patch(mockEvent, { classes: [{ class: 'DERBY', date: '2025-06-01' }] }))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ errors: [{ code: 'DERBY', kind: 'notOwnClass' }] })
    })

    it('reads no entries for a save that keeps every class the event had', async () => {
      await patch({ ...own, entries: 2 }, { ownClasses: [veterans, { ...derby, name: { fi: 'Derby 2026' } }] })

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    it('leaves the own classes unchecked by a save that carries nothing they rest on', async () => {
      await patch({ ...own, classes: [] }, { name: 'Uusi nimi' })

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    // The posts and the running order of a trial that follows NOWT: a group for each class.
    describe('the running order of a class taken away', () => {
      const stations: EventStation[] = [{ date: '2025-06-01', id: 'post-1', number: 1 }]
      const derbyGroup: EventRotationGroup = { class: 'DERBY', exercises: [{ stationId: 'post-1' }] }
      const veteransGroup: EventRotationGroup = { class: 'VET10', exercises: [{ stationId: 'post-1' }] }
      const following: JsonDogEvent = {
        ...own,
        officialFormat: 'NOWT',
        rotations: [derbyGroup, veteransGroup],
        stations,
      }
      const withoutVeterans = { classes: [own.classes[0]], ownClasses: [derby] }

      beforeEach(() => mockReadEventRegistrations.mockResolvedValue([{ ...invitedParticipant(), class: 'DERBY' }]))

      it('drops the groups of the class with the class', async () => {
        await patch(following, withoutVeterans)

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          expect.anything(),
          expect.objectContaining({ rotations: [derbyGroup] })
        )
      })

      // A save of the whole event carries the stored groups back with the classes.
      it('saves the whole event that still carries the group of the class taken away', async () => {
        await patch(following, { ...following, ...withoutVeterans, entryEndDate: '2025-05-20' })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          expect.anything(),
          expect.objectContaining({ rotations: [derbyGroup] })
        )
      })

      it('still refuses a save of the groups alone that names a class the event does not run', async () => {
        const res = await refusalOf(
          patch(
            { ...following, ...withoutVeterans, rotations: [derbyGroup] },
            {
              rotations: [derbyGroup, veteransGroup],
            }
          )
        )

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({ errors: [{ group: 1, kind: 'unknownClass' }] })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      // An event left without classes keys a group as a classless dog, never by a class code.
      it('drops the group of the last class taken away', async () => {
        mockReadEventRegistrations.mockResolvedValue([])

        await patch({ ...following, ...withoutVeterans, rotations: [derbyGroup] }, { classes: [], ownClasses: null })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          expect.anything(),
          expect.objectContaining({ rotations: [] })
        )
      })
    })
  })

  // KOE-1741: a change of the trial's days takes its posts and their groups along, never refusing.
  describe('the posts and groups when the days change (KOE-1741)', () => {
    const first: EventStation = { date: '2025-06-01', id: 'post-1', number: 1 }
    const second: EventStation = { date: '2025-06-02', id: 'post-2', number: 1 }
    const firstDay: EventRotationGroup = { class: 'ALO', exercises: [{ stationId: 'post-1' }] }
    const secondDay: EventRotationGroup = { class: 'ALO', exercises: [{ stationId: 'post-2' }] }
    const nowt: JsonDogEvent = {
      ...mockEvent,
      classes: [
        { class: 'ALO', date: '2025-06-01' },
        { class: 'ALO', date: '2025-06-02' },
      ],
      eventType: 'NOWT',
      rotations: [firstDay, secondDay],
      stations: [first, second],
    }
    const expectSaved = (fields: Partial<JsonDogEvent>) =>
      expect(patchEventMock).toHaveBeenCalledWith('existing', expect.anything(), expect.objectContaining(fields))

    beforeEach(() => mockReadEventRegistrations.mockResolvedValue([]))

    // The event form sends what it changed: the days and the classes it moved with the start.
    it.each<[string, Partial<JsonDogEvent>, EventStation[], EventRotationGroup[]]>([
      [
        'a start moved with the same length',
        {
          classes: [
            { class: 'ALO', date: '2025-06-08' },
            { class: 'ALO', date: '2025-06-09' },
          ],
          endDate: '2025-06-09',
          startDate: '2025-06-08',
        },
        [
          { ...first, date: '2025-06-08' },
          { ...second, date: '2025-06-09' },
        ],
        [firstDay, secondDay],
      ],
      [
        'a day added at the start',
        {
          classes: [
            { class: 'ALO', date: '2025-05-31' },
            { class: 'ALO', date: '2025-06-01' },
          ],
          endDate: '2025-06-02',
          startDate: '2025-05-31',
        },
        [
          { ...first, date: '2025-05-31' },
          { ...second, date: '2025-06-01' },
        ],
        [firstDay, secondDay],
      ],
      ['a day added at the end', { endDate: '2025-06-03' }, [first, second], [firstDay, secondDay]],
      [
        'the last day taken away',
        { classes: [{ class: 'ALO', date: '2025-06-01' }], endDate: '2025-06-01' },
        [first],
        [firstDay],
      ],
      [
        'a start moved past the first day',
        {
          classes: [{ class: 'ALO', date: '2025-06-02' }],
          endDate: '2025-06-02',
          startDate: '2025-06-02',
        },
        [{ ...first, date: '2025-06-02' }],
        [firstDay],
      ],
    ])('moves the posts and their groups along with %s', async (_name, body, stations, rotations) => {
      await patch(nowt, body)

      expectSaved({ rotations, stations })
    })

    it('moves the posts of a whole-event save that carries them back as stored', async () => {
      await patch(nowt, {
        ...nowt,
        classes: [
          { class: 'ALO', date: '2025-06-08' },
          { class: 'ALO', date: '2025-06-09' },
        ],
        endDate: '2025-06-09',
        startDate: '2025-06-08',
      })

      expectSaved({
        rotations: [firstDay, secondDay],
        stations: [
          { ...first, date: '2025-06-08' },
          { ...second, date: '2025-06-09' },
        ],
      })
    })

    it('keeps the day a save gives a post itself', async () => {
      await patch(nowt, {
        endDate: '2025-06-09',
        startDate: '2025-06-08',
        stations: [
          { ...first, date: '2025-06-09' },
          { ...second, date: '2025-06-08' },
        ],
      })

      expectSaved({
        stations: [
          { ...first, date: '2025-06-09' },
          { ...second, date: '2025-06-08' },
        ],
      })
    })

    // A row an earlier save left with posts on a day the trial no longer has.
    it('drops the posts and groups already off the days on the next save of the days', async () => {
      const stored: JsonDogEvent = { ...nowt, endDate: '2025-06-01' }

      await patch(stored, { endDate: '2025-06-01', startDate: '2025-06-01' })

      expectSaved({ rotations: [firstDay], stations: [first] })
    })

    it('leaves the posts alone on a save that carries neither the days nor the posts', async () => {
      const stored: JsonDogEvent = { ...nowt, endDate: '2025-06-01' }

      await patch(stored, { name: 'Uusi nimi' })

      expectSaved({ rotations: [firstDay, secondDay], stations: [first, second] })
    })

    // The live timeline names its posts by id: a post that has run a turn keeps its day.
    /** A turn run at a post: the live timeline names the post by its id. */
    const turnAt = (stationId: string) => ({
      dogs: [],
      id: `turn-${stationId}`,
      registrationIds: [],
      startedAt: '2025-06-01T08:00:00.000Z',
      stationId,
    })

    it.each([
      ['drop', 'post-2', { classes: [nowt.classes[0]], endDate: '2025-06-01' }],
      [
        'move',
        'post-1',
        {
          classes: [
            { class: 'ALO', date: '2025-06-08' },
            { class: 'ALO', date: '2025-06-09' },
          ],
          endDate: '2025-06-09',
          startDate: '2025-06-08',
        },
      ],
    ])('refuses a change of the days that would %s a post that has run a turn', async (_verb, stationId, body) => {
      const res = await refusalOf(patch({ ...nowt, turns: [turnAt(stationId)] }, body))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'stationDaysLocked' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    // The lock is the run post's alone: the day that has run stays, the other goes.
    it('saves a change of the days that leaves every post that has run a turn on its day', async () => {
      await patch({ ...nowt, turns: [turnAt('post-1')] }, { classes: [nowt.classes[0]], endDate: '2025-06-01' })

      expectSaved({ rotations: [firstDay], stations: [first] })
    })

    // A copy is saved as a new event: its posts are on its days, moved there by the copy and the form.
    it('keeps the posts and groups of a new event on its days', async () => {
      const { id: _id, ...copy } = { ...nowt, name: 'Kopio' }

      await create(copy)

      expect(saveEventMock).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'new-id', rotations: [firstDay, secondDay], stations: [first, second] })
      )
    })
  })

  // KOE-1752: the day groups and the places per day follow the trial's days. The event form moves them
  // itself, as it moves the classes, so what a save carries is on the days it gives; what a save leaves
  // out (a form loaded before) still holds the stored days and moves as many days as the start did. A
  // day the trial no longer has is left out either way.
  describe('the day groups and the places per day when the days change (KOE-1752)', () => {
    const grouped: JsonDogEvent = {
      ...mockEvent,
      dates: [
        { date: '2025-06-01', time: 'kp' },
        { date: '2025-06-02', time: 'ap' },
        { date: '2025-06-02', time: 'ip' },
      ],
      placesPerDay: { '2025-06-01': 10, '2025-06-02': 20 },
    }
    const movedWeek: Pick<JsonDogEvent, 'dates' | 'placesPerDay'> = {
      dates: [
        { date: '2025-06-08', time: 'kp' },
        { date: '2025-06-09', time: 'ap' },
        { date: '2025-06-09', time: 'ip' },
      ],
      placesPerDay: { '2025-06-08': 10, '2025-06-09': 20 },
    }
    const expectSaved = (fields: Partial<JsonDogEvent>) =>
      expect(patchEventMock).toHaveBeenCalledWith('existing', expect.anything(), expect.objectContaining(fields))

    beforeEach(() => mockReadEventRegistrations.mockResolvedValue([]))

    it.each<[string, Partial<JsonDogEvent>, Pick<JsonDogEvent, 'dates' | 'placesPerDay'>]>([
      ['a start moved with the same length', { endDate: '2025-06-09', startDate: '2025-06-08' }, movedWeek],
      [
        'a day added at the start',
        { startDate: '2025-05-31' },
        {
          dates: [
            { date: '2025-05-31', time: 'kp' },
            { date: '2025-06-01', time: 'ap' },
            { date: '2025-06-01', time: 'ip' },
          ],
          placesPerDay: { '2025-05-31': 10, '2025-06-01': 20 },
        },
      ],
      ['a day added at the end', { endDate: '2025-06-03' }, grouped],
      [
        'the last day taken away',
        { endDate: '2025-06-01' },
        { dates: [{ date: '2025-06-01', time: 'kp' }], placesPerDay: { '2025-06-01': 10 } },
      ],
    ])('moves the stored ones along with %s', async (_name, body, { dates, placesPerDay }) => {
      await patch(grouped, body)

      expectSaved({ dates, placesPerDay })
    })

    // An empty list of groups would leave the trial none at all: with none left the trial's defaults hold.
    it('stores no groups or places once the day they were on is taken away', async () => {
      const lastDayOnly: JsonDogEvent = {
        ...mockEvent,
        dates: [{ date: '2025-06-02', time: 'ap' }],
        placesPerDay: { '2025-06-02': 20 },
      }

      await patch(lastDayOnly, { endDate: '2025-06-01' })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        lastDayOnly,
        expect.not.objectContaining({ dates: expect.anything() })
      )
      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        lastDayOnly,
        expect.not.objectContaining({ placesPerDay: expect.anything() })
      )
    })

    it('keeps what a whole-event save carries on the new days', async () => {
      await patch(grouped, { ...grouped, ...movedWeek, endDate: '2025-06-09', startDate: '2025-06-08' })

      expectSaved(movedWeek)
    })

    it('keeps what the save gives itself, and leaves out a day the trial does not have', async () => {
      await patch(grouped, {
        dates: [
          { date: '2025-06-08', time: 'ap' },
          { date: '2025-06-09', time: 'kp' },
          { date: '2025-06-10', time: 'kp' },
        ],
        endDate: '2025-06-09',
        placesPerDay: { '2025-06-01': null, '2025-06-02': null, '2025-06-08': 5, '2025-06-10': 7 },
        startDate: '2025-06-08',
      })

      expectSaved({
        dates: [
          { date: '2025-06-08', time: 'ap' },
          { date: '2025-06-09', time: 'kp' },
        ],
        placesPerDay: { '2025-06-08': 5 },
      })
    })
  })

  // KOE-1745: the save sends a key taken out of a changed object as null, which the merge deletes.
  describe('a key taken out of a changed object', () => {
    it('stores the official picked in place of another, without the fields of the one before', async () => {
      const stored: JsonDogEvent = {
        ...mockEvent,
        official: { email: 'vanha@example.com', id: 'old', name: 'Vanha', phone: '040 1' },
      }
      const official = { email: 'uusi@example.com', id: 'new', name: 'Uusi' }

      await patch(stored, { official: { ...official, phone: null } })

      expect(patchEventMock).toHaveBeenCalledWith('existing', stored, expect.objectContaining({ official }))
    })

    it('stores the cost without a breed taken out of it, keyed by its code', async () => {
      const stored: JsonDogEvent = { ...mockEvent, cost: { breed: { '110': 40, '111': 45 }, normal: 50 } }

      await patch(stored, { cost: { breed: { '110': null, '111': 45 }, normal: 50 } })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        stored,
        expect.objectContaining({ cost: { breed: { '111': 45 }, normal: 50 } })
      )
    })
  })

  describe('the teams of a team competition (KOE-1714)', () => {
    const putTeams = (teams: unknown) => patch(mockEvent, { teams })
    const members = (count: number) => Array.from({ length: count }, (_, index) => `dog-${index}`)
    /** Entries that run, under the ids the teams name: before their class is picked every one may join. */
    const entriesOf = (ids: readonly string[]) =>
      ids.map((id) => ({ ...invitedParticipant('ALO'), id, state: 'ready' }))

    beforeEach(() => {
      mockReadEventRegistrations.mockResolvedValue(entriesOf([...'abcdefgh', ...members(26)]))
    })

    it.each([
      [
        'a dog in two teams',
        [{ registrationIds: ['a'] }, { registrationIds: ['a'] }],
        { kind: 'twice', registrationId: 'a' },
      ],
      ['a team of 27 dogs', [{ registrationIds: members(27) }], { kind: 'tooMany', team: 0 }],
    ])('refuses %s', async (_name, teams, error) => {
      const res = await refusalOf(putTeams(teams))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ error: 'invalidTeams', errors: [error] })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('stores a first-team mark (KOE-1722)', async () => {
      const teams = [{ primary: true, registrationIds: ['a'] }, { registrationIds: ['b'] }]

      await putTeams(teams)

      expect(patchEventMock).toHaveBeenCalledWith('existing', mockEvent, expect.objectContaining({ teams }))
    })

    it('stores named teams, a full one and an empty one among them, reading the entries of the dogs that join', async () => {
      const teams = [{ name: 'Team Finland 1', registrationIds: members(26) }, { registrationIds: [] }]

      await putTeams(teams)

      expect(patchEventMock).toHaveBeenCalledWith('existing', mockEvent, expect.objectContaining({ teams }))
      expect(mockReadEventRegistrations).toHaveBeenCalledWith('existing')
    })

    // KOE-1725: once a dog's class is picked, only the dogs picked into it join a team.
    describe('the candidates (KOE-1725)', () => {
      const picked: JsonDogEvent = { ...mockEvent, classes: [{ class: 'ALO', date: '2025-06-01', state: 'picked' }] }
      const putOver = (stored: JsonDogEvent, teams: unknown) => patch(stored, { teams })
      const reserve = { ...invitedParticipant('ALO'), group: { key: 'reserve', number: 1 }, id: 'wait', state: 'ready' }

      beforeEach(() => {
        mockReadEventRegistrations.mockResolvedValue([...entriesOf(['a']), reserve])
      })

      it.each([
        ['a reserve dog once its class is picked', 'wait'],
        ['a dog the entries do not hold', 'nobody'],
      ])('refuses %s joining a team', async (_name, id) => {
        const res = await refusalOf(putOver(picked, [{ registrationIds: ['a', id] }]))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({
          error: 'invalidTeams',
          errors: [{ kind: 'notCandidate', registrationId: id }],
        })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('refuses an entry that is not finished, though its class is not picked yet', async () => {
        mockReadEventRegistrations.mockResolvedValue([
          ...entriesOf(['a']),
          { ...invitedParticipant('ALO'), id: 'unpaid', state: 'creating' },
        ])

        const res = await refusalOf(putOver(mockEvent, [{ registrationIds: ['a', 'unpaid'] }]))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({ errors: [{ kind: 'notCandidate', registrationId: 'unpaid' }] })
      })

      it('lets a reserve dog join while its class is not picked yet', async () => {
        await putOver(mockEvent, [{ registrationIds: ['a', 'wait'] }])

        expect(patchEventMock).toHaveBeenCalledTimes(1)
      })

      it('keeps a dog that was in a team before, and reads no entries when no dog joins', async () => {
        const stored: JsonDogEvent = { ...picked, teams: [{ registrationIds: ['wait', 'a'] }] }

        await putOver(stored, [{ registrationIds: ['a'] }, { name: 'Varalla', registrationIds: ['wait'] }])

        expect(mockReadEventRegistrations).not.toHaveBeenCalled()
      })
    })

    it('leaves the stored teams unchecked by a save that carries nothing they rest on (KOE-1720)', async () => {
      await patch({ ...mockEvent, teams: [{ registrationIds: ['a', 'a'] }] }, { name: 'Uusi nimi' })

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    // KOE-1720: the teams are checked on the merged event whenever a save changes what they rest on.
    describe('in series and on the merged event (KOE-1720)', () => {
      const series = [
        { id: 'open', name: { fi: 'Avoin' } },
        { id: 'breed', name: { fi: 'Rotu' } },
      ]
      const inSeries = {
        ...mockEvent,
        teamCompetition: { series },
        teams: [{ registrationIds: ['a'], seriesId: 'open' }],
      }

      it('stores a team in a series of the competition, without reading the entries', async () => {
        const teams = [{ registrationIds: ['a'], seriesId: 'breed' }]

        await patch(inSeries, { teams })

        expect(patchEventMock).toHaveBeenCalledWith('existing', inSeries, expect.objectContaining({ teams }))
        expect(mockReadEventRegistrations).not.toHaveBeenCalled()
      })

      it('refuses a team in a series the competition does not have', async () => {
        const res = await refusalOf(patch(inSeries, { teams: [{ registrationIds: ['a'], seriesId: 'gone' }] }))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({
          error: 'invalidTeams',
          errors: [{ kind: 'unknownSeries', seriesId: 'gone', team: 0 }],
        })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('refuses removing a series a team is in, through the competition alone', async () => {
        const res = await refusalOf(patch(inSeries, { teamCompetition: { series: [series[1]] } }))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({
          error: 'invalidTeams',
          errors: [{ kind: 'unknownSeries', seriesId: 'open', team: 0 }],
        })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('stores a series removed together with moving its team out of it', async () => {
        const teams = [{ registrationIds: ['a'], seriesId: 'breed' }]

        await patch(inSeries, { teamCompetition: { series: [series[1]] }, teams })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          inSeries,
          expect.objectContaining({ teamCompetition: { series: [series[1]] }, teams })
        )
      })

      it('refuses removing the competition settings while a team is in a series', async () => {
        const res = await refusalOf(patch(inSeries, { teamCompetition: null }))

        expect(res.status).toEqual(400)
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('refuses series that do not fit together', async () => {
        const res = await refusalOf(
          patch(mockEvent, {
            teamCompetition: { series: [series[0], { id: 'open', name: { fi: 'Toinen' } }] },
          })
        )

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({
          error: 'invalidTeamCompetition',
          errors: [{ kind: 'seriesTwice', seriesId: 'open' }],
        })
        expect(patchEventMock).not.toHaveBeenCalled()
      })

      it('removes one setting of the competition on a PATCH that sends it as null', async () => {
        const stored = { ...mockEvent, teamCompetition: { askAtEntry: true, series } }

        await patch(stored, { teamCompetition: { askAtEntry: null } })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          stored,
          expect.objectContaining({ teamCompetition: { series } })
        )
      })

      // KOE-1745: the teams page takes one setting off with a null while another stays on.
      it.each([
        ['the question at entry', { askAtEntry: null }, { days: ['2025-06-01'], litters: true }],
        ['litter teams', { litters: null }, { askAtEntry: true, days: ['2025-06-01'] }],
        ['the counted days', { days: null }, { askAtEntry: true, litters: true }],
      ])('takes off %s and keeps the settings left on', async (_name, off, kept) => {
        const stored: JsonDogEvent = {
          ...mockEvent,
          teamCompetition: { askAtEntry: true, days: ['2025-06-01'], litters: true },
        }

        await patch(stored, { teamCompetition: { ...kept, ...off } })

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          stored,
          expect.objectContaining({ teamCompetition: kept })
        )
      })

      // Off is no setting at all: settings left with none on are no settings, not an empty object.
      it.each<[string, TeamCompetition, Record<string, unknown>]>([
        ['the last setting taken off', { askAtEntry: true }, { teamCompetition: { askAtEntry: null } }],
        ['the counted days the trial no longer has', { days: ['2025-06-02'] }, { endDate: '2025-06-01' }],
      ])('stores no settings once %s leaves none', async (_name, teamCompetition, body) => {
        const stored: JsonDogEvent = { ...mockEvent, teamCompetition }

        await patch(stored, body)

        expect(patchEventMock).toHaveBeenCalledWith(
          'existing',
          stored,
          expect.toSatisfy((event: object) => !('teamCompetition' in event))
        )
      })

      // KOE-1726: a change of the trial's days leaves out a counted day it no longer has, never refusing.
      describe('the counted days', () => {
        const counted: JsonDogEvent = {
          ...mockEvent,
          teamCompetition: { askAtEntry: true, days: ['2025-06-01', '2025-06-02'] },
          teams: [{ registrationIds: ['a'] }],
        }

        it.each([
          [
            'an earlier last day',
            { endDate: '2025-06-01', startDate: '2025-06-01' },
            { askAtEntry: true, days: ['2025-06-01'] },
          ],
          [
            'classes on other days',
            { classes: [{ class: 'ALO', date: '2025-06-03' }], endDate: '2025-06-03' },
            { askAtEntry: true },
          ],
        ])(
          'leaves out the days a save of %s takes from the trial, and publishes the list',
          async (_name, body, kept) => {
            await patch(counted, body)

            expect(patchEventMock).toHaveBeenCalledWith(
              'existing',
              counted,
              expect.objectContaining({ teamCompetition: kept })
            )
            expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
          }
        )

        it('leaves out a counted day the trial does not have from a save of the settings', async () => {
          await patch(counted, { teamCompetition: { days: ['2025-06-02', '2025-07-01'] } })

          expect(patchEventMock).toHaveBeenCalledWith(
            'existing',
            counted,
            expect.objectContaining({ teamCompetition: { askAtEntry: true, days: ['2025-06-02'] } })
          )
        })

        it('keeps the counted days, and publishes nothing, on a save that leaves the trial its days', async () => {
          await patch(counted, {
            classes: [
              { class: 'ALO', date: '2025-06-01' },
              { class: 'AVO', date: '2025-06-02' },
            ],
          })

          expect(patchEventMock).toHaveBeenCalledWith(
            'existing',
            counted,
            expect.objectContaining({ teamCompetition: counted.teamCompetition })
          )
          expect(mockPublishPublicStartList).not.toHaveBeenCalled()
        })
      })

      // KOE-1752: the counted days follow the trial's days as its classes and posts do: a counted day still
      // on its stored day moves as many days as the start did, one the save counts itself keeps its day,
      // and one the trial no longer has is left out.
      describe('the counted days when the days change (KOE-1752)', () => {
        const secondCounted: JsonDogEvent = {
          ...mockEvent,
          classes: [
            { class: 'ALO', date: '2025-06-01' },
            { class: 'ALO', date: '2025-06-02' },
          ],
          teamCompetition: { askAtEntry: true, days: ['2025-06-02'] },
        }
        const movedWeek = {
          classes: [
            { class: 'ALO', date: '2025-06-08' },
            { class: 'ALO', date: '2025-06-09' },
          ],
          endDate: '2025-06-09',
          startDate: '2025-06-08',
        }

        it.each<[string, Record<string, unknown>, TeamCompetition]>([
          ['a start moved with the same length', movedWeek, { askAtEntry: true, days: ['2025-06-09'] }],
          [
            'a day added at the start',
            {
              classes: [
                { class: 'ALO', date: '2025-05-31' },
                { class: 'ALO', date: '2025-06-01' },
              ],
              startDate: '2025-05-31',
            },
            { askAtEntry: true, days: ['2025-06-01'] },
          ],
          [
            'a later first day',
            { classes: [{ class: 'ALO', date: '2025-06-02' }], startDate: '2025-06-02' },
            { askAtEntry: true },
          ],
          [
            'a day added at the end',
            { classes: [...secondCounted.classes, { class: 'ALO', date: '2025-06-03' }], endDate: '2025-06-03' },
            { askAtEntry: true, days: ['2025-06-02'] },
          ],
          [
            'the last day taken away',
            { classes: [{ class: 'ALO', date: '2025-06-01' }], endDate: '2025-06-01' },
            { askAtEntry: true },
          ],
          ['a whole-event save', { ...secondCounted, ...movedWeek }, { askAtEntry: true, days: ['2025-06-09'] }],
          [
            'a day the save counts itself',
            { ...movedWeek, teamCompetition: { days: ['2025-06-08'] } },
            { askAtEntry: true, days: ['2025-06-08'] },
          ],
        ])('follows %s', async (_name, body, kept) => {
          await patch(secondCounted, body)

          expect(patchEventMock).toHaveBeenCalledWith(
            'existing',
            secondCounted,
            expect.objectContaining({ teamCompetition: kept })
          )
        })
      })

      // A stored row whose teams break a rule: the save that changes what they rest on reads them again.
      const broken = { ...mockEvent, teams: [{ registrationIds: ['a', 'a'] }] }

      it.each([
        ['the classes', { classes: [{ class: 'ALO', date: '2025-06-01' }] }],
        ['the first day', { startDate: '2025-05-31' }],
        ['the last day', { endDate: '2025-06-03' }],
      ])('checks the stored teams on a save of %s that does not carry them', async (_name, body) => {
        const res = await refusalOf(patch(broken, body))

        expect(res.status).toEqual(400)
        expect(res.body).toMatchObject({ error: 'invalidTeams' })
        expect(patchEventMock).not.toHaveBeenCalled()
      })
    })

    it('removes the stored teams on a PATCH that sends them as null', async () => {
      const stored = { ...mockEvent, teams: [{ registrationIds: ['a'] }] }

      const res = await patch(stored, { teams: null })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        stored,
        expect.not.objectContaining({ teams: expect.anything() })
      )
      expect(Object.hasOwn(res, 'teams')).toBe(false)
    })

    // KOE-1715: the public start list shows each dog's team, so a teams save has to reach open pages.
    describe('republishing the start list (KOE-1715)', () => {
      const team = { name: 'Team Finland 1', registrationIds: ['a', 'b'] }
      const putOver = async (
        storedTeams: EventTeam[] | undefined,
        teams: EventTeam[] | null,
        teamCompetition?: TeamCompetition
      ) => {
        return patch({ ...mockEvent, teamCompetition, teams: storedTeams }, { teams })
      }

      it.each([
        ['new teams', undefined, [team]],
        ['a renamed team', [team], [{ ...team, name: 'Team Finland 2' }]],
        ['a reordered team', [team], [{ ...team, registrationIds: ['b', 'a'] }]],
        // KOE-1717: the run-off decides a placing the list shows.
        ['a run-off won', [team], [{ ...team, runOffWon: true }]],
        ['removed teams', [team], null],
      ])('publishes %s', async (_name, storedTeams, teams) => {
        await putOver(storedTeams, teams)

        expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
      })

      it.each([
        ['the same teams', [team], [{ ...team, registrationIds: ['a', 'b'] }]],
        ['no teams over none stored', undefined, []],
      ])('publishes nothing for %s', async (_name, storedTeams, teams) => {
        await putOver(storedTeams, teams)

        expect(mockPublishPublicStartList).not.toHaveBeenCalled()
      })

      it('publishes a team moved to another series (KOE-1720)', async () => {
        await putOver([{ ...team, seriesId: 'open' }], [{ ...team, seriesId: 'breed' }], {
          series: [
            { id: 'open', name: { fi: 'Avoin' } },
            { id: 'breed', name: { fi: 'Rotu' } },
          ],
        })

        expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
      })

      it('publishes a change of the counted days, and nothing for a renamed series (KOE-1720)', async () => {
        const series = [{ id: 'open', name: { fi: 'Avoin' } }]

        await patch(
          { ...mockEvent, teamCompetition: { series }, teams: [team] },
          { teamCompetition: { series: [{ id: 'open', name: { fi: 'Uusi' } }] } }
        )

        expect(mockPublishPublicStartList).not.toHaveBeenCalled()

        await patch(
          { ...mockEvent, teamCompetition: { series }, teams: [team] },
          { teamCompetition: { days: ['2025-06-01'] } }
        )

        expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
      })

      it('publishes nothing for a save that does not carry the teams', async () => {
        await patch({ ...mockEvent, teams: [team] }, { name: 'Uusi nimi' })

        expect(mockPublishPublicStartList).not.toHaveBeenCalled()
      })
    })
  })

  describe('the payment terms once the event has registrations (KOE-1568)', () => {
    const earlyBird = { earlyBird: { cost: 30, days: 7 }, normal: 40 }
    const priced: JsonDogEvent = {
      ...mockEvent,
      cost: { normal: 40 },
      costMember: { normal: 35 },
      entryStartDate: '2025-04-01',
      paymentTime: 'registration',
    }
    const ready = { id: 'a', state: 'ready' }

    // A value queued for a read that never came must not answer this block's reads.
    beforeEach(() => mockReadEventRegistrations.mockReset())

    const put = (stored: JsonDogEvent, change: Partial<JsonDogEvent>, method: 'PATCH' | 'PUT' = 'PUT') =>
      saveOver(stored, change, { patchRequest: method === 'PATCH' })

    it.each<[string, Partial<JsonDogEvent>]>([
      ['the price', { cost: { normal: 45 } }],
      ['the member price', { costMember: { normal: 30 } }],
      ['a breed price', { cost: { breed: { '110': 30 }, normal: 40 } }],
      ['an optional cost', { cost: { normal: 40, optionalAdditionalCosts: [{ cost: 5, description: { fi: 'x' } }] } }],
      ['the payment time', { paymentTime: 'confirmation' }],
    ])('refuses a change to %s', async (_name, change) => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      const res = await refusalOf(put(priced, change))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'paymentLocked' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses a change through PATCH too', async () => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      const res = await refusalOf(put(priced, { cost: { normal: 45 } }, 'PATCH'))

      expect(res.status).toEqual(409)
      expect(mockReadEventRegistrations).toHaveBeenCalledWith('existing')
    })

    it('counts a cancelled registration, which can be put back into a class', async () => {
      mockReadEventRegistrations.mockResolvedValue([{ ...ready, cancelled: true }])

      const res = await refusalOf(put(priced, { cost: { normal: 45 } }))

      expect(res.status).toEqual(409)
    })

    it.each<[string, JsonDogEvent, Partial<JsonDogEvent>]>([
      ['the same price as a new object', priced, { cost: { normal: 40 }, costMember: { normal: 35 } }],
      ['a stored number as the same price object', { ...priced, cost: 40 }, { cost: { normal: 40 } }],
      [
        'the default payment time on an event without one',
        { ...priced, paymentTime: undefined },
        { paymentTime: 'registration' },
      ],
      ['an unrelated field', priced, { name: 'renamed' }],
      ['the entry start without an early-bird price', priced, { entryStartDate: '2025-04-03' }],
      [
        'a moved entry start when the early-bird rate counts no days',
        { ...priced, cost: { earlyBird: { cost: 30, days: 0 }, normal: 40 } },
        { entryStartDate: '2025-04-03' },
      ],
      [
        'a new entry end beside the entry start',
        { ...priced, cost: earlyBird, entryStartDate: '2025-04-01' },
        { entryEndDate: '2025-05-20' },
      ],
    ])('accepts %s', async (_name, stored, change) => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      await put(stored, change)

      expect(patchEventMock).toHaveBeenCalled()
    })

    it.each<[string, Partial<JsonDogEvent>]>([
      ['the price', { cost: earlyBird }],
      ['the member price', { costMember: earlyBird }],
    ])('refuses moving the entry start when %s has an early-bird rate', async (_name, terms) => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      const res = await refusalOf(put({ ...priced, ...terms }, { entryStartDate: '2025-04-03' }))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'paymentLocked' })
    })

    it.each<[string, Array<Record<string, unknown>>]>([
      ['no registrations', []],
      ['only registrations still waiting for their payment', [{ id: 'a', state: 'creating' }]],
    ])('accepts a change when the event has %s', async (_name, registrations) => {
      mockReadEventRegistrations.mockResolvedValue(registrations)

      await put(
        { ...priced, cost: earlyBird },
        {
          cost: { normal: 45 },
          entryStartDate: '2025-04-03',
          paymentTime: 'confirmation',
        }
      )

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    it('does not read the registrations when the terms stay as they were', async () => {
      await put(priced, { name: 'renamed' })

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })
  })

  describe('the official type an unofficial trial follows (KOE-1718)', () => {
    const unofficial: JsonDogEvent = { ...mockEvent, eventType: 'NOU-harjoitus', officialFormat: 'NOU' }
    const ready = { id: 'a', state: 'ready' }
    const resulted = {
      ...ready,
      eventResult: { result: 'NOU1', updatedAt: '2025-06-01T10:00:00.000Z', updatedBy: 'Test User' },
    }
    /** A span the post's link recorded: the live timeline is on the event itself. */
    const turned: JsonDogEvent = {
      ...unofficial,
      turns: [
        { dogs: [], id: 'turn-1', registrationIds: ['a'], startedAt: '2025-06-01T09:00:00.000Z', stationId: '1' },
      ],
    }

    beforeEach(() => mockReadEventRegistrations.mockReset())

    const put = (stored: JsonDogEvent, change: Patch<JsonDogEvent>, method: 'PATCH' | 'PUT' = 'PATCH') =>
      saveOver(stored, change, { patchRequest: method === 'PATCH' })

    it.each<[string, Patch<JsonDogEvent>]>([
      ['changes', { officialFormat: 'NOME-A' }],
      ['clears', { officialFormat: null }],
    ])('saves a request that %s it while no result or turn is saved', async (_name, change) => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      await put(unofficial, change)

      expect(patchEventMock).toHaveBeenCalled()
    })

    it.each<[string, Patch<JsonDogEvent>, 'PATCH' | 'PUT']>([
      ['a change', { officialFormat: 'NOME-A' }, 'PATCH'],
      ['clearing it', { officialFormat: null }, 'PATCH'],
      ['a whole event with another one', { ...unofficial, officialFormat: 'NOME-A' }, 'PUT'],
    ])('refuses %s once a result is saved', async (_name, change, method) => {
      mockReadEventRegistrations.mockResolvedValue([resulted])

      const res = await refusalOf(put(unofficial, change, method))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'officialFormatLocked' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses a change once a post has recorded a turn, without reading the registrations', async () => {
      const res = await refusalOf(put(turned, { officialFormat: 'NOME-A' }))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'officialFormatLocked' })
      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('saves a request repeating the stored type once a result is saved', async () => {
      mockReadEventRegistrations.mockResolvedValue([resulted])

      await put(unofficial, { name: 'renamed', officialFormat: 'NOU' })

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    it('refuses one on an official event type', async () => {
      const res = await refusalOf(put({ ...mockEvent, eventType: 'NOME-B' }, { officialFormat: 'NOU' }))

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({ error: 'officialFormatOnOfficialType' })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('refuses NOWT on an event whose stored rotation groups do not fit its posts', async () => {
      mockReadEventRegistrations.mockResolvedValue([])

      const res = await refusalOf(
        put(
          {
            ...mockEvent,
            eventType: 'WT-harjoitus',
            rotations: [{ class: 'ALO', exercises: [{ stationId: 'post-1' }, { stationId: 'gone' }] }],
            stations: [{ date: '2025-06-01', id: 'post-1', number: 1 }],
          },
          { officialFormat: 'NOWT' }
        )
      )

      expect(res.status).toEqual(400)
      expect(res.body).toMatchObject({
        error: 'invalidRotation',
        errors: [{ group: 0, kind: 'unknownPost', stationId: 'gone' }],
      })
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    // The entries keep the class they were made in, so the classes come and go only while there are none.
    it.each<[string, JsonDogEvent, Patch<JsonDogEvent>]>([
      [
        'gives a classless trial classes',
        { ...mockEvent, entries: 2, eventType: 'NOU-harjoitus' },
        { officialFormat: 'NOWT' },
      ],
      [
        'takes the classes of a trial away',
        { ...mockEvent, classes: [{ class: 'ALO', date: '2025-06-01' }], entries: 2, eventType: 'WT-harjoitus' },
        { officialFormat: 'NOU' },
      ],
      [
        'stops following the type that gave it classes',
        { ...unofficial, entries: 2, officialFormat: 'NOWT' },
        { officialFormat: null },
      ],
    ])('refuses a change that %s once the event has entries', async (_name, stored, change) => {
      mockReadEventRegistrations.mockResolvedValue([ready])

      const res = await refusalOf(put(stored, change))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'officialFormatClassShape' })
      expect(patchEventMock).not.toHaveBeenCalled()
      expect(repairReadyRegistrationGroupsMock).not.toHaveBeenCalled()
    })

    it('saves a change that gives a classless trial classes while it has no entries', async () => {
      mockReadEventRegistrations.mockResolvedValue([])

      await put({ ...mockEvent, eventType: 'NOU-harjoitus' }, { officialFormat: 'NOWT' })

      expect(patchEventMock).toHaveBeenCalledTimes(1)
    })

    it('moves what a classless trial keeps under its key to the key of the type it now follows', async () => {
      mockReadEventRegistrations.mockResolvedValue([ready])
      const uploadedAt = '2025-05-01T10:00:00.000Z'
      const stored: JsonDogEvent = {
        ...mockEvent,
        entries: 2,
        eventType: 'NOU-harjoitus',
        invitationAttachmentHistory: {
          'class-key': { className: 'NOU-harjoitus', uploadedAt },
          'common-key': { uploadedAt },
        },
        invitationAttachments: { 'NOU-harjoitus': 'class-key' },
        startNumberLinkVersions: { 'NOU-harjoitus': 3 },
      }

      await put(stored, { officialFormat: 'NOU' })

      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({
          invitationAttachmentHistory: {
            'class-key': { className: 'NOU', uploadedAt },
            'common-key': { uploadedAt },
          },
          invitationAttachments: { NOU: 'class-key' },
          officialFormat: 'NOU',
          startNumberLinkVersions: { NOU: 3 },
        })
      )
    })

    it('numbers the reserves anew when the trial starts or stops sharing one reserve list', async () => {
      mockReadEventRegistrations.mockResolvedValue([ready])
      const stored: JsonDogEvent = {
        ...mockEvent,
        classes: [{ class: 'ALO', date: '2025-06-01' }],
        entries: 2,
        eventType: 'WT-harjoitus',
      }

      await put(stored, { officialFormat: 'NOWT' })

      expect(repairReadyRegistrationGroupsMock).toHaveBeenCalledWith(
        'existing',
        expect.objectContaining({ eventType: 'WT-harjoitus', officialFormat: 'NOWT' }),
        mockSecretary
      )
    })

    it('neither moves keys nor numbers anew when the type followed stays', async () => {
      const stored: JsonDogEvent = {
        ...unofficial,
        startNumberLinkVersions: { NOU: 2 },
      }

      await put(stored, { name: 'renamed' })

      expect(repairReadyRegistrationGroupsMock).not.toHaveBeenCalled()
      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
      expect(patchEventMock).toHaveBeenCalledWith(
        'existing',
        expect.anything(),
        expect.objectContaining({ startNumberLinkVersions: { NOU: 2 } })
      )
    })
  })

  describe('the stored results when the posts change (KOE-1666)', () => {
    const day = '2025-06-01'
    const judge = { id: 1000001, name: 'Pääty Tuomari' }
    const posts: EventStation[] = [
      { date: day, id: 'post-1', judges: [judge], number: 1 },
      { date: day, id: 'post-2', judges: [judge], number: 2 },
    ]
    /** ALO's running order, by post id. */
    const alo = (...ids: string[]): EventRotationGroup => ({
      class: 'ALO',
      exercises: ids.map((stationId) => ({ stationId })),
    })
    // Two exercises at the first post, then one at the second.
    const twoAtFirst = [alo('post-1', 'post-1', 'post-2')]
    // The second post's exercise taken out: its score goes, the first post's two stay where they were.
    const firstOnly = [alo('post-1', 'post-1')]
    const nowtEvent: JsonConfirmedEvent = {
      ...mockEvent,
      classes: [{ class: 'ALO', date: day }],
      entryEndDate: '2025-05-15',
      entryStartDate: '2025-05-01',
      eventType: 'NOWT',
      judges: [judge],
      kcGuid: '2b81e6a1-559b-407c-87c7-b8a9b89b1987',
      rotations: twoAtFirst,
      state: 'confirmed',
      stations: posts,
    }
    const [participant] = jsonRegistrationsToEventWithParticipantsInvited
    const dogAt = (id: string, number: number): JsonRegistration => ({
      ...participant,
      cancelled: false,
      class: 'ALO',
      dog: { ...participant.dog, name: `Koira ${id}`, regNo: `FI${number}/21` },
      eventId: 'existing',
      eventType: 'NOWT',
      group: { date: day, key: `${day}-ap`, number },
      id,
    })
    const scores = (post1: [number, number], post2: number) => [
      { exercise: 1, judge, part: 0, points: post1[0] },
      { exercise: 2, judge, part: 0, points: post1[1] },
      { exercise: 3, judge, part: 0, points: post2 },
    ]
    const handedOverState = { code: KC_STATE_HANDED_OVER, name: 'Luovutettu', readAt: '2025-03-22T10:00:00.000Z' }
    const stored = () => [...storedRegistrations.values()]
    const eventResultOf = (id: string) => storedRegistrations.get(id)?.eventResult

    /** What the results table shows for a dog: its scores read against the event's posts as they are now. */
    const shownResult = (event: JsonConfirmedEvent, registration: JsonRegistration): JsonEventResult => {
      const result = registration.eventResult
      const scored = toScoredTasks(dogRound(event, rotationDogOf(registration)), result?.tasks)
      const code = deriveNowtResult({ tasks: scored })
      const { maxPoints, percentage, points } = nowtTotals(scored)
      return {
        ...(result ?? { updatedAt: '', updatedBy: '' }),
        maxPoints,
        percentage,
        points,
        ...(code ? { result: formatEventResult(code, event.eventType, registration.class ?? undefined) } : {}),
      }
    }
    const kcSent = (registrations: JsonRegistration[], event: JsonConfirmedEvent) => {
      const placements = placementsFor(registrations, event)
      return registrations.map((registration) => {
        const outcome = buildKcResult(event, registration, koemuotoNOWT, placements.get(registration.id))
        if (!outcome.ok) throw new Error(`not sendable: ${outcome.problems.map((p) => p.code).join(',')}`)
        return { pisteet: outcome.body.pisteet, sijoitus: outcome.body.sijoitus, tulos: outcome.body.tulos }
      })
    }

    /** Scores the dogs through the result save, against the event as it stands. */
    const record = async (event: JsonConfirmedEvent, results: Record<string, SubmittedTask[]>) => {
      getEventMock.mockResolvedValue(event)
      await processResultSubmissions(
        'existing',
        event,
        stored(),
        Object.entries(results).map(([id, tasks]) => ({ eventResult: { tasks }, id })),
        'Sihteeri'
      )
      // The tests count the writes the event save makes; these were the result save's.
      mockWriteEventResult.mockClear()
    }
    /** Saves over the event as the table holds it now. */
    const patchStored = async (item: object, confirmDrops?: string) =>
      patch(await getEventMock('existing'), item, { confirmDrops })
    const patchStations = (stations: EventStation[]) => patchStored({ stations })
    const patchRotations = (rotations: EventRotationGroup[], confirmDrops?: string) =>
      patchStored({ rotations }, confirmDrops)
    /** What the secretary is asked before scores are dropped. */
    const askedOf = async (saving: Promise<unknown>) => {
      const { body, status } = await refusalOf(saving)
      expect(status).toEqual(409)
      if (!isResultTasksDroppedBody(body)) throw new Error('The save asked nothing')
      return body
    }

    beforeEach(() => {
      storedRegistrations.clear()
      for (const registration of [dogAt('dog-a', 1), dogAt('dog-b', 2)]) {
        storedRegistrations.set(registration.id, registration)
      }
      mockReadEventRegistrations.mockImplementation(async () => stored())
    })

    it('asks before dropping recorded scores, then recomputes so placement and the sending match the table', async () => {
      // Two exercises at the first post, one at the second: A 8 + 12 + 20 = 40/60 (66.7 %, so ALO2),
      // B 12 + 12 + 12 = 36/60 (60 %, ALO3). A places first.
      await record(nowtEvent, { 'dog-a': scores([8, 12], 20), 'dog-b': scores([12, 12], 12) })
      expect(placementsFor(stored(), nowtEvent)).toEqual(
        new Map([
          ['dog-a', 1],
          ['dog-b', 2],
        ])
      )

      // The second post's exercise is taken out: its score goes, so the secretary is asked first.
      const body = await askedOf(patchRotations(firstOnly))
      expect(body).toEqual({
        confirmation: expect.any(String),
        dogs: [
          { class: 'ALO', id: 'dog-a', name: 'Koira dog-a', number: 1, tasks: 1 },
          { class: 'ALO', id: 'dog-b', name: 'Koira dog-b', number: 2, tasks: 1 },
        ],
        error: 'resultTasksDropped',
      })
      expect(patchEventMock).not.toHaveBeenCalled()
      expect(eventResultOf('dog-a')?.result).toEqual('ALO2')

      // Confirmed: A 8 + 12 = 20/40 (50 %), B 12 + 12 = 24/40 (60 %). B now places first.
      await patchRotations(firstOnly, body.confirmation)

      const changed: JsonConfirmedEvent = { ...nowtEvent, rotations: firstOnly }
      const shown = stored().map((registration) => ({
        ...registration,
        eventResult: shownResult(changed, registration),
      }))

      expect(stored().map((registration) => registration.eventResult?.result)).toEqual(['ALO3', 'ALO3'])
      // Exercises 1 and 2, both at the first post, keep their scores (KOE-1665).
      expect(eventResultOf('dog-a')?.tasks?.map((task) => task.exercise)).toEqual([1, 2])
      expect(placementsFor(stored(), nowtEvent)).toEqual(placementsFor(shown, nowtEvent))
      expect(placementsFor(stored(), nowtEvent).get('dog-b')).toEqual(1)
      expect(kcSent(stored(), changed)).toEqual(kcSent(shown, changed))
      expect(eventResultOf('dog-a')).toMatchObject({ updatedAt: '2025-03-22T10:45:33.000Z', updatedBy: 'Test User' })
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          messageKey: 'audit.messages.resultRecomputedDropped',
          messageParams: { dropped: 1, result: 'ALO3, 20/40 p' },
        })
      )
      expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
        'existing',
        expect.arrayContaining([expect.objectContaining({ id: 'dog-a' })]),
        'org-id'
      )
      expect(mockPublishPublicStartList).toHaveBeenCalledWith('existing')
    })

    it("keeps the dog's certificate and notes through the recompute, and names them on the trail (KOE-1704)", async () => {
      const event = { ...nowtEvent, rotations: [alo('post-1')] }
      await record(event, { 'dog-a': [{ exercise: 1, judge, part: 0, points: 15 }] })
      const row = dogAt('dog-a', 1)
      const recorded = eventResultOf('dog-a')
      if (!recorded) throw new Error('no result recorded')
      // Stored where the class awards none: the recompute is no save of it, and does not judge it.
      storedRegistrations.set('dog-a', { ...row, eventResult: { ...recorded, cert: true, notes: 'hieno työ' } })

      await patchRotations([alo('post-1', 'post-2')])

      expect(eventResultOf('dog-a')).toMatchObject({ cert: true, maxPoints: 40, notes: 'hieno työ', points: 15 })
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          messageKey: 'audit.messages.resultRecomputed',
          messageParams: { result: '15/40 p, SERT, hieno työ' },
        })
      )
    })

    it('asks again when the confirmation is not of the drops the change makes now', async () => {
      await record(nowtEvent, { 'dog-a': scores([10, 20], 10) })

      const res = await refusalOf(patchRotations(firstOnly, 'a confirmation of something else'))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ dogs: [{ id: 'dog-a', tasks: 1 }], error: 'resultTasksDropped' })
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it('recomputes without asking where nothing is dropped, and the patch removes a prize the round no longer has', async () => {
      const event = { ...nowtEvent, rotations: [alo('post-1')] }
      getEventMock.mockResolvedValue(event)
      await record(event, { 'dog-a': [{ exercise: 1, judge, part: 0, points: 15 }] })
      const before = storedRegistrations.get('dog-a')
      expect(before?.eventResult?.result).toEqual('ALO2')

      let sent: Patch<JsonRegistration>[] = []
      mockPublishRegistrationPatches.mockImplementationOnce(async (_eventId, patches: Patch<JsonRegistration>[]) => {
        sent = patches
      })

      // An exercise at the second post: nothing recorded there yet, so the round is incomplete.
      await patchRotations([alo('post-1', 'post-2')])

      const after = eventResultOf('dog-a')
      expect(after).not.toHaveProperty('result')
      expect(after).toMatchObject({ maxPoints: 40, points: 15 })
      expect(patchMerge(before ?? {}, sent[0])).toEqual(storedRegistrations.get('dog-a'))
    })

    it.each<[string, EventStation[], EventStation[], number]>([
      ['parts 1 to 2', [posts[0]], [{ ...posts[0], parts: 2 }], 1],
      ['parts 2 to 1', [{ ...posts[0], parts: 2 }], [posts[0]], 1],
    ])('drops the scores of an exercise whose slots mean another thing after %s', async (_name, from, to, dropped) => {
      const event = { ...nowtEvent, rotations: [alo('post-1')], stations: from }
      const recorded = dogRound(event, rotationDogOf(dogAt('dog-a', 1))).map((slot) => ({
        exercise: slot.exercise,
        judge,
        part: slot.part,
        points: slot.maxPoints - 2,
      }))
      await record(event, { 'dog-a': recorded })

      const res = await refusalOf(patchStations(to))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ dogs: [{ id: 'dog-a', tasks: dropped }] })
    })

    it('keeps the scores of an exercise when its post gets a second exercise after it (KOE-1665)', async () => {
      const split: EventStation[] = [{ ...posts[0], parts: 2 }]
      const event = { ...nowtEvent, rotations: [alo('post-1')], stations: split }
      await record(event, {
        'dog-a': [
          { exercise: 1, judge, part: 0, points: 9 },
          { exercise: 1, judge, part: 1, points: 8 },
        ],
      })

      await patchRotations([alo('post-1', 'post-1')])

      // Exercise 1 stays split the same way, so its scores stay; exercise 2 is not scored yet.
      expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 40, points: 17 })
      expect(eventResultOf('dog-a')).not.toHaveProperty('result')
    })

    it('reads no registration for a change no round reads, such as a post judge', async () => {
      getEventMock.mockResolvedValue({ ...nowtEvent, kcState: handedOverState })

      await patchStations([{ ...posts[0], judges: [] }, posts[1]])

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    it('reads no registration when only the dogs a post takes at once change (KOE-1665)', async () => {
      getEventMock.mockResolvedValue({ ...nowtEvent, kcState: handedOverState })

      await patchStations([{ ...posts[0], dogsAtOnce: 2 }, posts[1]])

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    it('refuses a change that would alter a result of a trial handed to the judge, and writes nothing', async () => {
      await record(nowtEvent, { 'dog-a': scores([10, 20], 10) })
      getEventMock.mockResolvedValue({ ...nowtEvent, kcState: handedOverState })

      const res = await refusalOf(patchRotations(firstOnly))

      expect(res.status).toEqual(423)
      expect(res.body).toEqual({ error: 'resultsLocked' })
      expect(mockWriteEventResult).not.toHaveBeenCalled()
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('stops at the dog where the trial was handed over while the results were written', async () => {
      await record(nowtEvent, { 'dog-a': scores([10, 20], 10), 'dog-b': scores([12, 12], 12) })
      const asked = await askedOf(patchRotations(firstOnly))
      const handedOver = { ...nowtEvent, kcState: handedOverState }
      // The save's own read, the check before the writes and the first dog's find it open; the second dog's does not.
      getEventMock
        .mockResolvedValueOnce(nowtEvent)
        .mockResolvedValueOnce(nowtEvent)
        .mockResolvedValueOnce(nowtEvent)
        .mockResolvedValue(handedOver)

      const res = await refusalOf(patchRotations(firstOnly, asked.confirmation))

      expect(res.status).toEqual(423)
      expect(mockWriteEventResult).toHaveBeenCalledTimes(1)
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('saves a handed-over trial a change that leaves every result as it is', async () => {
      getEventMock.mockResolvedValue({ ...nowtEvent, kcState: handedOverState })

      // No dog has a result yet, so the change has nothing to recompute.
      await patchRotations(firstOnly)

      expect(patchEventMock).toHaveBeenCalled()
    })

    it('leaves a type judged as a whole alone', async () => {
      getEventMock.mockResolvedValue({ ...nowtEvent, eventType: 'NOME-B' })

      await patchRotations(firstOnly)

      expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    })

    it('stops before the event is saved when a post saved the dog meanwhile', async () => {
      await record(nowtEvent, { 'dog-a': scores([10, 20], 10), 'dog-b': scores([12, 12], 12) })
      const asked = await askedOf(patchRotations(firstOnly))
      mockWriteEventResult.mockRejectedValueOnce(conditionalCheckFailure())

      const res = await refusalOf(patchRotations(firstOnly, asked.confirmation))

      expect(res.status).toEqual(409)
      expect(res.body).toMatchObject({ error: 'staleData' })
      expect(mockWriteEventResult).toHaveBeenCalledTimes(1)
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('fails the save, not as stale, when the write fails for another reason', async () => {
      await record(nowtEvent, { 'dog-a': scores([10, 20], 10), 'dog-b': scores([12, 12], 12) })
      const asked = await askedOf(patchRotations(firstOnly))
      mockWriteEventResult.mockRejectedValueOnce(new Error('throttled'))

      await expect(patchRotations(firstOnly, asked.confirmation)).rejects.toThrow('throttled')
      expect(patchEventMock).not.toHaveBeenCalled()
    })

    it('recomputes without asking where the task dropped is an empty field', async () => {
      await record(nowtEvent, {
        'dog-a': [
          { exercise: 1, judge, part: 0, points: 10 },
          { exercise: 2, judge, part: 0, points: 10 },
          { exercise: 3, judge, part: 0, points: null },
        ],
      })

      await patchRotations(firstOnly)

      expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 40, points: 20, result: 'ALO3' })
      expect(eventResultOf('dog-a')?.tasks).toHaveLength(2)
      expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({ messageKey: 'audit.messages.resultRecomputed' }))
    })

    it('recomputes a round that ended at a post the change removes from what the other posts earned', async () => {
      getEventMock.mockResolvedValue(nowtEvent)
      const retirement = { cause: 'handlerChoice', exercise: 3 } as const
      const tasks = [
        { exercise: 1, judge, part: 0, points: 10 },
        { exercise: 2, judge, part: 0, points: 8 },
      ]
      await processResultSubmissions(
        'existing',
        nowtEvent,
        stored(),
        [{ eventResult: { retirement, tasks }, id: 'dog-a' }],
        'Sihteeri'
      )
      expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 60, points: 18, result: 'ALO0' })

      // The third exercise leaves the running order: the round ended at an exercise it no longer has.
      await patchRotations(firstOnly)

      expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 40, points: 18, result: 'ALO0', retirement })
    })

    describe('four old-style posts corrected to the three the trial had (KOE-1665)', () => {
      // One exercise at each of four posts, in number order: how every production trial is laid out.
      const fourPosts: EventStation[] = [1, 2, 3, 4].map((number) => ({
        date: day,
        id: `post-${number}`,
        judges: [judge],
        number,
      }))
      const fourPostEvent: JsonConfirmedEvent = { ...nowtEvent, rotations: [], stations: fourPosts }
      // The truth: three posts, the third doing exercises 3 and 4.
      const corrected = { rotations: [alo('post-1', 'post-2', 'post-3', 'post-3')], stations: fourPosts.slice(0, 3) }

      it('asks nothing and writes nobody, locked or not: every dog keeps its exercises 1 to 4 and its prize', async () => {
        await record(fourPostEvent, {
          'dog-a': [15, 16, 17, 18].map((points, at) => ({ exercise: at + 1, judge, part: 0, points })),
        })
        const before = eventResultOf('dog-a')
        getEventMock.mockResolvedValue({ ...fourPostEvent, kcState: handedOverState })

        await patchStored(corrected)

        expect(mockWriteEventResult).not.toHaveBeenCalled()
        expect(
          shownResult({ ...fourPostEvent, ...corrected }, storedRegistrations.get('dog-a') ?? dogAt('dog-a', 1))
        ).toMatchObject({
          maxPoints: before?.maxPoints,
          points: before?.points,
          result: before?.result,
        })
      })
    })

    describe('a running order', () => {
      // One exercise at the first post, two at the second.
      const rotated = { ...nowtEvent, rotations: [alo('post-1', 'post-2', 'post-2')] }
      const recorded = [
        { exercise: 1, judge, part: 0, points: 10 },
        { exercise: 2, judge, part: 0, points: 20 },
        { exercise: 3, judge, part: 0, points: 10 },
      ]

      it('recomputes the dogs when the group no longer does its last exercise, dropping only its score', async () => {
        await record(rotated, { 'dog-a': recorded })
        expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 60, points: 40 })

        // Exercise 3 leaves the running order; exercises 1 and 2 keep theirs (KOE-1665).
        const asked = await askedOf(patchRotations([alo('post-1', 'post-2')]))
        expect(asked).toMatchObject({ dogs: [{ id: 'dog-a', tasks: 1 }] })

        await patchRotations([alo('post-1', 'post-2')], asked.confirmation)

        expect(eventResultOf('dog-a')).toMatchObject({ maxPoints: 40, points: 30, result: 'ALO2' })
      })

      it("reads no registration when only the group's dogs at once at a post change", async () => {
        getEventMock.mockResolvedValue({ ...rotated, kcState: handedOverState })
        const pairs: EventRotationGroup = {
          class: 'ALO',
          exercises: ['post-1', 'post-2', 'post-2'].map((stationId) => ({ dogsAtOnce: 2, stationId })),
        }

        await patchRotations([pairs])

        expect(mockReadEventRegistrations).not.toHaveBeenCalled()
      })

      it('leaves the results alone when only the order of the posts changes', async () => {
        await record(rotated, { 'dog-a': recorded })
        const reordered = alo('post-2', 'post-2', 'post-1')

        await patchRotations([reordered])

        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it('recomputes the dogs of a class moved to another day, whose group is then no longer read', async () => {
        const twoClasses: JsonConfirmedEvent = {
          ...rotated,
          classes: [
            { class: 'ALO', date: day },
            { class: 'AVO', date: day },
          ],
        }
        await record(twoClasses, { 'dog-a': recorded })

        const res = await refusalOf(
          patchStored({
            classes: [
              { class: 'ALO', date: '2025-06-02' },
              { class: 'AVO', date: day },
            ],
          })
        )

        // The class does one exercise at each post again: two exercises, so the third one's score goes.
        expect(res.status).toEqual(409)
        expect(res.body).toMatchObject({ dogs: [{ id: 'dog-a', tasks: 1 }], error: 'resultTasksDropped' })
      })
    })
  })

  describe('the order of its steps', () => {
    const day = '2025-06-01'
    const judge = { id: 1000001, name: 'Pääty Tuomari' }
    const alo = (...ids: string[]): EventRotationGroup => ({
      class: 'ALO',
      exercises: ids.map((stationId) => ({ stationId })),
    })
    /** An unofficial trial that follows NOWT: every check has something to refuse in it. */
    const trial: JsonDogEvent = {
      ...mockEvent,
      classes: [{ class: 'ALO', date: day }],
      eventType: 'WT-harjoitus',
      judges: [judge],
      officialFormat: 'NOWT',
      rotations: [alo('post-1', 'post-2')],
      startListPublished: false,
      state: 'confirmed',
      stations: [
        { date: day, id: 'post-1', judges: [judge], number: 1 },
        { date: day, id: 'post-2', judges: [judge], number: 2 },
      ],
    }
    const [participant] = jsonRegistrationsToEventWithParticipantsInvited
    const dog: JsonRegistration = {
      ...participant,
      cancelled: false,
      class: 'ALO',
      eventId: 'existing',
      eventType: 'WT-harjoitus',
      group: { date: day, key: `${day}-ap`, number: 1 },
      id: 'dog-a',
      messagesSent: { invitation: true },
      state: 'ready',
    }
    const savedAt = { updatedAt: '2025-03-22T10:00:00.000Z', updatedBy: 'Sihteeri' }
    const resultOf = (...points: number[]): JsonEventResult => ({
      tasks: points.map((score, index) => ({ exercise: index + 1, judge, part: 0, points: score, ...savedAt })),
      ...savedAt,
    })
    const hold = (...registrations: JsonRegistration[]) => {
      storedRegistrations.clear()
      for (const registration of registrations) storedRegistrations.set(registration.id, registration)
      mockReadEventRegistrations.mockImplementation(async () => [...storedRegistrations.values()])
    }

    afterEach(() => {
      for (const mock of [auditMock, mockWriteEventResult, updateRegistrationsMock]) mock.mockReset()
      mockWriteEventResult.mockImplementation(results.writeEventResult)
      repairReadyRegistrationGroupsMock.mockReset().mockResolvedValue([])
      for (const mock of [
        findEventWithKcIdMock,
        findEventWithKcGuidMock,
        findQualificationStartDateMock,
        mockPublishEventChange,
        mockPublishEventCounts,
        mockPublishPublicStartList,
        mockPublishRegistrationPatches,
        patchEventMock,
        saveEventMock,
      ])
        mock.mockReset()
    })

    /** Everything a save writes or sends. */
    const recordSteps = () => {
      const { finish, steps } = recordFinishedSteps()
      auditMock.mockImplementation(({ auditKey }) => finish(`audit ${auditKey}`))
      findQualificationStartDateMock.mockImplementation(async () => {
        await finish('find qualification period')
        return undefined
      })
      mockWriteEventResult.mockImplementation(async (...args) => {
        await finish('write result')
        return results.writeEventResult(...args)
      })
      patchEventMock.mockImplementation(async (id, _existing, next) => {
        await finish('write event')
        return { change: { audience: 'public', organizerId: 'org-id', patch: { eventId: id } }, event: next }
      })
      saveEventMock.mockImplementation(async (saved) => {
        await finish('write event')
        return { audience: 'public', organizerId: 'org-id', patch: { eventId: saved.id } }
      })
      updateRegistrationsMock.mockImplementation(async () => {
        await finish('recount')
        return asJsonConfirmedEvent({ id: 'existing' })
      })
      repairReadyRegistrationGroupsMock.mockImplementation(async () => {
        await finish('number reserves')
        return [{ eventId: 'existing', id: 'dog-a' }]
      })
      mockPublishEventChange.mockImplementation(() => finish('publish change'))
      mockPublishEventCounts.mockImplementation(() => finish('publish counts'))
      mockPublishPublicStartList.mockImplementation(() => finish('publish start list'))
      mockPublishRegistrationPatches.mockImplementation(() => finish('publish registrations'))
      return steps
    }
    /** Saves over the event the table holds, which the results are written against. */
    const patchStored = (stored: JsonDogEvent, change: object) => {
      getEventMock.mockResolvedValue(stored)
      return patch(stored, change)
    }

    it('writes the results before the event, sends the event before what follows from it, and logs it last', async () => {
      hold({ ...dog, eventResult: resultOf(15) })
      const steps = recordSteps()

      await patchStored({ ...trial, rotations: [alo('post-1')] }, { entries: 5, rotations: [alo('post-1', 'post-2')] })

      expect(steps).toEqual([
        'write result',
        'audit existing:dog-a',
        'write event',
        'publish change',
        'recount',
        'publish counts',
        'publish registrations',
        'publish start list',
        'audit event:existing',
      ])
    })

    it('numbers the reserves anew after the event and its start list', async () => {
      hold(dog)
      const steps = recordSteps()

      await patchStored(
        { ...trial, officialFormat: undefined },
        { officialFormat: 'NOWT', teams: [{ registrationIds: ['dog-a'] }] }
      )

      expect(steps).toEqual([
        'write event',
        'publish change',
        'publish start list',
        'number reserves',
        'publish registrations',
        'audit event:existing',
      ])
    })

    it('finds the qualification period before a new event is written', async () => {
      const steps = recordSteps()

      await create({
        ...confirmedDates,
        entryEndDate: '2025-05-01',
        eventType: 'NOME-B SM',
        organizer: mockEvent.organizer,
      })

      expect(steps).toEqual(['find qualification period', 'write event', 'publish change', 'audit event:new-id'])
    })

    it('looks for no qualification period for a save it refuses', async () => {
      hold({ ...dog, messagesSent: {} })
      const steps = recordSteps()

      const res = await refusalOf(
        patchStored(
          { ...mockEvent, eventType: 'NOME-B SM', startListPublished: false, state: 'invited' },
          { startListPublished: true }
        )
      )

      expect(res.status).toEqual(422)
      expect(steps).toEqual([])
    })

    describe('which refusal a save that several apply to gets', () => {
      interface Situation {
        /** What the save carries. */
        change?: Record<string, unknown>
        /** The event as stored, where it is not the trial above. */
        stored?: Partial<JsonDogEvent>
        /** The entry of the trial, where it has one. */
        entry?: Partial<JsonRegistration>
        /** Which links to a Kennelliitto trial another event has. */
        linked?: { guid?: boolean; id?: boolean }
        /** The later ones it cannot be told from: one of the two does not apply where the other does. */
        apart?: string[]
      }
      type Refusal = [status: number, error: string]

      const other = asJsonConfirmedEvent({ id: 'other-event' })
      const turn = {
        dogs: [],
        id: 'turn-1',
        registrationIds: ['dog-a'],
        startedAt: '2025-06-01T09:00:00.000Z',
        stationId: 'post-1',
      }

      // In the order they are checked. No two neighbours answer alike.
      const situations: [name: string, situation: Situation, refusal: Refusal][] = [
        [
          'an event changed meanwhile',
          { change: { modifiedAt: '2025-03-01T08:00:00.000Z' }, stored: { modifiedAt: '2025-03-01T09:00:00.000Z' } },
          [409, 'staleData'],
        ],
        ['an event that may not be deleted', { change: { deletedAt: '2025-03-22T10:00:00.000Z' } }, [403, 'Forbidden']],
        ['the results flag changed', { change: { resultsPublished: true } }, [409, 'staleData']],
        [
          'a Kennelliitto link that is locked',
          {
            change: { kcGuid: 'another-guid' },
            stored: { kcGuid: 'guid', kcState: { code: 1253, name: 'Luettu', readAt: '2025-03-01T09:00:00.000Z' } },
          },
          [409, 'kcGuidLocked'],
        ],
        ['a Kennelliitto id in use', { change: { kcId: 12345 }, linked: { id: true } }, [409, 'kcIdConflict']],
        [
          'a Kennelliitto trial in use',
          { change: { kcGuid: 'another-guid' }, linked: { guid: true } },
          [409, 'kcGuidConflict'],
        ],
        [
          'the day of a post that has run',
          { change: { startDate: '2025-06-02' }, stored: { turns: [turn] } },
          [409, 'stationDaysLocked'],
        ],
        [
          'no organizer',
          { apart: ['an organizer not in the table'], change: { organizer: null } },
          [400, 'organizerRequired'],
        ],
        ['no last day', { change: { endDate: null } }, [400, 'Bad request: endDate must be a valid date']],
        [
          'a followed type on an official one',
          { change: { eventType: 'NOWT' } },
          [400, 'officialFormatOnOfficialType'],
        ],
        [
          'running orders that do not fit',
          {
            // Nothing reads a running order in another format, and one of a class taken away goes with it.
            apart: [
              'a class an entry holds',
              'the followed type once there is a result',
              'the followed type once there are entries',
              'scores that would be lost',
            ],
            change: { rotations: [alo('gone')] },
          },
          [400, 'invalidRotation'],
        ],
        [
          'team series that do not fit',
          {
            change: {
              teamCompetition: {
                series: [
                  { id: 'open', name: { fi: 'Avoin' } },
                  { id: 'open', name: { fi: 'Toinen' } },
                ],
              },
            },
          },
          [400, 'invalidTeamCompetition'],
        ],
        [
          'a dog in two teams',
          {
            apart: ['a dog that may not join a team'],
            change: { teams: [{ registrationIds: ['dog-b'] }, { registrationIds: ['dog-b'] }] },
          },
          [400, 'invalidTeams'],
        ],
        [
          'own classes that do not fit',
          { apart: ['a class an entry holds'], change: { ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }] } },
          [400, 'invalidOwnClasses'],
        ],
        [
          'a scoring that does not fit',
          { apart: ['the scoring once there is a result'], change: { exerciseScoring: { maxPoints: 25 } } },
          [400, 'invalidExerciseScoring'],
        ],
        [
          'an organizer not in the table',
          { change: { organizer: { id: 'gone', name: 'Poissa' } } },
          [400, 'unknownOrganizer'],
        ],
        [
          'a dog that may not join a team',
          { change: { teams: [{ registrationIds: ['nobody'] }] } },
          [400, 'invalidTeams'],
        ],
        [
          'a class an entry holds',
          {
            // The dog has no running order in its new class, and no result to lose.
            apart: ['scores that would be lost'],
            change: {
              classes: [{ class: 'VET', date: day }],
              ownClasses: [{ code: 'VET', name: { fi: 'Veteraanit' } }],
            },
            entry: { class: 'DERBY' },
            stored: {
              classes: [{ class: 'DERBY', date: day }],
              ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
              rotations: undefined,
            },
          },
          [400, 'invalidOwnClasses'],
        ],
        [
          'payment terms once there are entries',
          { change: { cost: { normal: 45 } }, entry: {} },
          [409, 'paymentLocked'],
        ],
        [
          'the followed type once there is a result',
          {
            // Another format takes no scoring of its own; the two are told apart below.
            apart: ['the scoring once there is a result'],
            change: { officialFormat: 'NOU' },
            entry: { eventResult: resultOf(15, 15) },
          },
          [409, 'officialFormatLocked'],
        ],
        [
          'the followed type once there are entries',
          {
            // A result locks the type before its classes are looked at.
            apart: ['the scoring once there is a result', 'scores that would be lost'],
            change: { officialFormat: 'NOU' },
            entry: {},
            stored: { entries: 1 },
          },
          [409, 'officialFormatClassShape'],
        ],
        [
          'the scoring once there is a result',
          { change: { exerciseScoring: { maxPoints: 24 } }, entry: { eventResult: resultOf(15, 15) } },
          [409, 'exerciseScoringLocked'],
        ],
        [
          'a start list without the invitations',
          { change: { startListPublished: true }, entry: { messagesSent: {} } },
          [422, 'publishBlocked'],
        ],
        [
          'scores that would be lost',
          { change: { rotations: [alo('post-1')] }, entry: { eventResult: resultOf(15, 15) } },
          [409, 'resultTasksDropped'],
        ],
      ]

      const answerTo = async (...met: Situation[]) => {
        const merged = <T extends object>(pick: (situation: Situation) => T | undefined): T =>
          Object.assign({}, ...met.map(pick))
        const linked = merged((situation) => situation.linked)
        hold(...(met.some(({ entry }) => entry) ? [{ ...dog, ...merged((situation) => situation.entry) }] : []))
        mockReadOrganizer.mockResolvedValue(undefined)
        findEventWithKcIdMock.mockResolvedValue(linked.id ? other : undefined)
        findEventWithKcGuidMock.mockResolvedValue(linked.guid ? other : undefined)
        const steps = recordSteps()

        const { body, status } = await refusalOf(
          patchStored(
            { ...trial, ...merged((situation) => situation.stored) },
            merged((situation) => situation.change)
          )
        )
        const { error, message } = Object(body)
        return { refusal: [status, error ?? message ?? body], steps }
      }

      it.each(situations)('refuses %s, and writes nothing', async (_name, situation, refusal) => {
        expect(await answerTo(situation)).toEqual({ refusal, steps: [] })
      })

      it.each(situations)('answers %s before what is checked after it', async (name, situation, refusal) => {
        const after = situations.slice(situations.findIndex(([other]) => other === name) + 1)
        const met = after.filter(([later]) => !situation.apart?.includes(later))
        expect(after.length - met.length).toBe(situation.apart?.length ?? 0)

        for (const [later, laterSituation] of met) {
          // What both give is taken from the first, which is the one to answer.
          const answer = await answerTo(laterSituation, situation)
          expect({ later, ...answer }).toEqual({ later, refusal, steps: [] })
        }
      })

      it('answers the locked type before the locked scoring, which leaving the format would drop', async () => {
        const stored: Situation = {
          entry: { eventResult: resultOf(15, 15) },
          stored: { exerciseScoring: { maxPoints: 30 } },
        }

        expect(await answerTo(stored, { change: { officialFormat: 'NOU' } })).toEqual({
          refusal: [409, 'officialFormatLocked'],
          steps: [],
        })
      })
    })
  })
})
