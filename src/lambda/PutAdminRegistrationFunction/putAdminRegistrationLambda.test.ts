import type { JsonDog, JsonRegistration, PatchOperation } from '../../types'
import { vi } from 'vitest'
import { ADMIN_PROTECTED_REGISTRATION_FIELDS, REGISTRATION_MONEY_FIELDS } from '../../lib/registration'
import { CONFIG } from '../config'
import { httpError, LambdaError } from '../lib/lambda'
import { constructPartialAPIGwEvent } from '../test-utils/helpers'
import {
  participantGroup,
  refusedMove,
  SCORED_AT,
  SCORED_DAYS,
  scoredDog,
  scoredTrial,
} from '../test-utils/scoredTrial'

const mockAuthorizeWithMemberOf = vi.fn()
const mockGetEvent = vi.fn()
const mockSendTemplatedMail = vi.fn()
const mockGetRegistration = vi.fn()
const mockWriteRegistration = vi.fn()
const mockPatchRegistration = vi.fn<
  (
    eventId: JsonRegistration['eventId'],
    id: JsonRegistration['id'],
    existing: JsonRegistration,
    next: JsonRegistration
  ) => Promise<JsonRegistration>
>(async (_eventId, _id, _existing, next) => next)
const mockAssertRegistrationEmailsNotSuppressed = vi.fn()
const mockGetReadyRegistrationsByEventId = vi.fn<() => Promise<JsonRegistration[]>>(async () => [])
const mockFixRegistrationGroups = vi.fn(async (regs: JsonRegistration[]) => regs)
const mockLockRegistrationGroups = vi.fn().mockResolvedValue(async () => undefined)
const mockLockRegistrationPayments = vi.fn().mockResolvedValue(async () => undefined)
const mockRepairReadyRegistrationGroups = vi.fn().mockResolvedValue([])
const mockUpdateRegistrations = vi.fn(async () => ({
  classes: [{ class: 'ALO', entries: 10 }],
  cost: 40,
  endDate: '2024-01-02',
  id: 'event123',
  name: 'Test Event',
  organizer: { id: 'org-1' },
  startDate: '2024-01-01',
}))
const mockPublishRegistrationPatches = vi.fn()
const mockClaimNewRegistrationPostProcessing = vi.fn().mockResolvedValue({
  registration: { eventId: 'event123', id: 'reg456', state: 'ready' },
  release: async () => undefined,
  token: 'test-token',
})
const mockMarkNewRegistrationPhase = vi.fn()

// Every audit record written, through either writer (lib/audit owns the audit table until KOE-1415).
const mockWriteAudit = vi.fn()
vi.doMock('../lib/audit', async () => ({
  ...(await vi.importActual<typeof import('../lib/audit')>('../lib/audit')),
  audit: async (item: unknown) => mockWriteAudit(item),
  auditStrict: async (item: unknown) => mockWriteAudit(item),
}))

// Mounted before lib/registration and lib/email load below, so that they bind these.
const mockClearRegistrationEmailDeliveryStatus = vi.fn()
const mockRemoveRegistrationField = vi.fn()
const mockUpdateRegistrationField = vi.fn()
const mockWriteEventResult = vi.fn()
vi.doMock('../lib/repositories/registrationRepository', () => ({
  claimNewRegistrationPostProcessing: mockClaimNewRegistrationPostProcessing,
  clearRegistrationEmailDeliveryStatus: mockClearRegistrationEmailDeliveryStatus,
  markNewRegistrationPhase: mockMarkNewRegistrationPhase,
  removeRegistrationField: mockRemoveRegistrationField,
  updateRegistrationField: mockUpdateRegistrationField,
  writeEventResult: mockWriteEventResult,
  writeRegistration: mockWriteRegistration,
}))
// The dog table: no dog unless a test puts one there.
const mockReadDog = vi.fn<(regNo: string) => Promise<JsonDog | undefined>>().mockResolvedValue(undefined)
vi.doMock('../lib/repositories/dogRepository', () => ({ readDog: mockReadDog }))
// Outside prod mail goes to staff only; nobody is staff here (KOE-1469).
vi.doMock('../lib/repositories/userRepository', () => ({ queryUsersByEmail: vi.fn().mockResolvedValue([]) }))
// Nobody has the public start list open.

vi.doMock('../lib/auth', () => ({
  authorizeWithMemberOf: mockAuthorizeWithMemberOf,
}))

const libEmail = await import('../lib/email')

vi.doMock('../lib/email', () => ({
  ...libEmail,
  sendTemplatedMail: mockSendTemplatedMail,
}))

vi.doMock('../lib/emailSuppression', () => ({
  assertRegistrationEmailsNotSuppressed: mockAssertRegistrationEmailsNotSuppressed,
  cloneRegistrationPeople: (registration: JsonRegistration) => ({
    ...registration,
    ...(registration.handler ? { handler: { ...registration.handler } } : {}),
    ...(registration.owner ? { owner: { ...registration.owner } } : {}),
    ...(registration.owners ? { owners: registration.owners.map((owner) => ({ ...owner })) } : {}),
    ...(registration.payer ? { payer: { ...registration.payer } } : {}),
  }),
  normalizeRegistrationEmails: (registration: JsonRegistration) => {
    if (registration.owner?.email) registration.owner.email = registration.owner.email.trim().toLowerCase()
    if (registration.handler?.email) registration.handler.email = registration.handler.email.trim().toLowerCase()
    if (registration.payer?.email) registration.payer.email = registration.payer.email.trim().toLowerCase()
    return registration
  },
  shouldClearRegistrationEmailDeliveryStatus: (
    existing: JsonRegistration | undefined,
    registration: JsonRegistration
  ) => {
    const failedEmail = existing?.emailDeliveryStatus?.email?.trim().toLowerCase()
    if (!failedEmail) return false

    return ![registration.owner?.email, registration.handler?.email, registration.payer?.email]
      .filter(Boolean)
      .map((email) => email?.trim().toLowerCase())
      .includes(failedEmail)
  },
}))

const mockfindExistingRegistrationToEventForDog = vi.fn<
  (eventId: string, regNo: string) => Promise<JsonRegistration | undefined>
>(async () => undefined)

const libRegistration = await import('../lib/registration')

vi.doMock('../lib/registration', () => ({
  ...libRegistration,
  findExistingRegistrationToEventForDog: mockfindExistingRegistrationToEventForDog,
  getReadyRegistrationsByEventId: mockGetReadyRegistrationsByEventId,
  getRegistration: mockGetRegistration,
  patchRegistration: mockPatchRegistration,
}))

vi.doMock('../lib/event', () => ({
  fixRegistrationGroups: mockFixRegistrationGroups,
  getEvent: mockGetEvent,
  lockRegistrationGroups: mockLockRegistrationGroups,
  lockRegistrationPayments: mockLockRegistrationPayments,
  repairReadyRegistrationGroups: mockRepairReadyRegistrationGroups,
  updateRegistrations: mockUpdateRegistrations,
}))

const mockPublishEventCounts = vi.fn()
const mockPublishParticipantRegistrationPatches = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishEventCounts: mockPublishEventCounts,
  publishParticipantRegistrationPatches: mockPublishParticipantRegistrationPatches,
  // Nobody has the public start list open.
  publishPublicStartList: vi.fn(),
  publishPublicStartListStrict: vi.fn(),
  publishRegistrationPatches: mockPublishRegistrationPatches,
  publishRegistrationPatchesStrict: mockPublishRegistrationPatches,
}))

