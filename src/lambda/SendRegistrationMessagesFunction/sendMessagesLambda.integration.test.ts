import type { JsonDogEvent, JsonRegistration, JsonUser } from '../../types'
import { vi } from 'vitest'
import { jsonRegistrationsToEventWithParticipantsInvited } from '../../__mockData__/registrations'
import { constructAPIGwEvent } from '../test-utils/helpers'
import { storedEvent, storedUser } from '../test-utils/integration'
import CustomDynamoClient from '../utils/CustomDynamoClient'

/**
 * The handler against real tables, with what others store while its emails go out (KOE-1521): the send
 * takes seconds, and what it writes after must not bring back the event as it was before.
 */

const mockAuthorizeWithMemberOf = vi.fn<() => Promise<{ memberOf: string[]; user: JsonUser }>>()
vi.doMock('../lib/auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))

// The mail is the moment another request gets in.
const mockSendTemplatedMail = vi.fn<() => Promise<void>>()
vi.doMock('../lib/email', async () => ({
  ...(await vi.importActual<typeof import('../lib/email')>('../lib/email')),
  sendTemplatedMail: mockSendTemplatedMail,
}))
vi.doMock('../lib/secrets', async () => ({
  ...(await vi.importActual<typeof import('../lib/secrets')>('../lib/secrets')),
  getRegistrationEditTokenSecret: () => 'integration-secret',
}))

const mockPublishEventPatch = vi.fn()
const mockPublishPublicStartList = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishEventPatch: mockPublishEventPatch,
  publishParticipantRegistrationPatches: vi.fn(),
  publishPublicStartList: mockPublishPublicStartList,
  publishRegistrationPatches: vi.fn(),
}))

const { default: sendMessagesLambda } = await import('./handler')

const events = new CustomDynamoClient('EventTable')
const registrations = new CustomDynamoClient('EventRegistrationTable')

describe('sendMessagesLambda against DynamoDB-local', () => {
  /** An event with one participant in each class, ALO invited and AVO about to be. */
  const seed = async (overrides: Partial<JsonDogEvent> = {}) => {
    const event = storedEvent({ state: 'picked', ...overrides })
    event.classes = event.classes.map((item) => ({ ...item, state: item.class === 'ALO' ? 'invited' : 'picked' }))
    const [alo, , avo] = jsonRegistrationsToEventWithParticipantsInvited
    const rows: JsonRegistration[] = [
      { ...alo, eventId: event.id, messagesSent: { invitation: true } },
      { ...avo, eventId: event.id },
    ]
    await events.write(event)
    await registrations.batchWrite(rows)
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: [event.organizer.id], user: storedUser() })
    return { avo: rows[1], event }
  }

  const invite = ({ avo, event }: Awaited<ReturnType<typeof seed>>) =>
    sendMessagesLambda(
      constructAPIGwEvent({
        contactInfo: {},
        eventId: event.id,
        registrationIds: [avo.id],
        template: 'invitation',
        text: '',
      })
    )

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendTemplatedMail.mockResolvedValue(undefined)
  })

  it('leaves a start list hidden that was hidden while the invitations went out', async () => {
    const seeded = await seed({ startListPublished: { ALO: true } })
    const { id } = seeded.event
    mockSendTemplatedMail.mockImplementationOnce(async () => {
      await events.update({ id }, { set: { startListPublished: { ALO: false } } })
    })

    const result = await invite(seeded)

    expect(result.statusCode).toBe(200)
    await expect(events.read<JsonDogEvent>({ id }, true)).resolves.toMatchObject({
      classes: [
        { class: 'ALO', state: 'invited' },
        { class: 'AVO', state: 'invited' },
      ],
      startListPublished: { ALO: false },
      state: 'invited',
    })
    expect(JSON.parse(result.body)).toMatchObject({ startListPublished: { ALO: false }, state: 'invited' })
    expect(mockPublishEventPatch).toHaveBeenCalledWith(
      expect.objectContaining({ startListPublished: { ALO: false } }),
      seeded.event.organizer.id
    )
  })

  it('leaves the counts and the places stored while the invitations went out', async () => {
    const seeded = await seed()
    const { id } = seeded.event
    mockSendTemplatedMail.mockImplementationOnce(async () => {
      await events.update({ id }, { set: { 'classes.0.entries': 17, 'classes.1.places': 23 } })
    })

    await invite(seeded)

    await expect(events.read<JsonDogEvent>({ id }, true)).resolves.toMatchObject({
      classes: [
        { class: 'ALO', entries: 17, state: 'invited' },
        { class: 'AVO', places: 23, state: 'invited' },
      ],
      startListPublished: false,
    })
  })

  it('leaves an event cancelled that was cancelled while the invitations went out', async () => {
    const seeded = await seed()
    const { id } = seeded.event
    mockSendTemplatedMail.mockImplementationOnce(async () => {
      await events.update({ id }, { set: { state: 'cancelled' } })
    })

    await invite(seeded)

    await expect(events.read<JsonDogEvent>({ id }, true)).resolves.toMatchObject({ state: 'cancelled' })
  })
})
