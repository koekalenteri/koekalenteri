import type { JsonDogEvent, JsonRegistration } from '../../types'
import { vi } from 'vitest'
import { eventWithStaticDates } from '../../__mockData__/events'
import { registrationWithStaticDates, unpaidRegistrationWithStaticDates } from '../../__mockData__/registrations'
import { addDays, dayStart, TIME_ZONE } from '../../lib/day'
import { finnishDayOf } from '../../test-utils/finnishDays'
import { CONFIG } from '../config'
import { httpError, LambdaError } from '../lib/lambda'
import { constructAPIGwEvent, eventNotFound, storedRegistrationJson } from '../test-utils/helpers'

const mockGetLiveEvent = vi.fn<(eventId: string) => Promise<JsonDogEvent>>()
vi.doMock('../lib/event', () => ({ getLiveEvent: mockGetLiveEvent }))

const mockAuthorize = vi.fn<() => Promise<{ name: string } | null>>()
vi.doMock('../lib/auth', () => ({ authorize: mockAuthorize }))

const mockGetRegistration = vi.fn<(eventId: string, registrationId: string) => Promise<JsonRegistration>>()
const mockAuthorizeRegistrationAccess = vi.fn(() => 'test-edit-token')
const libRegistration = await import('../lib/registration')
vi.doMock('../lib/registration', () => ({
  ...libRegistration,
  authorizeRegistrationAccess: mockAuthorizeRegistrationAccess,
  getRegistration: mockGetRegistration,
}))

// What a save checks, stores and sends is the workflow's own (lib/participantRegistration.test.ts).
// The operations are applied for real, since the handler names the user from the row they make.
const libParticipantRegistration = await import('../lib/participantRegistration')
const mockSave = vi.fn<typeof libParticipantRegistration.saveParticipantRegistration>()
vi.doMock('../lib/participantRegistration', () => ({
  ...libParticipantRegistration,
  saveParticipantRegistration: mockSave,
}))

const { default: putRegistrationLambda } = await import('./handler')

/** What only the secretary may see of a stored registration (KOE-1515). */
const secretaryGroup = { date: finnishDayOf(eventWithStaticDates.startDate), key: 'ap', number: 2, time: 'ap' as const }
const secretaryOnlyFields = {
  eventResult: { result: 'AVO1', updatedAt: '2026-05-27T10:00:00.000Z', updatedBy: 'Secretary' },
  group: secretaryGroup,
  internalNotes: 'call the owner',
  startGroup: { ...secretaryGroup, number: 7 },
}

