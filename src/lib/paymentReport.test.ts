import type {
  JsonDogEvent,
  JsonPaymentTransaction,
  JsonRefundTransaction,
  JsonRegistration,
  PaymentReportRow,
  SettledTransaction,
} from '../types'
import i18next from 'i18next'
import { describe, expect, it } from 'vitest'
import { eventWithStaticDates } from '../__mockData__/events'
import { registrationWithStaticDates } from '../__mockData__/registrations'
import {
  findRefundedPayment,
  missingEventsNote,
  paymentReportSpreadsheetRows,
  paymentReportTotals,
  settlementColumnNotes,
  settlementName,
  toPaymentReportRow,
} from './paymentReport'

const payment = {
  amount: 5000,
  bankReference: '12344',
  createdAt: '2026-05-01T10:00:00.000Z',
  items: [{ amount: 5000, stamp: 'line-1' }],
  payerName: 'Maija Maksaja',
  provider: 'nordea',
  reference: 'event:reg',
  stamp: 'stamp-1',
  status: 'ok',
  statusAt: '2026-05-01T10:01:00.000Z',
  transactionId: 'payment-1',
  type: 'payment',
} satisfies JsonPaymentTransaction & SettledTransaction

const otherPayment = {
  ...payment,
  items: [{ amount: 5000, stamp: 'line-2' }],
  stamp: 'stamp-2',
  transactionId: 'payment-2',
} satisfies JsonPaymentTransaction & SettledTransaction

const refund = {
  amount: 4500,
  createdAt: '2026-06-01T10:00:00.000Z',
  handlingCost: 500,
  items: [{ amount: 4500, stamp: 'line-1' }],
  provider: 'nordea',
  reference: 'event:reg',
  stamp: 'stamp-3',
  status: 'ok',
  statusAt: '2026-06-01T10:01:00.000Z',
  transactionId: 'refund-1',
  type: 'refund',
  user: 'Sirpa Sihteeri',
} satisfies JsonRefundTransaction & SettledTransaction

const event: JsonDogEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
const registration: JsonRegistration = JSON.parse(
  JSON.stringify({ ...registrationWithStaticDates, payer: { name: 'Uusi Maksaja' } })
)

describe('findRefundedPayment', () => {
  it('finds the payment whose line the refund names', () => {
    expect(findRefundedPayment(refund, [refund, otherPayment, payment])).toBe(payment)
  })

  it('finds none when no payment has the line the refund names', () => {
    expect(findRefundedPayment(refund, [refund, otherPayment])).toBeUndefined()
  })

  it.each([
    ['the only settled payment', [payment, { ...otherPayment, status: 'fail' as const }], payment],
    ['none when two payments settled', [payment, otherPayment], undefined],
    ['none when no payment settled', [{ ...payment, status: 'fail' as const }], undefined],
  ])('gives a refund without lines %s', (_name, payments, expected) => {
    expect(findRefundedPayment({ items: undefined }, [refund, ...payments])).toBe(expected)
  })
})

