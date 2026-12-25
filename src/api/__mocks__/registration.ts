import type { KcPreviewResponse, KcSendResponse } from '../../lib/kennelliittoResults'
import type {
  AuditRecord,
  ConfirmedEvent,
  DuplicatePaymentEntry,
  EventResult,
  EventResultsResponse,
  PublicStartList,
  Registration,
  RegistrationCreateRequest,
  RegistrationGroupMove,
  RegistrationPatchRequest,
} from '../../types'
import type { EventResultSubmission } from '../registration'
import { withPaymentPicture } from '../../__mockData__/paymentPicture'
import { mockRegistrationData } from '../../__mockData__/registrations'
import { dayOf, TIME_ZONE } from '../../lib/day'
import { applyPatchOperations } from '../../lib/patch'
import { isConfirmedEvent } from '../../lib/typeGuards'
import { mockEvents } from './event'

export const mockRegistrations: { [key: string]: Registration[] } = {
  test2: [
    {
      agreeToTerms: true,
      breeder: {
        name: 'breeder name',
      },
      // Stable instants: a bare day would be read in the machine's zone.
      createdAt: new Date('2021-02-01T12:00:00Z'),
      createdBy: 'some user',
      dates: [],
      dog: {
        name: 'dog name',
        regNo: 'dog reg',
        results: [],
      },
      eventId: 'test2',
      eventType: 'NOME-B',
      handler: {
        email: 'handler@e.mail',
        location: 'handler location',
        membership: false,
        name: 'handler name',
        phone: 'phone',
      },
      id: 'reg1',
      language: 'fi',
      modifiedAt: new Date('2021-02-01T12:00:00Z'),
      modifiedBy: 'some user',
      notes: 'notes',
      owner: {
        email: 'owner@e.mail',
        location: 'owner location',
        membership: false,
        name: 'owner name',
        phone: 'owner phone',
      },
      payer: {
        email: 'payer@e.mail',
        name: 'payer name',
        phone: 'payer phone',
      },
      qualifyingResults: [],
      reserve: 'ANY',
    },
  ],
}

for (const reg of mockRegistrationData) {
  if (!mockRegistrations[reg.eventId]) {
    mockRegistrations[reg.eventId] = []
  }
  mockRegistrations[reg.eventId].push(reg)
}

export const getRegistrations = vi.fn(
  async (eventId: string, _token?: string, _signal?: AbortSignal, _since?: Date): Promise<Registration[]> =>
    new Promise((resolve, reject) => {
      const event = mockEvents.find((item) => item.id === eventId)
      if (!event) {
        process.nextTick(() => reject(new Error(`event not found with id: ${eventId}`)))
      } else {
        process.nextTick(() => resolve(mockRegistrations[eventId] || []))
      }
    })
)

export const getDuplicatePayments = vi.fn(async (): Promise<DuplicatePaymentEntry[]> => [])

export const getRegistration = vi.fn(
  async (
    eventId: string,
    id: string,
    _editToken?: string,
    _signal?: AbortSignal
  ): Promise<Registration | undefined> => {
    return new Promise((resolve, reject) => {
      const registration = (mockRegistrations[eventId] || []).find((item) => item.id === id)
      if (!registration) {
        reject(new Error(`Registration not found ${eventId}/${id}`))
      } else {
        // As the participant receives it: the server's picture of the payment goes with the row, for an
        // event that asks nothing of anyone (not confirmed, or unknown) as well.
        const event = mockEvents.find((item) => item.id === eventId)
        const priced =
          event && isConfirmedEvent(event)
            ? event
            : {
                cost: event?.cost ?? 0,
                costMember: event?.costMember ?? event?.cost ?? 0,
                entryStartDate: event?.entryStartDate ?? dayOf(registration.createdAt, TIME_ZONE),
                paymentTime: event?.paymentTime,
                state: event?.state,
              }
        process.nextTick(() => resolve(withPaymentPicture(priced, registration)))
      }
    })
  }
)

