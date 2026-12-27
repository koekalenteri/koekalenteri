import type {
  DayKey,
  JsonConfirmedEvent,
  JsonRegistration,
  JsonUser,
  RegistrationClass,
  RegistrationGroupMove,
} from '../../types'
import type { EventClassWrite } from './repositories/eventRepository'
import { vi } from 'vitest'
import { eventWithALOClassInvited, eventWithParticipantsInvited } from '../../__mockData__/events'
import {
  jsonRegistrationsToEventWithALOInvited,
  jsonRegistrationsToEventWithParticipantsInvited,
} from '../../__mockData__/registrations'
import { formatDate } from '../../i18n/dates'
import { eventRegistrationDateKey } from '../../lib/event'
import { KC_STATE_HANDED_OVER } from '../../lib/kennelliittoResults'
import { GROUP_KEY_CANCELLED, GROUP_KEY_RESERVE } from '../../lib/registration'
import { finnishDayOf } from '../../test-utils/finnishDays'
import { CONFIG } from '../config'
import { deliverToEntrant, everyEntrantWatching } from '../test-utils/entrantPages'
import { loggedLines } from '../test-utils/logs'
import {
  participantGroup,
  refusedMove,
  SCORED_AT,
  SCORED_DAYS,
  scoredDog,
  scoredTrial,
} from '../test-utils/scoredTrial'
import { recordFinishedSteps } from '../test-utils/steps'
import { LambdaError } from './lambda'

const mockReadEvent = vi.fn()
const mockWriteWorkflowLock = vi.fn()
const mockClearWorkflowLock = vi.fn()
const mockWriteEventClassFields = vi.fn()
vi.doMock('./repositories/eventRepository', () => ({
  clearWorkflowLock: mockClearWorkflowLock,
  readEvent: mockReadEvent,
  writeEventClassFields: mockWriteEventClassFields,
  writeWorkflowLock: mockWriteWorkflowLock,
}))

const mockReadEventRegistrations = vi.fn()
const mockReadRegistration = vi.fn()
const mockWriteRegistrationFields = vi.fn()
const mockUpdateRegistrationField = vi.fn()
const mockWriteEventResult = vi.fn()
const mockRemoveRegistrationField = vi.fn()
vi.doMock('./repositories/registrationRepository', () => ({
  clearRegistrationEmailDeliveryStatus: vi.fn(),
  readEventRegistrations: mockReadEventRegistrations,
  readRegistration: mockReadRegistration,
  removeRegistrationField: mockRemoveRegistrationField,
  updateRegistrationField: mockUpdateRegistrationField,
  writeEventResult: mockWriteEventResult,
  writeRegistrationFields: mockWriteRegistrationFields,
}))

/** Every write the moves make, whatever its table, named by the step it is. */
const writeMocks = {
  'release lock': mockClearWorkflowLock,
  'remove registration field': mockRemoveRegistrationField,
  'take lock': mockWriteWorkflowLock,
  'update registration field': mockUpdateRegistrationField,
  'write event': mockWriteEventClassFields,
  'write event result': mockWriteEventResult,
  'write registration': mockWriteRegistrationFields,
}

/** Records each write by its step, in the order the writes land; each still answers as it did. */
const recordWrites = () => {
  const { finish, steps } = recordFinishedSteps()
  for (const [step, write] of Object.entries(writeMocks)) {
    const answer = write.getMockImplementation()
    write.mockImplementation(async (...args) => {
      await finish(step)
      return answer?.(...args)
    })
  }
  return { finish, steps }
}

const libAudit = await import('./audit')

const mockAudit = vi.fn()

vi.doMock('./audit', () => ({
  ...libAudit,
  audit: mockAudit,
}))

const libEmail = await import('./email')

const mockSendTemplatedMail = vi.fn()

vi.doMock('./email', () => ({
  ...libEmail,
  sendTemplatedMail: mockSendTemplatedMail,
}))

const libRegistration = await import('./registration')

const mockSend = vi.fn<typeof libRegistration.sendTemplatedEmailToEventRegistrations>(async () => ({
  failed: [],
  ok: [],
}))

vi.doMock('./registration', () => ({
  ...libRegistration,
  sendTemplatedEmailToEventRegistrations: mockSend,
}))

const mockBroadcastEventRegistrations = vi.fn()
const mockPublishEventCounts = vi.fn()
// What each entrant's page receives. The real publisher runs, failure handling included; every
// entrant has the page open (KOE-1553).
const mockToEntrant = vi.fn()
vi.doMock('./ws/connectionSelectors', () => ({ registrationsAudience: everyEntrantWatching }))
vi.doMock('./ws/broadcast', () => ({ broadcast: deliverToEntrant(mockToEntrant) }))
const mockPublishPublicStartList = vi.fn()
vi.doMock('./ws/actions', async () => ({
  publishAdminEventPatch: vi.fn(),
  publishEventCounts: mockPublishEventCounts,
  publishEventPatch: vi.fn(),
  publishParticipantRegistrationPatches: (await vi.importActual<typeof import('./ws/actions')>('./ws/actions'))
    .publishParticipantRegistrationPatches,
  publishPublicEvent: vi.fn(),
  publishPublicStartList: mockPublishPublicStartList,
  publishRegistrationPatches: mockBroadcastEventRegistrations,
}))

const { moveRegistrationGroups } = await import('./registrationGroups')

const mockUser: JsonUser = {
  admin: true,
  createdAt: '',
  createdBy: 'test',
  email: 'test@example.com',
  id: '',
  modifiedAt: '',
  modifiedBy: 'test',
  name: 'Test User',
}

/** The move that takes a dog to the group it is in here. */
const placeOf = ({ group, id }: JsonRegistration): RegistrationGroupMove => {
  if (!group) throw new Error(`${id} has no group`)
  const { number: _number, ...place } = group
  return { group: place, id }
}

const APP = 'https://koekalenteri.example'

const moveGroups = (event: JsonConfirmedEvent, moves: RegistrationGroupMove[], origin = APP) =>
  moveRegistrationGroups({ event, moves, origin, user: mockUser })

/** How the workflow refuses, as the handler answers it. */
const refusalOf = async (moving: Promise<unknown>) => {
  try {
    await moving
  } catch (error) {
    if (error instanceof LambdaError) return { body: error.body ?? { error: error.error }, status: error.status }
    throw error
  }
  throw new Error('The moves were not refused')
}

