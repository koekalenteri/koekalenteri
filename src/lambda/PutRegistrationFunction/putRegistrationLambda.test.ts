import type { Mock } from 'vitest'
import type { DayKey, JsonDog, JsonDogEvent, JsonRegistration, JsonTestResult, Registration } from '../../types'
import { addMinutes } from 'date-fns'
import { vi } from 'vitest'
import { registrationDogAged28MonthsWithNOUResult } from '../../__mockData__/dogs'
import {
  eventWithStaticDates,
  eventWithStaticDatesAnd3Classes,
  eventWithStaticDatesAndClass,
} from '../../__mockData__/events'
import {
  registrationWithStaticDates,
  registrationWithStaticDatesAndClass,
  unpaidRegistrationWithStaticDates,
} from '../../__mockData__/registrations'
import { addDays, dayEnd, dayStart, TIME_ZONE } from '../../lib/day'
import { GROUP_KEY_RESERVE } from '../../lib/registration'
import { finnishDayOf, legacyDayValue } from '../../test-utils/finnishDays'
import { CONFIG } from '../config'
import { LambdaError } from '../lib/lambda'
import { ISO8601DateTimeRE } from '../test-utils/constants'
import { constructAPIGwEvent, deletedEvent, eventNotFound, storedRegistrationJson } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockSES = {
  send: vi.fn(),
}
vi.doMock('@aws-sdk/client-ses', () => ({
  SESClient: vi.fn(function MockSESClient() {
    return mockSES
  }),
  SendTemplatedEmailCommand: vi.fn(function MockSendTemplatedEmailCommand(p) {
    return p
  }),
}))

const mockGetEvent = vi.fn()
const mockGetLiveEvent = vi.fn<(eventId: string) => Promise<JsonDogEvent>>()
const mockUpdateRegistrations = vi.fn()
const mockPublishRegistrationPatches = vi.fn()
const mockQueryUsersByEmail = vi.fn().mockResolvedValue([])
// Every audit record written, through either writer (lib/audit owns the audit table until KOE-1415).
const mockWriteAudit = vi.fn()
const mockFixRegistrationGroups = vi.fn(async (registrations: JsonRegistration[]) => registrations)
const mockReleaseGroups = vi.fn(async () => undefined)
const mockLockRegistrationGroups = vi.fn().mockResolvedValue(mockReleaseGroups)
const mockReleasePayments = vi.fn(async () => undefined)
const mockLockRegistrationPayments = vi.fn().mockResolvedValue(mockReleasePayments)
const mockGetReadyRegistrationsByEventId = vi.fn().mockResolvedValue([])
const mockRepairReadyRegistrationGroups = vi.fn().mockResolvedValue([])
const mockClaimNewRegistrationPostProcessing = vi.fn().mockResolvedValue({
  registration: registrationWithStaticDates,
  release: async () => undefined,
  token: 'test-token',
})
const mockMarkNewRegistrationPhase = vi.fn()

vi.doMock('../lib/event', () => ({
  fixRegistrationGroups: mockFixRegistrationGroups,
  getEvent: mockGetEvent,
  getLiveEvent: mockGetLiveEvent,
  lockRegistrationGroups: mockLockRegistrationGroups,
  lockRegistrationPayments: mockLockRegistrationPayments,
  repairReadyRegistrationGroups: mockRepairReadyRegistrationGroups,
  updateRegistrations: mockUpdateRegistrations,
}))

const mockPublishEventCounts = vi.fn()
const mockPublishParticipantRegistrationPatches = vi.fn()
// Nobody has the public start list open.
const mockPublishPublicStartList = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishEventCounts: mockPublishEventCounts,
  publishParticipantRegistrationPatches: mockPublishParticipantRegistrationPatches,
  publishPublicStartList: mockPublishPublicStartList,
  publishPublicStartListStrict: mockPublishPublicStartList,
  publishRegistrationPatches: mockPublishRegistrationPatches,
  publishRegistrationPatchesStrict: mockPublishRegistrationPatches,
}))

// The dog table: no dog and no official results unless a test puts a dog's there.
const mockReadOfficialResults = vi.fn<(regNo: string) => Promise<JsonTestResult[]>>().mockResolvedValue([])
const mockReadDog = vi.fn<(regNo: string) => Promise<JsonDog | undefined>>().mockResolvedValue(undefined)
vi.doMock('../lib/repositories/dogRepository', () => ({
  readDog: mockReadDog,
  readOfficialResults: mockReadOfficialResults,
}))

vi.doMock('../lib/audit', async () => ({
  ...(await vi.importActual<typeof import('../lib/audit')>('../lib/audit')),
  audit: async (item: unknown) => mockWriteAudit(item),
  auditStrict: async (item: unknown) => mockWriteAudit(item),
}))

// Outside prod mail goes to staff only; nobody is staff unless a test says so (KOE-1469).
vi.doMock('../lib/repositories/userRepository', () => ({
  queryUsersByEmail: mockQueryUsersByEmail,
}))

const mockGetRegistration = vi.fn<(eventId: string, registrationId: string) => Promise<JsonRegistration>>()
const mockWriteRegistration = vi.fn()
const mockPatchRegistration = vi.fn<
  (
    eventId: JsonRegistration['eventId'],
    id: JsonRegistration['id'],
    existing: JsonRegistration,
    next: JsonRegistration
  ) => Promise<JsonRegistration>
>(async (_eventId, _id, _existing, next) => next)
const mockAssertRegistrationEmailsNotSuppressed = vi.fn<() => Promise<void>>()
const mockfindExistingRegistrationToEventForDog = vi.fn<
  (eventId: string, regNo: string) => Promise<JsonRegistration | undefined>
>(async () => undefined)

const mockAuthorize = vi.fn<() => Promise<{ name: string } | null>>().mockResolvedValue(null)
vi.doMock('../lib/auth', () => ({
  authorize: mockAuthorize,
}))

const mockClearRegistrationEmailDeliveryStatus = vi.fn()
const mockUpdateRegistrationField = vi.fn()
vi.doMock('../lib/repositories/registrationRepository', () => ({
  claimNewRegistrationPostProcessing: mockClaimNewRegistrationPostProcessing,
  clearRegistrationEmailDeliveryStatus: mockClearRegistrationEmailDeliveryStatus,
  markNewRegistrationPhase: mockMarkNewRegistrationPhase,
  updateRegistrationField: mockUpdateRegistrationField,
  writeRegistration: mockWriteRegistration,
}))

const libRegistration = await import('../lib/registration')
const mockAuthorizeRegistrationAccess = vi.fn(() => 'test-edit-token')

