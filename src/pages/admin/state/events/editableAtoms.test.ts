import type { DogEvent } from '@/types'
import { createStore } from 'jotai'
import { emptyEvent } from '@/__mockData__/emptyEvent'
import { adminEventIdAtom, adminEventsAtom } from './atoms'
import { adminEditableEventByIdAndFormAtom, adminEventClassAtom } from './editableAtoms'

describe('adminEditableEventByIdAndFormAtom', () => {
  beforeEach(() => sessionStorage.clear())

  // No migration reaches a draft this browser stored before the days were keys (KOE-1587).
  it('reads the days of an old draft as day keys', () => {
    const draft = {
      ...emptyEvent,
      classes: [{ class: 'ALO', date: '2026-11-06T22:00:00.000Z' }],
      // Midnight worked out in summer time, an hour off: still the day it was stored for.
      endDate: '2026-11-06T21:00:00.000Z',
      entryEndDate: '2026-10-20T20:59:59.999Z',
      id: 'old-draft',
      startDate: '2026-11-06T22:00:00.000Z',
    }
    sessionStorage.setItem('adminEditableEvent/edit/Id__old-draft', JSON.stringify(draft))

    const draftAtom = adminEditableEventByIdAndFormAtom({ eventId: 'old-draft', form: 'edit' })
    expect(createStore().get(draftAtom)).toMatchObject({
      classes: [{ class: 'ALO', date: '2026-11-07' }],
      endDate: '2026-11-07',
      entryEndDate: '2026-10-20',
      id: 'old-draft',
      startDate: '2026-11-07',
    })
  })
})

describe('adminEventClassAtom', () => {
  beforeEach(() => sessionStorage.clear())

  // KOE-674: the class a page opens on is the first one in the event's order, as the secretary listed them.
  it("opens on the first of the event's own classes, not the first in the alphabet", () => {
    const event: DogEvent = {
      ...emptyEvent,
      classes: [
        { class: 'DERBY', date: '2026-08-01' },
        { class: 'VET10', date: '2026-08-01' },
      ],
      eventType: 'WT-harjoitus',
      id: 'own-classes',
      ownClasses: [
        { code: 'VET10', name: { fi: 'Veteraanit' } },
        { code: 'DERBY', name: { fi: 'Derby' } },
      ],
    }
    const store = createStore()
    store.set(adminEventsAtom, [event])
    store.set(adminEventIdAtom, event.id)

    expect(store.get(adminEventClassAtom)).toBe('VET10')
  })
})
