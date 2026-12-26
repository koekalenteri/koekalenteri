import type { JsonRegistration } from '../../types'
import { vi } from 'vitest'
import { registrationWithStaticDates } from '../../__mockData__/registrations'

const releaseGroups = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const releasePayments = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const mockFixRegistrationGroups = vi.fn<(registrations: JsonRegistration[]) => Promise<JsonRegistration[]>>()
const mockLockRegistrationGroups = vi.fn<() => Promise<() => Promise<void>>>().mockResolvedValue(releaseGroups)
const mockLockRegistrationPayments = vi.fn<() => Promise<() => Promise<void>>>().mockResolvedValue(releasePayments)

vi.doMock('./event', () => ({
  fixRegistrationGroups: mockFixRegistrationGroups,
  lockRegistrationGroups: mockLockRegistrationGroups,
  lockRegistrationPayments: mockLockRegistrationPayments,
}))

const mockFindExistingRegistrationToEventForDog = vi.fn<() => Promise<JsonRegistration | undefined>>()
const mockGetReadyRegistrationsByEventId = vi.fn<() => Promise<JsonRegistration[]>>()
const mockPatchRegistration = vi.fn<() => Promise<JsonRegistration>>()
const mockWriteRegistration = vi.fn<() => Promise<void>>()
const registrationLib = await import('./registration')

vi.doMock('./registration', () => ({
  ...registrationLib,
  findExistingRegistrationToEventForDog: mockFindExistingRegistrationToEventForDog,
  getReadyRegistrationsByEventId: mockGetReadyRegistrationsByEventId,
  patchRegistration: mockPatchRegistration,
}))
const mockRemoveRegistrationField = vi.fn<() => Promise<void>>()
const mockUpdateRegistrationField = vi.fn<() => Promise<void>>()
vi.doMock('./repositories/registrationRepository', () => ({
  removeRegistrationField: mockRemoveRegistrationField,
  updateRegistrationField: mockUpdateRegistrationField,
  writeRegistration: mockWriteRegistration,
}))
const mockAudit = vi.fn<(record: object) => Promise<void>>()
vi.doMock('./audit', async () => ({
  ...(await vi.importActual<typeof import('./audit')>('./audit')),
  audit: mockAudit,
}))

const { persistRegistrationWithGroups } = await import('./registrationPersistence')

