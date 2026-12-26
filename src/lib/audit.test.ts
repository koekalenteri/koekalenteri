import type { AuditRecord, JsonAuditRecord } from '../types'
import type { AuditMessage } from './audit'
import i18next from 'i18next'
import { i18nInitOptions } from '../i18n/config'
import { registerFormatters } from '../i18n/formatters'
import { legacyDayValue } from '../test-utils/finnishDays'
import {
  auditLabelParams,
  auditUser,
  duplicatePaymentAudit,
  duplicatePaymentOfOtherAudit,
  EVENT_FIELD_LABELS,
  emailBlockedAudit,
  emailDeliveryFailedAudit,
  emailFailedAudit,
  emailSentAudit,
  emailSubjectAuditKey,
  emailsSentAudit,
  eventChangedAudit,
  eventCopiedFromAudit,
  eventCopiedToAudit,
  eventCreatedAudit,
  eventDeletedAudit,
  eventSavedAudit,
  formatAuditDetail,
  formatAuditMessage,
  formatAuditRow,
  groupChangeAudit,
  internalNotesChangedAudit,
  invitationAwaitingPaymentAudit,
  mergeAuditTrail,
  paymentAudit,
  refundAudit,
  refundPaytrailFailedAudit,
  registrationAddedAudit,
  registrationCancelledAudit,
  registrationConfirmedAudit,
  registrationCreatedAudit,
  registrationDaysMismatchAudit,
  resultRecomputedAudit,
  resultSavedAudit,
  resultSentToKennelliittoAudit,
  resultsPublishedAudit,
  startListAudit,
  startNumberMovedAudit,
  startNumberPublishedAudit,
  startNumberReleasedAudit,
  startNumberSavedAudit,
  startNumbersEnteredAudit,
  startNumbersPublishedAudit,
} from './audit'
import { EMAIL_REFUND_PROVIDER, getProviderName, PROVIDER_NAMES } from './payment'

describe('auditUser', () => {
  it('names an authenticated user without a source', () => {
    expect(auditUser({ name: 'Test User' })).toEqual({ user: 'Test User' })
  })

  it('carries the source of a name taken from the registration', () => {
    expect(auditUser({ name: 'Payer Name', source: 'registration' })).toEqual({
      user: 'Payer Name',
      userSource: 'registration',
    })
  })
})

describe('mergeAuditTrail', () => {
  const record = (timestamp: string, messageKey: string): AuditRecord => ({
    auditKey: 'event:event-1',
    messageKey,
    timestamp: new Date(timestamp),
    user: 'admin',
  })

  it('merges, orders, and deduplicates audit records', () => {
    const newer = record('2026-07-14T12:01:00.000Z', 'audit.messages.eventSaved')
    const older = record('2026-07-14T12:00:00.000Z', 'audit.messages.eventCreated')

    expect(mergeAuditTrail([newer], [older, newer])).toEqual([newer, older])
  })
})

describe('groupChangeAudit', () => {
  const dayGroup = {
    date: legacyDayValue('2024-08-02T21:00:00.000Z'),
    key: '2024-08-02-ip',
    number: 2,
    time: 'ip' as const,
  }

  it('gives a move its groups as parts and its reason as a key, and no text of its own (KOE-1511)', () => {
    expect(groupChangeAudit(dayGroup, { key: 'reserve', number: 1 }, 'move')).toEqual({
      messageKey: 'audit.messages.groupChanged',
      messageParams: {
        fromDate: '2024-08-03',
        fromNumber: 2,
        fromTimeKey: 'audit.time.ip',
        reasonKey: 'audit.groupReason.move',
        toGroupKey: 'eventManagement.participantSelection.registered',
        toNumber: 1,
      },
    })
  })

  it('writes no row for a group that only has its key respelled (KOE-1541)', () => {
    const utcKeyed = {
      date: legacyDayValue('2026-08-14T21:00:00.000Z'),
      key: '2026-08-14-ap',
      number: 2,
      time: 'ap' as const,
    }

    expect(groupChangeAudit(utcKeyed, { ...utcKeyed, key: '2026-08-15-ap' }, 'consequence')).toBeUndefined()
    expect(groupChangeAudit(utcKeyed, { ...utcKeyed, key: '2026-08-15-ap', number: 3 }, 'consequence')).toBeDefined()
  })

  it('names the first placement without a previous group', () => {
    expect(groupChangeAudit(undefined, { key: 'cancelled', number: 3 }, 'automatic')).toEqual({
      messageKey: 'audit.messages.groupSet',
      messageParams: {
        reasonKey: 'audit.groupReason.automatic',
        toGroupKey: 'eventManagement.participantSelection.cancelled',
        toNumber: 3,
      },
    })
  })

  it('leaves out what a group does not have', () => {
    expect(groupChangeAudit(undefined, { key: 'kp', number: 4 })).toEqual({
      messageKey: 'audit.messages.groupSet',
      messageParams: { toNumber: 4 },
    })
  })

  // A guard: no row when neither side names a group; today's callers always pass one (KOE-1511).
  it('writes no row when neither side has a group', () => {
    expect(groupChangeAudit(undefined, undefined, 'move')).toBeUndefined()
  })

  it('names a registration left without a group by the group it had', () => {
    expect(groupChangeAudit({ key: 'reserve', number: 1 }, undefined, 'consequence')).toEqual({
      messageKey: 'audit.messages.groupRemoved',
      messageParams: {
        fromGroupKey: 'eventManagement.participantSelection.registered',
        fromNumber: 1,
        reasonKey: 'audit.groupReason.consequence',
      },
    })
  })
})

