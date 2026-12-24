// Create a DocumentClient that represents the query to add an item

import type { ReturnValue } from '@aws-sdk/client-dynamodb'
import type {
  BatchGetCommandInput,
  BatchWriteCommandInput,
  DeleteCommandInput,
  GetCommandInput,
  PutCommandInput,
  QueryCommandInput,
  QueryCommandOutput,
  ScanCommandInput,
  TransactWriteCommandInput,
  UpdateCommandInput,
} from '@aws-sdk/lib-dynamodb'
import { isDeepStrictEqual } from 'node:util'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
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
import { hashIdentity, logger } from '../lib/log'

/**
 * A client reaches only the table it was built on (KOE-1415). `table: never` turns a stray table
 * key away even from an options object held in a variable, which the excess-property check of a
 * literal does not reach.
 */
interface QueryParams {
  key: string
  values: Record<string, any>
  consistent?: boolean
  table?: never
  index?: string
  names?: Record<string, string>
  forward?: boolean
  limit?: number
  filterExpression?: string
  /**
   * Reads the soft-deleted rows too, as `readAll` does. An index that does not project `deletedAt`
   * refuses a filter on it, so a query of one has to ask for them and decide by the row (KOE-1585).
   */
  includeDeleted?: boolean
}

interface ReadAllOptions {
  filter?: string
  /** Reads the soft-deleted rows too: an incremental response reports them as deletedIds (KOE-1569). */
  includeDeleted?: boolean
  names?: Record<string, string>
  projection?: string
  table?: never
  values?: Record<string, any>
}

type BatchWriteRequest = NonNullable<BatchWriteCommandInput['RequestItems']>[string][number]

const BATCH_WRITE_CHUNK_SIZE = 25
const BATCH_WRITE_MAX_ATTEMPTS = 5
const BATCH_WRITE_RETRY_BASE_MS = 50

/** Exponential backoff between attempts of one batch: 50, 100, 200, 400 ms. */
const waitForBatchWriteRetry = (attempt: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, BATCH_WRITE_RETRY_BASE_MS * 2 ** (attempt - 2)))

/** The actions of one `update`: fields to set, add to, remove, or take elements out of. */
export interface UpdateActions {
  set?: Record<string, any>
  add?: Record<string, any>
  remove?: string[]
  /** DynamoDB's set-difference action: removes the given elements from a set attribute, unlike
   * `remove`, which drops the whole attribute. Pass a native `Set` as the value (KOE-1529). */
  delete?: Record<string, unknown>
}

export type UpdateCondition = {
  expression: string
  names?: Record<string, string>
  values?: Record<string, any>
}

/**
 * sam local does not provide proper table name as env variable
 * EventTable -> event-table
 **/
const fromSamLocalTable = (table: string) => table.replaceAll(/([a-zA-Z])(?=[A-Z])/g, '$1-').toLowerCase()

/**
 * The key fields of each table and its indexes that a log line shows as they are, by the table's name
 * in the template: ids, days and codes, never a person's contact details. Any other key field is
 * hashed, so `EmailSuppressionTable` and the user table's email index show no address (KOE-1769).
 * `template.test.ts` fails on a table that is not here.
 */
export const PLAIN_LOG_KEYS: Record<string, string[]> = {
  AuditTable: ['auditKey', 'timestamp'],
  DataVersionTable: ['collection', 'scope'],
  DogTable: ['regNo'],
  EmailSuppressionTable: [],
  EmailTemplatesTable: ['id'],
  EventRegistrationTable: ['eventId', 'id'],
  // The dogs and handlers in the keys are hashes already (participationIdentifiers in lib/stats/stats.ts).
  EventStatsTable: ['PK', 'SK'],
  EventTable: ['id', 'season', 'startDate', 'eventType', 'updatedAt', 'entryEndDate', 'organizerId'],
  EventTypeTable: ['eventType'],
  JudgeTable: ['id'],
  LocationTable: ['id'],
  OfficialTable: ['id'],
  OrganizerTable: ['id'],
  TransactionTable: ['transactionId', 'reference'],
  UserLinkTable: ['cognitoUser'],
  UserTable: ['id'],
  WsConnectionsTable: ['connectionId', 'audience', 'sourceBucket'],
}