describe('persistRegistrationWithGroups', () => {
  const NOME_B = { eventType: 'NOME-B' }
  const user = { name: 'Test User' }
  const registration: JsonRegistration = {
    ...JSON.parse(JSON.stringify(registrationWithStaticDates)),
    creationIdempotencyKey: 'create-key',
    group: { key: 'reserve', number: 2 },
    state: 'ready',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockFindExistingRegistrationToEventForDog.mockResolvedValue(undefined)
    mockGetReadyRegistrationsByEventId.mockResolvedValue([])
    mockFixRegistrationGroups.mockImplementation(async (registrations) => {
      const current = registrations.at(-1)
      if (current) current.group = { key: 'reserve', number: 1 }
      return registrations
    })
    mockPatchRegistration.mockResolvedValue(registration)
    mockWriteRegistration.mockResolvedValue(undefined)
  })

  it('saves and reconciles a new ready registration while holding both locks', async () => {
    const result = await persistRegistrationWithGroups(registration, undefined, NOME_B, user)

    expect(result).toEqual(
      expect.objectContaining({
        kind: 'saved',
        savedData: expect.objectContaining({ group: { key: 'reserve', number: 1 } }),
      })
    )
    expect(mockWriteRegistration).toHaveBeenCalledWith(registration)
    expect(mockGetReadyRegistrationsByEventId).toHaveBeenCalledWith(registration.eventId, true)
    expect(releaseGroups).toHaveBeenCalledTimes(1)
    expect(releasePayments).toHaveBeenCalledTimes(1)
  })

  it('returns a conflict without saving when another creation owns the dog and event', async () => {
    const concurrent = { ...registration, creationIdempotencyKey: 'other-key', id: 'other-id' }
    mockFindExistingRegistrationToEventForDog.mockResolvedValue(concurrent)

    await expect(persistRegistrationWithGroups(registration, undefined, NOME_B, user)).resolves.toEqual({
      conflict: concurrent,
      kind: 'conflict',
    })
    expect(mockWriteRegistration).not.toHaveBeenCalled()
    expect(mockLockRegistrationGroups).not.toHaveBeenCalled()
    expect(releasePayments).toHaveBeenCalledTimes(1)
  })

  it('resumes an idempotent creation without writing the registration again', async () => {
    const concurrent = { ...registration, id: 'concurrent-id' }
    mockFindExistingRegistrationToEventForDog.mockResolvedValue(concurrent)

    const result = await persistRegistrationWithGroups(registration, undefined, NOME_B, user)

    expect(result).toEqual(
      expect.objectContaining({ kind: 'saved', savedData: expect.objectContaining({ id: concurrent.id }) })
    )
    expect(mockWriteRegistration).not.toHaveBeenCalled()
  })

  it('patches an existing registration without reserving the dog', async () => {
    const existing = { ...registration, notes: 'old' }
    const patched = { ...registration, notes: 'new' }
    mockPatchRegistration.mockResolvedValue(patched)

    const result = await persistRegistrationWithGroups(patched, existing, NOME_B, user)

    expect(mockPatchRegistration).toHaveBeenCalledWith(patched.eventId, patched.id, existing, patched)
    expect(result).toEqual(
      expect.objectContaining({ kind: 'saved', savedData: expect.objectContaining({ notes: 'new' }) })
    )
    expect(mockLockRegistrationPayments).not.toHaveBeenCalled()
  })

  describe("a participant's change of class (KOE-1781)", () => {
    const slot = { date: '2026-09-12' as const, key: '2026-09-12-ap', number: 7, time: 'ap' as const }
    const participant = { name: 'Olli Omistaja', source: 'registration' as const }
    const { startGroup: _none, ...unnumbered } = { ...registration, class: 'ALO' as const, group: slot }
    const numbered: JsonRegistration = { ...unnumbered, startGroup: slot }
    const holder: JsonRegistration = { ...numbered, class: 'AVO', id: 'holder', startGroup: { ...slot, number: 8 } }

    beforeEach(() => mockFixRegistrationGroups.mockImplementation(async (registrations) => registrations))

    it('releases the number, though the row read back after the save still has it', async () => {
      const data: JsonRegistration = { ...numbered, class: 'AVO' }
      mockGetReadyRegistrationsByEventId.mockResolvedValue([numbered])
      mockPatchRegistration.mockResolvedValue(data)

      const result = await persistRegistrationWithGroups(data, numbered, NOME_B, participant)

      expect(mockRemoveRegistrationField).toHaveBeenCalledWith(data.eventId, data.id, 'startGroup')
      expect(mockAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          messageKey: 'audit.messages.startNumberReleased',
          user: 'Olli Omistaja',
          userSource: 'registration',
        })
      )
      expect(mockPatchRegistration).toHaveBeenCalledWith(
        data.eventId,
        data.id,
        numbered,
        expect.not.objectContaining({ startGroup: expect.anything() })
      )
      expect(result).toEqual(
        expect.objectContaining({ savedData: expect.not.objectContaining({ startGroup: expect.anything() }) })
      )
    })

    it('goes by the rows under the lock, not by the one the edit read', async () => {
      const data: JsonRegistration = { ...unnumbered, class: 'AVO' }
      mockPatchRegistration.mockResolvedValue(data)

      // The dog's number was entered after the edit read it.
      mockGetReadyRegistrationsByEventId.mockResolvedValue([numbered])
      await persistRegistrationWithGroups(data, unnumbered, NOME_B, participant)
      expect(mockRemoveRegistrationField).toHaveBeenCalledTimes(1)

      mockGetReadyRegistrationsByEventId.mockResolvedValue([numbered, holder])
      await persistRegistrationWithGroups(data, unnumbered, NOME_B, participant)
      expect(mockRemoveRegistrationField).toHaveBeenCalledTimes(1)
    })

    it('answers the place the number went along to, over an older one read back', async () => {
      // Moved to the day before numbers went along with the dog (KOE-1705).
      const old = { ...slot, date: '2026-09-11' as const, key: '2026-09-11-ap' }
      const stored: JsonRegistration = { ...numbered, startGroup: old }
      const data: JsonRegistration = { ...stored, class: 'AVO' }
      mockGetReadyRegistrationsByEventId.mockResolvedValue([stored, holder])
      mockPatchRegistration.mockResolvedValue(data)

      const result = await persistRegistrationWithGroups(data, stored, NOME_B, participant)

      expect(mockUpdateRegistrationField).toHaveBeenCalledWith(data.eventId, data.id, 'startGroup', slot)
      expect(result).toEqual(expect.objectContaining({ savedData: expect.objectContaining({ startGroup: slot }) }))
    })
  })

  it('releases acquired locks when persistence fails', async () => {
    mockWriteRegistration.mockRejectedValue(new Error('write failed'))

    await expect(persistRegistrationWithGroups(registration, undefined, NOME_B, user)).rejects.toThrow('write failed')
    expect(releaseGroups).toHaveBeenCalledTimes(1)
    expect(releasePayments).toHaveBeenCalledTimes(1)
  })

  it('saves a non-ready registration without acquiring locks or reconciling groups', async () => {
    const creating = { ...registration, state: 'creating' as const }

    await expect(persistRegistrationWithGroups(creating, undefined, NOME_B, user)).resolves.toEqual({
      groupPatches: [],
      kind: 'saved',
      savedData: creating,
    })
    expect(mockLockRegistrationGroups).not.toHaveBeenCalled()
    expect(mockLockRegistrationPayments).not.toHaveBeenCalled()
    expect(mockGetReadyRegistrationsByEventId).not.toHaveBeenCalled()
  })
})
