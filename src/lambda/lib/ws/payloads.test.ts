import type { JsonConfirmedEvent } from '../../../types'
import { eventWithStaticDates } from '../../../__mockData__/events'
import { registrationWithStaticDates } from '../../../__mockData__/registrations'
import { patchMerge } from '../../../lib/utils'
import {
  buildEventPatchPayload,
  buildEventViewersPayload,
  buildParticipantPaymentPatch,
  buildRegistrationPatchPayload,
  toEventViewers,
} from './payloads'

describe('ws/payloads', () => {
  it('buildEventPatchPayload returns event id with patch fields', () => {
    const result = buildEventPatchPayload('e1', {
      classes: [{ class: 'ALO', date: '2026-01-01' }],
      entries: 7,
    })

    expect(result).toEqual({
      classes: [{ class: 'ALO', date: '2026-01-01' }],
      entries: 7,
      eventId: 'e1',
    })
  })

  it('buildRegistrationPatchPayload wraps patch array with event id', () => {
    const patch = [{ dog: { name: 'Nelli' }, id: 'r1' }]
    expect(buildRegistrationPatchPayload('e1', patch)).toEqual({ eventId: 'e1', patch })
  })

  it('buildParticipantPaymentPatch exposes only participant payment state', () => {
    // A reserve whose fee went back: the state is worked out from the same row (KOE-1526).
    const event: JsonConfirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, cost: 50, costMember: 50 }))
    const row = {
      ...JSON.parse(JSON.stringify(registrationWithStaticDates)),
      confirmed: true,
      eventId: 'e1',
      group: { key: 'reserve', number: 1 },
      id: 'r1',
      internalNotes: 'secret',
      messagesSent: undefined,
      paidAmount: 50,
      paidAt: '2026-08-16T10:00:00.000Z',
      paymentStatus: 'SUCCESS',
      refundAmount: 50,
      refundAt: '2026-08-17T11:37:27.000Z',
      refundHandlingCost: 0,
      refundStatus: 'SUCCESS',
      state: 'ready',
      updatedAt: undefined,
    }
    expect(buildParticipantPaymentPatch(row, event, [])).toEqual({
      cancelled: false,
      confirmed: true,
      eventId: 'e1',
      hasPlace: false,
      id: 'r1',
      messagesSent: undefined,
      paidAmount: 50,
      paidAt: '2026-08-16T10:00:00.000Z',
      payment: {
        canPay: false,
        canRefund: false,
        canRefundExcess: false,
        due: 0,
        excess: 0,
        keptFee: 0,
        paidAmount: 50,
        paidForPlace: false,
        refundedAmount: 50,
        standing: false,
        status: 'refunded',
        unsettled: false,
      },
      paymentStatus: 'SUCCESS',
      // The page reads the refund to know whether to take the due from the server (KOE-1526).
      refundAmount: 50,
      refundAt: '2026-08-17T11:37:27.000Z',
      refundHandlingCost: 0,
      refundStatus: 'SUCCESS',
      state: 'ready',
      updatedAt: undefined,
    })
  })

  // A patch merges objects key by key and only null removes a key, so the picture has every key
  // each time and the second one wins whole (KOE-1530).
  it('leaves a merged picture as the last patch said it, nothing of the first behind', () => {
    const event: JsonConfirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, cost: 50, costMember: 50 }))
    const row = {
      ...JSON.parse(JSON.stringify(registrationWithStaticDates)),
      eventId: 'e1',
      group: { key: '2026-08-15-ap', number: 1 },
      id: 'r1',
    }
    const unpaid = buildParticipantPaymentPatch({ ...row, paidAmount: undefined, paymentStatus: undefined }, event, [])
    const paid = buildParticipantPaymentPatch({ ...row, paidAmount: 50, paymentStatus: 'SUCCESS' }, event, [])

    expect(unpaid.payment?.status).toBe('unpaid')
    expect(patchMerge({ payment: unpaid.payment }, { payment: paid.payment })).toEqual({ payment: paid.payment })
    expect(paid.payment?.status).toBe('paid')
  })

  // A secretary can move a cancelled entry back into a group (KOE-1553). The patch goes as JSON, which
  // drops an undefined key, so a row with no flag must still clear the page's cancelled one.
  it.each([
    [undefined, false],
    [false, false],
    [true, true],
  ])('sends cancelled %p as %p over the wire', (cancelled, shown) => {
    const event: JsonConfirmedEvent = JSON.parse(JSON.stringify({ ...eventWithStaticDates, cost: 50, costMember: 50 }))
    const row = { ...JSON.parse(JSON.stringify(registrationWithStaticDates)), cancelled, eventId: 'e1', id: 'r1' }
    const wire = JSON.parse(JSON.stringify(buildParticipantPaymentPatch(row, event, [])))

    expect(patchMerge({ cancelled: !shown }, { cancelled: wire.cancelled })).toEqual({ cancelled: shown })
  })

  // KOE-1791: always a boolean, so a move to the reserve clears what the open page holds.
  it.each([
    ['2026-08-15-ap', true],
    ['reserve', false],
  ])('tells the open page whether a dog moved to %s has a place: %s', (key, hasPlace) => {
    const event: JsonConfirmedEvent = JSON.parse(JSON.stringify(eventWithStaticDates))
    const row = {
      ...JSON.parse(JSON.stringify(registrationWithStaticDates)),
      group: { key, number: 1 },
      messagesSent: { picked: true },
    }
    const wire = JSON.parse(JSON.stringify(buildParticipantPaymentPatch(row, event, [])))

    expect(wire).toMatchObject({ hasPlace })
    expect(wire).not.toHaveProperty('group')
  })

  it('buildEventViewersPayload returns admin scope payload', () => {
    const viewers = [
      { name: 'User One', userId: 'u1' },
      { name: 'User Two', userId: 'u2' },
    ]
    expect(buildEventViewersPayload('e1', viewers)).toEqual({
      eventId: 'e1',
      scope: 'admin:event-viewers',
      viewers,
    })
  })

  it('toEventViewers returns distinct viewers in connection order', () => {
    const connections = [
      { connectionId: 'c1', userId: 'matti', userName: 'Matti Meikäläinen' },
      { connectionId: 'c2' },
      { connectionId: 'c3', userEmail: 'anna@example.com', userId: 'anna' },
      { connectionId: 'c4', userEmail: 'other@example.com', userId: 'matti', userName: 'Other Matti' },
      { connectionId: 'c5', userId: 'åke' },
    ]

    expect(toEventViewers(connections)).toEqual([
      { name: 'Matti Meikäläinen', userId: 'matti' },
      { name: 'anna@example.com', userId: 'anna' },
      { name: 'åke', userId: 'åke' },
    ])
  })
})
