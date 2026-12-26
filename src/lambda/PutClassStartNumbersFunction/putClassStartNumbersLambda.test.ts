import type { APIGatewayProxyEvent } from 'aws-lambda'
import type { RegistrationClass } from '../../types'
import { vi } from 'vitest'
import { asJsonConfirmedEvent, asJsonRegistration, deletedEvent, eventNotFound } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'
import { participantGroup, refusedMove, SCORED_DAYS, scoredDog, scoredTrial } from '../test-utils/scoredTrial'

const mockLambda = vi.fn((_name, fn) => fn)
const mockResponse = vi.fn()
const mockGetParam = vi.fn()
const mockAudit = vi.fn()
const mockRegistrationAuditKey = vi.fn()
const mockEventAuditKey = vi.fn()
const mockGetEvent = vi.fn()
const mockGetLiveEvent = vi.fn()
const mockLockRegistrationGroups = vi.fn()
const mockReadEventRegistrations = vi.fn()
const mockUpdateRegistrationField = vi.fn()
const mockWriteEventResult = vi.fn()
const mockRemoveRegistrationField = vi.fn()
const mockPublishRegistrationPatches = vi.fn()
const mockPublishPublicStartList = vi.fn()

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  getParam: mockGetParam,
  LambdaError: class LambdaError extends Error {
    constructor(
      public statusCode: number,
      message: string
    ) {
      super(message)
    }
  },
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/audit', () => ({
  audit: mockAudit,
  eventAuditKey: mockEventAuditKey,
  registrationAuditKey: mockRegistrationAuditKey,
}))
vi.doMock('../lib/event', () => ({
  getEvent: mockGetEvent,
  getLiveEvent: mockGetLiveEvent,
  lockRegistrationGroups: mockLockRegistrationGroups,
}))
vi.doMock('../lib/repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
  removeRegistrationField: mockRemoveRegistrationField,
  updateRegistrationField: mockUpdateRegistrationField,
  writeEventResult: mockWriteEventResult,
}))
// The real publishers run, their guard included (KOE-1583); the connection scan below them is the boundary.
const mockQueryAdminConnections = vi.fn()
vi.doMock('../lib/ws/connectionRepository', () => ({
  queryAdminConnections: mockQueryAdminConnections,
  queryPublicConnections: vi.fn().mockResolvedValue([]),
  removeConnection: vi.fn(),
}))
vi.doMock('../lib/ws/actions', () => ({
  publishPublicStartList: mockPublishPublicStartList,
  publishRegistrationPatches: mockPublishRegistrationPatches,
}))

const { default: putClassStartNumbersLambda } = await import('./handler')
// Imported after the mocks: its own imports reach the publishers, which must load on the mocked scan.
const { getStartNumberLinkToken } = await import('../lib/startNumberLink')
const actualActions = await vi.importActual<typeof import('../lib/ws/actions')>('../lib/ws/actions')

const confirmedEvent = asJsonConfirmedEvent({
  classes: [{ class: 'ALO' }, { class: 'AVO' }],
  eventType: 'NOWT',
  id: 'event-1',
  organizer: { id: 'org-1', name: 'Org' },
})

/** ALO holds 1–2 of the working order, AVO 3–4: each class draws within the numbers it holds. */
const registration = (id: string, eventClass: RegistrationClass, number: number) =>
  asJsonRegistration({
    class: eventClass,
    eventId: 'event-1',
    group: { date: '2026-09-12', key: `${eventClass}-AP`, number },
    id,
  })

const apiEvent = (body: unknown, token?: string): APIGatewayProxyEvent => {
  const bearer = token ?? getStartNumberLinkToken('event-1', confirmedEvent, 'ALO')
  const partial: Pick<APIGatewayProxyEvent, 'body' | 'headers'> = {
    body: JSON.stringify(body),
    headers: { authorization: `Bearer ${bearer}` },
  }

  // Safe: the handler and every mocked collaborator touch only these two fields.
  return partial as APIGatewayProxyEvent
}