describe('startNumberSavedAudit', () => {
  it.each([
    [4, undefined, 'audit.messages.startNumberSaved', { number: 4 }],
    [4, 4, 'audit.messages.startNumberSaved', { number: 4 }],
    [13, 9, 'audit.messages.startNumberChanged', { number: 13, previous: 9 }],
  ])('saves %s over %s as %s', (number, previous, messageKey, messageParams) => {
    expect(startNumberSavedAudit(number, previous)).toEqual({ messageKey, messageParams })
  })
})

describe('startNumbersPublishedAudit', () => {
  it.each([
    [true, {}, 'audit.messages.startNumbersPublished', undefined],
    [false, {}, 'audit.messages.startNumbersHidden', undefined],
    [true, { eventClass: 'ALO' }, 'audit.messages.classStartNumbersPublished', { eventClass: 'ALO' }],
    [false, { date: '2026-09-12' as const }, 'audit.messages.startNumbersHiddenDay', { date: '2026-09-12' as const }],
    [
      true,
      { date: '2026-09-12' as const, eventClass: 'ALO', time: 'ap' },
      'audit.messages.classStartNumbersPublishedDay',
      { date: '2026-09-12' as const, eventClass: 'ALO', timeKey: 'audit.time.ap' },
    ],
    [
      false,
      { date: '2026-09-12' as const, eventClass: 'ALO' },
      'audit.messages.classStartNumbersHiddenDay',
      { date: '2026-09-12' as const, eventClass: 'ALO' },
    ],
  ])('published %s in %j', (published, scope, messageKey, messageParams) => {
    expect(startNumbersPublishedAudit(published, scope)).toEqual({
      messageKey,
      ...(messageParams ? { messageParams } : {}),
    })
  })
})

describe('emailDeliveryFailedAudit', () => {
  it('keeps the template and the reason as details', () => {
    expect(
      emailDeliveryFailedAudit({ email: 'a@example.com', reason: 'abuse', status: 'complaint', template: 'picked' })
    ).toEqual({
      details: [
        {
          detailKey: 'audit.details.emailTemplate',
          detailParams: { template: 'picked', templateKey: 'emailTemplate.picked' },
        },
        { detailKey: 'audit.details.deliveryReason', detailParams: { reason: 'abuse' } },
      ],
      messageKey: 'audit.messages.emailDeliveryFailed',
      messageParams: { email: 'a@example.com', statusKey: 'audit.deliveryStatus.complaint' },
    })
  })

  it('has no details without a template or a reason', () => {
    expect(emailDeliveryFailedAudit({ email: 'a@example.com', status: 'bounce' })).not.toHaveProperty('details')
  })
})

describe('emailSubjectAuditKey', () => {
  it('names a registration email by its subject for the context', () => {
    expect(emailSubjectAuditKey('')).toBe('registration.email.subject')
    expect(emailSubjectAuditKey('cancel')).toBe('registration.email.subject_cancel')
  })
})

