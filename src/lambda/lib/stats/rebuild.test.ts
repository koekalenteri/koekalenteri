import type { DayKey } from '../../../types'
import type { EventStatsEvent } from '../repositories/eventRepository'
import type * as eventStatsRepository from '../repositories/eventStatsRepository'
import type * as registrationRepository from '../repositories/registrationRepository'
import { vi } from 'vitest'
import { toDayKey } from '../../../lib/day'
import { legacyDayValue } from '../../../test-utils/finnishDays'
import { loggedLines } from '../../test-utils/logs'

const mockDeleteStatRecords = vi.fn<typeof eventStatsRepository.deleteStatRecords>()
const mockWriteStatRecords = vi.fn<typeof eventStatsRepository.writeStatRecords>()
const mockReadAllStatKeys = vi.fn<typeof eventStatsRepository.readAllStatKeys>()
const mockReadRegistrationsForStats = vi.fn<typeof registrationRepository.readRegistrationsForStats>()
const mockReadEventsForStats = vi.fn()

// The key builder is the real one; only the table access is replaced.
vi.doMock('../repositories/eventStatsRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof eventStatsRepository>()),
  deleteStatRecords: mockDeleteStatRecords,
  readAllStatKeys: mockReadAllStatKeys,
  writeStatRecords: mockWriteStatRecords,
}))

vi.doMock('../repositories/registrationRepository', () => ({
  readRegistrationsForStats: mockReadRegistrationsForStats,
}))

vi.doMock('../repositories/eventRepository', () => ({
  readEventsForStats: mockReadEventsForStats,
}))

const {
  buildStatsRecords,
  getEventStatsRecordYear,
  getStatsRecordPartition,
  rebuildStats: handler,
} = await import('./rebuild')
const { default: scheduledHandler } = await import('../../RebuildStatsFunction/handler')

const event = (id: string, start: DayKey, eventType = 'NOU'): EventStatsEvent => ({
  classes: [],
  endDate: start,
  eventType,
  id,
  organizer: { id: `organizer-${id}` },
  places: 0,
  startDate: start,
  state: 'confirmed',
})

const registration = (id: string, eventId: string, overrides = {}) => ({
  cancelled: false,
  eventId,
  eventType: 'NOU',
  id,
  paidAmount: 0,
  refundAmount: 0,
  state: 'ready' as const,
  ...overrides,
})

/** An entry placed in a participant group: a start, which is what participation stats count. */
const start = (id: string, eventId: string, overrides = {}) =>
  registration(id, eventId, { group: { key: 'kp' }, ...overrides })

