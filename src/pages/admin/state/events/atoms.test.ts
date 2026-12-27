import { createStore } from 'jotai'
import { emptyEvent } from '@/__mockData__/emptyEvent'
import { adminNewEventAtom } from './atoms'

describe('adminNewEventAtom', () => {
  beforeEach(() => localStorage.clear())

  // The draft lies in localStorage from before the days were keys, and no migration reaches it (KOE-1587).
  it('reads the days of an old draft as day keys', () => {
    const draft = {
      ...emptyEvent,
      classes: [{ class: 'ALO', date: '2026-11-06T22:00:00.000Z' }],
      // Midnight worked out in summer time, an hour off: still the day it was stored for.
      endDate: '2026-11-06T21:00:00.000Z',
      entryEndDate: '2026-10-20T20:59:59.999Z',
      startDate: '2026-11-06T22:00:00.000Z',
    }
    localStorage.setItem('newEvent', JSON.stringify(draft))

    expect(createStore().get(adminNewEventAtom)).toMatchObject({
      classes: [{ class: 'ALO', date: '2026-11-07' }],
      endDate: '2026-11-07',
      entryEndDate: '2026-10-20',
      startDate: '2026-11-07',
    })
  })
})