describe('registrationCancelledAudit', () => {
  it.each([
    ['a predefined reason by its key', 'dog-heat', { reasonKey: 'registration.cancelReason.dog-heat' }],
    ["the entrant's own words as written", 'auto hajosi', { reason: 'auto hajosi' }],
    ['a missing reason by its key', undefined, { reasonKey: 'audit.reasonMissing' }],
  ])('names %s', (_case, cancelReason, messageParams) => {
    expect(registrationCancelledAudit(cancelReason)).toEqual({
      messageKey: 'audit.messages.registrationCancelled',
      messageParams,
    })
  })
})

describe('refundPaytrailFailedAudit', () => {
  it("keeps Paytrail's own words, or names a missing one by a key", () => {
    expect(refundPaytrailFailedAudit(400, 'Revert failed')).toEqual({
      messageKey: 'audit.messages.refundPaytrailFailed',
      messageParams: { error: 'Revert failed', status: 400 },
    })
    expect(refundPaytrailFailedAudit(500)).toEqual({
      messageKey: 'audit.messages.refundPaytrailFailed',
      messageParams: { errorKey: 'audit.unknownError', status: 500 },
    })
  })
})

describe('resultSavedAudit', () => {
  it.each([
    [false, 'audit.messages.resultSaved'],
    [true, 'audit.messages.resultChanged'],
  ])('changed %s without a result text', (changed, messageKey) => {
    expect(resultSavedAudit(changed, '')).toEqual({ messageKey })
  })

  it.each([
    [false, 'audit.messages.resultSavedDetail'],
    [true, 'audit.messages.resultChangedDetail'],
  ])('changed %s with a result text', (changed, messageKey) => {
    expect(resultSavedAudit(changed, 'HYV, 20 p')).toEqual({ messageKey, messageParams: { result: 'HYV, 20 p' } })
  })
})

/** The changes of an event edit, as getEventAuditMessages writes them. */
const eventNameChange = { field: 'name', labelKey: 'event.name', next: { text: 'b' }, previous: { text: 'a' } }
const classPlacesChange = {
  field: 'classes.0.places',
  labelKey: 'audit.fields.classPlaces',
  labelParams: { eventClass: 'VOI', eventDate: '2026-09-18T21:00:00.000Z' },
  next: { text: '6' },
  previous: { text: '5' },
}

/** Every message, built as a lambda builds it. */
const groupRow = (...args: Parameters<typeof groupChangeAudit>): AuditMessage => {
  const row = groupChangeAudit(...args)
  if (!row) throw new Error('the change names no group')
  return row
}

const dayGroup = {
  date: legacyDayValue('2024-08-02T21:00:00.000Z'),
  key: '2024-08-02-ip',
  number: 2,
  time: 'ip' as const,
}
const kpGroup = {
  date: legacyDayValue('2024-08-02T21:00:00.000Z'),
  key: '2024-08-02-kp',
  number: 4,
  time: 'kp' as const,
}

