import type {
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  JsonSettlementRecord,
} from '../../../types'
import { vi } from 'vitest'
import { asJsonConfirmedEvent, asJsonRegistration } from '../../test-utils/helpers'
import { loggedLines } from '../../test-utils/logs'

const mockReadEvent = vi.fn()
const mockReadEventRegistrations = vi.fn()
const mockReadRegistration = vi.fn()
const mockReadSettledTransactions = vi.fn()
const mockReadSettlement = vi.fn()
const mockReadTransactionsByReference = vi.fn()

vi.doMock('../repositories/eventRepository', () => ({ readEvent: mockReadEvent }))
vi.doMock('../repositories/registrationRepository', () => ({
  readEventRegistrations: mockReadEventRegistrations,
  readRegistration: mockReadRegistration,
}))
vi.doMock('../repositories/settlementRepository', () => ({ readSettlement: mockReadSettlement }))
vi.doMock('../repositories/transactionRepository', () => ({
  readSettledTransactions: mockReadSettledTransactions,
  readTransactionsByReference: mockReadTransactionsByReference,
}))

const { getEventPaymentReport, getPaymentReport } = await import('./paymentReport')

const payment = (overrides: Partial<JsonPaymentTransaction> = {}): JsonPaymentTransaction => ({
  amount: 5000,
  bankReference: '12344',
  createdAt: '2026-05-10T10:00:00.000Z',
  items: [{ amount: 5000, stamp: 'line-1' }],
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event-1:reg-1',
  stamp: 'stamp-1',
  status: 'ok',
  statusAt: '2026-05-10T10:01:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
  ...overrides,
})

const refund = (overrides: Partial<JsonRefundTransaction> = {}): JsonRefundTransaction => ({
  amount: 4500,
  createdAt: '2026-11-10T10:00:00.000Z',
  handlingCost: 500,
  items: [{ amount: 4500, stamp: 'line-1' }],
  provider: 'nordea',
  reference: 'event-1:reg-1',
  stamp: 'stamp-2',
  status: 'ok',
  statusAt: '2026-11-10T10:01:00.000Z',
  transactionId: 'refund-1',
  type: 'refund',
  user: 'Sirpa Sihteeri',
  ...overrides,
})

/** The transaction table: the settled rows by time, as the index gives them, and a reference's rows. */
const storeTransactions = (...stored: (JsonPaymentTransaction | JsonRefundTransaction)[]) => {
  mockReadSettledTransactions.mockImplementation(async (from: string, to: string) =>
    stored
      .filter(({ status, statusAt }) => status === 'ok' && statusAt && statusAt >= from && statusAt <= to)
      .toSorted((a, b) => (a.statusAt ?? '').localeCompare(b.statusAt ?? ''))
  )
  mockReadTransactionsByReference.mockImplementation(async (reference: string) =>
    stored.filter((transaction) => transaction.reference === reference)
  )
}

const idsOf = async (organizerId: string, month: string) =>
  (await getPaymentReport(organizerId, month)).rows.map((row) => row.transactionId)

