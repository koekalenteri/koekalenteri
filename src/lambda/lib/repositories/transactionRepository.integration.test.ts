import type { JsonPaymentTransaction, JsonRefundTransaction, JsonRegistration } from '../../../types'
import { uniqueId } from '../../test-utils/integration'
import CustomDynamoClient from '../../utils/CustomDynamoClient'
import {
  applySuccessfulPayment,
  applySuccessfulRefund,
  createPendingRefundTransaction,
  createSettledRefundTransaction,
  readSettledTransactions,
  readTransaction,
  readTransactions,
  readTransactionsByReference,
  recordDuplicatePayment,
  recordTransactionSettlement,
} from './transactionRepository'

describe('readTransactionsByReference against DynamoDB-local', () => {
  const client = new CustomDynamoClient('TransactionTable')

  const payment = (reference: string): JsonPaymentTransaction => ({
    amount: 5000,
    createdAt: '2026-05-01T10:00:00.000Z',
    reference,
    stamp: uniqueId('stamp'),
    status: 'ok',
    transactionId: uniqueId('payment'),
    type: 'payment',
  })

  const refund = (reference: string): JsonRefundTransaction => ({
    amount: 5000,
    createdAt: '2026-05-02T10:00:00.000Z',
    reference,
    stamp: uniqueId('stamp'),
    status: 'ok',
    transactionId: uniqueId('refund'),
    type: 'refund',
    user: 'secretary',
  })

  it('reads the payment and the refund of one reference through gsiReference, and nothing of another', async () => {
    const reference = uniqueId('reference')
    const rows = [payment(reference), refund(reference)]
    await client.batchWrite([...rows, payment(uniqueId('reference'))])

    const transactions = await readTransactionsByReference(reference)

    expect(transactions?.toSorted((a, b) => a.transactionId.localeCompare(b.transactionId))).toEqual(
      rows.toSorted((a, b) => a.transactionId.localeCompare(b.transactionId))
    )
  })

  it('reads nothing for a reference without transactions', async () => {
    await expect(readTransactionsByReference(uniqueId('reference'))).resolves.toEqual([])
  })
})

/** The payment report's read of a month (KOE-1527). The index is shared, so each test looks for its own rows. */
describe('readSettledTransactions against DynamoDB-local', () => {
  const client = new CustomDynamoClient('TransactionTable')
  const from = '2026-04-30T21:00:00.000Z'
  const to = '2026-05-31T20:59:59.999Z'

  const row = (overrides: Partial<JsonPaymentTransaction>): JsonPaymentTransaction => ({
    amount: 5000,
    createdAt: '2026-05-01T10:00:00.000Z',
    reference: uniqueId('reference'),
    stamp: uniqueId('stamp'),
    status: 'ok',
    transactionId: uniqueId('payment'),
    type: 'payment',
    ...overrides,
  })

  const settledIds = async (start: string, end: string) =>
    (await readSettledTransactions(start, end)).map(({ transactionId }) => transactionId)

  it('reads whole rows settled within the period, its first and last millisecond included', async () => {
    const inside = [row({ statusAt: from }), row({ statusAt: '2026-05-15T12:00:00.000Z' }), row({ statusAt: to })]
    const outside = [
      row({ statusAt: '2026-04-30T20:59:59.999Z' }),
      row({ statusAt: '2026-05-31T21:00:00.000Z' }),
      row({ status: 'pending', statusAt: '2026-05-15T12:00:00.000Z' }),
      row({ status: 'fail', statusAt: '2026-05-15T12:00:00.000Z' }),
      row({}),
    ]
    await client.batchWrite([...inside, ...outside])
    const own = new Set([...inside, ...outside].map(({ transactionId }) => transactionId))

    const settled = await readSettledTransactions(from, to)

    expect(settled.filter(({ transactionId }) => own.has(transactionId))).toEqual(inside)
  })

  it('reads every page of a month larger than one answer', async () => {
    // Twelve rows of 100 kB pass the 1 MB a query answers at a time.
    const rows = Array.from({ length: 12 }, (_, index) =>
      row({ bankReference: 'x'.repeat(100_000), statusAt: `2031-03-10T10:00:${String(index).padStart(2, '0')}.000Z` })
    )
    await client.batchWrite(rows)

    await expect(settledIds('2031-03-10T10:00:00.000Z', '2031-03-10T10:00:59.999Z')).resolves.toEqual(
      rows.map(({ transactionId }) => transactionId)
    )
  })

  it('lists a refund settled at once from the start, and an email refund from its callback', async () => {
    const registrations = new CustomDynamoClient('EventRegistrationTable')
    const eventId = uniqueId('event')
    const registrationId = uniqueId('registration')
    await registrations.write({ eventId, id: registrationId })
    const refund = (provider: string): JsonRefundTransaction => ({
      amount: 1000,
      createdAt: '2032-06-01T10:00:00.000Z',
      provider,
      reference: `${eventId}:${registrationId}`,
      stamp: uniqueId('stamp'),
      status: 'ok',
      transactionId: uniqueId('refund'),
      type: 'refund',
      user: 'secretary',
    })
    const immediate = refund('nordea')
    const email = refund('email refund')
    await createSettledRefundTransaction(immediate, eventId, registrationId, '2032-06-01T10:00:00.000Z')
    await createPendingRefundTransaction(email, eventId, registrationId, '2032-06-01T10:00:00.000Z')

    await expect(settledIds('2032-06-01T00:00:00.000Z', '2032-06-30T23:59:59.999Z')).resolves.toEqual([
      immediate.transactionId,
    ])

    // The callbacks come later: the immediate refund stays where it was, the email refund settles now.
    const stored = await readTransaction<JsonRefundTransaction>(immediate.transactionId)
    await applySuccessfulRefund(stored ?? immediate, eventId, registrationId)
    const { appliedAt } = await applySuccessfulRefund(email, eventId, registrationId)

    await expect(settledIds('2032-06-01T00:00:00.000Z', '2032-06-30T23:59:59.999Z')).resolves.toEqual([
      immediate.transactionId,
    ])
    await expect(settledIds(appliedAt, appliedAt)).resolves.toContain(email.transactionId)
  })
})