const messages: Array<[string, AuditMessage & Pick<JsonAuditRecord, 'changes'>]> = [
  ['startNumberPublished', startNumberPublishedAudit(1)],
  ['startNumberReleased', startNumberReleasedAudit(2)],
  ['startNumberSaved', startNumberSavedAudit(3)],
  ['startNumberChanged', startNumberSavedAudit(3, 2)],
  ['startNumbersPublished', startNumbersPublishedAudit(true)],
  ['classStartNumbersPublished', startNumbersPublishedAudit(true, { eventClass: 'ALO' })],
  ['startNumbersHiddenDay', startNumbersPublishedAudit(false, { date: '2026-09-12' as const })],
  ['startNumbersPublishedDay', startNumbersPublishedAudit(true, { date: '2026-09-12' as const, time: 'kp' })],
  ['startNumbersHidden', startNumbersPublishedAudit(false)],
  ['classStartNumbersHidden', startNumbersPublishedAudit(false, { eventClass: 'ALO' })],
  ['classStartNumbersHiddenDay', startNumbersPublishedAudit(false, { date: '2026-09-12' as const, eventClass: 'ALO' })],
  [
    'classStartNumbersPublishedDay',
    startNumbersPublishedAudit(true, { date: '2026-09-12' as const, eventClass: 'ALO', time: 'ip' }),
  ],
  ['classResultsPublishedDay', resultsPublishedAudit(true, { date: '2026-09-12' as const, eventClass: 'ALO' })],
  ['classResultsHiddenDay', resultsPublishedAudit(false, { date: '2026-09-12' as const, eventClass: 'ALO' })],
  ['resultsPublishedDay', resultsPublishedAudit(true, { date: '2026-09-12' as const })],
  ['resultsHiddenDay', resultsPublishedAudit(false, { date: '2026-09-12' as const })],
  ['startNumbersEntered', startNumbersEnteredAudit(5)],
  ['startNumbersEntered (one)', startNumbersEnteredAudit(1)],
  ['startNumbersEnteredClass', startNumbersEnteredAudit(1, 'AVO')],
  ['emailSentTo', emailSentAudit('emailTemplate.invitation', ['a@example.com', 'b@example.com'])],
  ['emailFailedTo', emailFailedAudit('emailTemplate.invitation', ['a@example.com'])],
  ['emailBlocked', emailBlockedAudit(4)],
  ['emailBlocked (one)', emailBlockedAudit(1)],
  ['emailDeliveryFailed', emailDeliveryFailedAudit({ email: 'a@example.com', status: 'bounce' })],
  ['emailDeliveryFailed (complaint)', emailDeliveryFailedAudit({ email: 'a@example.com', status: 'complaint' })],
  ['groupChanged', groupRow(dayGroup, { key: 'reserve', number: 1 }, 'move')],
  ['groupChanged (consequence)', groupRow(dayGroup, { ...dayGroup, number: 1 }, 'consequence')],
  ['groupChanged (no reason)', groupRow(kpGroup, { key: 'cancelled', number: 5 })],
  ['groupSet', groupRow(undefined, { key: 'reserve', number: 2 }, 'automatic')],
  ['groupRemoved', groupRow({ key: 'cancelled', number: 2 }, undefined, 'consequence')],
  ['registrationCreated', registrationCreatedAudit()],
  ['registrationAdded', registrationAddedAudit()],
  ['registrationConfirmed', registrationConfirmedAudit()],
  ['registrationCancelled', registrationCancelledAudit('dog-heat')],
  ['registrationCancelled (no reason)', registrationCancelledAudit()],
  ['registrationDaysOutsideEvent', registrationDaysMismatchAudit('1.1.2030')],
  ['registrationDaysOutsideClass', registrationDaysMismatchAudit('1.1.2030, 2.1.2030', 'ALO')],
  ['invitationAwaitingPayment', invitationAwaitingPaymentAudit()],
  ['internalNotesChanged', internalNotesChangedAudit()],
  ['payment', paymentAudit('payment', 'Nordea', '19,00 €')],
  ['paymentFailed', paymentAudit('paymentFailed', 'Nordea', '19,00 €')],
  ['refund', paymentAudit('refund', 'Nordea', '19,00 €')],
  ['refundFailed', paymentAudit('refundFailed', 'Nordea', '19,00 €')],
  ['refundPending', paymentAudit('refundPending', 'Nordea', '19,00 €')],
  ['refundWithPayer', refundAudit('refund', 'Nordea', '19,00 €', 'Maija Maksaja')],
  ['refundPendingWithPayer', refundAudit('refundPending', 'Nordea', '19,00 €', 'Maija Maksaja')],
  ['refund (no payer known)', refundAudit('refund', 'Nordea', '19,00 €')],
  ['paymentDuplicate', duplicatePaymentAudit('Nordea', '19,00 €', 'reg-2')],
  ['paymentDuplicateOther', duplicatePaymentOfOtherAudit('Nordea', '19,00 €', 'reg-1')],
  ['refundPaytrailFailed', refundPaytrailFailedAudit(400, 'Revert failed')],
  ['refundPaytrailFailed (no error)', refundPaytrailFailedAudit(500)],
  ['resultSaved', resultSavedAudit(false, '')],
  ['resultChangedDetail', resultSavedAudit(true, 'HYV, 20/30 p')],
  ['eventCopiedTo', eventCopiedToAudit('test', 'copy-1')],
  ['eventCopiedFrom', eventCopiedFromAudit('prod', 'source-1')],
  ['eventCreated', eventCreatedAudit()],
  ['eventDeleted', eventDeletedAudit()],
  ['eventSaved', eventSavedAudit()],
  ['changed', eventChangedAudit([eventNameChange])],
  ['changed (class places)', eventChangedAudit([classPlacesChange, eventNameChange])],
  ['startListPublished', startListAudit(true)],
  ['startListHidden', startListAudit(false)],
  ['classStartListPublished', startListAudit(true, 'ALO')],
  ['classStartListHidden', startListAudit(false, 'ALO')],
  ['emailSent', emailsSentAudit({ failed: [], ok: ['a@example.com'], registrations: [], template: 'picked' })],
  [
    'classEmailSent',
    emailsSentAudit({
      failed: ['b@example.com'],
      ok: ['a@example.com'],
      registrations: [{ class: 'ALO' }, { class: 'ALO' }],
      template: 'invitation',
    }),
  ],
  // KOE-674: an own class is a class like any other, never the whole event.
  [
    'classEmailSent (own class)',
    emailsSentAudit({ failed: [], ok: ['a@example.com'], registrations: [{ class: 'DERBY' }], template: 'picked' }),
  ],
]

