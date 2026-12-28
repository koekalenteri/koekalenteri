import type { Mock } from 'vitest'
import type {
  DayKey,
  JsonConfirmedEvent,
  JsonDog,
  JsonRegistration,
  JsonTestResult,
  Patch,
  Registration,
} from '../../types'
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
import { isPatchOperationRequest } from '../../lib/patch'
import { GROUP_KEY_RESERVE, registrationActor } from '../../lib/registration'
import { registrationBodySchema } from '../../lib/schema/registration'
import { patchMerge } from '../../lib/utils'
import { finnishDayOf, legacyDayValue } from '../../test-utils/finnishDays'
import { CONFIG } from '../config'
import { ISO8601DateTimeRE } from '../test-utils/constants'
import { storedRegistrationJson } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'
import { httpError, LambdaError } from './lambda'
import { validateBody } from './request'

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

vi.doMock('./event', () => ({
  fixRegistrationGroups: mockFixRegistrationGroups,
  lockRegistrationGroups: mockLockRegistrationGroups,
  lockRegistrationPayments: mockLockRegistrationPayments,
  repairReadyRegistrationGroups: mockRepairReadyRegistrationGroups,
  updateRegistrations: mockUpdateRegistrations,
}))

const mockPublishEventCounts = vi.fn()
const mockPublishParticipantRegistrationPatches = vi.fn()
// Nobody has the public start list open.
const mockPublishPublicStartList = vi.fn()
vi.doMock('./ws/actions', () => ({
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
vi.doMock('./repositories/dogRepository', () => ({
  readDog: mockReadDog,
  readOfficialResults: mockReadOfficialResults,
}))

vi.doMock('./audit', async () => ({
  ...(await vi.importActual<typeof import('./audit')>('./audit')),
  audit: async (item: unknown) => mockWriteAudit(item),
  auditStrict: async (item: unknown) => mockWriteAudit(item),
}))

// Outside prod mail goes to staff only; nobody is staff unless a test says so (KOE-1469).
vi.doMock('./repositories/userRepository', () => ({
  queryUsersByEmail: mockQueryUsersByEmail,
}))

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

const mockClearRegistrationEmailDeliveryStatus = vi.fn()
const mockUpdateRegistrationField = vi.fn()
vi.doMock('./repositories/registrationRepository', () => ({
  claimNewRegistrationPostProcessing: mockClaimNewRegistrationPostProcessing,
  clearRegistrationEmailDeliveryStatus: mockClearRegistrationEmailDeliveryStatus,
  markNewRegistrationPhase: mockMarkNewRegistrationPhase,
  updateRegistrationField: mockUpdateRegistrationField,
  writeRegistration: mockWriteRegistration,
}))

const libRegistration = await import('./registration')

vi.doMock('./registration', () => ({
  ...libRegistration,
  findExistingRegistrationToEventForDog: mockfindExistingRegistrationToEventForDog,
  getReadyRegistrationsByEventId: mockGetReadyRegistrationsByEventId,
  patchRegistration: mockPatchRegistration,
}))

const libEmailSuppression = await import('./emailSuppression')
vi.doMock('./emailSuppression', () => ({
  ...libEmailSuppression,
  assertRegistrationEmailsNotSuppressed: mockAssertRegistrationEmailsNotSuppressed,
}))

const { participantRegistrationRequest, saveParticipantRegistration } = await import('./participantRegistration')

const origin = 'https://koekalenteri.snj.fi'

const place = {
  date: eventWithStaticDates.startDate,
  key: `${eventWithStaticDates.startDate}-ap`,
  number: 1,
  time: 'ap' as const,
}
/** A place the entrant has been told of: what a confirmation asks for (KOE-1791). */
const notifiedPlace = { group: place, messagesSent: { picked: true } }

/** The trial, and the stored registration a request with an id edits: what the handler reads first. */
let confirmedEvent: JsonConfirmedEvent
let existing: JsonRegistration | undefined

interface Answer {
  /** What came of the request: the status it was refused with, or whether the save stored anything. */
  outcome: number | 'saved' | 'unchanged'
  refusal?: unknown
  saved?: Awaited<ReturnType<typeof saveParticipantRegistration>>
}

/**
 * A request's body, operations or a registration, taken through both steps as PutRegistration takes
 * it, its shape checked: only one with an id has a stored row.
 */
const save = async (message: object): Promise<Answer> => {
  const body: Patch<JsonRegistration> = JSON.parse(JSON.stringify(message))
  const eventId = body.eventId ?? ''
  const id = body.id ?? ''
  const stored = id ? existing : undefined
  try {
    validateBody(registrationBodySchema, body)
    const request = isPatchOperationRequest(body)
      ? participantRegistrationRequest({ eventId, id }, { eventId, id, operations: body.operations }, stored)
      : participantRegistrationRequest(
          libEmailSuppression.normalizeRegistrationEmails(libRegistration.publicRegistrationPatch(body, Boolean(id))),
          undefined,
          stored
        )
    const { registration } = request
    const saved = await saveParticipantRegistration({
      confirmedEvent,
      existing: stored,
      origin,
      request,
      timestamp: new Date().toISOString(),
      user: registrationActor(stored ? patchMerge(stored, registration) : registration),
    })
    return { outcome: saved ? 'saved' : 'unchanged', saved }
  } catch (error) {
    if (error instanceof LambdaError) return { outcome: error.status, refusal: error.body ?? error.error }
    throw error
  }
}

describe('participantRegistration', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)

  // These tests are about the mail itself; outside prod it would go to staff only (KOE-1469)
  const stageName = CONFIG.stageName
  beforeAll(() => {
    vi.useFakeTimers()
    CONFIG.stageName = 'prod'
  })
  beforeEach(() => {
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = undefined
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

  it('should do happy path for new registration', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...registration } = registrationWithStaticDates
    const res = await save({
      ...registration,
      handler: { ...registration.handler, email: ' Handler@Example.com ' },
      owner: { ...registration.owner, email: ' Owner@Example.com ' },
      payer: { ...registration.payer, email: ' Payer@Example.com ' },
      state: 'ready',
    })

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

    expect(res.outcome).toBe('saved')
    expect(res.saved?.editToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('audits a warning when a new registration has dates outside its class days', async () => {
    vi.setSystemTime(eventWithStaticDatesAnd3Classes.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDatesAnd3Classes))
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

    const res = await save(mismatching)

    expect(res.outcome).toBe('saved')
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

  it('should send email for new registration when paymentTime is confirmation', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' }
    confirmedEvent = JSON.parse(JSON.stringify(eventWithConfirmationPayment))
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce({
      registration: { ...registrationWithStaticDates, state: 'ready' },
      release: async () => undefined,
      token: 'test-token',
    })
    const res = await save({ ...registrationWithStaticDates, id: undefined })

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
    expect(mockSES.send).toHaveBeenCalledTimes(1)
    expect(mockFixRegistrationGroups).toHaveBeenCalledTimes(1)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
      eventWithConfirmationPayment.id,
      [expect.objectContaining({ id: registrationWithStaticDates.id })],
      'org-1'
    )

    expect(res.outcome).toBe('saved')
  })

  it('rejects a concurrent confirmation-time create that wins after the initial duplicate check', async () => {
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' as const }
    confirmedEvent = JSON.parse(JSON.stringify(eventWithConfirmationPayment))
    mockfindExistingRegistrationToEventForDog
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...storedRegistrationJson(registrationWithStaticDates), state: 'ready' })

    const res = await save({ ...registrationWithStaticDates, creationIdempotencyKey: 'new-key', id: undefined })

    expect(res.outcome).toBe(409)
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
    confirmedEvent = JSON.parse(JSON.stringify(eventWithConfirmationPayment))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)

    const res = await save(request)

    expect(res.outcome).toBe(409)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('resumes a same-key confirmation-time create that wins while waiting for the lock', async () => {
    const eventWithConfirmationPayment = { ...eventWithStaticDates, paymentTime: 'confirmation' as const }
    const request = { ...registrationWithStaticDates, creationIdempotencyKey: 'same-key', id: undefined }
    const winner = {
      ...JSON.parse(JSON.stringify(request)),
      id: 'winning-registration',
      state: 'ready',
    }
    confirmedEvent = JSON.parse(JSON.stringify(eventWithConfirmationPayment))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(undefined).mockResolvedValueOnce(winner)
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const res = await save(request)

    expect(res.outcome).toBe('saved')
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(res.saved?.registration.id).toBe(winner.id)
    expect(res.saved?.editToken).toBe(libRegistration.getRegistrationEditToken(winner))
  })

  it('should reject new registration with suppressed email address', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(
      httpError(409, {
        email: 'owner@example.com',
        error: 'emailSuppressed',
        reason: 'smtp; 550 user unknown',
      })
    )

    const res = await save({ ...registrationWithStaticDates, id: undefined, state: 'ready' })

    expect(mockAssertRegistrationEmailsNotSuppressed).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({ email: 'owner@example.com' }),
      }),
      undefined
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(res.outcome).toBe(409)
    expect(res.refusal).toEqual({
      email: 'owner@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
  })

  it('should reject updated registration with suppressed email address', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(
      httpError(409, {
        email: 'handler@example.com',
        error: 'emailSuppressed',
        reason: 'smtp; 550 user unknown',
      })
    )

    const res = await save({
      ...registrationWithStaticDates,
      handler: { ...registrationWithStaticDates.handler, email: ' Handler@Example.com ' },
      notes: 'updated notes',
    })

    expect(mockAssertRegistrationEmailsNotSuppressed).toHaveBeenCalledWith(
      expect.objectContaining({
        handler: expect.objectContaining({ email: 'handler@example.com' }),
        notes: 'updated notes',
      }),
      existingJson
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(res.outcome).toBe(409)
    expect(res.refusal).toEqual({
      email: 'handler@example.com',
      error: 'emailSuppressed',
      reason: 'smtp; 550 user unknown',
    })
  })

  it('should clear email delivery status from the saved registration after sending update email', async () => {
    const existingJson = {
      ...storedRegistrationJson(registrationWithStaticDates),
      emailDeliveryStatus: {
        at: '2026-05-27T10:00:00.000Z',
        email: 'handler@example.com',
        status: 'bounce' as const,
      },
    }
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      ...registrationWithStaticDates,
      notes: 'updated notes',
    })

    expect(res.outcome).toBe('saved')
    expect(res.saved?.registration).not.toHaveProperty('emailDeliveryStatus')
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
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      ...registrationWithStaticDates,
      handler: null,
      notes: 'updated notes',
    })

    expect(mockSES.send).not.toHaveBeenCalled()
    expect(res.outcome).toBe('saved')
    expect(res.saved?.registration).not.toHaveProperty('emailDeliveryStatus')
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
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    const res = await save({ ...registrationWithStaticDates, cancelled: true, cancelReason })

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

    expect(res.outcome).toBe('saved')
  })

  it('should notify secretary when cancelling from reserve and it was notified', async () => {
    vi.setSystemTime(addMinutes(eventWithStaticDates.entryStartDate, 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: GROUP_KEY_RESERVE, number: 2 },
    }
    const existingJson = storedRegistrationJson({ ...registration, reserveNotified: 2 })

    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({ ...registration, cancelled: true })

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

    expect(res.outcome).toBe('saved')
  })

  it('should notify secretary when cancelling from reserve and it was not notified', async () => {
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: GROUP_KEY_RESERVE, number: 2 },
    }
    const existingJson = storedRegistrationJson({ ...registration, reserveNotified: undefined })

    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({ ...registration, cancelled: true })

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

    expect(res.outcome).toBe('saved')
  })

  it('should notify secretary when cancelling from participants', async () => {
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    const registration: Registration = {
      ...registrationWithStaticDates,
      group: { key: 'participants-1', number: 2 },
    }
    const existingJson = storedRegistrationJson(registration)

    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({ ...registration, cancelled: true })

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

    expect(res.outcome).toBe('saved')
  })

  // A cleared result picker leaves a hand-entered result with no date, and the schema allows it: the
  // save goes through, and the result does not count (KOE-1548).
  it('saves a registration with a hand-entered result that has no date', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    const undated = { class: 'ALO', id: 'm1', judge: 'J', location: 'L', result: 'ALO1', type: 'NOME-B' }
    const res = await save({ ...registrationWithStaticDates, results: [undated] })

    expect(res.outcome).toBe('saved')
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      eventWithStaticDates.id,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ results: [undated] })
    )
  })

  it('should do happy path for updating registration', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    const updatedRegistration = { ...registrationWithStaticDates, notes: 'updated notes' }
    const res = await save(updatedRegistration)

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

    expect(res.outcome).toBe('saved')
  })

  it('should merge partial patch payloads before diffing and saving', async () => {
    const existingJson = storedRegistrationJson(unpaidRegistrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      dog: { name: 'Patched dog name' },
      eventId: eventWithStaticDates.id,
      id: unpaidRegistrationWithStaticDates.id,
      notes: 'patched notes',
    })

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
    expect(res.outcome).toBe('saved')
  })

  it('applies array patch operations without changing dates into an object', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      eventId: existingJson.eventId,
      id: existingJson.id,
      operations: [{ path: ['dates', 0, 'time'], type: 'CHANGE', value: 'ip' }],
    })

    expect(res.outcome).toBe('saved')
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
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = structuredClone(existingJson)

    const res = await save({
      eventId: existingJson.eventId,
      id: existingJson.id,
      operations: [
        { path: ['cancelled'], type: 'REMOVE' },
        { path: ['cancelReason'], type: 'REMOVE' },
        { path: ['notes'], type: 'CHANGE', value: 'patched notes' },
      ],
    })

    expect(res.outcome).toBe('saved')
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      existingJson.eventId,
      existingJson.id,
      existingJson,
      expect.objectContaining({ cancelled: true, cancelReason: 'sick', notes: 'patched notes' })
    )
  })

  it('rejects patch operations for non-public fields', async () => {
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      eventId: existingJson.eventId,
      id: existingJson.id,
      operations: [{ path: ['qualifyingResults', 0], type: 'CREATE', value: { result: 'VOI1' } }],
    })

    expect(res.outcome).toBe(400)
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  // KOE-1587: a day is sent as a key; the same day as an instant is refused, not read as no change.
  it("refuses an entry's day sent as an instant", async () => {
    const stored: JsonRegistration = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = stored

    const res = await save({
      ...stored,
      dates: stored.dates.map(({ date, time }) => ({ date: dayStart(date, TIME_ZONE).toISOString(), time })),
    })

    expect(res.outcome).toBe(400)
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('should do happy path for confirming registration', async () => {
    const existingJson = { ...storedRegistrationJson(registrationWithStaticDates), ...notifiedPlace }
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    const res = await save({ ...registrationWithStaticDates, confirmed: true })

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

    expect(res.outcome).toBe('saved')
  })

  it('should not save already confirmed registration when nothing actually changes', async () => {
    const existingJson = JSON.parse(JSON.stringify({ ...registrationWithStaticDates, confirmed: true }))
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({ ...registrationWithStaticDates, confirmed: true })

    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()

    expect(res.outcome).toBe('unchanged')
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
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = stored

      const res = await save(withDate(stored, legacyDayValue(value)))

      expect(res.outcome).toBe(400)
    }
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('should not send secretary email on cancellation if secretary has no email', async () => {
    const eventWithoutSecretaryEmail = {
      ...eventWithStaticDates,
      contactInfo: { secretary: { name: 'Testi Testinen' } },
    }
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithoutSecretaryEmail))
    // The notice goes by the event as recounted after the save.
    mockUpdateRegistrations.mockResolvedValueOnce(
      JSON.parse(JSON.stringify({ ...eventWithoutSecretaryEmail, organizer: { id: 'org-1' } }))
    )
    existing = existingJson
    const res = await save({ ...registrationWithStaticDates, cancelled: true })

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
    expect(res.outcome).toBe('saved')
  })

  // KOE-1791: the place message stays on the row when the dog leaves the place, so it alone gives nothing to confirm.
  describe('confirming a place (KOE-1791)', () => {
    const reserve = { key: GROUP_KEY_RESERVE, number: 1 }
    const told = { messagesSent: { picked: true } }
    const patch = (...paths: string[]) => ({
      eventId: registrationWithStaticDates.eventId,
      id: registrationWithStaticDates.id,
      operations: paths.map((path) => ({ path: [path], type: 'CREATE', value: true })),
    })
    const store = (fields: Partial<JsonRegistration>) => {
      existing = { ...storedRegistrationJson(registrationWithStaticDates), ...fields }
    }

    it.each<[string, Partial<JsonRegistration>]>([
      ['a dog moved to the reserve', { ...told, group: reserve }],
      ['a dog without a group', told],
      ['a cancelled dog', { ...told, cancelled: true, group: { key: 'cancelled', number: 1 } }],
      ['a cancelled dog whose group still names a place', { ...told, cancelled: true, group: place }],
      ['a dog whose place message has not gone out', { group: place }],
    ])('refuses the confirmation of %s with 410 and stores nothing', async (_label, fields) => {
      for (const request of [patch('confirmed'), { ...registrationWithStaticDates, ...fields, confirmed: true }]) {
        store(fields)
        const res = await save(request)

        expect(res.outcome).toBe(410)
        expect(res.refusal).toMatchObject({ error: 'placeNotHeld' })
      }
      expect(mockPatchRegistration).not.toHaveBeenCalled()
      expect(mockSES.send).not.toHaveBeenCalled()
      expect(mockWriteAudit).not.toHaveBeenCalled()
    })

    it.each(['cancelled', 'invitationRead'])(
      'refuses a request of a reserve that confirms and sets %s as a whole',
      async (flag) => {
        store({ ...told, group: reserve })

        expect((await save(patch('confirmed', flag))).outcome).toBe(410)
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      }
    )

    it('saves the confirmation of a dog in a place, also one back from the reserve', async () => {
      store({ ...told, group: place, reserveNotified: 1 })

      const res = await save(patch('confirmed'))

      expect(res.outcome).toBe('saved')
      expect(res.saved?.registration).toMatchObject({ confirmed: true, group: place })
    })

    it('answers a resent confirmation of a reserve confirmed earlier as unchanged', async () => {
      store({ ...told, confirmed: true, group: reserve })

      expect((await save({ ...registrationWithStaticDates, confirmed: true })).outcome).toBe('unchanged')
    })

    it('lets a reserve cancel', async () => {
      store({ ...told, group: reserve })

      expect((await save(patch('cancelled'))).outcome).toBe('saved')
    })
  })

  it('should not fail if secretary email fails', async () => {
    const error = new Error('test error')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    mockSES.send.mockImplementationOnce(() => Promise.resolve()) // first send is for user
    mockSES.send.mockImplementationOnce(() => Promise.reject(error)) // second send is for secretary
    const existingJson = storedRegistrationJson(registrationWithStaticDates)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson
    const res = await save({ ...registrationWithStaticDates, cancelled: true })
    expect(res.outcome).toBe('saved')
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
    confirmedEvent = {
      ...JSON.parse(JSON.stringify(eventWithStaticDates)),
      invitationAttachment: 'current-attachment',
    }
    existing = existingJson
    const res = await save({ ...registrationWithStaticDates, invitationRead: true })
    expect(res.outcome).toBe('saved')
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
    confirmedEvent = {
      ...JSON.parse(JSON.stringify(eventWithStaticDates)),
      invitationAttachment: 'new-attachment',
    }
    existing = existingJson

    const res = await save({ ...registrationWithStaticDates, invitationRead: true })

    expect(res.outcome).toBe('saved')
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      registrationWithStaticDates.eventId,
      registrationWithStaticDates.id,
      existingJson,
      expect.objectContaining({ invitationAttachmentRead: 'new-attachment' })
    )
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
      group: place,
      invitationAttachmentSent: 'sent-attachment',
      messagesSent: { invitation: true, picked: true },
    })
    const patch = (fields: object) => ({
      eventId: registrationWithStaticDates.eventId,
      id: registrationWithStaticDates.id,
      ...fields,
    })

    beforeEach(() => {
      vi.setSystemTime(now)
      confirmedEvent = event()
      existing = existingJson()
    })

    it('refuses an edit of what the entry says with 410', async () => {
      const res = await save(patch({ notes: 'late edit' }))

      expect(res.outcome).toBe(410)
      expect(res.refusal).toEqual({ message: 'Gone: the entry can no longer be edited' })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    it('refuses an edit that comes with a cancellation', async () => {
      const res = await save(patch({ cancelled: true, notes: 'late edit' }))

      expect(res.outcome).toBe(410)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })

    it.each([
      ['a confirmation', { confirmed: true }],
      ['an invitation read', { invitationRead: true }],
    ] as const)('saves %s', async (_kind, fields) => {
      const res = await save(patch(fields))

      expect(res.outcome).toBe('saved')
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
      const res = await save({ ...registrationWithStaticDates, confirmed: true })

      expect(res.outcome).toBe('saved')
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        registrationWithStaticDates.eventId,
        registrationWithStaticDates.id,
        existingJson(),
        expect.objectContaining({ confirmed: true })
      )
    })

    // The save normalizes the stored addresses by itself, and that is no edit of the participant's.
    it('saves a confirmation sent as operations of a row whose stored addresses are not normalized', async () => {
      const handler = { ...registrationWithStaticDates.handler, email: ' Handler@Example.com' }
      existing = storedRegistrationJson({ ...existingJson(), handler })

      const res = await save(patch({ operations: [{ path: ['confirmed'], type: 'CREATE', value: true }] }))

      expect(res.outcome).toBe('saved')
    })

    it('refuses an edit sent as the whole registration with 410', async () => {
      const res = await save({ ...registrationWithStaticDates, confirmed: true, notes: 'late edit' })

      expect(res.outcome).toBe(410)
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  // The participant cancels their own entry until the Finnish day before the trial begins; from then on
  // the dog is expected, and only the secretary takes it off the list. The API refuses what the list
  // page does not offer, as the operations and as the whole registration alike (KOE-1590).
  describe('cancelling', () => {
    const startOf = (day: DayKey) => dayStart(day, TIME_ZONE)
    const trialStart = finnishDayOf(eventWithStaticDates.startDate)
    const asPatch = () => ({
      cancelled: true,
      cancelReason: 'sick',
      eventId: registrationWithStaticDates.eventId,
      id: registrationWithStaticDates.id,
    })
    const asWhole = () => ({ ...registrationWithStaticDates, cancelled: true, cancelReason: 'sick' })

    beforeEach(() => {
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = storedRegistrationJson(registrationWithStaticDates)
    })

    it.each([
      ['as the operations', asPatch],
      ['as the whole registration', asWhole],
    ])('saves a cancellation sent %s on the last minute of the second day before the trial', async (_kind, request) => {
      vi.setSystemTime(addMinutes(startOf(addDays(trialStart, -1)), -1))

      const res = await save(request())

      expect(res.outcome).toBe('saved')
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

      const res = await save(request())

      expect(res.outcome).toBe(410)
      expect(res.refusal).toEqual({ message: 'Gone: the entry can no longer be cancelled' })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    })
  })

  // The entry's own class decides, not the event's state: ALO has been judged on the first day while
  // AVO still runs on the second (KOE-1584).
  it.each([
    ['ALO', 410],
    ['AVO', 'saved'],
  ] as const)(
    'answers an edit of an entry in %s once ALO has ended with %s (KOE-1584)',
    async (eventClass, outcome) => {
      vi.setSystemTime(addMinutes(dayStart(eventWithStaticDatesAndClass.startDate, TIME_ZONE), 720))
      confirmedEvent = {
        ...JSON.parse(JSON.stringify(eventWithStaticDatesAndClass)),
        classes: [
          { class: 'ALO', date: '2021-02-10', state: 'ended' },
          { class: 'AVO', date: '2021-02-11', state: 'started' },
        ],
        state: 'started',
      }
      const existingJson = storedRegistrationJson({ ...registrationWithStaticDatesAndClass, class: eventClass })
      existing = existingJson

      const res = await save({ eventId: existingJson.eventId, id: existingJson.id, notes: 'judged or not' })

      expect(res.outcome).toBe(outcome)
      if (outcome === 410) expect(mockPatchRegistration).not.toHaveBeenCalled()
      else
        expect(mockPatchRegistration).toHaveBeenCalledWith(
          existingJson.eventId,
          existingJson.id,
          existingJson,
          expect.objectContaining({ notes: 'judged or not' })
        )
    }
  )

  it('saves an edit of what the entry says on the second day of a started trial (KOE-1584)', async () => {
    vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.endDate, TIME_ZONE), 720))
    confirmedEvent = { ...JSON.parse(JSON.stringify(eventWithStaticDates)), state: 'started' }
    existing = storedRegistrationJson(registrationWithStaticDates)

    const res = await save({
      eventId: registrationWithStaticDates.eventId,
      id: registrationWithStaticDates.id,
      notes: 'day two',
    })

    expect(res.outcome).toBe('saved')
    expect(mockPatchRegistration).toHaveBeenCalledWith(
      registrationWithStaticDates.eventId,
      registrationWithStaticDates.id,
      storedRegistrationJson(registrationWithStaticDates),
      expect.objectContaining({ notes: 'day two' })
    )
  })

  it('does not expose an existing registration for a duplicate submission', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce(storedRegistrationJson(registrationWithStaticDates))

    const res = await save({ ...registrationWithStaticDates, id: undefined })

    expect(res.outcome).toBe(409)
    expect(res.refusal).toEqual({ cancelled: false, message: 'Conflict: Dog already registered to this event' })
  })

  it('returns a specific conflict for another creation while payment is in progress', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      creationIdempotencyKey: 'original-key',
      state: 'creating',
    })

    const res = await save({
      ...registrationWithStaticDates,
      creationIdempotencyKey: 'different-key',
      id: undefined,
    })

    expect(res.outcome).toBe(409)
    expect(res.refusal).toEqual({
      error: 'paymentInProgress',
      message: 'Conflict: A payment for this dog is in progress. Please try again in a few minutes.',
    })
  })

  it('resumes a duplicate creation only when its idempotency key matches', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      creationIdempotencyKey: 'secret-create-key',
    })

    const res = await save({
      ...registrationWithStaticDates,
      creationIdempotencyKey: 'secret-create-key',
      id: undefined,
    })

    expect(res.outcome).toBe('saved')
  })

  it('returns a concurrent idempotent retry while the original request holds the workflow lease', async () => {
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    mockfindExistingRegistrationToEventForDog.mockResolvedValueOnce({
      ...storedRegistrationJson(registrationWithStaticDates),
      creationIdempotencyKey: 'secret-create-key',
    })
    mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(undefined)

    const res = await save({
      ...registrationWithStaticDates,
      creationIdempotencyKey: 'secret-create-key',
      id: undefined,
    })

    expect(res.outcome).toBe('saved')
    expect(mockMarkNewRegistrationPhase).not.toHaveBeenCalled()
  })

  it('should return 410 when creating new registration before entry window opens', async () => {
    // Move current time 1 minute before entryStartDate
    vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.entryStartDate, TIME_ZONE), -1))

    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    const res = await save({ ...registrationWithStaticDates, id: undefined })

    expect(res.outcome).toBe(410)
    expect(res.refusal).toMatchObject({ message: expect.stringContaining('Entry is not open') })

    // No writes or side effects should occur
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  it('should return 410 when creating new registration after entry window closes', async () => {
    // Move current time 1 minute after entryEndDate
    vi.setSystemTime(addMinutes(dayEnd(eventWithStaticDates.entryEndDate, TIME_ZONE), 1))

    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    const res = await save({ ...registrationWithStaticDates, id: undefined })

    expect(res.outcome).toBe(410)
    expect(res.refusal).toMatchObject({ message: expect.stringContaining('Entry is not open') })

    // No writes or side effects should occur
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockUpdateRegistrations).not.toHaveBeenCalled()
    expect(mockSES.send).not.toHaveBeenCalled()
    expect(mockWriteAudit).not.toHaveBeenCalled()
  })

  // KOE-525: the entry restrictions (KOE-524) gate the API as they gate the form. The mock dog is a
  // curly coated retriever (110) and nobody on the mock registration is a member.
  it('should return 400 when a new registration meets none of the entry restrictions', async () => {
    confirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member', '122'] }))
    const res = await save({ ...registrationWithStaticDates, id: undefined })

    expect(res.outcome).toBe(400)
    expect(res.refusal).toMatchObject({ message: expect.stringContaining('restricted to members or named breeds') })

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
    confirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member', '122'] }))
    const res = await save({ ...registration, id: undefined })

    expect(res.outcome).toBe('saved')
    expect(mockWriteRegistration).toHaveBeenCalledTimes(1)
  })

  it('should return 400 when an update no longer meets the entry restrictions', async () => {
    confirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, restrictions: ['member'] }))
    existing = JSON.parse(
      JSON.stringify({
        ...unpaidRegistrationWithStaticDates,
        owner: { ...unpaidRegistrationWithStaticDates.owner, membership: true },
      })
    )
    const res = await save({
      ...unpaidRegistrationWithStaticDates,
      owner: { ...unpaidRegistrationWithStaticDates.owner, membership: false },
    })

    expect(res.outcome).toBe(400)
    expect(res.refusal).toMatchObject({ message: expect.stringContaining('restricted to members or named breeds') })
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockPatchRegistration).not.toHaveBeenCalled()
  })

  it('derives qualification on the backend while preserving a valid selected cost', async () => {
    const existingJson = JSON.parse(JSON.stringify({ ...unpaidRegistrationWithStaticDates, qualifies: false }))
    confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    existing = existingJson

    const res = await save({
      eventId: unpaidRegistrationWithStaticDates.eventId,
      id: unpaidRegistrationWithStaticDates.id,
      notes: 'qualification recalculated',
      qualifies: false,
      selectedCost: 'normal',
    })

    expect(res.outcome).toBe('saved')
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
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
    })

    it('does not qualify a dog on results the request carries when the dog table holds none', async () => {
      const res = await save({ ...entry, state: 'ready' })

      expect(res.outcome).toBe('saved')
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

      const res = await save({ ...entry, dog: { ...entry.dog, results: [] }, state: 'ready' })

      expect(res.outcome).toBe('saved')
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
      confirmedEvent = derbyEvent()

      const res = await save({ ...entry, class: 'DERBY', state: 'ready' })

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ class: 'DERBY' }))
    })

    it.each([
      ['an official class beside the own ones', 'ALO'],
      ['a code the event does not have', 'YKS'],
    ])('refuses an entry in %s', async (_name, eventClass) => {
      confirmedEvent = derbyEvent()

      const res = await save({ ...entry, class: eventClass, state: 'ready' })

      expect(res.outcome).toBe(400)
      expect(res.refusal).toMatchObject({ error: 'invalidClass' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })
  })

  // KOE-1721: the team a participant names at entry, written only where the event asks for one.
  describe('the team named at entry (KOE-1721)', () => {
    const { id: _1, paidAmount: _2, paidAt: _3, paymentStatus: _4, ...entry } = registrationWithStaticDatesAndClass
    const asking = (askAtEntry: boolean) => {
      const event = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
      confirmedEvent = { ...event, teamCompetition: { askAtEntry } }
    }

    beforeEach(() => {
      vi.setSystemTime(eventWithStaticDatesAndClass.entryStartDate)
    })

    it('stores the team of a new entry, its name tidied, where the event asks for one', async () => {
      asking(true)

      const res = await save({ ...entry, state: 'ready', teamEntry: { name: '  Savon   Nuuskut 1 ' } })

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ teamEntry: { name: 'Savon Nuuskut 1' } })
      )
    })

    it.each([
      ['an event that does not ask for one', false, { name: 'Savon Nuuskut 1' }, 'notAsked'],
      ['no name', true, { name: ' ' }, 'noName'],
    ])('refuses a team named on %s', async (_name, askAtEntry, teamEntry, error) => {
      asking(askAtEntry)

      const res = await save({ ...entry, state: 'ready', teamEntry })

      expect(res.outcome).toBe(400)
      expect(res.refusal).toMatchObject({ error: 'invalidTeamEntry', reason: error })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // KOE-1759: a tab on the 2.2.0 bundle still sends the first-team mark; the save takes the name alone.
    it('stores the name alone', async () => {
      asking(true)

      const res = await save({ ...entry, state: 'ready', teamEntry: { extra: 'x', name: 'Ykkönen', primary: true } })

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(expect.objectContaining({ teamEntry: { name: 'Ykkönen' } }))
    })

    it('refuses a name longer than a team name may be', async () => {
      asking(true)

      const res = await save({ ...entry, state: 'ready', teamEntry: { name: 'N'.repeat(61) } })

      expect(res.outcome).toBe(400)
      expect(res.refusal).toMatchObject({ error: 'invalidTeamEntry', reason: 'tooLong' })
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('refuses a team that is not a named object', async () => {
      const res = await save({ ...entry, state: 'ready', teamEntry: 'Nuuskut' })

      expect(res.outcome).toBe(400)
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
      const operating = (operation: object) => ({ eventId: stored.eventId, id: stored.id, operations: [operation] })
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
        existing = structuredClone(stored)

        const res = await save(request)

        expect(res.outcome).toBe('saved')
        expect(mockPatchRegistration).toHaveBeenCalledWith(stored.eventId, stored.id, stored, saved)
      })

      it.each([
        ['no longer names the team taken off', removing(['teamEntry']), ''],
        ['names the team left on', operating({ path: ['notes'], type: 'CHANGE', value: 'uusi' }), 'Kultaiset'],
      ])('sends an email that %s (KOE-1762)', async (_name, request, teamName) => {
        asking(true)
        existing = structuredClone(stored)

        const res = await save(request)

        expect(res.outcome).toBe('saved')
        expect(mockSES.send).toHaveBeenCalledWith(
          expect.objectContaining({ TemplateData: expect.stringContaining(`"teamName":"${teamName}"`) })
        )
      })

      // The value of an operation is not in the body's shape, so the save itself has to refuse it.
      it('refuses an operation that writes a team that is not a named object', async () => {
        asking(true)
        existing = structuredClone(stored)

        const res = await save(operating({ path: ['teamEntry'], type: 'CHANGE', value: 'Nuuskut' }))

        expect(res.outcome).toBe(400)
        expect(res.refusal).toMatchObject({ error: 'invalidTeamEntry', reason: 'invalid' })
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      it('stores the entry without the first-team mark where the event no longer asks for a team', async () => {
        asking(false)
        existing = structuredClone(stored)

        const res = await save(removing(['teamEntry', 'primary']))

        expect(res.outcome).toBe('saved')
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
        existing = structuredClone(stored)

        const res = await save(operating({ path: ['notes'], type: 'CHANGE', value: 'uusi' }))

        expect(res.outcome).toBe('saved')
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
        existing = structuredClone(stored)

        const res = await save(request)

        expect(res.outcome).toBe(400)
        expect(res.refusal).toMatchObject({ message })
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
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
    })

    it.each([
      ['a registration number without its prefix', '623372020'],
      ['16 digits', '9851200123456789'],
      ['a letter', '98512001234567A'],
    ])('refuses a new entry whose typed chip is %s', async (_case, rfid) => {
      const res = await save(withChip(rfid))

      expect(res.outcome).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // The form strips them as they are typed; the server normalizes nothing.
    it('refuses a typed chip with spaces and invisible characters in it', async () => {
      const res = await save(withChip(' 985 120\t012\u00a0345\u200b678 '))

      expect(res.outcome).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed chip of 15 digits', async () => {
      const res = await save(withChip('985120012345678'))

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ rfid: '985120012345678' }) })
      )
    })

    it('lets the chip Kennelliitto gave the dog through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: entry.dog.regNo, rfid: 'FIN12345' })

      const res = await save(withChip('FIN12345'))

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ rfid: 'FIN12345' }) })
      )
    })

    it('refuses a typed bad chip that is not the one Kennelliitto gave the dog', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: entry.dog.regNo, rfid: 'FIN12345' })

      const res = await save(withChip('623372020'))

      expect(res.outcome).toBe(400)
      expect(mockReadDog).toHaveBeenCalledWith(entry.dog.regNo)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    // Whether a chip is there at all is the form's to ask; the server judges only one it is given.
    it.each([
      ['an empty chip', ''],
      ['no chip', undefined],
    ])('stores an entry with %s', async (_case, rfid) => {
      const res = await save({ ...entry, dog: { ...entry.dog, rfid }, state: 'ready' })

      expect(res.outcome).toBe('saved')
      expect(mockReadDog).not.toHaveBeenCalled()
    })

    it('lets an edit through that leaves a stored bad chip as it is', async () => {
      const stored = storedRegistrationJson({
        ...registrationWithStaticDates,
        dog: { ...registrationWithStaticDates.dog, rfid: '623372020' },
      })
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = stored

      const res = await save({ eventId: stored.eventId, id: stored.id, notes: 'changed notes' })

      expect(res.outcome).toBe('saved')
    })

    it('refuses an edit that types a bad chip over a stored one', async () => {
      // The dog stays the participant's to change until the entry is paid or picked (KOE-1588).
      const { paidAmount: _5, paidAt: _6, paymentStatus: _7, ...unpaid } = registrationWithStaticDates
      const stored = storedRegistrationJson(unpaid)
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = stored

      const res = await save({
        dog: { ...stored.dog, rfid: '623372020' },
        eventId: stored.eventId,
        id: stored.id,
      })

      expect(res.outcome).toBe(400)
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
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDatesAndClass))
    })

    it.each([
      ['a space inside a Danish number', 'DK 21568/2021'],
      ['an Estonian number without its hyphen', 'EST48412/20'],
      ['a space inside a number of no known form', 'XX 12345/20'],
    ])('refuses a new entry whose typed number has %s', async (_case, regNo) => {
      const res = await save(withRegNo(regNo))

      expect(res.outcome).toBe(400)
      expect(mockWriteRegistration).not.toHaveBeenCalled()
    })

    it('stores a typed number in its registry form', async () => {
      const res = await save(withRegNo('EST-12345/E20'))

      expect(res.outcome).toBe('saved')
      expect(mockWriteRegistration).toHaveBeenCalledWith(
        expect.objectContaining({ dog: expect.objectContaining({ regNo: 'EST-12345/E20' }) })
      )
    })

    it('lets the number Kennelliitto knows the dog by through whatever its form', async () => {
      mockReadDog.mockResolvedValueOnce({ regNo: 'EST48412/20' })

      const res = await save(withRegNo('EST48412/20'))

      expect(res.outcome).toBe('saved')
      expect(mockReadDog).toHaveBeenCalledWith('EST48412/20')
    })

    it('lets an edit through that leaves a stored spaced number as it is', async () => {
      const stored = storedRegistrationJson({
        ...registrationWithStaticDates,
        dog: { ...registrationWithStaticDates.dog, regNo: 'DK 21568/2021' },
      })
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = stored

      const res = await save({ eventId: stored.eventId, id: stored.id, notes: 'changed notes' })

      expect(res.outcome).toBe('saved')
    })
  })

  // The participant's form locks its sections one by one; the server holds them by the same rule
  // (`getParticipantFieldLocks`, KOE-1588), whatever the request is sent as.
  describe('participant field locks (KOE-1588)', () => {
    const entryOpen = () => vi.setSystemTime(eventWithStaticDates.entryStartDate)
    const trialDay = () => vi.setSystemTime(addMinutes(dayStart(eventWithStaticDates.startDate, TIME_ZONE), 720))
    const picked = { ...unpaidRegistrationWithStaticDates, ...notifiedPlace }
    const reserveEntrant = { ...unpaidRegistrationWithStaticDates, messagesSent: { reserve: true } }
    const paid = registrationWithStaticDates
    const paidAndPicked = { ...registrationWithStaticDates, messagesSent: { picked: true } }

    const given = (stored: object) => {
      const existingJson = storedRegistrationJson(stored)
      confirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
      existing = existingJson
      return existingJson
    }
    const patch = (existingJson: JsonRegistration, fields: object) =>
      save({ eventId: existingJson.eventId, id: existingJson.id, ...fields })
    const expectRefused = (res: Answer, section: string) => {
      expect(res.outcome).toBe(410)
      expect(res.refusal).toEqual({ message: `Gone: the ${section} section can no longer be changed` })
      expect(mockPatchRegistration).not.toHaveBeenCalled()
    }
    const expectSaved = (res: Answer, fields: object) => {
      expect(res.outcome).toBe('saved')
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
        confirmedEvent = {
          ...JSON.parse(JSON.stringify(eventWithStaticDates)),
          restrictions: ['member'],
        }
        existing = existingJson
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
        confirmedEvent = { ...JSON.parse(JSON.stringify(eventWithStaticDates)), restrictions }
        existing = storedRegistrationJson(stored)
      }

      it.each([
        ['a paid entry on a members-only trial', paid, ['member']],
        ['a picked entry on a trial for another breed', picked, ['122']],
      ])('saves the notes of %s, sent as the whole registration', async (_label, stored, restrictions) => {
        entryOpen()
        givenRestricted(stored, restrictions)

        const res = await save({ ...stored, notes: 'restricted' })

        expectSaved(res, { notes: 'restricted' })
      })

      it.each([
        ['a picked entry on a members-only trial', picked, ['member']],
        ['an entry not yet picked on a trial for another breed', unpaidRegistrationWithStaticDates, ['122']],
      ])('refuses the notes of %s with 400', async (_label, stored, restrictions) => {
        entryOpen()
        givenRestricted(stored, restrictions)

        const res = await save({ ...stored, notes: 'restricted' })

        expect(res.outcome).toBe(400)
        expect(res.refusal).toMatchObject({ message: expect.stringContaining('restricted to members or named breeds') })
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      it('saves the cancellation of a picked entry on a members-only trial, sent as operations', async () => {
        entryOpen()
        givenRestricted(picked, ['member'])

        const res = await save({
          eventId: picked.eventId,
          id: picked.id,
          operations: [
            { path: ['cancelled'], type: 'CREATE', value: true },
            { path: ['cancelReason'], type: 'CREATE', value: 'sick' },
          ],
        })

        expectSaved(res, { cancelled: true, cancelReason: 'sick' })
      })
    })

    // The participant's form sends its edits as operations, and they are held to the restriction as a whole
    // registration is. What answers the trial, not the entry, passes whatever the entry says (KOE-1789).
    describe('an entry restriction and a request sent as operations (KOE-1789)', () => {
      const unpaid = unpaidRegistrationWithStaticDates
      const member = { ...unpaid, owner: { ...unpaid.owner, membership: true } }
      const change = (path: string[], value: unknown) => ({ path, type: 'CHANGE', value })
      const create = (path: string[], value: unknown) => ({ path, type: 'CREATE', value })
      const cancel = [create(['cancelled'], true), create(['cancelReason'], 'sick')]
      const dropMembership = change(['owner', 'membership'], false)

      const sendOperations = (stored: object, restrictions: string[], operations: object[]) => {
        confirmedEvent = { ...JSON.parse(JSON.stringify(eventWithStaticDates)), restrictions }
        existing = storedRegistrationJson(stored)
        return save({ eventId: existing.eventId, id: existing.id, operations })
      }

      it.each<[string, object, string[], object[]]>([
        ['dropping the membership', member, ['member'], [dropMembership]],
        [
          'changing the dog to a breed not taken',
          { ...unpaid, dog: { ...unpaid.dog, breedCode: '122' } },
          ['122'],
          [change(['dog', 'breedCode'], '110')],
        ],
        ['the notes of an entry that never met it', unpaid, ['member'], [change(['notes'], 'changed')]],
        ['a cancellation that edits the notes too', unpaid, ['member'], [...cancel, change(['notes'], 'changed')]],
        [
          'an invitation read that drops the membership too',
          member,
          ['member'],
          [create(['invitationRead'], true), dropMembership],
        ],
        [
          'a confirmation that drops the membership too',
          { ...member, ...notifiedPlace },
          ['member'],
          [create(['confirmed'], true), dropMembership],
        ],
      ])('refuses %s with 400', async (_label, stored, restrictions, operations) => {
        entryOpen()

        const res = await sendOperations(stored, restrictions, operations)

        expect(res.outcome).toBe(400)
        expect(res.refusal).toMatchObject({ message: expect.stringContaining('restricted to members or named breeds') })
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      it.each<[string, object, string[], object[], object]>([
        [
          'the notes of an entry that meets it',
          member,
          ['member'],
          [change(['notes'], 'changed')],
          { notes: 'changed' },
        ],
        [
          'dropping the membership of a breed taken',
          { ...member, dog: { ...member.dog, breedCode: '122' } },
          ['member', '122'],
          [dropMembership],
          { owner: expect.objectContaining({ membership: false }) },
        ],
        [
          'the edit that meets it at last',
          unpaid,
          ['member'],
          [change(['owner', 'membership'], true)],
          { owner: expect.objectContaining({ membership: true }) },
        ],
        [
          'the notes of a paid entry on a members-only trial, its memberships locked',
          paid,
          ['member'],
          [change(['notes'], 'changed')],
          { notes: 'changed' },
        ],
      ])('saves %s', async (_label, stored, restrictions, operations, fields) => {
        entryOpen()

        expectSaved(await sendOperations(stored, restrictions, operations), fields)
      })

      // The save writes over these fields of the row by itself, and that is no edit of the participant's.
      const unnormalized = { ...picked, owner: { ...picked.owner, email: ' Owner@Example.com' } }
      const handlerNotOwner = { ...picked, ownerHandles: true }
      const teamFrom220 = { ...picked, teamEntry: { name: 'Team', primary: true } }

      describe.each([
        ['an entry that does not meet it', picked],
        ['such an entry whose stored addresses are not normalized', unnormalized],
        ['such an entry whose stored handler is not the owner who handles', handlerNotOwner],
        ['such an entry whose stored team has more than its name (KOE-1759)', teamFrom220],
      ])('%s', (_label, stored) => {
        it.each<[string, object[], object]>([
          ['the cancellation', cancel, { cancelled: true, cancelReason: 'sick' }],
          ['the confirmation of the place', [create(['confirmed'], true)], { confirmed: true }],
          ['the reading of the invitation', [create(['invitationRead'], true)], { invitationRead: true }],
        ])('saves %s', async (_response, operations, fields) => {
          entryOpen()

          expectSaved(await sendOperations(stored, ['member'], operations), fields)
        })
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

      it('stores nothing of an unchanged resend', async () => {
        trialDay()
        given(stored)

        const res = await save(resent)

        expect(res.outcome).toBe('unchanged')
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })

      // The order is stored as sent, so it is a save; but no lock reads the order.
      it('saves the days resent in another order', async () => {
        trialDay()
        given(stored)

        const dates = [...stored.dates].reverse()
        expectSaved(await save({ ...resent, dates }), { dates })
      })

      // A row stored before the addresses were normalized: the save normalizes them, and that is no
      // change of the people.
      it('saves a resend of a row whose stored addresses are not normalized', async () => {
        trialDay()
        const unnormalized = { ...stored, owner: { ...stored.owner, email: ' Owner@Example.com' } }
        given(unnormalized)

        expectSaved(await save(unnormalized), {
          owner: expect.objectContaining({ email: 'owner@example.com' }),
        })
      })

      it('saves the notes it changes', async () => {
        trialDay()
        given(stored)

        expectSaved(await save({ ...resent, notes: 'changed' }), {
          notes: 'changed',
        })
      })

      it('refuses the dog it changes with 410', async () => {
        trialDay()
        given(stored)

        expectRefused(await save({ ...resent, dog: { ...resent.dog, name: 'Another' } }), 'dog')
      })
    })
  })

  describe('the order of its steps', () => {
    const stored = () => storedRegistrationJson(registrationWithStaticDates)
    const unpaid = () => storedRegistrationJson(unpaidRegistrationWithStaticDates)
    const eventJson = (fields: object = {}) => ({ ...JSON.parse(JSON.stringify(eventWithStaticDates)), ...fields })
    const asOperations = (...operations: object[]) => ({ eventId: stored().eventId, id: stored().id, operations })
    const asBody = (row: object, fields: object = {}) => ({ ...row, ...fields })
    const asNew = (fields: object = {}) => {
      const { id: _id, ...row } = unpaid()
      return { ...row, ...fields }
    }

    beforeEach(() => {
      confirmedEvent = eventJson()
      existing = stored()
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

      const audited = ['audit audit.messages.registrationCreated', 'mark newRegistrationAuditAt']
      const finished = ['mark newRegistrationProcessedAt', 'release the workflow']
      const emailed = [
        'clear the delivery status',
        'email registration-local-fi',
        'audit audit.messages.emailSentTo',
        'write lastEmail',
        'push the registrations',
      ]
      const claimOf = (registration: JsonRegistration) => ({ registration, release, token: 'token' })

      it('stores a new registration that waits for its payment, and only audits it', async () => {
        mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(claimOf({ ...unpaid(), state: 'creating' }))

        const res = await save(asNew())

        expect(res.outcome).toBe('saved')
        expect(effects()).toEqual([
          'look for the dog in the event',
          'read the official results',
          'check the addresses',
          'write the new registration',
          'claim the workflow',
          ...audited,
          ...finished,
        ])
      })

      it('stores a new registration under both locks, and tells of it, where the fee is paid on confirmation', async () => {
        confirmedEvent = eventJson({ paymentTime: 'confirmation' })
        mockClaimNewRegistrationPostProcessing.mockResolvedValueOnce(claimOf({ ...unpaid(), state: 'ready' }))

        const res = await save(asNew())

        expect(res.outcome).toBe('saved')
        expect(effects()).toEqual([
          'look for the dog in the event',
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

        const res = await save(asNew({ creationIdempotencyKey: 'key' }))

        expect(res.outcome).toBe('saved')
        expect(effects()).toEqual([
          'look for the dog in the event',
          'repair the groups',
          'claim the workflow',
          ...audited,
          ...finished,
        ])
      })

      it('stores an edit under the groups lock, then recounts, publishes, audits and emails', async () => {
        existing = { ...stored(), state: 'ready' }

        const res = await save(asOperations({ path: ['notes'], type: 'CHANGE', value: 'changed' }))

        expect(res.outcome).toBe('saved')
        expect(effects()).toEqual([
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
        existing = row
        mockReadDog.mockResolvedValueOnce(typed).mockResolvedValueOnce(typed)

        const res = await save(asBody(row, { dog: typed }))

        expect(res.outcome).toBe('saved')
        expect(effects().slice(0, 4)).toEqual([
          'read the dog',
          'read the dog',
          'read the official results',
          'check the addresses',
        ])
      })

      it('goes no further than the official results when nothing changes', async () => {
        const res = await save(asBody(stored()))

        expect(res.outcome).toBe('unchanged')
        expect(effects()).toEqual(['read the official results'])
      })

      it('goes no further than the check of the addresses when one is refused', async () => {
        mockAssertRegistrationEmailsNotSuppressed.mockRejectedValueOnce(new LambdaError(409, 'suppressed'))

        const res = await save(asBody(stored(), { notes: 'changed' }))

        expect(res.outcome).toBe(409)
        expect(effects()).toEqual(['read the official results', 'check the addresses'])
      })
    })

    // Every refusal beside the one that follows it: a request both apply to gets the first, and the
    // same request without the first one's cause gets the second.
    describe('which refusal answers a request that several apply to', () => {
      interface Situation {
        arrange?: () => void
        event?: object
        now?: Date
        request: object
        row?: JsonRegistration
      }
      type Refusal = readonly [outcome: Answer['outcome'], text: string]

      /** Nothing refuses: a refusal arranged but never reached must not wait for the next request. */
      const refuseNothing = () => {
        mockfindExistingRegistrationToEventForDog.mockReset()
        mockAssertRegistrationEmailsNotSuppressed.mockReset().mockResolvedValue(undefined)
      }
      afterEach(refuseNothing)

      const answerTo = async ({ arrange, event, now, request, row }: Situation) => {
        refuseNothing()
        confirmedEvent = eventJson(event)
        existing = row ?? stored()
        vi.setSystemTime(now ?? eventWithStaticDates.entryStartDate)
        arrange?.()
        const res = await save(request)
        return { outcome: res.outcome, text: JSON.stringify(res.refusal ?? '') }
      }

      const noon = (day: DayKey) => addMinutes(dayStart(day, TIME_ZONE), 720)
      const closed = noon('2021-02-08')
      const dayBefore = noon('2021-02-09')
      const trialDay = noon('2021-02-10')
      const beforeEntry = addMinutes(dayStart(eventWithStaticDates.entryStartDate, TIME_ZONE), -1)
      const picked = (): JsonRegistration => ({ ...unpaid(), messagesSent: { picked: true } })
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

      const nullWritten: Refusal = [400, 'patch operation writes a null']
      const protectedField: Refusal = [400, 'patch changes a protected registration field: state']
      const removedField: Refusal = [400, 'patch removes the registration field reserve']
      const notOpen: Refusal = [410, 'Entry is not open']
      const duplicate: Refusal = [409, 'Dog already registered to this event']
      const incomplete: Refusal = [400, 'registration data is incomplete']
      const days: Refusal = [400, 'every day must be a day as yyyy-MM-dd']
      const contentLocked: Refusal = [410, 'the entry can no longer be edited']
      const cancelClosed: Refusal = [410, 'the entry can no longer be cancelled']
      const noPlace: Refusal = [410, 'there is no place to confirm']
      const sectionLocked: Refusal = [410, 'the entry section can no longer be changed']
      const invalidClass: Refusal = [400, 'invalidClass']
      const invalidTeam: Refusal = [400, 'invalidTeamEntry']
      const regNo: Refusal = [400, "dog.regNo is not in its registry's form"]
      const chip: Refusal = [400, 'dog.rfid must be 15 digits']
      const restricted: Refusal = [400, 'restricted to members or named breeds']
      const suppressed: Refusal = [409, 'suppressed']
      const unchanged: Refusal = ['unchanged', '']

      it.each<[string, Refusal, Situation, Refusal, Situation]>([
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
          'a closed cancellation before a confirmation without a place',
          cancelClosed,
          { now: dayBefore, request: asBody(stored(), { cancelled: true, confirmed: true }) },
          noPlace,
          { now: dayBefore, request: asBody(stored(), { confirmed: true }) },
        ],
        [
          'a confirmation without a place before a locked section',
          noPlace,
          { now: trialDay, request: asBody(stored(), { ...otherDays, confirmed: true }) },
          sectionLocked,
          { now: trialDay, request: asBody(stored(), otherDays) },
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
      ])('%s', async (_order, [outcome, text], both, [nextOutcome, nextText], next) => {
        const first = await answerTo(both)
        expect(first.outcome).toBe(outcome)
        expect(first.text).toContain(text)

        const second = await answerTo(next)
        expect(second.outcome).toBe(nextOutcome)
        expect(second.text).toContain(nextText)

        expect(mockWriteRegistration).not.toHaveBeenCalled()
        expect(mockPatchRegistration).not.toHaveBeenCalled()
      })
    })
  })
})