export const getRegistrationAuditTrail = async (
  _eventId: string,
  _id: string,
  _token?: string,
  _signal?: AbortSignal
): Promise<AuditRecord[] | undefined> => {
  return new Promise((resolve) => {
    process.nextTick(() =>
      resolve([{ auditKey: 'somekey', message: 'example audit record', timestamp: new Date(), user: 'test user' }])
    )
  })
}

export async function postRegistration(
  registration: RegistrationCreateRequest,
  _idToken?: string,
  _signal?: AbortSignal
): Promise<Registration> {
  const id = registration.id || 'test-registration'
  return Promise.resolve({ ...registration, id })
}

export const patchRegistration = vi.fn(
  async (
    request: RegistrationPatchRequest,
    _editToken?: string,
    _idToken?: string,
    _signal?: AbortSignal
  ): Promise<Registration> => {
    const registration = mockRegistrations[request.eventId]?.find((item) => item.id === request.id)
    if (!registration) throw new Error(`Registration not found ${request.eventId}/${request.id}`)
    return applyPatchOperations(registration, request.operations)
  }
)

export async function postAdminRegistration(
  registration: RegistrationCreateRequest,
  _token: string,
  _signal?: AbortSignal
): Promise<Registration> {
  return Promise.resolve({ ...registration })
}

export async function patchAdminRegistration(
  request: RegistrationPatchRequest,
  _token: string,
  _signal?: AbortSignal
): Promise<Registration> {
  return patchRegistration(request)
}

export const putAdminRegistrationNotes = vi.fn(
  async (
    _registration: Pick<Registration, 'eventId' | 'id' | 'internalNotes'>,
    _token: string,
    _signal?: AbortSignal
  ): Promise<void> => undefined
)

export const putRegistrationGroups = vi.fn(
  async (
    _eventId: string,
    _moves: RegistrationGroupMove[],
    _token: string,
    _signal?: AbortSignal
  ): Promise<Pick<ConfirmedEvent, 'classes' | 'entries'> & { items: Registration[] }> => {
    throw new Error('not implemented')
  }
)

const getMockStartList = (eventId: string): Promise<Registration[]> =>
  new Promise((resolve, reject) => {
    const registrations = mockRegistrations[eventId]?.filter((r) => Boolean(r.group?.date))
    if (!registrations?.length) {
      reject(new Error('not found'))
    } else {
      process.nextTick(() => resolve(registrations))
    }
  })

export const getStartList = vi.fn(
  async (_eventId: string, _token?: string, _signal?: AbortSignal): Promise<PublicStartList> => ({
    available: true,
    participants: [],
  })
)

export const getStartListPreview = vi.fn(
  async (eventId: string, _token: string, _signal?: AbortSignal): Promise<Registration[]> => getMockStartList(eventId)
)

/**
 * Saving results. A vi.fn so a test can make the save conflict or fail; the default answer says every
 * submission was written, which is what the page needs to report a successful save.
 */
export const putEventResults = vi.fn(
  async (
    _eventId: string,
    results: EventResultSubmission[],
    _token: string,
    _signal?: AbortSignal
  ): Promise<EventResultsResponse> => ({
    conflicts: [],
    saved: results.map(({ id }) => ({ eventResult: {} as EventResult, id })),
    unchanged: [],
  })
)

/** Kennelliitto's side of the results: a vi.fn each, so a test chooses what the endpoint answers. */
export const previewKennelliittoResults = vi.fn(
  async (
    _eventId: string,
    _registrationIds: string[] | undefined,
    _token: string,
    _signal?: AbortSignal,
    _options?: { withoutDogLookup?: boolean }
  ): Promise<KcPreviewResponse> => ({ blockers: [], dogs: [] })
)

export const sendKennelliittoResults = vi.fn(
  async (
    _eventId: string,
    _registrationIds: string[],
    _options: { force: boolean; switchRegNos?: string[] },
    _token: string,
    _signal?: AbortSignal
  ): Promise<KcSendResponse> => ({ blockers: [], notAttempted: [], patches: [], reports: [] })
)

export const handOverKennelliittoResults = vi.fn(
  async (_eventId: string, _withoutBlocked: boolean, _token: string, _signal?: AbortSignal) => ({ handedOver: true })
)