const i18n = i18next.createInstance()
const fi = () => i18n.getFixedT('fi')
const en = () => i18n.getFixedT('en')

beforeAll(async () => {
  await i18n.init({ ...i18nInitOptions(), debug: false, lng: 'fi' })
  registerFormatters(i18n)
})

describe('emailsSentAudit (KOE-674)', () => {
  it('names an own class as the class the mail went to, never the whole event', () => {
    expect(
      emailsSentAudit({ failed: [], ok: ['a@example.com'], registrations: [{ class: 'DERBY' }], template: 'picked' })
    ).toMatchObject({ messageKey: 'audit.messages.classEmailSent', messageParams: { eventClass: 'DERBY' } })
  })
})

describe('each audit message', () => {
  it.each(messages)('%s stores a key and no text of its own (KOE-1511)', (_name, row) => {
    expect(row.messageKey).toEqual(expect.any(String))
    expect(row).not.toHaveProperty('message')
  })

  // Not `exists`, which would find the Finnish fallback for English.
  it.each(messages)('%s names keys that both languages have', (_name, { messageKey, messageParams = {} }) => {
    const keys = [
      messageKey,
      ...Object.entries(messageParams)
        .filter(([name]) => name.endsWith('Key'))
        .map(([, value]) => value),
    ]
    for (const key of keys) {
      expect(i18n.getResource('fi', 'translation', String(key))).toEqual(expect.any(String))
      expect(i18n.getResource('en', 'translation', String(key))).toEqual(expect.any(String))
    }
  })

  // The keys exist; the parameters must also be the ones each translation names, or i18next leaves
  // the placeholder in the text.
  it.each(messages)('%s fills every placeholder in both languages', (_name, row) => {
    for (const t of [fi(), en()]) {
      const text = formatAuditRow(t, row)
      expect(text).not.toMatch(/\{\{|\}\}/)
      expect(text).not.toBe(t('audit.unknown', { key: row.messageKey }))
    }
  })
})

