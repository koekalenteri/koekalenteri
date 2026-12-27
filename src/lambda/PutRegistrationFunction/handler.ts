import type { APIGatewayProxyEvent } from 'aws-lambda'
import type { AuditActor } from '../../lib/audit'
import type { JsonConfirmedEvent, JsonRegistration, JsonRegistrationPatchRequest, Patch } from '../../types'
import { isEventOver } from '../../lib/event'
import { registrationActor } from '../../lib/registration'
import { registrationBodySchema } from '../../lib/schema/registration'
import { patchMerge } from '../../lib/utils'
import { getFrontendOrigin } from '../lib/api-gw'
import { authorize } from '../lib/auth'
import { normalizeRegistrationEmails } from '../lib/emailSuppression'
import { getLiveEvent } from '../lib/event'
import { parseJSONWithFallback } from '../lib/json'
import { httpError, isPatchRequest, lambda, response } from '../lib/lambda'
import { participantRegistrationRequest, saveParticipantRegistration } from '../lib/participantRegistration'
import { participantResponse } from '../lib/payments/payment'
import { authorizeRegistrationAccess, getRegistration, publicRegistrationPatch } from '../lib/registration'
import { parseRegistrationRequest } from '../lib/registrationWorkflow'
import { validateBody } from '../lib/request'

const getData = async (registration: Patch<JsonRegistration>) => {
  const eventId = typeof registration.eventId === 'string' ? registration.eventId : ''
  const id = typeof registration.id === 'string' ? registration.id : undefined
  const confirmedEvent = await getLiveEvent<JsonConfirmedEvent>(eventId)
  const existing = id ? await getRegistration(eventId, id) : undefined

  return { confirmedEvent, existing }
}

/** The request body as the registration to store, or as the operations to apply to a stored one. */
const parsePublicRegistrationBody = (event: APIGatewayProxyEvent) => {
  const patchRequest = isPatchRequest(event)
  const body: Patch<JsonRegistration> | JsonRegistrationPatchRequest = parseJSONWithFallback(event.body)
  validateBody(registrationBodySchema, body)

  const request = parseRegistrationRequest(body, patchRequest)
  if ('invalid' in request) throw httpError(400, { message: `Bad request: ${request.invalid}` })
  const { operationRequest } = request
  const registration = operationRequest
    ? request.registration
    : normalizeRegistrationEmails(publicRegistrationPatch(request.registration, Boolean(request.registration.id)))

  if (patchRequest && (!registration.eventId || !registration.id)) {
    throw httpError(400, { message: 'Bad request: PATCH requires eventId and id' })
  }

  return { operationRequest, registration }
}

const putRegistrationLambda = lambda('putRegistration', async (event) => {
  const timestamp = new Date().toISOString()
  const origin = getFrontendOrigin(event)
  const { operationRequest, registration: requested } = parsePublicRegistrationBody(event)

  const { confirmedEvent, existing } = await getData(requested)
  if (!confirmedEvent || isEventOver(confirmedEvent)) {
    throw httpError(404, { message: 'Not found' })
  }

  if (existing) authorizeRegistrationAccess(event, existing)
  const request = participantRegistrationRequest(requested, operationRequest, existing)
  const { registration } = request

  // On the logged-in route the authorizer names the participant (KOE-1418); on the public one the
  // audit rows and the created/modified stamps carry the name of the person the registration says
  // is paying, and say so (KOE-1417).
  const user: AuditActor =
    (await authorize(event)) ?? registrationActor(existing ? patchMerge(existing, registration) : registration)

  const saved = await saveParticipantRegistration({
    confirmedEvent,
    existing,
    origin,
    request,
    timestamp,
    user,
  })
  if (!saved) return response(304, undefined, event)

  return response(200, await participantResponse(saved.registration, saved.editToken, confirmedEvent), event)
})

export default putRegistrationLambda
