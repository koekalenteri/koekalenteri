import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { vi } from 'vitest'
import { loggedLines } from '../test-utils/logs'
import CustomDynamoClient from './CustomDynamoClient'

const people = {
  breeder: { location: 'Kasvattajala', name: 'Kaisa Kasvattaja' },
  handler: { email: 'olli.ohjaaja@example.com', name: 'Olli Ohjaaja', phone: '+358401110001' },
  owner: { email: 'oona.omistaja@example.com', name: 'Oona Omistaja', phone: '+358401110002' },
  payer: { email: 'maija.maksaja@example.com', name: 'Maija Maksaja', phone: '+358401110003' },
}
const texts = { internalNotes: 'Sihteerin oma huomio', notes: 'Vapaa viesti järjestäjälle' }

const key = { eventId: 'event-1', id: 'registration-1' }
const registration = {
  ...key,
  ...texts,
  dog: { breeder: people.breeder, name: 'Koiran Virallinen Nimi', regNo: 'FI10001/20' },
  handler: people.handler,
  owner: people.owner,
  payer: people.payer,
}

/** Every stored value that is a person's own, or text somebody wrote. */
const personal = [...Object.values(people).flatMap((person) => Object.values(person)), ...Object.values(texts)]

const table = 'event-registration-table'
const { email } = people.owner

/**
 * What the client logs of a call, against the real SDK command classes: only the sending is replaced.
 */
