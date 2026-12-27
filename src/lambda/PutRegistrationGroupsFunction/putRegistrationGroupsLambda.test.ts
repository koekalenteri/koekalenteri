import type { JsonConfirmedEvent, JsonRegistration, JsonUser } from '../../types'
import { vi } from 'vitest'
import { eventWithParticipantsInvited } from '../../__mockData__/events'
import { jsonRegistrationsToEventWithParticipantsInvited } from '../../__mockData__/registrations'
import { CONFIG } from '../config'
import { httpError } from '../lib/lambda'
import { constructAPIGwEvent, eventNotFound } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const mockAuthorizeWithMemberOf = vi.fn<typeof import('../lib/auth').authorizeWithMemberOf>()
vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))

const mockGetEvent = vi.fn<(eventId: string) => Promise<JsonConfirmedEvent>>()
vi.doMock('../lib/event', () => ({ getEvent: mockGetEvent }))

// What refuses a move and what one writes, sends and publishes is the workflow's own (lib/registrationGroups.test.ts).
const mockMoveRegistrationGroups = vi.fn<typeof import('../lib/registrationGroups').moveRegistrationGroups>()
vi.doMock('../lib/registrationGroups', () => ({ moveRegistrationGroups: mockMoveRegistrationGroups }))

const { default: putRegistrationGroupsLambda } = await import('./handler')