const { default: putAdminRegistrationLambda } = await import('./handler')

/** What the secretary's views keep of a stored registration and a participant's answer leaves out (KOE-1515). */
const secretaryGroup = { date: '2024-01-01', key: '2024-01-01-ap', number: 2, time: 'ap' as const }
const secretaryOnlyFields = {
  eventResult: { result: 'ALO1', updatedAt: '2024-01-01T12:00:00.000Z', updatedBy: 'Secretary' },
  group: secretaryGroup,
  internalNotes: 'call the owner',
  startGroup: { ...secretaryGroup, number: 7 },
}

describe('putAdminRegistrationLambda', () => {
  const _errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const event = constructPartialAPIGwEvent({
    body: JSON.stringify({
      class: 'ALO',
      dates: [],
      dog: {
        breedCode: '111',
        regNo: 'FI12345/20',
      },
      eventId: 'event123',
      handler: {
        email: 'handler@example.com',
      },
      id: 'reg456',
      language: 'fi',
      owner: {
        email: 'owner@example.com',
      },
      ownerHandles: false,
      ownerPays: false,
      qualifyingResults: [],
      reserve: 'ANY',
    }),
    headers: {},
    requestContext: {
      requestId: 'test-request-id',
    },
  })

  /** The new registration the form sends: the same body without an id. */
  const { id: _id, ...newRegistrationBody } = JSON.parse(event.body ?? '')

  /** A secretary's edit of the stored registration reg456, as the admin form sends it. */
  const edit = (operations: PatchOperation[], modifiedAt?: string) => ({
    ...event,
    body: JSON.stringify({ eventId: 'event123', id: 'reg456', modifiedAt, operations }),
    httpMethod: 'PATCH',
  })
  const notesOperation: PatchOperation = { path: ['notes'], type: 'CREATE', value: 'updated notes' }
  const notesEdit = edit([notesOperation])

  beforeEach(() => {
    vi.clearAllMocks()

    // Default mock implementations
    mockAuthorizeWithMemberOf.mockResolvedValue({
      memberOf: ['org-1'],
      user: { admin: false, id: 'user123', name: 'Test User' },
    })
    mockGetEvent.mockResolvedValue({ cost: 40, organizer: { id: 'org-1' } })
    mockAssertRegistrationEmailsNotSuppressed.mockResolvedValue(undefined)

    mockGetRegistration.mockResolvedValue({
      class: 'ALO',
      dates: [],
      dog: {
        breedCode: '111',
        regNo: 'FI12345/20',
      },
      eventId: 'event123',
      handler: {
        email: 'handler@example.com',
      },
      id: 'reg456',
      language: 'fi',
      owner: {
        email: 'owner@example.com',
      },
      ownerHandles: false,
      ownerPays: false,
      qualifyingResults: [],
      reserve: 'ANY',
      state: 'draft',
    })

    mockWriteRegistration.mockResolvedValue({})

    mockSendTemplatedMail.mockResolvedValue(undefined)

    vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  const { stageName } = CONFIG

  afterEach(() => {
    CONFIG.stageName = stageName
    mockGetReadyRegistrationsByEventId.mockResolvedValue([])
    mockFixRegistrationGroups.mockImplementation(async (regs: JsonRegistration[]) => regs)
    mockUpdateRegistrations.mockResolvedValue({
      classes: [{ class: 'ALO', entries: 10 }],
      cost: 40,
      endDate: '2024-01-02',
      id: 'event123',
      name: 'Test Event',
      organizer: { id: 'org-1' },
      startDate: '2024-01-01',
    })
  })

  // KOE-674: the secretary's save holds an entry's class to the classes the event runs, as the participant's does.
  describe('the class of an entry (KOE-674)', () => {
    const derby = {
      classes: [{ class: 'DERBY', date: '2024-01-01' }],
      cost: 40,
      eventType: 'Labradorien derby',
      organizer: { id: 'org-1' },
      ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
    }
    const withClass = (eventClass: string) => ({
      ...event,
      body: JSON.stringify({ ...newRegistrationBody, class: eventClass }),
    })

    it('stores an entry in an own class of the event', async () => {
      mockGetEvent.mockResolvedValue(derby)

      const result = await putAdminRegistrationLambda(withClass('DERBY'))

      expect(result.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ class: 'DERBY' }))
    })

    it('refuses an entry in a class the event does not run', async () => {
      mockGetEvent.mockResolvedValue(derby)

      const result = await putAdminRegistrationLambda(withClass('ALO'))

      expect(result.statusCode).toBe(400)
      expect(JSON.parse(result.body)).toMatchObject({ error: 'invalidClass' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })
  })

  // KOE-1721: the secretary's save holds to the same rule as the participant's.
  describe('the team named at entry (KOE-1721)', () => {
    const withTeam = (teamEntry: unknown) => ({ ...event, body: JSON.stringify({ ...newRegistrationBody, teamEntry }) })

    it('stores the team of a new entry, its name tidied, where the event asks for one', async () => {
      mockGetEvent.mockResolvedValue({ cost: 40, organizer: { id: 'org-1' }, teamCompetition: { askAtEntry: true } })

      const result = await putAdminRegistrationLambda(withTeam({ name: ' Savon  Nuuskut 1' }))

      expect(result.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ teamEntry: { name: 'Savon Nuuskut 1' } })
      )
    })

    it("stores an edit's team as its name alone, and refuses a name too long", async () => {
      mockGetEvent.mockResolvedValue({ cost: 40, organizer: { id: 'org-1' }, teamCompetition: { askAtEntry: true } })

      const stored = await putAdminRegistrationLambda(
        edit([{ path: ['teamEntry'], type: 'CREATE', value: { extra: { deep: true }, name: 'Ykkönen' } }])
      )

      expect(stored.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        'event123',
        'reg456',
        expect.anything(),
        expect.objectContaining({ teamEntry: { name: 'Ykkönen' } })
      )

      const tooLong = await putAdminRegistrationLambda(withTeam({ name: 'N'.repeat(61) }))

      expect(tooLong.statusCode).toBe(400)
      expect(JSON.parse(tooLong.body)).toMatchObject({ reason: 'tooLong' })
    })

    it('refuses a team named on an event that does not ask for one', async () => {
      const result = await putAdminRegistrationLambda(withTeam({ name: 'Savon Nuuskut 1' }))

      expect(result.statusCode).toBe(400)
      expect(JSON.parse(result.body)).toMatchObject({ error: 'invalidTeamEntry', reason: 'notAsked' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it("refuses a team set by an edit's operation where the event does not ask for one", async () => {
      const result = await putAdminRegistrationLambda(
        edit([{ path: ['teamEntry'], type: 'CREATE', value: { name: 'Savon Nuuskut 1' } }])
      )

      expect(result.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })
  })

  it('returns 401 if not authorized', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValueOnce(httpError(401, 'Unauthorized'))
    const malformedPatchEvent = { ...event, body: '{}', httpMethod: 'PATCH' }

    const result = await putAdminRegistrationLambda(malformedPatchEvent)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(malformedPatchEvent)
    expect(result.statusCode).toBe(401)
    expect(mockGetEvent).not.toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  describe('an existing registration changes only through operations (KOE-1575)', () => {
    /** A copy of the registration read before a payment set it ready and confirmed. */
    const staleCopy = { ...JSON.parse(event.body ?? ''), confirmed: false, state: 'creating' }

    it.each([
      [
        'a full save with its id',
        'POST',
        staleCopy,
        'Bad request: an existing registration is changed only with patch operations',
      ],
      ['a PATCH without operations', 'PATCH', staleCopy, 'Bad request: PATCH requires patch operations'],
      [
        'a PATCH without operations or an id',
        'PATCH',
        { notes: 'patched' },
        'Bad request: PATCH requires patch operations',
      ],
    ])('refuses %s before reading or writing anything', async (_name, httpMethod, body, message) => {
      const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(body), httpMethod })

      expect(result.statusCode).toBe(400)
      expect(JSON.parse(result.body)).toEqual({ message })
      expect(mockGetEvent).not.toHaveBeenCalled()
      expect(mockGetRegistration).not.toHaveBeenCalled()
      expect(mockWriteRegistration).not.toHaveBeenCalled()
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  it('rejects users outside the event organizer before reading or writing registration data', async () => {
    mockAuthorizeWithMemberOf.mockResolvedValueOnce({
      memberOf: ['org-1'],
      user: { admin: false, id: 'user123', name: 'Test User' },
    })
    mockGetEvent.mockResolvedValueOnce({ cost: 40, organizer: { id: 'org-2' } })

    const result = await putAdminRegistrationLambda(notesEdit)

    expect(result.statusCode).toBe(403)
    expect(mockGetEvent).toHaveBeenCalledWith('event123')
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('allows admins to modify registrations for any organizer', async () => {
    mockAuthorizeWithMemberOf.mockResolvedValueOnce({
      memberOf: [],
      user: { admin: true, id: 'admin1', name: 'Admin User' },
    })
    mockGetEvent.mockResolvedValueOnce({ cost: 40, organizer: { id: 'org-2' } })

    const result = await putAdminRegistrationLambda(notesEdit)

    expect(result.statusCode).toBe(200)
    expect(mockPatchRegistration).toHaveBeenCalled()
  })

  it('creates a new registration when id is not provided', async () => {
    mockGetReadyRegistrationsByEventId.mockResolvedValueOnce([])
    const newEvent = {
      ...event,
      body: JSON.stringify({
        class: 'ALO',
        dates: [],
        dog: {
          breedCode: '111',
          regNo: 'FI12345/20',
        },
        eventId: 'event123',
        handler: {
          email: ' Handler@Example.com ',
        },
        language: 'fi',
        owner: {
          email: ' Owner@Example.com ',
        },
        ownerHandles: false,
        ownerPays: false,
        payer: {
          email: ' Payer@Example.com ',
        },
        qualifyingResults: [],
        reserve: 'ANY',
      }),
    }

    const result = await putAdminRegistrationLambda(newEvent)

    // Verify registration was saved with new ID and state 'ready'
    expect(mockWriteRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: expect.any(String),
        createdBy: 'Test User',
        eventId: 'event123',
        handler: expect.objectContaining({ email: 'handler@example.com' }),
        id: expect.any(String), // nanoid generated
        modifiedAt: expect.any(String),
        modifiedBy: 'Test User',
        owner: expect.objectContaining({ email: 'owner@example.com' }),
        payer: expect.objectContaining({ email: 'payer@example.com' }),
        state: 'ready',
      })
    )
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      'event123',
      [expect.objectContaining({ eventId: 'event123', state: 'ready' })],
      'org-1'
    )
    expect(mockFixRegistrationGroups).toHaveBeenCalledTimes(1)
    // The secretary's entry is named by its key in the trail (KOE-1442).
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        messageKey: 'audit.messages.registrationAdded',
        user: 'Test User',
      })
    )

    expect(result.statusCode).toBe(200)
  })

  // KOE-1587: a day is sent as a key; an instant is refused in every day field, never saved as it came.
  it.each([
    ["the entry's day", { dates: [{ date: '2025-12-12T22:00:00.000Z', time: 'ap' }] }],
    ["the dog's birth date", { dog: { ...newRegistrationBody.dog, dob: '2019-12-31T22:00:00.000Z' } }],
    ["the group's day", { group: { date: '2025-12-12T22:00:00.000Z', key: '2025-12-13-ap', number: 1, time: 'ap' } }],
  ])('refuses %s sent as an instant', async (_name, days) => {
    const result = await putAdminRegistrationLambda({
      ...event,
      body: JSON.stringify({ ...newRegistrationBody, ...days }),
    })

    expect(result.statusCode).toBe(400)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it("names a start's group by its day and time, whatever key came with it (KOE-1541)", async () => {
    const group = { date: '2025-12-13', key: '2025-12-12-ap', number: 1, time: 'ap' }

    const result = await putAdminRegistrationLambda({
      ...event,
      body: JSON.stringify({ ...newRegistrationBody, group }),
    })

    expect(result.statusCode).toBe(200)
    expect(mockWriteRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ group: { ...group, key: '2025-12-13-ap' } })
    )
  })

  it('rejects a concurrent create that wins after the initial duplicate check', async () => {
    const request = JSON.parse(event.body ?? '')
    delete request.id
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      ...request,
      creationIdempotencyKey: 'other-create-key',
      id: 'other-registration',
      state: 'ready',
    })

    const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

    expect(result.statusCode).toBe(409)
    expect(mockLockRegistrationPayments).toHaveBeenCalledWith('event123')
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockfindExistingRegistrationToEventForDog).toHaveBeenNthCalledWith(
      2,
      'event123',
      request.dog.regNo,
      request.creationIdempotencyKey,
      true
    )
  })

  it('does not adopt a concurrent keyless registration', async () => {
    const request = JSON.parse(event.body ?? '')
    delete request.id
    delete request.creationIdempotencyKey
    const winner = { ...request, id: 'unrelated-registration', state: 'ready' }
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)

    const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

    expect(result.statusCode).toBe(409)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('resumes a same-key create that wins while waiting for the lock', async () => {
    const request = JSON.parse(event.body ?? '')
    delete request.id
    request.creationIdempotencyKey = 'same-key'
    const winner = { ...request, id: 'winning-registration', state: 'ready' }
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

    expect(result.statusCode).toBe(200)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('rejects a new registration with suppressed email address', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(
      new LambdaError(
        409,
        JSON.stringify({
          email: 'owner@example.com',
          error: 'emailSuppressed',
          reason: 'smtp; 550 user unknown',
        })
      )
    )
    const newEvent = {
      ...event,
      body: JSON.stringify({
        class: 'ALO',
        dates: [],
        dog: {
          breedCode: '111',
          regNo: 'FI12345/20',
        },
        eventId: 'event123',
        handler: {
          email: 'handler@example.com',
        },
        language: 'fi',
        owner: {
          email: 'owner@example.com',
        },
        qualifyingResults: [],
        reserve: 'ANY',
      }),
    }

    const result = await putAdminRegistrationLambda(newEvent)

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual({
      email: 'owner@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    // A rejected request is the request's fault and logs at info, not as an error of ours (KOE-1342).
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('rejects an updated registration with suppressed email address', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(
      new LambdaError(
        409,
        JSON.stringify({
          email: 'handler@example.com',
          error: 'emailSuppressed',
          reason: 'smtp; 550 user unknown',
        })
      )
    )
    const updateEvent = edit([
      { path: ['handler', 'email'], type: 'CHANGE', value: ' Handler@Example.com ' },
      notesOperation,
    ])

    const result = await putAdminRegistrationLambda(updateEvent)

    expect(mockAssertRegistrationEmailsNotSuppressed).toHaveBeenCalledWith(
      expect.objectContaining({
        handler: expect.objectContaining({ email: 'handler@example.com' }),
        notes: 'updated notes',
      }),
      expect.objectContaining({ id: 'reg456' })
    )
    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual({
      email: 'handler@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    // A rejected request is the request's fault and logs at info, not as an error of ours (KOE-1342).
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('updates an existing registration', async () => {
    const result = await putAdminRegistrationLambda(notesEdit)

    // Verify existing registration was retrieved
    expect(mockGetRegistration).toHaveBeenCalledWith('event123', 'reg456')

    // Verify existing registration was patched with the operations applied.
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      'event123',
      'reg456',
      expect.objectContaining({ eventId: 'event123', id: 'reg456', state: 'draft' }),
      expect.objectContaining({
        class: 'ALO',
        eventId: 'event123',
        handler: {
          email: 'handler@example.com',
        },
        id: 'reg456',
        language: 'fi',
        modifiedAt: expect.any(String),
        modifiedBy: 'Test User',
        notes: 'updated notes',
        owner: {
          email: 'owner@example.com',
        },
        state: 'draft', // Preserved from existing
      })
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      'event123',
      [expect.objectContaining({ eventId: 'event123', id: 'reg456', modifiedBy: 'Test User' })],
      'org-1'
    )
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      'event123',
      expect.not.arrayContaining([expect.objectContaining({ dog: expect.anything() })]),
      'org-1'
    )
    // The entrant's open page hears the secretary's edit too (KOE-1553).
    expect(mockPublishParticipantRegistrationPatches).toHaveBeenCalledWith('event123', ['reg456'], expect.any(Function))

    expect(result.statusCode).toBe(200)
  })

  it('does not allow an update to replace the creation idempotency key', async () => {
    mockGetRegistration.mockResolvedValueOnce({
      creationIdempotencyKey: 'stored-create-key',
      eventId: 'event123',
      id: 'reg456',
      state: 'draft',
    })

    const result = await putAdminRegistrationLambda(
      edit([{ path: ['creationIdempotencyKey'], type: 'CHANGE', value: 'attacker-controlled-key' }])
    )

    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body).message).toContain('protected registration field: creationIdempotencyKey')
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  describe('what only the results endpoints write (KOE-1140)', () => {
    const storedResult = { result: 'ALO1', updatedAt: '2026-09-26T09:00:00.000Z', updatedBy: 'Sihteeri' }
    const storedKc = { at: '2026-09-26T10:00:00.000Z', by: 'Sihteeri', payloadHash: 'h', status: 'sent' as const }
    const stored = {
      class: 'ALO',
      dates: [],
      dog: { breedCode: '111', regNo: 'FI12345/20' },
      eventId: 'event123',
      eventResult: storedResult,
      handler: { email: 'handler@example.com' },
      id: 'reg456',
      kcResult: storedKc,
      language: 'fi',
      owner: { email: 'owner@example.com' },
      qualifyingResults: [],
      reserve: 'ANY',
      state: 'draft',
    }

    /** A well-formed operations request: only the field it names decides whether it is accepted. */
    const operation = (field: string, value: unknown) =>
      putAdminRegistrationLambda(edit([{ path: [field], type: 'CHANGE', value }]))

    it('accepts the same operation on a field a registration form may change', async () => {
      mockGetRegistration.mockResolvedValueOnce(stored)

      const result = await operation('class', 'AVO')

      expect(result.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        'event123',
        'reg456',
        expect.anything(),
        expect.objectContaining({ class: 'AVO', eventResult: storedResult, kcResult: storedKc })
      )
    })
  })

  describe('what only the payment and refund transactions write (KOE-1531)', () => {
    const storedMoney = {
      openPayments: ['tx-open'],
      paidAmount: 50,
      paidAt: '2026-10-19T09:00:00.000Z',
      paymentStatus: 'SUCCESS' as const,
      refundAmount: 10,
      refundAt: '2026-10-19T10:00:00.000Z',
      refundHandlingCost: 2.5,
      refundStatus: 'SUCCESS' as const,
    }
    /** The copy a secretary loaded before the payment and the refund were applied. */
    const staleMoney = {
      openRefunds: ['tx-stale'],
      paidAmount: 0,
      paymentCreationAt: '2026-10-18T11:00:00.000Z',
      paymentStatus: 'PENDING',
      refundAmount: 0,
    }

    it('starts a new registration without the money its body carries', async () => {
      const result = await putAdminRegistrationLambda({
        ...event,
        body: JSON.stringify({ ...newRegistrationBody, ...storedMoney, ...staleMoney }),
      })

      expect(result.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledTimes(1)
      for (const field of REGISTRATION_MONEY_FIELDS) {
        expect(mockWriteRegistration).toHaveBeenCalledWith(expect.not.objectContaining({ [field]: expect.anything() }))
      }
    })
  })

  // Results (KOE-1140), money (KOE-1531) and the row's own bookkeeping are other writers' to move,
  // and an operation on one of them is refused: nothing is applied or stored (KOE-1574).
  it.each(ADMIN_PROTECTED_REGISTRATION_FIELDS)('refuses an operation on %s and names it', async (field) => {
    const result = await putAdminRegistrationLambda(edit([{ path: [field], type: 'CHANGE', value: 0 }]))

    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body).message).toContain(`protected registration field: ${field}`)
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('publishes the change an operation made to a nested field', async () => {
    const result = await putAdminRegistrationLambda(
      edit([{ path: ['dog', 'name'], type: 'CREATE', value: 'Patched dog name' }, notesOperation])
    )

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      'event123',
      'reg456',
      expect.objectContaining({ dog: { breedCode: '111', regNo: 'FI12345/20' }, eventId: 'event123', id: 'reg456' }),
      expect.objectContaining({
        dog: { breedCode: '111', name: 'Patched dog name', regNo: 'FI12345/20' },
        notes: 'updated notes',
      })
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      'event123',
      [
        expect.objectContaining({
          dog: { name: 'Patched dog name' },
          id: 'reg456',
          notes: 'updated notes',
        }),
      ],
      'org-1'
    )
    expect(result.statusCode).toBe(200)
  })

  describe('answers with the fields only the secretary sees (KOE-1515)', () => {
    it('on an update', async () => {
      mockGetRegistration.mockResolvedValueOnce({
        ...JSON.parse(event.body ?? ''),
        state: 'ready',
        ...secretaryOnlyFields,
      })

      const result = await putAdminRegistrationLambda(notesEdit)

      expect(result.statusCode).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject(secretaryOnlyFields)
    })

    it('on a new registration', async () => {
      mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
        registration: { eventId: 'event123', id: 'reg456', state: 'ready', ...secretaryOnlyFields },
        release: async () => undefined,
        token: 'test-token',
      })
      const request = JSON.parse(event.body ?? '')
      delete request.id

      const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

      expect(result.statusCode).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject(secretaryOnlyFields)
    })

    it('on a repeated create that finds the stored registration first', async () => {
      const request = JSON.parse(event.body ?? '')
      delete request.id
      request.creationIdempotencyKey = 'same-key'
      const winner = { ...request, ...secretaryOnlyFields, id: 'winning-registration', state: 'ready' }
      mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(winner)
      mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

      const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

      expect(result.statusCode).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject({ id: 'winning-registration', ...secretaryOnlyFields })
    })
  })

  it('clears email delivery status from response after sending update email', async () => {
    mockGetRegistration.mockResolvedValueOnce({
      ...JSON.parse(event.body ?? ''),
      emailDeliveryStatus: {
        at: '2026-05-27T10:00:00.000Z',
        email: 'handler@example.com',
        status: 'bounce',
      },
      state: 'draft',
    })

    const result = await putAdminRegistrationLambda(notesEdit)

    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).not.toHaveProperty('emailDeliveryStatus')
  })

  /** The creation's follow-up phases are this request's to finish, on the registration as stored. */
  const claimStoredRegistration = (stored: Partial<JsonRegistration>) =>
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: { ...newRegistrationBody, state: 'ready', ...stored },
      release: async () => undefined,
      token: 'test-token',
    })

  const expectEmailLinkingTo = (address: string, id: string) =>
    expect(mockSendTemplatedMail).toHaveBeenCalledWith(
      'registration',
      'fi',
      CONFIG.emailFrom,
      ['handler@example.com', 'owner@example.com'],
      expect.objectContaining({
        link: expect.stringMatching(`^${address}/r/event123/${id}/access/`),
        paymentLink: expect.stringMatching(`^${address}/p/event123/${id}/access/`),
      }),
      expect.any(Array)
    )

  it.each([
    [
      'the configured frontend address when the request origin differs',
      stageName,
      'https://other.example',
      CONFIG.frontendURL,
    ],
    ['the local frontend in the dev stage', 'dev', 'http://localhost:3000', 'http://localhost:3000'],
  ])('links to %s', async (_address, stage, origin, address) => {
    CONFIG.stageName = stage
    const headers = { origin }
    claimStoredRegistration({ id: 'new-reg' })

    const edited = await putAdminRegistrationLambda({ ...notesEdit, headers })
    const created = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(newRegistrationBody), headers })

    expect(edited.statusCode).toBe(200)
    expect(created.statusCode).toBe(200)
    expect(mockSendTemplatedMail).toHaveBeenCalledTimes(2)
    expectEmailLinkingTo(address, 'reg456')
    expectEmailLinkingTo(address, 'new-reg')
  })

  it('links to the configured frontend address when a retry finishes a creation that failed before its email', async () => {
    const request = { ...newRegistrationBody, creationIdempotencyKey: 'same-key' }
    const stored = { ...request, id: 'stored-reg', newRegistrationAuditAt: '2024-01-01T00:00:00.000Z', state: 'ready' }
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(stored)
    claimStoredRegistration(stored)

    const result = await putAdminRegistrationLambda({
      ...event,
      body: JSON.stringify(request),
      headers: { origin: 'https://other.example' },
    })

    expect(result.statusCode).toBe(200)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockSendTemplatedMail).toHaveBeenCalledTimes(1)
    expectEmailLinkingTo(CONFIG.frontendURL, 'stored-reg')
  })

  it('does not send email if handler or owner email is missing', async () => {
    const eventWithoutEmail = edit([{ path: ['handler', 'email'], type: 'REMOVE' }])

    const result = await putAdminRegistrationLambda(eventWithoutEmail)

    // Verify email was not sent
    expect(mockSendTemplatedMail).not.toHaveBeenCalled()

    // Verify registration was still patched.
    expect(mockPatchRegistration).toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(result.statusCode).toBe(200)
  })

  it('clears email delivery status when email changes even if email is not sent', async () => {
    mockGetRegistration.mockResolvedValueOnce({
      ...JSON.parse(event.body ?? ''),
      emailDeliveryStatus: {
        at: '2026-05-27T10:00:00.000Z',
        email: 'handler@example.com',
        status: 'bounce',
      },
      state: 'draft',
    })
    const eventWithoutHandlerEmail = edit([{ path: ['handler', 'email'], type: 'REMOVE' }])

    const result = await putAdminRegistrationLambda(eventWithoutHandlerEmail)

    expect(mockSendTemplatedMail).not.toHaveBeenCalled()
    expect(result.statusCode).toBe(200)
    expect(JSON.parse(result.body)).not.toHaveProperty('emailDeliveryStatus')
  })

  it('handles missing dog regNo gracefully', async () => {
    const eventWithoutRegNo = {
      ...event,
      body: JSON.stringify({
        class: 'ALO',
        dates: [],
        dog: {
          breedCode: '111',
        }, // No regNo
        eventId: 'event123',
        handler: {
          email: 'handler@example.com',
        },
        language: 'fi',
        owner: {
          email: 'owner@example.com',
        },
        qualifyingResults: [],
        reserve: 'ANY',
      }),
    }

    const result = await putAdminRegistrationLambda(eventWithoutRegNo)

    // Should still work, just won't check for existing registrations
    expect(result.statusCode).toBe(200)
  })

  it('should return 409 if dog is already registered to the event', async () => {
    const newEventWithExistingDog = {
      ...event,
      body: JSON.stringify({
        class: 'ALO',
        dates: [],
        dog: {
          breedCode: '111',
          regNo: 'FI12345/20',
        },
        eventId: 'event123',
        handler: {
          email: 'handler@example.com',
        },
        language: 'fi',
        owner: {
          email: 'owner@example.com',
        },
        qualifyingResults: [],
        reserve: 'ANY',
        // No id - this triggers the new registration path
      }),
    }

    // Mock that the dog is already registered
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      agreeToTerms: true,
      breeder: { name: 'Test Breeder' },
      class: 'ALO',
      createdAt: '2024-01-01T00:00:00.000Z',
      createdBy: 'test',
      dates: [],
      dog: {
        breedCode: '111',
        regNo: 'FI12345/20',
      },
      eventId: 'event123',
      eventType: 'test',
      handler: {
        email: 'existing@example.com',
        membership: false,
        name: '',
      },
      id: 'existing-reg-id',
      language: 'fi',
      modifiedAt: '2024-01-01T00:00:00.000Z',
      modifiedBy: 'test',
      notes: '',
      owner: {
        email: 'existing@example.com',
        membership: false,
        name: '',
      },
      qualifyingResults: [],
      reserve: 'ANY',
      state: 'ready',
    })

    const result = await putAdminRegistrationLambda(newEventWithExistingDog)

    expect(result.statusCode).toBe(409)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('returns 400 for patch operations without eventId and id', async () => {
    const result = await putAdminRegistrationLambda({
      ...event,
      body: JSON.stringify({ eventId: '', id: '', operations: [notesOperation] }),
      httpMethod: 'PATCH',
    })

    expect(result.statusCode).toBe(400)
    expect(JSON.parse(result.body)).toEqual({ message: 'Bad request: PATCH requires eventId and id' })
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('applies dates and qualifying result patch operations as arrays', async () => {
    const result = await putAdminRegistrationLambda({
      ...event,
      body: JSON.stringify({
        eventId: 'event123',
        id: 'reg456',
        operations: [
          { path: ['dates', 0], type: 'CREATE', value: { date: '2026-08-16', time: 'ap' } },
          {
            path: ['qualifyingResults', 0],
            type: 'CREATE',
            value: { date: '2026-08-01', official: true, result: 'ALO1' },
          },
        ],
      }),
      httpMethod: 'PATCH',
    })

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      'event123',
      'reg456',
      expect.objectContaining({ dates: [], qualifyingResults: [] }),
      expect.objectContaining({
        dates: [{ date: '2026-08-16', time: 'ap' }],
        qualifyingResults: [{ date: '2026-08-01', official: true, result: 'ALO1' }],
      })
    )
    expect(Array.isArray(mockPatchRegistration.mock.calls[0]?.[3].dates)).toBe(true)
    expect(Array.isArray(mockPatchRegistration.mock.calls[0]?.[3].qualifyingResults)).toBe(true)
    expect(result.statusCode).toBe(200)
  })

  it.each([{ dates: {} }, { dog: { results: {} } }, { optionalCosts: {} }, { qualifyingResults: {} }, { results: {} }])(
    'rejects a new registration with object-shaped array fields: %p',
    async (fields) => {
      const result = await putAdminRegistrationLambda({
        ...event,
        body: JSON.stringify({ ...newRegistrationBody, ...fields }),
      })

      expect(result.statusCode).toBe(400)
      expect(JSON.parse(result.body)).toEqual({ message: 'Bad request: registration array fields must be arrays' })
      expect(mockGetEvent).not.toHaveBeenCalled()
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    }
  )

  it('rejects an operation that changes an array field into an object', async () => {
    const result = await putAdminRegistrationLambda(edit([{ path: ['dates'], type: 'CHANGE', value: {} }]))

    expect(result.statusCode).toBe(400)
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('rejects an update based on stale modification data', async () => {
    mockGetRegistration.mockResolvedValueOnce({
      ...JSON.parse(event.body ?? ''),
      modifiedAt: '2025-03-22T09:00:00.000Z',
    })

    const result = await putAdminRegistrationLambda(edit([notesOperation], '2025-03-22T08:00:00.000Z'))

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual({
      error: 'staleData',
      message: 'Registration has been modified since it was loaded',
    })
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('should return 409 with cancelled flag when dog is already registered with cancelled registration', async () => {
    const newEventWithCancelledDog = {
      ...event,
      body: JSON.stringify({
        class: 'ALO',
        dates: [],
        dog: {
          breedCode: '111',
          regNo: 'FI12345/20',
        },
        eventId: 'event123',
        handler: {
          email: 'handler@example.com',
        },
        language: 'fi',
        owner: {
          email: 'owner@example.com',
        },
        qualifyingResults: [],
        reserve: 'ANY',
      }),
    }

    // Mock that the dog is already registered but cancelled
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      agreeToTerms: true,
      breeder: { name: 'Test Breeder' },
      cancelled: true, // This registration is cancelled
      class: 'ALO',
      createdAt: '2024-01-01T00:00:00.000Z',
      createdBy: 'test',
      dates: [],
      dog: { breedCode: '111', regNo: 'FI12345/20' },
      eventId: 'event123',
      eventType: 'test',
      handler: { email: 'existing@example.com', membership: false, name: '' },
      id: 'existing-reg-id',
      language: 'fi',
      modifiedAt: '2024-01-01T00:00:00.000Z',
      modifiedBy: 'test',
      notes: '',
      owner: { email: 'existing@example.com', membership: false, name: '' },
      qualifyingResults: [],
      reserve: 'ANY',
      state: 'ready',
    })

    const result = await putAdminRegistrationLambda(newEventWithCancelledDog)

    expect(result.statusCode).toBe(409)
    expect(JSON.parse(result.body)).toEqual({
      cancelled: true,
      message: 'Conflict: Dog already registered to this event',
    })
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('returns a concurrent idempotent retry while the original request holds the workflow lease', async () => {
    const request = JSON.parse(event.body ?? '')
    delete request.id
    request.creationIdempotencyKey = 'secret-create-key'
    const existingRegistration = {
      ...request,
      agreeToTerms: true,
      createdAt: '2024-01-01T00:00:00.000Z',
      createdBy: 'Test User',
      creationIdempotencyKey: 'secret-create-key',
      id: 'existing-reg-id',
      modifiedAt: '2024-01-01T00:00:00.000Z',
      modifiedBy: 'Test User',
      state: 'ready',
    } as JsonRegistration
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(existingRegistration)
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const result = await putAdminRegistrationLambda({ ...event, body: JSON.stringify(request) })

    expect(result.statusCode).toBe(200)
    expect(mockMarkNewRegistrationPhase).not.toHaveBeenCalled()
  })

  it('does not send email if owner email is missing', async () => {
    const eventWithoutOwnerEmail = edit([{ path: ['owner', 'email'], type: 'REMOVE' }])

    const result = await putAdminRegistrationLambda(eventWithoutOwnerEmail)

    // Verify email was not sent
    expect(mockSendTemplatedMail).not.toHaveBeenCalled()

    // Verify registration was still patched.
    expect(mockPatchRegistration).toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(result.statusCode).toBe(200)
  })

  // The secretary types a chip by the same rule as the registrant (KOE-1650); the one Kennelliitto
  // gave the dog, and the one a stored entry already holds, pass as they are.
  describe('microchip (KOE-1650)', () => {
    const create = (rfid?: string) => ({
      ...event,
      body: JSON.stringify({ ...newRegistrationBody, dog: { ...newRegistrationBody.dog, rfid } }),
    })

    it('refuses a new registration whose typed chip is not 15 digits', async () => {
      const result = await putAdminRegistrationLambda(create('623372020'))

      expect(result.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // The form strips them as they are typed; the server normalizes nothing.
    it('refuses a typed chip with spaces and invisible characters in it', async () => {
      const result = await putAdminRegistrationLambda(create('985 120\t012\u00a0345\u200b678'))

      expect(result.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('refuses a chip that is not a string, which no body schema stops here', async () => {
      const result = await putAdminRegistrationLambda({
        ...event,
        body: JSON.stringify({ ...newRegistrationBody, dog: { ...newRegistrationBody.dog, rfid: 985120012345678 } }),
      })

      expect(result.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed chip of 15 digits', async () => {
      const result = await putAdminRegistrationLambda(create('985120012345678'))

      expect(result.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ rfid: '985120012345678' }) })
      )
    })

    it('lets the chip Kennelliitto gave the dog through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: 'FI12345/20', rfid: 'FIN12345' })

      const result = await putAdminRegistrationLambda(create('FIN12345'))

      expect(result.statusCode).toBe(200)
    })

    it('refuses a typed bad chip that is not the one Kennelliitto gave the dog', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: 'FI12345/20', rfid: 'FIN12345' })

      const result = await putAdminRegistrationLambda(create('623372020'))

      expect(result.statusCode).toBe(400)
      expect(mockReadDog).toHaveBeenCalledWith('FI12345/20')
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // Whether a chip is there at all is the form's to ask; the server judges only one it is given.
    it.each([
      ['an empty chip', ''],
      ['no chip', undefined],
    ])('stores a new registration with %s', async (_case, rfid) => {
      const result = await putAdminRegistrationLambda(create(rfid))

      expect(result.statusCode).toBe(200)
      expect(mockReadDog).not.toHaveBeenCalled()
    })

    it('refuses an edit that types a bad chip', async () => {
      const result = await putAdminRegistrationLambda(
        edit([{ path: ['dog', 'rfid'], type: 'CREATE', value: '623372020' }])
      )

      expect(result.statusCode).toBe(400)
      expect(result.body).toContain('dog.rfid must be 15 digits')
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    // The issue's case: a dog entered by hand, its chip a registration number's digits, found by the
    // results send once the trial was over. The secretary's fix is taken then too.
    it('takes the fix of a bad chip on a trial that is over', async () => {
      mockGetEvent.mockResolvedValueOnce({
        classes: [{ class: 'ALO', date: '2024-01-01', state: 'ended' }],
        cost: 40,
        endDate: '2024-01-01',
        organizer: { id: 'org-1' },
        startDate: '2024-01-01',
        state: 'completed',
      })
      mockGetRegistration.mockResolvedValueOnce({
        ...JSON.parse(event.body ?? ''),
        dog: { breedCode: '111', regNo: 'SE62337/2020', rfid: '623372020' },
        state: 'ready',
      })

      const result = await putAdminRegistrationLambda(
        edit([{ path: ['dog', 'rfid'], type: 'CHANGE', value: '985120012345678' }])
      )

      expect(result.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        'event123',
        'reg456',
        expect.anything(),
        expect.objectContaining({ dog: expect.objectContaining({ rfid: '985120012345678' }) })
      )
    })

    it('lets an edit through that leaves a stored bad chip as it is', async () => {
      mockGetRegistration.mockResolvedValueOnce({
        ...JSON.parse(event.body ?? ''),
        dog: { breedCode: '111', regNo: 'FI12345/20', rfid: '623372020' },
        state: 'draft',
      })

      const result = await putAdminRegistrationLambda(notesEdit)

      expect(result.statusCode).toBe(200)
    })
  })

  // The secretary types a dog's number by the same rule as the registrant (KOE-1651); the one
  // Kennelliitto gave the dog, and the one a stored entry already holds, pass as they are.
  describe('registration number (KOE-1651)', () => {
    const create = (regNo?: unknown) => ({
      ...event,
      body: JSON.stringify({ ...newRegistrationBody, dog: { ...newRegistrationBody.dog, regNo } }),
    })

    it.each([
      ['a space inside a Danish number', 'DK 21568/2021'],
      ['an Estonian number without its hyphen', 'EST48412/20'],
      ['a dot inside a number of no known form', 'XX.12345/20'],
    ])('refuses a new registration whose typed number has %s', async (_case, regNo) => {
      const result = await putAdminRegistrationLambda(create(regNo))

      expect(result.statusCode).toBe(400)
      expect(result.body).toContain("dog.regNo is not in its registry's form")
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('refuses a number that is not a string, which no body schema stops here', async () => {
      const result = await putAdminRegistrationLambda(create(2156820))

      expect(result.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed number in its registry form', async () => {
      const result = await putAdminRegistrationLambda(create('LSVK LR 1234/19'))

      expect(result.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ regNo: 'LSVK LR 1234/19' }) })
      )
    })

    it('lets the number Kennelliitto knows the dog by through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: 'DK 21568/2021' })

      const result = await putAdminRegistrationLambda(create('DK 21568/2021'))

      expect(result.statusCode).toBe(200)
      expect(mockReadDog).toHaveBeenCalledWith('DK 21568/2021')
    })

    it('refuses an edit that types a number outside its registry form', async () => {
      const result = await putAdminRegistrationLambda(
        edit([{ path: ['dog', 'regNo'], type: 'CHANGE', value: 'SE 12345/2024' }])
      )

      expect(result.statusCode).toBe(400)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    // Sending writes no `modifiedAt`, so a dialog opened before a send passes the stale check (KOE-1674).
    describe('once Kennelliitto may hold a result', () => {
      const stored = (kcResult: unknown) => ({
        ...JSON.parse(event.body ?? ''),
        dog: { breedCode: '111', regNo: 'EST-03101/26' },
        kcResult,
        state: 'draft',
      })
      const by = { at: '2026-11-04T10:00:00.000Z', by: 'Sihteeri' }
      const newNumber = edit([{ path: ['dog', 'regNo'], type: 'CHANGE', value: 'EST-03101/25' }])

      it.each([
        ['an accepted send', { ...by, payloadHash: 'h', regNo: 'EST-03101/26', status: 'sent' }, 'EST-03101/25'],
        ['a send with no answer', { ...by, status: 'failed' }, 'EST-03101/25'],
        ['an emptied number', { ...by, payloadHash: 'h', status: 'sent' }, ''],
      ])('refuses a new number after %s', async (_state, kcResult, value) => {
        mockGetRegistration.mockResolvedValueOnce(stored(kcResult))

        const result = await putAdminRegistrationLambda(edit([{ path: ['dog', 'regNo'], type: 'CHANGE', value }]))

        expect(result.statusCode).toBe(400)
        expect(result.body).toContain('dog.regNo is locked')
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      it('lets an edit through that leaves the number as it is', async () => {
        mockGetRegistration.mockResolvedValueOnce(stored({ ...by, payloadHash: 'h', status: 'sent' }))

        const result = await putAdminRegistrationLambda(notesEdit)

        expect(result.statusCode).toBe(200)
      })

      it('lets a correction through after a refusal, which holds nothing', async () => {
        mockGetRegistration.mockResolvedValueOnce(stored({ ...by, errors: ['Ei löydy'], status: 'failed' }))

        const result = await putAdminRegistrationLambda(newNumber)

        expect(result.statusCode).toBe(200)
      })
    })

    it('lets an edit through that leaves a stored spaced number as it is', async () => {
      mockGetRegistration.mockResolvedValueOnce({
        ...JSON.parse(event.body ?? ''),
        dog: { breedCode: '111', regNo: 'DK 21568/2021' },
        state: 'draft',
      })

      const result = await putAdminRegistrationLambda(notesEdit)

      expect(result.statusCode).toBe(200)
      expect(mockReadDog).not.toHaveBeenCalledWith('DK 21568/2021')
    })
  })

  describe('the stored results of the dogs an edit moves (KOE-1705)', () => {
    const stored = (overrides: Partial<JsonRegistration> = {}): JsonRegistration => ({
      ...JSON.parse(event.body ?? ''),
      ...scoredDog(),
      ...overrides,
    })
    const save = (dog: JsonRegistration, operations: PatchOperation[], others: JsonRegistration[] = []) => {
      mockGetRegistration.mockResolvedValueOnce(dog)
      mockGetReadyRegistrationsByEventId.mockResolvedValue([dog, ...others])
      return putAdminRegistrationLambda({
        ...event,
        body: JSON.stringify({ eventId: dog.eventId, id: dog.id, operations }),
        httpMethod: 'PATCH',
      })
    }
    const toClass = (value: string): PatchOperation[] => [{ path: ['class'], type: 'CHANGE', value }]

    beforeEach(() => mockGetEvent.mockResolvedValue(scoredTrial()))

    it('refuses a class whose round would lose scores, and writes nothing', async () => {
      const result = await save(stored(), toClass('AVO'))

      expect(result.statusCode).toBe(409)
      expect(JSON.parse(result.body)).toEqual(refusedMove)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it('works the result out in the new class, written before the class', async () => {
      const result = await save(stored(), toClass('VOI'))

      expect(result.statusCode).toBe(200)
      const written = expect.objectContaining({ points: 48, result: 'VOI1' })
      expect(mockWriteEventResult).toHaveBeenCalledWith('scored-trial', 'dog-a', written, SCORED_AT)
      const [resultWrite] = mockWriteEventResult.mock.invocationCallOrder
      const [rowWrite] = mockPatchRegistration.mock.invocationCallOrder
      expect(resultWrite).toBeLessThan(rowWrite)
      expect(mockWriteAudit).toHaveBeenCalledWith(
        expect.objectContaining({ messageKey: 'audit.messages.resultRecomputedClass' })
      )
      expect(JSON.parse(result.body)).toMatchObject({ class: 'VOI', eventResult: { result: 'VOI1' } })
      expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
        'scored-trial',
        [expect.objectContaining({ class: 'VOI', eventResult: expect.objectContaining({ result: 'VOI1' }) })],
        'org-1'
      )
    })

    it("refuses a change of class while a judge's result stands, and lets it through once removed", async () => {
      const trial = scoredTrial({ eventType: 'NOME-B', rotations: undefined, stations: undefined })
      mockGetEvent.mockResolvedValue(trial)
      const eventResult = { result: 'ALO2', updatedAt: SCORED_AT, updatedBy: 'Tulossihteeri' }

      const refused = await save(stored({ eventResult, eventType: 'NOME-B' }), toClass('AVO'))

      expect(refused.statusCode).toBe(409)
      expect(JSON.parse(refused.body)).toMatchObject({
        dogs: [{ exercises: [], id: 'dog-a', result: 'ALO2' }],
        error: 'resultMoveRefused',
      })
      expect(mockPatchRegistration).not.toHaveBeenCalled()

      const { result: _removed, ...empty } = eventResult
      const saved = await save(stored({ eventResult: empty, eventType: 'NOME-B' }), toClass('AVO'))

      expect(saved.statusCode).toBe(200)
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it('refuses an edit that renumbers another dog into a round that would lose its scores', async () => {
      // Nineteen dogs ahead of it on the day: the edited one leaves, so number 20 becomes 19, which does two.
      const ahead = Array.from({ length: 18 }, (_, index) =>
        scoredDog({
          eventResult: undefined,
          group: participantGroup(SCORED_DAYS.first, index + 2),
          id: `ahead-${index}`,
        })
      )
      const scored = scoredDog({ group: participantGroup(SCORED_DAYS.first, 20), id: 'dog-t' })
      const edited = stored({ eventResult: undefined })

      const result = await save(edited, [{ path: ['cancelled'], type: 'CREATE', value: true }], [...ahead, scored])

      expect(result.statusCode).toBe(409)
      expect(JSON.parse(result.body)).toMatchObject({ dogs: [{ exercises: [3], id: 'dog-t', number: 20 }] })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    it('holds the dog to the day it is on under the lock, not to the one the edit was read on', async () => {
      // Moved to the third day and scored in its four exercises after the edit read it on the first, which has three.
      const judge = { id: 1000001, name: 'Pääty Tuomari' }
      const eventResult = {
        tasks: [1, 2, 3, 4].map((exercise) => ({
          exercise,
          judge,
          part: 0,
          points: 16,
          updatedAt: SCORED_AT,
          updatedBy: 'Tuomari',
        })),
        updatedAt: SCORED_AT,
        updatedBy: 'Tuomari',
      }
      const moved = stored({ eventResult, group: participantGroup(SCORED_DAYS.third, 1) })
      mockGetRegistration.mockResolvedValueOnce(stored())
      mockGetReadyRegistrationsByEventId.mockResolvedValue([moved])

      const result = await putAdminRegistrationLambda({
        ...event,
        body: JSON.stringify({
          eventId: moved.eventId,
          id: moved.id,
          operations: [{ path: ['notes'], type: 'CREATE', value: 'updated notes' }],
        }),
        httpMethod: 'PATCH',
      })

      expect(result.statusCode).toBe(200)
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    describe('the start number of a dog that changes class (KOE-1781)', () => {
      const drawn = (number: number, overrides: Partial<JsonRegistration> = {}) => ({
        startGroup: participantGroup(SCORED_DAYS.first, number),
        ...overrides,
      })
      const numbered = stored(drawn(7, { eventResult: undefined }))
      const released = expect.objectContaining({
        messageKey: 'audit.messages.startNumberReleased',
        messageParams: { number: 7 },
      })

      it.each<[string, Partial<JsonRegistration>[]]>([
        ['nobody has', []],
        ['only a cancelled dog has', [drawn(8, { cancelled: true, group: { key: 'cancelled', number: 1 } })]],
        ['only a dog of another day has', [{ startGroup: participantGroup(SCORED_DAYS.second, 8) }]],
        ['only the class it leaves has', [drawn(8, { class: 'ALO' })]],
      ])('is released when the new class has no number on the day: %s one', async (_case, others) => {
        const result = await save(
          numbered,
          toClass('VOI'),
          others.map((other, index) =>
            scoredDog({ class: 'VOI', eventResult: undefined, id: `other-${index}`, ...other })
          )
        )

        expect(result.statusCode).toBe(200)
        expect(mockRemoveRegistrationField).toHaveBeenCalledTimes(1)
        expect(mockRemoveRegistrationField).toHaveBeenCalledWith('scored-trial', 'dog-a', 'startGroup')
        expect(mockWriteAudit).toHaveBeenCalledWith(released)
        expect(JSON.parse(result.body)).not.toHaveProperty('startGroup')
        // The open pages delete the number on a null, and keep it on a missing key.
        expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
          'scored-trial',
          [expect.objectContaining({ class: 'VOI', id: 'dog-a', startGroup: null })],
          'org-1'
        )
        // Before the class: a save stopped between the two is finished by saving the class again.
        const [release] = mockRemoveRegistrationField.mock.invocationCallOrder
        const [rowWrite] = mockPatchRegistration.mock.invocationCallOrder
        expect(release).toBeLessThan(rowWrite)
      })

      it('goes along when the new class has numbers on the day', async () => {
        const holder = scoredDog({ class: 'VOI', eventResult: undefined, id: 'holder', ...drawn(8) })

        const result = await save(numbered, toClass('VOI'), [holder])

        expect(result.statusCode).toBe(200)
        expect(mockRemoveRegistrationField).not.toHaveBeenCalled()
        expect(mockWriteAudit).not.toHaveBeenCalledWith(released)
        expect(JSON.parse(result.body)).toMatchObject({ class: 'VOI', startGroup: { number: 7 } })
      })

      it('is gone before the result is worked out, which would lose a score under the old number', async () => {
        // ALO's numbers 10-19 do two exercises; the dog's place without a number is among those that do three.
        const result = await save(stored(drawn(15, { class: 'VOI' })), toClass('ALO'))

        expect(result.statusCode).toBe(200)
        expect(JSON.parse(result.body)).toMatchObject({ class: 'ALO', eventResult: { points: 48 } })
        expect(mockRemoveRegistrationField).toHaveBeenCalledWith('scored-trial', 'dog-a', 'startGroup')
      })
    })

    it('leaves the result of an edit that moves nothing', async () => {
      const result = await save(stored(), [{ path: ['notes'], type: 'CREATE', value: 'updated notes' }])

      expect(result.statusCode).toBe(200)
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })
  })
})