describe('putClassStartNumbersLambda', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetParam.mockImplementation((_event, name: string) => (name === 'eventId' ? 'event-1' : 'ALO'))
    mockGetLiveEvent.mockResolvedValue(confirmedEvent)
    mockLockRegistrationGroups.mockResolvedValue(vi.fn())
    mockReadEventRegistrations.mockResolvedValue([
      registration('alo-1', 'ALO', 1),
      registration('alo-2', 'ALO', 2),
      registration('avo-1', 'AVO', 3),
    ])
    mockQueryAdminConnections.mockResolvedValue([])
    mockPublishRegistrationPatches.mockImplementation(actualActions.publishRegistrationPatches)
    mockPublishPublicStartList.mockImplementation(actualActions.publishPublicStartList)
  })

  it('answers with the written draw when the live pushes after the write fail (KOE-1583)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockQueryAdminConnections.mockRejectedValue(new Error('scan failed'))

    await putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'alo-1', startNumber: 2 }] }))

    expect(mockUpdateRegistrationField).toHaveBeenCalledWith('event-1', 'alo-1', 'startGroup', expect.anything())
    expect(mockResponse).toHaveBeenCalledWith(200, expect.anything(), expect.anything())
    expect(loggedLines(errorSpy)).toEqual([
      expect.objectContaining({ message: 'live push failed', publication: 'registration patches' }),
      expect.objectContaining({ message: 'live push failed', publication: 'public start list' }),
    ])
  })

  it('writes the class draw and publishes it to the secretary watching', async () => {
    await putClassStartNumbersLambda(
      apiEvent({
        numbers: [
          { id: 'alo-1', startNumber: 2 },
          { id: 'alo-2', startNumber: 1 },
        ],
      })
    )

    expect(mockUpdateRegistrationField).toHaveBeenCalledWith('event-1', 'alo-1', 'startGroup', expect.anything())
    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload.patches).toHaveLength(2)
    expect(mockPublishRegistrationPatches).toHaveBeenCalledWith('event-1', payload.patches, 'org-1')
    // The numbers are on the public rows as well, once the class has published them (KOE-1358).
    expect(mockPublishPublicStartList).toHaveBeenCalledWith(confirmedEvent.id)
  })

  it('publishes the start list only after the draw is written and the lock is released (KOE-1516)', async () => {
    // The published list's version is the time it was read, so it has to be read after the writes.
    const steps: string[] = []
    const step = (name: string) => async () => {
      await Promise.resolve()
      steps.push(name)
    }
    mockUpdateRegistrationField.mockImplementation(step('write number'))
    mockLockRegistrationGroups.mockResolvedValue(step('release lock'))
    mockPublishPublicStartList.mockImplementation(step('publish start list'))

    await putClassStartNumbersLambda(
      apiEvent({
        numbers: [
          { id: 'alo-1', startNumber: 2 },
          { id: 'alo-2', startNumber: 1 },
        ],
      })
    )

    expect(steps).toEqual(['write number', 'write number', 'release lock', 'publish start list'])
  })

  it('attributes the write to the class, so the trail says who drew', async () => {
    await putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'alo-1', startNumber: 2 }] }))

    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        messageKey: 'audit.messages.startNumbersEnteredClass',
        messageParams: { count: 1, eventClass: 'ALO' },
        user: 'Luokkasihteeri (ALO)',
      })
    )
  })

  it('refuses a number of another class, which is the whole point of the link', async () => {
    await expect(
      putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'alo-1', startNumber: 3 }] }))
    ).rejects.toMatchObject({ body: { error: 'startNumberOutsideClass', number: 3 }, status: 422 })

    expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
  })

  it("refuses another class's dog", async () => {
    await expect(putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'avo-1', startNumber: 1 }] }))).rejects.toThrow(
      'does not run in ALO'
    )

    expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
  })

  it('refuses a wrong token without reading the registrations', async () => {
    await expect(
      putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'alo-1', startNumber: 2 }] }, 'wrong'))
    ).rejects.toThrow('not found')

    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
  })

  // KOE-1586: the link of a deleted event still took a draw.
  it('answers a deleted event as a missing one, and writes nothing', async () => {
    mockGetEvent.mockResolvedValue(deletedEvent(confirmedEvent))
    mockGetLiveEvent.mockRejectedValue(eventNotFound('event-1'))

    await expect(
      putClassStartNumbersLambda(apiEvent({ numbers: [{ id: 'alo-1', startNumber: 2 }] }))
    ).rejects.toMatchObject({ status: 404 })

    expect(mockGetLiveEvent).toHaveBeenCalledWith('event-1')
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
  })

  describe('a dog numbered twice in one draw (KOE-1616)', () => {
    it.each([
      ['the same number', 2],
      ['another number', 1],
    ])('refuses it with %s before taking the lock, and writes and audits nothing', async (_name, again) => {
      await expect(
        putClassStartNumbersLambda(
          apiEvent({
            numbers: [
              { id: 'alo-1', startNumber: 2 },
              { id: 'alo-1', startNumber: again },
            ],
          })
        )
      ).rejects.toMatchObject({ body: { error: 'startNumberEntryRepeated', id: 'alo-1' }, status: 422 })

      expect(mockLockRegistrationGroups).not.toHaveBeenCalled()
      expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
      expect(mockAudit).not.toHaveBeenCalled()
    })

    it('refuses more entries than the class has dogs, which only repeats can make', async () => {
      const numbers = Array.from({ length: 100 }, () => ({ id: 'alo-1', startNumber: 2 }))

      await expect(putClassStartNumbersLambda(apiEvent({ numbers }))).rejects.toMatchObject({ status: 422 })

      expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
      expect(mockAudit).not.toHaveBeenCalled()
    })
  })

  it('has nothing to do without numbers', async () => {
    await expect(putClassStartNumbersLambda(apiEvent({ numbers: [] }))).rejects.toMatchObject({
      body: 'nothing to do',
      status: 422,
    })

    expect(mockLockRegistrationGroups).not.toHaveBeenCalled()
  })

  describe('the stored result of a dog given another number (KOE-1705)', () => {
    /** The class holds the numbers of its working order, so the number asked for is another dog's place. */
    const number = (startNumber: number) => {
      const trial = scoredTrial()
      const place = scoredDog({
        dog: { ...scoredDog().dog, name: 'Koira B', regNo: 'FI10002/20' },
        eventResult: undefined,
        group: participantGroup(SCORED_DAYS.first, startNumber),
        id: 'dog-b',
      })
      mockGetLiveEvent.mockResolvedValue(trial)
      mockGetEvent.mockResolvedValue(trial)
      mockReadEventRegistrations.mockResolvedValue([scoredDog(), place])
      return putClassStartNumbersLambda(
        apiEvent({ numbers: [{ id: 'dog-a', startNumber }] }, getStartNumberLinkToken('event-1', trial, 'ALO'))
      )
    }

    it('refuses a number that would lose scores, naming only the dog on its own sheet', async () => {
      await expect(number(12)).rejects.toMatchObject({ body: refusedMove, status: 409 })

      expect(mockUpdateRegistrationField).not.toHaveBeenCalled()
      expect(mockWriteEventResult).not.toHaveBeenCalled()
    })

    it("works the result out against the new number's running order, and keeps it from the link's answer", async () => {
      await number(20)

      // The result is written over the one read, so the rows are read as last written.
      expect(mockReadEventRegistrations).toHaveBeenCalledWith('event-1', true)

      const written = expect.objectContaining({ maxPoints: 80, updatedBy: 'Luokkasihteeri (ALO)' })
      expect(mockWriteEventResult).toHaveBeenCalledWith('scored-trial', 'dog-a', written, expect.any(String))
      const startGroup = expect.objectContaining({ number: 20 })
      expect(mockResponse).toHaveBeenCalledWith(200, { patches: [{ id: 'dog-a', startGroup }] }, expect.anything())
      expect(mockPublishRegistrationPatches).toHaveBeenCalledWith(
        'event-1',
        [{ eventResult: expect.objectContaining({ maxPoints: 80 }), id: 'dog-a', startGroup }],
        'org-1'
      )
    })
  })
})
