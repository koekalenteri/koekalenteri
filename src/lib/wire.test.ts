import type { JsonAuditRecord, JsonDogEvent, JsonRegistration, JsonUser, KcState, Patch, User } from '../types'
import { eventWithStaticDates } from '../__mockData__/events'
import { registrationWithStaticDates } from '../__mockData__/registrations'
import { legacyDayValue } from '../test-utils/finnishDays'
import { describeInTimeZone } from '../test-utils/timeZone'
import { TIME_ZONE } from './day'
import { validate } from './schema/common'
import { eventBodySchema } from './schema/event'
import { holdsOnlyDayKeys } from './storedDays'
import {
  arrayOf,
  converter,
  recordOf,
  timestamp,
  toAuditRecord,
  toCollection,
  toDog,
  toDogEvent,
  toPublicRegistration,
  toRegistration,
  toStoredDog,
  toStoredDogEvent,
  toStoredManualTestResult,
  toStoredRegistration,
  toUser,
} from './wire'

const dbRecordRules = { createdAt: timestamp, deletedAt: timestamp, modifiedAt: timestamp, updatedAt: timestamp }

/** The row's stamps as the API writes them; the names the model expects as `Date`s. */
const stamps = {
  createdAt: '2026-01-02T10:00:00.000Z',
  createdBy: 'seed',
  modifiedAt: '2026-01-03T10:00:00.000Z',
  modifiedBy: 'seed',
}

/** Rows as the wire and the browser's storage hold them. */
const storedEvent: JsonDogEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
const storedRegistration: JsonRegistration = JSON.parse(JSON.stringify(registrationWithStaticDates))