describe('toPaymentReportRow', () => {
  const organizerId = 'club-1'
  const named = { reportedPayerName: 'MAKSAJA MATTI', settlement: { organizerId, settlementId: '678' } }

  it('lists a payment with its event, dog and recorded payer, and nothing else of the entry', () => {
    expect(toPaymentReportRow({ event, organizerId, registration, transaction: payment })).toStrictEqual({
      amount: 5000,
      bankReference: '12344',
      currentPayerName: undefined,
      dogName: registration.dog.name,
      duplicate: undefined,
      event: {
        endDate: event.endDate,
        eventType: event.eventType,
        id: event.id,
        name: event.name,
        names: event.names,
        startDate: event.startDate,
      },
      handlerName: registration.handler?.name,
      payerName: 'Maija Maksaja',
      provider: 'nordea',
      reference: 'event:reg',
      registrationMissing: undefined,
      reportedPayerName: undefined,
      settledAt: '2026-05-01T10:01:00.000Z',
      transactionId: 'payment-1',
      type: 'payment',
    })
  })

  it('marks a payment charged twice', () => {
    const transaction = { ...payment, duplicatePaymentAt: '2026-05-01T10:01:00.000Z' }

    expect(toPaymentReportRow({ event, organizerId, registration, transaction })).toMatchObject({
      amount: 5000,
      duplicate: true,
    })
  })

  it("gives the entry's payer of now apart when the payment records none", () => {
    const transaction = { ...payment, payerName: undefined, user: 'Sirpa Sihteeri' }

    const row = toPaymentReportRow({ event, organizerId, registration, transaction })

    expect(row.payerName).toBeUndefined()
    expect(row.currentPayerName).toBe('Uusi Maksaja')
  })

  it('lists a refund as money out, with the bank reference, id and payer of its payment', () => {
    expect(
      toPaymentReportRow({ event, organizerId, refundedPayment: payment, registration, transaction: refund })
    ).toMatchObject({
      amount: -4500,
      bankReference: '12344',
      handlingCost: 500,
      payerName: 'Maija Maksaja',
      paymentTransactionId: 'payment-1',
      settledAt: '2026-06-01T10:01:00.000Z',
      transactionId: 'refund-1',
      type: 'refund',
    })
  })

  it('names the payer an email refund records, not the one who paid', () => {
    const transaction = { ...refund, payerName: 'Toinen Maksaja', provider: 'email refund' }
    const row = toPaymentReportRow({ event, organizerId, refundedPayment: payment, registration, transaction })

    expect(row.payerName).toBe('Toinen Maksaja')
    expect(row.currentPayerName).toBeUndefined()
    expect(row.paymentTransactionId).toBe('payment-1')
  })

  it("gives the entry's payer of now apart when neither the refund nor its payment records one", () => {
    const refundedPayment = { ...payment, payerName: undefined }
    const row = toPaymentReportRow({ event, organizerId, refundedPayment, registration, transaction: refund })

    expect(row.payerName).toBeUndefined()
    expect(row.currentPayerName).toBe('Uusi Maksaja')
  })

  it('does not take the payer of the payment for the one an email refund went to', () => {
    const transaction = { ...refund, provider: 'email refund' }
    const row = toPaymentReportRow({ event, organizerId, refundedPayment: payment, registration, transaction })

    expect(row.payerName).toBeUndefined()
    expect(row.currentPayerName).toBe('Uusi Maksaja')
    expect(row.bankReference).toBe('12344')
    expect(row.paymentTransactionId).toBe('payment-1')
  })

  it('gives the name Paytrail reported apart from the typed one, on the payment and on its refund', () => {
    const reported = { ...payment, ...named }

    for (const row of [
      toPaymentReportRow({ event, organizerId, registration, transaction: reported }),
      toPaymentReportRow({ event, organizerId, refundedPayment: reported, registration, transaction: refund }),
    ]) {
      expect(row).toMatchObject({ payerName: 'Maija Maksaja', reportedPayerName: 'MAKSAJA MATTI' })
    }
  })

  it("does not give a name reported in another club's settlement, on the payment or on its refund", () => {
    const reported = { ...payment, ...named, settlement: { organizerId: 'club-before', settlementId: '678' } }
    // The refund was settled to the present club, and its payment before the event changed organizer.
    const settledRefund = { ...refund, settlement: { organizerId, settlementId: '679' } }

    for (const row of [
      toPaymentReportRow({ event, organizerId, registration, transaction: reported }),
      toPaymentReportRow({ event, organizerId, refundedPayment: reported, registration, transaction: settledRefund }),
    ]) {
      expect(row.payerName).toBe('Maija Maksaja')
      expect(row.reportedPayerName).toBeUndefined()
    }
  })

  it('does not give the name reported of the payment as the one an email refund went to', () => {
    const row = toPaymentReportRow({
      event,
      organizerId,
      refundedPayment: { ...payment, ...named },
      registration,
      transaction: { ...refund, provider: 'email refund' },
    })

    expect(row.reportedPayerName).toBeUndefined()
  })

  it("keeps the entry's payer of now beside a reported name when no payer is on record", () => {
    const transaction = { ...payment, payerName: undefined, ...named }

    expect(toPaymentReportRow({ event, organizerId, registration, transaction })).toMatchObject({
      currentPayerName: 'Uusi Maksaja',
      reportedPayerName: 'MAKSAJA MATTI',
    })
  })

  it('reads the payer of an older payment from the person it was started as, for it and for its refund', () => {
    const olderPayment = {
      ...payment,
      payerName: undefined,
      user: 'Maija Maksaja',
      userSource: 'registration' as const,
    }
    const rows = [
      toPaymentReportRow({ event, organizerId, registration, transaction: olderPayment }),
      toPaymentReportRow({ event, organizerId, refundedPayment: olderPayment, registration, transaction: refund }),
    ]

    expect(rows.map(({ currentPayerName, payerName }) => ({ currentPayerName, payerName }))).toEqual([
      { currentPayerName: undefined, payerName: 'Maija Maksaja' },
      { currentPayerName: undefined, payerName: 'Maija Maksaja' },
    ])
  })

  it("gives no payer of now when the entry's payer has a blank name", () => {
    const row = toPaymentReportRow({
      event,
      organizerId,
      registration: { dog: registration.dog, payer: { email: 'maksaja@example.com', name: '  ' } },
      transaction: { ...payment, payerName: undefined },
    })

    expect(row.payerName).toBeUndefined()
    expect(row.currentPayerName).toBeUndefined()
  })

  it('names no payment and no recorded payer on a refund whose payment is not known', () => {
    const row = toPaymentReportRow({ event, organizerId, registration, transaction: refund })

    expect(row.amount).toBe(-4500)
    expect(row.bankReference).toBeUndefined()
    expect(row.payerName).toBeUndefined()
    expect(row.paymentTransactionId).toBeUndefined()
  })

  it('marks a row whose entry is missing, and gives no payer of now', () => {
    const transaction = { ...payment, payerName: undefined }

    expect(toPaymentReportRow({ event, organizerId, registration: undefined, transaction })).toStrictEqual({
      ...toPaymentReportRow({ event, organizerId, registration, transaction }),
      currentPayerName: undefined,
      dogName: undefined,
      handlerName: undefined,
      registrationMissing: true,
    })
  })

  it('leaves the handler out of an entry that has none', () => {
    const row = toPaymentReportRow({
      event,
      organizerId,
      registration: { dog: registration.dog },
      transaction: payment,
    })

    expect(row.handlerName).toBeUndefined()
  })
})