const plainKeysByPrefix = Object.entries(PLAIN_LOG_KEYS).map(
  ([table, keys]) => [`${fromSamLocalTable(table)}-`, new Set(keys)] as const
)

/** A deployed table is named by its template name and the stack: `event-table-v3-koekalenteri-dev`. */
const plainKeysOf = (table: string): ReadonlySet<string> =>
  plainKeysByPrefix.find(([prefix]) => `${table}-`.startsWith(prefix))?.[1] ?? new Set()

/**
 * Sanitizes a string into a valid DynamoDB ExpressionAttributeNames key suffix.
 * DynamoDB requires keys to start with a letter or underscore (after `#`) and
 * contain only alphanumeric characters and underscores.
 * e.g. "2026-08-22" → "n2026_08_22", "my-field" → "my_field"
 */
const toSafeExpressionName = (s: string): string => {
  const safe = s.replaceAll(/\W/g, '_')
  return /^\d/.test(safe) ? `n${safe}` : safe
}

const toPathExpression = (field: string): { duplicateKey: string; path: string } => {
  const segments = field.split('.')
  const nameKeys = segments.map((segment) =>
    String(Number(segment)) === segment ? `[${segment}]` : `#${toSafeExpressionName(segment)}`
  )
  return {
    duplicateKey: toSafeExpressionName(field),
    path: nameKeys.reduce((acc, part) => {
      if (!acc) return part
      return part.startsWith('[') ? `${acc}${part}` : `${acc}.${part}`
    }, ''),
  }
}

const processOperations = (
  operations: Record<string, any> | undefined,
  names: Record<string, string>,
  values: Record<string, string>,
  seenFields: Set<string>,
  type: 'SET' | 'ADD' | 'DELETE'
): string | null => {
  if (!operations || Object.keys(operations).length === 0) {
    return null
  }
  const operand = type === 'SET' ? ' = ' : ' '
  const parts: string[] = []

  for (const [field, value] of Object.entries(operations)) {
    const { duplicateKey, path } = toPathExpression(field)

    if (seenFields.has(duplicateKey)) {
      throw new Error(`DynamoDB: duplicate field in update expression: ${field}`)
    }
    seenFields.add(duplicateKey)

    for (const segment of field.split('.')) {
      if (String(Number(segment)) === segment) continue
      names[`#${toSafeExpressionName(segment)}`] = segment
    }

    const valueKey = `:${field.replaceAll('.', '_').replaceAll(/\W/g, '_')}`
    values[valueKey] = value
    parts.push(`${path}${operand}${valueKey}`)
  }

  return parts.length > 0 ? `${type} ${parts.join(', ')}` : null
}

const processRemoveOperations = (
  operations: string[] | undefined,
  names: Record<string, string>,
  seenFields: Set<string>
): string | null => {
  if (!operations || operations.length === 0) {
    return null
  }

  const parts: string[] = []

  for (const field of operations) {
    const { duplicateKey, path } = toPathExpression(field)

    if (seenFields.has(duplicateKey)) {
      throw new Error(`DynamoDB: duplicate field in update expression: ${field}`)
    }
    seenFields.add(duplicateKey)

    for (const segment of field.split('.')) {
      if (String(Number(segment)) === segment) continue
      names[`#${toSafeExpressionName(segment)}`] = segment
    }

    parts.push(path)
  }

  return parts.length > 0 ? `REMOVE ${parts.join(', ')}` : null
}

/**
 * DynamoDB's document client marshals a string/number/binary set attribute back into a native JS
 * `Set` on read. Nothing downstream can serialize that: `JSON.stringify(new Set(...))` is `"{}"`, so
 * an API response built straight from a read row would silently drop the field (KOE-1529). Every
 * read path normalizes it to a plain, sorted array instead, so no caller ever sees a `Set`.
 */
/** A number set sorts lexicographically under the default comparator (10 before 2); this works for
 * both the string and number sets DynamoDB can return. */
