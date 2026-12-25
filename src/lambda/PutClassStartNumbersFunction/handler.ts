import type { JsonConfirmedEvent, JsonRegistration, Patch } from '../../types'
import { startNumbersEnteredAudit } from '../../lib/audit'
import { audit, eventAuditKey } from '../lib/audit'
import { getLiveEvent, lockRegistrationGroups } from '../lib/event'
import { parseJSONWithFallback } from '../lib/json'
import { getParam, httpError, lambda, response } from '../lib/lambda'
import { readEventRegistrations } from '../lib/repositories/registrationRepository'
import { assertEntriesInClassSpace, authorizeStartNumberLink } from '../lib/startNumberLink'
import { parseStartNumberEntries, planStartNumbers } from '../lib/startNumbers'
import { publishPublicStartList, publishRegistrationPatches } from '../lib/ws/actions'

/**
 * The drawn numbers from a class secretary's tokenized link (KOE-1267). The same write as the event
 * secretary's endpoint — the same lock, the same validations, the same audit trail — with two
 * differences: the write is attributed to the class rather than a user, and the link may only touch
 * its own class's dogs and its own class's numbers. Publishing stays with the event secretary; this
 * link enters the draw and nothing else.
 */
const putClassStartNumbersLambda = lambda('putClassStartNumbers', async (event) => {
  const eventId = getParam(event, 'eventId')
  const eventClass = getParam(event, 'eventClass')

  const confirmedEvent = await getLiveEvent<JsonConfirmedEvent>(eventId)
  authorizeStartNumberLink(event, eventId, confirmedEvent, eventClass)

  const body = parseJSONWithFallback<{ numbers?: unknown }>(event.body, {})
  const numbers = parseStartNumberEntries(body.numbers)
  if (numbers.length === 0) throw httpError(422, 'nothing to do')

  const user = `Luokkasihteeri (${eventClass})`
  const releaseGroupsLock = await lockRegistrationGroups(eventId, 8)
  let patches: Patch<JsonRegistration>[] = []
  try {
    // As last written: a dog's stored result may follow its number, and is written over the one read here.
    const registrations = await readEventRegistrations(eventId, true)
    assertEntriesInClassSpace(confirmedEvent, registrations, eventClass, numbers)

    // A refusal over a stored result names only dogs given a number here, which are the class's own and on
    // the link's sheet already (KOE-1705).
    const writeNumbers = await planStartNumbers(confirmedEvent, registrations, numbers, user)
    patches = await writeNumbers()
    await audit({
      auditKey: eventAuditKey(confirmedEvent),
      ...startNumbersEnteredAudit(numbers.length, eventClass),
      user,
    })
  } finally {
    await releaseGroupsLock()
  }

  if (patches.length) {
    await publishRegistrationPatches(eventId, patches, confirmedEvent.organizer.id)
    await publishPublicStartList(eventId)
  }

  // The numbers alone: a result that followed its dog's number goes to the secretary's pages, not to the link.
  return response(200, { patches: patches.map(({ id, startGroup }) => ({ id, startGroup })) }, event)
})

export default putClassStartNumbersLambda