describe('formatAuditMessage', () => {
  it.each([
    [groupRow(dayGroup, { key: 'reserve', number: 1 }, 'move'), 'Ryhmä: la 3.8. ip #2 -> Ilmoittautuneet #1 siirto'],
    [
      groupRow(
        { date: legacyDayValue('2026-10-31T22:00:00.000Z'), key: '2026-11-01-ap', number: 3, time: 'ap' },
        { key: 'reserve', number: 1 },
        'move'
      ),
      'Ryhmä: su 1.11. ap #3 -> Ilmoittautuneet #1 siirto',
    ],
    [groupRow(kpGroup, { key: 'cancelled', number: 5 }), 'Ryhmä: la 3.8. kp #4 -> Peruneet #5'],
    [groupRow({ key: 'reserve', number: 1 }, undefined, 'consequence'), 'Ryhmä: Ilmoittautuneet #1 poistettu seuraus'],
    [
      startNumbersPublishedAudit(true, { date: '2026-09-14' as const, time: 'ip' }),
      'Starttinumerot julkaistu ma 14.9. ip',
    ],
    [
      resultsPublishedAudit(true, { date: '2026-09-12' as const, eventClass: 'ALO' }),
      'ALO tulokset julkaistu la 12.9.',
    ],
    [registrationCancelledAudit('dog-heat'), 'Ilmoittautuminen peruttiin, syy: Koiran juoksut'],
    [resultSentToKennelliittoAudit(), 'Lähetti tuloksen Omakoiraan'],
    [
      resultSentToKennelliittoAudit(63.75),
      'Lähetti tuloksen Omakoiraan pisteillä 0, koska Omakoira ei ottanut vastaan pisteitä 63,75. Pisteet kirjataan Omakoiraan käsin.',
    ],
    [registrationCancelledAudit(), 'Ilmoittautuminen peruttiin, syy: (ei täytetty)'],
    [refundPaytrailFailedAudit(500), 'Maksun palautus epäonnistui Paytrailissa (500): Tuntematon virhe'],
    [
      refundAudit('refund', 'Nordea', '19,00 €', 'Maija Maksaja'),
      'Palautus (Nordea), 19,00 €, maksajaksi merkitty: Maija Maksaja',
    ],
    // A row written before the payer was kept, or without one, reads as it always did (KOE-1765).
    [refundAudit('refund', 'Nordea', '19,00 €'), 'Palautus (Nordea), 19,00 €'],
    [refundAudit('refundPending', 'Nordea', '19,00 €'), 'Palautus on kesken (Nordea), 19,00 €'],
    [
      emailDeliveryFailedAudit({ email: 'a@example.com', status: 'complaint' }),
      'Sähköpostin toimitus epäonnistui (merkittiin roskapostiksi): a@example.com',
    ],
  ])('reads %j in Finnish as %j', (row, finnish) => {
    expect(formatAuditMessage(fi(), row)).toBe(finnish)
  })

  it.each([
    [groupRow(dayGroup, { key: 'reserve', number: 1 }, 'move'), 'Group: Sat 3.8. pm #2 -> Registered #1 move'],
    [groupRow(kpGroup, { key: 'cancelled', number: 5 }), 'Group: Sat 3.8. #4 -> Cancelled #5'],
    [groupRow(undefined, { key: 'kp', number: 4 }), 'Group: #4'],
    [groupRow({ key: 'reserve', number: 1 }, undefined, 'consequence'), 'Group: Registered #1 removed knock-on'],
    [startNumbersEnteredAudit(1, 'ALO'), 'Start number entered for 1 dog (ALO)'],
    [startNumbersEnteredAudit(3), 'Start numbers entered for 3 dogs'],
    [resultsPublishedAudit(false, { date: '2026-09-13' as const }), 'Results hidden Sun 13.9.'],
    [emailBlockedAudit(1), 'Message blocked in the test environment (1 recipient)'],
    [registrationCancelledAudit(), 'Registration cancelled, reason: (not filled in)'],
    [registrationCancelledAudit('auto hajosi'), 'Registration cancelled, reason: auto hajosi'],
    [refundPaytrailFailedAudit(400, 'Revert failed'), 'Refund failed at Paytrail (400): Revert failed'],
    [refundPaytrailFailedAudit(500), 'Refund failed at Paytrail (500): Unknown error'],
    [
      startNumbersPublishedAudit(true, { date: '2026-09-12' as const, eventClass: 'ALO', time: 'ap' }),
      'ALO start numbers published Sat 12.9. am',
    ],
    [
      emailDeliveryFailedAudit({ email: 'a@example.com', status: 'bounce' }),
      'Email delivery failed (bounced): a@example.com',
    ],
    [emailSentAudit('emailTemplate.invitation', ['a@example.com']), 'Email: Invitation, to: a@example.com'],
  ])('reads %j in English as %j', (row, english) => {
    expect(formatAuditMessage(en(), row)).toBe(english)
  })

  it('reads a day parameter as the day it names, wherever the reader is (KOE-1442, KOE-865)', () => {
    // The row as the API and the WebSocket hand it over: the day a bare yyyy-MM-dd key (KOE-1546). The
    // test runs with TZ=Asia/Tokyo, where that key read as local midnight would be the evening before
    // in Finland; a reader west of UTC-10 would see the day after.
    const row = groupRow(dayGroup, { key: 'reserve', number: 1 }, 'move')
    const stored = { ...row, messageParams: { ...row.messageParams, fromDate: '2024-08-03' } }

    expect(formatAuditMessage(en(), stored)).toBe('Group: Sat 3.8. pm #2 -> Registered #1 move')
    expect(formatAuditMessage(fi(), stored)).toBe('Ryhmä: la 3.8. ip #2 -> Ilmoittautuneet #1 siirto')
  })

  it('shows a free text that looks like a date as the text it is', () => {
    const row = registrationCancelledAudit('2026-10-18')

    expect(formatAuditMessage(en(), { ...row, messageParams: { reason: '2026-10-18' } })).toBe(
      'Registration cancelled, reason: 2026-10-18'
    )
    expect(formatAuditMessage(en(), { ...row, messageParams: { reason: '2026-10-18T10:00:07.000Z' } })).toBe(
      'Registration cancelled, reason: 2026-10-18T10:00:07.000Z'
    )
  })

  it('shows an old row by the text stored with it', () => {
    expect(formatAuditMessage(en(), { message: 'Tallennettu' })).toBe('Tallennettu')
    expect(formatAuditMessage(en(), { message: 'Tallennettu', messageKey: 'x.y' })).toBe('Tallennettu')
    expect(formatAuditMessage(en(), { message: 'Tallennettu', messageKey: 'audit.messages.notYet' })).toBe(
      'Tallennettu'
    )
  })

  // The provider is stored as the text it had when the row was written, so the rows are spelled out here:
  // a renamed provider must not leave the old ones in Finnish (KOE-1773).
  it.each([
    ['refund', 'Refund (Email + bank transfer), 19,00 €', 'Palautus (Sähköposti + tilisiirto), 19,00 €'],
    [
      'refundPending',
      'Refund in progress (Email + bank transfer), 19,00 €',
      'Palautus on kesken (Sähköposti + tilisiirto), 19,00 €',
    ],
    [
      'refundFailed',
      'Refund failed (Email + bank transfer), 19,00 €',
      'Palautus epäonnistui (Sähköposti + tilisiirto), 19,00 €',
    ],
  ])('names the email refund of a stored %s row in the language of the reader (KOE-1773)', (kind, english, finnish) => {
    const stored = {
      messageKey: `audit.messages.${kind}`,
      messageParams: { amount: '19,00 €', provider: 'Sähköposti + tilisiirto' },
    }

    expect(formatAuditMessage(en(), stored)).toBe(english)
    expect(formatAuditMessage(fi(), stored)).toBe(finnish)
  })

  it('names the email refund of a row written today in the language of the reader (KOE-1773)', () => {
    const row = refundAudit('refund', getProviderName('email refund'), '19,00 €', 'Maija Maksaja')

    expect(formatAuditMessage(en(), row)).toBe(
      'Refund (Email + bank transfer), 19,00 €, marked as the payer: Maija Maksaja'
    )
  })

  it.each(
    Object.entries(PROVIDER_NAMES)
      .filter(([id]) => id !== EMAIL_REFUND_PROVIDER)
      .map(([, name]) => name)
  )('shows the brand %s as it is in both languages (KOE-1773)', (name) => {
    const row = paymentAudit('payment', name, '19,00 €')

    expect(formatAuditMessage(en(), row)).toBe(`Payment (${name}), 19,00 €`)
    expect(formatAuditMessage(fi(), row)).toBe(`Maksu (${name}), 19,00 €`)
  })

  it('names a key this bundle does not know, rather than showing nothing (KOE-1511)', () => {
    expect(formatAuditMessage(en(), { messageKey: 'audit.messages.notYet' })).toBe(
      'Unknown entry: audit.messages.notYet'
    )
    expect(formatAuditMessage(fi(), { messageKey: 'x.y' })).toBe('Tuntematon merkintä: x.y')
  })

  it('falls back to the stored part when its key is missing', () => {
    expect(
      formatAuditMessage(en(), emailSentAudit('registration.email.subject_refund', ['a@example.com'], 'Oma aihe'))
    ).toBe('Email: Oma aihe, to: a@example.com')
  })
})

