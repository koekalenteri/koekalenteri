import {
  eventClassStatsFileName,
  eventPaymentReportFileName,
  invitationAttachmentFileName,
  paymentReportFileName,
  settlementReportFileName,
  startListFileName,
} from './fileName'

describe('fileName', () => {
  it('formats an invitation attachment name using its first class date and class', () => {
    expect(
      invitationAttachmentFileName({
        class: 'ALO',
        dates: [{ date: '2023-02-03' }],
        eventType: 'NOU',
        invitationAttachment: 'attachment-key',
        startDate: '2023-02-01',
      })
    ).toBe('koekutsu-20230203-NOU-ALO.pdf')
  })

  it('formats a start list name using the event date and type', () => {
    expect(startListFileName({ eventType: 'NOME-B', startDate: '2023-02-01' })).toBe(
      'starttilista-20230201-NOME-B.xlsx'
    )
  })

  it('names the class export after its season', () => {
    expect(eventClassStatsFileName(2025)).toBe('kokeet-luokittain-2025.xlsx')
  })

  it("names an event's payment report after its day and type (KOE-1527)", () => {
    expect(eventPaymentReportFileName({ eventType: 'NOME-B', startDate: '2026-11-07' })).toBe(
      'maksut-20261107-NOME-B.xlsx'
    )
  })

  it.each([
    ['Hämeen Noutajat ry', 'maksut-Hämeen-Noutajat-ry-2026-11.xlsx'],
    [' Noutajat / Lahti: "1" ', 'maksut-Noutajat-Lahti-1-2026-11.xlsx'],
    ['', 'maksut-2026-11.xlsx'],
    // The ä typed as an a and a combining mark is still one letter of the name.
    ['Ha\u0308meen Noutajat', 'maksut-Hämeen-Noutajat-2026-11.xlsx'],
  ])('names the payment report after the club "%s" and the month (KOE-1527)', (organizerName, expected) => {
    expect(paymentReportFileName(organizerName, '2026-11')).toBe(expected)
  })

  it.each([
    ['the day it was paid', '2026-12-02', '2026-12-02'],
    ['the Finnish day of a moment', '2026-12-01T22:30:00.000Z', '2026-12-02'],
    ['the day it was made when it is not paid', null, '2026-12-01'],
  ])("names a settlement's report after %s (KOE-1527)", (_name, settledAt, day) => {
    const settlement = { createdAt: '2026-12-01', settledAt, settlementReference: null }

    expect(settlementReportFileName('Hämeen Noutajat ry', settlement)).toBe(`tilitys-Hämeen-Noutajat-ry-${day}.xlsx`)
  })

  it('tells settlements of the same day apart by the reference (KOE-1527)', () => {
    const settlement = { createdAt: '2026-12-01', settledAt: '2026-12-02', settlementReference: 'RF12 / 0215' }

    expect(settlementReportFileName('Noutajat', settlement)).toBe('tilitys-Noutajat-2026-12-02-RF12-0215.xlsx')
  })
})