describe('putRegistrationGroupsLambda', () => {
  const errorSpy = vi.spyOn(console, 'error')

  const user: JsonUser = {
    admin: true,
    createdAt: '',
    createdBy: 'test',
    email: 'test@example.com',
    id: '',
    modifiedAt: '',
    modifiedBy: 'test',
    name: 'Test User',
  }
  const trial: JsonConfirmedEvent = JSON.parse(JSON.stringify(eventWithParticipantsInvited))
  const [registration] = jsonRegistrationsToEventWithParticipantsInvited
  const emails = {
    cancelledFailed: [],
    cancelledOk: [],
    invitationAwaitingPayment: ['waiting@example.com'],
    invitedFailed: [],
    invitedOk: [],
    pickedFailed: [],
    pickedOk: ['picked@example.com'],
    reserveFailed: [],
    reserveOk: [],
  }
  const move = { group: { key: 'reserve' }, id: 'dog-a' }

  const send = (body: unknown, origin = 'https://other.example') =>
    putRegistrationGroupsLambda(
      constructAPIGwEvent(body, { headers: { origin }, method: 'PUT', pathParameters: { eventId: trial.id } })
    )

  beforeEach(() => {
    errorSpy.mockReset()
    mockAuthorizeWithMemberOf.mockReset().mockResolvedValue({ memberOf: [], user })
    mockGetEvent.mockReset().mockResolvedValue(trial)
    mockMoveRegistrationGroups
      .mockReset()
      .mockResolvedValue({ confirmedEvent: { ...trial, entries: 5 }, emails, registrations: [registration] })
  })

  it('hands on the moves, the event and the user, with the address of the frontend', async () => {
    const res = await send([move])

    expect(res.statusCode).toBe(200)
    expect(mockGetEvent).toHaveBeenCalledWith(trial.id)
    expect(mockMoveRegistrationGroups).toHaveBeenCalledTimes(1)
    expect(mockMoveRegistrationGroups).toHaveBeenCalledWith({
      event: trial,
      moves: [move],
      origin: CONFIG.frontendURL,
      user,
    })
  })

  it('hands on everything a move may carry', async () => {
    const full = {
      ...move,
      beforeId: 'dog-b',
      cancelReason: 'dog-heat',
      group: { date: trial.startDate, key: `${trial.startDate}-ap`, time: 'ap' },
    }

    const res = await send([full])

    expect(res.statusCode).toBe(200)
    expect(mockMoveRegistrationGroups).toHaveBeenCalledWith(expect.objectContaining({ moves: [full] }))
  })

  describe('in the dev stage', () => {
    const { stageName } = CONFIG
    beforeEach(() => {
      CONFIG.stageName = 'dev'
    })
    afterEach(() => {
      CONFIG.stageName = stageName
    })

    it('hands on the address of the local frontend', async () => {
      await send([move], 'http://localhost:3000')

      expect(mockMoveRegistrationGroups).toHaveBeenCalledWith(
        expect.objectContaining({ origin: 'http://localhost:3000' })
      )
    })
  })

  it('accepts legacy moves containing eventId', async () => {
    const legacy = { ...move, eventId: 'incorrect-event-id' }

    const res = await send([legacy])

    expect(res.statusCode).toBe(200)
    expect(mockGetEvent).toHaveBeenCalledWith(trial.id)
    expect(mockMoveRegistrationGroups).toHaveBeenCalledWith(expect.objectContaining({ moves: [legacy] }))
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('answers the counts, the addresses written to and the entries with their edit tokens', async () => {
    const res = await send([move])

    const { items, ...answer } = JSON.parse(res.body)
    expect(answer).toEqual({ classes: trial.classes, entries: 5, ...emails })
    expect(items).toEqual([{ ...registration, editToken: expect.any(String) }])
  })

  it('leaves the internals of a creation and the version of the edit token out of the answer', async () => {
    const stored: JsonRegistration = { ...registration, creationIdempotencyKey: 'key', editTokenVersion: 2 }
    mockMoveRegistrationGroups.mockResolvedValue({ confirmedEvent: trial, emails, registrations: [stored] })

    const res = await send([move])

    expect(JSON.parse(res.body).items).toEqual([{ ...registration, editToken: expect.any(String) }])
  })

  it('answers a refusal of the workflow as it is', async () => {
    mockMoveRegistrationGroups.mockRejectedValue(httpError(409, { error: 'groupMoveRefused', reason: 'closed' }))

    const res = await send([move])

    expect(res.statusCode).toBe(409)
    expect(JSON.parse(res.body)).toEqual({ error: 'groupMoveRefused', reason: 'closed' })
  })

  describe('what it refuses itself', () => {
    afterEach(() => {
      expect(mockMoveRegistrationGroups).not.toHaveBeenCalled()
    })

    it('should return 401 if authorization fails', async () => {
      mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

      const res = await send('test')

      expect(res.statusCode).toBe(401)
    })

    it.each([undefined, null, [], {}])('should return 422 with invalid groups: %p, before the event', async (body) => {
      mockGetEvent.mockRejectedValue(eventNotFound(trial.id))

      const res = await send(body)

      expect(res.statusCode).toBe(422)
      expect(mockGetEvent).not.toHaveBeenCalled()
    })

    it.each([['bad'], [1]])('returns 422 for primitive move entries', async (...body) => {
      const res = await send(body)

      expect(res.statusCode).toBe(422)
      expect(loggedLines(errorSpy)).toEqual([
        expect.objectContaining({ message: 'no valid registration group moves', moves: 1 }),
      ])
    })

    it('returns 422 without applying any move when a batch contains a malformed entry', async () => {
      const res = await send([move, 'malformed'])

      expect(res.statusCode).toBe(422)
      expect(loggedLines(errorSpy)).toEqual([
        expect.objectContaining({ message: 'invalid registration group moves', moves: 2, valid: 1 }),
      ])
    })

    it('refuses a move to a day sent as an instant (KOE-1587)', async () => {
      const res = await send([
        { group: { date: '2026-08-14T21:00:00.000Z', key: '2026-08-15-ap', time: 'ap' }, id: 'dog-a' },
      ])

      expect(res.statusCode).toBe(400)
    })

    it('should reject users outside the event organizer', async () => {
      mockAuthorizeWithMemberOf.mockResolvedValue({
        memberOf: ['another-organizer'],
        user: { ...user, admin: false },
      })

      const res = await send([move])

      expect(res.statusCode).toBe(403)
    })
  })
})