describe('getPaymentReport', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    // The trial is long over when its entry is refunded in November.
    mockReadEvent.mockImplementation(async (id: string) =>
      id === 'event-gone'
        ? undefined
        : asJsonConfirmedEvent({
            endDate: '2026-06-06',
            eventType: 'NOU',
            id,
            name: 'Kevätkoe',
            organizer: { id: id === 'event-other' ? 'club-other' : 'club-1' },
            startDate: '2026-06-06',
          })
    )
    mockReadRegistration.mockImplementation(async (eventId: string, id: string) =>
      asJsonRegistration({
        dog: { name: 'Rekku' },
        eventId,
        handler: { name: 'Olli Ohjaaja' },
        id,
        payer: { name: 'Uusi Maksaja' },
      })
    )
  })

  it.each([
    ['in winter time', '2026-01', '2025-12-31T22:00:00.000Z', '2026-01-31T21:59:59.999Z'],
    ['in summer time', '2026-07', '2026-06-30T21:00:00.000Z', '2026-07-31T20:59:59.999Z'],
    ['as summer time starts', '2026-03', '2026-02-28T22:00:00.000Z', '2026-03-31T20:59:59.999Z'],
    ['as summer time ends', '2026-10', '2026-09-30T21:00:00.000Z', '2026-10-31T21:59:59.999Z'],
  ])('covers the Finnish calendar month %s, its first and last moment included', async (_name, month, first, last) => {
    const beside = (instant: string, ms: number) => new Date(new Date(instant).getTime() + ms).toISOString()
    storeTransactions(
      payment({ statusAt: beside(first, -1), transactionId: 'month before' }),
      payment({ statusAt: first, transactionId: 'first moment' }),
      payment({ statusAt: last, transactionId: 'last moment' }),
      payment({ statusAt: beside(last, 1), transactionId: 'month after' })
    )

    await expect(idsOf('club-1', month)).resolves.toEqual(['first moment', 'last moment'])
  })

  it('lists a refund in the month it settled, months after the trial, with what its payment records', async () => {
    storeTransactions(payment(), refund())

    await expect(getPaymentReport('club-1', '2026-11')).resolves.toEqual({
      eventMissing: { payments: 0, refunds: 0 },
      month: '2026-11',
      organizerId: 'club-1',
      rows: [
        {
          amount: -4500,
          bankReference: '12344',
          dogName: 'Rekku',
          event: {
            endDate: '2026-06-06',
            eventType: 'NOU',
            id: 'event-1',
            name: 'Kevätkoe',
            startDate: '2026-06-06',
          },
          handlerName: 'Olli Ohjaaja',
          handlingCost: 500,
          payerName: 'Maija Maksaja',
          paymentTransactionId: 'payment-1',
          provider: 'nordea',
          reference: 'event-1:reg-1',
          settledAt: '2026-11-10T10:01:00.000Z',
          transactionId: 'refund-1',
          type: 'refund',
        },
      ],
    })
  })

  it('lists both charges of a dog paid for twice and marks the second', async () => {
    storeTransactions(
      payment(),
      payment({
        duplicateOfRegistrationId: 'reg-1',
        duplicatePaymentAt: '2026-05-11T10:00:00.000Z',
        reference: 'event-1:reg-2',
        statusAt: '2026-05-11T10:00:00.000Z',
        transactionId: 'payment-2',
      })
    )

    const { rows } = await getPaymentReport('club-1', '2026-05')

    expect(rows.map(({ duplicate, transactionId }) => ({ duplicate, transactionId }))).toEqual([
      { duplicate: undefined, transactionId: 'payment-1' },
      { duplicate: true, transactionId: 'payment-2' },
    ])
  })

  it("leaves another club's rows out and reads nothing of their entries", async () => {
    storeTransactions(
      payment(),
      payment({ reference: 'event-other:reg-9', transactionId: 'payment-other' }),
      refund({ reference: 'event-other:reg-9', statusAt: '2026-05-20T10:00:00.000Z', transactionId: 'refund-other' })
    )

    await expect(idsOf('club-1', '2026-05')).resolves.toEqual(['payment-1'])
    expect(mockReadRegistration).toHaveBeenCalledTimes(1)
    expect(mockReadRegistration).toHaveBeenCalledWith('event-1', 'reg-1')
    expect(mockReadTransactionsByReference).not.toHaveBeenCalled()
  })

  it("gives the entry's payer of now apart for a payment that records none", async () => {
    storeTransactions(payment({ payerName: undefined }))

    const { rows } = await getPaymentReport('club-1', '2026-05')

    expect(rows).toHaveLength(1)
    expect(rows[0].payerName).toBeUndefined()
    expect(rows[0].currentPayerName).toBe('Uusi Maksaja')
  })

  it("reads an event, an entry and an entry's transactions once each, in the order the rows settled", async () => {
    storeTransactions(
      payment({ statusAt: '2026-11-01T10:00:00.000Z' }),
      refund({ amount: 1000, statusAt: '2026-11-02T10:00:00.000Z', transactionId: 'refund-1' }),
      refund({ amount: 2000, statusAt: '2026-11-03T10:00:00.000Z', transactionId: 'refund-2' })
    )

    await expect(idsOf('club-1', '2026-11')).resolves.toEqual(['payment-1', 'refund-1', 'refund-2'])
    expect(mockReadEvent).toHaveBeenCalledTimes(1)
    expect(mockReadRegistration).toHaveBeenCalledTimes(1)
    expect(mockReadTransactionsByReference).toHaveBeenCalledTimes(1)
  })

  describe('with transactions whose event is gone', () => {
    const lostPayment = payment({
      amount: 7700,
      payerName: 'Liisa Lahjoittaja',
      reference: 'event-gone:reg-7',
      transactionId: 'payment-lost',
    })
    const lostRefund = refund({
      payerName: 'Liisa Lahjoittaja',
      reference: 'event-gone:reg-8',
      statusAt: '2026-05-20T10:00:00.000Z',
      transactionId: 'refund-lost',
    })
    let warnSpy = vi.spyOn(console, 'warn')

    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => warnSpy.mockRestore())

    it('lists the rows it can and counts the payments and the refunds left out', async () => {
      const lostToo = payment({ reference: 'event-gone:reg-9', transactionId: 'payment-lost-too' })
      storeTransactions(lostPayment, payment(), lostToo, lostRefund)

      const report = await getPaymentReport('club-1', '2026-05')

      expect(report.eventMissing).toEqual({ payments: 2, refunds: 1 })
      expect(report.rows.map((row) => row.transactionId)).toEqual(['payment-1'])
      expect(JSON.stringify(report)).not.toMatch(/Liisa|event-gone|-lost|7700/)
    })

    it('answers a month that has nothing else', async () => {
      storeTransactions(lostPayment)

      await expect(getPaymentReport('club-1', '2026-05')).resolves.toEqual({
        eventMissing: { payments: 1, refunds: 0 },
        month: '2026-05',
        organizerId: 'club-1',
        rows: [],
      })
      expect(mockReadRegistration).not.toHaveBeenCalled()
    })

    it('logs their ids for tracing, and no names', async () => {
      storeTransactions(lostPayment, payment(), lostRefund)

      await getPaymentReport('club-1', '2026-05')

      expect(loggedLines(warnSpy)).toEqual([
        expect.objectContaining({
          message: 'payment report left out transactions whose event is missing',
          month: '2026-05',
          transactions: [
            { eventId: 'event-gone', transactionId: 'payment-lost' },
            { eventId: 'event-gone', transactionId: 'refund-lost' },
          ],
        }),
      ])
      expect(JSON.stringify(loggedLines(warnSpy))).not.toMatch(/Liisa|Sirpa|Maija/)
    })

    it('still fails when the read of the event fails', async () => {
      storeTransactions(lostPayment, payment())
      mockReadEvent.mockRejectedValue(new Error('read failed'))

      await expect(getPaymentReport('club-1', '2026-05')).rejects.toThrow('read failed')
    })
  })

  describe('with transactions whose registration is gone', () => {
    let warnSpy = vi.spyOn(console, 'warn')

    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      mockReadRegistration.mockResolvedValue(undefined)
    })
    afterEach(() => warnSpy.mockRestore())

    it('lists the payment and its refund as rows of the club, with what the transactions record', async () => {
      storeTransactions(payment(), refund({ statusAt: '2026-05-20T10:00:00.000Z' }))

      const { eventMissing, rows } = await getPaymentReport('club-1', '2026-05')

      const row = {
        bankReference: '12344',
        event: expect.objectContaining({ id: 'event-1', name: 'Kevätkoe' }),
        payerName: 'Maija Maksaja',
        provider: 'nordea',
        reference: 'event-1:reg-1',
        registrationMissing: true,
      }
      expect(rows).toEqual([
        { ...row, amount: 5000, settledAt: '2026-05-10T10:01:00.000Z', transactionId: 'payment-1', type: 'payment' },
        {
          ...row,
          amount: -4500,
          handlingCost: 500,
          paymentTransactionId: 'payment-1',
          settledAt: '2026-05-20T10:00:00.000Z',
          transactionId: 'refund-1',
          type: 'refund',
        },
      ])
      expect(eventMissing).toEqual({ payments: 0, refunds: 0 })
      expect(mockReadRegistration).toHaveBeenCalledTimes(1)
    })

    it('leaves the payer out when the transaction records none', async () => {
      storeTransactions(payment({ payerName: undefined }))

      const { rows } = await getPaymentReport('club-1', '2026-05')

      expect(rows).toEqual([expect.objectContaining({ amount: 5000, registrationMissing: true })])
      expect(rows[0].payerName).toBeUndefined()
      expect(rows[0].currentPayerName).toBeUndefined()
    })

    it("logs the ids of the club's own for tracing, and no names", async () => {
      storeTransactions(
        payment(),
        refund({ statusAt: '2026-05-20T10:00:00.000Z' }),
        payment({ reference: 'event-other:reg-9', transactionId: 'payment-other' })
      )

      await getPaymentReport('club-1', '2026-05')

      expect(loggedLines(warnSpy)).toEqual([
        expect.objectContaining({
          message: 'payment report lists transactions whose registration is missing',
          month: '2026-05',
          transactions: [
            { eventId: 'event-1', registrationId: 'reg-1', transactionId: 'payment-1' },
            { eventId: 'event-1', registrationId: 'reg-1', transactionId: 'refund-1' },
          ],
        }),
      ])
      expect(JSON.stringify(loggedLines(warnSpy))).not.toMatch(/Maija|Sirpa/)
    })
  })

  it('has no rows for a month without transactions', async () => {
    storeTransactions()

    await expect(getPaymentReport('club-1', '2026-05')).resolves.toEqual({
      eventMissing: { payments: 0, refunds: 0 },
      month: '2026-05',
      organizerId: 'club-1',
      rows: [],
    })
  })

  it.each([
    ['the settled transactions', mockReadSettledTransactions],
    ['an event', mockReadEvent],
    ['a registration', mockReadRegistration],
    ["a refund's payment", mockReadTransactionsByReference],
  ])('fails when the read of %s fails', async (_name, read) => {
    storeTransactions(payment(), refund())
    read.mockRejectedValue(new Error('read failed'))

    await expect(getPaymentReport('club-1', '2026-11')).rejects.toThrow('read failed')
  })

  it("fails when the read of a refund's payment answers nothing", async () => {
    storeTransactions(payment(), refund())
    mockReadTransactionsByReference.mockResolvedValue(undefined)

    await expect(getPaymentReport('club-1', '2026-11')).rejects.toThrow("Transactions of 'event-1:reg-1' were not read")
  })

  it('refuses a month that is none before reading anything', async () => {
    await expect(getPaymentReport('club-1', '2026-13')).rejects.toMatchObject({ status: 400 })
    expect(mockReadSettledTransactions).not.toHaveBeenCalled()
  })
})