vi.doMock('../lib/registration', () => ({
  ...libRegistration,
  authorizeRegistrationAccess: mockAuthorizeRegistrationAccess,
  findExistingRegistrationToEventForDog: mockfindExistingRegistrationToEventForDog,
  getReadyRegistrationsByEventId: mockGetReadyRegistrationsByEventId,
  getRegistration: mockGetRegistration,
  patchRegistration: mockPatchRegistration,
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

const { default: putRegistrationLabmda } = await import('./handler')

/** What only the secretary may see of a stored registration (KOE-1515). */
const secretaryGroup = { date: finnishDayOf(eventWithStaticDates.startDate), key: 'ap', number: 2, time: 'ap' as const }
const secretaryOnlyFields = {
  eventResult: { result: 'AVO1', updatedAt: '2026-05-27T10:00:00.000Z', updatedBy: 'Secretary' },
  group: secretaryGroup,
  internalNotes: 'call the owner',
  startGroup: { ...secretaryGroup, number: 7 },
}
const expectNoSecretaryOnlyFields = (body: unknown) => {
  Object.keys(secretaryOnlyFields).forEach((field) => {
    expect(body).not.toHaveProperty(field)
  })
}

describe('putRegistrationLabmda', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)

  // These tests are about the mail itself; outside prod it would go to staff only (KOE-1469)
  const stageName = CONFIG.stageName
  beforeAll(() => {
    vi.useFakeTimers()
    CONFIG.stageName = 'prod'
  })
  beforeEach(() => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockUpdateRegistrations.mockResolvedValue({ ...eventWithStaticDates, organizer: { id: 'org-1' } })
  })
  afterEach(() => {
    vi.clearAllMocks()
    mockAssertRegistrationEmailsNotSuppressed.mockResolvedValue(undefined)
    mockUpdateRegistrations.mockResolvedValue({ ...eventWithStaticDates, organizer: { id: 'org-1' } })
  })
  afterAll(() => {
    vi.useRealTimers()
    CONFIG.stageName = stageName
  })

  it('answers a new registration without the group it was placed in (KOE-1515)', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    // The completed registration is the stored row after the groups were reconciled.
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: { ...storedRegistrationJson(registrationWithStaticDates), ...secretaryOnlyFields },
      release: async () => undefined,
      token: 'test-token',
    })
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...registration } = registrationWithStaticDates

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registration, state: 'ready' }))

    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.id).toBe(registrationWithStaticDates.id)
    expectNoSecretaryOnlyFields(body)
    // The payment state goes with every answer, a new registration's too (KOE-1526): paid in full.
    expect(body).toMatchObject({ payment: { canPay: false, due: 0 } })
  })

  it('should do happy path for new registration', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...registration } = registrationWithStaticDates
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registration,
        handler: { ...registration.handler, email: ' Handler@Example.com ' },
        owner: { ...registration.owner, email: ' Owner@Example.com ' },
        payer: { ...registration.payer, email: ' Payer@Example.com ' },
        state: 'ready',
      })
    )

    expect(mockWriteRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        ...storedRegistrationJson(registration),
        createdAt: expect.stringMatching(ISO8601DateTimeRE),
        createdBy: 'Owner Name',
        handler: expect.objectContaining({ email: 'handler@example.com' }),
        id: expect.stringMatching(/^[A-Za-z0-9_-]{10}$/),
        modifiedAt: expect.stringMatching(ISO8601DateTimeRE),
        modifiedBy: 'Owner Name',
        owner: expect.objectContaining({ email: 'owner@example.com' }),
        payer: expect.objectContaining({ email: 'payer@example.com' }),
        updatedAt: expect.stringMatching(ISO8601DateTimeRE),
      })
    )
    expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ state: 'creating' }))
    expect(mockWriteRegistration).toHaveBeenCalledTimes(1)

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: expect.any(String),
        messageKey: 'audit.messages.registrationCreated',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(1)

    expect(mockSES.send).not.toHaveBeenCalled()
    // Pending-payment registrations are intentionally absent from the admin
    // registration collection until the payment callback makes them ready.
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockPublishRegistrationPatches).not.toHaveBeenCalled()

    expect(res.statusCode).toEqual(200)
    const responseRegistration = JSON.parse(res.body)
    expect(responseRegistration.editToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(responseRegistration.editTokenVersion).toBeUndefined()
  })

  it('audits a warning when a new registration has dates outside its class days', async () => {
    vi.setSystemTime(eventWithStaticDatesAnd3Classes.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDatesAnd3Classes)))
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...registration } = registrationWithStaticDates
    // VOI runs on the event's end date; the registration picks the start date instead
    const mismatching = {
      ...registration,
      class: 'VOI',
      dates: [{ date: eventWithStaticDatesAnd3Classes.startDate, time: 'kp' }],
      eventId: eventWithStaticDatesAnd3Classes.id,
      eventType: eventWithStaticDatesAnd3Classes.eventType,
    }
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: JSON.parse(JSON.stringify({ ...mismatching, id: 'mismatch-reg' })),
      release: async () => undefined,
      token: 'test-token',
    })

    const res = await putRegistrationLabmda(constructAPIGwEvent(mismatching))

    expect(res.statusCode).toEqual(200)
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({ messageKey: 'audit.messages.registrationCreated' })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        messageKey: 'audit.messages.registrationDaysOutsideClass',
        messageParams: { days: '10.2.2021', eventClass: 'VOI' },
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)
  })

  it('rejects an update when edit-token authorization fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))
    mockAuthorizeRegistrationAccess.mockImplementationOnce(() => {
      throw new LambdaError(404, 'not found')
    })

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        eventId: registrationWithStaticDates.eventId,
        id: registrationWithStaticDates.id,
        notes: 'x',
      })
    )

    expect(res.statusCode).toBe(404)
    // A rejected request is the request's fault and logs at info, not as an error of ours (KOE-1342).
    expect(errorSpy).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('should send email for new registration when paymentTime is confirmation', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithConfirmationPayment)))
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: { ...registrationWithStaticDates, state: 'ready' },
      release: async () => undefined,
      token: 'test-token',
    })
    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        { ...registrationWithStaticDates, id: undefined },
        { headers: { origin: 'https://attacker.example' } }
      )
    )

    expect(mockWriteRegistration).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'ready',
      })
    )

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisen vahvistus"'),
    })
    expect(mockSES.send).toHaveBeenCalledWith(
      expect.objectContaining({
        TemplateData: expect.stringContaining(`"link":"${CONFIG.frontendURL}/r/`),
      })
    )
    expect(mockSES.send).toHaveBeenCalledWith(
      expect.objectContaining({
        TemplateData: expect.stringContaining(`"paymentLink":"${CONFIG.frontendURL}/p/`),
      })
    )
    expect(mockSES.send).not.toHaveBeenCalledWith(
      expect.objectContaining({
        TemplateData: expect.stringContaining('https://attacker.example'),
      })
    )
    expect(mockSES.send).toHaveBeenCalledTimes(1)
    expect(mockFixRegistrationGroups).toHaveBeenCalledTimes(1)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithConfirmationPayment.id,
      [expect.objectContaining({ id: registrationWithStaticDates.id })],
      'org-1'
    )

    expect(res.statusCode).toEqual(200)
  })

  it('uses the local frontend for registration email links in the dev stage', async () => {
    const originalStageName = CONFIG.stageName
    CONFIG.stageName = 'dev'
    // Outside prod only staff get mail: make every recipient an admin of this environment
    mockQueryUsersByEmail.mockResolvedValue([{ admin: true }])
    mockGetLiveEvent.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithStaticDates, paymentTime: 'confirmation' }))
    )
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: { ...registrationWithStaticDates, state: 'ready' },
      release: async () => undefined,
      token: 'test-token',
    })

    try {
      await putRegistrationLabmda(
        constructAPIGwEvent(
          { ...registrationWithStaticDates, id: undefined },
          { headers: { origin: 'http://localhost:3000' } }
        )
      )

      expect(mockSES.send).toHaveBeenCalledWith(
        expect.objectContaining({
          TemplateData: expect.stringContaining('"link":"http://localhost:3000/r/'),
        })
      )
      expect(mockSES.send).toHaveBeenCalledWith(
        expect.objectContaining({
          TemplateData: expect.stringContaining('"paymentLink":"http://localhost:3000/p/'),
        })
      )
    } finally {
      CONFIG.stageName = originalStageName
      mockQueryUsersByEmail.mockReset().mockResolvedValue([])
    }
  })

  it('rejects a concurrent confirmation-time create that wins after the initial duplicate check', async () => {
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' as const }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithConfirmationPayment)))
    mockfindExistingRegistrationToEventForDog
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...storedRegistrationJson(registrationWithStaticDates), state: 'ready' })

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, creationIdempotencyKey: 'new-key', id: undefined })
    )

    expect(res.statusCode).toBe(409)
    expect(mockLockRegistrationPayments).toHaveBeenCalledWith(eventWithStaticDates.id)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockfindExistingRegistrationToEventForDog).toHaveBeenNthCalledWith(
      2,
      eventWithStaticDates.id,
      registrationWithStaticDates.dog.regNo,
      'new-key',
      true
    )
  })

  it('does not adopt a concurrent keyless registration', async () => {
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' as const }
    const request = { ...registrationWithStaticDates, creationIdempotencyKey: undefined, id: undefined }
    const winner = {
      ...JSON.parse(JSON.stringify(request)),
      creationIdempotencyKey: undefined,
      id: 'unrelated-registration',
      state: 'ready',
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithConfirmationPayment)))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)

    const res = await putRegistrationLabmda(constructAPIGwEvent(request))

    expect(res.statusCode).toBe(409)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('resumes a same-key confirmation-time create that wins while waiting for the lock', async () => {
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' as const }
    const request = { ...registrationWithStaticDates, creationIdempotencyKey: 'same-key', id: undefined }
    // The winner found under the lock may already be placed and scored; the answer leaves those out (KOE-1515).
    const winner = {
      ...JSON.parse(JSON.stringify(request)),
      ...secretaryOnlyFields,
      id: 'winning-registration',
      state: 'ready',
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithConfirmationPayment)))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const res = await putRegistrationLabmda(constructAPIGwEvent(request))

    expect(res.statusCode).toBe(200)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    const body = JSON.parse(res.body)
    expect(body.id).toBe(winner.id)
    expect(body.editToken).toBe(await libRegistration.getRegistrationEditToken(winner))
    expectNoSecretaryOnlyFields(body)
  })

  it('should reject new registration with suppressed email address', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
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

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined, state: 'ready' })
    )

    expect(mockAssertRegistrationEmailsNotSuppressed).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({ email: 'owner@example.com' }),
      }),
      undefined
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(res.statusCode).toEqual(409)
    expect(JSON.parse(res.body)).toEqual({
      email: 'owner@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
    // A rejected request is the request's fault and logs at info, not as an error of ours (KOE-1342).
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('should reject updated registration with suppressed email address', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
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

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        handler: { ...registrationWithStaticDates.handler, email: ' Handler@Example.com ' },
        notes: 'updated notes',
      })
    )

    expect(mockAssertRegistrationEmailsNotSuppressed).toHaveBeenCalledWith(
      expect.objectContaining({
        handler: expect.objectContaining({ email: 'handler@example.com' }),
        notes: 'updated notes',
      }),
      existingJson
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(res.statusCode).toEqual(409)
    expect(JSON.parse(res.body)).toEqual({
      email: 'handler@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
    // A rejected request is the request's fault and logs at info, not as an error of ours (KOE-1342).
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('answers a save without the result, the notes or the groups (KOE-1515)', async () => {
    const existingJson = { ...storedRegistrationJson(registrationWithStaticDates), ...secretaryOnlyFields }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        notes: 'updated notes',
      })
    )

    expect(res.statusCode).toEqual(200)
    const body = JSON.parse(res.body)
    expect(body.notes).toEqual('updated notes')
    expectNoSecretaryOnlyFields(body)
  })

  // The group stays out of the answer, so what is owed goes with it (KOE-1526).
  it.each([
    ['nothing while it is a reserve', { key: 'reserve', number: 1 }, 0],
    ['the fee again once it has a place', secretaryGroup, 123],
  ])('answers a save of a reserve whose fee was refunded with %s owed (KOE-1526)', async (_name, group, due) => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      group,
      refundAmount: 123,
      refundHandlingCost: 0,
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, notes: 'updated notes' })
    )

    expect(res.statusCode).toEqual(200)
    const body = JSON.parse(res.body)
    expect(body.payment.due).toBe(due)
    expect(body.payment.canPay).toBe(due > 0)
    expect(body).not.toHaveProperty('group')
  })

  it('should clear email delivery status from response after sending update email', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      emailDeliveryStatus: {
        at: '2026-05-27T10:00:00.000Z',
        email: 'handler@example.com',
        status: 'bounce' as const,
      },
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        notes: 'updated notes',
      })
    )

    expect(res.statusCode).toEqual(200)
    expect(JSON.parse(res.body)).not.toHaveProperty('emailDeliveryStatus')
  })

  it('should clear email delivery status when email changes even if email is not sent', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      emailDeliveryStatus: {
        at: '2026-05-27T10:00:00.000Z',
        email: 'handler@example.com',
        status: 'bounce' as const,
      },
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          ...registrationWithStaticDates,
          handler: null,
          notes: 'updated notes',
        },
        { method: 'PATCH' }
      )
    )

    expect(mockSES.send).not.toHaveBeenCalled()
    expect(res.statusCode).toEqual(200)
    expect(JSON.parse(res.body)).not.toHaveProperty('emailDeliveryStatus')
  })

  // A missing or predefined reason is named by its key, so the trail reads it in the reader's
  // language; a reason the entrant wrote has no key and is shown as written (KOE-1442). Neither
  // stores a Finnish text beside it (KOE-1511).
  it.each([
    [undefined, { reasonKey: 'audit.reasonMissing' }],
    ['dog-heat', { reasonKey: 'registration.cancelReason.dog-heat' }],
    ['handler-sick', { reasonKey: 'registration.cancelReason.handler-sick' }],
    ['dog-sick', { reasonKey: 'registration.cancelReason.dog-sick' }],
    ['gdpr', { reasonKey: 'registration.cancelReason.gdpr' }],
    ['custom reason', { reason: 'custom reason' }],
  ])('should do happy path for cancelled registration', async (cancelReason, messageParams) => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, cancelled: true, cancelReason })
    )

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        cancelled: true,
        ...(cancelReason ? { cancelReason } : {}),
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.registrationCancelled',
        messageParams,
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.emailSentTo',
        messageParams: expect.objectContaining({ recipients: 'handler@example.com, owner@example.com' }),
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['secretary@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Template: 'cancel-early-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })

    expect(mockSES.send).toHaveBeenCalledTimes(2)

    expect(mockUpdateRegistrations).toHaveBeenCalledTimes(1)
    expect(mockUpdateRegistrations).toHaveBeenCalledWith(eventWithStaticDates.id)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      [
        expect.objectContaining({
          cancelled: true,
          eventId: eventWithStaticDates.id,
          id: registrationWithStaticDates.id,
        }),
      ],
      'org-1'
    )

    expect(res.statusCode).toEqual(200)
  })

  it('should notify secretary when cancelling from reserve and it was notified', async () => {
    vi.setSystemTime(addMinutes(eventWithStaticDates.entryStartDate, 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: GROUP_KEY_RESERVE, number: 2 },
    }
    const existingJson = storedRegistrationJson({ ...registration, reserveNotified: 2 })

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registration, cancelled: true }))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        cancelled: true,
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.registrationCancelled',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.emailSentTo',
        messageParams: expect.objectContaining({ recipients: 'handler@example.com, owner@example.com' }),
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['secretary@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Template: 'cancel-reserve-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledTimes(2)

    expect(mockUpdateRegistrations).toHaveBeenCalledTimes(1)
    expect(mockUpdateRegistrations).toHaveBeenCalledWith(eventWithStaticDates.id)

    expect(res.statusCode).toEqual(200)
  })

  it('should notify secretary when cancelling from reserve and it was not notified', async () => {
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: GROUP_KEY_RESERVE, number: 2 },
    }
    const existingJson = storedRegistrationJson({ ...registration, reserveNotified: undefined })

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registration, cancelled: true }))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        cancelled: true,
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.registrationCancelled',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.emailSentTo',
        messageParams: expect.objectContaining({ recipients: 'handler@example.com, owner@example.com' }),
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['secretary@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Template: 'cancel-early-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })

    expect(mockSES.send).toHaveBeenCalledTimes(2)

    expect(mockUpdateRegistrations).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toEqual(200)
  })

  it('should notify secretary when cancelling from participants', async () => {
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: 'participants-1', number: 2 },
    }
    const existingJson = storedRegistrationJson(registration)

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registration, cancelled: true }))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        cancelled: true,
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.registrationCancelled',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        messageKey: 'audit.messages.emailSentTo',
        messageParams: expect.objectContaining({ recipients: 'handler@example.com, owner@example.com' }),
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['secretary@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Template: 'cancel-picked-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    expect(mockSES.send).toHaveBeenCalledTimes(2)

    expect(mockUpdateRegistrations).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toEqual(200)
  })

  // A cleared result picker leaves a hand-entered result with no date, and the schema allows it: the
  // save goes through, and the result does not count (KOE-1548).
  it('saves a registration with a hand-entered result that has no date', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const undated = { class: 'ALO', id: 'm1', judge: 'J', location: 'L', result: 'ALO1', type: 'NOME-B' }
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, results: [undated] }))

    expect(res.statusCode).toEqual(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ results: [undated] })
    )
  })

  it('should do happy path for updating registration', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const updatedRegistration = { ...registrationWithStaticDates, notes: 'updated notes' }
    const res = await putRegistrationLabmda(constructAPIGwEvent(updatedRegistration))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        notes: 'updated notes',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    // The entrant's own save tells their other open pages too, beside the response (KOE-1553).
    expect(mockPublishParticipantRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      [registrationWithStaticDates.id],
      expect.any(Function)
    )

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: expect.any(String),
        changes: [
          {
            field: 'notes',
            labelKey: 'registration.notes',
            next: { text: 'updated notes' },
            previous: { text: 'additional notes' },
          },
        ],
        messageKey: 'audit.changed',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi tietoja on muokattu"'),
    })
    expect(mockSES.send).toHaveBeenCalledTimes(1)

    expect(mockUpdateRegistrations).toHaveBeenCalledWith(eventWithStaticDates.id)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      [expect.objectContaining({ id: registrationWithStaticDates.id, notes: 'updated notes' })],
      'org-1'
    )
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      expect.not.arrayContaining([expect.objectContaining({ dog: expect.anything() })]),
      'org-1'
    )

    expect(res.statusCode).toEqual(200)
  })

  it('names the rows after the payer the update itself names', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const updatedRegistration = {
      ...registrationWithStaticDates,
      payer: { ...registrationWithStaticDates.payer, name: 'New Payer' },
    }
    const res = await putRegistrationLabmda(constructAPIGwEvent(updatedRegistration))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ modifiedBy: 'New Payer', payer: expect.objectContaining({ name: 'New Payer' }) })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        user: 'New Payer',
        userSource: 'registration',
      })
    )
    expect(res.statusCode).toEqual(200)
  })

  it('names the rows after the owner the ownerPays selection names', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const updatedRegistration = {
      ...registrationWithStaticDates,
      notes: 'updated notes',
      ownerPays: 'owner-2',
      owners: [
        { ...registrationWithStaticDates.owner, key: 'owner-1' },
        { email: 'second@example.com', key: 'owner-2', membership: false, name: 'Second Owner', phone: '' },
      ],
    }
    const res = await putRegistrationLabmda(constructAPIGwEvent(updatedRegistration))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ modifiedBy: 'Second Owner' })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({ user: 'Second Owner', userSource: 'registration' })
    )
    expect(res.statusCode).toEqual(200)
  })

  it('names the rows after the login on the logged-in route, without the registration mark', async () => {
    mockAuthorize.mockResolvedValueOnce({ name: 'Kirjautunut Käyttäjä' })
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, notes: 'updated notes' }, { path: '/user/registration' })
    )

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ modifiedBy: 'Kirjautunut Käyttäjä' })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({ messageKey: 'audit.changed', user: 'Kirjautunut Käyttäjä' })
    )
    expect(mockWriteAudit).not.toHaveBeenCalledWith(expect.objectContaining({ userSource: expect.anything() }))
    expect(res.statusCode).toEqual(200)
  })

  it('should merge partial patch payloads before diffing and saving', async () => {
    const existingJson = storedRegistrationJson(unpaidRegistrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          dog: { name: 'Patched dog name' },
          eventId: eventWithStaticDates.id,
          id: unpaidRegistrationWithStaticDates.id,
          notes: 'patched notes',
        },
        { method: 'PATCH' }
      )
    )

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      unpaidRegistrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({
        dog: {
          ...existingJson.dog,
          name: 'Patched dog name',
        },
        notes: 'patched notes',
      })
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      [
        expect.objectContaining({
          dog: { name: 'Patched dog name' },
          id: unpaidRegistrationWithStaticDates.id,
          notes: 'patched notes',
        }),
      ],
      'org-1'
    )
    expect(res.statusCode).toEqual(200)
  })

  it('applies array patch operations without changing dates into an object', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          eventId: existingJson.eventId,
          id: existingJson.id,
          operations: [{ path: ['dates', 0, 'time'], type: 'CHANGE', value: 'ip' }],
        },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toEqual(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      existingJson.eventId,
      existingJson.id,
      existingJson,
      expect.objectContaining({ dates: [{ ...existingJson.dates[0], time: 'ip' }] })
    )
    expect(Array.isArray(mockPatchRegistration.mock.calls[0]?.[3].dates)).toBe(true)
  })

  it('keeps a cancellation the operations try to remove', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      cancelled: true,
      cancelReason: 'sick',
    }
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(structuredClone(existingJson))

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          eventId: existingJson.eventId,
          id: existingJson.id,
          operations: [
            { path: ['cancelled'], type: 'REMOVE' },
            { path: ['cancelReason'], type: 'REMOVE' },
            { path: ['notes'], type: 'CHANGE', value: 'patched notes' },
          ],
        },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toEqual(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      existingJson.eventId,
      existingJson.id,
      existingJson,
      expect.objectContaining({ cancelled: true, cancelReason: 'sick', notes: 'patched notes' })
    )
  })

  it('rejects patch operations for non-public fields', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          eventId: existingJson.eventId,
          id: existingJson.id,
          operations: [{ path: ['qualifyingResults', 0], type: 'CREATE', value: { result: 'VOI1' } }],
        },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toEqual(400)
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  // KOE-1587: a day is sent as a key; the same day as an instant is refused, not read as no change.
  it("refuses an entry's day sent as an instant", async () => {
    const stored: JsonRegistration = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(stored)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...stored,
        dates: stored.dates.map(({ date, time }) => ({ date: dayStart(date, TIME_ZONE).toISOString(), time })),
      })
    )

    expect(res.statusCode).toEqual(400)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('rejects legacy patches with object-shaped dates', async () => {
    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          dates: { 0: { time: 'ip' } },
          eventId: registrationWithStaticDates.eventId,
          id: registrationWithStaticDates.id,
        },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toEqual(400)
    expect(mockGetRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('should do happy path for confirming registration', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, confirmed: true }))

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        confirmed: true,
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: expect.any(String),
        messageKey: 'audit.messages.registrationConfirmed',
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${eventWithStaticDates.id}:${registrationWithStaticDates.id}`,
        user: 'Owner Name',
        userSource: 'registration',
      })
    )
    expect(mockWriteAudit).toHaveBeenCalledTimes(2)

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Vahvistit vastaanottavasi koepaikan"'),
    })
    expect(mockSES.send).toHaveBeenCalledTimes(1)

    expect(mockUpdateRegistrations).toHaveBeenCalledWith(eventWithStaticDates.id)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      [expect.objectContaining({ confirmed: true, id: registrationWithStaticDates.id })],
      'org-1'
    )

    expect(res.statusCode).toEqual(200)
  })

  it('should not save already confirmed registration when nothing actually changes', async () => {
    const existingJson = JSON.parse(JSON.stringify({ ...registrationWithStaticDates, confirmed: true }))
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, confirmed: true }))

    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()

    expect(res.statusCode).toEqual(304)
    expect(res.body).toBeUndefined()
  })

  const manualResult = {
    class: 'ALO',
    id: 'm1',
    judge: 'J',
    location: 'L',
    result: 'ALO1',
    type: 'NOME-B',
  }

  // KOE-1587: the official results are the dog table's, but what the request says of them is held to it too.
  it.each<[string, (reg: JsonRegistration, date: DayKey) => JsonRegistration]>([
    ["the dog's birth date", (reg, dob) => ({ ...reg, dog: { ...reg.dog, dob } })],
    [
      "an official result's date",
      (reg, date) => ({ ...reg, dog: { ...reg.dog, results: [{ ...manualResult, date }] } }),
    ],
    ["a manual result's date", (reg, date) => ({ ...reg, results: [{ ...manualResult, date }] })],
  ])('refuses %s that is no day key', async (_name, withDate) => {
    const stored = storedRegistrationJson(registrationWithStaticDates)

    for (const value of ['2021-01-31T22:00:00.000Z', '0001-01-01T00:00:00', '0023-02-19T18:46:46.779Z', '0023-02-19']) {
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(stored)

      const res = await putRegistrationLabmda(constructAPIGwEvent(withDate(stored, legacyDayValue(value))))

      expect(res.statusCode).toEqual(400)
    }
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('should not send secretary email on cancellation if secretary has no email', async () => {
    const eventWithoutSecretaryEmail = {
      ...eventWithStaticDates,
      contactInfo: { secretary: { name: 'Testi Testinen' } },
    }
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithoutSecretaryEmail)))
    // The notice goes by the event as recounted after the save.
    mockUpdateRegistrations.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithoutSecretaryEmail, organizer: { id: 'org-1' } }))
    )
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, cancelled: true }))

    expect(mockSES.send).toHaveBeenCalledWith({
      ConfigurationSetName: 'Koekalenteri',
      Destination: {
        ToAddresses: ['handler@example.com', 'owner@example.com'],
      },
      Source: 'koekalenteri@koekalenteri.snj.fi',
      Tags: expect.any(Array),
      Template: 'registration-local-fi',
      TemplateData: expect.stringContaining('"subject":"Ilmoittautumisesi on peruttu"'),
    })
    // once for user, not for secretary
    expect(mockSES.send).toHaveBeenCalledTimes(1)
    expect(res.statusCode).toEqual(200)
  })

  it('should not confirm an already cancelled registration', async () => {
    const existingJson = storedRegistrationJson({ ...registrationWithStaticDates, cancelled: true })
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, cancelled: true, confirmed: true })
    )

    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      {
        ...existingJson,
        confirmed: true, // data is merged
        modifiedAt: new Date().toISOString(),
        modifiedBy: 'Owner Name',
        updatedAt: new Date().toISOString(),
      }
    )
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()

    // No audit message for confirmation
    expect(mockWriteAudit).not.toHaveBeenCalledWith(
      expect.objectContaining({
        messageKey: 'audit.messages.registrationConfirmed',
      })
    )

    // No email for confirmation
    expect(mockSES.send).toHaveBeenCalledTimes(1)

    expect(res.statusCode).toEqual(200)
  })

  it('should not fail if secretary email fails', async () => {
    const error = new Error('test error')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    mockSES.send.mockImplementationOnce(() => Promise.resolve()) // first send is for user
    mockSES.send.mockImplementationOnce(() => Promise.reject(error)) // second send is for secretary
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, cancelled: true }))
    expect(res.statusCode).toEqual(200)
    expect(loggedLines(errorSpy)).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ message: 'test error' }),
        message: 'error notifying cancellation to secretary',
      })
    )
  })

  it('should send invitation read email', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      invitationAttachmentSent: 'sent-attachment',
      messagesSent: { invitation: true },
    }
    mockGetLiveEvent.mockResolvedValueOnce({
      ...JSON.parse(JSON.stringify(eventWithStaticDates)),
      invitationAttachment: 'current-attachment',
    })
    mockGetRegistration.mockResolvedValueOnce(existingJson)
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, invitationRead: true })
    )
    expect(res.statusCode).toEqual(200)
    expect(mockSES.send).toHaveBeenCalledWith(
      expect.objectContaining({
        Template: 'registration-local-fi',
        TemplateData: expect.stringContaining('"subject":"Olet kuitannut koekutsun"'),
      })
    )
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      registrationWithStaticDates.eventId,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({
        invitationAttachmentRead: 'sent-attachment',
        invitationRead: true,
      })
    )
  })

  it('records a new receipt when a previously read invitation attachment is replaced', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      invitationAttachmentRead: 'old-attachment',
      invitationAttachmentSent: 'new-attachment',
      invitationRead: true,
      messagesSent: { invitation: true },
    }
    mockGetLiveEvent.mockResolvedValueOnce({
      ...JSON.parse(JSON.stringify(eventWithStaticDates)),
      invitationAttachment: 'new-attachment',
    })
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ ...registrationWithStaticDates, invitationRead: true })
    )

    expect(res.statusCode).toEqual(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      registrationWithStaticDates.eventId,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ invitationAttachmentRead: 'new-attachment' })
    )
  })

  it('should return 404 if event is not found', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockRejectedValueOnce(
      new LambdaError(404, `Event with id '${eventWithStaticDates.id}' was not found`)
    )

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(404)
  })

  // KOE-1586: a deleted event still took registrations from anyone holding its id.
  it('answers a deleted event as a missing one, and stores nothing', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetEvent.mockResolvedValueOnce(deletedEvent(JSON.parse(JSON.stringify(eventWithStaticDates))))
    mockGetLiveEvent.mockRejectedValueOnce(eventNotFound(eventWithStaticDates.id))

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(404)
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventWithStaticDates.id)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('should return 404 when updating a registration after the event has ended', async () => {
    vi.setSystemTime(dayStart(addDays(eventWithStaticDates.endDate, 1), TIME_ZONE))
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        {
          eventId: registrationWithStaticDates.eventId,
          id: registrationWithStaticDates.id,
          notes: 'past event edit',
        },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toBe(404)
    expect(mockAuthorizeRegistrationAccess).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  // The participant's own form and the server read one rule (KOE-1584): what the entry says is closed
  // from the close of entry to the trial and once the class has been judged; confirming and reading an
  // invitation are not edits of it and stay open until the trial's last day has gone. Cancelling has a
  // window of its own (KOE-1590, below).
  describe.each([
    [
      'between the close of entry and the trial',
      addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1),
      'invited',
    ],
    [
      'on a trial day once the class has ended',
      addMinutes(dayStart(eventWithStaticDates.startDate, TIME_ZONE), 720),
      'ended',
    ],
  ] as const)('%s', (_label, now, state) => {
    const event = () => ({ ...JSON.parse(JSON.stringify(eventWithStaticDates)), state })
    const existingJson = () => ({
      ...storedRegistrationJson(registrationWithStaticDates),
      invitationAttachmentSent: 'sent-attachment',
      messagesSent: { invitation: true, picked: true },
    })
    const patch = (fields: Partial<JsonRegistration>) =>
      constructAPIGwEvent(
        { eventId: registrationWithStaticDates.eventId, id: registrationWithStaticDates.id, ...fields },
        { method: 'PATCH' }
      )

    beforeEach(() => {
      vi.setSystemTime(now)
      mockGetLiveEvent.mockResolvedValueOnce(event())
      mockGetRegistration.mockResolvedValueOnce(existingJson())
    })

    it('refuses an edit of what the entry says with 410', async () => {
      const res = await putRegistrationLabmda(patch({ notes: 'late edit' }))

      expect(res.statusCode).toBe(410)
      expect(JSON.parse(res.body)).toEqual({ message: 'Gone: the entry can no longer be edited' })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    it('refuses an edit that comes with a cancellation', async () => {
      const res = await putRegistrationLabmda(patch({ cancelled: true, notes: 'late edit' }))

      expect(res.statusCode).toBe(410)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    it.each([
      ['a confirmation', { confirmed: true }],
      ['an invitation read', { invitationRead: true }],
    ] as const)('saves %s', async (_kind, fields) => {
      const res = await putRegistrationLabmda(patch(fields))

      expect(res.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        registrationWithStaticDates.eventId,
        registrationWithStaticDates.id,
        existingJson(),
        expect.objectContaining(fields)
      )
    })

    // A full body carries every field the browser holds, and so every field the server derives or
    // stores on its own besides the request's (KOE-1584).
    it('saves a confirmation sent as the whole registration', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, confirmed: true }))

      expect(res.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        registrationWithStaticDates.eventId,
        registrationWithStaticDates.id,
        existingJson(),
        expect.objectContaining({ confirmed: true })
      )
    })

    it('refuses an edit sent as the whole registration with 410', async () => {
      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...registrationWithStaticDates, confirmed: true, notes: 'late edit' })
      )

      expect(res.statusCode).toBe(410)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  // The participant cancels their own entry until the Finnish day before the trial begins; from then on
  // the dog is expected, and only the secretary takes it off the list. The API refuses what the list
  // page does not offer, as the operations and as the whole registration alike (KOE-1590).
  describe('cancelling', () => {
    const startOf = (day: DayKey) => dayStart(day, TIME_ZONE)
    const trialStart = finnishDayOf(eventWithStaticDates.startDate)
    const asPatch = () =>
      constructAPIGwEvent(
        {
          cancelled: true,
          cancelReason: 'sick',
          eventId: registrationWithStaticDates.eventId,
          id: registrationWithStaticDates.id,
        },
        { method: 'PATCH' }
      )
    const asWhole = () => constructAPIGwEvent({ ...registrationWithStaticDates, cancelled: true, cancelReason: 'sick' })

    beforeEach(() => {
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))
    })

    it.each([
      ['as the operations', asPatch],
      ['as the whole registration', asWhole],
    ])('saves a cancellation sent %s on the last minute of the second day before the trial', async (_kind, request) => {
      vi.setSystemTime(addMinutes(startOf(addDays(trialStart, -1)), -1))

      const res = await putRegistrationLabmda(request())

      expect(res.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        registrationWithStaticDates.eventId,
        registrationWithStaticDates.id,
        storedRegistrationJson(registrationWithStaticDates),
        expect.objectContaining({ cancelled: true, cancelReason: 'sick' })
      )
    })

    it.each([
      ['as the operations from the start of the day before the trial', asPatch, -1, 0],
      ['as the whole registration from the start of the day before the trial', asWhole, -1, 0],
      ['as the operations on a trial day', asPatch, 0, 720],
      ['as the whole registration on a trial day', asWhole, 0, 720],
    ])('refuses a cancellation sent %s with 410', async (_kind, request, days, minutes) => {
      vi.setSystemTime(addMinutes(startOf(addDays(trialStart, days)), minutes))

      const res = await putRegistrationLabmda(request())

      expect(res.statusCode).toBe(410)
      expect(JSON.parse(res.body)).toEqual({ message: 'Gone: the entry can no longer be cancelled' })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  // The entry's own class decides, not the event's state: ALO has been judged on the first day while
  // AVO still runs on the second (KOE-1584).
  it.each([
    ['ALO', 410],
    ['AVO', 200],
  ] as const)('answers an edit of an entry in %s once ALO has ended with %s (KOE-1584)', async (eventClass, status) => {
    vi.setSystemTime(addMinutes(dayStart(eventWithStaticDatesAndClass.startDate, TIME_ZONE), 720))
    mockGetLiveEvent.mockResolvedValueOnce({
      ...JSON.parse(JSON.stringify(eventWithStaticDatesAndClass)),
      classes: [
        { class: 'ALO', date: '2021-02-10', state: 'ended' },
        { class: 'AVO', date: '2021-02-11', state: 'started' },
      ],
      state: 'started',
    })
    const existingJson = storedRegistrationJson({ ...registrationWithStaticDatesAndClass, class: eventClass })
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        { eventId: existingJson.eventId, id: existingJson.id, notes: 'judged or not' },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toBe(status)
    if (status === 410) expect(mockPatchRegistration).not.toHaveBeenCalled()
    else
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        existingJson.eventId,
        existingJson.id,
        existingJson,
        expect.objectContaining({ notes: 'judged or not' })
      )
  })

  it('answers an edit sent as the whole registration after the trial with 404 (KOE-1584)', async () => {
    vi.setSystemTime(dayStart(addDays(eventWithStaticDates.endDate, 1), TIME_ZONE))
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, notes: 'late edit' }))

    expect(res.statusCode).toBe(404)
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('saves an edit of what the entry says on the second day of a started trial (KOE-1584)', async () => {
    vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.endDate, TIME_ZONE), 720))
    mockGetLiveEvent.mockResolvedValueOnce({ ...JSON.parse(JSON.stringify(eventWithStaticDates)), state: 'started' })
    mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))

    const res = await putRegistrationLabmda(
      constructAPIGwEvent(
        { eventId: registrationWithStaticDates.eventId, id: registrationWithStaticDates.id, notes: 'day two' },
        { method: 'PATCH' }
      )
    )

    expect(res.statusCode).toBe(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      registrationWithStaticDates.eventId,
      registrationWithStaticDates.id,
      storedRegistrationJson(registrationWithStaticDates),
      expect.objectContaining({ notes: 'day two' })
    )
  })

  it('does not expose an existing registration for a duplicate submission', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))

    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(409)
    expect(res.body).not.toContain('editToken')
  })

  it('returns a specific conflict for another creation while payment is in progress', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      creationIdempotencyKey: 'original-key',
      state: 'creating',
    })

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        creationIdempotencyKey: 'different-key',
        id: undefined,
      })
    )

    expect(res.statusCode).toEqual(409)
    expect(JSON.parse(res.body)).toEqual({
      error: 'paymentInProgress',
      message: 'Conflict: A payment for this dog is in progress. Please try again in a few minutes.',
    })
  })

  it('resumes a duplicate creation only when its idempotency key matches', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      creationIdempotencyKey: 'secret-create-key',
    })

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        creationIdempotencyKey: 'secret-create-key',
        id: undefined,
      })
    )

    expect(res.statusCode).toEqual(200)
  })

  it('returns a concurrent idempotent retry while the original request holds the workflow lease', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    // The stored registration may already be placed and scored; the retry answers it without those (KOE-1515).
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      ...secretaryOnlyFields,
      creationIdempotencyKey: 'secret-create-key',
    })
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...registrationWithStaticDates,
        creationIdempotencyKey: 'secret-create-key',
        id: undefined,
      })
    )

    expect(res.statusCode).toEqual(200)
    expect(mockMarkNewRegistrationPhase).not.toHaveBeenCalled()
    expectNoSecretaryOnlyFields(JSON.parse(res.body))
  })

  it('should return 400 for patch registration without eventId and id', async () => {
    const res = await putRegistrationLabmda(constructAPIGwEvent({ notes: 'patched' }, { method: 'PATCH' }))

    expect(res.statusCode).toEqual(400)
    expect(JSON.parse(res.body)).toEqual({ message: 'Bad request: PATCH requires eventId and id' })
    expect(mockGetLiveEvent).not.toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it.each([
    [{ dates: { 0: { date: '2026-05-16' as const } } }, 'dates must be an array'],
    [{ dog: { regNo: 42 } }, 'dog.regNo must be a string'],
    [{ class: 1 }, 'class must be a string'],
    [{ language: 'sv' }, 'language must be one of: fi, en'],
    [{ agreeToTerms: 'yes' }, 'agreeToTerms must be a boolean'],
    [{ optionalCosts: { 0: 1 } }, 'optionalCosts must be an array'],
  ])('should return 400 for %p before touching the event or the registration', async (body, message) => {
    const res = await putRegistrationLabmda(constructAPIGwEvent({ eventId: 'test1', id: 'reg1', ...body }))

    expect(res.statusCode).toEqual(400)
    expect(JSON.parse(res.body).message).toEqual(`Bad request: ${message}`)
    expect(mockGetLiveEvent).not.toHaveBeenCalled()
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('names every malformed field, not only the first', async () => {
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({ eventId: 'test1', id: 'reg1', notes: 5, reserve: 'MAYBE' })
    )

    expect(res.statusCode).toEqual(400)
    expect(JSON.parse(res.body).errors).toEqual([
      { field: 'notes', message: 'must be a string' },
      { field: 'reserve', message: 'must be one of: ANY, DAY, THREE_DAYS, WEEK, NO, ' },
    ])
  })

  it('should return 410 when creating new registration before entry window opens', async () => {
    // Move current time 1 minute before entryStartDate
    vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.entryStartDate, TIME_ZONE), -1))

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(410)
    expect(res.body).toContain('Entry is not open')

    // No writes or side effects should occur
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it('should return 410 when creating new registration after entry window closes', async () => {
    // Move current time 1 minute after entryEndDate
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(410)
    expect(res.body).toContain('Entry is not open')

    // No writes or side effects should occur
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  // KOE-525: the entry restrictions (KOE-524) gate the API as they gate the form. The mock dog is a
  // curly coated retriever (110) and nobody on the mock registration is a member.
  it('should return 400 when a new registration meets none of the entry restrictions', async () => {
    mockGetLiveEvent.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member', '122'] }))
    )
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registrationWithStaticDates, id: undefined }))

    expect(res.statusCode).toEqual(400)
    expect(res.body).toContain('restricted to members or named breeds')

    // No writes or side effects should occur
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it.each`
    admitted           | registration
    ${'a member'}      | ${{ ...registrationWithStaticDates, owner: { ...registrationWithStaticDates.owner, membership: true } }}
    ${'a named breed'} | ${{ ...registrationWithStaticDates, dog: { ...registrationWithStaticDates.dog, breedCode: '122' } }}
  `('should save a new registration that meets one entry restriction, $admitted', async ({ registration }) => {
    mockGetLiveEvent.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member', '122'] }))
    )
    const res = await putRegistrationLabmda(constructAPIGwEvent({ ...registration, id: undefined }))

    expect(res.statusCode).toEqual(200)
    expect(mockWriteRegistration).toHaveBeenCalledTimes(1)
  })

  it('should return 400 when an update no longer meets the entry restrictions', async () => {
    mockGetLiveEvent.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member'] }))
    )
    mockGetRegistration.mockResolvedValueOnce(
      JSON.parse(
        JSON.stringify({
          ...unpaidRegistrationWithStaticDates,
          owner: { ...unpaidRegistrationWithStaticDates.owner, membership: true },
        })
      )
    )
    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        ...unpaidRegistrationWithStaticDates,
        owner: { ...unpaidRegistrationWithStaticDates.owner, membership: false },
      })
    )

    expect(res.statusCode).toEqual(400)
    expect(res.body).toContain('restricted to members or named breeds')
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('should ignore client-supplied payment fields (paidAmount, paidAt, paymentStatus)', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)

    const existingJson = JSON.parse(
      JSON.stringify({
        ...registrationWithStaticDates,
        paidAmount: 5000,
        paidAt: '2024-02-03T10:11:12.000Z',
        // establish trusted values that must not change from client update
        paymentStatus: 'paid',
      })
    )

    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    // attempt to change payment fields via client payload
    const maliciousUpdate = {
      ...registrationWithStaticDates,
      notes: 'legit note change',
      paidAmount: 0,
      paidAt: '2030-01-01T00:00:00.000Z',
      paymentStatus: 'refunded',
    }

    const res = await putRegistrationLabmda(constructAPIGwEvent(maliciousUpdate))

    expect(res.statusCode).toEqual(200)

    // ensure patchRegistration received payment fields preserved from existing, not client-supplied values
    expect(mockPatchRegistration).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        notes: 'legit note change',
        paidAmount: existingJson.paidAmount,
        paidAt: existingJson.paidAt,
        paymentStatus: existingJson.paymentStatus,
      })
    )
  })

  it('derives qualification on the backend while preserving a valid selected cost', async () => {
    const existingJson = JSON.parse(JSON.stringify({ ...unpaidRegistrationWithStaticDates, qualifies: false }))
    mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
    mockGetRegistration.mockResolvedValueOnce(existingJson)

    const res = await putRegistrationLabmda(
      constructAPIGwEvent({
        eventId: unpaidRegistrationWithStaticDates.eventId,
        id: unpaidRegistrationWithStaticDates.id,
        notes: 'qualification recalculated',
        qualifies: false,
        selectedCost: 'normal',
      })
    )

    expect(res.statusCode).toBe(200)
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ qualifies: true, qualifyingResults: [], selectedCost: 'normal' })
    )
  })
  // The official results the eligibility rests on come from the dog table, never from the request:
  // a client can write anything into its own copy of them (KOE-1346).
  describe('official results', () => {
    const jsonDog = JSON.parse(JSON.stringify(registrationDogAged28MonthsWithNOUResult))
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDatesAndClass)))
    })

    it('does not qualify a dog on results the request carries when the dog table holds none', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...entry, state: 'ready' }))

      expect(res.statusCode).toBe(200)
      expect(mockReadOfficialResults).toHaveBeenCalledWith(registrationDogAged28MonthsWithNOUResult.regNo)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          dog: expect.objectContaining({ results: [] }),
          qualifies: false,
          qualifyingResults: [],
        })
      )
    })

    it('qualifies a dog on the results the dog table holds, whatever the request carries', async () => {
      mockReadOfficialResults.mockResolvedValueOnce(jsonDog.results)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...entry, dog: { ...entry.dog, results: [] }, state: 'ready' })
      )

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          dog: expect.objectContaining({ results: jsonDog.results }),
          qualifies: true,
          qualifyingResults: [expect.objectContaining({ official: true, result: 'NOU1', type: 'NOU' })],
        })
      )
    })
  })

  // KOE-674: an entry's class is a class the event runs, an own class among them.
  describe('the class of an entry (KOE-674)', () => {
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass
    const derbyEvent = () => {
      const event = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
      return {
        ...event,
        classes: [{ class: 'DERBY', date: event.classes[0].date }],
        eventType: 'Labradorien derby',
        ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
      }
    }

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
    })

    it('stores an entry in an own class of the event', async () => {
      mockGetLiveEvent.mockResolvedValueOnce(derbyEvent())

      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...entry, class: 'DERBY', state: 'ready' }))

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ class: 'DERBY' }))
    })

    it.each([
      ['an official class beside the own ones', 'ALO'],
      ['a code the event does not have', 'YKS'],
    ])('refuses an entry in %s', async (_name, eventClass) => {
      mockGetLiveEvent.mockResolvedValueOnce(derbyEvent())

      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...entry, class: eventClass, state: 'ready' }))

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ error: 'invalidClass' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })
  })

  // KOE-1721: the team a participant names at entry, written only where the event asks for one.
  describe('the team named at entry (KOE-1721)', () => {
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass
    const asking = (askAtEntry: boolean) => {
      const event = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
      mockGetLiveEvent.mockResolvedValueOnce({ ...event, teamCompetition: { askAtEntry } })
    }

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
      // A request refused before the event is read leaves its event queued, and `clearAllMocks` keeps
      // the queue: each test here reads the event it asked for, not the one before.
      mockGetLiveEvent.mockReset()
      mockGetRegistration.mockReset()
    })

    it('stores the team of a new entry, its name tidied, where the event asks for one', async () => {
      asking(true)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...entry, state: 'ready', teamEntry: { name: '  Savon   Nuuskut 1 ' } })
      )

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ teamEntry: { name: 'Savon Nuuskut 1' } })
      )
    })

    it.each([
      ['an event that does not ask for one', false, { name: 'Savon Nuuskut 1' }, 'notAsked'],
      ['no name', true, { name: ' ' }, 'noName'],
    ])('refuses a team named on %s', async (_name, askAtEntry, teamEntry, error) => {
      asking(askAtEntry)

      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...entry, state: 'ready', teamEntry }))

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ error: 'invalidTeamEntry', reason: error })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // KOE-1759: a tab on the 2.2.0 bundle still sends the first-team mark; the save takes the name alone.
    it('stores the name alone', async () => {
      asking(true)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...entry, state: 'ready', teamEntry: { extra: 'x', name: 'Ykkönen', primary: true } })
      )

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ teamEntry: { name: 'Ykkönen' } }))
    })

    it('refuses a name longer than a team name may be', async () => {
      asking(true)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...entry, state: 'ready', teamEntry: { name: 'N'.repeat(61) } })
      )

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ error: 'invalidTeamEntry', reason: 'tooLong' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('refuses a team that is not a named object', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent({ ...entry, state: 'ready', teamEntry: 'Nuuskut' }))

      expect(res.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // The edit form sends a cleared name as a removal (KOE-1721). A row saved in 2.2.0 may hold the
    // first-team mark, and a tab on that bundle may take it off the same way (KOE-1759).
    describe('taken off a stored entry', () => {
      const stored = {
        ...storedRegistrationJson(registrationWithStaticDatesAndClass),
        teamEntry: { name: 'Kultaiset', primary: true as const },
      }
      const removing = (path: string[]) => operating({ path, type: 'REMOVE' })
      const nulling = (path: string[]) => operating({ path, type: 'CHANGE', value: null })
      const operating = (operation: object) =>
        constructAPIGwEvent({ eventId: stored.eventId, id: stored.id, operations: [operation] }, { method: 'PATCH' })
      const withoutTeam = expect.not.objectContaining({ teamEntry: expect.anything() })

      it.each([
        ['the team', removing(['teamEntry']), withoutTeam],
        [
          'the first-team mark',
          removing(['teamEntry', 'primary']),
          expect.objectContaining({ teamEntry: { name: 'Kultaiset' } }),
        ],
      ])('stores the entry without %s', async (_name, request, saved) => {
        asking(true)
        mockGetRegistration.mockResolvedValueOnce(structuredClone(stored))

        const res = await putRegistrationLabmda(request)

        expect(res.statusCode).toBe(200)
        expect(mockPatchRegistration).toHaveBeenCalledWith(stored.eventId, stored.id, stored, saved)
      })

      it.each([
        ['no longer names the team taken off', removing(['teamEntry']), ''],
        ['names the team left on', operating({ path: ['notes'], type: 'CHANGE', value: 'uusi' }), 'Kultaiset'],
      ])('sends an email that %s (KOE-1762)', async (_name, request, teamName) => {
        asking(true)
        mockGetRegistration.mockResolvedValueOnce(structuredClone(stored))

        const res = await putRegistrationLabmda(request)

        expect(res.statusCode).toBe(200)
        expect(mockSES.send).toHaveBeenCalledWith(
          expect.objectContaining({ TemplateData: expect.stringContaining(`"teamName":"${teamName}"`) })
        )
      })

      it('stores the entry without the first-team mark where the event no longer asks for a team', async () => {
        asking(false)
        mockGetRegistration.mockResolvedValueOnce(structuredClone(stored))

        const res = await putRegistrationLabmda(removing(['teamEntry', 'primary']))

        expect(res.statusCode).toBe(200)
        expect(mockPatchRegistration).toHaveBeenCalledWith(
          stored.eventId,
          stored.id,
          stored,
          expect.objectContaining({ teamEntry: { name: 'Kultaiset' } })
        )
      })

      // KOE-1759: no one writes the mark any more, so a save of anything else leaves it behind.
      it('stores the entry without the first-team mark when something else changes', async () => {
        asking(true)
        mockGetRegistration.mockResolvedValueOnce(structuredClone(stored))

        const res = await putRegistrationLabmda(operating({ path: ['notes'], type: 'CHANGE', value: 'uusi' }))

        expect(res.statusCode).toBe(200)
        expect(mockPatchRegistration).toHaveBeenCalledWith(
          stored.eventId,
          stored.id,
          stored,
          expect.objectContaining({ notes: 'uusi', teamEntry: { name: 'Kultaiset' } })
        )
      })

      // What an entry keeps (`removedKeptRegistrationField`); the dates are held by the array check
      // (`hasInvalidRegistrationArrayFields`) first. A null is refused before either (`writesNull`).
      const kept = (field: string) => `Bad request: patch removes the registration field ${field}`
      const writesNull = 'Bad request: patch operation writes a null'
      it.each([
        ...[
          'agreeToTerms',
          'breeder',
          'class',
          'dog',
          'handler',
          'language',
          'notes',
          'owner',
          'ownerHandles',
          'ownerPays',
          'payer',
          'reserve',
        ].map((field) => [`a removal of the ${field}`, removing([field]), kept(field)] as const),
        ...['class', 'teamEntry'].map(
          (field) => [`the ${field} sent as a null`, nulling([field]), writesNull] as const
        ),
        [
          'a null inside a value',
          operating({ path: ['handler'], type: 'CHANGE', value: { ...stored.handler, location: null } }),
          writesNull,
        ] as const,
        [
          'a removal of the dates',
          removing(['dates']),
          'Bad request: registration array fields must be arrays',
        ] as const,
      ])('refuses %s, and saves nothing', async (_name, request, message) => {
        asking(true)
        mockGetRegistration.mockResolvedValueOnce(structuredClone(stored))

        const res = await putRegistrationLabmda(request)

        expect(res.statusCode).toBe(400)
        expect(JSON.parse(res.body)).toMatchObject({ message })
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })
    })
  })

  // The chip the registrant types must be one Kennelliitto takes (KOE-1650); the one Kennelliitto
  // itself gave the dog, and the one a stored entry already holds, pass as they are.
  describe('microchip (KOE-1650)', () => {
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass
    const withChip = (rfid: string) => ({ ...entry, dog: { ...entry.dog, rfid }, state: 'ready' })

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDatesAndClass)))
    })

    it.each([
      ['a registration number without its prefix', '623372020'],
      ['16 digits', '9851200123456789'],
      ['a letter', '98512001234567A'],
    ])('refuses a new entry whose typed chip is %s', async (_case, rfid) => {
      const res = await putRegistrationLabmda(constructAPIGwEvent(withChip(rfid)))

      expect(res.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // The form strips them as they are typed; the server normalizes nothing.
    it('refuses a typed chip with spaces and invisible characters in it', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent(withChip(' 985 120\t012\u00a0345\u200b678 ')))

      expect(res.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed chip of 15 digits', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent(withChip('985120012345678')))

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ rfid: '985120012345678' }) })
      )
    })

    it('lets the chip Kennelliitto gave the dog through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: entry.dog.regNo, rfid: 'FIN12345' })

      const res = await putRegistrationLabmda(constructAPIGwEvent(withChip('FIN12345')))

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ rfid: 'FIN12345' }) })
      )
    })

    it('refuses a typed bad chip that is not the one Kennelliitto gave the dog', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: entry.dog.regNo, rfid: 'FIN12345' })

      const res = await putRegistrationLabmda(constructAPIGwEvent(withChip('623372020')))

      expect(res.statusCode).toBe(400)
      expect(mockReadDog).toHaveBeenCalledWith(entry.dog.regNo)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // Whether a chip is there at all is the form's to ask; the server judges only one it is given.
    it.each([
      ['an empty chip', ''],
      ['no chip', undefined],
    ])('stores an entry with %s', async (_case, rfid) => {
      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ ...entry, dog: { ...entry.dog, rfid }, state: 'ready' })
      )

      expect(res.statusCode).toBe(200)
      expect(mockReadDog).not.toHaveBeenCalled()
    })

    it('lets an edit through that leaves a stored bad chip as it is', async () => {
      const stored = storedRegistrationJson({
        ...registrationWithStaticDates,
        dog: { ...registrationWithStaticDates.dog, rfid: '623372020' },
      })
      mockGetLiveEvent.mockReset()
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(stored)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ eventId: stored.eventId, id: stored.id, notes: 'changed notes' })
      )

      expect(res.statusCode).toBe(200)
    })

    it('refuses an edit that types a bad chip over a stored one', async () => {
      // The dog stays the participant's to change until the entry is paid or picked (KOE-1588).
      const { paidAmount: _5, paidAt: _6, paymentStatus: _7, ...unpaid } = registrationWithStaticDates
      const stored = storedRegistrationJson(unpaid)
      mockGetLiveEvent.mockReset()
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(stored)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({
          dog: { ...stored.dog, rfid: '623372020' },
          eventId: stored.eventId,
          id: stored.id,
        })
      )

      expect(res.statusCode).toBe(400)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  // The number the registrant types for a dog entered by hand must be in its registry's form
  // (KOE-1651); the one Kennelliitto knows the dog by, and the one a stored entry holds, pass as they are.
  describe('registration number (KOE-1651)', () => {
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass
    const withRegNo = (regNo: string) => ({ ...entry, dog: { ...entry.dog, regNo }, state: 'ready' })

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDatesAndClass)))
    })

    it.each([
      ['a space inside a Danish number', 'DK 21568/2021'],
      ['an Estonian number without its hyphen', 'EST48412/20'],
      ['a space inside a number of no known form', 'XX 12345/20'],
    ])('refuses a new entry whose typed number has %s', async (_case, regNo) => {
      const res = await putRegistrationLabmda(constructAPIGwEvent(withRegNo(regNo)))

      expect(res.statusCode).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed number in its registry form', async () => {
      const res = await putRegistrationLabmda(constructAPIGwEvent(withRegNo('EST-12345/E20')))

      expect(res.statusCode).toBe(200)
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ regNo: 'EST-12345/E20' }) })
      )
    })

    it('lets the number Kennelliitto knows the dog by through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: 'EST48412/20' })

      const res = await putRegistrationLabmda(constructAPIGwEvent(withRegNo('EST48412/20')))

      expect(res.statusCode).toBe(200)
      expect(mockReadDog).toHaveBeenCalledWith('EST48412/20')
    })

    it('lets an edit through that leaves a stored spaced number as it is', async () => {
      const stored = storedRegistrationJson({
        ...registrationWithStaticDates,
        dog: { ...registrationWithStaticDates.dog, regNo: 'DK 21568/2021' },
      })
      mockGetLiveEvent.mockReset()
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(stored)

      const res = await putRegistrationLabmda(
        constructAPIGwEvent({ eventId: stored.eventId, id: stored.id, notes: 'changed notes' })
      )

      expect(res.statusCode).toBe(200)
    })
  })

  // The participant's form locks its sections one by one; the server holds them by the same rule
  // (`getParticipantFieldLocks`, KOE-1588), whatever the request is sent as.
  describe('participant field locks (KOE-1588)', () => {
    const entryOpen = () => vi.setSystemTime(eventWithStaticDates.entryStartDate)
    const trialDay = () => vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.startDate, TIME_ZONE), 720))
    const picked = { ...unpaidRegistrationWithStaticDates, messagesSent: { picked: true } }
    const reserveEntrant = { ...unpaidRegistrationWithStaticDates, messagesSent: { reserve: true } }
    const paid = registrationWithStaticDates
    const paidAndPicked = { ...registrationWithStaticDates, messagesSent: { picked: true } }

    const given = (stored: object) => {
      const existingJson = storedRegistrationJson(stored)
      mockGetLiveEvent.mockResolvedValueOnce(JSON.parse(JSON.stringify(eventWithStaticDates)))
      mockGetRegistration.mockResolvedValueOnce(existingJson)
      return existingJson
    }
    const patch = (existingJson: JsonRegistration, fields: object) =>
      putRegistrationLabmda(
        constructAPIGwEvent({ eventId: existingJson.eventId, id: existingJson.id, ...fields }, { method: 'PATCH' })
      )
    const expectRefused = (res: { statusCode: number; body: string }, section: string) => {
      expect(res.statusCode).toBe(410)
      expect(JSON.parse(res.body)).toEqual({ message: `Gone: the ${section} section can no longer be changed` })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    }
    const expectSaved = (res: { statusCode: number }, fields: object) => {
      expect(res.statusCode).toBe(200)
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining(fields)
      )
    }

    it.each([
      ['the class', 'entry', { class: 'AVO' }],
      ['the days', 'entry', { dates: [{ date: '2021-02-11', time: 'ip' }] }],
      ['the reserve wish', 'entry', { reserve: 'DAY' }],
      ['the team named at entry (KOE-1721)', 'entry', { teamEntry: { name: 'Savon Nuuskut 1' } }],
      ['the dog', 'dog', { dog: { ...picked.dog, name: 'Another dog' } }],
      ['the breeder', 'people', { breeder: { name: 'Another breeder' } }],
      ['the owner', 'people', { owner: { ...picked.owner, name: 'Another owner' } }],
      ['the handler', 'people', { handler: { ...picked.handler, name: 'Another handler' } }],
      ['who handles', 'people', { ownerHandles: true }],
      ['the manual results', 'results', { results: [{ date: '2020-08-01', id: 'm1', result: 'NOU1', type: 'NOU' }] }],
    ] as const)('refuses a change of %s of a picked entry with 410', async (_label, section, fields) => {
      entryOpen()
      const existingJson = given(picked)

      expectRefused(await patch(existingJson, fields), section)
    })

    it.each([
      ['the notes', { notes: 'arriving late' }],
      ['the payer', { payer: { ...picked.payer, name: 'Another payer' } }],
      ['a membership before paying', { owner: { ...picked.owner, membership: true } }],
      ['the cost before paying', { selectedCost: 'normal' }],
    ] as const)('saves a change of %s of a picked entry', async (_label, fields) => {
      entryOpen()
      const existingJson = given(picked)

      expectSaved(await patch(existingJson, fields), fields)
    })

    it.each([
      ['the class', { class: 'AVO' }],
      ['the days', { dates: [{ date: '2021-02-11', time: 'ip' }] }],
    ] as const)('refuses a change of %s of a reserve entrant on a trial day with 410', async (_label, fields) => {
      trialDay()
      const existingJson = given(reserveEntrant)

      expectRefused(await patch(existingJson, fields), 'entry')
    })

    it('saves a change of the days of a reserve entrant while the entry is open', async () => {
      entryOpen()
      const existingJson = given(reserveEntrant)
      const dates = [{ date: '2021-02-11', time: 'ip' }]

      expectSaved(await patch(existingJson, { dates }), { dates })
    })

    it('saves the notes of a reserve entrant on a trial day', async () => {
      trialDay()
      const existingJson = given(reserveEntrant)

      expectSaved(await patch(existingJson, { notes: 'day two' }), { notes: 'day two' })
    })

    it.each([
      ['the dog', 'dog', { dog: { ...paid.dog, name: 'Another dog' } }],
      ['a membership', 'membership', { owner: { ...paid.owner, membership: true } }],
      ['the handler membership', 'membership', { handler: { ...paid.handler, membership: true } }],
      ['the cost', 'payment', { selectedCost: 'custom' }],
      ['the optional costs', 'payment', { optionalCosts: [0] }],
      [
        'an added member owner',
        'membership',
        {
          owners: [
            { ...paid.owner, key: 'owner-1' },
            { ...paid.owner, key: 'o2', membership: true, name: 'Two' },
          ],
        },
      ],
    ] as const)('refuses a change of %s of a paid entry with 410', async (_label, section, fields) => {
      entryOpen()
      const existingJson = given(paid)

      expectRefused(await patch(existingJson, fields), section)
    })

    it.each([
      ['the owner', { owner: { ...paid.owner, name: 'Another owner' } }],
      [
        'an added owner who is no member',
        {
          owners: [
            { ...paid.owner, key: 'owner-1' },
            { ...paid.owner, key: 'o2', membership: false, name: 'Two' },
          ],
        },
      ],
      ['the days', { dates: [{ date: '2021-02-11', time: 'ip' }] }],
    ] as const)('saves a change of %s of a paid entry that is not picked', async (_label, fields) => {
      entryOpen()
      const existingJson = given(paid)

      expectSaved(await patch(existingJson, fields), fields)
    })

    // The owner handled and was a member; the handler named apart starts as the owner's copy.
    it('saves a paid entry whose member owner stops handling, the handler keeping the copy', async () => {
      entryOpen()
      const member = { ...paid.owner, membership: true }
      const existingJson = given({ ...paid, handler: member, owner: member, ownerHandles: true })

      expectSaved(await patch(existingJson, { ownerHandles: false }), { ownerHandles: false })
    })

    // An unset selection is the first owner (KOE-1598): the default the form writes is no change, and
    // the handler field is the owner's copy, which the server writes itself.
    it.each([
      ['the notes', { notes: 'notes' }],
      ['the default selection', { ownerHandles: true, ownerPays: true }],
    ])('saves %s of a picked entry stored without owner selections', async (_label, fields) => {
      entryOpen()
      const { ownerHandles: _h, ownerPays: _p, ...stored } = picked
      const existingJson = given(stored)

      expectSaved(await patch(existingJson, fields), fields)
    })

    // A key no owner has names the separate handler (`getHandlingPerson`); the form leaves such a
    // selection as it is once the people are locked.
    describe.each([
      ['whose selection names no owner', { ownerHandles: 'gone', owners: [{ ...picked.owner, key: 'a' }] }],
    ])('a picked entry stored %s', (_label, selection) => {
      const givenUnresolved = () => {
        const { ownerHandles: _h, ownerPays: _p, ...stored } = picked
        return given({ ...stored, ...selection })
      }

      it('saves the notes', async () => {
        entryOpen()
        const existingJson = givenUnresolved()

        expectSaved(await patch(existingJson, { notes: 'notes' }), { notes: 'notes' })
      })

      it.each([
        ['another handler', { handler: { ...picked.handler, name: 'Another handler' } }],
        ['the owner as the handler', { ownerHandles: true }],
      ])('refuses %s with 410', async (_change, fields) => {
        entryOpen()
        const existingJson = givenUnresolved()

        expectRefused(await patch(existingJson, fields), 'people')
      })
    })

    // The start list and the emails read the single `owner`, also beside an owner list.
    it('refuses a changed single owner of a picked entry with an owner list with 410', async () => {
      entryOpen()
      const listed = { ...picked.owner, key: 'a' }
      const existingJson = given({ ...picked, owner: picked.owner, owners: [listed] })

      expectRefused(await patch(existingJson, { owner: { ...picked.owner, name: 'Someone else' } }), 'people')
    })

    // A stored owner list without keys is keyed by position in the form, which writes the keys back.
    it.each([
      ['the notes', false],
      ['a membership before paying', true],
    ] as const)('saves %s of a picked entry whose stored owners have no keys', async (_label, flipMembership) => {
      entryOpen()
      const owners = [
        { ...picked.owner, name: 'One' },
        { ...picked.owner, name: 'Two' },
      ]
      const existingJson = given({ ...picked, owner: owners[0], owners })
      const keyed = owners.map((owner, index) => ({
        ...owner,
        key: `owner-${index + 1}`,
        membership: flipMembership && index === 1,
      }))

      expectSaved(await patch(existingJson, { notes: 'keyed now', owners: keyed }), { notes: 'keyed now' })
    })

    it('refuses a membership flip of a paid entry whose stored owners have no keys', async () => {
      entryOpen()
      const owners = [
        { ...paid.owner, name: 'One' },
        { ...paid.owner, name: 'Two' },
      ]
      const existingJson = given({ ...paid, owner: owners[0], owners })
      const keyed = owners.map((owner, index) => ({ ...owner, key: `owner-${index + 1}`, membership: index === 1 }))

      expectRefused(await patch(existingJson, { owners: keyed }), 'membership')
    })

    // A member removed after paying would lower what the entry met: the price and a members-only trial.
    describe('a paid entry with a member and a co-owner who is no member', () => {
      const member = { ...paid.owner, key: 'a', membership: true }
      const coOwner = { ...paid.owner, key: 'b', membership: false, name: 'Co Owner' }
      const givenOnMembersOnly = () => {
        const existingJson = storedRegistrationJson({ ...paid, owner: member, owners: [member, coOwner] })
        mockGetLiveEvent.mockResolvedValueOnce({
          ...JSON.parse(JSON.stringify(eventWithStaticDates)),
          restrictions: ['member'],
        })
        mockGetRegistration.mockResolvedValueOnce(existingJson)
        return existingJson
      }

      it.each([
        ['removing the member', [coOwner]],
        ['swapping the member for a new owner', [{ ...coOwner, key: 'c', name: 'New' }, coOwner]],
      ])('refuses %s with 410', async (_label, owners) => {
        entryOpen()
        const existingJson = givenOnMembersOnly()

        expectRefused(await patch(existingJson, { owner: owners[0], owners }), 'membership')
      })

      it('saves removing the co-owner', async () => {
        entryOpen()
        const existingJson = givenOnMembersOnly()

        expectSaved(await patch(existingJson, { owners: [member] }), { owners: [member] })
      })
    })

    // People may leave a paid entry as long as it stays a member's; a person added claims nothing.
    it('saves a member co-owner leaving a paid entry while another member remains', async () => {
      entryOpen()
      const one = { ...paid.owner, key: 'a', membership: true }
      const two = { ...paid.owner, email: 'two@example.com', key: 'b', membership: true, name: 'Two' }
      const existingJson = given({ ...paid, owner: one, owners: [one, two] })

      expectSaved(await patch(existingJson, { owner: two, owners: [two] }), { owners: [two] })
    })

    it('saves the first of two keyless owners leaving a paid entry, sent without keys', async () => {
      entryOpen()
      const one = { ...paid.owner, membership: false, name: 'One' }
      const two = { ...paid.owner, email: 'two@example.com', membership: true, name: 'Two' }
      const existingJson = given({ ...paid, owner: one, owners: [one, two] })

      expectSaved(await patch(existingJson, { owner: two, owners: [two] }), { owners: [two] })
    })

    // The handler's place is the person: a corrected name keeps the membership the entry was paid with.
    it("saves a correction of a paid entry's member handler, the membership kept", async () => {
      entryOpen()
      const memberHandler = { ...paid.handler, membership: true }
      const existingJson = given({ ...paid, handler: memberHandler })
      const corrected = { ...memberHandler, name: 'Handler Named Right' }

      expectSaved(await patch(existingJson, { handler: corrected }), { handler: corrected })
    })

    // A row stored with a single `owner`: the membership checkbox writes it as a list of one.
    it('saves a membership written as a list on a picked entry stored with a single owner', async () => {
      entryOpen()
      const existingJson = given(picked)
      const owners = [{ ...picked.owner, key: 'owner-1', membership: true }]

      expectSaved(await patch(existingJson, { owner: { ...picked.owner, membership: true }, owners }), { owners })
    })

    // A stored owner with a key of their own is that key's alone: a keyless owner alike is new.
    it('refuses a keyless owner alike a keyed stored member claiming their membership with 410', async () => {
      entryOpen()
      const member = { ...paid.owner, key: 'a', membership: true }
      const existingJson = given({ ...paid, owner: { ...paid.owner, membership: true }, owners: [member] })
      const { key: _key, ...alike } = member

      expectRefused(await patch(existingJson, { owners: [alike] }), 'membership')
    })

    // What the form sends when the participant names someone else to handle in place of the member owner.
    it('saves someone else named to handle a paid entry in place of the member owner, claiming none', async () => {
      entryOpen()
      const member = { ...paid.owner, membership: true }
      const existingJson = given({ ...paid, handler: member, owner: member, ownerHandles: true })
      const bob = { email: 'bob@example.com', location: 'Town', membership: false, name: 'Bob', phone: '+358401111111' }

      expectSaved(await patch(existingJson, { handler: bob, ownerHandles: false }), { handler: bob })
    })

    // A keyless owner first and an owner keyed as `owner-1` (the form's first position key) after:
    // the keyed one is matched by their own key, so the stored row is no change against itself.
    it('saves the notes of a paid entry whose keyless first owner shares a position key with a keyed member', async () => {
      entryOpen()
      const keyless = { ...paid.owner, membership: false }
      const keyed = { ...paid.owner, email: 'b@example.com', key: 'owner-1', membership: true, name: 'B' }
      const existingJson = given({ ...paid, owner: keyless, owners: [keyless, keyed] })

      expectSaved(await patch(existingJson, { notes: 'notes' }), { notes: 'notes' })
    })

    it('refuses a new handler named on a paid entry claiming a membership with 410', async () => {
      entryOpen()
      const existingJson = given(paid)
      const bob = { email: 'bob@example.com', membership: true, name: 'Bob', phone: '+358401111111' }

      expectRefused(await patch(existingJson, { handler: bob }), 'membership')
    })

    // A row stored without `ownerHandles` is handled by the first owner (KOE-1598): the handler's own
    // membership does not count, until someone else is named to handle.
    describe('a paid row stored without an owner selection', () => {
      const givenLegacy = () => {
        const { ownerHandles: _h, ...legacy } = paid
        return given(legacy)
      }

      it('refuses someone else named to handle claiming a membership with 410', async () => {
        entryOpen()
        const existingJson = givenLegacy()
        const bob = { email: 'bob@example.com', membership: true, name: 'Bob', phone: '+358401111111' }

        expectRefused(await patch(existingJson, { handler: bob, ownerHandles: false }), 'membership')
      })

      it('saves the notes sent with the default selection, the handler no member', async () => {
        entryOpen()
        const existingJson = givenLegacy()

        expectSaved(await patch(existingJson, { notes: 'default', ownerHandles: true }), { notes: 'default' })
      })
    })

    // The restriction (KOE-525) gates the entry only while the participant can still meet it: the dog
    // for a breed, the memberships for members (`isEntryRestrictionLocked`).
    describe('an entry restriction the entry does not meet', () => {
      const givenRestricted = (stored: object, restrictions: string[]) => {
        mockGetLiveEvent.mockResolvedValueOnce({ ...JSON.parse(JSON.stringify(eventWithStaticDates)), restrictions })
        mockGetRegistration.mockResolvedValueOnce(storedRegistrationJson(stored))
      }

      it.each([
        ['a paid entry on a members-only trial', paid, ['member']],
        ['a picked entry on a trial for another breed', picked, ['122']],
      ])('saves the notes of %s, sent as the whole registration', async (_label, stored, restrictions) => {
        entryOpen()
        givenRestricted(stored, restrictions)

        const res = await putRegistrationLabmda(constructAPIGwEvent({ ...stored, notes: 'restricted' }))

        expectSaved(res, { notes: 'restricted' })
      })

      it.each([
        ['a picked entry on a members-only trial', picked, ['member']],
        ['an entry not yet picked on a trial for another breed', unpaidRegistrationWithStaticDates, ['122']],
      ])('refuses the notes of %s with 400', async (_label, stored, restrictions) => {
        entryOpen()
        givenRestricted(stored, restrictions)

        const res = await putRegistrationLabmda(constructAPIGwEvent({ ...stored, notes: 'restricted' }))

        expect(res.statusCode).toBe(400)
        expect(res.body).toContain('restricted to members or named breeds')
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })
    })

    describe('a whole registration resent on a trial day', () => {
      // What a browser holds: the official results it was sent once and the addresses as typed.
      const stored = {
        ...paidAndPicked,
        dates: [
          { date: '2021-02-10', time: 'ap' },
          { date: '2021-02-11', time: 'ap' },
        ],
      }
      const resent = {
        ...stored,
        dog: { ...stored.dog, results: [{ date: '2020-08-01', id: 'r1', result: 'NOU1', type: 'NOU' }] },
        handler: { ...stored.handler, email: ' Handler@Example.com ' },
        owner: { ...stored.owner, email: 'OWNER@example.com' },
      }

      it('answers an unchanged resend with 304', async () => {
        trialDay()
        given(stored)

        const res = await putRegistrationLabmda(constructAPIGwEvent(resent))

        expect(res.statusCode).toBe(304)
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      // The order is stored as sent, so it is a save; but no lock reads the order.
      it('saves the days resent in another order', async () => {
        trialDay()
        given(stored)

        const dates = [...stored.dates].reverse()
        expectSaved(await putRegistrationLabmda(constructAPIGwEvent({ ...resent, dates })), { dates })
      })

      // A row stored before the addresses were normalized: the save normalizes them, and that is no
      // change of the people.
      it('saves a resend of a row whose stored addresses are not normalized', async () => {
        trialDay()
        const unnormalized = { ...stored, owner: { ...stored.owner, email: ' Owner@Example.com' } }
        given(unnormalized)

        expectSaved(await putRegistrationLabmda(constructAPIGwEvent(unnormalized)), {
          owner: expect.objectContaining({ email: 'owner@example.com' }),
        })
      })

      it('saves the notes it changes', async () => {
        trialDay()
        given(stored)

        expectSaved(await putRegistrationLabmda(constructAPIGwEvent({ ...resent, notes: 'changed' })), {
          notes: 'changed',
        })
      })

      it('refuses the dog it changes with 410', async () => {
        trialDay()
        given(stored)

        expectRefused(
          await putRegistrationLabmda(constructAPIGwEvent({ ...resent, dog: { ...resent.dog, name: 'Another' } })),
          'dog'
        )
      })
    })
  })

  describe('the order of its steps', () => {
    const stored = () => storedRegistrationJson(registrationWithStaticDates)
    const unpaid = () => storedRegistrationJson(unpaidRegistrationWithStaticDates)
    const eventJson = (fields: object = {}) => ({ ...JSON.parse(JSON.stringify(eventWithStaticDates)), ...fields })
    const asOperations = (...operations: object[]) =>
      constructAPIGwEvent({ eventId: stored().eventId, id: stored().id, operations }, { method: 'PATCH' })
    const asBody = (row: object, fields: object = {}) => constructAPIGwEvent({ ...row, ...fields })
    const asNew = (fields: object = {}) => {
      const { id: _id, ...row } = unpaid()
      return constructAPIGwEvent({ ...row, ...fields })
    }

    beforeEach(() => {
      mockGetLiveEvent.mockResolvedValue(eventJson())
      mockGetRegistration.mockResolvedValue(stored())
    })
    afterEach(() => {
      mockGetLiveEvent.mockReset()
      mockGetRegistration.mockReset()
    })

    describe('what it reads, locks, writes and sends', () => {
      const release = vi.fn(async () => undefined)

      /** The calls of a mock as effects, each with its place among the calls of every mock. */
      const effectsOf = (mock: Mock, effect: string, name: (args: unknown[]) => unknown = () => '') =>
        mock.mock.invocationCallOrder.map((order, call) => ({
          effect: `${effect} ${name(mock.mock.calls[call])}`.trim(),
          order,
        }))

      const effects = () =>
        [
          ...effectsOf(mockGetLiveEvent, 'read the event'),
          ...effectsOf(mockGetRegistration, 'read the registration'),
          ...effectsOf(mockAuthorizeRegistrationAccess, 'check the edit token'),
          ...effectsOf(mockAuthorize, 'name the user'),
          ...effectsOf(mockfindExistingRegistrationToEventForDog, 'look for the dog in the event'),
          ...effectsOf(mockRepairReadyRegistrationGroups, 'repair the groups'),
          ...effectsOf(mockReadDog, 'read the dog'),
          ...effectsOf(mockReadOfficialResults, 'read the official results'),
          ...effectsOf(mockAssertRegistrationEmailsNotSuppressed, 'check the addresses'),
          ...effectsOf(mockLockRegistrationPayments, 'take the payments lock'),
          ...effectsOf(mockReleasePayments, 'release the payments lock'),
          ...effectsOf(mockLockRegistrationGroups, 'take the groups lock'),
          ...effectsOf(mockReleaseGroups, 'release the groups lock'),
          ...effectsOf(mockGetReadyRegistrationsByEventId, 'read the ready registrations'),
          ...effectsOf(mockWriteRegistration, 'write the new registration'),
          ...effectsOf(mockPatchRegistration, 'write the edit'),
          ...effectsOf(mockFixRegistrationGroups, 'reconcile the groups'),
          ...effectsOf(mockClaimNewRegistrationPostProcessing, 'claim the workflow'),
          ...effectsOf(release, 'release the workflow'),
          ...effectsOf(mockMarkNewRegistrationPhase, 'mark', ([, , , phase]) => phase),
          ...effectsOf(mockUpdateRegistrations, 'recount the event'),
          ...effectsOf(mockPublishEventCounts, 'push the counts'),
          ...effectsOf(mockPublishRegistrationPatches, 'push the registrations'),
          ...effectsOf(mockPublishPublicStartList, 'push the start list'),
          ...effectsOf(mockPublishParticipantRegistrationPatches, 'push to the entrant'),
          ...effectsOf(mockClearRegistrationEmailDeliveryStatus, 'clear the delivery status'),
          ...effectsOf(mockSES.send, 'email', ([mail]) => Object(mail).Template),
          ...effectsOf(mockUpdateRegistrationField, 'write', ([, , field]) => field),
          ...effectsOf(mockWriteAudit, 'audit', ([record]) => Object(record).messageKey),
        ]
          .sort((a, b) => a.order - b.order)
          .map(({ effect }) => effect)

      const started = ['read the event', 'name the user', 'look for the dog in the event']
      const audited = ['audit audit.messages.registrationCreated', 'mark newRegistrationAuditAt']
      const finished = ['mark newRegistrationProcessedAt', 'release the workflow']
      const emailed = [
        'clear the delivery status',
        'email registration-local-fi',
        'audit audit.messages.emailSentTo',
        'write lastEmail',
        'push the registrations',
      ]
      const opened = ['read the event', 'read the registration', 'check the edit token', 'name the user']
      const claimOf = (registration: JsonRegistration) => ({ registration, release, token: 'token' })

      it('stores a new registration that waits for its payment, and only audits it', async () => {
        mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(claimOf({ ...unpaid(), state: 'creating' }))

        const res = await putRegistrationLabmda(asNew())

        expect(res.statusCode).toBe(200)
        expect(effects()).toEqual([
          ...started,
          'read the official results',
          'check the addresses',
          'write the new registration',
          'claim the workflow',
          ...audited,
          ...finished,
        ])
      })

      it('stores a new registration under both locks, and tells of it, where the fee is paid on confirmation', async () => {
        mockGetLiveEvent.mockResolvedValue(eventJson({ paymentTime: 'confirmation' }))
        mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(claimOf({ ...unpaid(), state: 'ready' }))

        const res = await putRegistrationLabmda(asNew())

        expect(res.statusCode).toBe(200)
        expect(effects()).toEqual([
          ...started,
          'read the official results',
          'check the addresses',
          'take the payments lock',
          'look for the dog in the event',
          'take the groups lock',
          'read the ready registrations',
          'write the new registration',
          'reconcile the groups',
          'release the groups lock',
          'release the payments lock',
          'claim the workflow',
          'recount the event',
          'push the counts',
          ...audited,
          ...emailed,
          'mark newRegistrationEmailSentAt',
          'push the registrations',
          'push the start list',
          'mark newRegistrationPublishedAt',
          ...finished,
        ])
      })

      it('completes the retry of a creation without checking or storing it again', async () => {
        const first: JsonRegistration = { ...unpaid(), creationIdempotencyKey: 'key', state: 'creating' }
        mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(first)
        mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(claimOf(first))

        const res = await putRegistrationLabmda(asNew({ creationIdempotencyKey: 'key' }))

        expect(res.statusCode).toBe(200)
        expect(effects()).toEqual([...started, 'repair the groups', 'claim the workflow', ...audited, ...finished])
      })

      it('stores an edit under the groups lock, then recounts, publishes, audits and emails', async () => {
        mockGetRegistration.mockResolvedValue({ ...stored(), state: 'ready' })

        const res = await putRegistrationLabmda(asOperations({ path: ['notes'], type: 'CHANGE', value: 'changed' }))

        expect(res.statusCode).toBe(200)
        expect(effects()).toEqual([
          ...opened,
          'read the official results',
          'check the addresses',
          'take the groups lock',
          'read the ready registrations',
          'write the edit',
          'reconcile the groups',
          'release the groups lock',
          'recount the event',
          'push the counts',
          'push the registrations',
          'push the start list',
          'push to the entrant',
          'audit audit.changed',
          ...emailed,
        ])
      })

      it('looks a typed number and a typed chip up before the official results', async () => {
        const row = { ...unpaid(), dog: { ...unpaid().dog, regNo: 'OLD', rfid: 'old' } }
        const typed = { ...row.dog, regNo: 'typed', rfid: 'typed' }
        mockGetRegistration.mockResolvedValue(row)
        mockReadDog.mockResolvedValueOnce(typed).mockResolvedValueOnce(typed)

        const res = await putRegistrationLabmda(asBody(row, { dog: typed }))

        expect(res.statusCode).toBe(200)
        expect(effects().slice(0, 8)).toEqual([
          ...opened,
          'read the dog',
          'read the dog',
          'read the official results',
          'check the addresses',
        ])
      })

      it('goes no further than the official results when nothing changes', async () => {
        const res = await putRegistrationLabmda(asBody(stored()))

        expect(res.statusCode).toBe(304)
        expect(effects()).toEqual([...opened, 'read the official results'])
      })

      it('goes no further than the check of the addresses when one is refused', async () => {
        mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(new LambdaError(409, 'suppressed'))

        const res = await putRegistrationLabmda(asBody(stored(), { notes: 'changed' }))

        expect(res.statusCode).toBe(409)
        expect(effects()).toEqual([...opened, 'read the official results', 'check the addresses'])
      })
    })

    // Every refusal beside the one that follows it: a request both apply to gets the first, and the
    // same request without the first one's cause gets the second.
    describe('which refusal answers a request that several apply to', () => {
      interface Situation {
        arrange?: () => void
        event?: object
        now?: Date
        request: ReturnType<typeof constructAPIGwEvent>
        row?: JsonRegistration
      }
      type Refusal = readonly [status: number, body: string]

      /** Nothing refuses: a refusal arranged but never reached must not wait for the next request. */
      const refuseNothing = () => {
        mockAuthorizeRegistrationAccess.mockReset()
        mockAuthorize.mockReset().mockResolvedValue(null)
        mockfindExistingRegistrationToEventForDog.mockReset()
        mockAssertRegistrationEmailsNotSuppressed.mockReset().mockResolvedValue(undefined)
      }
      afterEach(refuseNothing)

      const answerTo = async ({ arrange, event, now, request, row }: Situation) => {
        refuseNothing()
        mockGetLiveEvent.mockResolvedValue(eventJson(event))
        mockGetRegistration.mockResolvedValue(row ?? stored())
        vi.setSystemTime(now ?? eventWithStaticDates.entryStartDate)
        arrange?.()
        const res = await putRegistrationLabmda(request)
        return { body: res.body ?? '', status: res.statusCode }
      }

      const noon = (day: DayKey) => addMinutes(dayStart(day, TIME_ZONE), 720)
      const closed = noon('2021-02-08')
      const dayBefore = noon('2021-02-09')
      const trialDay = noon('2021-02-10')
      const beforeEntry = addMinutes(dayStart(eventWithStaticDates.entryStartDate, TIME_ZONE), -1)
      const picked = (): JsonRegistration => ({ ...unpaid(), messagesSent: { picked: true } })
      const refuseToken = () =>
        mockAuthorizeRegistrationAccess.mockImplementationOnce(() => {
          throw new LambdaError(404, 'not found')
        })
      const refuseUser = () => mockAuthorize.mockRejectedValueOnce(new LambdaError(401, 'who is this'))
      const refuseAddress = () =>
        mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(new LambdaError(409, 'suppressed'))
      const dogInEvent = () =>
        mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({ ...unpaid(), state: 'ready' })
      const dogInEventUnderLock = () =>
        mockfindExistingRegistrationToEventForDog
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce({ ...unpaid(), state: 'ready' })

      const writeNull = { path: ['notes'], type: 'CHANGE', value: null }
      const writeProtected = { path: ['state'], type: 'CHANGE', value: 'ready' }
      const removeKept = { path: ['reserve'], type: 'REMOVE' }
      const instantDays = { dates: [{ date: '2021-02-09T22:00:00.000Z', time: 'ap' }] }
      const otherDays = { dates: [{ date: '2021-02-11', time: 'ip' }] }
      const unrunClass = { class: 'NONE' }
      const unaskedTeam = { teamEntry: { name: 'Nuuskut' } }
      const dog = (fields: object) => ({ dog: { ...unpaid().dog, ...fields } })
      const membersOnly = { restrictions: ['member'] }
      const onConfirmation = { paymentTime: 'confirmation' }

      const over: Refusal = [404, 'Not found']
      const token: Refusal = [404, 'not found']
      const nullWritten: Refusal = [400, 'patch operation writes a null']
      const protectedField: Refusal = [400, 'patch changes a protected registration field: state']
      const removedField: Refusal = [400, 'patch removes the registration field reserve']
      const user: Refusal = [401, 'who is this']
      const notOpen: Refusal = [410, 'Entry is not open']
      const duplicate: Refusal = [409, 'Dog already registered to this event']
      const incomplete: Refusal = [400, 'registration data is incomplete']
      const days: Refusal = [400, 'every day must be a day as yyyy-MM-dd']
      const contentLocked: Refusal = [410, 'the entry can no longer be edited']
      const cancelClosed: Refusal = [410, 'the entry can no longer be cancelled']
      const sectionLocked: Refusal = [410, 'the entry section can no longer be changed']
      const invalidClass: Refusal = [400, 'invalidClass']
      const invalidTeam: Refusal = [400, 'invalidTeamEntry']
      const regNo: Refusal = [400, "dog.regNo is not in its registry's form"]
      const chip: Refusal = [400, 'dog.rfid must be 15 digits']
      const restricted: Refusal = [400, 'restricted to members or named breeds']
      const suppressed: Refusal = [409, 'suppressed']
      const unchanged: Refusal = [304, '']

      it.each<[string, Refusal, Situation, Refusal, Situation]>([
        [
          'a trial that is over before the edit token',
          over,
          { arrange: refuseToken, now: noon('2021-02-12'), request: asOperations(writeNull) },
          token,
          { arrange: refuseToken, request: asOperations(writeNull) },
        ],
        [
          'the edit token before the operations',
          token,
          { arrange: refuseToken, request: asOperations(writeNull) },
          nullWritten,
          { request: asOperations(writeNull) },
        ],
        [
          'a null written before a protected field',
          nullWritten,
          { request: asOperations(writeNull, writeProtected) },
          protectedField,
          { request: asOperations(writeProtected) },
        ],
        [
          'a protected field before a removed one',
          protectedField,
          { request: asOperations(writeProtected, removeKept) },
          removedField,
          { request: asOperations(removeKept) },
        ],
        [
          'the operations before the user is named',
          removedField,
          { arrange: refuseUser, request: asOperations(removeKept) },
          user,
          { arrange: refuseUser, request: asOperations({ path: ['notes'], type: 'CHANGE', value: 'changed' }) },
        ],
        [
          'the user before the closed entry',
          user,
          { arrange: refuseUser, now: beforeEntry, request: asNew() },
          notOpen,
          { now: beforeEntry, request: asNew() },
        ],
        [
          'the closed entry before a dog already entered',
          notOpen,
          { now: beforeEntry, request: asNew() },
          duplicate,
          { arrange: dogInEvent, request: asNew() },
        ],
        [
          'a dog already entered before an incomplete body',
          duplicate,
          { arrange: dogInEvent, request: asNew({ notes: undefined }) },
          incomplete,
          { request: asNew({ notes: undefined }) },
        ],
        [
          'an incomplete body before its days',
          incomplete,
          { request: asNew({ ...instantDays, notes: undefined }) },
          days,
          { request: asNew(instantDays) },
        ],
        [
          'the days before an entry closed for edits',
          days,
          { now: closed, request: asBody(stored(), instantDays) },
          contentLocked,
          { now: closed, request: asBody(stored(), otherDays) },
        ],
        [
          'an entry closed for edits before a closed cancellation',
          contentLocked,
          { now: dayBefore, request: asBody(stored(), { cancelled: true, notes: 'changed' }) },
          cancelClosed,
          { now: dayBefore, request: asBody(stored(), { cancelled: true }) },
        ],
        [
          'a closed cancellation before a locked section',
          cancelClosed,
          { now: trialDay, request: asBody(stored(), { ...otherDays, cancelled: true }) },
          sectionLocked,
          { now: trialDay, request: asBody(stored(), otherDays) },
        ],
        [
          'a locked section before a class the event does not run',
          sectionLocked,
          { request: asBody(picked(), unrunClass), row: picked() },
          invalidClass,
          { request: asBody(unpaid(), unrunClass), row: unpaid() },
        ],
        [
          'the class before the team',
          invalidClass,
          { request: asNew({ ...unaskedTeam, ...unrunClass }) },
          invalidTeam,
          { request: asNew(unaskedTeam) },
        ],
        [
          'the team before the registration number',
          invalidTeam,
          { request: asNew({ ...unaskedTeam, ...dog({ regNo: 'typed' }) }) },
          regNo,
          { request: asNew(dog({ regNo: 'typed' })) },
        ],
        [
          'the registration number before the chip',
          regNo,
          { request: asNew(dog({ regNo: 'typed', rfid: 'typed' })) },
          chip,
          { request: asNew(dog({ rfid: 'typed' })) },
        ],
        [
          'the chip before the restrictions',
          chip,
          { event: membersOnly, request: asNew(dog({ rfid: 'typed' })) },
          restricted,
          { event: membersOnly, request: asNew() },
        ],
        [
          'the restrictions before nothing having changed',
          restricted,
          { event: membersOnly, request: asBody(unpaid()), row: unpaid() },
          unchanged,
          { request: asBody(unpaid()), row: unpaid() },
        ],
        [
          'nothing having changed before a refused address',
          unchanged,
          { arrange: refuseAddress, request: asBody(stored()) },
          suppressed,
          { arrange: refuseAddress, request: asBody(stored(), { notes: 'changed' }) },
        ],
        [
          'a refused address before a dog entered meanwhile',
          suppressed,
          { arrange: refuseAddress, event: onConfirmation, request: asNew() },
          duplicate,
          { arrange: dogInEventUnderLock, event: onConfirmation, request: asNew() },
        ],
      ])('%s', async (_order, [status, body], both, [nextStatus, nextBody], next) => {
        const first = await answerTo(both)
        expect(first.status).toBe(status)
        expect(first.body).toContain(body)

        const second = await answerTo(next)
        expect(second.status).toBe(nextStatus)
        expect(second.body).toContain(nextBody)

        expect(mockWriteRegistration).not.toHaveBeenCalled()
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })
    })
  })
})