describe('paymentReportTotals', () => {
  it('counts and sums payments and refunds in cents, and keeps the handling fees out of the net', () => {
    expect(
      paymentReportTotals([
        { amount: 5000, type: 'payment' },
        { amount: 3550, type: 'payment' },
        { amount: -4500, handlingCost: 500, type: 'refund' },
        { amount: -1000, type: 'refund' },
      ])
    ).toEqual({
      handlingCost: 500,
      net: 3050,
      payments: { amount: 8550, count: 2 },
      refunds: { amount: 5500, count: 2 },
    })
  })

  it('is zero for a month without rows', () => {
    expect(paymentReportTotals([])).toEqual({
      handlingCost: 0,
      net: 0,
      payments: { amount: 0, count: 0 },
      refunds: { amount: 0, count: 0 },
    })
  })
})

describe('missingEventsNote', () => {
  it.each([
    [
      'fi',
      { payments: 1, refunds: 0 },
      'Kuukaudella on lisäksi 1 maksu, jonka koetta ei löydy Koekalenterista. Yhdistystä ei voi päätellä, joten se ei ole mukana tässä raportissa eikä summissa.',
    ],
    [
      'fi',
      { payments: 0, refunds: 2 },
      'Kuukaudella on lisäksi 2 palautusta, joiden koetta ei löydy Koekalenterista. Yhdistystä ei voi päätellä, joten ne eivät ole mukana tässä raportissa eivätkä summissa.',
    ],
    [
      'fi',
      { payments: 2, refunds: 1 },
      'Kuukaudella on lisäksi 2 maksua ja 1 palautus, joiden koetta ei löydy Koekalenterista. Yhdistystä ei voi päätellä, joten ne eivät ole mukana tässä raportissa eivätkä summissa.',
    ],
    [
      'en',
      { payments: 0, refunds: 1 },
      'The month also has 1 refund whose event is not found in Koekalenteri. The organization cannot be determined, so it is left out of this report and its totals.',
    ],
    [
      'en',
      { payments: 1, refunds: 2 },
      'The month also has 1 payment and 2 refunds whose events are not found in Koekalenteri. The organizations cannot be determined, so they are left out of this report and its totals.',
    ],
  ] as const)('counts in %s only the kinds there are: %o', (language, eventMissing, expected) => {
    expect(missingEventsNote(eventMissing, i18next.getFixedT(language))).toBe(expected)
  })

  it('says nothing when no event is missing', () => {
    expect(missingEventsNote({ payments: 0, refunds: 0 }, i18next.getFixedT('fi'))).toBeUndefined()
  })
})

