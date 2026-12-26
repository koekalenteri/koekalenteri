import { vi } from 'vitest'
import { httpError } from '../lib/lambda'
import { constructPartialAPIGwEvent, eventNotFound } from '../test-utils/helpers'

const mockGetParam = vi.fn()
const mockLambda = vi.fn((_name, fn) => fn)
const mockResponse = vi.fn()
const mockAuthorizeWithMemberOf = vi.fn()
const mockGetLiveEvent = vi.fn()
const mockReadEventRegistrations = vi.fn()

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

vi.doMock('../lib/event', () => ({
  getLiveEvent: mockGetLiveEvent,
}))

vi.doMock('../lib/auth', () => ({
  authorizeWithMemberOf: mockAuthorizeWithMemberOf,
}))

vi.doMock('../lib/repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
}))

const { default: getStartListLambda } = await import('./handler')

const versionHeader = { headers: { 'X-Start-List-Version': expect.stringMatching(/^\d+$/) } }

describe('getStartListLambda', () => {
  const event = constructPartialAPIGwEvent({
    body: '',
    headers: {},
    pathParameters: { eventId: 'event123' },
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockAuthorizeWithMemberOf.mockResolvedValue({
      memberOf: ['org123'],
      user: { id: 'user123', roles: { org123: 'secretary' } },
    })
  })

  it('reads consistently and says when it read, so a live update older than this fetch cannot replace it (KOE-1516)', async () => {
    vi.useFakeTimers({ now: new Date('2025-01-01T10:00:00.000Z'), toFake: ['Date'] })
    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockImplementationOnce(async () => {
      // The stamp is taken before the reads: a clock that moved during them must not show.
      vi.setSystemTime(new Date('2025-01-01T10:00:05.000Z'))
      return {
        classes: [{ class: 'ALO', state: 'invited' }],
        id: 'event123',
        organizer: { id: 'org123' },
        startDate: '2025-01-01',
        startListPublished: { ALO: true },
        state: 'invited',
      }
    })
    mockReadEventRegistrations.mockResolvedValueOnce([])

    try {
      await getStartListLambda(event)
    } finally {
      vi.useRealTimers()
    }

    expect(mockGetLiveEvent).toHaveBeenCalledWith('event123', true)
    expect(mockReadEventRegistrations).toHaveBeenCalledWith('event123', true)
    expect(mockResponse).toHaveBeenCalledWith(200, [], event, {
      headers: { 'X-Start-List-Version': String(Date.parse('2025-01-01T10:00:00.000Z')) },
    })
  })

  it('withholds numbers and orders the class alphabetically until they are published', async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: false },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      { ...base, dog: { name: 'Vieno', regNo: 'REG1' }, group: { date: '2025-01-01', key: 'ALO', number: 1 } },
      { ...base, dog: { name: 'Aapo', regNo: 'REG2' }, group: { date: '2025-01-01', key: 'ALO', number: 2 } },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    // The dogs are real but the order is not: a number that still moves must not look like a
    // promise, so the rows run by name and carry no number at all.
    expect(payload.map((reg: { dog: { name: string } }) => reg.dog.name)).toEqual(['Aapo', 'Vieno'])
    expect(payload[0].group.number).toBeUndefined()
    expect(payload[1].group.number).toBeUndefined()
  })

  it('keeps the numbers of an event that never chose to withhold them', async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      { ...base, dog: { name: 'Vieno', regNo: 'REG1' }, group: { date: '2025-01-01', key: 'ALO', number: 1 } },
      { ...base, dog: { name: 'Aapo', regNo: 'REG2' }, group: { date: '2025-01-01', key: 'ALO', number: 2 } },
    ])

    await getStartListLambda(event)

    const [, payload] = mockResponse.mock.calls[0]
    // An absent flag is the legacy "published with the list" default; the order stays numeric.
    expect(payload.map((reg: { group: { number?: number } }) => reg.group.number)).toEqual([1, 2])
  })

  it('serves the frozen number and keeps a cancelled dog as a bare POISSA row', async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: true },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        ...base,
        dog: { name: 'Vieno', regNo: 'REG1' },
        // The working order has moved since the freeze; the public list must not follow it.
        group: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 2, time: 'ap' },
      },
      {
        ...base,
        cancelled: true,
        dog: { name: 'Salainen', regNo: 'REG9' },
        // Cancellation dropped the date from the working group; the frozen placement still knows it.
        group: { key: 'cancelled', number: 1 },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
      },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload).toHaveLength(2)

    // The cancelled dog holds its number so nobody slides into it, but publishes nothing else.
    expect(payload[0]).toEqual({
      breeder: '',
      cancelled: true,
      class: 'ALO',
      dog: { name: '', regNo: '' },
      group: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
      handler: '',
      owner: '',
    })
    expect(JSON.stringify(payload[0])).not.toContain('Salainen')

    expect(payload[1].dog.name).toBe('Vieno')
    expect(payload[1].group.number).toBe(2)
  })

  it("serves one day's numbers while the next day's draw is still to come (KOE-1304)", async () => {
    const confirmedEvent = {
      classes: [
        { class: 'ALO', date: '2025-01-01', state: 'invited' },
        { class: 'ALO', date: '2025-01-02', state: 'invited' },
      ],
      endDate: '2025-01-02',
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: ['2025-01-01'] },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        ...base,
        dog: { name: 'Vieno', regNo: 'REG1' },
        group: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 7, time: 'ap' },
      },
      {
        ...base,
        dog: { name: 'Aapo', regNo: 'REG2' },
        group: { date: '2025-01-02', key: 'ALO-AP', number: 2, time: 'ap' },
      },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload).toHaveLength(2)
    // Friday's drawn number is public; Saturday's dog is listed, but its working order is not a promise.
    expect(payload.find((reg: { dog: { name: string } }) => reg.dog.name === 'Vieno').group.number).toBe(7)
    expect(payload.find((reg: { dog: { name: string } }) => reg.dog.name === 'Aapo').group.number).toBeUndefined()
  })

  it("serves the morning's numbers while the afternoon's draw is still to come (KOE-1430)", async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', date: '2025-01-01', state: 'invited' }],
      endDate: '2025-01-01',
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: ['2025-01-01/ap'] },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        ...base,
        dog: { name: 'Vieno', regNo: 'REG1' },
        group: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 7, time: 'ap' },
      },
      {
        ...base,
        dog: { name: 'Aapo', regNo: 'REG2' },
        group: { date: '2025-01-01', key: 'ALO-IP', number: 2, time: 'ip' },
      },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload).toHaveLength(2)
    // The morning's drawn number is public; the afternoon's dog is listed without a promise of order.
    expect(payload.find((reg: { dog: { name: string } }) => reg.dog.name === 'Vieno').group.number).toBe(7)
    expect(payload.find((reg: { dog: { name: string } }) => reg.dog.name === 'Aapo').group.number).toBeUndefined()
  })

  it('keeps a dog added after the draw off the published list until its number is entered (KOE-1272)', async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: true },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        ...base,
        dog: { name: 'Vieno', regNo: 'REG1' },
        group: { date: '2025-01-01', key: 'ALO-AP', number: 1, time: 'ap' },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 2, time: 'ap' },
      },
      {
        // Added after the class's numbers went out: no entered number of its own yet.
        ...base,
        dog: { name: 'Tulokas', regNo: 'REG2' },
        group: { date: '2025-01-01', key: 'ALO-AP', number: 2, time: 'ap' },
      },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload).toHaveLength(1)
    expect(payload[0].dog.name).toBe('Vieno')
  })

  it('keeps serving working-order numbers for an event whose draw was never entered', async () => {
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startDate: '2025-01-01',
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: true },
      state: 'invited',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      { ...base, dog: { name: 'Vieno', regNo: 'REG1' }, group: { date: '2025-01-01', key: 'ALO-AP', number: 1 } },
      { ...base, dog: { name: 'Aapo', regNo: 'REG2' }, group: { date: '2025-01-01', key: 'ALO-AP', number: 2 } },
    ])

    await getStartListLambda(event)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    expect(payload).toHaveLength(2)
  })

  it('returns unpublished registrations through the authenticated preview route', async () => {
    const previewEvent = { ...event, resource: '/admin/startlist/{eventId}' }
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'confirmed' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startListPublished: { ALO: false },
      state: 'confirmed',
    }
    const registration = {
      cancelled: false,
      class: 'ALO',
      dog: { name: 'Dog 1', regNo: 'REG1' },
      eventId: 'event123',
      group: { date: '2025-01-01', key: 'ALO', number: 1 },
      handler: { name: 'Handler 1' },
      owner: { name: 'Owner 1' },
      ownerHandles: false,
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      registration,
      {
        ...registration,
        class: 'AVO',
        dog: { name: 'Old class dog', regNo: 'REG2' },
        group: { ...registration.group, number: 2 },
      },
    ])

    await getStartListLambda(previewEvent)

    expect(mockAuthorizeWithMemberOf).toHaveBeenCalledWith(previewEvent)
    expect(mockResponse).toHaveBeenCalledWith(
      200,
      [
        {
          breeder: undefined,
          class: 'ALO',
          dog: { name: 'Dog 1', regNo: 'REG1' },
          group: { date: '2025-01-01', key: 'ALO', number: 1 },
          handler: 'Handler 1',
          numberProvisional: true,
          owner: 'Owner 1',
          ownerHandles: false,
        },
      ],
      previewEvent,
      versionHeader
    )
  })

  it('shows the entered number in the preview and flags a working-order one as provisional', async () => {
    const previewEvent = { ...event, resource: '/admin/startlist/{eventId}' }
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'confirmed' }],
      id: 'event123',
      organizer: { id: 'org123' },
      startListPublished: { ALO: true },
      startNumbersPublished: { ALO: false },
      state: 'confirmed',
    }
    const base = {
      cancelled: false,
      class: 'ALO',
      eventId: 'event123',
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    }

    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        ...base,
        dog: { name: 'Drawn', regNo: 'REG1' },
        // The secretary entered 2 for this dog; the preview must show it back (KOE-1218), not the
        // working order the row still holds.
        group: { date: '2025-01-01', key: 'ALO-AP', number: 3, time: 'ap' },
        startGroup: { date: '2025-01-01', key: 'ALO-AP', number: 2, time: 'ap' },
      },
      {
        ...base,
        dog: { name: 'Undrawn', regNo: 'REG2' },
        group: { date: '2025-01-01', key: 'ALO-AP', number: 2, time: 'ap' },
      },
    ])

    await getStartListLambda(previewEvent)

    const [status, payload] = mockResponse.mock.calls[0]
    expect(status).toBe(200)
    // Both dogs read 2, but only one owns it: the entered number sorts and renders as the dog's own,
    // the working-order duplicate stays provisional for the preview to grey out and flag.
    expect(payload.map((reg: { dog: { name: string } }) => reg.dog.name)).toEqual(['Drawn', 'Undrawn'])
    expect(payload[0].group.number).toBe(2)
    expect(payload[0].numberProvisional).toBe(false)
    expect(payload[1].group.number).toBe(2)
    expect(payload[1].numberProvisional).toBe(true)
  })

  it('rejects an unauthenticated preview request', async () => {
    const previewEvent = { ...event, resource: '/admin/startlist/{eventId}' }
    mockAuthorizeWithMemberOf.mockRejectedValueOnce(httpError(401, 'Unauthorized'))

    await expect(getStartListLambda(previewEvent)).rejects.toMatchObject({ status: 401 })

    expect(mockGetLiveEvent).not.toHaveBeenCalled()
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
  })

  it("forbids previewing another organizer's event", async () => {
    const previewEvent = { ...event, resource: '/admin/startlist/{eventId}' }
    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce({ id: 'event123', organizer: { id: 'another-org' } })

    await expect(getStartListLambda(previewEvent)).rejects.toThrow('Forbidden')

    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
  })

  it("lets a global admin preview another organizer's event", async () => {
    const previewEvent = { ...event, resource: '/admin/startlist/{eventId}' }
    mockAuthorizeWithMemberOf.mockResolvedValueOnce({ memberOf: [], user: { admin: true, id: 'admin1', roles: {} } })
    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockResolvedValueOnce({ id: 'event123', organizer: { id: 'another-org' } })
    mockReadEventRegistrations.mockResolvedValueOnce([])

    await getStartListLambda(previewEvent)

    expect(mockReadEventRegistrations).toHaveBeenCalledWith('event123', true)
    expect(mockResponse).toHaveBeenCalledWith(200, [], previewEvent, versionHeader)
  })

  it('returns 404 if start list is not available', async () => {
    const eventId = 'event123'
    const confirmedEvent = { id: eventId, startListPublished: false, state: 'draft' }

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)

    await getStartListLambda(event)

    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventId, true)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockResponse).toHaveBeenCalledWith(404, [], event, versionHeader)
  })

  it('returns 200 with public registrations if start list is available', async () => {
    const eventId = 'event123'
    const confirmedEvent = { id: eventId, startListPublished: true, state: 'invited' }
    const registrations = [
      {
        breeder: { name: 'Breeder 1' },
        cancelled: false,
        class: 'ALO',
        dog: { name: 'Dog 1', regNo: 'REG1' },
        eventId,
        group: { date: '2025-01-01', key: 'ALO', number: 2 },
        // The client mirrors the handling owner into `handler`.
        handler: { name: 'Owner 1' },
        owner: { name: 'Owner 1' },
        ownerHandles: true,
      },
      {
        breeder: { name: 'Breeder 2' },
        cancelled: false,
        class: 'ALO',
        dog: { name: 'Dog 2', regNo: 'REG2' },
        eventId,
        group: { date: '2025-01-01', key: 'ALO', number: 1 },
        handler: { name: 'Handler 2' },
        owner: { name: 'Owner 2' },
        ownerHandles: false,
      },
      {
        breeder: { name: 'Breeder 3' },
        cancelled: true, // Should be filtered out
        class: 'ALO',
        dog: { name: 'Dog 3', regNo: 'REG3' },
        eventId,
        group: { date: '2025-01-01', key: 'ALO', number: 3 },
        handler: { name: 'Handler 3' },
        owner: { name: 'Owner 3' },
        ownerHandles: false,
      },
      {
        breeder: { name: 'Breeder 4' },
        class: 'ALO',
        dog: { name: 'Dog 4', regNo: 'REG4' },
        eventId,
        handler: { name: 'Handler 4' },
        owner: { name: 'Owner 4' },
        ownerHandles: false,
        // No group, should be filtered out
      },
    ]

    const expectedPublicRegs = [
      {
        breeder: 'Breeder 2',
        class: 'ALO',
        dog: { name: 'Dog 2', regNo: 'REG2' },
        group: { date: '2025-01-01', key: 'ALO', number: 1 },
        handler: 'Handler 2',
        owner: 'Owner 2',
        ownerHandles: false,
      },
      {
        breeder: 'Breeder 1',
        class: 'ALO',
        dog: { name: 'Dog 1', regNo: 'REG1' },
        group: { date: '2025-01-01', key: 'ALO', number: 2 },
        handler: 'Owner 1',
        owner: 'Owner 1',
        ownerHandles: true,
      },
    ]

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce(registrations)

    await getStartListLambda(event)

    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventId, true)
    expect(mockReadEventRegistrations).toHaveBeenCalledWith(eventId, true)
    expect(mockResponse).toHaveBeenCalledWith(200, expectedPublicRegs, event, versionHeader)
  })

  it('lists every owner and only collapses owner & handler for a single owner', async () => {
    const eventId = 'event123'
    const confirmedEvent = { id: eventId, startListPublished: true, state: 'invited' }
    const reg = (number: number, extra: Record<string, unknown>) => ({
      cancelled: false,
      class: 'ALO',
      dog: { name: `Dog ${number}`, regNo: `REG${number}` },
      eventId,
      group: { date: '2025-01-01', key: 'ALO', number },
      ...extra,
    })
    const registrations = [
      // Legacy record: the boolean refers to the single owner on file, even without an owner object.
      reg(1, { ownerHandles: true }),
      reg(2, { ownerHandles: 'owner-1', owners: [{ key: 'owner-1', name: 'Owner 2' }] }),
      // Co-owners: both are listed, and the handling one is named separately.
      reg(3, {
        ownerHandles: 'owner-2',
        owners: [
          { key: 'owner-1', name: 'Owner 3' },
          { key: 'owner-2', name: 'Co-owner 3' },
        ],
      }),
      // A key matching no owner publishes false rather than guessing.
      reg(4, { owner: { name: 'Owner 4' }, ownerHandles: 'gone', owners: [{ key: 'owner-1', name: 'Owner 4' }] }),
      // KOE-1598: an unset selection is the owner, as the form shows it, not the stored handler.
      reg(5, { handler: { name: 'Handler 5' }, owner: { name: 'Owner 5' } }),
      reg(6, {
        handler: { name: 'Handler 6' },
        owners: [
          { key: 'owner-1', name: 'Owner 6' },
          { key: 'owner-2', name: 'Co-owner 6' },
        ],
      }),
    ]

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce(registrations)

    await getStartListLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      200,
      [
        expect.objectContaining({ handler: '', owner: '', ownerHandles: true }),
        expect.objectContaining({ handler: 'Owner 2', owner: 'Owner 2', ownerHandles: true }),
        expect.objectContaining({ handler: 'Co-owner 3', owner: 'Owner 3, Co-owner 3', ownerHandles: false }),
        expect.objectContaining({ handler: '', owner: 'Owner 4', ownerHandles: false }),
        expect.objectContaining({ handler: 'Owner 5', owner: 'Owner 5', ownerHandles: true }),
        expect.objectContaining({ handler: 'Owner 6', owner: 'Owner 6, Co-owner 6', ownerHandles: false }),
      ],
      event,
      versionHeader
    )
  })

  it('filters out registrations from classes where the start list is not published', async () => {
    const eventId = 'event123'
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'invited' }],
      id: eventId,
      startListPublished: { ALO: true, AVO: false },
      state: 'invited',
    }
    const registrations = [
      {
        cancelled: false,
        class: 'ALO',
        dog: { name: 'Dog 1', regNo: 'REG1' },
        eventId,
        group: { date: '2025-01-01', key: 'ALO', number: 1 },
        handler: { name: 'Handler 1' },
        owner: { name: 'Owner 1' },
        ownerHandles: false,
      },
      {
        cancelled: false,
        class: 'AVO',
        dog: { name: 'Dog 2', regNo: 'REG2' },
        eventId,
        group: { date: '2025-01-01', key: 'AVO', number: 2 },
        handler: { name: 'Handler 2' },
        owner: { name: 'Owner 2' },
        ownerHandles: false,
      },
    ]

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce(registrations)

    await getStartListLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      200,
      [
        {
          breeder: undefined,
          class: 'ALO',
          dog: { name: 'Dog 1', regNo: 'REG1' },
          group: { date: '2025-01-01', key: 'ALO', number: 1 },
          handler: 'Handler 1',
          owner: 'Owner 1',
          ownerHandles: false,
        },
      ],
      event,
      versionHeader
    )
  })

  it('returns 200 with an empty list if no registrations match the criteria but the start list is available', async () => {
    const eventId = 'event123'
    const confirmedEvent = { id: eventId, startListPublished: true, state: 'invited' }
    const registrations = [
      {
        breeder: { name: 'Breeder 3' },
        cancelled: true, // Should be filtered out
        class: 'ALO',
        dog: { name: 'Dog 3', regNo: 'REG3' },
        eventId,
        group: { date: '2025-01-01', key: 'ALO', number: 3 },
        handler: { name: 'Handler 3' },
        owner: { name: 'Owner 3' },
        ownerHandles: false,
      },
      {
        breeder: { name: 'Breeder 4' },
        class: 'ALO',
        dog: { name: 'Dog 4', regNo: 'REG4' },
        eventId,
        handler: { name: 'Handler 4' },
        owner: { name: 'Owner 4' },
        ownerHandles: false,
        // No group, should be filtered out
      },
    ]

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce(registrations)

    await getStartListLambda(event)

    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventId, true)
    expect(mockReadEventRegistrations).toHaveBeenCalledWith(eventId, true)
    expect(mockResponse).toHaveBeenCalledWith(200, [], event, versionHeader)
  })

  // KOE-1586: the public list of a deleted event was still served.
  it('answers a deleted event as a missing one, without reading the registrations', async () => {
    mockGetParam.mockReturnValueOnce('event123')
    mockGetLiveEvent.mockRejectedValueOnce(eventNotFound('event123'))

    await expect(getStartListLambda(event)).rejects.toMatchObject({ status: 404 })

    expect(mockGetLiveEvent).toHaveBeenCalledWith('event123', true)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('passes through errors from getLiveEvent', async () => {
    const eventId = 'event123'
    const error = new Error('Event not found')

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockRejectedValueOnce(error)

    await expect(getStartListLambda(event)).rejects.toThrow(error)

    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventId, true)
    expect(mockReadEventRegistrations).not.toHaveBeenCalled()
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('passes through errors from query', async () => {
    const eventId = 'event123'
    const confirmedEvent = { id: eventId, startListPublished: true, state: 'invited' }
    const error = new Error('Database error')

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockRejectedValueOnce(error)

    await expect(getStartListLambda(event)).rejects.toThrow(error)

    expect(mockGetParam).toHaveBeenCalledWith(event, 'eventId')
    expect(mockGetLiveEvent).toHaveBeenCalledWith(eventId, true)
    expect(mockReadEventRegistrations).toHaveBeenCalledWith(eventId, true)
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('publishes a result only for a class whose results are published', async () => {
    const eventId = 'event123'
    const confirmedEvent = {
      classes: [
        { class: 'ALO', state: 'ended' },
        { class: 'AVO', state: 'ended' },
      ],
      id: eventId,
      resultsPublished: { ALO: true },
      startDate: '2025-01-01',
      startListPublished: true,
      state: 'ended',
    }
    const reg = (eventClass: string, number: number) => ({
      cancelled: false,
      class: eventClass,
      dog: { name: `Dog ${number}`, regNo: `REG${number}` },
      eventId,
      eventResult: { result: `${eventClass}1`, updatedAt: 'x', updatedBy: 'y' },
      group: { date: '2025-01-01', key: eventClass, number },
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    })

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([reg('ALO', 1), reg('AVO', 2)])

    await getStartListLambda(event)

    const [, published] = mockResponse.mock.calls[0]

    // Both dogs are on a published start list, but only one class released its results. The gates are
    // independent, and this is the shape a leak would take.
    expect(published).toHaveLength(2)
    expect(published[0]).toMatchObject({ class: 'ALO', result: 'ALO1' })
    expect(published[1].result).toBeUndefined()
  })

  it('publishes the results of a classless event once its one flag is on (KOE-1464)', async () => {
    const eventId = 'event123'
    const confirmedEvent = {
      classes: [],
      eventType: 'NOU',
      id: eventId,
      resultsPublished: true,
      startDate: '2025-01-01',
      startListPublished: true,
      state: 'ended',
    }

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        cancelled: false,
        dog: { name: 'Dog 1', regNo: 'REG1' },
        eventId,
        eventResult: { result: 'NOU1', updatedAt: 'x', updatedBy: 'y' },
        group: { date: '2025-01-01', key: 'NOU', number: 1 },
        handler: { name: 'Handler' },
        owner: { name: 'Owner' },
      },
    ])

    await getStartListLambda(event)

    const [, published] = mockResponse.mock.calls[0]

    expect(published).toHaveLength(1)
    expect(published[0]).toMatchObject({ result: 'NOU1' })
  })

  it("publishes a judge's stop as a mark beside the result, and only where the result goes", async () => {
    const eventId = 'event123'
    const confirmedEvent = {
      classes: [
        { class: 'ALO', state: 'ended' },
        { class: 'AVO', state: 'ended' },
      ],
      id: eventId,
      resultsPublished: { ALO: true },
      startDate: '2025-01-01',
      startListPublished: true,
      state: 'ended',
    }
    const reg = (eventClass: string, number: number) => ({
      cancelled: false,
      class: eventClass,
      dog: { name: `Dog ${number}`, regNo: `REG${number}` },
      eventId,
      eventResult: {
        result: `${eventClass}0`,
        retirement: { cause: 'judgeStopped' },
        updatedAt: 'x',
        updatedBy: 'y',
      },
      group: { date: '2025-01-01', key: eventClass, number },
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    })

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([reg('ALO', 1), reg('AVO', 2)])

    await getStartListLambda(event)

    const [, published] = mockResponse.mock.calls[0]

    expect(published[0]).toMatchObject({ marks: ['interrupted'], result: 'ALO0' })
    // The mark says something about a dog whose class has not released its results, so it waits with
    // the result rather than leaking ahead of it.
    expect(published[1].marks).toBeUndefined()
  })

  it('publishes both of the stops NOME-A has with the mark, the withheld laatuarvostelu as a dash (KOE-1692)', async () => {
    const eventId = 'event123'
    const reg = (number: number, code: string, assessmentWithheld?: boolean) => ({
      cancelled: false,
      dog: { name: `Dog ${number}`, regNo: `REG${number}` },
      eventId,
      eventResult: {
        result: `NOME-A${code}`,
        retirement: { cause: 'judgeStopped', ...(assessmentWithheld ? { assessmentWithheld } : {}) },
        updatedAt: 'x',
        updatedBy: 'y',
      },
      group: { date: '2025-01-01', key: 'NOME-A', number },
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    })

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce({
      classes: [],
      eventType: 'NOME-A',
      id: eventId,
      resultsPublished: true,
      startDate: '2025-01-01',
      startListPublished: true,
      state: 'ended',
    })
    mockReadEventRegistrations.mockResolvedValueOnce([reg(1, '-', true), reg(2, '0')])

    await getStartListLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      200,
      [
        expect.objectContaining({ marks: ['interrupted'], result: 'A-' }),
        expect.objectContaining({ marks: ['interrupted'], result: 'A0' }),
      ],
      event,
      expect.anything()
    )
  })

  it('publishes a certificate only with the results of its class and day (KOE-1704)', async () => {
    const reg = (number: number, date: string, certificate: object, result?: string) => ({
      cancelled: false,
      class: 'VOI',
      dog: { name: `Dog ${number}`, regNo: `REG${number}` },
      eventId: 'event123',
      eventResult: { ...certificate, result, updatedAt: 'x', updatedBy: 'y' },
      group: { date, key: `${date}-ap`, number },
      handler: { name: 'Handler' },
      owner: { name: 'Owner' },
    })
    const answerWith = async (resultsPublished: object | boolean) => {
      mockGetParam.mockReturnValueOnce('event123')
      mockGetLiveEvent.mockResolvedValueOnce({
        classes: [
          { class: 'VOI', date: '2025-01-01', state: 'ended' },
          { class: 'VOI', date: '2025-01-02', state: 'ended' },
        ],
        eventType: 'NOWT',
        id: 'event123',
        resultsPublished,
        startDate: '2025-01-01',
        startListPublished: true,
        state: 'ended',
      })
      mockReadEventRegistrations.mockResolvedValueOnce([
        reg(1, '2025-01-01', { cert: true }, 'VOI1'),
        reg(2, '2025-01-01', { resCert: true }, 'VOI1'),
        reg(3, '2025-01-01', { cert: false }, 'VOI1'),
        reg(4, '2025-01-01', { cert: true }),
        reg(5, '2025-01-02', { cert: true }, 'VOI1'),
      ])
      await getStartListLambda(event)
      const published: { certificate?: string }[] = mockResponse.mock.lastCall?.[1]
      return published.map(({ certificate }) => certificate)
    }

    expect(await answerWith({ VOI: ['2025-01-01'] })).toEqual(['cert', 'resCert', undefined, undefined, undefined])
    expect(await answerWith(false)).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('leaves the marks off a row that has nothing to add to its result', async () => {
    const eventId = 'event123'
    const confirmedEvent = {
      classes: [{ class: 'ALO', state: 'ended' }],
      id: eventId,
      resultsPublished: { ALO: true },
      startDate: '2025-01-01',
      startListPublished: true,
      state: 'ended',
    }

    mockGetParam.mockReturnValueOnce(eventId)
    mockGetLiveEvent.mockResolvedValueOnce(confirmedEvent)
    mockReadEventRegistrations.mockResolvedValueOnce([
      {
        cancelled: false,
        class: 'ALO',
        dog: { name: 'Dog 1', regNo: 'REG1' },
        eventId,
        eventResult: { result: 'ALO1', updatedAt: 'x', updatedBy: 'y' },
        group: { date: '2025-01-01', key: 'ALO', number: 1 },
        handler: { name: 'Handler' },
        owner: { name: 'Owner' },
      },
    ])

    await getStartListLambda(event)

    const [, published] = mockResponse.mock.calls[0]

    expect(published[0]).not.toHaveProperty('marks')
  })
})
