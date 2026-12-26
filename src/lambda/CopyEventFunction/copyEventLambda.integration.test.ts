import type { JsonDogEvent, JsonPaymentTransaction, JsonRegistration, JsonUser } from '../../types'
import { vi } from 'vitest'
import { jsonRegistrationsToEventWithParticipantsInvited } from '../../__mockData__/registrations'
import { addDays } from '../../lib/day'
import { groupKeyOf } from '../../lib/event'
import { GROUP_KEY_RESERVE } from '../../lib/registration'
import { constructAPIGwEvent } from '../test-utils/helpers'
import { storedEvent, storedUser, uniqueId } from '../test-utils/integration'
import CustomDynamoClient from '../utils/CustomDynamoClient'

/**
 * What the secretary can do with a copy made with its registrations, against real tables (KOE-1780):
 * the copy is a draft whose classes nobody has picked, so nothing the source event did may send a
 * message from the copy or stop a move or a payment in it.
 */

const mockAuthorizeWithMemberOf = vi.fn<() => Promise<{ memberOf: string[]; user: JsonUser }>>()
vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))

const mockSendTemplatedMail = vi.fn()
vi.doMock('../lib/email', async () => ({
  ...(await vi.importActual<typeof import('../lib/email')>('../lib/email')),
  sendTemplatedMail: mockSendTemplatedMail,
}))
vi.doMock('../lib/secrets', async () => ({
  ...(await vi.importActual<typeof import('../lib/secrets')>('../lib/secrets')),
  getRegistrationEditTokenSecret: () => 'integration-secret',
}))
vi.doMock('../lib/ws/actions', () => ({
  publishEventChange: vi.fn(),
  publishEventCounts: vi.fn(),
  publishParticipantRegistrationPatches: vi.fn(),
  publishPublicStartList: vi.fn(),
  publishRegistrationPatches: vi.fn(),
}))

const { default: copyEventLambda } = await import('./handler')
const { default: putRegistrationGroupsLambda } = await import('../PutRegistrationGroupsFunction/handler')
const { createPaymentTransaction } = await import('../lib/repositories/transactionRepository')

const events = new CustomDynamoClient('EventTable')
const registrations = new CustomDynamoClient('EventRegistrationTable')

describe('a copy of an event with its registrations, against DynamoDB-local', () => {
  /** A trial with ALO invited: a paid participant, and two paid dogs notified of their reserve places. */
  const copyInvitedEvent = async () => {
    const source = storedEvent({ state: 'confirmed' })
    source.classes = [{ class: 'ALO', date: source.startDate, places: 3, state: 'invited' }]
    const [dog] = jsonRegistrationsToEventWithParticipantsInvited
    const row = (id: string, group: JsonRegistration['group'], sent: Partial<JsonRegistration>): JsonRegistration => ({
      ...dog,
      class: 'ALO',
      dates: [{ date: source.startDate, time: 'ap' }],
      dog: { ...dog.dog, regNo: uniqueId('dog') },
      eventId: source.id,
      group,
      id,
      paidAmount: 1000,
      paidAt: '2026-01-01T00:00:00.000Z',
      paymentStatus: 'SUCCESS',
      state: 'ready',
      ...sent,
    })
    const start = groupKeyOf(source.startDate, 'ap')
    await events.write(source)
    await registrations.batchWrite([
      row(
        'participant',
        { date: source.startDate, key: start, number: 1, time: 'ap' },
        { confirmed: true, messagesSent: { invitation: true, picked: true } }
      ),
      row('reserve-1', { key: GROUP_KEY_RESERVE, number: 1 }, { reserveNotified: 1 }),
      row('reserve-2', { key: GROUP_KEY_RESERVE, number: 2 }, { reserveNotified: 2 }),
    ])
    // DynamoDB holds the open transactions as a set, which the payments add to.
    await registrations.update({ eventId: source.id, id: 'reserve-1' }, { add: { openPayments: new Set(['tx-1']) } })
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: [source.organizer.id], user: storedUser() })

    const startDate = addDays(source.startDate, 7)
    const answer = await copyEventLambda(constructAPIGwEvent({ id: source.id, startDate }))
    expect(answer.statusCode).toBe(200)
    const copy: JsonDogEvent = JSON.parse(answer.body)
    return { copy, participants: { date: startDate, key: groupKeyOf(startDate, 'ap'), time: 'ap' as const } }
  }

  const move = (eventId: string, id: string, group: { key: string }) =>
    putRegistrationGroupsLambda(constructAPIGwEvent([{ group, id }], { pathParameters: { eventId } }))

  beforeEach(() => vi.clearAllMocks())

  it('sends nothing for a dog lifted from the reserve list and lets it go back', async () => {
    const { copy, participants } = await copyInvitedEvent()

    const lifted = await move(copy.id, 'reserve-1', participants)

    expect(lifted.statusCode).toBe(200)
    expect(mockSendTemplatedMail).not.toHaveBeenCalled()

    const returned = await move(copy.id, 'reserve-1', { key: GROUP_KEY_RESERVE })

    expect(returned.statusCode).toBe(200)
    expect(mockSendTemplatedMail).not.toHaveBeenCalled()
  })

  it('tells no reserve of a better place before the copy has told it one', async () => {
    const { copy, participants } = await copyInvitedEvent()
    // The secretary picks the copy's own class.
    await events.update({ id: copy.id }, { set: { 'classes.0.state': 'picked' } })

    const lifted = await move(copy.id, 'reserve-1', participants)

    expect(JSON.parse(lifted.body)).toMatchObject({
      pickedOk: ['handler@example.com', 'owner@example.com'],
      reserveOk: [],
    })
  })

  it('takes a payment for an entry whose payment was open in the source', async () => {
    const { copy } = await copyInvitedEvent()
    const createdAt = '2026-01-02T00:00:00.000Z'
    const transactionId = uniqueId('tx')
    const payment: JsonPaymentTransaction = {
      amount: 1000,
      createdAt,
      reference: `${copy.id}:reserve-1`,
      stamp: uniqueId('stamp'),
      status: 'new',
      transactionId,
      type: 'payment',
      user: 'test',
    }

    await createPaymentTransaction(payment, copy.id, 'reserve-1', createdAt)

    await expect(
      registrations.read<JsonRegistration>({ eventId: copy.id, id: 'reserve-1' }, true)
    ).resolves.toMatchObject({ openPayments: [transactionId], paidAmount: 1000, paymentStatus: 'SUCCESS' })
  })

  it('gives a copied NOME-B SM the ranking period of its own entry', async () => {
    const source = storedEvent({
      classes: [],
      entryEndDate: '2031-06-01',
      eventType: 'NOME-B SM',
      qualificationStartDate: '2030-06-02',
      startDate: '2031-06-14',
    })
    await events.write(source)
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: [source.organizer.id], user: storedUser() })

    const answer = await copyEventLambda(constructAPIGwEvent({ id: source.id, startDate: '2032-06-12' }))

    // Stored as such: the secretary's list reads it before the draft is saved for the first time.
    const { id }: JsonDogEvent = JSON.parse(answer.body)
    await expect(events.read<JsonDogEvent>({ id }, true)).resolves.toMatchObject({
      entryEndDate: '2032-05-30',
      qualificationStartDate: '2031-06-02',
    })
  })
})