describe('stats/rebuild', () => {
  const mockLog = vi.spyOn(console, 'info').mockImplementation(() => undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    mockDeleteStatRecords.mockResolvedValue(undefined)
    mockWriteStatRecords.mockResolvedValue(undefined)
  })

  it.each([
    [{ PK: 'ORG#organizer', SK: '2025-05-01#event' }, 2025],
    [{ PK: 'ORG#organizer', SK: '2025-05-01#event#copy' }, 2025],
    [{ PK: 'ORG#organizer', SK: '2026-01-01#event' }, 2026],
    [{ PK: 'YEARS', SK: '2025' }, 2025],
    [{ PK: 'STAT#2025#dog#handler', SK: 'id' }, 2025],
    [{ PK: 'TOTALS#2025', SK: 'dog' }, 2025],
    [{ PK: 'BUCKETS#2025#dog#handler', SK: '0-1' }, 2025],
    [{ PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' }, 2025],
    [{ PK: 'OTHER#2025', SK: 'id' }, undefined],
    [{ PK: 'YEARS', SK: 'not-a-year' }, undefined],
    [{ PK: 'ORG#organizer', SK: 'not-a-date#event' }, undefined],
    // A key counted before KOE-1547 names no day, so the rebuild deletes it as stale.
    [{ PK: 'ORG#organizer', SK: '2025-12-31T22:00:00.000Z#event' }, undefined],
    [{ PK: 'CAPACITY#NOME-B', SK: '2025-06#ALO' }, 2025],
    [{ PK: 'CAPACITY#NOU', SK: 'not-a-month#NOU' }, undefined],
    [{ PK: 'JUDGE#2025', SK: '1' }, 2025],
    [{ PK: 'BREAKDOWN#2025', SK: 'organizer-1#NOU' }, 2025],
    [{ PK: 'RETENTION#2025', SK: 'new' }, 2025],
  ])('extracts stats year from %o', (key, expected) => {
    expect(getEventStatsRecordYear(key)).toBe(expected)
  })

  it('does nothing when events, registrations, and stats are all absent', async () => {
    mockReadEventsForStats.mockResolvedValue([])
    mockReadRegistrationsForStats.mockResolvedValueOnce([])
    mockReadAllStatKeys.mockResolvedValueOnce([])

    await handler()

    expect(mockReadEventsForStats).toHaveBeenCalledTimes(1)
    expect(mockReadRegistrationsForStats).toHaveBeenCalledTimes(1)
    expect(mockReadAllStatKeys).toHaveBeenCalledTimes(1)
    expect(mockDeleteStatRecords).not.toHaveBeenCalled()
    expect(mockWriteStatRecords).not.toHaveBeenCalled()
  })

  it('calculates final stats once, then bulk writes each year in ascending order and prunes only stale keys', async () => {
    const event2025 = event('event-2025', '2025-05-01')
    const event2026 = event('event-2026', '2026-05-01', 'other')
    const registration2025 = registration('registration-2025', event2025.id, {
      cancelled: true,
      dog: { breedCode: 'LAB', regNo: 'FI123' },
      handler: { email: 'handler@example.com' },
      owner: { email: 'owner@example.com' },
      paidAmount: 30,
      refundAmount: 5,
    })
    // The cancelled entry counts for the organizer only; the start beside it makes the participation rows.
    const start2025 = start('start-2025', event2025.id, {
      dog: { regNo: 'FI456' },
      handler: { email: 'other@example.com' },
    })
    const registration2026 = registration('registration-2026', event2026.id, { paidAmount: 20 })
    const stats = [
      { PK: 'TOTALS#2025', SK: 'dog' },
      { PK: 'TOTALS#2024', SK: 'dog' },
    ]
    mockReadEventsForStats.mockResolvedValueOnce([event2026, event2025])
    mockReadRegistrationsForStats.mockResolvedValueOnce([registration2026, registration2025, start2025])
    mockReadAllStatKeys.mockResolvedValueOnce(stats)

    await handler()

    expect(mockReadEventsForStats).toHaveBeenCalledTimes(1)
    expect(mockReadRegistrationsForStats).toHaveBeenCalledTimes(1)
    expect(mockReadAllStatKeys).toHaveBeenCalledTimes(1)
    // TOTALS#2024 has no counterpart in the rebuilt records, so it is pruned; TOTALS#2025 is
    // regenerated in place and must never be deleted -- deleting it would blank the year for
    // however long the write takes, and /stats caches that gap publicly.
    expect(mockDeleteStatRecords).toHaveBeenCalledTimes(1)
    expect(mockDeleteStatRecords).toHaveBeenCalledWith([stats[1]])
    expect(mockWriteStatRecords).toHaveBeenCalledTimes(2)
    expect(mockWriteStatRecords).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining([
        expect.objectContaining({
          cancelledRegistrations: 1,
          count: 2,
          PK: 'ORG#organizer-event-2025',
          paidAmount: 30,
          paidRegistrations: 1,
          refundedAmount: 5,
          refundedRegistrations: 1,
          reserveRegistrations: 0,
          SK: '2025-05-01#event-2025',
        }),
        { count: 1, PK: 'TOTALS#2025', SK: 'dog' },
        { count: 1, PK: 'BUCKETS#2025#dog#handler', SK: '1' },
        { count: 1, PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' },
        expect.objectContaining({ PK: 'YEARS', SK: '2025' }),
      ])
    )
    expect(mockWriteStatRecords).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        expect.objectContaining({ count: 1, PK: 'ORG#organizer-event-2026', SK: '2026-05-01#event-2026' }),
        expect.objectContaining({ PK: 'YEARS', SK: '2026' }),
      ])
    )
  })

  it('counts reserve entries and member starts in the organizer stats, a cancelled member entry in neither', () => {
    const testEvent = event('event-2025', '2025-05-01')
    const member = { handler: { email: 'member@example.com', membership: true }, ownerHandles: false }
    const { records } = buildStatsRecords(
      [
        registration('reserve', testEvent.id, { group: { key: 'reserve' } }),
        start('member-start', testEvent.id, member),
        start('non-member-start', testEvent.id, { handler: { email: 'other@example.com', membership: false } }),
        start('member-cancelled', testEvent.id, { ...member, cancelled: true }),
      ],
      new Map([[testEvent.id, testEvent]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(records).toContainEqual(
      expect.objectContaining({
        cancelledRegistrations: 1,
        count: 4,
        memberRegistrations: 1,
        PK: 'ORG#organizer-event-2025',
        reserveRegistrations: 1,
      })
    )
  })

  describe('an unfinished entry', () => {
    const held: EventStatsEvent = {
      ...event('held', '2025-05-01'),
      classes: [{ class: 'ALO', date: '2025-05-01' as const, places: 10 }],
      places: 10,
    }
    const events = new Map([[held.id, held]])
    const buildFrom = (registrations: Parameters<typeof buildStatsRecords>[0]) =>
      buildStatsRecords(registrations, events, '2025-07-01T00:00:00.000Z').records
    const finished = start('finished', held.id, {
      class: 'ALO',
      dog: { breedCode: '122', regNo: 'FI1/25' },
      handler: { email: 'finished@example.com' },
      paidAmount: 50,
    })

    it.each([
      ['awaiting its payment, on the waiting list by default', { class: 'ALO', state: 'creating' }],
      ['holding a start of a copied group', { class: 'ALO', group: { key: 'kp' }, state: 'creating' }],
      ['cancelled while awaiting its payment', { cancelled: true, class: 'ALO', state: 'creating' }],
      [
        'whose payment was charged twice and went back',
        { class: 'ALO', paymentStatus: 'DUPLICATE', refundAmount: 50, state: 'creating' },
      ],
    ])('counts in no partition: %s', (_name, row) => {
      const withoutIt = buildFrom([finished])
      expect(withoutIt.map(({ PK }) => PK)).toEqual(
        expect.arrayContaining(['ORG#organizer-held', 'CAPACITY#NOU', 'BREAKDOWN#2025', 'STAT#2025#breedStart'])
      )

      expect(buildFrom([finished, registration('unfinished', held.id, row)])).toEqual(withoutIt)
    })

    it('counts no row without a state either: the secretary does not see one', () => {
      const old = registration('old', held.id, { class: 'ALO', paidAmount: 40, state: undefined })

      expect(buildFrom([finished, old])).toEqual(buildFrom([finished]))
    })

    it('changes neither the paid nor the refunded sum when a payment charged twice goes back', () => {
      const duplicate = registration('duplicate', held.id, {
        class: 'ALO',
        paymentStatus: 'DUPLICATE',
        refundAmount: 50,
        state: 'creating',
      })

      expect(buildFrom([finished, duplicate]).find(({ PK }) => PK === 'ORG#organizer-held')).toEqual(
        expect.objectContaining({ count: 1, paidAmount: 50, refundedAmount: 0, refundedRegistrations: 0 })
      )
    })

    it('is a starter in the organizer stats once it is paid and placed', () => {
      const member = { handler: { email: 'member@example.com', membership: true }, ownerHandles: false }
      const placed = start('placed', held.id, { ...member, class: 'ALO', paidAmount: 50 })

      expect(buildFrom([placed]).find(({ PK }) => PK === 'ORG#organizer-held')).toEqual(
        expect.objectContaining({ count: 1, memberRegistrations: 1, paidAmount: 50, reserveRegistrations: 0 })
      )
    })
  })

  describe('the organizer rows of the scheduled run', () => {
    const moved = event('moved', '2026-03-01')
    const arrange = (statKeys: { PK: string; SK: string }[]) => {
      mockReadEventsForStats.mockResolvedValueOnce([moved])
      mockReadRegistrationsForStats.mockResolvedValueOnce([registration('entry', moved.id, { paidAmount: 50 })])
      mockReadAllStatKeys.mockResolvedValueOnce(statKeys)
    }
    const organizerRow = { PK: 'ORG#organizer-moved', SK: '2026-03-01#moved' }

    it('writes them from the rows, over what the key held', async () => {
      arrange([organizerRow])

      await scheduledHandler()

      expect(mockWriteStatRecords).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ ...organizerRow, count: 1, paidAmount: 50 })])
      )
      expect(mockDeleteStatRecords).not.toHaveBeenCalled()
    })

    it.each([
      ['within its year', { PK: 'ORG#organizer-moved', SK: '2026-02-01#moved' }],
      ['from a year that still has rows of other events', { PK: 'ORG#organizer-moved', SK: '2025-02-01#moved' }],
      ['from another organizer', { PK: 'ORG#organizer-old', SK: '2026-03-01#moved' }],
      [
        'from a key that still holds the start as an instant',
        { PK: 'ORG#organizer-moved', SK: '2026-02-28T22:00:00.000Z#moved' },
      ],
    ])('deletes the row an event left behind when it moved %s', async (_name, stale) => {
      arrange([organizerRow, stale, { PK: 'TOTALS#2025', SK: 'dog' }])

      await scheduledHandler()

      expect(mockDeleteStatRecords).toHaveBeenCalledWith(expect.arrayContaining([stale]))
      expect(mockWriteStatRecords).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining(organizerRow)]))
    })

    it('deletes the row of an event that moved out of a year with nothing else left', async () => {
      const stale = { PK: 'ORG#organizer-moved', SK: '2019-02-01#moved' }
      arrange([organizerRow, stale])

      await scheduledHandler()

      expect(mockDeleteStatRecords).toHaveBeenCalledTimes(1)
      expect(mockDeleteStatRecords).toHaveBeenCalledWith([stale])
    })

    it('deletes the row of a deleted event, which the read of the events leaves out', async () => {
      const ofDeleted = { PK: 'ORG#organizer-gone', SK: '2026-02-01#gone' }
      arrange([organizerRow, ofDeleted])

      await scheduledHandler()

      expect(mockDeleteStatRecords).toHaveBeenCalledTimes(1)
      expect(mockDeleteStatRecords).toHaveBeenCalledWith([ofDeleted])
    })

    it('deletes an organizer row no year can be read from, as nothing would ever replace it', async () => {
      const unreadable = { PK: 'ORG#organizer-moved', SK: 'not-a-date#moved' }
      arrange([organizerRow, unreadable])

      await scheduledHandler()

      expect(mockDeleteStatRecords).toHaveBeenCalledTimes(1)
      expect(mockDeleteStatRecords).toHaveBeenCalledWith([unreadable])
    })
  })

  it('counts repeated participants and derives unique totals and dog-handler buckets', () => {
    const testEvent = event('event-2025', '2025-05-01')
    const { records, skippedCount } = buildStatsRecords(
      [
        start('one', testEvent.id, { dog: { regNo: 'FI1' }, handler: { email: 'a@example.com' } }),
        start('two', testEvent.id, { dog: { regNo: 'FI1' }, handler: { email: 'a@example.com' } }),
        start('three', testEvent.id, { dog: { regNo: 'FI2' }, handler: { email: 'b@example.com' } }),
      ],
      new Map([[testEvent.id, testEvent]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(skippedCount).toBe(0)
    expect(records).toEqual(
      expect.arrayContaining([
        { count: 2, PK: 'TOTALS#2025', SK: 'dog' },
        { count: 2, PK: 'TOTALS#2025', SK: 'dog#handler' },
        { count: 1, PK: 'BUCKETS#2025#dog#handler', SK: '1' },
        { count: 1, PK: 'BUCKETS#2025#dog#handler', SK: '2' },
        // Both handler a (1 distinct dog, run twice) and handler b (1 distinct dog) land in the '1' bucket.
        { count: 2, PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' },
      ])
    )
  })

  it('counts only starts in participation stats, not reserve or cancelled entries', () => {
    const first = event('event-1', '2025-05-01')
    const second = event('event-2', '2025-06-01')
    const third = event('event-3', '2025-07-01')
    const pair = { dog: { breedCode: '111', regNo: 'FI1' }, handler: { email: 'a@example.com' } }
    const other = { dog: { breedCode: '122', regNo: 'FI2' }, handler: { email: 'b@example.com' } }
    const { records } = buildStatsRecords(
      [
        registration('started', first.id, { ...pair, group: { key: 'kp' } }),
        registration('reserve', second.id, { ...pair, group: { key: 'reserve' } }),
        registration('cancelled', third.id, { ...pair, cancelled: true, group: { key: 'kp' } }),
        // A pair that never started: one reserve entry and one entry without a group.
        registration('other-reserve', first.id, { ...other, group: { key: 'reserve' } }),
        registration('other-ungrouped', second.id, other),
      ],
      new Map([first, second, third].map((testEvent) => [testEvent.id, testEvent])),
      '2025-01-01T00:00:00.000Z'
    )

    const participation = records.filter((record) => /^(TOTALS|BUCKETS|STAT)#2025/.test(record.PK))
    expect(participation).toEqual(
      expect.arrayContaining([
        { count: 1, PK: 'TOTALS#2025', SK: 'dog' },
        { count: 1, PK: 'TOTALS#2025', SK: 'handler' },
        { count: 1, PK: 'TOTALS#2025', SK: 'dog#handler' },
        { count: 1, PK: 'BUCKETS#2025#dog#handler', SK: '1' },
        { count: 1, PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' },
        { count: 1, PK: 'STAT#2025#breed', SK: '111' },
        { count: 1, PK: 'STAT#2025#eventType', SK: 'NOU' },
      ])
    )
    expect(participation).not.toContainEqual(expect.objectContaining({ PK: 'BUCKETS#2025#dog#handler', SK: '2' }))
    expect(participation).not.toContainEqual(expect.objectContaining({ PK: 'BUCKETS#2025#dog#handler', SK: '3' }))
    expect(participation).not.toContainEqual(expect.objectContaining({ PK: 'STAT#2025#breed', SK: '122' }))
    // Every held event still counts, also the ones whose entries for these dogs did not start.
    expect(participation).toContainEqual({ count: 3, PK: 'TOTALS#2025', SK: 'event' })
  })

  it.each(['cancelled', 'draft', 'tentative'] as const)(
    'counts no starts of a %s event, nor the event itself',
    (state) => {
      const held = event('event-held', '2025-05-01')
      const notHeld: EventStatsEvent = { ...event('event-not-held', '2025-06-01'), state }
      const { records } = buildStatsRecords(
        [start('placed', notHeld.id, { dog: { breedCode: '111', regNo: 'FI1' }, handler: { email: 'a@example.com' } })],
        new Map([held, notHeld].map((testEvent) => [testEvent.id, testEvent])),
        '2025-01-01T00:00:00.000Z'
      )

      expect(records).toContainEqual({ count: 0, PK: 'TOTALS#2025', SK: 'dog' })
      expect(records.some((record) => record.PK.startsWith('BUCKETS#2025#'))).toBe(false)
      expect(records.some((record) => record.PK.startsWith('STAT#2025#breed'))).toBe(false)
      // Only the held event counts; the placed entry must not bring the other one back in.
      expect(records).toContainEqual({ count: 1, PK: 'TOTALS#2025', SK: 'event' })
    }
  )

  it('counts no starts of an unofficial event type', () => {
    const held = event('event-held', '2025-05-01')
    const unofficial = event('event-unofficial', '2025-06-01', 'other')
    const { records } = buildStatsRecords(
      [
        start('placed', unofficial.id, {
          dog: { regNo: 'FI1' },
          eventType: 'other',
          handler: { email: 'a@example.com' },
        }),
      ],
      new Map([held, unofficial].map((testEvent) => [testEvent.id, testEvent])),
      '2025-01-01T00:00:00.000Z'
    )

    expect(records).toContainEqual({ count: 0, PK: 'TOTALS#2025', SK: 'dog' })
    expect(records.some((record) => record.PK.startsWith('BUCKETS#2025#'))).toBe(false)
  })

  it('counts no starts of an event that has not run yet', () => {
    const held = event('event-held', '2025-05-01')
    const upcoming = event('event-upcoming', '2025-11-01')
    const { records } = buildStatsRecords(
      [start('placed', upcoming.id, { dog: { regNo: 'FI1' }, handler: { email: 'a@example.com' } })],
      new Map([held, upcoming].map((testEvent) => [testEvent.id, testEvent])),
      '2025-10-15T00:00:00.000Z',
      new Date('2025-10-15T12:00:00.000Z')
    )

    expect(records).toContainEqual({ count: 0, PK: 'TOTALS#2025', SK: 'dog' })
    expect(records.some((record) => record.PK.startsWith('BUCKETS#2025#'))).toBe(false)
    // Nor is the event itself held yet: only the one that has run counts.
    expect(records).toContainEqual({ count: 1, PK: 'TOTALS#2025', SK: 'event' })
    // The year is still listed: the organizer stats count the entry.
    expect(records).toContainEqual(expect.objectContaining({ PK: 'YEARS', SK: '2025' }))
  })

  it('stores per-entity rows only for the breakdowns the API serves, the rest just count toward the totals', () => {
    const testEvent = event('event-2025', '2025-05-01')
    const { records } = buildStatsRecords(
      [
        start('one', testEvent.id, {
          class: 'ALO',
          dog: { breedCode: '111', regNo: 'FI1' },
          handler: { email: 'a@example.com' },
        }),
      ],
      new Map([[testEvent.id, testEvent]]),
      '2025-01-01T00:00:00.000Z'
    )

    const statRows = records.filter((record) => record.PK.startsWith('STAT#2025#'))
    expect(statRows).toEqual(
      expect.arrayContaining([
        { count: 1, PK: 'STAT#2025#breed', SK: '111' },
        { count: 1, PK: 'STAT#2025#eventType', SK: 'NOU' },
        { count: 1, PK: 'STAT#2025#class', SK: 'ALO' },
      ])
    )
    expect(statRows.map((record) => record.PK)).not.toContain('STAT#2025#dog')
    expect(statRows.map((record) => record.PK)).not.toContain('STAT#2025#handler')
    expect(statRows.map((record) => record.PK)).not.toContain('STAT#2025#dog#handler')
    expect(statRows.map((record) => record.PK)).not.toContain('STAT#2025#event')
    expect(records).toEqual(
      expect.arrayContaining([
        { count: 1, PK: 'TOTALS#2025', SK: 'dog' },
        { count: 1, PK: 'TOTALS#2025', SK: 'handler' },
        { count: 1, PK: 'TOTALS#2025', SK: 'dog#handler' },
        { count: 1, PK: 'TOTALS#2025', SK: 'event' },
      ])
    )
  })

  it('buckets handlers by how many distinct dogs they ran, not how many times they registered', () => {
    const testEvent = event('event-2025', '2025-05-01')
    const { records } = buildStatsRecords(
      [
        start('one', testEvent.id, { dog: { regNo: 'FI1' }, handler: { email: 'a@example.com' } }),
        start('two', testEvent.id, { dog: { regNo: 'FI2' }, handler: { email: 'a@example.com' } }),
        start('three', testEvent.id, { dog: { regNo: 'FI3' }, handler: { email: 'b@example.com' } }),
      ],
      new Map([[testEvent.id, testEvent]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(records).toEqual(
      expect.arrayContaining([
        // Handler a ran 2 distinct dogs; handler b ran 1.
        { count: 1, PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' },
        { count: 1, PK: 'BUCKETS#2025#dogsPerHandler', SK: '2' },
      ])
    )
  })

  it('builds monthly capacity-vs-starters records per event type and class', () => {
    const nomeB: EventStatsEvent = {
      classes: [
        { class: 'ALO', date: '2025-06-01' as const, places: 10 },
        { class: 'AVO', date: '2025-06-01' as const, places: 8 },
      ],
      endDate: '2025-06-01' as const,
      eventType: 'NOME-B',
      id: 'nome-b-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-06-01' as const,
      state: 'confirmed',
    }
    const registrations = [
      registration('starter', nomeB.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'ALO-ap' } }),
      registration('reserve', nomeB.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'reserve' } }),
      registration('cancelled', nomeB.id, {
        cancelled: true,
        class: 'AVO',
        eventType: 'NOME-B',
        group: { key: 'AVO-ap' },
      }),
    ]

    const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

    expect(records).toEqual(
      expect.arrayContaining([
        {
          cancelledRegistrations: 0,
          eventCount: 1,
          organizerId: 'organizer-1',
          PK: 'CAPACITY#NOME-B',
          places: 10,
          reserve: 1,
          SK: '2025-06#ALO#organizer-1',
          starters: 1,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        {
          cancelledRegistrations: 1,
          eventCount: 1,
          organizerId: 'organizer-1',
          PK: 'CAPACITY#NOME-B',
          places: 8,
          reserve: 0,
          SK: '2025-06#AVO#organizer-1',
          starters: 0,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    )
  })

  it('falls back to the event type as the class key for classless event types', () => {
    const nou: EventStatsEvent = {
      classes: [],
      endDate: '2025-04-10' as const,
      eventType: 'NOU',
      id: 'nou-event',
      organizer: { id: 'organizer-1' },
      places: 15,
      startDate: '2025-04-10' as const,
      state: 'confirmed',
    }
    const registrations = [registration('starter', nou.id, { eventType: 'NOU', group: { key: 'kp' } })]

    const { records } = buildStatsRecords(registrations, new Map([[nou.id, nou]]), '2025-01-01T00:00:00.000Z')

    expect(records).toEqual(
      expect.arrayContaining([
        {
          cancelledRegistrations: 0,
          eventCount: 1,
          organizerId: 'organizer-1',
          PK: 'CAPACITY#NOU',
          places: 15,
          reserve: 0,
          SK: '2025-04#NOU#organizer-1',
          starters: 1,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    )
  })

  describe('an unofficial trial with classes of its own (KOE-1743)', () => {
    // Own classes coded as the official ones; the rebuild reads them from the stored event.
    const ownClassesEvent = {
      classes: [
        { class: 'ALO', date: '2025-06-01' as const, places: 10 },
        { class: 'AVO', date: '2025-06-01' as const, places: 8 },
      ],
      endDate: '2025-06-01' as const,
      eventType: 'Epävirallinen',
      id: 'own-classes-event',
      organizer: { id: 'organizer-1' },
      ownClasses: [
        { code: 'ALO', name: { fi: 'Alokkaat' } },
        { code: 'AVO', name: { fi: 'Avoimet' } },
      ],
      places: 18,
      startDate: '2025-06-01' as const,
      state: 'confirmed' as const,
    }
    const registrations = [
      registration('starter', ownClassesEvent.id, { class: 'ALO', eventType: 'Epävirallinen', group: { key: 'ALO' } }),
      registration('reserve', ownClassesEvent.id, {
        class: 'AVO',
        eventType: 'Epävirallinen',
        group: { key: 'reserve' },
      }),
    ]

    it('counts its capacity under its event type, never under an official class', () => {
      const { records } = buildStatsRecords(
        registrations,
        new Map([[ownClassesEvent.id, ownClassesEvent]]),
        '2025-01-01T00:00:00.000Z'
      )

      // The totals stay: every place and entry of the trial is in the one bucket of its type.
      expect(records.filter((record) => record.PK === 'CAPACITY#Epävirallinen')).toEqual([
        {
          cancelledRegistrations: 0,
          eventCount: 1,
          organizerId: 'organizer-1',
          PK: 'CAPACITY#Epävirallinen',
          places: 18,
          reserve: 1,
          SK: '2025-06#Epävirallinen#organizer-1',
          starters: 1,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    })
  })

  it('buckets a class by its own scheduled date, not the event start date', () => {
    const multiDay: EventStatsEvent = {
      classes: [{ class: 'VOI', date: '2025-07-15' as const, places: 5 }],
      endDate: '2025-07-10' as const,
      eventType: 'NOWT',
      id: 'multi-day-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-07-10' as const,
      state: 'confirmed',
    }

    const { records } = buildStatsRecords([], new Map([[multiDay.id, multiDay]]), '2025-01-01T00:00:00.000Z')

    expect(records).toEqual(
      expect.arrayContaining([expect.objectContaining({ PK: 'CAPACITY#NOWT', SK: '2025-07#VOI#organizer-1' })])
    )
  })

  it('buckets capacity by the month of the class day', () => {
    const juneFirst: EventStatsEvent = {
      classes: [{ class: 'ALO', date: '2025-06-01', places: 6 }],
      endDate: '2025-06-01',
      eventType: 'NOME-B',
      id: 'june-first-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-06-01',
      state: 'confirmed',
    }
    const registrations = [
      registration('starter', juneFirst.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'ALO-ap' } }),
    ]

    const { records } = buildStatsRecords(
      registrations,
      new Map([[juneFirst.id, juneFirst]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ PK: 'CAPACITY#NOME-B', places: 6, SK: '2025-06#ALO#organizer-1', starters: 1 }),
      ])
    )
  })

  it('splits the event total over classes that have no places of their own', () => {
    const noClassPlaces: EventStatsEvent = {
      classes: [
        { class: 'ALO', date: '2025-09-06' as const },
        { class: 'AVO', date: '2025-09-06' as const },
        { class: 'VOI', date: '2025-09-06' as const },
      ],
      endDate: '2025-09-06' as const,
      eventType: 'NOME-B',
      id: 'no-class-places-event',
      organizer: { id: 'organizer-1' },
      places: 31,
      startDate: '2025-09-06' as const,
      state: 'confirmed',
    }

    const { records } = buildStatsRecords([], new Map([[noClassPlaces.id, noClassPlaces]]), '2025-01-01T00:00:00.000Z')
    const capacity = records.filter((record) => record.PK === 'CAPACITY#NOME-B')

    // 31 total, not 31 per class: remainder goes to the first class, as in the event form.
    expect(capacity.reduce((total, record) => total + ('places' in record ? (record.places ?? 0) : 0), 0)).toBe(31)
    expect(capacity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ places: 11, SK: '2025-09#ALO#organizer-1' }),
        expect.objectContaining({ places: 10, SK: '2025-09#AVO#organizer-1' }),
        expect.objectContaining({ places: 10, SK: '2025-09#VOI#organizer-1' }),
      ])
    )
  })

  it('tops up only the classes missing places when some are set', () => {
    const mixed: EventStatsEvent = {
      classes: [
        { class: 'ALO', date: '2025-09-06' as const, places: 12 },
        { class: 'AVO', date: '2025-09-06' as const },
      ],
      endDate: '2025-09-06' as const,
      eventType: 'NOME-B',
      id: 'mixed-places-event',
      organizer: { id: 'organizer-1' },
      places: 20,
      startDate: '2025-09-06' as const,
      state: 'confirmed',
    }

    const { records } = buildStatsRecords([], new Map([[mixed.id, mixed]]), '2025-01-01T00:00:00.000Z')

    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ places: 12, SK: '2025-09#ALO#organizer-1' }),
        expect.objectContaining({ places: 8, SK: '2025-09#AVO#organizer-1' }),
      ])
    )
  })

  it('counts a registration as a starter only when its group is a participant group', () => {
    const nomeB: EventStatsEvent = {
      classes: [{ class: 'ALO', date: '2025-06-01' as const, places: 10 }],
      endDate: '2025-06-01' as const,
      eventType: 'NOME-B',
      id: 'group-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-06-01' as const,
      state: 'confirmed',
    }
    const registrations = [
      registration('starter', nomeB.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'ALO-ap' } }),
      registration('reserve', nomeB.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'reserve' } }),
      registration('no-group', nomeB.id, { class: 'ALO', eventType: 'NOME-B' }),
    ]

    const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

    expect(records).toEqual(
      expect.arrayContaining([expect.objectContaining({ reserve: 2, SK: '2025-06#ALO#organizer-1', starters: 1 })])
    )
  })

  it("attributes a registration with an unknown class to the event's only class", () => {
    const nou: EventStatsEvent = {
      classes: [],
      endDate: '2025-04-10' as const,
      eventType: 'NOU',
      id: 'single-class-event',
      organizer: { id: 'organizer-1' },
      places: 15,
      startDate: '2025-04-10' as const,
      state: 'confirmed',
    }
    // Registration carries a class the (classless) event does not offer.
    const registrations = [registration('starter', nou.id, { class: 'ALO', eventType: 'NOU', group: { key: 'kp' } })]

    const { records, unattributedCapacityCount } = buildStatsRecords(
      registrations,
      new Map([[nou.id, nou]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(unattributedCapacityCount).toBe(0)
    expect(records.filter((record) => record.PK === 'CAPACITY#NOU')).toEqual([
      expect.objectContaining({ places: 15, SK: '2025-04#NOU#organizer-1', starters: 1 }),
    ])
  })

  it('drops a registration whose class is ambiguous rather than inventing a zero-places bucket', () => {
    const nomeB: EventStatsEvent = {
      classes: [
        { class: 'ALO', date: '2025-06-01' as const, places: 10 },
        { class: 'AVO', date: '2025-06-01' as const, places: 8 },
      ],
      endDate: '2025-06-01' as const,
      eventType: 'NOME-B',
      id: 'ambiguous-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-06-01' as const,
      state: 'confirmed',
    }
    // No class on the registration, and the event offers more than one.
    const registrations = [registration('classless', nomeB.id, { eventType: 'NOME-B', group: { key: 'ALO-ap' } })]

    const { records, unattributedCapacityCount } = buildStatsRecords(
      registrations,
      new Map([[nomeB.id, nomeB]]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(unattributedCapacityCount).toBe(1)
    expect(records.filter((record) => record.PK === 'CAPACITY#NOME-B')).toEqual([
      expect.objectContaining({ places: 10, SK: '2025-06#ALO#organizer-1', starters: 0 }),
      expect.objectContaining({ places: 8, SK: '2025-06#AVO#organizer-1', starters: 0 }),
    ])
  })

  it('excludes draft, tentative and cancelled events from capacity stats', () => {
    const draft: EventStatsEvent = {
      classes: [{ class: 'ALO', date: '2025-08-01' as const, places: 5 }],
      endDate: '2025-08-01' as const,
      eventType: 'NOME-B',
      id: 'draft-event',
      organizer: { id: 'organizer-1' },
      places: 0,
      startDate: '2025-08-01' as const,
      state: 'draft',
    }
    const cancelled: EventStatsEvent = { ...draft, id: 'cancelled-event', state: 'cancelled' }
    const tentative: EventStatsEvent = { ...draft, id: 'tentative-event', state: 'tentative' }

    const { records } = buildStatsRecords(
      [],
      new Map([
        [draft.id, draft],
        [cancelled.id, cancelled],
        [tentative.id, tentative],
      ]),
      '2025-01-01T00:00:00.000Z'
    )

    expect(records.filter((record) => record.PK.startsWith('CAPACITY#'))).toHaveLength(0)
  })

  describe('breed start rate', () => {
    it('counts starters and reserve per breed, cancelled excluded entirely', () => {
      const nomeB = event('nome-b-event', '2025-06-01', 'NOME-B')
      const registrations = [
        registration('starter', nomeB.id, { dog: { breedCode: '122' }, eventType: 'NOME-B', group: { key: 'ALO-ap' } }),
        registration('reserve', nomeB.id, {
          dog: { breedCode: '122' },
          eventType: 'NOME-B',
          group: { key: 'reserve' },
        }),
        registration('cancelled', nomeB.id, {
          cancelled: true,
          dog: { breedCode: '122' },
          eventType: 'NOME-B',
          group: { key: 'ALO-ap' },
        }),
        registration('other-breed', nomeB.id, {
          dog: { breedCode: '111' },
          eventType: 'NOME-B',
          group: { key: 'reserve' },
        }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records).toEqual(
        expect.arrayContaining([
          { PK: 'STAT#2025#breedStart', reserve: 1, SK: '122', starters: 1, updatedAt: '2025-01-01T00:00:00.000Z' },
          { PK: 'STAT#2025#breedStart', reserve: 1, SK: '111', starters: 0, updatedAt: '2025-01-01T00:00:00.000Z' },
        ])
      )
    })

    it('falls back to "unknown" when the breed code is missing', () => {
      const nomeB = event('nome-b-event', '2025-06-01', 'NOME-B')
      const registrations = [registration('starter', nomeB.id, { eventType: 'NOME-B', group: { key: 'ALO-ap' } })]

      const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records).toEqual(
        expect.arrayContaining([
          { PK: 'STAT#2025#breedStart', reserve: 0, SK: 'unknown', starters: 1, updatedAt: '2025-01-01T00:00:00.000Z' },
        ])
      )
    })

    it('puts a blank breed code in the "unknown" bucket instead of an empty sort key', () => {
      const nomeB = event('nome-b-event', '2025-06-01', 'NOME-B')
      const registrations = [
        registration('starter', nomeB.id, {
          dog: { breedCode: '', regNo: 'FI1' },
          eventType: 'NOME-B',
          group: { key: 'ALO-ap' },
        }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records.every((record) => record.SK !== '')).toBe(true)
      expect(records).toEqual(
        expect.arrayContaining([
          { PK: 'STAT#2025#breedStart', reserve: 0, SK: 'unknown', starters: 1, updatedAt: '2025-01-01T00:00:00.000Z' },
          { count: 1, PK: 'STAT#2025#breed', SK: 'unknown' },
        ])
      )
    })

    it('excludes unofficial event types, same as breed participation counts', () => {
      const other = event('other-event', '2025-06-01', 'other')
      const registrations = [
        registration('starter', other.id, { dog: { breedCode: '122' }, eventType: 'other', group: { key: 'ap' } }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[other.id, other]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK === 'STAT#2025#breedStart')).toHaveLength(0)
    })

    it('excludes draft, tentative and cancelled events, same as capacity', () => {
      const draft: EventStatsEvent = {
        ...event('draft-event', '2025-08-01', 'NOME-B'),
        state: 'draft',
      }
      const registrations = [
        registration('starter', draft.id, { dog: { breedCode: '122' }, eventType: 'NOME-B', group: { key: 'ap' } }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[draft.id, draft]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK === 'STAT#2025#breedStart')).toHaveLength(0)
    })
  })

  describe('event breakdown', () => {
    it('seeds event count and places per club + event type, plus the club subtotal and grand total', () => {
      const nou = { ...event('nou-event', '2025-06-01', 'NOU'), places: 15 }

      const { records } = buildStatsRecords([], new Map([[nou.id, nou]]), '2025-01-01T00:00:00.000Z')

      expect(records).toEqual(
        expect.arrayContaining([
          {
            cancelledRegistrations: 0,
            eventCount: 1,
            eventType: 'NOU',
            handlerCount: 0,
            memberStarters: 0,
            organizerId: 'organizer-nou-event',
            PK: 'BREAKDOWN#2025',
            places: 15,
            reserve: 0,
            SK: 'organizer-nou-event#NOU',
            starters: 0,
            updatedAt: '2025-01-01T00:00:00.000Z',
          },
          expect.objectContaining({
            eventCount: 1,
            eventType: 'ALL',
            organizerId: 'organizer-nou-event',
            PK: 'BREAKDOWN#2025',
            places: 15,
            SK: 'organizer-nou-event#ALL',
          }),
          expect.objectContaining({
            eventCount: 1,
            eventType: 'ALL',
            organizerId: 'ALL',
            PK: 'BREAKDOWN#2025',
            places: 15,
            SK: 'ALL#ALL',
          }),
        ])
      )
    })

    it('counts starters and distinct handlers per club + event type, tallying reserve and cancelled separately', () => {
      const nou = event('nou-event', '2025-06-01', 'NOU')
      const registrations = [
        registration('starter-1', nou.id, { eventType: 'NOU', group: { key: 'ap' }, handler: { email: 'a@x.fi' } }),
        registration('starter-2', nou.id, {
          eventType: 'NOU',
          group: { key: 'ap' },
          // Same handler, a second dog: should not inflate the distinct handler count.
          handler: { email: 'A@X.FI' },
        }),
        registration('reserve', nou.id, {
          eventType: 'NOU',
          group: { key: 'reserve' },
          handler: { email: 'b@x.fi' },
        }),
        registration('cancelled', nou.id, {
          cancelled: true,
          eventType: 'NOU',
          group: { key: 'ap' },
          handler: { email: 'c@x.fi' },
        }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[nou.id, nou]]), '2025-01-01T00:00:00.000Z')

      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            cancelledRegistrations: 1,
            handlerCount: 1,
            memberStarters: 0,
            PK: 'BREAKDOWN#2025',
            reserve: 1,
            SK: 'organizer-nou-event#NOU',
            starters: 2,
          }),
        ])
      )
    })

    it('counts starters whose handler is a club member', () => {
      const nou = event('nou-event', '2025-06-01', 'NOU')
      const registrations = [
        registration('member', nou.id, {
          eventType: 'NOU',
          group: { key: 'ap' },
          handler: { email: 'a@x.fi', membership: true },
          ownerHandles: false,
        }),
        registration('non-member', nou.id, {
          eventType: 'NOU',
          group: { key: 'ap' },
          handler: { email: 'b@x.fi', membership: false },
        }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[nou.id, nou]]), '2025-01-01T00:00:00.000Z')

      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            memberStarters: 1,
            PK: 'BREAKDOWN#2025',
            SK: 'organizer-nou-event#NOU',
            starters: 2,
          }),
        ])
      )
    })

    it('deduplicates handlers within a club across event types, and nationwide across clubs', () => {
      // Same club, two event types, same handler: the club subtotal must dedupe to 1.
      const nouAtClub1 = event('nou-event', '2025-06-01', 'NOU')
      const nomeBAtClub1 = { ...event('nome-b-event', '2025-06-02', 'NOME-B'), organizer: nouAtClub1.organizer }
      // A different club running the same event type with the same handler: only the grand
      // total should dedupe across clubs -- each club's own rows must still show 1 starter.
      const nouAtClub2 = { ...event('nou-event-2', '2025-06-03', 'NOU'), organizer: { id: 'organizer-2' } }
      const registrations = [
        registration('club1-nou', nouAtClub1.id, {
          eventType: 'NOU',
          group: { key: 'ap' },
          handler: { email: 'a@x.fi' },
        }),
        registration('club1-nomeb', nomeBAtClub1.id, {
          eventType: 'NOME-B',
          group: { key: 'ap' },
          handler: { email: 'a@x.fi' },
        }),
        registration('club2-nou', nouAtClub2.id, {
          eventType: 'NOU',
          group: { key: 'ap' },
          handler: { email: 'a@x.fi' },
        }),
      ]

      const { records } = buildStatsRecords(
        registrations,
        new Map([
          [nouAtClub1.id, nouAtClub1],
          [nomeBAtClub1.id, nomeBAtClub1],
          [nouAtClub2.id, nouAtClub2],
        ]),
        '2025-01-01T00:00:00.000Z'
      )

      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            handlerCount: 1,
            organizerId: 'organizer-nou-event',
            PK: 'BREAKDOWN#2025',
            SK: 'organizer-nou-event#NOU',
            starters: 1,
          }),
          expect.objectContaining({
            handlerCount: 1,
            organizerId: 'organizer-nou-event',
            PK: 'BREAKDOWN#2025',
            SK: 'organizer-nou-event#NOME-B',
            starters: 1,
          }),
          // Club 1 subtotal: same handler in both event types dedupes to 1, not 2.
          expect.objectContaining({
            handlerCount: 1,
            organizerId: 'organizer-nou-event',
            PK: 'BREAKDOWN#2025',
            SK: 'organizer-nou-event#ALL',
            starters: 2,
          }),
          expect.objectContaining({
            handlerCount: 1,
            organizerId: 'organizer-2',
            PK: 'BREAKDOWN#2025',
            SK: 'organizer-2#NOU',
            starters: 1,
          }),
          // Grand total: same handler across three starts at two clubs dedupes to 1, not 3.
          expect.objectContaining({
            eventCount: 3,
            handlerCount: 1,
            organizerId: 'ALL',
            PK: 'BREAKDOWN#2025',
            SK: 'ALL#ALL',
            starters: 3,
          }),
        ])
      )
    })

    it('excludes draft, tentative and cancelled events, same as capacity', () => {
      const draft: EventStatsEvent = { ...event('draft-event', '2025-08-01', 'NOU'), state: 'draft' }

      const { records } = buildStatsRecords([], new Map([[draft.id, draft]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK.startsWith('BREAKDOWN#'))).toHaveLength(0)
    })
  })

  describe('judge workload', () => {
    it('counts one event per judge, independent of registrations', () => {
      const nomeB: EventStatsEvent = {
        ...event('nome-b-event', '2025-06-01'),
        judges: [
          { id: 1, name: 'Matti Meikäläinen' },
          { id: 2, name: 'Maija Mallikas' },
        ],
      }

      const { records } = buildStatsRecords([], new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK === 'JUDGE#2025')).toEqual(
        expect.arrayContaining([
          {
            held: 1,
            judgeId: '1',
            name: 'Matti Meikäläinen',
            organizerId: 'organizer-nome-b-event',
            PK: 'JUDGE#2025',
            SK: 'organizer-nome-b-event#1',
            upcoming: 0,
            updatedAt: '2025-01-01T00:00:00.000Z',
          },
          {
            held: 1,
            judgeId: '2',
            name: 'Maija Mallikas',
            organizerId: 'organizer-nome-b-event',
            PK: 'JUDGE#2025',
            SK: 'organizer-nome-b-event#2',
            upcoming: 0,
            updatedAt: '2025-01-01T00:00:00.000Z',
          },
        ])
      )
    })

    it('counts held and upcoming events separately, by whether the event has ended', () => {
      const held: EventStatsEvent = {
        ...event('held-event', '2025-06-01'),
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
      }
      const upcoming: EventStatsEvent = {
        ...event('upcoming-event', '2025-07-01'),
        judges: [
          { id: 1, name: 'Matti Meikäläinen' },
          { id: 2, name: 'Maija Mallikas' },
        ],
        organizer: held.organizer,
      }

      const { records } = buildStatsRecords(
        [],
        new Map([
          [held.id, held],
          [upcoming.id, upcoming],
        ]),
        '2025-01-01T00:00:00.000Z',
        new Date('2025-06-15T12:00:00.000Z')
      )

      expect(records.filter(({ PK }) => PK.startsWith('JUDGE#'))).toEqual([
        {
          held: 1,
          judgeId: '1',
          name: 'Matti Meikäläinen',
          organizerId: 'organizer-held-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-held-event#1',
          upcoming: 1,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        {
          held: 0,
          judgeId: '2',
          name: 'Maija Mallikas',
          organizerId: 'organizer-held-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-held-event#2',
          upcoming: 1,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    })

    it('keeps a row per organizer for a judge who officiated for several clubs', () => {
      const first: EventStatsEvent = {
        ...event('first-event', '2025-06-01'),
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
      }
      const second: EventStatsEvent = {
        ...event('second-event', '2025-07-01'),
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
      }

      const { records } = buildStatsRecords(
        [],
        new Map([
          [first.id, first],
          [second.id, second],
        ]),
        '2025-01-01T00:00:00.000Z'
      )

      expect(records.filter((record) => record.PK === 'JUDGE#2025')).toEqual([
        {
          held: 1,
          judgeId: '1',
          name: 'Matti Meikäläinen',
          organizerId: 'organizer-first-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-first-event#1',
          upcoming: 0,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
        {
          held: 1,
          judgeId: '1',
          name: 'Matti Meikäläinen',
          organizerId: 'organizer-second-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-second-event#1',
          upcoming: 0,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    })

    it('counts a judge only once per event even when assigned to several classes', () => {
      const nomeB: EventStatsEvent = {
        ...event('nome-b-event', '2025-06-01'),
        classes: [
          { class: 'ALO', date: '2025-06-01' as const, judge: { id: 1, name: 'Matti Meikäläinen' } },
          { class: 'AVO', date: '2025-06-01' as const, judge: { id: 1, name: 'Matti Meikäläinen' } },
        ],
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
      }
      const other: EventStatsEvent = {
        ...event('other-event', '2025-07-01'),
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
        organizer: nomeB.organizer,
      }

      const { records } = buildStatsRecords(
        [],
        new Map([
          [nomeB.id, nomeB],
          [other.id, other],
        ]),
        '2025-01-01T00:00:00.000Z'
      )

      expect(records.filter((record) => record.PK === 'JUDGE#2025')).toEqual([
        {
          held: 2,
          judgeId: '1',
          name: 'Matti Meikäläinen',
          organizerId: 'organizer-nome-b-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-nome-b-event#1',
          upcoming: 0,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    })

    it('keys a judge without an id by name', () => {
      const nomeB: EventStatsEvent = {
        ...event('nome-b-event', '2025-06-01'),
        judges: [{ name: 'Foreign Judge' }],
      }

      const { records } = buildStatsRecords([], new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK === 'JUDGE#2025')).toEqual([
        {
          held: 1,
          judgeId: 'Foreign Judge',
          name: 'Foreign Judge',
          organizerId: 'organizer-nome-b-event',
          PK: 'JUDGE#2025',
          SK: 'organizer-nome-b-event#Foreign Judge',
          upcoming: 0,
          updatedAt: '2025-01-01T00:00:00.000Z',
        },
      ])
    })

    it('excludes draft, tentative and cancelled events, same as capacity', () => {
      const draft: EventStatsEvent = {
        ...event('draft-event', '2025-08-01'),
        judges: [{ id: 1, name: 'Matti Meikäläinen' }],
        state: 'draft',
      }

      const { records } = buildStatsRecords([], new Map([[draft.id, draft]]), '2025-01-01T00:00:00.000Z')

      expect(records.filter((record) => record.PK === 'JUDGE#2025')).toHaveLength(0)
    })

    it('is classified as its own partition', () => {
      expect(getStatsRecordPartition({ PK: 'JUDGE#2025', SK: '1' })).toBe('judges')
    })
  })

  it('skips registrations whose events are missing or have invalid start dates', async () => {
    const invalidEvent = event('invalid-event', legacyDayValue('not-a-date'))
    mockReadEventsForStats.mockResolvedValueOnce([invalidEvent])
    mockReadRegistrationsForStats.mockResolvedValueOnce([
      registration('missing-registration', 'missing-event'),
      registration('invalid-registration', invalidEvent.id),
    ])
    mockReadAllStatKeys.mockResolvedValueOnce([])

    await handler()

    expect(mockDeleteStatRecords).not.toHaveBeenCalled()
    expect(mockWriteStatRecords).not.toHaveBeenCalled()
    expect(loggedLines(mockLog)).toContainEqual(
      expect.objectContaining({
        message: 'stats regeneration completed',
        records: 0,
        skipped: 2,
        unattributedCapacity: 0,
        unclassifiedStats: 0,
      })
    )
  })

  it('reports stats records that cannot be assigned to a year', async () => {
    mockReadEventsForStats.mockResolvedValueOnce([])
    mockReadRegistrationsForStats.mockResolvedValueOnce([])
    mockReadAllStatKeys.mockResolvedValueOnce([{ PK: 'NEW_STAT_FAMILY#2025', SK: 'id' }])

    await handler()

    expect(mockDeleteStatRecords).not.toHaveBeenCalled()
    expect(loggedLines(mockLog)).toContainEqual(
      expect.objectContaining({
        message: 'stats regeneration completed',
        records: 0,
        skipped: 0,
        unattributedCapacity: 0,
        unclassifiedStats: 1,
      })
    )
  })

  describe('partitions', () => {
    it.each([
      [{ PK: 'ORG#organizer-1', SK: '2025-06-01#event' }, 'organizer'],
      [{ PK: 'CAPACITY#NOME-B', SK: '2025-06#ALO' }, 'capacity'],
      [{ PK: 'JUDGE#2025', SK: '1' }, 'judges'],
      [{ PK: 'STAT#2025#dog', SK: 'FI12345' }, 'participation'],
      [{ PK: 'TOTALS#2025', SK: 'dog' }, 'participation'],
      [{ PK: 'BUCKETS#2025#dog#handler', SK: '1' }, 'participation'],
      [{ PK: 'BUCKETS#2025#dogsPerHandler', SK: '1' }, 'participation'],
      [{ PK: 'YEARS', SK: '2025' }, 'participation'],
      [{ PK: 'NEW_STAT_FAMILY#2025', SK: 'id' }, undefined],
    ])('assigns %o to the %s partition', (key, expected) => {
      expect(getStatsRecordPartition(key)).toBe(expected)
    })

    it('rebuilds every partition', () => {
      const nomeB: EventStatsEvent = {
        classes: [{ class: 'ALO', date: '2025-06-01' as const, places: 10 }],
        endDate: '2025-06-01' as const,
        eventType: 'NOME-B',
        id: 'full-event',
        organizer: { id: 'organizer-1' },
        places: 0,
        startDate: '2025-06-01' as const,
        state: 'confirmed',
      }
      const registrations = [
        registration('starter', nomeB.id, { class: 'ALO', eventType: 'NOME-B', group: { key: 'ALO-ap' } }),
      ]

      const { records } = buildStatsRecords(registrations, new Map([[nomeB.id, nomeB]]), '2025-01-01T00:00:00.000Z')

      expect(records.some((record) => record.PK.startsWith('ORG#'))).toBe(true)
      expect(records.some((record) => record.PK.startsWith('CAPACITY#'))).toBe(true)
      expect(records.some((record) => record.PK.startsWith('TOTALS#'))).toBe(true)
    })
  })

  it('fails instead of reporting success when cleanup fails', async () => {
    mockReadEventsForStats.mockResolvedValueOnce([])
    mockReadRegistrationsForStats.mockResolvedValueOnce([])
    mockReadAllStatKeys.mockResolvedValueOnce([{ PK: 'TOTALS#2025', SK: 'dog' }])
    mockDeleteStatRecords.mockRejectedValueOnce(
      new Error('DynamoDB: 1 items of a batch write to event-stats-table were left unprocessed after 5 attempts')
    )

    await expect(handler()).rejects.toThrow('were left unprocessed after 5 attempts')
    expect(mockWriteStatRecords).not.toHaveBeenCalled()
  })

  describe('regenerating year by year', () => {
    const event2025 = event('event-2025', '2025-05-01')
    const event2026 = event('event-2026', '2026-05-01', 'other')
    const stale2025 = { PK: 'TOTALS#2025', SK: 'gone' }
    const stale2026 = { PK: 'TOTALS#2026', SK: 'gone' }
    const yearOf = (rows: { PK: string; SK: string }[]) => getEventStatsRecordYear(rows[0])

    beforeEach(() => {
      mockReadEventsForStats.mockResolvedValueOnce([event2025, event2026])
      mockReadRegistrationsForStats.mockResolvedValueOnce([
        registration('registration-2025', event2025.id),
        registration('registration-2026', event2026.id),
      ])
      mockReadAllStatKeys.mockResolvedValueOnce([stale2025, stale2026])
    })

    it("writes a year's rows before deleting its stale keys, and finishes a year before the next", async () => {
      const steps: string[] = []
      mockWriteStatRecords.mockImplementation(async (rows) => {
        steps.push(`write ${yearOf(rows)}`)
      })
      mockDeleteStatRecords.mockImplementation(async (keys) => {
        steps.push(`delete ${yearOf(keys)}`)
      })

      await handler()

      expect(steps).toEqual(['write 2025', 'delete 2025', 'write 2026', 'delete 2026'])
    })

    it('leaves the later years alone when a year fails', async () => {
      mockWriteStatRecords.mockRejectedValueOnce(new Error('throttled'))

      await expect(handler()).rejects.toThrow('throttled')

      expect(mockWriteStatRecords).toHaveBeenCalledTimes(1)
      expect(mockWriteStatRecords).not.toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ PK: 'YEARS', SK: '2026' })])
      )
      expect(mockDeleteStatRecords).not.toHaveBeenCalled()
    })
  })

  describe('event totals', () => {
    it('counts committed official events with no registrations, so averages divide by events held', () => {
      const withRegistrations = event('event-with-registrations', '2025-05-01')
      const empty = event('event-empty', '2025-06-01')
      const cancelled: EventStatsEvent = { ...event('event-cancelled', '2025-07-01'), state: 'cancelled' }
      const unofficial = event('event-unofficial', '2025-08-01', 'other')
      const eventsById = new Map(
        [withRegistrations, empty, cancelled, unofficial].map((testEvent) => [testEvent.id, testEvent])
      )

      const { records } = buildStatsRecords([registration('one', withRegistrations.id)], eventsById, 'now')

      // The registration-less event counts toward the total; cancelled and unofficial do not. The
      // total is the only trace of it: per-event rows are counted, not stored.
      expect(records).toContainEqual({ count: 2, PK: 'TOTALS#2025', SK: 'event' })
      expect(records.some((record) => record.PK === 'STAT#2025#event')).toBe(false)
    })
  })

  describe('events that have not ended by the rebuild', () => {
    // Before the draw every entry sits in the reserve group, so an event still ahead would read
    // as all reserve; its places alone would read as an empty event, and its cancellations alone
    // as a 100 % cancellation rate. Nothing of it is in capacity or the club breakdown until the
    // event day is over.
    const now = new Date('2025-05-15T12:00:00.000Z')
    const upcoming: EventStatsEvent = {
      classes: [{ class: 'ALO', date: '2025-06-01' as const, places: 10 }],
      endDate: '2025-06-01' as const,
      eventType: 'NOME-B',
      id: 'upcoming',
      organizer: { id: 'organizer-1' },
      places: 10,
      startDate: '2025-06-01' as const,
      state: 'confirmed',
    }
    const done: EventStatsEvent = {
      ...upcoming,
      classes: [{ class: 'ALO', date: '2025-05-01' as const, places: 10 }],
      endDate: '2025-05-01' as const,
      id: 'done',
      startDate: '2025-05-01' as const,
    }
    const entries = (eventId: string) => [
      registration(`${eventId}-starter`, eventId, {
        class: 'ALO',
        dog: { breedCode: '111', regNo: `${eventId}-1` },
        eventType: 'NOME-B',
        group: { key: 'ALO-ap' },
        handler: { email: 'a@example.com' },
      }),
      registration(`${eventId}-reserve`, eventId, {
        class: 'ALO',
        dog: { breedCode: '111', regNo: `${eventId}-2` },
        eventType: 'NOME-B',
        group: { key: 'reserve' },
        handler: { email: 'b@example.com' },
      }),
      registration(`${eventId}-cancelled`, eventId, {
        cancelled: true,
        class: 'ALO',
        dog: { breedCode: '111', regNo: `${eventId}-3` },
        eventType: 'NOME-B',
        group: { key: 'cancelled' },
        handler: { email: 'c@example.com' },
      }),
    ]
    const buildAll = (at: Date, events = [upcoming, done]) =>
      buildStatsRecords(
        events.flatMap((testEvent) => entries(testEvent.id)),
        new Map(events.map((testEvent) => [testEvent.id, testEvent])),
        at.toISOString(),
        at
      )
    const build = (at: Date, events = [upcoming, done]) => buildAll(at, events).records

    it('leaves them out of capacity altogether: no places, event count or cancellations', () => {
      const { records, unattributedCapacityCount } = buildAll(now)

      expect(records.filter((record) => record.PK === 'CAPACITY#NOME-B').map((record) => record.SK)).toEqual([
        '2025-05#ALO#organizer-1',
      ])
      // Their entries are left out on purpose, not because they failed to find a class.
      expect(unattributedCapacityCount).toBe(0)
      expect(records).toContainEqual(
        expect.objectContaining({
          cancelledRegistrations: 1,
          eventCount: 1,
          PK: 'CAPACITY#NOME-B',
          places: 10,
          reserve: 1,
          SK: '2025-05#ALO#organizer-1',
          starters: 1,
        })
      )
    })

    it('leaves their entries out of the breed start rate', () => {
      expect(build(now)).toContainEqual(
        expect.objectContaining({ PK: 'STAT#2025#breedStart', reserve: 1, SK: '111', starters: 1 })
      )
    })

    it('leaves the event, its places and its entries out of the club breakdown', () => {
      expect(build(now)).toContainEqual(
        expect.objectContaining({
          cancelledRegistrations: 1,
          eventCount: 1,
          handlerCount: 1,
          PK: 'BREAKDOWN#2025',
          places: 10,
          reserve: 1,
          SK: 'organizer-1#NOME-B',
          starters: 1,
        })
      )
    })

    it('goes by the event end date against the rebuild time, so the same event counts once it has run', () => {
      const records = build(new Date('2025-07-01T00:00:00.000Z'), [upcoming])

      expect(records).toContainEqual(
        expect.objectContaining({
          cancelledRegistrations: 1,
          eventCount: 1,
          PK: 'CAPACITY#NOME-B',
          places: 10,
          reserve: 1,
          SK: '2025-06#ALO#organizer-1',
          starters: 1,
        })
      )
      expect(records).toContainEqual(
        expect.objectContaining({
          eventCount: 1,
          PK: 'BREAKDOWN#2025',
          places: 10,
          SK: 'organizer-1#NOME-B',
          starters: 1,
        })
      )
      expect(records).toContainEqual(
        expect.objectContaining({ PK: 'STAT#2025#breedStart', reserve: 1, SK: '111', starters: 1 })
      )
    })
  })

  describe('retention', () => {
    const pair = (regNo: string, email: string) => ({ dog: { regNo }, handler: { email } })
    const build = (years: { year: number; pairs: { dog: { regNo: string }; handler: { email: string } }[] }[]) => {
      const events = years.map(({ year }) => event(`e${year}`, toDayKey(year, 5, 1)))
      const registrations = years.flatMap(({ year, pairs }) =>
        pairs.map((p, i) => start(`r${year}-${i}`, `e${year}`, p))
      )
      const { records } = buildStatsRecords(registrations, new Map(events.map((e) => [e.id, e])), 'now')
      return records.filter((r) => r.PK.startsWith('RETENTION#'))
    }

    it('splits a year into pairs that competed the year before and pairs that did not', () => {
      const records = build([
        { pairs: [pair('FI1', 'a@example.com'), pair('FI2', 'b@example.com')], year: 2024 },
        // FI1/a returns; FI2 comes back with a different handler, so it is a different pair.
        {
          pairs: [pair('FI1', 'a@example.com'), pair('FI2', 'c@example.com'), pair('FI3', 'd@example.com')],
          year: 2025,
        },
      ])

      expect(records).toEqual(
        expect.arrayContaining([
          { count: 2, PK: 'RETENTION#2025', SK: 'new' },
          { count: 1, PK: 'RETENTION#2025', SK: 'returning' },
        ])
      )
    })

    it('writes nothing for the earliest year, which has nothing to compare against', () => {
      // Otherwise every pair would count as new and the chart would show a spike that is only
      // an artefact of where the data begins.
      const records = build([{ pairs: [pair('FI1', 'a@example.com')], year: 2024 }])

      expect(records).toEqual([])
    })

    it('writes nothing for a year whose predecessor had no events at all', () => {
      const records = build([
        { pairs: [pair('FI1', 'a@example.com')], year: 2023 },
        { pairs: [pair('FI1', 'a@example.com')], year: 2025 },
      ])

      expect(records.filter((r) => r.PK === 'RETENTION#2025')).toEqual([])
    })

    it('writes nothing for a year whose predecessor had events but no registration data', () => {
      // Event seeding creates the predecessor's yearlyStats entry with an empty pair set;
      // retention against it would be the same misleading "everyone is new" as the earliest year.
      const records = build([
        { pairs: [], year: 2024 },
        { pairs: [pair('FI1', 'a@example.com')], year: 2025 },
      ])

      expect(records.filter((r) => r.PK === 'RETENTION#2025')).toEqual([])
    })

    it('is classified as a participation record so the rebuild owns and re-creates it', () => {
      expect(getStatsRecordPartition({ PK: 'RETENTION#2025', SK: 'new' })).toBe('participation')
      expect(getEventStatsRecordYear({ PK: 'RETENTION#2025', SK: 'new' })).toBe(2025)
    })
  })
})
