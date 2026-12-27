import type { GenericSchema } from 'valibot'
import { describe, expect, it } from 'vitest'
import * as eventFixtures from '../../__mockData__/events'
import * as registrationFixtures from '../../__mockData__/registrations'
import { summarizeFieldErrors, validate } from './common'
import { eventBodySchema } from './event'
import { paymentCreateSchema, refundCreateSchema, settlementReportSchema } from './payment'
import { registrationBodySchema } from './registration'
import { putUserSchema, setRoleSchema } from './user'

/** As the value reaches a lambda: dates are strings and nothing carries a class. */
const overTheWire = (value: unknown) => JSON.parse(JSON.stringify(value))

const errorsOf = (schema: GenericSchema, input: unknown) => {
  const result = validate(schema, overTheWire(input))
  return 'errors' in result ? result.errors : []
}

/** Every exported fixture, arrays spread into their items, named so a failure says which one. */
const fixtures = (module: Record<string, unknown>): [string, unknown][] =>
  Object.entries(module).flatMap(([name, value]): [string, unknown][] =>
    Array.isArray(value) ? value.map((item, index) => [`${name}[${index}]`, item]) : [[name, value]]
  )

describe('validate', () => {
  it('names the failing field by its path through the body', () => {
    expect(errorsOf(registrationBodySchema, { dates: [{ time: 'yö' }], dog: { regNo: 42 } })).toEqual([
      { field: 'dates.0.time', message: 'must be one of: ap, ip, kp' },
      { field: 'dog.regNo', message: 'must be a string' },
    ])
  })

  it('reports a body that is not an object at all without a field', () => {
    expect(errorsOf(registrationBodySchema, 'not a registration')).toEqual([
      { field: '', message: 'must be an object' },
    ])
  })

  it('keeps the fields it was not asked about', () => {
    const result = validate(registrationBodySchema, { id: 'reg1', somethingNewer: { deep: true } })

    expect('data' in result && result.data).toEqual({ id: 'reg1', somethingNewer: { deep: true } })
  })

  it('accepts a null where a client clears a value', () => {
    expect(errorsOf(registrationBodySchema, { class: null, handler: null })).toEqual([])
  })
})

describe('summarizeFieldErrors', () => {
  it('reads as the sentence the API has always sent', () => {
    expect(summarizeFieldErrors([{ field: 'classes', message: 'must be an array' }])).toEqual(
      'classes must be an array'
    )
  })

  it('drops the empty path of a whole-body issue', () => {
    expect(summarizeFieldErrors([{ field: '', message: 'must be an object' }])).toEqual('must be an object')
  })
})

describe('registrationBodySchema', () => {
  it.each(fixtures(registrationFixtures))('accepts the %s fixture', (_name, fixture) => {
    expect(errorsOf(registrationBodySchema, fixture)).toEqual([])
  })

  it.each([
    ['dates', { dates: { 0: { date: '2026-05-16' } } }],
    ['dog.results', { dog: { results: {} } }],
    ['optionalCosts', { optionalCosts: {} }],
    ['owners', { owners: {} }],
    ['qualifyingResults', { qualifyingResults: {} }],
    ['results', { results: {} }],
  ])('rejects %s when it is an object instead of an array', (field, body) => {
    expect(errorsOf(registrationBodySchema, body)).toEqual([{ field, message: 'must be an array' }])
  })

  // KOE-674: an own class is a class too; whether the event runs it is the handler's (`assertEntryClass`).
  it('takes any class key, and refuses a class that is not text', () => {
    expect(errorsOf(registrationBodySchema, { class: 'DERBY' })).toEqual([])
    expect(errorsOf(registrationBodySchema, { class: 1 })).toEqual([{ field: 'class', message: 'must be a string' }])
  })
})

describe('eventBodySchema', () => {
  it.each(fixtures(eventFixtures))('accepts the %s fixture', (_name, fixture) => {
    expect(errorsOf(eventBodySchema, fixture)).toEqual([])
  })

  it.each(['classes', 'judges'])('rejects %s when it is an object instead of an array', (field) => {
    // DynamoDB marshalling produces this shape from a sparse array.
    expect(errorsOf(eventBodySchema, { [field]: { 0: { name: 'Invalid sparse array' } } })).toEqual([
      { field, message: 'must be an array' },
    ])
  })

  // KOE-1587: every day field of an event is held to day keys, the ones `rekeyEventDays` walks.
  const eventWithDay = (day: string) => ({
    classes: [{ class: 'ALO', date: day }],
    dates: [{ date: day, time: 'ap' }],
    endDate: day,
    entryEndDate: day,
    entryOrigEndDate: day,
    entryStartDate: day,
    kcEvent: { endDate: day, startDate: day },
    qualificationStartDate: day,
    resultsPublished: { ALO: [day], AVO: true, VOI: null },
    startDate: day,
    startNumbersPublished: [day],
    stations: [{ date: day, id: 'post-1' }],
  })

  it('takes day keys, a published half day and removed fields', () => {
    expect(errorsOf(eventBodySchema, eventWithDay('2026-06-01'))).toEqual([])
    expect(errorsOf(eventBodySchema, { startNumbersPublished: ['2026-06-01/ap', '2026-06-02/ip'] })).toEqual([])
    expect(errorsOf(eventBodySchema, { entryEndDate: null, resultsPublished: false, stations: null })).toEqual([])
  })

  it.each(['2026-05-31T21:00:00.000Z', '0001-01-01T00:00:00', '1.6.2026', '0023-02-19'])(
    'refuses %s in every day field, naming it',
    (value) => {
      const errors = errorsOf(eventBodySchema, eventWithDay(value))

      expect(errors.map(({ field }) => field).sort((a, b) => a.localeCompare(b))).toEqual([
        'classes.0.date',
        'dates.0.date',
        'endDate',
        'entryEndDate',
        'entryOrigEndDate',
        'entryStartDate',
        'kcEvent.endDate',
        'kcEvent.startDate',
        'qualificationStartDate',
        'resultsPublished.ALO.0',
        'startDate',
        'startNumbersPublished.0',
        'stations.0.date',
      ])
      expect(new Set(errors.map(({ message }) => message))).toEqual(new Set(['must be a day as yyyy-MM-dd']))
    }
  )

  it('accepts a cost given either as a number or as a segmented cost object', () => {
    expect(errorsOf(eventBodySchema, { cost: 30, costMember: { normal: 25 } })).toEqual([])
  })
})

