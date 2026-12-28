/**
 * The tests' own rows in the local DynamoDB. Every test writes what it needs under ids of its own
 * and never empties a table, so tests do not depend on each other's order or leftovers.
 */
import type {
  JsonAuditRecord,
  JsonConfirmedEvent,
  JsonDog,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  JsonUser,
  Organizer,
} from '../../src/types'
import { randomInt, randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { DYNAMODB_ENDPOINT, LOCAL_ACCESS_KEY } from '../env.mjs'
import { helsinkiDay } from './dates'
import { buildEvent, uniqueId } from './events'

const client = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    credentials: { accessKeyId: LOCAL_ACCESS_KEY, secretAccessKey: LOCAL_ACCESS_KEY },
    endpoint: DYNAMODB_ENDPOINT,
    region: 'eu-north-1',
  }),
  { marshallOptions: { removeUndefinedValues: true } }
)

/** The table names CustomDynamoClient derives from the template's logical ids. */
export const TABLES = {
  audit: 'audit-table',
  dog: 'dog-table',
  event: 'event-table',
  eventType: 'event-type-table',
  organizer: 'organizer-table',
  registration: 'event-registration-table',
  transaction: 'transaction-table',
  user: 'user-table',
  userLink: 'user-link-table',
} as const

export const putItem = (table: string, item: object) => client.send(new PutCommand({ Item: item, TableName: table }))

/** A confirmed NOME-B trial whose entry is open today (`buildEvent`), stored for the test. */
export const seedEvent = async (overrides: Partial<JsonConfirmedEvent> = {}): Promise<JsonConfirmedEvent> => {
  const event = buildEvent(overrides)
  await putItem(TABLES.event, event)
  return event
}

/** An unofficial event type the form offers, as the Kennel Club's list never holds one. */
export const UNOFFICIAL_TYPE = 'E2E-harjoitus'

/** The type as the event type table holds it, for a test that picks it or edits its trial on the form. */
export const seedUnofficialType = () => {
  const now = new Date().toISOString()
  return putItem(TABLES.eventType, {
    active: true,
    createdAt: now,
    createdBy: 'e2e',
    description: { en: 'E2E training', fi: 'E2E-harjoitus', sv: 'E2E-övning' },
    eventType: UNOFFICIAL_TYPE,
    modifiedAt: now,
    modifiedBy: 'e2e',
    official: false,
  })
}

/** An organizer with a Paytrail sub-merchant, which PaymentCreate requires before it starts a payment. */
export const seedOrganizer = async (overrides: Partial<Organizer> = {}): Promise<Organizer> => {
  const id = uniqueId('org')
  const organizer: Organizer = {
    active: true,
    id,
    name: `E2E-yhdistys ${id}`,
    paytrailMerchantId: '695874',
    ...overrides,
  }
  await putItem(TABLES.organizer, organizer)
  return organizer
}

/**
 * A two-year-old Labrador with no results, fetched from Kennelliitto "just now": GetDogFunction goes back
 * to Kennelliitto, which the tests cannot reach, only for a row older than an hour. It always has a name, the
 * one given or its own, as the pages name a dog by it.
 */
export const seedDog = async (overrides: Partial<JsonDog> = {}): Promise<JsonDog & { name: string }> => {
  const number = randomInt(10000, 100000)
  const dog: JsonDog & { name: string } = {
    breedCode: '122',
    dam: { name: 'E2E Emä' },
    dob: helsinkiDay(-730),
    gender: 'F',
    refreshDate: new Date().toISOString(),
    regNo: `FI${number}/24`,
    results: [],
    rfid: '246000000000000',
    sire: { name: 'E2E Isä' },
    titles: '',
    ...overrides,
    name: overrides.name ?? `E2E Koira ${number}`,
  }
  await putItem(TABLES.dog, dog)
  return dog
}

/**
 * A user with a secretary role in the organizer. Outside prod the lambdas send mail only to staff
 * (KOE-1469), so an address that should receive a confirmation has to belong to one.
 */
export const seedStaffUser = async (overrides: Partial<JsonUser> = {}): Promise<JsonUser> => {
  const id = uniqueId('user')
  const now = new Date().toISOString()
  const user: JsonUser = {
    createdAt: now,
    createdBy: 'e2e',
    email: `${id}@example.com`,
    id,
    location: 'Tampere',
    modifiedAt: now,
    modifiedBy: 'e2e',
    name: `Olli Omistaja ${id}`,
    phone: '+358401234567',
    roles: { '1': 'secretary' },
    ...overrides,
  }
  await putItem(TABLES.user, user)
  return user
}

/** A payment or a refund of an entry whose money has moved, as the callbacks leave it. */
export const seedTransaction = async <T extends JsonPaymentTransaction | JsonRefundTransaction>(
  registration: Pick<JsonRegistration, 'eventId' | 'id'>,
  transaction: Omit<T, 'createdAt' | 'reference' | 'stamp' | 'status' | 'statusAt' | 'transactionId'>
) => {
  const now = new Date().toISOString()
  const transactionId = randomUUID()
  await putItem(TABLES.transaction, {
    ...transaction,
    createdAt: now,
    reference: `${registration.eventId}:${registration.id}`,
    stamp: randomUUID(),
    status: 'ok',
    statusAt: now,
    transactionId,
  })
  return transactionId
}

/** Maps a Cognito subject to a user, as the first login would. */
export const linkCognitoUser = (cognitoUser: string, userId: string) =>
  putItem(TABLES.userLink, { cognitoUser, userId })

/** A registration as the lambdas left it. */
export const readRegistration = async (eventId: string, id: string) =>
  (await client.send(new GetCommand({ Key: { eventId, id }, TableName: TABLES.registration }))).Item as
    | JsonRegistration
    | undefined

/**
 * The audit trail of one registration, oldest first: `registrationAuditKey` is `eventId:id`, the
 * partition key every payment/refund audit row is written under (KOE-1529).
 */
export const readAuditTrail = async (eventId: string, id: string) => {
  const result = await client.send(
    new QueryCommand({
      ExpressionAttributeValues: { ':auditKey': `${eventId}:${id}` },
      KeyConditionExpression: 'auditKey = :auditKey',
      TableName: TABLES.audit,
    })
  )
  return (result.Items ?? []) as JsonAuditRecord[]
}

/**
 * The events of an organizer, whole. The index the admin list reads projects only some fields, so
 * it gives the ids and each event is read from the table.
 */
export const readEventsOf = async (organizerId: string) => {
  const { Items = [] } = await client.send(
    new QueryCommand({
      ExpressionAttributeValues: { ':organizerId': organizerId },
      IndexName: 'gsiOrganizerStartDate',
      KeyConditionExpression: 'organizerId = :organizerId',
      TableName: TABLES.event,
    })
  )
  const events = await Promise.all(
    Items.map(async ({ id }) => (await client.send(new GetCommand({ Key: { id }, TableName: TABLES.event }))).Item)
  )
  return events as JsonConfirmedEvent[]
}