describe('settlementName', () => {
  it.each([
    ['its day', { settledAt: '2026-12-02', settlementReference: null }, 'Maksettu 2.12.2026'],
    [
      'its day and reference',
      { settledAt: '2026-12-02', settlementReference: 'RF123' },
      'Maksettu 2.12.2026, viite RF123',
    ],
    ['the day it was made', { settledAt: null, settlementReference: null }, 'Luotu 1.12.2026, maksupäivä ei tiedossa'],
  ])('names a settlement by %s', (_name, known, expected) => {
    expect(settlementName({ createdAt: '2026-12-01', ...known }, i18next.getFixedT('fi'))).toBe(expected)
  })
})

describe('paymentReportSpreadsheetRows', () => {
  const paid: PaymentReportRow = {
    amount: 5000,
    bankReference: '12344',
    dogName: 'Testikoira',
    event: {
      endDate: '2026-11-08',
      eventType: 'NOME-B',
      id: 'event',
      name: 'Syyskoe',
      names: { en: 'Autumn trial' },
      startDate: '2026-11-07',
    },
    handlerName: 'Olli Ohjaaja',
    payerName: 'Maija Maksaja',
    provider: 'nordea',
    reference: 'event:reg',
    settledAt: '2026-10-31T22:05:00.000Z',
    transactionId: 'payment-1',
    type: 'payment',
  }
  const refunded: PaymentReportRow = {
    ...paid,
    amount: -4550,
    currentPayerName: 'Uusi Maksaja',
    handlingCost: 450,
    payerName: undefined,
    paymentTransactionId: 'payment-1',
    settledAt: '2026-11-30T21:59:59.999Z',
    transactionId: 'refund-1',
    type: 'refund',
  }

  const NONE_MISSING = { payments: 0, refunds: 0 }

  /** The sheet as records by its own header, so that a value under a wrong header fails. */
  const sheet = (rows: PaymentReportRow[], language: 'en' | 'fi' = 'fi') => {
    const [header, ...body] = paymentReportSpreadsheetRows(
      { eventMissing: NONE_MISSING, rows },
      i18next.getFixedT(language),
      language
    )
    return body.map((cells) => Object.fromEntries(cells.map((cell, index) => [header[index], cell])))
  }

  it('writes a payment in euros, at its Finnish time, under the Finnish headers', () => {
    expect(sheet([paid])).toEqual([
      {
        'Alkuperäisen maksun tunnus': undefined,
        'Koekalenterin viite': 'event:reg',
        Koira: 'Testikoira',
        Laji: 'Maksu',
        Maksaja: 'Maija Maksaja',
        'Maksajan nimen lähde': 'Ilmoittautumiselle kirjoitettu maksaja',
        'Maksun tai palautuksen aika': '01.11.2026 00:05',
        Maksutapa: 'Nordea',
        Ohjaaja: 'Olli Ohjaaja',
        'Paytrailin tapahtumatunnus': 'payment-1',
        'Paytrailin viite': '12344',
        'Pidätetty käsittelykulu (€)': undefined,
        'Summa (€)': 50,
        Tapahtuma: 'Syyskoe',
        'Tapahtuman päivä': '7.–8.11.2026',
        Tyyppi: 'NOME-B',
      },
    ])
  })

  it("writes a refund as a negative number and says when the payer is the entry's current one", () => {
    expect(sheet([refunded])).toEqual([
      expect.objectContaining({
        'Alkuperäisen maksun tunnus': 'payment-1',
        Laji: 'Palautus',
        Maksaja: 'Uusi Maksaja',
        'Maksajan nimen lähde': 'Ilmoittautumisen nykyinen maksaja',
        'Maksun tai palautuksen aika': '30.11.2026 23:59',
        'Pidätetty käsittelykulu (€)': 4.5,
        'Summa (€)': -45.5,
      }),
    ])
  })

  describe('the columns that settlement reports fill in (KOE-1527)', () => {
    const settlement = { createdAt: '2026-12-01', settledAt: '2026-12-02', settlementReference: 'RF123' }
    const headersOf = (rows: PaymentReportRow[]) =>
      paymentReportSpreadsheetRows({ rows }, i18next.getFixedT('fi'), 'fi')[0]

    it.each([
      ['fee', 'Paytrailin kulu (€)', { fee: 14.4 }, 0.144],
      ['a fee of zero', 'Paytrailin kulu (€)', { fee: 0 }, 0],
      ['settlement', 'Tilitys', { settlement }, 'Maksettu 2.12.2026, viite RF123'],
      ['payer by Paytrail', 'Maksaja Paytrailin mukaan', { reportedPayerName: 'MAKSAJA MATTI' }, 'MAKSAJA MATTI'],
    ])('has a column for the %s when one row has it, and only that one more', (_name, header, value, written) => {
      expect(headersOf([paid, { ...refunded, ...value }]).filter((name) => !headersOf([paid]).includes(name))).toEqual([
        header,
      ])
      expect(sheet([paid, { ...refunded, ...value }]).slice(0, 2)).toEqual([
        { ...sheet([paid])[0], [header]: undefined },
        { ...sheet([refunded])[0], [header]: written },
      ])
    })

    it('says below the data and the missing events why some rows have no settlement', () => {
      const rows = [paid, { ...refunded, fee: 35, settlement }]
      const eventMissing = { payments: 1, refunds: 0 }

      expect(paymentReportSpreadsheetRows({ eventMissing, rows }, i18next.getFixedT('fi'), 'fi').slice(3)).toEqual([
        [],
        [expect.stringContaining('1 maksu, jonka koetta ei löydy')],
        [
          expect.stringMatching(
            /^Tilityksen tiedot ovat vain niillä riveillä, .* sivulla Maksuraportti, .* Tilitys\.$/
          ),
        ],
      ])
    })

    it('says below the data why some rows have no name', () => {
      const rows = [paid, { ...refunded, reportedPayerName: 'MAKSAJA MATTI' }]

      expect(paymentReportSpreadsheetRows({ rows }, i18next.getFixedT('fi'), 'fi').slice(3)).toEqual([
        [],
        [
          expect.stringMatching(
            /^Sarakkeessa Maksaja Paytrailin mukaan .* raportti on haettu ja Paytrail on ilmoittanut/
          ),
        ],
      ])
    })

    it.each([
      ['nothing without a settlement on any row', [{}, { reportedPayerName: 'MAKSAJA MATTI' }], []],
      ['nothing of the fee when no row has one', [{}, { settlement }], ['Tilityksen tiedot']],
      ['nothing of the fee when every settled row has one', [{}, { fee: 0, settlement }], ['Tilityksen tiedot']],
      [
        'that a settled row may lack the fee',
        [{ settlement }, { fee: 35, settlement }],
        ['Tilityksen tiedot', 'Paytrailin kulu on tyhjä myös'],
      ],
    ])('settlementColumnNotes say %s', (_name, values, expected) => {
      const notes = settlementColumnNotes(
        values.map((value) => ({ ...paid, ...value })),
        i18next.getFixedT('fi')
      )

      expect(notes).toEqual(expected.map((start) => expect.stringMatching(new RegExp(`^${start}`))))
    })
  })

  it('names a payment charged twice, and no source for a payer nobody recorded', () => {
    expect(sheet([{ ...paid, duplicate: true, payerName: undefined }])).toEqual([
      expect.objectContaining({
        Laji: 'Kahteen kertaan veloitettu maksu',
        Maksaja: undefined,
        'Maksajan nimen lähde': undefined,
      }),
    ])
  })

  it.each([
    ['fi', 'Koira', 'Ohjaaja', 'Maksaja', 'Maksajan nimen lähde', 'Summa (€)', 'Ilmoittautumista ei löydy'],
    ['en', 'Dog', 'Handler', 'Payer', "Source of the payer's name", 'Amount (€)', 'Registration not found'],
  ] as const)(
    'says in %s that the entry is missing, and why there is no payer',
    (language, dog, handler, payer, payerSource, amount, notFound) => {
      const missing = { dogName: undefined, handlerName: undefined, registrationMissing: true } as const
      const rows = [
        { ...paid, ...missing },
        { ...refunded, ...missing, currentPayerName: undefined },
      ]

      expect(sheet(rows, language)).toEqual([
        expect.objectContaining({ [amount]: 50, [dog]: notFound, [handler]: notFound, [payer]: 'Maija Maksaja' }),
        expect.objectContaining({
          [amount]: -45.5,
          [dog]: notFound,
          [handler]: notFound,
          [payer]: undefined,
          [payerSource]: notFound,
        }),
      ])
    }
  )

  it('tells of missing events in a text row of its own, an empty row below the data', () => {
    const t = i18next.getFixedT('fi')
    const eventMissing = { payments: 2, refunds: 0 }
    const withNote = paymentReportSpreadsheetRows({ eventMissing, rows: [paid, refunded] }, t, 'fi')
    const without = paymentReportSpreadsheetRows({ eventMissing: NONE_MISSING, rows: [paid, refunded] }, t, 'fi')

    expect(without).toHaveLength(3)
    expect(withNote).toEqual([...without, [], [expect.stringContaining('2 maksua, joiden koetta ei löydy')]])
  })

  it('writes the sheet in English', () => {
    expect(sheet([paid], 'en')).toEqual([expect.objectContaining({ Event: 'Autumn trial', Kind: 'Payment' })])
  })

  it.each([
    ['en', 'Payment method', 'Email + bank transfer'],
    ['fi', 'Maksutapa', 'Sähköposti + tilisiirto'],
  ] as const)(
    'names the email refund in the language of the sheet in %s, and a brand as it is (KOE-1773)',
    (language, header, emailRefund) => {
      expect(sheet([paid, { ...refunded, provider: 'email refund' }], language)).toEqual([
        expect.objectContaining({ [header]: 'Nordea' }),
        expect.objectContaining({ [header]: emailRefund }),
      ])
    }
  )
})
