import type { DepositObstacle, PaymentReportRow, Settlement, SettlementReportContent } from '../types'
import type { SpreadsheetValue } from './paymentReport'
import i18next from 'i18next'
import {
  depositObstacleTexts,
  isOfOtherSettlement,
  isSettlementReport,
  readSettlementReport,
  reportedTransactionId,
  settlementNotes,
  settlementSpreadsheetRows,
  settlementTotalLines,
  settlementTotals,
  sumOfTransactions,
  toSettlementReportRow,
} from './settlement'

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

const readReport = (report: ReturnType<typeof row>[], transactions: Parameters<typeof readSettlementReport>[1]) =>
  readSettlementReport(report, transactions, '678')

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

      expect(readReport(report, own)).toEqual({
        depositObstacles: [],
        settled: [
          { reportedPayerName: 'MAKSAJA MATTI', transactionId: 'payment-1' },
          { transactionId: 'payment-2' },
          { transactionId: 'refund-1' },
        ],
        transactions: [
          { amount: 4500, fee: 14.4, transactionId: 'payment-1' },
          { amount: 2555, fee: 14.4, transactionId: 'payment-2' },
          { amount: -4000, fee: 14.4, transactionId: 'refund-1' },
        ],
        unknown: nothingUnknown,
      })
    })

    it("takes a refund of ours for one, and its amount as negative, also when Paytrail's is positive", () => {
      const report = [row({ amount: 40, originalTradeReference: 'payment-1', transactionId: 'refund-1' })]

      expect(readReport(report, own)).toMatchObject({
        depositObstacles: [],
        transactions: [{ amount: -4000, transactionId: 'refund-1' }],
      })
    })

    it('tells the deposit cannot be computed of a report without rows', () => {
      expect(readReport([], [])).toEqual({
        depositObstacles: ['empty'],
        settled: [],
        transactions: [],
        unknown: nothingUnknown,
      })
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
      expect(readReport([row({ amount })], own).transactions[0].amount).toBe(cents)
    })

    it.each([
      ['both parts', 0.55, 0.9, 145],
      ['parts that do not add up exactly', 0.1, 0.2, 30],
      ['parts of a cent', 0.12, 0.024, 14.4],
      ['parts of a cent that do not add up exactly', 0.001, 0.002, 0.3],
      ['one part', 0.55, null, 55],
      ['a free one', 0, 0, 0],
    ])('adds up a fee of %s', (_name, paymentMethodFee, paymentMethodCommission, fee) => {
      const read = readReport([row({ paymentMethodCommission, paymentMethodFee })], own)

      expect(read.transactions[0].fee).toBe(fee)
      expect(read.depositObstacles).toEqual([])
    })

    it('tells a payment without a fee, ours or not, and not a refund without one', () => {
      const none = { paymentMethodCommission: undefined, paymentMethodFee: null }

      expect(readReport([row(none)], own).transactions[0].fee).toBeUndefined()
      expect(readReport([row(none)], own).depositObstacles).toEqual(['fee'])
      expect(readReport([row(none)], []).depositObstacles).toEqual(['fee'])
      expect(readReport([row({ ...none, amount: 40, transactionId: 'refund-1' })], own).depositObstacles).toEqual([])
      expect(readReport([row({ ...none, amount: -10 })], []).depositObstacles).toEqual([])
    })

    it.each([
      ['fee', { paymentMethodFee: 'x' }],
      ['commission', { paymentMethodCommission: 'x' }],
    ])('keeps no part of a fee whose %s cannot be read', (_name, overrides) => {
      expect(readReport([row(overrides)], own).transactions[0].fee).toBeUndefined()
    })

    it('adds up fees with parts of a cent exactly', () => {
      const fees = { paymentMethodCommission: null, paymentMethodFee: 0.001 }
      const report = ['panel-1', 'panel-2', 'panel-3'].map((transactionId) => row({ ...fees, transactionId }))

      expect(readReport(report, own).unknown.fee).toBe(0.3)
    })

    it('keeps of the rows that are not ours only their number and sums', () => {
      const report = [
        row({ amount: 16.4, transactionId: 'panel-1' }),
        row({ amount: 1.1, transactionId: null }),
        row({ amount: -10, transactionId: 'panel-2' }),
      ]

      expect(readReport(report, [])).toEqual({
        depositObstacles: [],
        settled: [],
        transactions: [],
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
      ['commission', 'a commission given as text', { shopInShopCommission: '0,80' }],
      ['commission', 'a negative commission', { shopInShopCommission: -0.8 }],
      ['commission', 'the VAT of one', { shopInShopCommissionVatAmount: 0.192 }],
    ])('tells the deposit cannot be computed (%s) of a row with %s, ours or not', (obstacle, _name, overrides) => {
      const report = [row(overrides)]

      expect(readReport(report, own)).toMatchObject({ depositObstacles: [obstacle], unknown: nothingUnknown })
      expect(readReport(report, [])).toMatchObject({
        depositObstacles: [obstacle],
        transactions: [],
        unknown: { count: 1 },
      })
    })

    it.each([
      ['smaller', 44.99, 4499],
      ['larger', 45.01, 4501],
    ])("tells an amount that is %s than ours, and keeps Paytrail's", (_name, amount, cents) => {
      expect(readReport([row({ amount })], own)).toMatchObject({
        depositObstacles: ['difference'],
        transactions: [{ amount: cents }],
      })
    })

    it('matches a payment that is in this settlement already, received again', () => {
      const stored = { ...payment, settlement: { organizerId: 'club-1', settlementId: '678' } }

      expect(readReport([row()], [stored])).toMatchObject({
        depositObstacles: [],
        settled: [{ transactionId: 'payment-1' }],
      })
    })

    it('leaves a payment in the settlement it was in first, and keeps the numbers of this one', () => {
      const stored = { ...payment, settlement: { organizerId: 'club-1', settlementId: '677' } }

      expect(readReport([row()], [stored])).toEqual({
        depositObstacles: ['otherSettlement'],
        settled: [],
        transactions: [{ amount: 4500, fee: 14.4, transactionId: 'payment-1' }],
        unknown: nothingUnknown,
      })
    })

    it('leaves out of the sum a row that may be a payment or a refund', () => {
      const report = [row({ originalTradeReference: 'sale-1', transactionId: 'panel-1' })]

      expect(readReport(report, own)).toEqual({
        depositObstacles: ['unclearKind'],
        settled: [],
        transactions: [],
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
        const read = readReport([row(), row(overrides)], own)

        expect(read).toMatchObject({ depositObstacles, unknown: { amount, count: 1 } })
        expect(read.transactions).toEqual([expect.objectContaining({ amount: 4500, transactionId: 'payment-1' })])
      }
    )

    it('tells a payment or refund that is on two rows, and keeps the first of ours', () => {
      expect(readReport([row(), row({ payerName: 'TOINEN' })], own)).toMatchObject({
        depositObstacles: ['repeated'],
        settled: [{ reportedPayerName: 'MAKSAJA MATTI', transactionId: 'payment-1' }],
        transactions: [{ transactionId: 'payment-1' }],
        unknown: nothingUnknown,
      })
      expect(readReport([row(), row()], [])).toMatchObject({
        depositObstacles: ['repeated'],
        unknown: { count: 2 },
      })
    })

    it('tells our refund that is on two rows, once negative and once positive', () => {
      const report = [-40, 40].map((amount) => row({ amount, transactionId: 'refund-1' }))

      expect(readReport(report, own)).toMatchObject({
        depositObstacles: ['repeated'],
        transactions: [{ amount: -4000 }],
      })
    })

    it('does not take two rows without an id for the same one', () => {
      const report = [row({ transactionId: null }), row({ transactionId: null })]

      expect(readReport(report, own).depositObstacles).toEqual([])
    })

    it('tells each obstacle once', () => {
      const report = [row({ amount: null }), row({ amount: null, paymentMethodFee: 'x', transactionId: 'payment-2' })]

      expect(readReport(report, own).depositObstacles).toEqual(['amount', 'fee'])
    })
  })

  it('sumOfTransactions counts what could not be read, and adds up fees with parts of a cent exactly', () => {
    expect(
      sumOfTransactions([{ amount: 4500, fee: 0.1 }, { amount: -4000, fee: 0.2 }, { fee: 14.4 }, { amount: 100 }])
    ).toEqual({ amount: 600, count: 4, fee: 14.7 })
    expect(sumOfTransactions([])).toEqual(nothingUnknown)
  })

  const reportRow = (type: PaymentReportRow['type'], amount: number): PaymentReportRow => ({
    amount,
    event: { endDate: '2026-06-06', eventType: 'NOU', id: 'event-1', name: 'Kevätkoe', startDate: '2026-06-06' },
    reference: 'event-1:reg-1',
    settledAt: '2026-05-10T10:01:00.000Z',
    transactionId: `${type}-1`,
    type,
  })

  it.each([
    ['the same as ours', 'payment', 4500, 4500, undefined],
    ['the same refund as ours', 'refund', -4000, -4000, undefined],
    ['another than ours', 'payment', 4500, 4400, 4400],
    ['nothing at all', 'payment', 4500, 0, 0],
    ['not readable', 'payment', 4500, undefined, null],
  ] as const)("toSettlementReportRow gives Paytrail's amount when it is %s", (_name, type, own, amount, expected) => {
    const reported = toSettlementReportRow(reportRow(type, own), { amount, fee: 14.4 })

    expect(reported).toEqual({ ...reportRow(type, own), fee: 14.4, reportedAmount: expected })
  })

  describe('settlementTotals', () => {
    const content = (overrides: Partial<SettlementReportContent> = {}): SettlementReportContent => ({
      depositObstacles: [],
      rows: [
        { ...reportRow('payment', 4500), fee: 14.4 },
        { ...reportRow('payment', 2500), fee: 14.4 },
        { ...reportRow('refund', -4000), fee: 14.4 },
      ],
      unknown: nothingUnknown,
      unlisted: nothingUnknown,
      ...overrides,
    })

    it('takes the refunds and the fees off the payments, the fees rounded once', () => {
      // 14 cents each would be 42.
      expect(settlementTotals(content())).toEqual({
        deposit: 2957,
        fees: 43,
        payments: { amount: 7000, count: 2 },
        refunds: { amount: 4000, count: 1 },
      })
    })

    it('has the unlisted and the unknown transactions and their fees in the deposit, and not in the payments', () => {
      const totals = settlementTotals(
        content({
          unknown: { amount: -1000, count: 1, fee: 35 },
          unlisted: { amount: 3000, count: 2, fee: 100.4 },
        })
      )

      expect(totals).toEqual({
        deposit: 4821,
        fees: 179,
        payments: { amount: 7000, count: 2 },
        refunds: { amount: 4000, count: 1 },
      })
    })

    it('has a deposit below zero when more was refunded than paid', () => {
      expect(settlementTotals(content({ rows: [{ ...reportRow('refund', -4000), fee: 35 }] })).deposit).toBe(-4035)
    })

    it('has no deposit for a report without rows, rather than one of zero', () => {
      expect(settlementTotals(content({ depositObstacles: ['empty'], rows: [] }))).toEqual({
        deposit: undefined,
        fees: 0,
        payments: { amount: 0, count: 0 },
        refunds: { amount: 0, count: 0 },
      })
    })

    it("adds up Paytrail's amounts, not ours, and without a deposit", () => {
      const rows = [
        { ...reportRow('payment', 4500), fee: 10, reportedAmount: 4400 },
        { ...reportRow('payment', 2500), fee: 10, reportedAmount: null },
        { ...reportRow('refund', -4000), reportedAmount: -3900 },
      ]

      expect(settlementTotals(content({ depositObstacles: ['amount', 'difference'], rows }))).toEqual({
        deposit: undefined,
        fees: 20,
        payments: { amount: 4400, count: 2 },
        refunds: { amount: 3900, count: 1 },
      })
    })

    it.each<DepositObstacle>([
      'amount',
      'commission',
      'difference',
      'empty',
      'fee',
      'otherSettlement',
      'refundItems',
      'repeated',
      'unclearKind',
    ])('gives no deposit with the obstacle %s', (obstacle) => {
      expect(settlementTotals(content({ depositObstacles: [obstacle] })).deposit).toBeUndefined()
    })
  })

  describe('what the page and the spreadsheet tell', () => {
    const fi = i18next.getFixedT('fi')
    const report = (overrides: Partial<SettlementReportContent> = {}): SettlementReportContent => ({
      depositObstacles: [],
      rows: [
        { ...reportRow('payment', 4500), fee: 14.4 },
        { ...reportRow('refund', -4000), fee: 14.4 },
      ],
      unknown: nothingUnknown,
      unlisted: nothingUnknown,
      ...overrides,
    })
    const notListed = { unknown: { amount: -1000, count: 1, fee: 0 }, unlisted: { amount: 3000, count: 2, fee: 100 } }

    it('settlementTotalLines add up to the deposit, with the transactions that are not listed', () => {
      const lines = settlementTotalLines(report(notListed), fi)

      expect(lines).toEqual([
        { cents: 4500, count: 1, name: 'Maksut' },
        { cents: -4000, count: 1, name: 'Palautukset' },
        { cents: 3000, count: 2, name: 'Koekalenterin tapahtumat, jotka eivät ole luettelossa' },
        { cents: -1000, count: 1, name: 'Tapahtumat, joita ei ole Koekalenterissa' },
        { cents: -129, name: 'Paytrailin kulut' },
        { cents: 2371, name: 'Laskettu tilitys' },
      ])
      const sum = lines.slice(0, -1).reduce((cents, line) => cents + (line.cents ?? 0), 0)
      expect(sum).toBe(lines.at(-1)?.cents)
    })

    it('settlementTotalLines leave out the lines of transactions there are none of, and any minus zero', () => {
      expect(settlementTotalLines(report({ rows: [] }), fi)).toEqual([
        { cents: 0, count: 0, name: 'Maksut' },
        { cents: 0, count: 0, name: 'Palautukset' },
        { cents: 0, name: 'Paytrailin kulut' },
        { cents: 0, name: 'Laskettu tilitys' },
      ])
    })

    it('settlementTotalLines keep the line of transactions whose amounts make zero', () => {
      const lines = settlementTotalLines(report({ unlisted: { amount: 0, count: 2, fee: 0 } }), fi)

      expect(lines).toContainEqual({
        cents: 0,
        count: 2,
        name: 'Koekalenterin tapahtumat, jotka eivät ole luettelossa',
      })
    })

    it('settlementTotalLines give no sum of the fees when none could be read, instead of zero', () => {
      const feesOf = (overrides: Partial<SettlementReportContent>) =>
        settlementTotalLines(report(overrides), fi).find(({ name }) => name === 'Paytrailin kulut')?.cents

      expect(feesOf({ depositObstacles: ['fee'], rows: [reportRow('payment', 4500)] })).toBeUndefined()
      expect(feesOf({ depositObstacles: ['fee'] })).toBe(-29)
      expect(feesOf({ depositObstacles: ['amount'], rows: [{ ...reportRow('payment', 4500), fee: 0 }] })).toBe(0)
    })

    it('settlementNotes explain only the differences there are', () => {
      const paid = report({ rows: [{ ...reportRow('payment', 4500), fee: 35 }] })

      expect(settlementNotes(paid, 'rounding', fi)).toEqual([expect.stringContaining('Vertaa laskettua tilitystä')])
      expect(settlementNotes(report({ ...notListed, depositObstacles: ['repeated'] }), 'rounding', fi)).toEqual([
        expect.stringMatching(
          /^Tilityksessä on 2 Koekalenterin maksua.* Niiden summa on omalla rivillään\. Niistä luetut kulut/
        ),
        expect.stringMatching(
          /^Tilityksessä on 1 tapahtuma, jota ei.* Sen summa on omalla rivillään\. Sen kulu on mukana/
        ),
        expect.stringContaining('sentin osia'),
      ])
    })

    it.each<DepositObstacle>(['amount', 'unclearKind'])(
      'settlementNotes do not say that the amounts are in the sums when one may not be (%s), but tell of the fees',
      (obstacle) => {
        const notes = settlementNotes(report({ ...notListed, depositObstacles: [obstacle] }), 'rounding', fi)

        expect(notes).toEqual([
          expect.stringMatching(/ puutteelliset\. Niistä luetut kulut ovat mukana Paytrailin kuluissa\.$/),
          expect.stringMatching(/ Se ei ole luettelossa\. Sen kulu on mukana Paytrailin kuluissa\.$/),
          expect.stringContaining('sentin osia'),
        ])
      }
    )

    it('settlementNotes tell of the fees that were read when one could not be, and of none where none was', () => {
      const notes = settlementNotes(report({ ...notListed, depositObstacles: ['fee'] }), 'rounding', fi)

      expect(notes).toEqual([
        expect.stringMatching(
          / Niiden summa on omalla rivillään\. Niistä luetut kulut ovat mukana Paytrailin kuluissa\.$/
        ),
        expect.stringMatching(/ Se ei ole luettelossa\. Sen summa on omalla rivillään\.$/),
        expect.stringContaining('sentin osia'),
      ])
    })

    it('depositObstacleTexts say that a missing fee is not in the sum of the fees', () => {
      expect(depositObstacleTexts({ depositObstacles: ['fee'] }, fi)).toEqual([
        expect.stringMatching(/ Se ei ole mukana Paytrailin kuluissa\.$/),
      ])
    })

    const OBSTACLES: DepositObstacle[] = [
      'amount',
      'commission',
      'difference',
      'empty',
      'fee',
      'otherSettlement',
      'refundItems',
      'repeated',
      'unclearKind',
    ]

    it.each(['en', 'fi'] as const)(
      'depositObstacleTexts have a sentence of its own for each reason in %s',
      (language) => {
        const texts = depositObstacleTexts({ depositObstacles: OBSTACLES }, i18next.getFixedT(language))

        expect(new Set(texts)).toHaveLength(OBSTACLES.length)
        for (const text of texts) expect(text).toMatch(/^[A-Z].* .*\.$/)
      }
    )

    const paid: Settlement = {
      createdAt: '2026-12-01',
      receivedAt: '2026-12-03T08:15:00.000Z',
      settledAt: '2026-12-02',
      settlementId: '1',
      settlementReference: 'RF123',
      status: 'received',
    }

    it("settlementSpreadsheetRows give Paytrail's amount and exact fee on every row, and the sums below the data", () => {
      const [header, payment, refunded, blank, ...rest] = settlementSpreadsheetRows(paid, report(), fi, 'fi')
      const valuesOf = (row: SpreadsheetValue[]) =>
        ['Summa (€)', 'Summa Paytrailin mukaan (€)', 'Paytrailin kulu (€)', 'Koekalenterin viite'].map(
          (name) => row[header.indexOf(name)]
        )

      expect(valuesOf(payment)).toEqual([45, 45, 0.144, 'event-1:reg-1'])
      expect(valuesOf(refunded)).toEqual([-40, -40, 0.144, 'event-1:reg-1'])
      expect(blank).toEqual([])
      expect(rest).toEqual([
        ['Maksettu 2.12.2026, viite RF123'],
        ['Raportti haettu Paytrailista 03.12.2026 10:15.'],
        ['Maksut', 1, 45],
        ['Palautukset', 1, -40],
        ['Paytrailin kulut', undefined, -0.29],
        ['Laskettu tilitys', undefined, 4.71],
        [],
        [expect.stringContaining('Vertaa laskettua tilitystä')],
        ['Rivien kulut ovat tarkkoja, ja summa on pyöristetty senttiin.'],
      ])
    })

    it('settlementSpreadsheetRows keep the column of the fee when no row has one', () => {
      const rows = report().rows.map((row) => ({ ...row, fee: undefined }))
      const [header, ...data] = settlementSpreadsheetRows(paid, report({ rows }), fi, 'fi')
      const column = header.indexOf('Paytrailin kulu (€)')

      expect(column).toBeGreaterThan(-1)
      expect(data.slice(0, rows.length).map((row) => row[column])).toEqual([undefined, undefined])
    })

    it('settlementSpreadsheetRows have the name Paytrail reported only when there is one', () => {
      const [payment, refunded] = report().rows
      const named = report({ rows: [{ ...payment, reportedPayerName: 'MAKSAJA MATTI' }, refunded] })
      const [header, first, second, ...rest] = settlementSpreadsheetRows(paid, named, fi, 'fi')
      const column = header.indexOf('Maksaja Paytrailin mukaan')

      expect([first[column], second[column]]).toEqual(['MAKSAJA MATTI', undefined])
      expect(rest.at(-1)).toEqual([expect.stringMatching(/^Sarakkeessa Maksaja Paytrailin mukaan on nimi vain/)])
      expect(settlementSpreadsheetRows(paid, report(), fi, 'fi')[0]).not.toContain('Maksaja Paytrailin mukaan')
    })

    it("settlementSpreadsheetRows give Paytrail's differing amount beside ours, and the reasons for no deposit", () => {
      const rows = [
        { ...reportRow('payment', 4500), reportedAmount: 4400 },
        { ...reportRow('payment', 2500), reportedAmount: null },
      ]
      const sheet = settlementSpreadsheetRows(
        { ...paid, receivedAt: undefined },
        report({ depositObstacles: ['amount', 'difference'], rows }),
        fi,
        'fi'
      )

      expect(sheet[1]).toEqual(expect.arrayContaining([45, 44]))
      expect(sheet[2]).toEqual(expect.arrayContaining([25, 'summaa ei voi lukea']))
      expect(sheet.slice(3)).toEqual([
        [],
        ['Maksettu 2.12.2026, viite RF123'],
        ['Maksut', 2, 44],
        ['Palautukset', 0, 0],
        ['Paytrailin kulut', undefined, 0],
        ['Laskettu tilitys', undefined, 'Ei voi laskea'],
        [],
        ['Tilityksen summaa ei voi laskea. Tarkista se Paytrailin omasta tilitysraportista.'],
        [expect.stringContaining('jonka summaa ei voinut lukea')],
        [expect.stringContaining('eri kuin Koekalenterissa')],
      ])
    })
  })
})