describe('putRegistrationLambda', () => {
  const event = JSON.parse(JSON.stringify(eventWithStaticDates))
  const stored = () => storedRegistrationJson(registrationWithStaticDates)
  const asOperations = (...operations: object[]) =>
    constructAPIGwEvent({ eventId: stored().eventId, id: stored().id, operations }, { method: 'PATCH' })
  const asEdit = (fields: object = { notes: 'changed' }) => constructAPIGwEvent({ ...stored(), ...fields })
  const asNew = (fields: object = {}) => {
    const { id: _id, ...registration } = storedRegistrationJson(unpaidRegistrationWithStaticDates)
    return constructAPIGwEvent({ ...registration, ...fields })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(eventWithStaticDates.entryStartDate)
    mockAuthorizeRegistrationAccess.mockReset()
    mockAuthorize.mockReset().mockResolvedValue(null)
    mockGetLiveEvent.mockReset().mockResolvedValue(event)
    mockGetRegistration.mockReset().mockResolvedValue(stored())
    mockSave.mockReset().mockResolvedValue({ editToken: 'token', registration: stored() })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  describe('what it hands on', () => {
    it('hands a new registration on with its addresses normalized, and reads no stored one', async () => {
      const { handler, owner, payer } = registrationWithStaticDates

      const res = await putRegistrationLambda(
        asNew({
          handler: { ...handler, email: ' Handler@Example.com ' },
          owner: { ...owner, email: ' Owner@Example.com ' },
          payer: { ...payer, email: ' Payer@Example.com ' },
        })
      )

      expect(res.statusCode).toBe(200)
      expect(mockGetRegistration).not.toHaveBeenCalled()
      expect(mockAuthorizeRegistrationAccess).not.toHaveBeenCalled()
      expect(mockSave).toHaveBeenCalledTimes(1)
      expect(mockSave).toHaveBeenCalledWith({
        confirmedEvent: event,
        existing: undefined,
        origin: CONFIG.frontendURL,
        request: {
          registration: expect.objectContaining({
            handler: expect.objectContaining({ email: 'handler@example.com' }),
            owner: expect.objectContaining({ email: 'owner@example.com' }),
            payer: expect.objectContaining({ email: 'payer@example.com' }),
          }),
          whole: false,
        },
        timestamp: new Date().toISOString(),
        user: { name: 'Owner Name', source: 'registration' },
      })
    })

    it('hands an edit on beside the stored registration', async () => {
      const request = constructAPIGwEvent(
        { eventId: stored().eventId, id: stored().id, notes: 'changed' },
        { method: 'PATCH' }
      )

      const res = await putRegistrationLambda(request)

      expect(res.statusCode).toBe(200)
      expect(mockAuthorizeRegistrationAccess).toHaveBeenCalledWith(request, stored())
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({
          existing: stored(),
          request: {
            registration: { eventId: stored().eventId, id: stored().id, notes: 'changed' },
            whole: false,
          },
        })
      )
    })

    it('hands operations on as the row they make of the stored one', async () => {
      const res = await putRegistrationLambda(asOperations({ path: ['notes'], type: 'CHANGE', value: 'changed' }))

      expect(res.statusCode).toBe(200)
      expect(mockSave).toHaveBeenCalledWith(
        expect.objectContaining({
          existing: stored(),
          request: { registration: { ...stored(), notes: 'changed' }, whole: true },
        })
      )
    })

    it('leaves out the payment fields a client sends', async () => {
      await putRegistrationLambda(
        asEdit({ notes: 'changed', paidAmount: 0, paidAt: '2030-01-01T00:00:00.000Z', paymentStatus: 'refunded' })
      )

      const handedWith = (registration: unknown) => expect.objectContaining({ request: { registration, whole: false } })
      expect(mockSave).toHaveBeenCalledWith(handedWith(expect.objectContaining({ notes: 'changed' })))
      for (const field of ['paidAmount', 'paidAt', 'paymentStatus']) {
        expect(mockSave).toHaveBeenCalledWith(handedWith(expect.not.objectContaining({ [field]: expect.anything() })))
      }
    })

    it.each([
      [
        'the payer the update names',
        { payer: { ...registrationWithStaticDates.payer, name: 'New Payer' } },
        'New Payer',
      ],
      [
        'the owner the ownerPays selection names',
        {
          ownerPays: 'owner-2',
          owners: [
            { ...registrationWithStaticDates.owner, key: 'owner-1' },
            { email: 'second@example.com', key: 'owner-2', membership: false, name: 'Second Owner', phone: '' },
          ],
        },
        'Second Owner',
      ],
    ])('names the user after %s, marked as named from the registration', async (_name, fields, name) => {
      await putRegistrationLambda(asEdit(fields))

      expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ user: { name, source: 'registration' } }))
    })

    it('names the user after the login on the logged-in route, without the registration mark', async () => {
      mockAuthorize.mockResolvedValueOnce({ name: 'Kirjautunut Käyttäjä' })

      await putRegistrationLambda(constructAPIGwEvent({ ...stored(), notes: 'x' }, { path: '/user/registration' }))

      expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ user: { name: 'Kirjautunut Käyttäjä' } }))
    })

    describe('the address the links of the emails point to', () => {
      const { stageName } = CONFIG
      afterEach(() => {
        CONFIG.stageName = stageName
      })

      it.each([
        ['the local frontend in dev', 'dev', 'http://localhost:3000', 'http://localhost:3000'],
        ['the site for any other origin in dev', 'dev', 'https://attacker.example', CONFIG.frontendURL],
        ['the site in prod, whatever the origin', 'prod', 'http://localhost:3000', CONFIG.frontendURL],
      ])('is %s', async (_name, stage, origin, expected) => {
        CONFIG.stageName = stage

        await putRegistrationLambda(constructAPIGwEvent(stored(), { headers: { origin } }))

        expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ origin: expected }))
      })
    })
  })

  describe('what it answers', () => {
    it.each([
      ['a new registration', asNew()],
      ['an edit', asEdit()],
    ])(
      'answers %s with the edit token, without the result, the notes or the groups (KOE-1515)',
      async (_name, request) => {
        mockSave.mockResolvedValueOnce({
          editToken: 'token',
          registration: { ...stored(), ...secretaryOnlyFields, editTokenVersion: 2 },
        })

        const res = await putRegistrationLambda(request)

        expect(res.statusCode).toBe(200)
        const body = JSON.parse(res.body)
        // The payment state goes with every answer (KOE-1526): paid in full.
        expect(body).toMatchObject({ editToken: 'token', id: stored().id, payment: { canPay: false, due: 0 } })
        expect(body).not.toHaveProperty('editTokenVersion')
        for (const field of Object.keys(secretaryOnlyFields)) expect(body).not.toHaveProperty(field)
      }
    )

    // The group stays out of the answer, so what is owed goes with it (KOE-1526).
    it.each([
      ['nothing while it is a reserve', { key: 'reserve', number: 1 }, 0],
      ['the fee again once it has a place', secretaryGroup, 123],
    ])('answers a save of a reserve whose fee was refunded with %s owed (KOE-1526)', async (_name, group, due) => {
      mockSave.mockResolvedValueOnce({
        editToken: 'token',
        registration: { ...stored(), group, refundAmount: 123, refundHandlingCost: 0 },
      })

      const res = await putRegistrationLambda(asEdit())

      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.body)
      expect(body.payment.due).toBe(due)
      expect(body.payment.canPay).toBe(due > 0)
      expect(body).not.toHaveProperty('group')
    })

    it('answers 304 without a body when nothing changed', async () => {
      mockSave.mockResolvedValueOnce(undefined)

      const res = await putRegistrationLambda(constructAPIGwEvent(stored()))

      expect(res.statusCode).toBe(304)
      expect(res.body).toBeUndefined()
    })

    it('answers a refusal of the workflow as it is, and logs no error (KOE-1342)', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const body = { email: 'owner@example.com', error: 'emailSuppressed', reason: 'smtp; 550 user unknown' }
      mockSave.mockRejectedValueOnce(httpError(409, body))

      const res = await putRegistrationLambda(asEdit())

      expect(res.statusCode).toBe(409)
      expect(JSON.parse(res.body)).toEqual(body)
      expect(errorSpy).not.toHaveBeenCalled()
    })
  })

  describe('what it refuses itself', () => {
    afterEach(() => {
      expect(mockSave).not.toHaveBeenCalled()
    })

    it.each([
      [{ dates: { 0: { date: '2026-05-16' as const } } }, 'dates must be an array'],
      [{ dog: { regNo: 42 } }, 'dog.regNo must be a string'],
      [{ class: 1 }, 'class must be a string'],
      [{ language: 'sv' }, 'language must be one of: fi, en'],
      [{ agreeToTerms: 'yes' }, 'agreeToTerms must be a boolean'],
      [{ optionalCosts: { 0: 1 } }, 'optionalCosts must be an array'],
      [{ teamEntry: 'Nuuskut' }, 'teamEntry must be an object'],
    ])('answers 400 for %p before reading the event or the registration', async (body, message) => {
      const res = await putRegistrationLambda(constructAPIGwEvent({ eventId: 'test1', id: 'reg1', ...body }))

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body).message).toBe(`Bad request: ${message}`)
      expect(mockGetLiveEvent).not.toHaveBeenCalled()
      expect(mockGetRegistration).not.toHaveBeenCalled()
    })

    it('names every malformed field, not only the first', async () => {
      const res = await putRegistrationLambda(
        constructAPIGwEvent({ eventId: 'test1', id: 'reg1', notes: 5, reserve: 'MAYBE' })
      )

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body).errors).toEqual([
        { field: 'notes', message: 'must be a string' },
        { field: 'reserve', message: 'must be one of: ANY, DAY, THREE_DAYS, WEEK, NO, ' },
      ])
    })

    it.each([
      ['without eventId and id', { notes: 'patched' }, 'PATCH requires eventId and id'],
      ['with object-shaped dates', { ...stored(), dates: { 0: { time: 'ip' } } }, 'dates must be an array'],
      ['whose operations are no list', { eventId: 'test1', id: 'reg1', operations: 'x' }, 'invalid patch operations'],
    ])('answers 400 for a PATCH %s', async (_name, body, message) => {
      const res = await putRegistrationLambda(constructAPIGwEvent(body, { method: 'PATCH' }))

      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.body)).toMatchObject({ message: `Bad request: ${message}` })
      expect(mockGetLiveEvent).not.toHaveBeenCalled()
      expect(mockGetRegistration).not.toHaveBeenCalled()
    })

    // A deleted event is a missing one too (KOE-1586): `getLiveEvent` refuses both alike.
    it('answers 404 for an event that is not found', async () => {
      mockGetLiveEvent.mockRejectedValueOnce(eventNotFound(event.id))

      const res = await putRegistrationLambda(asNew())

      expect(res.statusCode).toBe(404)
      expect(mockGetLiveEvent).toHaveBeenCalledWith(event.id)
    })

    describe('in this order', () => {
      const over = () => vi.setSystemTime(dayStart(addDays(finnishDayOf(eventWithStaticDates.endDate), 1), TIME_ZONE))
      const refuseToken = () =>
        mockAuthorizeRegistrationAccess.mockImplementationOnce(() => {
          throw new LambdaError(404, 'not found')
        })
      const refuseUser = () => mockAuthorize.mockRejectedValueOnce(new LambdaError(401, 'who is this'))
      const writeNull = { path: ['notes'], type: 'CHANGE', value: null }

      it('first an event that is not found, before the registration is read', async () => {
        mockGetLiveEvent.mockRejectedValueOnce(eventNotFound(event.id))
        mockGetRegistration.mockRejectedValueOnce(new LambdaError(404, 'no such registration'))

        const res = await putRegistrationLambda(asEdit())

        expect(res.statusCode).toBe(404)
        expect(JSON.parse(res.body)).toEqual({ error: eventNotFound(event.id).error })
        expect(mockGetRegistration).not.toHaveBeenCalled()
      })

      it.each([
        ['an edit sent as the operations', asOperations(writeNull)],
        ['an edit sent as the whole registration (KOE-1584)', asEdit()],
      ])('then a trial that is over, for %s', async (_name, request) => {
        over()
        refuseToken()

        const res = await putRegistrationLambda(request)

        expect(res.statusCode).toBe(404)
        expect(JSON.parse(res.body)).toEqual({ message: 'Not found' })
        expect(mockAuthorizeRegistrationAccess).not.toHaveBeenCalled()
      })

      it('then the edit token, which logs no error (KOE-1342)', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        refuseToken()

        const res = await putRegistrationLambda(asOperations(writeNull))

        expect(res.statusCode).toBe(404)
        expect(JSON.parse(res.body)).toEqual({ error: 'not found' })
        expect(errorSpy).not.toHaveBeenCalled()
      })

      it('then the operations, before the user is read', async () => {
        refuseUser()

        const res = await putRegistrationLambda(asOperations(writeNull))

        expect(res.statusCode).toBe(400)
        expect(JSON.parse(res.body)).toEqual({ message: 'Bad request: patch operation writes a null' })
        expect(mockAuthorize).not.toHaveBeenCalled()
      })

      it('then the user, before anything of the save', async () => {
        refuseUser()

        const res = await putRegistrationLambda(asNew())

        expect(res.statusCode).toBe(401)
      })
    })
  })
})