describe('CustomDynamoClient log lines', () => {
  const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send')
  const spies = {
    debug: vi.spyOn(console, 'debug'),
    error: vi.spyOn(console, 'error'),
    info: vi.spyOn(console, 'info'),
    warn: vi.spyOn(console, 'warn'),
  }
  const registrations = new CustomDynamoClient(table)
  const suppressions = new CustomDynamoClient('email-suppression-table')

  const lines = () => Object.values(spies).flatMap((spy) => loggedLines(spy))

  beforeEach(() => {
    send.mockReset()
    send.mockImplementation(async () => ({}))
    for (const spy of Object.values(spies)) {
      spy.mockReset()
      spy.mockImplementation(() => undefined)
    }
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  const condition = {
    expression: '#owner.#email = :email',
    names: { '#email': 'email', '#owner': 'owner' },
    values: { ':email': email },
  }
  const calls: [string, unknown, () => Promise<unknown>][] = [
    ['write', PutCommand, () => registrations.write(registration)],
    ['write', PutCommand, () => registrations.write(registration, condition)],
    [
      'update',
      UpdateCommand,
      () =>
        registrations.update(
          key,
          {
            add: { refundAmount: 10 },
            delete: { openPayments: new Set([people.payer.name]) },
            remove: ['cancelReason'],
            set: {
              ...texts,
              'dog.breeder': people.breeder,
              handler: people.handler,
              'owner.phone': people.owner.phone,
            },
          },
          'ALL_NEW',
          condition
        ),
    ],
    [
      'documentTransaction',
      TransactWriteCommand,
      () =>
        registrations.documentTransaction([
          { Put: { ConditionExpression: 'attribute_not_exists(id)', Item: registration, TableName: table } },
          {
            Update: {
              ExpressionAttributeNames: { '#payer': 'payer' },
              ExpressionAttributeValues: { ':notes': texts.notes, ':payer': people.payer },
              Key: key,
              TableName: table,
              UpdateExpression: 'SET #payer = :payer, notes = :notes',
            },
          },
          { Delete: { Key: { email }, TableName: 'email-suppression-table' } },
          {
            ConditionCheck: {
              ConditionExpression: 'notes = :notes',
              ExpressionAttributeValues: { ':notes': texts.notes },
              Key: key,
              TableName: table,
            },
          },
        ]),
    ],
    ['batchWrite', BatchWriteCommand, () => registrations.batchWrite([registration])],
    ['batchDelete', BatchWriteCommand, () => suppressions.batchDelete([{ email }])],
    ['delete', DeleteCommand, () => suppressions.delete({ email })],
    ['read', GetCommand, () => suppressions.read({ email })],
    ['batchGet', BatchGetCommand, () => registrations.batchGet([{ email }])],
    [
      'query',
      QueryCommand,
      () => registrations.query({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } }),
    ],
    [
      'count',
      QueryCommand,
      () => registrations.count({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } }),
    ],
    [
      'readAll',
      ScanCommand,
      () => registrations.readAll({ filter: 'notes = :notes', values: { ':notes': texts.notes } }),
    ],
  ]

  const expectNoPersonalData = () => {
    const output = JSON.stringify(lines())
    for (const value of personal) expect(output).not.toContain(value)
    // The logger's own mask would hide an address that reached a line.
    expect(output).not.toContain('[email]')
  }

  it.each(calls)('%s (%#) writes no log line when it succeeds', async (_method, Command, call) => {
    await call()

    expect(send).toHaveBeenCalledWith(expect.any(Command))
    expect(lines()).toEqual([])
  })

  it.each(calls)('%s (%#) logs no value of the row when it fails', async (_method, Command, call) => {
    send.mockRejectedValue(new Error('The conditional request failed'))

    // A delete answers false, the rest reject.
    await call().catch((error: unknown) => error)

    expect(send).toHaveBeenCalledWith(expect.any(Command))
    expectNoPersonalData()
  })

  it('writes no log line when a read goes on to the next page', async () => {
    send.mockImplementationOnce(async () => ({ LastEvaluatedKey: { email, id: 'user-1' } }))

    await registrations.query({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } })

    expect(send).toHaveBeenCalledTimes(2)
    expect(lines()).toEqual([])
  })

  it('leaves a failed delete for the caller to log', async () => {
    const error = new Error('Throughput exceeded')
    send.mockRejectedValueOnce(error)

    await expect(suppressions.delete({ email })).rejects.toBe(error)

    expect(lines()).toEqual([])
  })

  it('warns of each partly processed batch write, also the last one that is tried', async () => {
    vi.useFakeTimers()
    try {
      const leftovers = [registration, registration].map((Item) => ({ PutRequest: { Item } }))
      send.mockImplementation(async () => ({ UnprocessedItems: { [table]: leftovers } }))

      const write = expect(registrations.batchWrite([registration, registration, registration])).rejects.toThrow()
      await vi.runAllTimersAsync()
      await write

      expect(lines()).toEqual(
        [1, 2, 3, 4, 5].map((attempt) => ({
          attempt,
          level: 'warn',
          message: 'batch write left items unprocessed',
          table,
          unprocessed: 2,
        }))
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells with counts only of a batch read that leaves keys unprocessed, in the lines and the error', async () => {
    vi.useFakeTimers()
    try {
      const Keys = [{ email }, { email: people.payer.email }]
      send.mockImplementation(async () => ({ UnprocessedKeys: { 'email-suppression-table': { Keys } } }))

      const read = expect(suppressions.batchGet([...Keys, { email: people.handler.email }])).rejects.toThrow(
        /^DynamoDB: 2 keys of a batch read from email-suppression-table were left unprocessed after 5 attempts$/
      )
      await vi.runAllTimersAsync()
      await read

      expect(lines()).toEqual(
        [1, 2, 3, 4, 5].map((attempt) => ({
          attempt,
          level: 'warn',
          message: 'batch read left keys unprocessed',
          table: 'email-suppression-table',
          unprocessed: 2,
        }))
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('warns with counts only when a batch write leaves items unprocessed', async () => {
    vi.useFakeTimers()
    try {
      const leftovers = [{ PutRequest: { Item: registration } }]
      send.mockImplementationOnce(async () => ({ UnprocessedItems: { [table]: leftovers } }))

      const write = registrations.batchWrite([{ ...registration, id: 'registration-2' }, registration])
      await vi.runAllTimersAsync()
      await write

      expect(send).toHaveBeenCalledTimes(2)
      // The second request wrote the rest, so it adds no line.
      expect(lines()).toEqual([
        { attempt: 1, level: 'warn', message: 'batch write left items unprocessed', table, unprocessed: 1 },
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