describe('getEventPaymentReport', () => {
  const event = asJsonConfirmedEvent({
    endDate: '2026-06-06',
    eventType: 'NOU',
    id: 'event-1',
    name: 'Kevätkoe',
    organizer: { id: 'club-1' },
    startDate: '2026-06-06',
  })
  const entry = (id: string, overrides: Partial<JsonRegistration> = {}) =>
    asJsonRegistration({ dog: { name: `Koira ${id}` }, eventId: 'event-1', id, state: 'ready', ...overrides })

  beforeEach(() => vi.resetAllMocks())

  it('lists the payments and refunds of every entry over the months, in the order they settled', async () => {
    mockReadEventRegistrations.mockResolvedValue([entry('reg-1'), entry('reg-2')])
    storeTransactions(
      payment(),
      refund(),
      payment({ reference: 'event-1:reg-2', statusAt: '2026-06-01T10:00:00.000Z', transactionId: 'payment-2' }),
      payment({ reference: 'event-other:reg-9', transactionId: 'payment-other' })
    )

    const report = await getEventPaymentReport(event)

    expect(report.eventId).toBe('event-1')
    expect(report.rows.map(({ dogName, transactionId }) => [transactionId, dogName])).toEqual([
      ['payment-1', 'Koira reg-1'],
      ['payment-2', 'Koira reg-2'],
      ['refund-1', 'Koira reg-1'],
    ])
    expect(mockReadSettledTransactions).not.toHaveBeenCalled()
  })

  it('lists a refund with what its payment records, as the monthly report does', async () => {
    mockReadEventRegistrations.mockResolvedValue([entry('reg-1')])
    mockReadEvent.mockResolvedValue(event)
    mockReadRegistration.mockResolvedValue(entry('reg-1'))
    storeTransactions(payment(), refund())

    const { rows } = await getEventPaymentReport(event)

    expect(rows[1]).toMatchObject({
      amount: -4500,
      bankReference: '12344',
      handlingCost: 500,
      payerName: 'Maija Maksaja',
      paymentTransactionId: 'payment-1',
    })
    expect(rows[1]).toEqual((await getPaymentReport('club-1', '2026-11')).rows[0])
  })

  it('includes the payments of cancelled and unfinished entries', async () => {
    mockReadEventRegistrations.mockResolvedValue([
      entry('cancelled', { cancelled: true }),
      entry('unfinished', { state: 'creating' }),
    ])
    storeTransactions(
      payment({ reference: 'event-1:cancelled', transactionId: 'payment-1' }),
      payment({
        duplicatePaymentAt: '2026-05-11T10:00:00.000Z',
        reference: 'event-1:unfinished',
        statusAt: '2026-05-11T10:00:00.000Z',
        transactionId: 'payment-2',
      })
    )

    const { rows } = await getEventPaymentReport(event)

    expect(rows.map(({ dogName, duplicate }) => ({ dogName, duplicate }))).toEqual([
      { dogName: 'Koira cancelled', duplicate: undefined },
      { dogName: 'Koira unfinished', duplicate: true },
    ])
  })

  it('leaves out what has moved no money', async () => {
    mockReadEventRegistrations.mockResolvedValue([entry('reg-1')])
    storeTransactions(
      payment({ status: 'new', statusAt: undefined, transactionId: 'new' }),
      payment({ status: 'pending', transactionId: 'pending' }),
      payment({ status: 'fail', transactionId: 'failed' }),
      payment({ transactionId: 'paid' }),
      refund({ status: 'pending', transactionId: 'pending refund' }),
      // An email refund that waits for the customer's account number.
      refund({ provider: 'email refund', statusAt: undefined, transactionId: 'waiting refund' })
    )

    const { rows } = await getEventPaymentReport(event)

    expect(rows.map((row) => row.transactionId)).toEqual(['paid'])
  })

  it('has no rows for an event without entries, and none for one whose entries have no payments', async () => {
    storeTransactions()
    mockReadEventRegistrations.mockResolvedValueOnce([])
    await expect(getEventPaymentReport(event)).resolves.toEqual({ eventId: 'event-1', rows: [] })

    mockReadEventRegistrations.mockResolvedValueOnce([entry('reg-1')])
    await expect(getEventPaymentReport(event)).resolves.toEqual({ eventId: 'event-1', rows: [] })
  })

  it("fails when an entry's transactions are not read, rather than leave them out", async () => {
    mockReadEventRegistrations.mockResolvedValue([entry('reg-1')])
    mockReadTransactionsByReference.mockResolvedValue(undefined)

    await expect(getEventPaymentReport(event)).rejects.toThrow("Transactions of 'event-1:reg-1' were not read")
  })
})

