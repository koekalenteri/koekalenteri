import type { ConfirmedEvent, Registration } from '../types'
import { renderHook } from '@testing-library/react'
import { eventWithStaticDatesAndClass } from '../__mockData__/events'
import { registrationWithStaticDatesAndClass } from '../__mockData__/registrations'
import { useRegistrationEmailTemplateData } from './useRegistrationEmailTemplateData'

describe('useRegistrationEmailTemplateData', () => {
  // KOE-674: the secretary's message preview shows an own class as the email will, by its name.
  it('previews an own class by its name, as the email reads it', () => {
    const event: ConfirmedEvent = {
      ...eventWithStaticDatesAndClass,
      classes: eventWithStaticDatesAndClass.classes.map((eventClass) => ({ ...eventClass, class: 'DERBY' })),
      eventType: 'WT-harjoitus',
      ownClasses: [{ code: 'DERBY', name: { fi: 'Derby-luokka' } }],
    }
    const registration: Registration = { ...registrationWithStaticDatesAndClass, class: 'DERBY', language: 'fi' }

    const { result } = renderHook(() => useRegistrationEmailTemplateData(registration, event, '', 'text'))

    expect(result.current).toMatchObject({ reg: { class: 'Derby-luokka' } })
  })

  // The secretary can follow the preview's links, and no entry opens without its token (KOE-1626).
  it("gives the preview's links the entry's edit token", () => {
    const registration: Registration = { ...registrationWithStaticDatesAndClass, editToken: 'edit-token' }
    const path = `/${registration.eventId}/${registration.id}/access/edit-token`

    const { result } = renderHook(() =>
      useRegistrationEmailTemplateData(registration, eventWithStaticDatesAndClass, '', 'text')
    )

    expect(result.current).toMatchObject({
      invitationLink: `/r${path}/invitation`,
      link: `/r${path}`,
      paymentLink: `/p${path}`,
    })
  })
})
