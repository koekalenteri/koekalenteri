import {
  eventClassStatsFileName,
  eventPaymentReportFileName,
  invitationAttachmentFileName,
  paymentReportFileName,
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
})