describe('paymentCreateSchema', () => {
  it('accepts the two ids it needs', () => {
    expect(errorsOf(paymentCreateSchema, { eventId: 'event1', registrationId: 'reg1' })).toEqual([])
  })

  it.each([{}, { eventId: '', registrationId: '' }, { eventId: 'event1' }, { registrationId: 'reg1' }])(
    'rejects %p, naming every id that is missing or empty',
    (body) => {
      const errors = errorsOf(paymentCreateSchema, body)

      expect(errors.length).toBeGreaterThan(0)
      expect(errors.every(({ message }) => message === 'is required')).toBe(true)
    }
  )
})

describe('refundCreateSchema', () => {
  it('accepts whole cents, and a handling cost above the refund', () => {
    expect(errorsOf(refundCreateSchema, { amount: 300, handlingCost: 500, transactionId: 'tx' })).toEqual([])
  })

  it('takes a missing handling cost', () => {
    expect(errorsOf(refundCreateSchema, { amount: 1, transactionId: 'tx' })).toEqual([])
  })

  it.each([
    [{ amount: 0, transactionId: 'tx' }, 'amount', 'must be at least 1'],
    [{ amount: 1.5, transactionId: 'tx' }, 'amount', 'must be a whole number of cents'],
    [{ amount: null, transactionId: 'tx' }, 'amount', 'must be a number'],
    [{ amount: 1, handlingCost: -1, transactionId: 'tx' }, 'handlingCost', 'must be at least 0'],
    [{ amount: 1, handlingCost: 0.5, transactionId: 'tx' }, 'handlingCost', 'must be a whole number of cents'],
    [{ amount: 1, handlingCost: null, transactionId: 'tx' }, 'handlingCost', 'must be a number'],
    [{ amount: 1, transactionId: '' }, 'transactionId', 'is required'],
    [{ amount: 1 }, 'transactionId', 'is required'],
  ])('rejects %j', (body, field, message) => {
    expect(errorsOf(refundCreateSchema, body)).toEqual([{ field, message }])
  })
})

describe('settlementReportSchema', () => {
  it.each(['organizerId', 'settlementId'])('requires %s', (field) => {
    const body = { organizerId: 'club-1', settlementId: '678' }

    expect(errorsOf(settlementReportSchema, body)).toEqual([])
    expect(errorsOf(settlementReportSchema, { ...body, [field]: '' })).toEqual([{ field, message: 'is required' }])
  })

  it('takes only a boolean for asking again', () => {
    const body = { organizerId: 'club-1', settlementId: '678' }

    expect(errorsOf(settlementReportSchema, { ...body, again: true })).toEqual([])
    expect(errorsOf(settlementReportSchema, { ...body, again: 'false' })).toEqual([
      { field: 'again', message: 'must be a boolean' },
    ])
  })
})

describe('setRoleSchema', () => {
  it.each(['admin', 'secretary', 'none'])('accepts the role %s', (role) => {
    expect(errorsOf(setRoleSchema, { orgId: 'org1', role, userId: 'user1' })).toEqual([])
  })

  it.each([['superuser'], ['Admin'], [''], [1], [null], [{}]])('rejects the role %j', (role) => {
    expect(errorsOf(setRoleSchema, { orgId: 'org1', role, userId: 'user1' })).toEqual([
      { field: 'role', message: 'must be one of: admin, secretary, none' },
    ])
  })

  it.each([
    ['orgId', { orgId: 5, role: 'admin', userId: 'user1' }],
    ['userId', { orgId: 'org1', role: 'admin', userId: {} }],
  ])('rejects the %s of %j', (field, body) => {
    expect(errorsOf(setRoleSchema, body)).toEqual([{ field, message: 'must be a string' }])
  })
})

describe('putUserSchema', () => {
  it.each([[undefined], [null], [{}], [{ org1: 'admin', org2: 'secretary', org3: 'none', org4: null }]])(
    'accepts the roles %j in a whole user',
    (roles) => {
      expect(errorsOf(putUserSchema, { admin: true, email: 'user@example.com', id: '', name: 'User', roles })).toEqual(
        []
      )
    }
  )

  it('rejects an email that is not a string', () => {
    expect(errorsOf(putUserSchema, { email: 1 })).toEqual([{ field: 'email', message: 'must be a string' }])
  })

  it('names the organization whose role it rejects', () => {
    expect(errorsOf(putUserSchema, { email: 'user@example.com', roles: { org1: 'admin', org2: 'superuser' } })).toEqual(
      [{ field: 'roles.org2', message: 'must be one of: admin, secretary, none' }]
    )
  })

  it.each([['admin'], [['admin']], [[]], [1]])('rejects the roles %j, which are not an object', (roles) => {
    expect(errorsOf(putUserSchema, { email: 'user@example.com', roles })).toEqual([
      { field: 'roles', message: 'must be an object' },
    ])
  })
})