describe('wire', () => {
  describe('converter', () => {
    it('makes a Date of every named field, and leaves a text that looks like a date alone', () => {
      const registration = toRegistration({
        ...stamps,
        agreeToTerms: true,
        breeder: { name: 'b' },
        cancelReason: '2024-05-01',
        dates: [{ date: '2026-05-02', time: 'ap' }],
        dog: { dob: '2020-02-03', regNo: 'FI1/20', results: [] },
        eventId: 'e1',
        eventType: 'NOME-B',
        id: 'r1',
        language: 'fi',
        lastEmail: { context: '', sentAt: '2026-05-02T08:00:00.000Z', template: 'registration' },
        notes: '2026-05-01T08:00:00.000Z',
        paidAt: '2026-05-03T08:00:00.000Z',
        qualifyingResults: [],
        reserve: '',
      } satisfies JsonRegistration)

      expect(registration.createdAt).toEqual(new Date('2026-01-02T10:00:00.000Z'))
      expect(registration.paidAt).toEqual(new Date('2026-05-03T08:00:00.000Z'))
      // A day key stays the key it is in the model (KOE-1547).
      expect(registration.dates[0].date).toBe('2026-05-02')
      expect(registration.dog.dob).toBe('2020-02-03')
      expect(registration.lastEmail).toEqual({
        context: '',
        sentAt: new Date('2026-05-02T08:00:00.000Z'),
        template: 'registration',
      })
      expect(registration.cancelReason).toBe('2024-05-01')
      expect(registration.notes).toBe('2026-05-01T08:00:00.000Z')
    })

    it('converts only the fields present: an absent or explicitly undefined field stays absent', () => {
      const patch = toUser({ id: 'u1', lastSeen: undefined, name: 'Name' })

      expect(patch).toEqual({ id: 'u1', lastSeen: undefined, name: 'Name' })
      expect('deletedAt' in patch).toBe(false)
    })

    it('keeps a null, which a patch deletes a field with', () => {
      const patch = toRegistration({ group: null, id: 'r1', paidAt: null } satisfies Patch<JsonRegistration>)

      expect(patch).toEqual({ group: null, id: 'r1', paidAt: null })
    })

    it('leaves a null element of a list and a null entry of a map as they are', () => {
      const patch = toDogEvent({
        classes: [{ class: 'ALO', date: '2026-05-02' }, null],
        invitationAttachmentHistory: { key1: { uploadedAt: '2026-05-01T08:00:00.000Z' }, key2: null },
      } satisfies Patch<JsonDogEvent>)

      expect(patch.classes).toEqual([{ class: 'ALO', date: '2026-05-02' }, null])
      expect(patch.invitationAttachmentHistory).toEqual({
        key1: { uploadedAt: new Date('2026-05-01T08:00:00.000Z') },
        key2: null,
      })
    })

    it('does not touch the input', () => {
      const json: JsonUser = { ...stamps, email: 'a@b.c', id: 'u1', lastSeen: '2026-05-01T08:00:00.000Z', name: 'N' }
      const user = toUser(json)

      expect(json.lastSeen).toBe('2026-05-01T08:00:00.000Z')
      expect(user.lastSeen).toEqual(new Date('2026-05-01T08:00:00.000Z'))
    })

    it('keeps a message recorded as text before KOE-1454 as the text it is', () => {
      expect(toRegistration({ id: 'r1', lastEmail: 'Koekutsu 1.1.2026 12:00' })).toEqual({
        id: 'r1',
        lastEmail: 'Koekutsu 1.1.2026 12:00',
      })
    })

    it("reads a start list row's dog dates and placement as day keys", () => {
      const row = toPublicRegistration({
        breeder: 'b',
        dog: { dob: '2020-02-03', regNo: 'FI1/20' },
        group: { date: '2026-09-12', key: '2026-09-12', number: 1 },
        handler: 'h',
        owner: 'o',
      })

      expect(row.dog.dob).toBe('2020-02-03')
      expect(row.group).toEqual({ date: '2026-09-12', key: '2026-09-12', number: 1 })
    })

    // The server sends keys (KOE-1547), and an instant it might still send names no day the browser reads
    // (KOE-1587): it is passed on as it came, or left out where the model holds none.
    for (const zone of [TIME_ZONE, 'America/New_York', 'Asia/Tokyo']) {
      describeInTimeZone(zone, () => {
        it('holds a day key from the server as the key', () => {
          const event = toDogEvent({
            classes: [{ class: 'ALO', date: '2026-05-20' }],
            dates: [{ date: '2026-05-20', time: 'ap' }],
            endDate: '2026-05-21',
            entryEndDate: '2026-05-10',
            startDate: '2026-05-20',
          })
          const registration = toRegistration({
            group: { date: '2026-05-20', key: '2026-05-20-ap', number: 1, time: 'ap' },
          })

          expect(event).toEqual({
            classes: [{ class: 'ALO', date: '2026-05-20' }],
            dates: [{ date: '2026-05-20', time: 'ap' }],
            endDate: '2026-05-21',
            entryEndDate: '2026-05-10',
            startDate: '2026-05-20',
          })
          expect(registration.group?.date).toBe('2026-05-20')
        })

        it('does not read an instant from the server as a day', () => {
          const instant = legacyDayValue('2026-05-19T21:00:00.000Z')

          expect(toDogEvent({ startDate: instant }).startDate).toBe(instant)
          expect(toDog({ dob: instant, regNo: 'FI1/21' }).dob).toBeUndefined()
        })
      })
    }

    it("keeps a Kennelliitto trial's days as their keys", () => {
      const event = toDogEvent({
        kcEvent: { classes: [], endDate: '2026-06-02', eventType: 'NOU', startDate: '2026-06-01' },
      })

      expect(event.kcEvent).toEqual({
        classes: [],
        endDate: '2026-06-02',
        eventType: 'NOU',
        startDate: '2026-06-01',
      })
    })

    // The migration removes a Kennelliitto trial's end that was its empty date (KOE-1547).
    it('leaves a Kennelliitto trial without an end without one', () => {
      const event = toDogEvent({ kcEvent: { classes: [], eventType: 'NOU', startDate: '2026-06-01' } })

      expect(event.kcEvent).toEqual({ classes: [], eventType: 'NOU', startDate: '2026-06-01' })
      expect(event.kcEvent && 'endDate' in event.kcEvent).toBe(false)
    })

    it("makes an event's Kennelliitto state a Date", () => {
      const event = toDogEvent({ kcState: { code: 1253, name: 'Luovutettu', readAt: '2026-09-13T08:00:00.000Z' } })
      expect(event.kcState).toEqual({ code: 1253, name: 'Luovutettu', readAt: new Date('2026-09-13T08:00:00.000Z') })
    })

    it('reads a day key list as the strings they are', () => {
      const event = toDogEvent({ startNumbersPublished: { ALO: ['2026-05-01', '2026-05-02/ap'] } })

      expect(event.startNumbersPublished).toEqual({ ALO: ['2026-05-01', '2026-05-02/ap'] })
    })

    it('leaves the parameters of an audit row as written: a day key is a string, the stamp a Date', () => {
      const record = toAuditRecord({
        auditKey: 'event:e1',
        changes: [{ field: 'startDate', next: { text: '2026-05-01T21:00:00.000Z' }, previous: { state: 'empty' } }],
        messageKey: 'audit.messages.groupChanged',
        messageParams: { toDate: '2026-05-01', toNumber: 1 },
        timestamp: '2026-05-01T08:00:00.000Z',
        user: 'u',
      } satisfies JsonAuditRecord)

      expect(record.timestamp).toEqual(new Date('2026-05-01T08:00:00.000Z'))
      expect(record.messageParams).toEqual({ toDate: '2026-05-01', toNumber: 1 })
      expect(record.changes?.[0].next.text).toBe('2026-05-01T21:00:00.000Z')
    })
  })

  describe('rules', () => {
    it('timestamp makes a Date of an ISO string', () => {
      expect(timestamp('2026-05-01T08:00:00.000Z')).toEqual(new Date('2026-05-01T08:00:00.000Z'))
    })

    // A dog's dates are days (KOE-1548), which the server sends as keys. What this browser stored may
    // hold an instant, which is read as the day its picker showed.
    const result = (date: string) => ({
      class: 'ALO',
      date: legacyDayValue(date),
      judge: 'j',
      location: 'l',
      result: 'ALO1',
      type: 'NOME-B',
    })

    for (const zone of [TIME_ZONE, 'America/New_York', 'Asia/Tokyo']) {
      describeInTimeZone(zone, () => {
        it.each([
          ['a day key as the day', '2021-01-01', '2021-01-01'],
          ["Kennelliitto's stamp as no day", '2021-01-01T00:00:00', undefined],
          ['an instant as no day', '2020-12-31T22:00:00.000Z', undefined],
          ['an empty date as no day', '', undefined],
        ])("reads a dog's dates from the server, %s", (_name, value, expected) => {
          const dog = toDog({ dob: legacyDayValue(value), regNo: 'FI1/21', results: [result(value)] })
          const registration = toRegistration({
            ...stamps,
            dog: { dob: legacyDayValue(value), regNo: 'FI1/21', results: [result(value)] },
            qualifyingResults: [{ ...result(value), official: true }],
            results: [{ ...result(value), id: 'm1' }],
          })

          expect([dog.dob, registration.dog?.dob]).toEqual([expected, expected])
          expect(dog.results[0].date).toBe(expected)
          expect(registration.dog?.results[0].date).toBe(expected)
          expect(registration.qualifyingResults?.[0].date).toBe(expected)
          expect(registration.results?.[0].date).toBe(expected)
        })

        // An event's or an entry's day was stored as a moment of it, some an hour off (KOE-1547).
        it("puts every day of an event draft this browser stored into its key, and leaves the draft's own copy", () => {
          const midnight = legacyDayValue('2026-11-06T22:00:00.000Z') // 7.11. 00:00 in Finland
          const hourOff = legacyDayValue('2026-11-06T21:00:00.000Z') // 6.11. 23:00, stored for 7.11.
          const stored: JsonDogEvent = {
            ...storedEvent,
            ...stamps,
            classes: [{ class: 'ALO', date: hourOff }],
            dates: [{ date: midnight, time: 'ap' }],
            endDate: legacyDayValue('2026-11-08T21:59:59.999Z'),
            entryEndDate: legacyDayValue('2026-09-27T21:59:59.999Z'),
            entryStartDate: legacyDayValue('2026-08-31T21:00:00.000Z'),
            kcEvent: { classes: [], eventType: 'NOU', startDate: midnight },
            startDate: hourOff,
          }

          const draft = toStoredDogEvent(stored)

          expect(draft).toMatchObject({
            classes: [{ class: 'ALO', date: '2026-11-07' }],
            dates: [{ date: '2026-11-07', time: 'ap' }],
            endDate: '2026-11-08',
            entryEndDate: '2026-09-27',
            entryStartDate: '2026-09-01',
            kcEvent: { classes: [], eventType: 'NOU', startDate: '2026-11-07' },
            startDate: '2026-11-07',
          })
          expect(draft.createdAt).toEqual(new Date(stamps.createdAt))
          expect(stored.startDate).toBe(hourOff)
        })

        // The save takes keys alone, so a draft from before them has to reach it as keys.
        it('sends a draft stored before the day keys as a save the server accepts', () => {
          const midnight = legacyDayValue('2026-11-06T22:00:00.000Z')
          const localMidnight = new Date(2021, 0, 1).toISOString()
          const event: JsonDogEvent = {
            ...storedEvent,
            classes: [{ class: 'ALO', date: midnight }],
            endDate: legacyDayValue('2026-11-08T21:59:59.999Z'),
            startDate: midnight,
          }
          const registration: JsonRegistration = {
            ...storedRegistration,
            dates: [{ date: midnight, time: 'ap' }],
            dog: { dob: legacyDayValue(localMidnight), regNo: 'FI1/21', results: [result(localMidnight)] },
            group: { date: midnight, key: '2026-11-06-ap', number: 1, time: 'ap' },
            results: [{ ...result(localMidnight), id: 'm1' }],
          }
          expect(validate(eventBodySchema, event)).toHaveProperty('errors')
          expect(holdsOnlyDayKeys(registration)).toBe(false)

          const eventBody = JSON.parse(JSON.stringify(toStoredDogEvent(event)))
          const registrationBody = JSON.parse(JSON.stringify(toStoredRegistration(registration)))

          expect(validate(eventBodySchema, eventBody)).not.toHaveProperty('errors')
          expect(holdsOnlyDayKeys(registrationBody)).toBe(true)
          expect(registrationBody.dates).toEqual([{ date: '2026-11-07', time: 'ap' }])
          expect(registrationBody.group).toEqual({ date: '2026-11-07', key: '2026-11-07-ap', number: 1, time: 'ap' })
        })

        it('reads a draft this browser stored, an instant as the day its picker showed', () => {
          const localMidnight = new Date(2021, 0, 1).toISOString()
          const draft = toStoredRegistration({
            ...storedRegistration,
            dog: { dob: legacyDayValue(localMidnight), regNo: 'FI1/21', results: [result(localMidnight)] },
            qualifyingResults: [{ ...result(localMidnight), official: true }],
            results: [{ ...result(localMidnight), id: 'm1' }],
          })

          expect(draft.dog?.dob).toBe('2021-01-01')
          expect(draft.dog?.results[0].date).toBe('2021-01-01')
          expect(draft.qualifyingResults?.[0].date).toBe('2021-01-01')
          expect(draft.results?.[0].date).toBe('2021-01-01')
          expect(toStoredDog({ dob: legacyDayValue(localMidnight), regNo: 'FI1/21', results: [] }).dob).toBe(
            '2021-01-01'
          )
          expect(toStoredManualTestResult({ ...result(localMidnight), id: 'm1' }).date).toBe('2021-01-01')
        })

        it("reads Kennelliitto's empty date as no day in every form, without throwing", () => {
          for (const empty of ['0001-01-01T00:00:00', '0001-01-01T00:00:00.000Z', '0000-12-31T22:00:00.000Z']) {
            expect(toDog({ dob: legacyDayValue(empty), regNo: 'FI1/21', results: [result(empty)] })).toEqual(
              expect.objectContaining({ dob: undefined, results: [expect.objectContaining({ date: undefined })] })
            )
            expect(toStoredDog({ dob: legacyDayValue(empty), regNo: 'FI1/21', results: [] }).dob).toBeUndefined()
          }
        })
      })
    }

    it('arrayOf and recordOf apply a converter to every element present', () => {
      const toItem = converter<{ at: string }, { at: Date }>()({ at: timestamp })

      expect(arrayOf(toItem)([{ at: '2026-05-01T08:00:00.000Z' }])).toEqual([
        { at: new Date('2026-05-01T08:00:00.000Z') },
      ])
      expect(recordOf(toItem)({ a: { at: '2026-05-01T08:00:00.000Z' } })).toEqual({
        a: { at: new Date('2026-05-01T08:00:00.000Z') },
      })
    })

    it('toCollection converts a full list and an incremental response alike', () => {
      const toItem = converter<{ at: string }, { at: Date }>()({ at: timestamp })
      const item = { at: '2026-05-01T08:00:00.000Z' }
      const converted = { at: new Date('2026-05-01T08:00:00.000Z') }

      expect(toCollection([item], toItem)).toEqual([converted])
      expect(toCollection({ cursor: 1, deletedIds: ['x'], items: [item] }, toItem)).toEqual({
        cursor: 1,
        deletedIds: ['x'],
        items: [converted],
      })
    })
  })

  describe('the compiler checks the field list', () => {
    it('refuses a spec that leaves a Date field out, names a field that holds none, or takes a model for the wire', () => {
      // @ts-expect-error `lastSeen` holds a Date and is not named.
      converter<JsonUser, User>()({
        createdAt: timestamp,
        deletedAt: timestamp,
        modifiedAt: timestamp,
        updatedAt: timestamp,
      })
      // @ts-expect-error `name` holds no Date, and its rule makes one.
      converter<{ name: string }, { name: string }>()({ name: timestamp })
      const same = (date: Date) => date
      const sameUser = (user: Partial<User>) => user
      // @ts-expect-error A full spec cannot make a model its own wire type.
      converter<KcState, KcState>()({ readAt: same })
      // @ts-expect-error A full spec cannot make a wire type that holds Partial<User>.
      converter<{ official: Partial<User> }, { official: Partial<User> }>()({ official: sameUser })
      // @ts-expect-error A key the model does not have is refused even when it is spread in.
      converter<JsonUser, User>()({ ...{ ...dbRecordRules, lastSeen: timestamp, notAKey: timestamp } })

      expect(converter<{ name: string }, { name: string }>()({})({ name: 'n' })).toEqual({ name: 'n' })
    })
  })
})