describe('formatAuditRow', () => {
  // The trail reads an edit by its changes' labels, not by its key (KOE-1511).
  it.each([
    ['fi', 'Muutti: VOI 19.9.2026 – paikkoja, Nimi'],
    ['en', 'Changed: VOI 19.9.2026 – places, Name'],
  ] as const)('names the changes of an edit in %s', (language, expected) => {
    const t = language === 'fi' ? fi() : en()
    expect(formatAuditRow(t, eventChangedAudit([classPlacesChange, eventNameChange]))).toBe(expected)
  })

  // Rows written before their field had a label hold the field alone (KOE-1783).
  it.each([
    ['fi', 'Muutti: Suoritusjärjestys, Suorituspaikat, Joukkueet, Tulokset julkaistu'],
    ['en', 'Changed: Running order, Posts, Teams, Results published'],
  ] as const)('names a stored change of an event field without a label in %s', (language, expected) => {
    const t = language === 'fi' ? fi() : en()
    const changes = ['rotations', 'stations', 'teams', 'resultsPublished'].map((field) => ({
      field,
      next: { text: '[]' },
      previous: { state: 'empty' as const },
    }))
    expect(formatAuditRow(t, eventChangedAudit(changes))).toBe(expected)
  })

  it.each(Object.entries(EVENT_FIELD_LABELS))('has the label of %s in both languages', (_field, labelKey) => {
    expect(i18n.getResource('fi', 'translation', labelKey)).toEqual(expect.stringMatching(/./))
    expect(i18n.getResource('en', 'translation', labelKey)).toEqual(expect.stringMatching(/./))
  })

  // These fields' own texts are parts of a sentence or a form, not names of a field.
  it.each([
    ['costMember', 'Hinta jäsenille', 'Amount for members'],
    ['officialFormat', 'Noudateltava virallinen koemuoto', 'Official format followed'],
    ['retrieveType', 'Noudot', 'Retrieved items'],
  ] as const)('labels %s so that it reads as a name in the history', (field, finnish, english) => {
    expect(fi()(EVENT_FIELD_LABELS[field])).toBe(finnish)
    expect(en()(EVENT_FIELD_LABELS[field])).toBe(english)
  })

  it('names a change without a label by its field', () => {
    const change = { field: 'notes', next: { text: 'b' }, previous: { state: 'empty' as const } }
    expect(formatAuditRow(en(), eventChangedAudit([change]))).toBe('Changed: notes')
  })

  it('reads a row without changes by its message', () => {
    expect(formatAuditRow(en(), eventSavedAudit())).toBe('Event saved')
  })
})

