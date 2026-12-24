import type { JsonConfirmedEvent, JsonRegistration, RegistrationMessage } from '../../types'
import { isEventClass } from '../../lib/eventClass'
import { getFrontendOrigin } from '../lib/api-gw'
import { audit } from '../lib/audit'
import { authorizeWithMemberOf } from '../lib/auth'
import { getStateFromTemplate, markParticipants } from '../lib/event'
import { assertEventOrganizerAccess } from '../lib/eventAuth'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, lambda, response } from '../lib/lambda'
import { publishParticipantPayments } from '../lib/payment'
import {
  createRegistrationPatch,
  createSentRegistrationMessagesAudit,
  findClassesToMark,
  getReadyRegistrationsByEventId,
  groupRegistrationsByClass,
  groupRegistrationsByClassAndGroup,
  sendTemplatedEmailToEventRegistrations,
  setReserveNotified,
} from '../lib/registration'
import { readEvent, writeEventFields } from '../lib/repositories/eventRepository'
import { publishEventPatch, publishRegistrationPatches } from '../lib/ws/actions'

const updatesParticipantState = (template: RegistrationMessage['template']) =>
  template === 'picked' || template === 'invitation'

/**
 * Mark classes as having received the specified template
 */
const markClassesAsReceived = async (
  confirmedEvent: JsonConfirmedEvent,
  classesToMark: string[],
  template: string
): Promise<JsonConfirmedEvent> => {
  let updatedEvent = confirmedEvent

  for (const classKey of classesToMark) {
    const state = getStateFromTemplate(template)
    // A class of the event, an own class among them (KOE-674); a classless trial's key is its format.
    const classToUse = isEventClass(confirmedEvent, classKey) ? classKey : undefined

    updatedEvent = await markParticipants(updatedEvent, state, classToUse)
  }

  return updatedEvent
}

const updateMessageState = async (
  eventId: string,
  template: RegistrationMessage['template'],
  confirmedEvent: JsonConfirmedEvent,
  registrations: JsonRegistration[],
  eventRegistrations: JsonRegistration[]
) => {
  if (template === 'invitation' && confirmedEvent.startListPublished === undefined) {
    confirmedEvent.startListPublished = false
    await writeEventFields(eventId, { set: { startListPublished: false } })
  }

  if (template === 'reserve') {
    await setReserveNotified(registrations)
    for (const registration of registrations) registration.reserveNotified = registration.group?.number ?? 999
  }

  if (!updatesParticipantState(template)) return confirmedEvent

  const registrationsByClass = groupRegistrationsByClass(eventRegistrations, confirmedEvent)
  const registrationsByClassAndGroup = groupRegistrationsByClassAndGroup(registrationsByClass)
  const classesToMark = findClassesToMark(registrationsByClassAndGroup, template)
  return markClassesAsReceived(confirmedEvent, classesToMark, template)
}

const publishMessageUpdates = async (
  eventId: string,
  template: RegistrationMessage['template'],
  confirmedEvent: JsonConfirmedEvent,
  registrationPatches: ReturnType<typeof createRegistrationPatch>[]
) => {
  await publishRegistrationPatches(eventId, registrationPatches, confirmedEvent.organizer.id)
  if (!updatesParticipantState(template)) return

  await publishEventPatch(
    {
      classes: confirmedEvent.classes,
      eventId,
      state: confirmedEvent.state,
      ...(template === 'invitation' ? { startListPublished: confirmedEvent.startListPublished } : {}),
    },
    confirmedEvent.organizer.id
  )
}

/** The registrations that have not had this message yet; a send that goes through marks them. */
const notYetSentIds = (registrations: JsonRegistration[], template: RegistrationMessage['template']) =>
  new Set(registrations.filter((registration) => !registration.messagesSent?.[template]).map(({ id }) => id))

const sendMessagesLambda = lambda('sendMessages', async (event) => {
  const origin = getFrontendOrigin(event)

  const { user, memberOf } = await authorizeWithMemberOf(event)

  const message: RegistrationMessage = parseJSONWithFallback(event.body)
  const { template, eventId, contactInfo, registrationIds, text } = message

  let confirmedEvent = await readEvent<JsonConfirmedEvent>(eventId)

  if (!confirmedEvent) {
    throw httpError(404, 'Event not found')
  }

  assertEventOrganizerAccess(user, memberOf, confirmedEvent)

  const eventRegistrations = await getReadyRegistrationsByEventId(eventId)

  const registrations = eventRegistrations?.filter((r) => registrationIds.includes(r.id))

  if (registrations?.length !== registrationIds.length) {
    throw httpError(400, 'Not all registrations were found, aborting!')
  }

  // The sender updates each registration's messagesSent in place, so what was there before is kept
  // as ids, not as the objects.
  const unsentIds = notYetSentIds(registrations, template)

  const { ok, failed } = await sendTemplatedEmailToEventRegistrations(
    template,
    { ...confirmedEvent, contactInfo },
    registrations,
    origin,
    text,
    user,
    ''
  )

  // The entrant's open page reads messagesSent (the confirmation request after picked, KOE-1567).
  // Told right after the send, which stored it, so a failure in what follows cannot cost the entrant
  // the news. Nothing after the send changes messagesSent or whether the event is open for payment
  // (marking the classes keeps it confirmed).
  const stillUnsentIds = notYetSentIds(registrations, template)
  await publishParticipantPayments(
    confirmedEvent,
    [...unsentIds].filter((id) => !stillUnsentIds.has(id))
  )

  confirmedEvent = await updateMessageState(eventId, template, confirmedEvent, registrations, eventRegistrations || [])

  await audit(
    createSentRegistrationMessagesAudit({
      event: confirmedEvent,
      failed,
      ok,
      registrations,
      template,
      user: user.name,
    })
  )

  // Registrations are also returned to the admin caller, so use the same
  // public patch shape for both channels. Workflow markers and the creation
  // idempotency key must never be exposed to clients.
  const registrationPatches = registrations.map((registration) => createRegistrationPatch(registration))
  await publishMessageUpdates(eventId, template, confirmedEvent, registrationPatches)

  const { state, classes, startListPublished } = confirmedEvent
  return response(200, { classes, failed, ok, registrations: registrationPatches, startListPublished, state }, event)
})

export default sendMessagesLambda