describe('the outcome of a payment against DynamoDB-local', () => {
  const transactions = new CustomDynamoClient('TransactionTable')
  const registrations = new CustomDynamoClient('EventRegistrationTable')

  /**
   * A payment still open on a registration still being created, under ids of their own. Unstored, the
   * transaction is only on the registration: the success callback found it missing.
   */
  const arrangeOpenPayment = async (stored = true) => {
    const eventId = uniqueId('event')
    const registrationId = uniqueId('registration')
    const transaction: JsonPaymentTransaction = {
      amount: 5000,
      createdAt: '2026-05-01T10:00:00.000Z',
      reference: `${eventId}:${registrationId}`,
      stamp: uniqueId('stamp'),
      status: 'pending',
      transactionId: uniqueId('payment'),
      type: 'payment',
    }
    if (stored) await transactions.write(transaction)
    await registrations.write({
      eventId,
      id: registrationId,
      openPayments: new Set([transaction.transactionId]),
      paymentStatus: 'PENDING',
      state: 'creating',
    })
    return { eventId, registrationId, transaction }
  }

  const readRegistration = (eventId: string, id: string) => registrations.read<JsonRegistration>({ eventId, id }, true)

  const duplicateOf = (registrationId: string, duplicatePaymentAt = '2026-05-01T10:05:00.000Z') => ({
    duplicateOfRegistrationId: registrationId,
    duplicatePaymentAt,
    provider: 'nordea',
  })

  it('records a duplicate on the transaction and its registration once, and a retry writes nothing', async () => {
    const { eventId, registrationId, transaction } = await arrangeOpenPayment()

    await expect(
      recordDuplicatePayment(transaction, eventId, registrationId, duplicateOf('registration-0'))
    ).resolves.toEqual({ recorded: true })
    await expect(
      recordDuplicatePayment(
        transaction,
        eventId,
        registrationId,
        duplicateOf('registration-1', '2026-05-01T10:06:00.000Z')
      )
    ).resolves.toEqual({ recorded: false })

    expect(await readTransaction(transaction.transactionId)).toMatchObject({
      duplicateOfRegistrationId: 'registration-0',
      duplicatePaymentAt: '2026-05-01T10:05:00.000Z',
      provider: 'nordea',
      status: 'ok',
    })
    const registration = await readRegistration(eventId, registrationId)
    expect(registration).toMatchObject({ paymentStatus: 'DUPLICATE', updatedAt: '2026-05-01T10:05:00.000Z' })
    expect(registration?.openPayments).toBeUndefined()
  })

  it('does not apply a payment recorded as a duplicate', async () => {
    const { eventId, registrationId, transaction } = await arrangeOpenPayment()
    await recordDuplicatePayment(transaction, eventId, registrationId, duplicateOf('registration-0'))

    // `duplicate` is what the success callback branches on: no receipt, confirmation or audit.
    await expect(applySuccessfulPayment(transaction, eventId, registrationId, 'nordea', false)).resolves.toEqual({
      applied: false,
      appliedAt: expect.any(String),
      duplicate: true,
    })

    const registration = await readRegistration(eventId, registrationId)
    expect(registration).toMatchObject({ paymentStatus: 'DUPLICATE', state: 'creating' })
    expect(registration?.paidAmount).toBeUndefined()
    expect(await readTransaction(transaction.transactionId)).not.toHaveProperty('registrationAppliedAt')
  })

  it('writes a duplicate the callback found missing whole, once', async () => {
    const { eventId, registrationId, transaction } = await arrangeOpenPayment(false)

    await expect(
      recordDuplicatePayment(transaction, eventId, registrationId, duplicateOf('registration-0'), false)
    ).resolves.toEqual({ recorded: true })
    const written = {
      ...transaction,
      duplicateOfRegistrationId: 'registration-0',
      duplicatePaymentAt: '2026-05-01T10:05:00.000Z',
      provider: 'nordea',
      status: 'ok',
      statusAt: '2026-05-01T10:05:00.000Z',
    }
    expect(await readTransaction(transaction.transactionId)).toStrictEqual(written)
    const registration = await readRegistration(eventId, registrationId)
    expect(registration).toMatchObject({ paymentStatus: 'DUPLICATE', updatedAt: '2026-05-01T10:05:00.000Z' })
    expect(registration?.openPayments).toBeUndefined()

    // A second callback that also found it missing is refused by the Put's condition and changes nothing.
    await expect(
      recordDuplicatePayment(
        transaction,
        eventId,
        registrationId,
        duplicateOf('registration-1', '2026-05-01T10:06:00.000Z'),
        false
      )
    ).resolves.toEqual({ recorded: false })
    expect(await readTransaction(transaction.transactionId)).toStrictEqual(written)
    expect(await readRegistration(eventId, registrationId)).toStrictEqual(registration)
  })

  it('applies a payment the callback found missing whole, once', async () => {
    const { eventId, registrationId, transaction } = await arrangeOpenPayment(false)

    const first = await applySuccessfulPayment(transaction, eventId, registrationId, 'nordea', false, false)
    expect(first).toEqual({ applied: true, appliedAt: expect.any(String), duplicate: false })
    const written = {
      ...transaction,
      provider: 'nordea',
      receiptPreviouslyPaid: 0,
      receiptTotalPaid: 50,
      registrationAppliedAt: first.appliedAt,
      status: 'ok',
      statusAt: first.appliedAt,
    }
    expect(await readTransaction(transaction.transactionId)).toStrictEqual(written)
    const registration = await readRegistration(eventId, registrationId)
    expect(registration).toMatchObject({ paidAmount: 50, paymentStatus: 'SUCCESS', state: 'ready' })
    expect(registration?.openPayments).toBeUndefined()

    // A retried callback that also found it missing finds it applied and adds nothing.
    await expect(applySuccessfulPayment(transaction, eventId, registrationId, 'nordea', false, false)).resolves.toEqual(
      { applied: false, appliedAt: expect.any(String), duplicate: false }
    )
    expect(await readTransaction(transaction.transactionId)).toStrictEqual(written)
    expect(await readRegistration(eventId, registrationId)).toStrictEqual(registration)
  })

  it('does not record an applied payment as a duplicate', async () => {
    const { eventId, registrationId, transaction } = await arrangeOpenPayment()
    await applySuccessfulPayment(transaction, eventId, registrationId, 'nordea', false)

    await expect(
      recordDuplicatePayment(transaction, eventId, registrationId, duplicateOf('registration-0'))
    ).resolves.toEqual({ recorded: false })

    expect(await readTransaction(transaction.transactionId)).not.toHaveProperty('duplicatePaymentAt')
    expect(await readRegistration(eventId, registrationId)).toMatchObject({
      paidAmount: 50,
      paymentStatus: 'SUCCESS',
      state: 'ready',
    })
  })
})

