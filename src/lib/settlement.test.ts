import { isOfOtherSettlement, isSettlementReport, readSettlementReport, reportedTransactionId } from './settlement'

const payment = { amount: 4500, transactionId: 'payment-1', type: 'payment' as const }
const otherPayment = { amount: 2555, transactionId: 'payment-2', type: 'payment' as const }
const refund = { amount: 4000, transactionId: 'refund-1', type: 'refund' as const }
const own = [payment, otherPayment, refund]

/** A row as Paytrail's documentation shows one, with only the fields asked for. */
const row = (overrides: Record<string, unknown> = {}) => ({
  amount: 45,
  originalTradeReference: null,
  payerName: 'MAKSAJA MATTI',
  paymentMethodCommission: 0.024,
  paymentMethodFee: 0.12,
  refunditems: [],
  settlementId: 678,
  shopInShopCommission: 0,
  shopInShopCommissionVatAmount: 0,
  transactionId: 'payment-1',
  ...overrides,
})

const nothingUnknown = { amount: 0, count: 0, fee: 0 }

describe('settlement (KOE-1527)', () => {
  describe('isSettlementReport', () => {
    it.each([
      ['no rows', [], true],
      ['rows', [row()], true],
      ['an object', { ...row() }, false],
      ['a list with something else than rows', [row(), 'row'], false],
      ['a list in a list', [[]], false],
      ['a text', '[]', false],
      ['nothing', undefined, false],
    ])('reads %s', (_name, body, expected) => {
      expect(isSettlementReport(body)).toBe(expected)
    })
  })

  it.each([
    ['the same as a number', 678, false],
    ['the same as a text', '678', false],
    ['another', 679, true],
    ['none', null, false],
    ['no text', '', false],
    ['something that is no id', {}, true],
  ])('isOfOtherSettlement reads a row that names %s', (_name, settlementId, expected) => {
    expect(isOfOtherSettlement(row({ settlementId }), '678')).toBe(expected)
  })

  it.each([
    ['an id', 'payment-1', 'payment-1'],
    ['an empty id', '', undefined],
    ['no id', null, undefined],
    ['a number', 5, undefined],
  ])('reportedTransactionId reads %s', (_name, transactionId, expected) => {
    expect(reportedTransactionId(row({ transactionId }))).toBe(expected)
  })

  describe('readSettlementReport', () => {
    it('matches payments and refunds of ours by their id, with the name on a payment only', () => {
      const report = [
        row({ payerName: ' MAKSAJA MATTI ' }),
        row({ amount: 25.55, payerName: ' ', transactionId: 'payment-2' }),
        row({ amount: -40, originalTradeReference: 'payment-1', transactionId: 'refund-1' }),
      ]

      expect(readSettlementReport(report, own)).toEqual({
        depositObstacles: [],
        matched: [
          { amount: 4500, fee: 14.4, reportedPayerName: 'MAKSAJA MATTI', transactionId: 'payment-1' },
          { amount: 2555, fee: 14.4, transactionId: 'payment-2' },
          { amount: -4000, fee: 14.4, transactionId: 'refund-1' },
        ],
        unknown: nothingUnknown,
      })
    })

    it("takes a refund of ours for one, also when Paytrail's amount is positive", () => {
      const report = [row({ amount: 40, originalTradeReference: 'payment-1', transactionId: 'refund-1' })]

      expect(readSettlementReport(report, own)).toMatchObject({
        depositObstacles: [],
        matched: [{ amount: 4000, transactionId: 'refund-1' }],
      })
    })

    it('reads a report without rows', () => {
      expect(readSettlementReport([], [])).toEqual({ depositObstacles: [], matched: [], unknown: nothingUnknown })
    })

    // Several of these are off by a fraction as euros times a hundred.
    it.each([
      [1.1, 110],
      [16.4, 1640],
      [25.55, 2555],
      [1.005, undefined],
      [999999.99, 99999999],
      [Number.POSITIVE_INFINITY, undefined],
      ['45', undefined],
      [null, undefined],
    ])('reads the amount %s as %s cents', (amount, cents) => {
      expect(readSettlementReport([row({ amount })], own).matched[0].amount).toBe(cents)
    })

    it.each([
      ['both parts', 0.55, 0.9, 145],
      ['parts that do not add up exactly', 0.1, 0.2, 30],
      ['parts of a cent', 0.12, 0.024, 14.4],
      ['one part', 0.55, null, 55],
      ['a free one', 0, 0, 0],
      ['none', null, undefined, undefined],
    ])('adds up a fee of %s', (_name, paymentMethodFee, paymentMethodCommission, fee) => {
      const read = readSettlementReport([row({ paymentMethodCommission, paymentMethodFee })], own)

      expect(read.matched[0].fee).toBe(fee)
      expect(read.depositObstacles).toEqual([])
    })

    it('keeps of the rows that are not ours only their number and sums', () => {
      const report = [
        row({ amount: 16.4, transactionId: 'panel-1' }),
        row({ amount: 1.1, transactionId: null }),
        row({ amount: -10, transactionId: 'panel-2' }),
      ]

      expect(readSettlementReport(report, [])).toEqual({
        depositObstacles: [],
        matched: [],
        unknown: { amount: 750, count: 3, fee: 43.2 },
      })
    })

    it.each([
      ['amount', 'no amount', { amount: null }],
      ['amount', 'an amount that is no number', { amount: '45,00' }],
      ['fee', 'a fee that is no number', { paymentMethodFee: '0,12' }],
      ['fee', 'a commission that is no number', { paymentMethodCommission: {} }],
      ['refundItems', 'refunds listed on it', { refunditems: [{ amount: -4, stamp: 'stamp-1' }] }],
      ['refundItems', 'refunds listed as text', { refunditems: 'stamp-1:-4,00' }],
      ['commission', 'a Shop-in-Shop commission', { shopInShopCommission: 0.8 }],
      ['commission', 'the VAT of one', { shopInShopCommissionVatAmount: 0.192 }],
    ])('tells the deposit cannot be computed (%s) of a row with %s, ours or not', (obstacle, _name, overrides) => {
      const report = [row(overrides)]

      expect(readSettlementReport(report, own)).toMatchObject({ depositObstacles: [obstacle], unknown: nothingUnknown })
      expect(readSettlementReport(report, [])).toMatchObject({
        depositObstacles: [obstacle],
        matched: [],
        unknown: { count: 1 },
      })
    })

    it("tells an amount that differs from ours, and keeps Paytrail's", () => {
      expect(readSettlementReport([row({ amount: 44.99 })], own)).toMatchObject({
        depositObstacles: ['difference'],
        matched: [{ amount: 4499 }],
      })
    })

    it('leaves out of the sum a row that may be a payment or a refund', () => {
      const report = [row({ originalTradeReference: 'sale-1', transactionId: 'panel-1' })]

      expect(readSettlementReport(report, own)).toEqual({
        depositObstacles: ['unclearKind'],
        matched: [],
        unknown: { amount: 0, count: 1, fee: 14.4 },
      })
    })

    // Were a refund given its payment's id, taking it for the payment would add 45 euros instead of taking them off.
    it.each([
      ['with a negative amount', { amount: -45 }, [], -4500],
      ['that names its original payment', { originalTradeReference: 'payment-1' }, ['unclearKind'], 0],
    ])(
      "does not take a refund %s for our payment by the payment's id",
      (_name, overrides, depositObstacles, amount) => {
        const read = readSettlementReport([row(), row(overrides)], own)

        expect(read).toMatchObject({ depositObstacles, unknown: { amount, count: 1 } })
        expect(read.matched).toEqual([expect.objectContaining({ amount: 4500, transactionId: 'payment-1' })])
      }
    )

    it('tells a payment or refund that is on two rows, and keeps the first of ours', () => {
      expect(readSettlementReport([row(), row({ payerName: 'TOINEN' })], own)).toMatchObject({
        depositObstacles: ['repeated'],
        matched: [{ reportedPayerName: 'MAKSAJA MATTI', transactionId: 'payment-1' }],
        unknown: nothingUnknown,
      })
      expect(readSettlementReport([row(), row()], [])).toMatchObject({
        depositObstacles: ['repeated'],
        unknown: { count: 2 },
      })
    })

    it('does not take two rows without an id for the same one', () => {
      const report = [row({ transactionId: null }), row({ transactionId: null })]

      expect(readSettlementReport(report, own).depositObstacles).toEqual([])
    })

    it('tells each obstacle once', () => {
      const report = [row({ amount: null }), row({ amount: null, paymentMethodFee: 'x', transactionId: 'payment-2' })]

      expect(readSettlementReport(report, own).depositObstacles).toEqual(['amount', 'fee'])
    })
  })
})