describe('formatAuditDetail', () => {
  it('translates a detail and the parts it names', () => {
    const [template, reason] =
      emailDeliveryFailedAudit({ email: 'a@example.com', reason: 'abuse', status: 'complaint', template: 'picked' })
        .details ?? []

    expect(formatAuditDetail(en(), template)).toBe('Template: Picked notification')
    expect(formatAuditDetail(en(), reason)).toBe('Reason: abuse')
    expect(formatAuditDetail(en(), { detailKey: 'nope' })).toBe('')
  })
})

describe('auditLabelParams', () => {
  // The class day is written as its Helsinki midnight, an instant, and read as that instant (KOE-1442).
  it('formats the instant as the day in Finnish time', () => {
    expect(auditLabelParams({ eventClass: 'ALO', eventDate: '2026-09-18T21:00:00.000Z' })).toEqual({
      eventClass: 'ALO',
      eventDate: '19.9.2026',
    })
  })

  it('leaves parameters without a date as they are', () => {
    expect(auditLabelParams({ eventClass: 'ALO' })).toEqual({ eventClass: 'ALO' })
    expect(auditLabelParams()).toEqual({})
    // Neither a Date nor text: nothing to read a day from, so it is left as it came.
    expect(auditLabelParams({ eventDate: 5 })).toEqual({ eventDate: 5 })
    expect(auditLabelParams({ eventDate: '' })).toEqual({ eventDate: '' })
  })
})

describe('resultRecomputedAudit (KOE-1666)', () => {
  it('says the result was worked out again, and how many scores the change dropped when it dropped any', () => {
    expect(resultRecomputedAudit('ALO3, 20/40 p', 0)).toEqual({
      messageKey: 'audit.messages.resultRecomputed',
      messageParams: { result: 'ALO3, 20/40 p' },
    })
    expect(resultRecomputedAudit('ALO3, 20/40 p', 2)).toEqual({
      messageKey: 'audit.messages.resultRecomputedDropped',
      messageParams: { dropped: 2, result: 'ALO3, 20/40 p' },
    })
  })

  it.each([
    ['event', 'audit.messages.resultRecomputed'],
    ['class', 'audit.messages.resultRecomputedClass'],
    ['place', 'audit.messages.resultRecomputedPlace'],
  ] as const)('says what it was worked out again for: %s (KOE-1705)', (cause, messageKey) => {
    expect(resultRecomputedAudit('VOI1', 0, cause)).toEqual({ messageKey, messageParams: { result: 'VOI1' } })
  })
})

describe('startNumberMovedAudit (KOE-1705)', () => {
  it('names the number and the day and half it moved to', () => {
    expect(startNumberMovedAudit(7, { date: '2030-06-03', time: 'ip' })).toEqual({
      messageKey: 'audit.messages.startNumberMoved',
      messageParams: { date: '2030-06-03', number: 7, timeKey: 'audit.time.ip' },
    })
  })
})