describe('recordTransactionSettlement against DynamoDB-local (KOE-1527)', () => {
  const client = new CustomDynamoClient('TransactionTable')
  const settlement = { organizerId: 'club-1', settlementId: '678' }

  it('adds the settlement and the reported name to the row, and a repeat without a name keeps both', async () => {
    const payment: JsonPaymentTransaction = {
      amount: 5000,
      createdAt: '2026-11-01T10:00:00.000Z',
      payerName: 'Maija Maksaja',
      reference: uniqueId('reference'),
      stamp: uniqueId('stamp'),
      status: 'ok',
      transactionId: uniqueId('payment'),
      type: 'payment',
    }
    const { transactionId } = payment
    await client.write(payment)

    await recordTransactionSettlement(transactionId, settlement, 'MAKSAJA MATTI')
    await recordTransactionSettlement(transactionId, settlement, undefined)

    await expect(readTransactions([transactionId, uniqueId('payment')])).resolves.toEqual([
      { ...payment, reportedPayerName: 'MAKSAJA MATTI', settlement },
    ])
  })

  it('keeps a transaction in the first settlement, also when two are received at once', async () => {
    const transactionId = uniqueId('payment')
    await client.write({ transactionId })
    const other = { organizerId: 'club-1', settlementId: '679' }

    const outcomes = await Promise.allSettled([
      recordTransactionSettlement(transactionId, settlement, 'MAKSAJA MATTI'),
      recordTransactionSettlement(transactionId, other, 'TOINEN'),
    ])

    expect(outcomes.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected'])
    const [first, second] = outcomes[0].status === 'fulfilled' ? [settlement, other] : [other, settlement]
    const stored = await readTransaction(transactionId)
    expect(stored?.settlement).toEqual(first)

    await expect(recordTransactionSettlement(transactionId, second, 'KOLMAS')).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
    })
    await expect(readTransaction(transactionId)).resolves.toEqual(stored)
  })

  it('creates no row where there is none', async () => {
    const transactionId = uniqueId('payment')

    await expect(recordTransactionSettlement(transactionId, settlement, 'MAKSAJA MATTI')).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
    })
    await expect(readTransaction(transactionId)).resolves.toBeUndefined()
  })
})