describe('the settlement and the fee of a row (KOE-1527)', () => {
  const event = asJsonConfirmedEvent({ id: 'event-1', name: 'Kevätkoe', organizer: { id: 'club-1' } })
  const settledIn = (settlementId: string, organizerId = 'club-1') => ({ settlement: { organizerId, settlementId } })
  const paidOn = (settledAt: string | null, settlementReference: string | null = null) => ({
    createdAt: '2026-06-01T03:00:00.000Z',
    settledAt,
    settlementReference,
  })
  const record = (
    settlementId: string,
    transactions: JsonSettlementRecord['transactions'],
    overrides: Partial<JsonSettlementRecord> = {}
  ): JsonSettlementRecord => ({
    ...paidOn('2026-06-02', 'RF123'),
    merchantId: '695874',
    organizerId: 'club-1',
    receivedAt: '2026-06-03T09:00:00.000Z',
    settlementId,
    transactions,
    ...overrides,
  })

  /** The settlement table, by its whole key. */
  const storeSettlements = (...stored: JsonSettlementRecord[]) =>
    mockReadSettlement.mockImplementation(async (organizerId: string, settlementId: string) =>
      stored.find((row) => row.organizerId === organizerId && row.settlementId === settlementId)
    )

  /** Both reports of the club's one event, which holds everything of May. */
  const reports = {
    event: () => getEventPaymentReport(event),
    month: () => getPaymentReport('club-1', '2026-05'),
  }
  const settlementsOf = async (report: keyof typeof reports) =>
    (await reports[report]()).rows.map(({ fee, settlement, transactionId }) => ({ fee, settlement, transactionId }))

  beforeEach(() => {
    vi.resetAllMocks()
    const entry = asJsonRegistration({ dog: { name: 'Rekku' }, eventId: 'event-1', id: 'reg-1' })
    mockReadEvent.mockResolvedValue(event)
    mockReadEventRegistrations.mockResolvedValue([entry])
    mockReadRegistration.mockResolvedValue(entry)
  })

  describe.each(['month', 'event'] as const)("in the %s's report", (report) => {
    it('are of its own transaction, by the id, and each settlement is read once', async () => {
      storeTransactions(
        payment(settledIn('678')),
        payment({ ...settledIn('678'), statusAt: '2026-05-11T10:00:00.000Z', transactionId: 'payment-2' }),
        payment({ ...settledIn('678'), statusAt: '2026-05-11T11:00:00.000Z', transactionId: 'payment-3' }),
        refund({ ...settledIn('679'), statusAt: '2026-05-12T10:00:00.000Z' })
      )
      storeSettlements(
        record('678', [
          { amount: 5000, fee: 135, transactionId: 'payment-2' },
          { amount: 5000, fee: 0, transactionId: 'payment-3' },
          { amount: 5000, fee: 55.5, transactionId: 'payment-1' },
        ]),
        record('679', [{ amount: -4500, transactionId: 'refund-1' }], paidOn(null))
      )

      await expect(settlementsOf(report)).resolves.toEqual([
        { fee: 55.5, settlement: paidOn('2026-06-02', 'RF123'), transactionId: 'payment-1' },
        { fee: 135, settlement: paidOn('2026-06-02', 'RF123'), transactionId: 'payment-2' },
        { fee: 0, settlement: paidOn('2026-06-02', 'RF123'), transactionId: 'payment-3' },
        { fee: undefined, settlement: paidOn(null), transactionId: 'refund-1' },
      ])
      expect(mockReadSettlement).toHaveBeenCalledTimes(2)
    })

    it('are of the settlement a payment was in first, when it is in a later one too', async () => {
      storeTransactions(payment(settledIn('678')), payment({ ...settledIn('679'), transactionId: 'payment-2' }))
      storeSettlements(
        record('678', [{ amount: 5000, fee: 55, transactionId: 'payment-1' }]),
        record('679', [
          { amount: 5000, fee: 99, transactionId: 'payment-1' },
          { amount: 5000, fee: 60, transactionId: 'payment-2' },
        ])
      )

      expect((await settlementsOf(report)).map(({ fee }) => fee)).toEqual([55, 60])
    })

    it("are not told of another club's settlement, nor the name it gave, of a payment or its refund", async () => {
      storeTransactions(
        payment({ ...settledIn('678', 'club-before'), reportedPayerName: 'MAKSAJA MATTI' }),
        refund({ statusAt: '2026-05-20T10:00:00.000Z' })
      )
      storeSettlements(
        record('678', [{ amount: 5000, fee: 55, transactionId: 'payment-1' }], { organizerId: 'club-before' })
      )

      const answered = await reports[report]()

      expect(answered.rows.map(({ payerName, transactionId }) => [transactionId, payerName])).toEqual([
        ['payment-1', 'Maija Maksaja'],
        ['refund-1', 'Maija Maksaja'],
      ])
      expect(JSON.stringify(answered)).not.toMatch(/MATTI|RF123|"fee"|"settlement"|club-before/)
      expect(mockReadSettlement).not.toHaveBeenCalled()
    })

    it("have the name the club's own settlement gave beside them, on the payment and on its refund", async () => {
      storeTransactions(
        payment({ ...settledIn('678'), reportedPayerName: 'MAKSAJA MATTI' }),
        refund({ statusAt: '2026-05-20T10:00:00.000Z' })
      )

      const { rows } = await reports[report]()

      expect(rows.map(({ reportedPayerName }) => reportedPayerName)).toEqual(['MAKSAJA MATTI', 'MAKSAJA MATTI'])
    })

    it.each([
      ['the settlement is not there', undefined],
      ['the settlement is without the transaction', record('678', [{ fee: 1, transactionId: 'payment-9' }])],
      ["the settlement's report was never stored", record('678', undefined)],
    ])('are left out when %s', async (_name, stored) => {
      storeTransactions(payment())
      const without = await reports[report]()
      storeTransactions(payment(settledIn('678')))
      storeSettlements(...(stored ? [stored] : []))

      await expect(reports[report]()).resolves.toEqual(without)
      expect(mockReadSettlement).toHaveBeenCalledWith('club-1', '678')
    })

    it('answer nothing new of a payment in no settlement, and read none', async () => {
      storeTransactions(payment())

      const [row] = (await reports[report]()).rows

      expect(row).not.toHaveProperty('fee')
      expect(row).not.toHaveProperty('settlement')
      expect(mockReadSettlement).not.toHaveBeenCalled()
    })

    it('fail the report when the read of the settlement fails, rather than look not fetched', async () => {
      storeTransactions(payment(settledIn('678')))
      mockReadSettlement.mockRejectedValue(new Error('read failed'))

      await expect(reports[report]()).rejects.toThrow('read failed')
    })
  })

  it('logs no name Paytrail reported of a payment whose event or entry is gone', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reported = { ...settledIn('678'), reportedPayerName: 'MAKSAJA MATTI' }
    storeTransactions(
      payment(reported),
      payment({ ...reported, reference: 'event-gone:reg-7', transactionId: 'payment-lost' })
    )
    mockReadEvent.mockImplementation(async (id: string) => (id === 'event-1' ? event : undefined))
    mockReadRegistration.mockResolvedValue(undefined)

    await reports.month()

    expect(loggedLines(warnSpy)).toHaveLength(2)
    expect(JSON.stringify(loggedLines(warnSpy))).not.toMatch(/MATTI|Maija/)
    warnSpy.mockRestore()
  })
})