/** The event as it stood before its participants were picked: the class open to every move. */
const beforePicking = (invited: typeof eventWithParticipantsInvited) => {
  const event = JSON.parse(JSON.stringify(invited))
  return {
    ...event,
    classes: event.classes.map((eventClass: { state?: string }) => ({ ...eventClass, state: 'confirmed' })),
    state: 'confirmed',
  }
}

describe('moveRegistrationGroups', () => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const mockConsoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

  // The counts land on the row the event mock answers with, as the repository's write does.
  beforeEach(() => {
    mockWriteEventClassFields.mockImplementation(async (stored: JsonConfirmedEvent, write: EventClassWrite) => {
      for (const { index, set } of write.classes) Object.assign(stored.classes[index], set)
      Object.assign(stored, write.event)
      return stored
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
    for (const write of Object.values(writeMocks)) write.mockReset()
    mockSend.mockImplementation(async () => ({ failed: [], ok: [] }))
  })

  it('refuses without reading registrations when another move holds the event lock', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
    mockReadEvent.mockResolvedValueOnce(event)
    mockWriteWorkflowLock.mockRejectedValueOnce({ name: 'ConditionalCheckFailedException' })

    const refusal = await refusalOf(
      moveGroups(event, [
        {
          group: { key: 'reserve' },
          id: 'testInvited6',
        },
      ])
    )

    expect(refusal.status).toBe(409)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockWriteWorkflowLock).toHaveBeenCalledTimes(1)
    expect(mockWriteWorkflowLock).toHaveBeenCalledWith(
      event.id,
      'registrationGroupsLock',
      expect.any(String),
      expect.any(Number),
      expect.any(Number)
    )
    expect(mockWriteRegistrationFields).not.toHaveBeenCalled()
    expect(mockClearWorkflowLock).not.toHaveBeenCalled()
  })

  it('rejects moves from multiple classes before applying any registration changes', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
    mockReadEvent.mockResolvedValueOnce(event)
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)

    const alo = jsonRegistrationsToEventWithParticipantsInvited.find((registration) => registration.class === 'ALO')
    const avo = jsonRegistrationsToEventWithParticipantsInvited.find((registration) => registration.class === 'AVO')
    expect(alo).toBeDefined()
    expect(avo).toBeDefined()

    const refusal = await refusalOf(
      moveGroups(event, [
        { group: { key: 'reserve' }, id: alo?.id ?? '' },
        { group: { key: 'reserve' }, id: avo?.id ?? '' },
      ])
    )

    expect(refusal.status).toBe(422)
    expect(mockWriteWorkflowLock).toHaveBeenCalledTimes(1)
    expect(mockClearWorkflowLock).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistrationFields).not.toHaveBeenCalled()
    expect(mockWriteEventClassFields).not.toHaveBeenCalled()
  })

  it('should move from cancelled to reserve', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))

    // stored registrations before update
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated: JsonRegistration[] = jsonRegistrationsToEventWithParticipantsInvited.map((r) => ({ ...r }))
    const reg = updated[4]
    expect(reg.cancelled).toBe(true)

    reg.group = { key: 'reserve', number: 3 }
    reg.cancelled = false
    const { steps } = recordWrites()

    const res = await moveGroups(event, [placeOf(reg)])
    expect(mockWriteWorkflowLock).toHaveBeenCalledWith(
      event.id,
      'registrationGroupsLock',
      expect.any(String),
      expect.any(Number),
      expect.any(Number)
    )
    expect(mockClearWorkflowLock).toHaveBeenCalledWith(event.id, 'registrationGroupsLock', expect.any(String))
    // The lock is taken before the first write and released after the last.
    expect(steps).toEqual(['take lock', 'write registration', 'write event', 'release lock'])
    expect(mockWriteRegistrationFields).toHaveBeenNthCalledWith(1, 'testInvited', 'testInvited5', {
      remove: ['cancelReason'],
      set: {
        cancelled: false,
        group: { key: 'reserve', number: 3 },
        updatedAt: expect.any(String),
      },
    })
    expect(mockWriteEventClassFields).toHaveBeenCalledWith(expect.objectContaining({ id: event.id }), {
      classes: [
        { index: 0, set: { entries: 5, members: 0 } },
        { index: 1, set: { members: 0 } },
      ],
      event: { entries: 7, members: 0 },
    })

    const resultItems = res.registrations
    const resultItem = resultItems.find((r) => r.id === reg.id)
    expect(resultItem?.cancelled).toBe(false)
    expect(resultItem?.group).toEqual(reg.group)
    expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
      event.id,
      expect.arrayContaining([
        {
          cancelled: false,
          cancelReason: null,
          eventId: event.id,
          group: reg.group,
          id: reg.id,
        },
      ]),
      event.organizer.id
    )
    expect(mockBroadcastEventRegistrations).toHaveBeenLastCalledWith(
      event.id,
      expect.not.arrayContaining([expect.objectContaining({ dog: expect.anything() })]),
      event.organizer.id
    )
    // Moving a dog, and cancelling one, both rewrite the published rows (KOE-1358).
    expect(mockPublishPublicStartList).toHaveBeenCalledWith(event.id)
  })

  it('publishes the start list only after every write, the lock release included (KOE-1516)', async () => {
    // The published list's version is the time it was read, so it has to be read after the writes.
    const { steps } = recordWrites()
    mockPublishPublicStartList.mockImplementation(async () => {
      steps.push('publish start list')
    })
    try {
      const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      mockReadEvent.mockResolvedValue(event)
      const reg = jsonRegistrationsToEventWithParticipantsInvited[5]

      await moveGroups(event, [{ group: { key: 'reserve' }, id: reg.id }])

      expect(steps).toEqual([
        'take lock',
        'write registration',
        'write registration',
        'write event',
        'release lock',
        'publish start list',
      ])
    } finally {
      mockPublishPublicStartList.mockReset()
    }
  })

  it('should move to last place', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))

    // stored registrations before update
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated: JsonRegistration[] = jsonRegistrationsToEventWithParticipantsInvited.map((r) => ({ ...r }))
    const reg = updated[5]

    reg.group = { key: 'reserve', number: 3 } // move from place 1 to place 3
    reg.cancelled = false

    await moveGroups(event, [placeOf(reg)])
    expect(mockWriteRegistrationFields).toHaveBeenCalledTimes(2)
    expect(mockWriteEventClassFields).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistrationFields).toHaveBeenNthCalledWith(1, 'testInvited', 'testInvited7', {
      set: {
        cancelled: false,
        group: { key: 'reserve', number: 1 },
        updatedAt: expect.any(String),
      },
    })
    expect(mockWriteRegistrationFields).toHaveBeenNthCalledWith(2, 'testInvited', 'testInvited6', {
      set: {
        cancelled: false,
        group: { key: 'reserve', number: 2 },
        updatedAt: expect.any(String),
      },
    })
    expect(mockWriteEventClassFields).toHaveBeenCalledWith(expect.objectContaining({ id: event.id }), {
      classes: [
        { index: 0, set: { entries: 4, members: 0 } },
        { index: 1, set: { members: 0 } },
      ],
      event: { entries: 6, members: 0 },
    })
  })

  it('repairs the UTC day key of a start in passing, without a trail line or a change of place (KOE-1541)', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
    const date = '2026-08-15'
    const stored = jsonRegistrationsToEventWithParticipantsInvited.filter((r) => r.class === 'ALO')
    const [first, second, third] = stored.map(
      (r, index): JsonRegistration => ({
        ...r,
        cancelled: false,
        group: { date, key: '2026-08-14-ap', number: index + 1, time: 'ap' },
      })
    )
    const reserve: JsonRegistration = { ...third, group: { key: 'reserve', number: 1 }, id: 'reserve-dog' }
    mockReadEventRegistrations.mockResolvedValueOnce([first, second, reserve])
    mockReadEvent.mockResolvedValue(event)

    await moveGroups(event, [{ group: { date, key: '2026-08-15-ap', time: 'ap' }, id: reserve.id }])

    for (const [index, reg] of [first, second].entries()) {
      // The key is respelled and nothing else about the place: not the number, not the cancelled flag
      expect(mockWriteRegistrationFields).toHaveBeenCalledWith(reg.eventId, reg.id, {
        set: {
          cancelled: false,
          group: { date, key: '2026-08-15-ap', number: index + 1, time: 'ap' },
          updatedAt: expect.any(String),
        },
      })
    }
    // Only the move of the reserve dog is in the trail, none of the respelled starts
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${reserve.eventId}:${reserve.id}`,
        messageKey: 'audit.messages.groupChanged',
      })
    )
    for (const reg of [first, second]) {
      expect(mockAudit).not.toHaveBeenCalledWith(expect.objectContaining({ auditKey: `${reg.eventId}:${reg.id}` }))
    }
  })

  describe("the entrant's payment picture (KOE-1553)", () => {
    // A fee paid at confirmation: a reserve waits for a place, a place may pay.
    const event = JSON.parse(JSON.stringify({ ...eventWithParticipantsInvited, paymentTime: 'confirmation' }))
    const storedAt = '2030-01-01T00:00:00.500Z'

    /** The rows as the moves stored them: whatever the workflow wrote, read back with its own stamp. */
    const readStoredRows = (moved: Record<string, Partial<JsonRegistration>>) => {
      mockReadEvent.mockResolvedValue(event)
      mockReadRegistration.mockImplementation(async (_eventId: string, id: string) => {
        const registration = jsonRegistrationsToEventWithParticipantsInvited.find((r) => r.id === id)
        return registration && { ...registration, ...moved[registration.id], updatedAt: storedAt }
      })
    }

    it('tells a reserve lifted into a place that it can pay now, from the stored row', async () => {
      const [placed] = jsonRegistrationsToEventWithParticipantsInvited
      const reserve = jsonRegistrationsToEventWithParticipantsInvited[5]
      const { group } = placeOf(placed)
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      readStoredRows({ [reserve.id]: { group: { ...group, number: 1 } } })

      await moveGroups(event, [{ group, id: reserve.id }])

      // Only the moved dog's place changed; the dogs renumbered after it pay as they did.
      expect(mockToEntrant).toHaveBeenCalledTimes(1)
      expect(mockToEntrant).toHaveBeenCalledWith(
        event.id,
        reserve.id,
        expect.objectContaining({
          cancelled: false,
          id: reserve.id,
          payment: expect.objectContaining({ canPay: true, due: 123, status: 'unpaid' }),
          updatedAt: storedAt,
        })
      )
    })

    it('tells a participant moved to cancelled that the entry is cancelled', async () => {
      const [participant] = jsonRegistrationsToEventWithParticipantsInvited
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      readStoredRows({ [participant.id]: { cancelled: true, group: { key: 'cancelled', number: 2 } } })

      await moveGroups(event, [{ cancelReason: 'sairas', group: { key: 'cancelled' }, id: participant.id }])

      expect(mockToEntrant).toHaveBeenCalledTimes(1)
      expect(mockToEntrant).toHaveBeenCalledWith(
        event.id,
        participant.id,
        expect.objectContaining({
          cancelled: true,
          payment: expect.objectContaining({ canPay: false, due: 0, status: 'notCharged' }),
          updatedAt: storedAt,
        })
      )
    })

    // The groups are saved and the emails sent before the entrants hear of it: one failed patch
    // must neither fail the request nor cost the other entrants theirs.
    it('tells the others when one entrant patch cannot be built', async () => {
      const [placed, moved] = jsonRegistrationsToEventWithParticipantsInvited
      const reserve = jsonRegistrationsToEventWithParticipantsInvited[5]
      const { group } = placeOf(placed)
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      readStoredRows({ [moved.id]: { cancelled: true, group: { key: 'cancelled', number: 2 } } })
      const storedRead = mockReadRegistration.getMockImplementation()
      mockReadRegistration.mockImplementation(async (eventId: string, id: string, consistent?: boolean) => {
        if (id === reserve.id && consistent) throw new Error('read failed')
        return storedRead?.(eventId, id, consistent)
      })

      await moveGroups(event, [
        { group, id: reserve.id },
        { cancelReason: 'sairas', group: { key: 'cancelled' }, id: moved.id },
      ])

      expect(mockPublishPublicStartList).toHaveBeenCalledWith(event.id)
      expect(mockToEntrant).toHaveBeenCalledTimes(1)
      expect(mockToEntrant).toHaveBeenCalledWith(event.id, moved.id, expect.objectContaining({ cancelled: true }))
      expect(loggedLines(mockConsoleError)).toContainEqual(
        expect.objectContaining({ eventId: event.id, message: 'participant patch failed', registrationId: reserve.id })
      )
    })

    it('tells nobody when the moves only reorder a group', async () => {
      const first = jsonRegistrationsToEventWithParticipantsInvited[5]
      const second = jsonRegistrationsToEventWithParticipantsInvited[6]
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      readStoredRows({})

      await moveGroups(event, [{ beforeId: first.id, group: { key: 'reserve' }, id: second.id }])

      // Both reserves changed their number, and so their row; neither changed its place.
      expect(mockWriteRegistrationFields).toHaveBeenCalledWith(
        event.id,
        second.id,
        expect.objectContaining({ set: expect.objectContaining({ group: expect.objectContaining({ number: 1 }) }) })
      )
      expect(mockToEntrant).not.toHaveBeenCalled()
    })
  })

  // KOE-1722: the class view's rules hold on the server too, whoever sends the move.
  describe('the moves a class allows', () => {
    const participant = jsonRegistrationsToEventWithParticipantsInvited[0]
    // The refusal comes under the lock, which is taken and given back; nothing else is written.
    const expectNoMoveWritten = () => {
      for (const write of [
        mockRemoveRegistrationField,
        mockUpdateRegistrationField,
        mockWriteEventClassFields,
        mockWriteRegistrationFields,
      ])
        expect(write).not.toHaveBeenCalled()
      expect(mockClearWorkflowLock).toHaveBeenCalled()
    }
    const send = (event: JsonConfirmedEvent, moves: RegistrationGroupMove[]) => {
      mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
      mockReadEvent.mockResolvedValue(event)
      return moveGroups(event, moves)
    }

    it('refuses a participant back to the reserve list once the class is invited', async () => {
      const refusal = await refusalOf(
        send(JSON.parse(JSON.stringify(eventWithParticipantsInvited)), [
          { group: { key: 'reserve' }, id: participant.id },
        ])
      )

      expect(refusal).toMatchObject({ body: { error: 'groupMoveRefused', reason: 'reserveAfterPicking' }, status: 409 })
      expectNoMoveWritten()
    })

    it('refuses any move once the trial is over', async () => {
      const over = {
        ...beforePicking(eventWithParticipantsInvited),
        endDate: '2020-01-02',
        startDate: '2020-01-01',
      }

      const refusal = await refusalOf(send(over, [{ group: { key: 'reserve' }, id: participant.id }]))

      expect(refusal).toMatchObject({ body: { error: 'groupMoveRefused', reason: 'closed' }, status: 409 })
      expectNoMoveWritten()
    })
  })

  it('publishes group field removals when moving a participant to reserve', async () => {
    // Before the picking: a participant goes back to the reserve list only while the class is not picked (KOE-1722).
    const event = beforePicking(eventWithParticipantsInvited)
    const registration = jsonRegistrationsToEventWithParticipantsInvited[0]
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)
    mockReadEvent.mockResolvedValue(event)

    await moveGroups(event, [{ group: { key: 'reserve' }, id: registration.id }])

    expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
      event.id,
      expect.arrayContaining([
        expect.objectContaining({
          group: expect.objectContaining({ date: null, key: 'reserve', time: null }),
          id: registration.id,
        }),
      ]),
      event.organizer.id
    )
  })

  /**
   * The number is released on the move, not when someone asks for it: a reserve dog showing its old
   * drawn number read as still holding it (KOE-1428). The row loses the field, the dog's trail says
   * so, and both the response and the broadcast carry the removal.
   */
  it('releases the drawn start number when a participant is moved to reserve (KOE-1428)', async () => {
    // Before the picking: a participant goes back to the reserve list only while the class is not picked (KOE-1722).
    const event = beforePicking(eventWithParticipantsInvited)
    const startGroup = { ...jsonRegistrationsToEventWithParticipantsInvited[0].group, number: 2 }
    const stored = jsonRegistrationsToEventWithParticipantsInvited.map((r, index) =>
      index === 0 ? { ...r, startGroup } : { ...r }
    )
    const registration = stored[0]
    mockReadEventRegistrations.mockResolvedValueOnce(stored)
    mockReadEvent.mockResolvedValue(event)

    const res = await moveGroups(event, [{ group: { key: 'reserve' }, id: registration.id }])

    expect(mockRemoveRegistrationField).toHaveBeenCalledWith(event.id, registration.id, 'startGroup')
    expect(mockAudit).toHaveBeenCalledWith({
      auditKey: `${event.id}:${registration.id}`,
      messageKey: 'audit.messages.startNumberReleased',
      messageParams: { number: 2 },
      user: mockUser.name,
    })
    // The move names its groups by their parts and its reason by a key, so the trail reads in the
    // secretary's language (KOE-1442); the dog pushed up by it says why it moved. The fixture's days
    // are relative to today, so the expected day is read from it.
    const movedFrom = registration.group
    const pushedUp = stored[1]
    expect(mockAudit).toHaveBeenCalledWith({
      auditKey: `${event.id}:${registration.id}`,
      messageKey: 'audit.messages.groupChanged',
      messageParams: {
        fromDate: formatDate(movedFrom?.date ?? '', 'yyyy-MM-dd'),
        fromNumber: 1,
        fromTimeKey: 'audit.time.ap',
        reasonKey: 'audit.groupReason.move',
        toGroupKey: 'eventManagement.participantSelection.registered',
        toNumber: 3,
      },
      user: mockUser.name,
    })
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        auditKey: `${event.id}:${pushedUp.id}`,
        messageKey: 'audit.messages.groupChanged',
        messageParams: expect.objectContaining({ reasonKey: 'audit.groupReason.consequence' }),
      })
    )
    const item = res.registrations.find((r) => r.id === registration.id)
    expect(item?.group).toMatchObject({ key: 'reserve' })
    expect(item).not.toHaveProperty('startGroup')
    expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
      event.id,
      expect.arrayContaining([expect.objectContaining({ id: registration.id, startGroup: null })]),
      event.organizer.id
    )
  })

  it('should not send "reserve" message, when reserve is not notified', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))

    // stored registrations before update
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated = jsonRegistrationsToEventWithParticipantsInvited.map((r) => ({ ...r }))

    // switch the two reserve-registrations positions
    updated[5].group = { ...updated[5].group, key: 'reserve', number: 2 }
    updated[6].group = { ...updated[6].group, key: 'reserve', number: 1 }

    await moveGroups(event, [placeOf(updated[6])])

    expect(mockSend).toHaveBeenNthCalledWith(
      1,
      'picked',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      2,
      'invitation',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      3,
      'reserve',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      4,
      'registration',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      'cancel'
    )
    expect(mockSend).toHaveBeenCalledTimes(4)
  })

  it('should send "reserve" message, when reserve is notified', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))

    // stored registrations before update
    const storedItems = jsonRegistrationsToEventWithParticipantsInvited.map((r) => ({
      ...r,
      reserveNotified: r.group?.key === 'reserve' ? (r.group?.number ?? 999) : undefined,
    }))
    mockReadEventRegistrations.mockResolvedValueOnce(storedItems)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated: JsonRegistration[] = storedItems.map((r) => ({ ...r }))

    updated[5].group = { ...updated[5].group, key: 'reserve', number: 2 }
    updated[6].group = { ...updated[6].group, key: 'reserve', number: 1 }
    updated[5].cancelled = false
    updated[6].cancelled = false

    await moveGroups(event, [placeOf(updated[6]), placeOf(updated[5])])

    expect(mockSend).toHaveBeenNthCalledWith(
      1,
      'picked',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      2,
      'invitation',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )

    expect(mockSend).toHaveBeenNthCalledWith(
      3,
      'reserve',
      event,
      [updated[6]],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )

    expect(mockSend).toHaveBeenNthCalledWith(
      4,
      'registration',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      'cancel'
    )
    expect(mockSend).toHaveBeenCalledTimes(4)
  })

  it('sends the updated reserve notice to every class of a WT trial', async () => {
    // A WT trial's reserve list is the whole trial's (KOE-912): raising the top dog moves the dogs
    // of the other classes up too, and each of them is owed the corrected position.
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
    event.eventType = 'NOWT'

    const base = jsonRegistrationsToEventWithParticipantsInvited.find((r) => r.group?.key === 'reserve')
    if (!base) throw new Error('Expected a reserve registration fixture')
    const reserve = (id: string, cls: RegistrationClass, number: number): JsonRegistration => ({
      ...base,
      class: cls,
      eventType: 'NOWT',
      group: { key: 'reserve', number },
      id,
      reserveNotified: number,
    })
    const storedItems = [reserve('wt-1', 'ALO', 1), reserve('wt-2', 'AVO', 2), reserve('wt-3', 'VOI', 3)]
    mockReadEventRegistrations.mockResolvedValueOnce(storedItems)
    mockReadEvent.mockResolvedValue(event)

    await moveGroups(event, [
      {
        group: { date: event.startDate, key: 'ALO-AP', time: 'ap' },
        id: 'wt-1',
      },
    ])

    expect(mockSend).toHaveBeenCalledWith(
      'reserve',
      event,
      [
        expect.objectContaining({ class: 'AVO', group: { key: 'reserve', number: 1 }, id: 'wt-2' }),
        expect.objectContaining({ class: 'VOI', group: { key: 'reserve', number: 2 }, id: 'wt-3' }),
      ],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
  })

  /** Lifts the first ALO reserve into the participants of a class that has already been invited. */
  const liftFirstAloReserve = async (payment: Partial<JsonRegistration>, origin = APP) => {
    const event = JSON.parse(JSON.stringify(eventWithALOClassInvited))

    const isLifted = (r: JsonRegistration) => r.class === 'ALO' && r.group?.key === 'reserve' && r.group?.number === 1

    // stored registrations before update
    const storedItems = jsonRegistrationsToEventWithALOInvited.map((r) => ({
      ...r,
      ...(isLifted(r) ? payment : {}),
      reserveNotified: r.group?.key === 'reserve' ? (r.group?.number ?? 999) : undefined,
    }))
    mockReadEventRegistrations.mockResolvedValueOnce(storedItems)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated = storedItems.map((r) => ({
      ...r,
      group: isLifted(r)
        ? {
            date: finnishDayOf(eventWithParticipantsInvited.startDate),
            key: eventRegistrationDateKey({ date: eventWithParticipantsInvited.startDate, time: 'ap' }),
            number: 2,
            time: 'ap' as const,
          }
        : r.group,
    }))

    const res = await moveGroups(event, [placeOf(updated[5])], origin)

    return { event, res, updated }
  }

  it('should send "invitation" message, when moved to a class that is invited (and event is only picked)', async () => {
    const { event, updated } = await liftFirstAloReserve({ paidAmount: 123, paymentStatus: 'SUCCESS' })

    expect(mockSend).toHaveBeenNthCalledWith(
      1,
      'picked',
      event,
      [updated[5]],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      2,
      'invitation',
      event,
      [updated[5]],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )

    expect(mockSend).toHaveBeenNthCalledWith(
      3,
      'reserve',
      event,
      [{ ...updated[6], group: { ...updated[6].group, number: 1 } }],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )

    expect(mockSend).toHaveBeenNthCalledWith(
      4,
      'registration',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      'cancel'
    )
    expect(mockSend).toHaveBeenCalledTimes(4)
  })

  it('links to the frontend it is given', async () => {
    const address = 'http://localhost:3000'
    mockSend.mockImplementation(libRegistration.sendTemplatedEmailToEventRegistrations)

    const { event, updated } = await liftFirstAloReserve({ paidAmount: 123, paymentStatus: 'SUCCESS' }, address)

    const linksTo = ({ id }: Pick<JsonRegistration, 'id'>) =>
      expect.objectContaining({
        link: expect.stringMatching(`^${address}/r/${event.id}/${id}/access/`),
        paymentLink: expect.stringMatching(`^${address}/p/${event.id}/${id}/access/`),
      })
    const sent = [
      { registration: updated[5], template: 'picked' },
      { registration: updated[5], template: 'invitation' },
      { registration: updated[6], template: 'reserve' },
    ]
    expect(mockSendTemplatedMail).toHaveBeenCalledTimes(sent.length)
    for (const { registration, template } of sent) {
      expect(mockSendTemplatedMail).toHaveBeenCalledWith(
        template,
        registration.language,
        CONFIG.emailFrom,
        expect.any(Array),
        linksTo(registration),
        expect.any(Array)
      )
    }
  })

  it('holds the "invitation" message back, when the place lifted from reserve is not paid for', async () => {
    const { event, res, updated } = await liftFirstAloReserve({})

    // the koepaikkailmoitus still goes out: it is what asks for the payment
    expect(mockSend).toHaveBeenNthCalledWith(
      1,
      'picked',
      event,
      [updated[5]],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )
    expect(mockSend).toHaveBeenNthCalledWith(
      2,
      'invitation',
      event,
      [],
      APP,
      '',
      expect.objectContaining({ name: 'Test User' }),
      ''
    )

    expect(res.emails.invitationAwaitingPayment).toEqual([updated[5].handler?.email, updated[5].owner?.email])
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        messageKey: 'audit.messages.invitationAwaitingPayment',
      })
    )
  })

  it('should update counts when moved to cancelled', async () => {
    const event = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
    mockSend.mockImplementation(async (template, _event, registrations, _origin, _text, _user, context) => {
      if (template === 'registration' && context === 'cancel') {
        for (const registration of registrations) {
          registration.lastEmail = 'Peruutus 1.1.2026 12:00'
          registration.messagesSent = { ...(registration.messagesSent ?? {}), registration: true }
        }
        return { failed: [], ok: ['handler@example.com'] }
      }

      return { failed: [], ok: [] }
    })

    // stored registrations before update
    mockReadEventRegistrations.mockResolvedValueOnce(jsonRegistrationsToEventWithParticipantsInvited)

    // event
    mockReadEvent.mockResolvedValue(event)

    const updated: JsonRegistration[] = jsonRegistrationsToEventWithParticipantsInvited.map((r) => ({ ...r }))
    const reg = updated[3]
    expect(reg.cancelled).toBe(false)

    reg.group = { key: 'cancelled', number: 1 }

    const res = await moveGroups(event, [{ ...placeOf(reg), cancelReason: 'test' }])
    expect(mockWriteRegistrationFields).toHaveBeenCalledTimes(1)
    expect(mockWriteEventClassFields).toHaveBeenCalledTimes(1)
    expect(mockWriteRegistrationFields).toHaveBeenNthCalledWith(1, 'testInvited', 'testInvited4', {
      set: {
        cancelled: true,
        cancelReason: 'test',
        group: { key: 'cancelled', number: 1 },
        updatedAt: expect.any(String),
      },
    })
    expect(mockWriteEventClassFields).toHaveBeenCalledWith(expect.objectContaining({ id: event.id }), {
      classes: [
        { index: 0, set: { entries: 4, members: 0 } },
        { index: 1, set: { entries: 1, members: 0 } },
      ],
      event: { entries: 5, members: 0 },
    })

    const { confirmedEvent, registrations: resultItems } = res
    const resultItem = resultItems.find((r) => r.id === reg.id)
    expect(resultItem?.cancelled).toBe(true)
    expect(resultItem?.group).toEqual(reg.group)
    expect(confirmedEvent.entries).toBe(5)
    expect(confirmedEvent.classes).toEqual([
      expect.objectContaining({ entries: 4 }),
      expect.objectContaining({ entries: 1 }),
    ])
    // The recount hands the counters back and the workflow broadcasts them (KOE-1340).
    expect(mockPublishEventCounts).toHaveBeenCalledWith(
      expect.objectContaining({ classes: confirmedEvent.classes, entries: 5, id: event.id, members: 0 })
    )
    expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
      event.id,
      expect.arrayContaining([
        expect.objectContaining({
          cancelled: true,
          cancelReason: 'test',
          eventId: event.id,
          group: { date: null, key: 'cancelled', number: 1, time: null },
          id: reg.id,
          lastEmail: 'Peruutus 1.1.2026 12:00',
          messagesSent: { registration: true },
        }),
      ]),
      event.organizer.id
    )
  })

  describe('the stored result of a dog moved to another day (KOE-1705)', () => {
    const other = scoredDog({
      dog: { ...scoredDog().dog, name: 'Koira B', regNo: 'FI10002/20' },
      eventResult: undefined,
      group: participantGroup(SCORED_DAYS.first, 2),
      id: 'dog-b',
    })
    const moveTo = (group: RegistrationGroupMove['group'], dogs = [scoredDog(), other], trial = scoredTrial()) => {
      mockReadEvent.mockResolvedValue(trial)
      mockReadEventRegistrations.mockResolvedValue(dogs)
      return moveGroups(trial, [{ group, id: 'dog-a' }])
    }
    const move = (date: DayKey, dogs?: JsonRegistration[], trial?: JsonConfirmedEvent) =>
      moveTo({ date, key: `${date}-ap`, time: 'ap' }, dogs, trial)

    it('refuses the move while scores would be lost, naming the dog, and writes nothing', async () => {
      const refusal = await refusalOf(move(SCORED_DAYS.second))

      expect(refusal).toEqual({ body: refusedMove, status: 409 })
      expect(mockWriteRegistrationFields).not.toHaveBeenCalled()
      expect(mockWriteEventResult).not.toHaveBeenCalled()
      expect(mockClearWorkflowLock).toHaveBeenCalledTimes(1)
    })

    it("works the result out against the new day's posts, written before the group and under the lock", async () => {
      const { steps } = recordWrites()
      const patchesOfDog: unknown[] = []
      mockBroadcastEventRegistrations.mockImplementationOnce(async (_eventId: string, patches: { id: string }[]) => {
        patchesOfDog.push(...patches.filter(({ id }) => id === 'dog-a'))
      })

      const res = await move(SCORED_DAYS.third)

      expect(mockWriteEventResult).toHaveBeenCalledTimes(1)
      const written = expect.objectContaining({ maxPoints: 80, percentage: 60, points: 48, updatedBy: 'Test User' })
      expect(mockWriteEventResult).toHaveBeenCalledWith('scored-trial', 'dog-a', written, SCORED_AT)
      expect(steps.indexOf('take lock')).toBeLessThan(steps.indexOf('write event result'))
      expect(steps.indexOf('write event result')).toBeLessThan(steps.indexOf('write registration'))
      expect(mockAudit).toHaveBeenCalledWith(
        expect.objectContaining({ auditKey: 'scored-trial:dog-a', messageKey: 'audit.messages.resultRecomputedPlace' })
      )

      // One patch a dog, with the result and the group: the open pages apply the last one of each.
      expect(patchesOfDog).toEqual([
        expect.objectContaining({
          eventResult: expect.objectContaining({ maxPoints: 80, result: null }),
          group: expect.objectContaining({ date: SCORED_DAYS.third }),
        }),
      ])
      const { registrations } = res
      expect(registrations.find((item) => item.id === 'dog-a')?.eventResult).toMatchObject({ maxPoints: 80 })
    })

    it('leaves the result alone when the round scores the same, and on the reserve list', async () => {
      // Without running orders a class does every post of the day: four on the first and on the third.
      const sameRound = scoredTrial({ rotations: undefined })
      await move(SCORED_DAYS.third, [scoredDog(), other], sameRound)

      mockReadEvent.mockResolvedValue(scoredTrial())
      await moveGroups(scoredTrial(), [{ group: { key: 'reserve' }, id: 'dog-a' }])

      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it('refuses a move that changes a result handed over to Kennelliitto', async () => {
      const kcState = { code: KC_STATE_HANDED_OVER, name: 'Luovutettu', readAt: '2030-06-02T10:00:00.000Z' }
      const refusal = await refusalOf(move(SCORED_DAYS.third, undefined, scoredTrial({ kcState })))

      expect(refusal).toEqual({ body: { error: 'resultsLocked' }, status: 423 })
      expect(mockWriteRegistrationFields).not.toHaveBeenCalled()
    })

    describe('and a published start number', () => {
      const startGroup = participantGroup(SCORED_DAYS.first, 7)
      const numbered = (overrides: Partial<JsonRegistration> = {}) => [scoredDog({ startGroup, ...overrides }), other]
      /** A classmate with a number on the day: the day has been drawn. */
      const drawnOn = (date: DayKey) =>
        scoredDog({
          eventResult: undefined,
          group: participantGroup(date, 1),
          id: 'dog-drawn',
          startGroup: participantGroup(date, 21),
        })
      const dayStates = [
        ['has numbers', true],
        ['has none', false],
      ] as const
      const handedOver = {
        kcState: { code: KC_STATE_HANDED_OVER, name: 'Luovutettu', readAt: '2030-06-02T10:00:00.000Z' },
      }
      // Without running orders a class does every post of the day: four on the first and on the third.
      const sameRound = { rotations: undefined }
      const expectNoDogWritten = () => {
        expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
        expect(mockWriteEventResult).not.toHaveBeenCalled()
        expect(mockRemoveRegistrationField).not.toHaveBeenCalled()
        expect(mockWriteRegistrationFields).not.toHaveBeenCalled()
      }

      it.each(dayStates)('refuses a day with fewer exercises and writes nothing, when it %s', async (_case, drawn) => {
        const refusal = await refusalOf(
          move(SCORED_DAYS.second, [...numbered(), ...(drawn ? [drawnOn(SCORED_DAYS.second)] : [])])
        )

        expect(refusal).toMatchObject({ body: { dogs: [{ exercises: [3], id: 'dog-a', number: 7 }] }, status: 409 })
        expectNoDogWritten()
      })

      it('goes along to a day that has numbers, under its own', async () => {
        const { steps } = recordWrites()

        const res = await move(
          SCORED_DAYS.third,
          [scoredDog({ startGroup }), drawnOn(SCORED_DAYS.third)],
          scoredTrial(sameRound)
        )

        const onNewDay = participantGroup(SCORED_DAYS.third, 7)
        expect(mockUpdateRegistrationField).toHaveBeenCalledTimes(1)
        expect(mockUpdateRegistrationField).toHaveBeenCalledWith('scored-trial', 'dog-a', 'startGroup', onNewDay)
        expect(steps.indexOf('update registration field')).toBeLessThan(steps.indexOf('write registration'))
        expect(mockRemoveRegistrationField).not.toHaveBeenCalled()
        expect(mockWriteEventResult).not.toHaveBeenCalled()
        expect(mockAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            auditKey: 'scored-trial:dog-a',
            messageKey: 'audit.messages.startNumberMoved',
            messageParams: expect.objectContaining({ number: 7 }),
          })
        )
        const { registrations } = res
        expect(registrations.find((item) => item.id === 'dog-a')?.startGroup).toEqual(onNewDay)
        expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
          'scored-trial',
          expect.arrayContaining([
            expect.objectContaining({ id: 'dog-a', startGroup: expect.objectContaining({ date: SCORED_DAYS.third }) }),
          ]),
          'org-1'
        )
        expect(mockPublishPublicStartList).toHaveBeenCalledWith('scored-trial')
      })

      it('is released on a day without numbers, before the group is written', async () => {
        const { steps } = recordWrites()

        await move(SCORED_DAYS.third, [scoredDog({ startGroup })], scoredTrial(sameRound))

        expect(mockRemoveRegistrationField).toHaveBeenCalledTimes(1)
        expect(mockRemoveRegistrationField).toHaveBeenCalledWith('scored-trial', 'dog-a', 'startGroup')
        expect(steps.indexOf('remove registration field')).toBeLessThan(steps.indexOf('write registration'))
        expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
        expect(mockAudit).toHaveBeenCalledWith(
          expect.objectContaining({ auditKey: 'scored-trial:dog-a', messageKey: 'audit.messages.startNumberReleased' })
        )
        expect(mockBroadcastEventRegistrations).toHaveBeenCalledWith(
          'scored-trial',
          expect.arrayContaining([expect.objectContaining({ id: 'dog-a', startGroup: null })]),
          'org-1'
        )
        expect(mockPublishPublicStartList).toHaveBeenCalledWith('scored-trial')
      })

      it.each([
        ['changes its result', scoredTrial(handedOver), numbered()],
        ['keeps its result', scoredTrial({ ...handedOver, ...sameRound }), numbered()],
        [
          "keeps a judge's result",
          scoredTrial({ ...handedOver, ...sameRound, eventType: 'NOME-B', stations: undefined }),
          numbered({ eventResult: { result: 'ALO1', updatedAt: SCORED_AT, updatedBy: 'Tulossihteeri' } }),
        ],
      ])('refuses another day once the results are handed over, when the move %s', async (_case, trial, dogs) => {
        for (const day of [[], [drawnOn(SCORED_DAYS.third)]]) {
          const refusal = await refusalOf(move(SCORED_DAYS.third, [...dogs, ...day], trial))

          expect(refusal).toEqual({ body: { error: 'resultsLocked' }, status: 423 })
          expectNoDogWritten()
        }
      })

      it('stays as it is within the group, with nothing said of it', async () => {
        await move(SCORED_DAYS.first, numbered())

        expect(mockWriteRegistrationFields).toHaveBeenCalled()
        expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
        expect(mockRemoveRegistrationField).not.toHaveBeenCalled()
        expect(mockAudit).not.toHaveBeenCalledWith(
          expect.objectContaining({ messageKey: 'audit.messages.startNumberMoved' })
        )
      })

      // Off the list a dog without a number has no day at all, which is no other day for its result.
      it.each([
        ['numbered, to the reserve list', GROUP_KEY_RESERVE, numbered()],
        ['numbered, to the cancelled', GROUP_KEY_CANCELLED, numbered()],
        ['without a number, to the reserve list', GROUP_KEY_RESERVE, undefined],
        ['without a number, to the cancelled', GROUP_KEY_CANCELLED, undefined],
      ])('lets a scored dog off the participants once the results are handed over: %s', async (_case, key, dogs) => {
        await moveTo({ key }, dogs, scoredTrial(handedOver))

        expect(mockWriteRegistrationFields).toHaveBeenCalled()
        expect(mockWriteEventResult).not.toHaveBeenCalled()
      })

      it('lets a dog without a result change its day in a trial handed over', async () => {
        await move(SCORED_DAYS.third, numbered({ eventResult: undefined }), scoredTrial(handedOver))

        expect(mockRemoveRegistrationField).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe('the order of its steps', () => {
    const publishMocks = {
      'publish counts': mockPublishEventCounts,
      'publish patches': mockBroadcastEventRegistrations,
      'publish start list': mockPublishPublicStartList,
    }
    afterEach(() => {
      for (const mock of [...Object.values(publishMocks), mockAudit, mockToEntrant]) mock.mockReset()
    })

    /** The writes, and beside them the messages, the log and what is published. */
    const recordSteps = () => {
      const { finish, steps } = recordWrites()
      for (const [step, publish] of Object.entries(publishMocks)) {
        publish.mockImplementation(() => finish(step))
      }
      mockToEntrant.mockImplementation((_eventId: string, id: string) => {
        steps.push(`tell entrant ${id}`)
      })
      mockAudit.mockImplementation(({ messageKey }: { messageKey: string }) =>
        finish(`audit ${messageKey.replace('audit.messages.', '')}`)
      )
      mockSend.mockImplementation(async (template) => {
        await finish(`send ${template}`)
        return { failed: [], ok: ['handler@example.com'] }
      })
      return steps
    }

    it('writes under the lock, then sends each message and logs it, and publishes last', async () => {
      const event = JSON.parse(JSON.stringify(eventWithALOClassInvited))
      const [participant, , , , , paid, unpaid] = jsonRegistrationsToEventWithALOInvited
      const waiting = { ...unpaid, group: { key: GROUP_KEY_RESERVE, number: 3 }, id: 'waiting', reserveNotified: 3 }
      const { group: place } = placeOf(participant)
      const stored = [participant, { ...paid, paidAmount: 123, paymentStatus: 'SUCCESS' }, unpaid, waiting]
      mockReadEventRegistrations.mockResolvedValueOnce(stored)
      mockReadEvent.mockResolvedValue(event)
      mockReadRegistration.mockImplementation(async (_eventId: string, id: string) => stored.find((r) => r.id === id))
      const steps = recordSteps()

      await moveGroups(event, [
        { group: place, id: paid.id },
        { group: place, id: unpaid.id },
        { cancelReason: 'sairas', group: { key: GROUP_KEY_CANCELLED }, id: participant.id },
      ])

      // The rows of the dogs are saved side by side; each is a write and its line in the log.
      const savedDogs = steps.lastIndexOf('audit groupChanged') + 1
      expect(steps[0]).toBe('take lock')
      expect(steps.slice(1, savedDogs).sort((a, b) => a.localeCompare(b))).toEqual([
        ...stored.map(() => 'audit groupChanged'),
        ...stored.map(() => 'write registration'),
      ])
      expect(steps.slice(savedDogs)).toEqual([
        'write event',
        'publish counts',
        'release lock',
        'send picked',
        'audit classEmailSent',
        'send invitation',
        'audit classEmailSent',
        'audit invitationAwaitingPayment',
        'send reserve',
        'audit classEmailSent',
        'update registration field',
        'send registration',
        'audit classEmailSent',
        'audit registrationCancelled',
        'publish patches',
        `tell entrant ${participant.id}`,
        `tell entrant ${paid.id}`,
        `tell entrant ${unpaid.id}`,
        'publish start list',
      ])
    })

    describe('which refusal a request that several apply to gets', () => {
      interface Situation {
        event?: Partial<JsonConfirmedEvent>
        moves: RegistrationGroupMove[]
      }
      const inPlace = (date: DayKey) => ({ date, key: `${date}-ap`, time: 'ap' as const })
      const dogs = [
        scoredDog(),
        scoredDog({ eventResult: undefined, group: participantGroup(SCORED_DAYS.first, 2), id: 'dog-b' }),
        scoredDog({
          class: 'AVO',
          eventResult: undefined,
          group: participantGroup(SCORED_DAYS.first, 3),
          id: 'dog-avo',
        }),
      ]
      const send = async (...situations: Situation[]) => {
        const trial = scoredTrial(Object.assign({}, ...situations.map(({ event }) => event)))
        mockReadEvent.mockResolvedValue(trial)
        mockReadEventRegistrations.mockResolvedValueOnce(dogs)
        const steps = recordSteps()
        const refusal = await refusalOf(
          moveGroups(
            trial,
            situations.flatMap(({ moves }) => moves)
          )
        )
        return { refusal, steps }
      }

      // In the order they are checked.
      const situations: [name: string, situation: Situation, refusal: { body: unknown; status: number }][] = [
        [
          'dogs of two classes',
          {
            moves: [
              { group: inPlace(SCORED_DAYS.first), id: 'dog-a' },
              { group: inPlace(SCORED_DAYS.first), id: 'dog-avo' },
            ],
          },
          { body: { error: 'Registration group moves must belong to one class.' }, status: 422 },
        ],
        [
          'a move the class does not allow',
          {
            event: { classes: [{ class: 'ALO', date: SCORED_DAYS.first, state: 'picked' }] },
            moves: [{ group: { key: GROUP_KEY_RESERVE }, id: 'dog-b' }],
          },
          {
            body: {
              error: 'groupMoveRefused',
              message: 'The class does not allow this move',
              reason: 'reserveAfterPicking',
            },
            status: 409,
          },
        ],
        [
          'a dog no longer in the trial',
          { moves: [{ group: inPlace(SCORED_DAYS.first), id: 'gone' }] },
          { body: { error: 'Registration groups have changed. Please refresh and retry.' }, status: 409 },
        ],
        [
          'scores that would be lost',
          { moves: [{ group: inPlace(SCORED_DAYS.second), id: 'dog-a' }] },
          { body: refusedMove, status: 409 },
        ],
      ]
      const neighbours = situations.slice(1).map((second, index) => {
        const first = situations[index]
        return { first, name: `${first[0]} before ${second[0]}`, second }
      })

      it.each(neighbours)('answers $name, and gives the lock back', async ({ first, second }) => {
        const alone = await send(second[1])
        expect(alone).toEqual({ refusal: second[2], steps: ['take lock', 'release lock'] })

        for (const write of Object.values(writeMocks)) write.mockReset()
        const both = await send(first[1], second[1])
        expect(both).toEqual({ refusal: first[2], steps: ['take lock', 'release lock'] })
      })
    })
  })
})
