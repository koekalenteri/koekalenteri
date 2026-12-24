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
import { hashIdentity } from '../lib/log'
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
 * What the client logs of a call, against the real SDK command classes: only the sending is replaced,
 * so a line is made from the same parameters DynamoDB gets.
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
    ['DB.write', PutCommand, () => registrations.write(registration)],
    ['DB.write', PutCommand, () => registrations.write(registration, condition)],
    [
      'DB.update',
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
      'DB.documentTransaction',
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
    ['DB.batchWrite', BatchWriteCommand, () => registrations.batchWrite([registration])],
    ['DB.batchWrite', BatchWriteCommand, () => suppressions.batchDelete([{ email }])],
    ['DB.delete', DeleteCommand, () => suppressions.delete({ email })],
    ['DB.get', GetCommand, () => suppressions.read({ email })],
    ['DB.batchGet', BatchGetCommand, () => registrations.batchGet([{ email }])],
    [
      'DB.query',
      QueryCommand,
      () => registrations.query({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } }),
    ],
    [
      'DB.count',
      QueryCommand,
      () => registrations.count({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } }),
    ],
    [
      'DB.scan',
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

  it.each(calls)('%s (%#) logs no value of the row', async (operation, Command, call) => {
    await call()

    expect(send).toHaveBeenCalledWith(expect.any(Command))
    expect(lines()).toContainEqual(expect.objectContaining({ level: 'info', message: operation }))
    expectNoPersonalData()
  })

  it.each(calls)('%s (%#) logs no value of the row when it fails', async (_operation, _command, call) => {
    send.mockRejectedValue(new Error('The conditional request failed'))

    // A delete answers false, the rest reject.
    await call().catch((error: unknown) => error)

    expect(send).toHaveBeenCalled()
    expectNoPersonalData()
  })

  it('logs no value of the last key when a read goes on to the next page', async () => {
    send.mockImplementationOnce(async () => ({ LastEvaluatedKey: { email, id: 'user-1' } }))

    await registrations.query({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } })

    expect(send).toHaveBeenCalledTimes(2)
    expectNoPersonalData()
  })

  it('names the table, the key and the fields of a write', async () => {
    await registrations.write(registration)

    expect(lines()).toEqual([
      {
        fields: ['eventId', 'id', 'internalNotes', 'notes', 'dog', 'handler', 'owner', 'payer'],
        key,
        level: 'info',
        message: 'DB.write',
        table,
      },
    ])
  })

  it('names what an update changes, with the names its expression stands for', async () => {
    await registrations.update(
      key,
      { remove: ['cancelReason'], set: { 'dog.regNo': 'FI10002/20', state: 'ready' } },
      undefined,
      {
        expression: 'attribute_exists(#id)',
        names: { '#id': 'id' },
      }
    )

    expect(lines()).toEqual([
      {
        condition: 'attribute_exists(id)',
        key,
        level: 'info',
        message: 'DB.update',
        table,
        update: 'SET dog.regNo = :dog_regNo, state = :state REMOVE cancelReason',
      },
    ])
  })

  it('hashes a key that is not known to be free of personal data', async () => {
    await suppressions.read({ email })

    expect(lines()).toEqual([expect.objectContaining({ key: { email: hashIdentity(email) }, message: 'DB.get' })])
  })

  it('names the index, the key and the filter of a query, and the key a page starts from', async () => {
    const startKey = { ...key, bytes: new Uint8Array([1]), season: '2026' }
    send.mockImplementationOnce(async () => ({ LastEvaluatedKey: startKey }))

    await registrations.query({
      filterExpression: '#state = :state',
      index: 'gsiEvent',
      key: 'eventId = :eventId AND startDate <= :endDate',
      names: { '#state': 'state' },
      values: { ':endDate': '2026-12-31', ':eventId': key.eventId, ':state': 'ready' },
    })

    const line = {
      filter: '(attribute_not_exists(deletedAt)) AND (state = :state)',
      index: 'gsiEvent',
      key: { eventId: key.eventId },
      keyCondition: 'eventId = :eventId AND startDate <= :endDate',
      level: 'info',
      message: 'DB.query',
      table,
    }
    expect(lines()).toEqual([line, { ...line, startKey: { ...key, bytes: '[binary]', season: hashIdentity('2026') } }])
  })

  it('names the table, the key and the change of each write of a transaction', async () => {
    await registrations.documentTransaction([
      { Put: { Item: registration, TableName: table } },
      { Delete: { Key: { email }, TableName: 'email-suppression-table' } },
    ])

    expect(lines()).toEqual([
      {
        level: 'info',
        message: 'DB.documentTransaction',
        writes: [
          { fields: Object.keys(registration), key, table, type: 'Put' },
          { key: { email: hashIdentity(email) }, table: 'email-suppression-table', type: 'Delete' },
        ],
      },
    ])
  })

  it('names the keys of a batch read', async () => {
    await registrations.batchGet([key])

    expect(lines()).toEqual([{ keys: [key], level: 'info', message: 'DB.batchGet', table }])
  })

  it('hashes the address in the key of a query, a batch read and a failed delete', async () => {
    const hashed = { email: hashIdentity(email) }

    await suppressions.query({ index: 'gsiEmail', key: 'email = :email', values: { ':email': email } })
    await suppressions.batchGet([{ email }])
    send.mockRejectedValueOnce(new Error('failed'))
    await suppressions.delete({ email })

    expect(lines()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: hashed, message: 'DB.query' }),
        expect.objectContaining({ keys: [hashed], message: 'DB.batchGet' }),
        expect.objectContaining({ key: hashed, message: 'error deleting item' }),
      ])
    )
  })

  it('knows a deployed table by the start of its name, and hashes the whole key of an unknown one', async () => {
    await new CustomDynamoClient('event-registration-table-koekalenteri-dev').read(key)
    await new CustomDynamoClient('event-table-v3-koekalenteri-dev').read({ id: 'event-1' })
    await new CustomDynamoClient('some-table-koekalenteri-dev').read(key)

    expect(lines()).toEqual([
      expect.objectContaining({ key }),
      expect.objectContaining({ key: { id: 'event-1' } }),
      expect.objectContaining({ key: { eventId: hashIdentity(key.eventId), id: hashIdentity(key.id) } }),
    ])
  })
})