const compareSetMembers = (a: string | number, b: string | number): number => {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

const denormalizeSets = <T extends object>(item: T): T => {
  for (const [key, value] of Object.entries(item)) {
    if (value instanceof Set) Object.assign(item, { [key]: [...value].sort(compareSetMembers) })
  }
  return item
}

/** The parameters of the SDK commands that a log line is made from. */
interface LoggedParams {
  ConditionExpression?: string
  ExclusiveStartKey?: Record<string, unknown>
  ExpressionAttributeNames?: Record<string, string>
  ExpressionAttributeValues?: Record<string, unknown>
  FilterExpression?: string
  IndexName?: string
  Item?: Record<string, unknown>
  Key?: Record<string, unknown>
  KeyConditionExpression?: string
  Limit?: number
  TableName?: string
  UpdateExpression?: string
}

/** A key's value as a hash. DynamoDB's third key type, binary, is named only; no table here has one. */
const hashKeyValue = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? hashIdentity(String(value)) : '[binary]'

/** A key as a log line shows it: a field not known to be plain in the table is hashed. */
const describeKey = (table: string, key: Record<string, unknown>) => {
  const plain = plainKeysOf(table)
  return Object.fromEntries(
    Object.entries(key).map(([name, value]) => [
      name,
      value === undefined || plain.has(name) ? value : hashKeyValue(value),
    ])
  )
}

/** The key values a request names: its key, the plain key fields of the row it puts, or a query's equalities. */
const requestedKey = (table: string, params: LoggedParams, keyCondition: string | undefined) => {
  if (params.Key) return describeKey(table, params.Key)
  if (params.Item) {
    const plain = plainKeysOf(table)
    return Object.fromEntries(Object.entries(params.Item).filter(([name]) => plain.has(name)))
  }
  if (!keyCondition) return undefined
  const equalities = keyCondition.split(' AND ').flatMap((part) => {
    const equality = /^(\w+) = (:\w+)$/.exec(part)
    return equality ? [equality] : []
  })
  return describeKey(
    table,
    Object.fromEntries(equalities.map(([, name, value]) => [name, params.ExpressionAttributeValues?.[value]]))
  )
}

/**
 * What a log line says of a request: the table, the key and the names of the fields, never a row's
 * values (KOE-1769). The line is picked together here, so a parameter not named below is not logged.
 * An expression is logged as text, its aliases as the names they stand for: DynamoDB's syntax has no
 * literals, so the text holds names and placeholders, and the values stay in
 * ExpressionAttributeValues.
 */
const describeRequest = (params: LoggedParams) => {
  const table = params.TableName ?? ''
  const named = (expression: string | undefined) =>
    expression?.replaceAll(/#\w+/g, (alias) => params.ExpressionAttributeNames?.[alias] ?? alias)
  const keyCondition = named(params.KeyConditionExpression)

  return {
    condition: named(params.ConditionExpression),
    fields: params.Item && Object.keys(params.Item),
    filter: named(params.FilterExpression),
    index: params.IndexName,
    key: requestedKey(table, params, keyCondition),
    keyCondition,
    limit: params.Limit,
    startKey: params.ExclusiveStartKey && describeKey(table, params.ExclusiveStartKey),
    table,
    update: named(params.UpdateExpression),
  }
}

/** The operation is the message, so a CloudWatch filter on it works (e.g. "DB.batchWrite"). */
const logDb = (operation: string, params: LoggedParams) => logger.info(operation, describeRequest(params))

/** The caller's filter, narrowed to the rows that are not soft-deleted. */
const liveRowsFilter = (filter?: string) =>
  filter ? `(attribute_not_exists(deletedAt)) AND (${filter})` : 'attribute_not_exists(deletedAt)'

/** The parts of a query that stay the same from page to page, for rows or for a count. */
const toQueryInput = (table: string, params: QueryParams): QueryCommandInput => ({
  ...(params.consistent ? { ConsistentRead: true } : {}),
  ExpressionAttributeNames: params.names,
  ExpressionAttributeValues: params.values,
  FilterExpression: params.includeDeleted ? params.filterExpression : liveRowsFilter(params.filterExpression),
  IndexName: params.index,
  KeyConditionExpression: params.key,
  ScanIndexForward: params.forward,
  TableName: table,
})

/**
 * The DynamoDB access of one table: every method reads or writes the table the client was built on,
 * and only `documentTransaction`, whose items each name their table, writes across tables
 * (KOE-1415). Neither the table nor the SDK clients underneath can be changed or reached from outside.
 */
export default class CustomDynamoClient {
  readonly table: string
  private readonly client: DynamoDBClient
  private readonly docClient: DynamoDBDocumentClient

  constructor(tableName: string) {
    const options: { endpoint?: string } = {}

    this.table = fromSamLocalTable(tableName)

    if (process.env.AWS_SAM_LOCAL) {
      // Override endpoint when in local development
      options.endpoint = 'http://dynamodb:8000'

      logger.info('using local DynamoDB', { endpoint: options.endpoint, table: this.table })
    }

    this.client = new DynamoDBClient(options)
    this.docClient = DynamoDBDocumentClient.from(this.client, {
      marshallOptions: {
        removeUndefinedValues: true,
      },
    })
  }

  async readAll<T extends object>({
    filter,
    includeDeleted,
    values,
    names,
    projection,
  }: ReadAllOptions = {}): Promise<T[] | undefined> {
    const params: ScanCommandInput = {
      TableName: this.table,
    }

    const filterExpression = includeDeleted ? filter : liveRowsFilter(filter)
    if (filterExpression) {
      params.FilterExpression = filterExpression
    }

    if (projection) {
      params.ProjectionExpression = projection
    }

    // Add expression attribute values if provided
    if (values) {
      params.ExpressionAttributeValues = values
    }

    // Add expression attribute names if provided
    if (names) {
      params.ExpressionAttributeNames = names
    }

    const items: T[] = []
    let lastEvaluatedKey: Record<string, any> | undefined

    do {
      const scanParams: ScanCommandInput = {
        ...params,
        ExclusiveStartKey: lastEvaluatedKey,
      }

      logDb('DB.scan', scanParams)
      const data = await this.docClient.send(new ScanCommand(scanParams))

      if (data.Items) {
        items.push(...(data.Items as T[]).map(denormalizeSets))
      }

      lastEvaluatedKey = data.LastEvaluatedKey
    } while (lastEvaluatedKey)

    return items
  }

  /**
   * Point lookups for a known set of keys in one round trip. DynamoDB caps a request at 100 keys
   * and may return some of them as unprocessed, so both are handled here.
   */
  async batchGet<T extends object>(keys: Record<string, number | string>[]): Promise<T[]> {
    if (!keys.length) return []

    const tableName = this.table
    const items: T[] = []

    for (let i = 0; i < keys.length; i += 100) {
      let requestItems: BatchGetCommandInput['RequestItems'] = { [tableName]: { Keys: keys.slice(i, i + 100) } }

      for (let attempt = 0; attempt < 3 && requestItems; attempt++) {
        const params: BatchGetCommandInput = { RequestItems: requestItems }
        const requested = requestItems[tableName]?.Keys ?? []
        logger.info('DB.batchGet', { keys: requested.map((key) => describeKey(tableName, key)), table: tableName })
        const data = await this.docClient.send(new BatchGetCommand(params))
        items.push(...((data.Responses?.[tableName] ?? []) as T[]).map(denormalizeSets))
        requestItems = Object.keys(data.UnprocessedKeys ?? {}).length ? data.UnprocessedKeys : undefined
      }
    }

    return items
  }

  async read<T extends object>(
    key: Record<string, number | string | undefined> | null,
    consistent = false
  ): Promise<T | undefined> {
    if (!key) {
      logger.warn('CustomDynamoClient.read: no key provided, returning undefined')
      return
    }
    const params: GetCommandInput = {
      Key: key,
      TableName: this.table,
    }
    if (consistent) params.ConsistentRead = true
    logDb('DB.get', params)
    const data = await this.docClient.send(new GetCommand(params))
    return data.Item ? denormalizeSets(data.Item as T) : undefined
  }

  /**
   * Query items in the table
   * @param params - Query parameters
   * @returns Promise with the query result
   */
  async query<T extends object>(params: QueryParams): Promise<T[] | undefined> {
    if (!params.key) {
      logger.warn('CustomDynamoClient.query: no key provided, returning undefined')
      return
    }
    const queryParams = toQueryInput(this.table, params)

    const items: T[] = []
    let lastEvaluatedKey: QueryCommandOutput['LastEvaluatedKey']

    do {
      const remainingLimit = params.limit === undefined ? undefined : params.limit - items.length
      if (remainingLimit !== undefined && remainingLimit <= 0) break

      const pageParams: QueryCommandInput = {
        ...queryParams,
        Limit: remainingLimit,
        ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
      }

      logDb('DB.query', pageParams)
      const data = await this.docClient.send(new QueryCommand(pageParams))

      if (data.Items) {
        items.push(...(data.Items as T[]).map(denormalizeSets))
      }

      lastEvaluatedKey = data.LastEvaluatedKey
    } while (lastEvaluatedKey)

    return items
  }

  /**
   * How many rows a query with these parameters would answer, without fetching them. `limit` stops
   * the count there: the database evaluates only what is still needed, whereas a filter does not
   * reduce what it reads.
   */
  async count(params: QueryParams): Promise<number> {
    return this.countPages(toQueryInput(this.table, params), params.limit)
  }

  /** DynamoDB applies `Limit` before the filter, so a page can count nothing and still have keys after it. */
  private async countPages(
    input: QueryCommandInput,
    limit: number | undefined,
    startKey?: QueryCommandOutput['LastEvaluatedKey']
  ): Promise<number> {
    const pageParams: QueryCommandInput = {
      ...input,
      Limit: limit,
      Select: 'COUNT',
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    }
    logDb('DB.count', pageParams)
    const page = await this.docClient.send(new QueryCommand(pageParams))
    const count = page.Count ?? 0
    const remaining = limit === undefined ? undefined : limit - count
    if (!page.LastEvaluatedKey || remaining === 0) return count

    return count + (await this.countPages(input, remaining, page.LastEvaluatedKey))
  }

  /** With a condition, a Put that fails it rejects with `ConditionalCheckFailedException`. */
  async write<T extends object>(Item: T, condition?: UpdateCondition): Promise<unknown> {
    const params: PutCommandInput = {
      Item,
      TableName: this.table,
    }
    if (condition) {
      params.ConditionExpression = condition.expression
      if (condition.names) params.ExpressionAttributeNames = condition.names
      if (condition.values) params.ExpressionAttributeValues = condition.values
    }
    logDb('DB.write', params)
    return this.docClient.send(new PutCommand(params))
  }

  /**
   * Puts the items in requests of 25. A request that DynamoDB only partly processes (throttling,
   * mostly) is retried with the leftovers until they are all written or the attempts run out --
   * silently dropping them would leave the table with whatever the keys held before.
   */
  async batchWrite<T extends object>(items: T[]): Promise<void> {
    await this.sendBatchWrites(
      this.table,
      items.map((item) => ({ PutRequest: { Item: item } }))
    )
  }

  /** Deletes the keys in requests of 25, with the same retry of unprocessed leftovers as batchWrite. */
  async batchDelete(keys: Record<string, number | string>[]): Promise<void> {
    await this.sendBatchWrites(
      this.table,
      keys.map((key) => ({ DeleteRequest: { Key: key } }))
    )
  }

  private async sendBatchWrites(tableName: string, requests: BatchWriteRequest[]): Promise<void> {
    for (let i = 0; i < requests.length; i += BATCH_WRITE_CHUNK_SIZE) {
      let pending: BatchWriteRequest[] | undefined = requests.slice(i, i + BATCH_WRITE_CHUNK_SIZE)

      for (let attempt = 1; pending && attempt <= BATCH_WRITE_MAX_ATTEMPTS; attempt++) {
        if (attempt > 1) await waitForBatchWriteRetry(attempt)
        const params: BatchWriteCommandInput = { RequestItems: { [tableName]: pending } }
        const result = await this.docClient.send(new BatchWriteCommand(params))
        const unprocessed = result.UnprocessedItems?.[tableName]
        // A summary, not the items: the stats rebuild alone sends 17 500 of them a night, and a
        // full dump of every request was megabytes of log nobody could read anything from.
        logger.info('DB.batchWrite', {
          attempt,
          items: pending.length,
          table: tableName,
          unprocessed: unprocessed?.length ?? 0,
        })
        pending = unprocessed?.length ? unprocessed : undefined
      }

      if (pending) {
        throw new Error(
          `DynamoDB: ${pending.length} items of a batch write to ${tableName} were left unprocessed after ${BATCH_WRITE_MAX_ATTEMPTS} attempts`
        )
      }
    }
  }

  /**
   * Updates an item in the table using a structured object format
   * @param key - The key of the item to update
   * @param updates - Object containing set and/or add operations
   * @param returnValues - Optional return values specification
   * @param condition - Optional condition the item must meet
   * @returns Promise with the update result
   *
   * Example:
   * ```
   * await client.update(
   *   { id: '123' },
   *   {
   *     set: { name: 'New Name', status: 'active' },
   *     add: { count: 1, points: 5 }
   *   }
   * )
   * ```
   */
  async update(
    key: Record<string, any>,
    updates: UpdateActions,
    returnValues?: ReturnValue,
    condition?: UpdateCondition
  ) {
    const names: Record<string, string> = {}
    const values: Record<string, any> = {}
    const seenFields = new Set<string>()
    const expressionParts: string[] = []

    const setExpression = processOperations(updates.set, names, values, seenFields, 'SET')
    if (setExpression) {
      expressionParts.push(setExpression)
    }

    const addExpression = processOperations(updates.add, names, values, seenFields, 'ADD')
    if (addExpression) {
      expressionParts.push(addExpression)
    }

    const removeExpression = processRemoveOperations(updates.remove, names, seenFields)
    if (removeExpression) {
      expressionParts.push(removeExpression)
    }

    const deleteExpression = processOperations(updates.delete, names, values, seenFields, 'DELETE')
    if (deleteExpression) {
      expressionParts.push(deleteExpression)
    }

    // If no operations were provided, throw an error
    if (expressionParts.length === 0) {
      throw new Error('No update operations provided')
    }

    // Create params object for the update operation
    const conditionNames = condition?.names ?? {}
    const conditionValues = condition?.values ?? {}
    const duplicateName = Object.keys(conditionNames).find((key) => key in names && names[key] !== conditionNames[key])
    const duplicateValue = Object.keys(conditionValues).find(
      (key) => key in values && !isDeepStrictEqual(values[key], conditionValues[key])
    )
    if (duplicateName || duplicateValue) {
      throw new Error(`DynamoDB: duplicate condition attribute: ${duplicateName ?? duplicateValue}`)
    }

    const params: UpdateCommandInput = {
      ExpressionAttributeNames: { ...conditionNames, ...names },
      Key: key,
      TableName: this.table,
      UpdateExpression: expressionParts.join(' '),
    }

    const expressionAttributeValues = { ...conditionValues, ...values }
    if (Object.keys(expressionAttributeValues).length > 0) {
      params.ExpressionAttributeValues = expressionAttributeValues
    }

    if (condition) params.ConditionExpression = condition.expression

    // Add ReturnValues if provided
    if (returnValues) {
      params.ReturnValues = returnValues
    }

    logDb('DB.update', params)
    const result = await this.docClient.send(new UpdateCommand(params))
    if (result.Attributes) denormalizeSets(result.Attributes)
    return result
  }

  async delete(key: Record<string, number | string | undefined> | null): Promise<boolean> {
    if (!key) {
      logger.warn('CustomDynamoClient.delete: no key provided, returning false')
      return false
    }
    const params: DeleteCommandInput = {
      Key: key,
      TableName: this.table,
    }
    logDb('DB.delete', params)

    try {
      await this.docClient.send(new DeleteCommand(params))
      return true
    } catch (error) {
      logger.error('error deleting item', { error, ...describeRequest(params) })
      return false
    }
  }

  async documentTransaction(items: NonNullable<TransactWriteCommandInput['TransactItems']>) {
    const transactItems: NonNullable<TransactWriteCommandInput['TransactItems']> = items.map((item) => {
      const withNormalizedTable = <T extends { TableName?: string }>(
        operation: T | undefined
      ): (T & { TableName: string }) | undefined => {
        if (!operation) return undefined
        if (!operation.TableName) throw new Error('DynamoDB transaction operation is missing TableName')
        return { ...operation, TableName: fromSamLocalTable(operation.TableName) }
      }

      return {
        ConditionCheck: withNormalizedTable(item.ConditionCheck),
        Delete: withNormalizedTable(item.Delete),
        Put: withNormalizedTable(item.Put),
        Update: withNormalizedTable(item.Update),
      }
    })
    logger.info('DB.documentTransaction', {
      writes: transactItems.flatMap((item) =>
        Object.entries(item).flatMap(([type, params]) => (params ? [{ type, ...describeRequest(params) }] : []))
      ),
    })
    return this.docClient.send(new TransactWriteCommand({ TransactItems: transactItems }))
  }
}
