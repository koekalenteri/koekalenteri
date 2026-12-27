import type { ComponentProps } from 'react'
import type { DayKey, EventType } from '@/types'
import type { PartialEvent } from './types'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { eventWithStaticDatesAnd3Classes } from '@/__mockData__/events'
import { addDays } from '@/lib/day'
import { EVENT_TYPE_CLASSES } from '@/lib/event'
import AppSnackbarProvider from '@/pages/components/AppSnackbarProvider'
import { renderWithUserEvents } from '@/test-utils/utils'
import ClassesSection from './ClassesSection'

const renderComponent = (props: ComponentProps<typeof ClassesSection>) =>
  renderWithUserEvents(<ClassesSection {...props} />)

/** A Saturday far ahead, as the form offers for a new event. */
const newEventStartDate: DayKey = '2099-06-06'

const unofficial: PartialEvent = {
  classes: [{ class: 'ALO', date: newEventStartDate }],
  endDate: newEventStartDate,
  eventType: 'Harjoitus',
  judges: [],
  startDate: newEventStartDate,
}
const harjoitus: EventType = {
  active: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  createdBy: 'test',
  description: { en: 'Training', fi: 'Harjoitus', sv: 'Övning' },
  eventType: 'Harjoitus',
  modifiedAt: new Date('2026-01-01T00:00:00Z'),
  modifiedBy: 'test',
  official: false,
}

describe('ClassesSection', () => {
  describe('offers classes', () => {
    const picker = () => screen.queryByRole('combobox', { name: 'event.classes' })
    const places = () => screen.getByRole('textbox', { name: 'event.placesEditor.title' })
    const noClasses: PartialEvent = { ...unofficial, classes: [] }

    it.each<[string, PartialEvent, EventType | undefined]>([
      ['an official type with classes', { ...noClasses, eventType: 'NOWT' }, undefined],
      ['an unofficial trial', noClasses, harjoitus],
      ['an unofficial trial following a type without classes', { ...noClasses, officialFormat: 'NOU' }, harjoitus],
      ['a type without classes that holds some', { ...unofficial, eventType: 'NOU' }, undefined],
    ])('to %s', (_name, event, selectedEventType) => {
      renderComponent({ event, eventTypeClasses: EVENT_TYPE_CLASSES, open: true, selectedEventType })
      expect(screen.getByRole('button', { name: 'event.classesSectionTitle' })).toBeInTheDocument()
      expect(picker()).toBeInTheDocument()
      expect(places()).toBeInTheDocument()
    })

    it.each<[string, PartialEvent]>([
      ['a type without classes', { ...noClasses, eventType: 'NOU' }],
      ['a trial without a type yet', { ...noClasses, eventType: undefined }],
    ])('not to %s, whose section is titled by the places (KOE-1788)', (_name, event) => {
      renderComponent({ event, eventTypeClasses: EVENT_TYPE_CLASSES, open: true })
      expect(screen.getByRole('button', { name: 'event.placesSectionTitle' })).toBeInTheDocument()
      expect(picker()).not.toBeInTheDocument()
      expect(places()).toBeInTheDocument()
    })
  })

  it.each([{ classes: true }, { ownClasses: true }, { places: true }])(
    'tells in its header of an error: %o',
    (errorStates) => {
      renderComponent({ errorStates, event: unofficial, open: false, selectedEventType: harjoitus })
      expect(screen.getByText('validation.event.errors')).toBeInTheDocument()
    }
  )

  it('shows a missing NOWT day error only on the affected class group', () => {
    renderComponent({
      errors: [{ key: 'classesGroups', opts: { field: 'classes', length: 1, list: ['VOI'] } }],
      event: {
        ...eventWithStaticDatesAnd3Classes,
        classes: eventWithStaticDatesAnd3Classes.classes.map((eventClass) => ({ ...eventClass, groups: ['kp'] })),
        eventType: 'NOWT',
      },
      eventTypeClasses: EVENT_TYPE_CLASSES,
      open: true,
    })

    const groupSelectors = screen.getAllByRole('combobox', { name: 'registration.dates' })
    expect(groupSelectors).toHaveLength(3)
    expect(groupSelectors[0]).toHaveAttribute('aria-invalid', 'false')
    expect(groupSelectors[1]).toHaveAttribute('aria-invalid', 'false')
    expect(groupSelectors[2]).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getAllByText('validation.event.classesGroups field, length, list')).toHaveLength(1)
    expect(screen.getByText('validation.event.errors')).toBeInTheDocument()
  })

  // KOE-1788: the groups and the places are edited here, and what is chosen reaches the form.
  describe('the groups', () => {
    const date = newEventStartDate
    const nomeB: PartialEvent = {
      ...unofficial,
      classes: [
        { class: 'ALO', date, groups: ['ap', 'ip'] },
        { class: 'AVO', date, groups: ['ap', 'ip'] },
      ],
      eventType: 'NOME-B',
    }
    const nou: PartialEvent = {
      ...unofficial,
      classes: [],
      dates: [
        { date, time: 'ap' },
        { date, time: 'ip' },
      ],
      eventType: 'NOU',
    }
    const pickers = () => screen.getAllByRole('combobox', { name: 'registration.dates' })
    const renderGroups = (event: PartialEvent, disabled?: boolean) => {
      const onChange = vi.fn()
      const { user } = renderComponent({ disabled, event, eventTypeClasses: EVENT_TYPE_CLASSES, onChange, open: true })
      return { onChange, user }
    }

    it('taken from a class are gone from that class alone', async () => {
      const { onChange, user } = renderGroups(nomeB)

      await user.click(pickers()[1])
      await user.click(screen.getByRole('option', { name: /registration\.timeLong\.ip/ }))

      expect(onChange).toHaveBeenLastCalledWith({
        classes: [
          { class: 'ALO', date, groups: ['ap', 'ip'] },
          { class: 'AVO', date, groups: ['ap'] },
        ],
      })
    })

    it('taken from a day of a trial without classes are gone from the day', async () => {
      const { onChange, user } = renderGroups(nou)

      await user.click(pickers()[0])
      await user.click(screen.getByRole('option', { name: /registration\.timeLong\.ip/ }))

      expect(onChange).toHaveBeenLastCalledWith({ classes: [], dates: [{ date, time: 'ap' }] })
    })

    it.each([
      ['with classes', nomeB, 2],
      ['without classes', nou, 1],
    ])('and the places cannot be edited on a disabled form of a trial %s', (_name, event, count) => {
      renderGroups(event, true)

      expect(pickers()).toHaveLength(count)
      for (const picker of pickers()) expect(picker).toBeDisabled()
      expect(screen.getByRole('textbox', { name: 'event.placesEditor.title' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'event.placesEditor.total' })).toBeDisabled()
    })
  })

  // KOE-808: a class dated outside the trial's days moves to its nearest day, and the secretary is told,
  // whether or not the section is open. The days are keys (KOE-1547), clamped as text.
  it.each([true, false])(
    'moves a class dated before the start or after the end onto the trial, and says so (open: %s)',
    async (open) => {
      const onChange = vi.fn()
      renderWithUserEvents(
        <AppSnackbarProvider>
          <ClassesSection
            event={{
              ...eventWithStaticDatesAnd3Classes,
              classes: [
                { class: 'ALO', date: '2021-02-09' },
                { class: 'AVO', date: '2021-02-10' },
                { class: 'VOI', date: '2021-02-12' },
              ],
              endDate: '2021-02-11',
              startDate: '2021-02-10',
            }}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            onChange={onChange}
            open={open}
          />
        </AppSnackbarProvider>
      )

      expect(onChange).toHaveBeenCalledWith({
        classes: [
          { class: 'ALO', date: '2021-02-10' },
          { class: 'AVO', date: '2021-02-10' },
          { class: 'VOI', date: '2021-02-11' },
        ],
      })
      // The snackbar shows the same text once, however many classes moved.
      expect(await screen.findByText('event.classMoved from, to')).toBeInTheDocument()
    }
  )

  // KOE-674: the secretary lists the trial's own classes, their codes, names and order, and picks
  // their days on their rows; what the save refuses shows on the row (`ownClassErrors`).
  describe('editing own classes', () => {
    /** The section as the form holds it: each change becomes the event the next render shows. */
    const Editing = ({ initial, onChange }: { initial: PartialEvent; onChange: (event: PartialEvent) => void }) => {
      const [event, setEvent] = useState(initial)
      const [open, setOpen] = useState(true)
      return (
        <ClassesSection
          event={event}
          eventTypeClasses={EVENT_TYPE_CLASSES}
          onChange={(change) => {
            const next = { ...event, ...change } as PartialEvent
            setEvent(next)
            onChange(next)
          }}
          onOpenChange={setOpen}
          open={open}
          selectedEventType={harjoitus}
        />
      )
    }
    const renderEditing = (initial: PartialEvent) => {
      const changed = vi.fn<(event: PartialEvent) => void>()
      const result = renderWithUserEvents(<Editing initial={initial} onChange={changed} />)
      return { ...result, changed }
    }
    const derby: PartialEvent = {
      ...unofficial,
      classes: [{ class: 'DERBY', date: newEventStartDate }],
      ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
    }
    const codeField = (at = 0) => screen.getAllByRole('textbox', { name: 'event.ownClasses.code' })[at]

    const daysField = (at = 0) => screen.getAllByRole('combobox', { name: 'event.ownClasses.days' })[at]
    const officialClasses = () => screen.getByRole('combobox', { name: 'event.classes' })
    const secondDay = addDays(newEventStartDate, 1)
    /** Two own classes on a trial of two days, a day each, the days as a trial with entries holds them. */
    const twoDays: PartialEvent = {
      ...unofficial,
      classes: [
        { class: 'DERBY', date: newEventStartDate, judge: { id: 1, name: 'Tuomari' }, places: 10 },
        { class: 'VET', date: secondDay, entries: 4, judge: { id: 2, name: 'Toinen' }, places: 20, state: 'picked' },
      ],
      endDate: secondDay,
      ownClasses: [
        { code: 'DERBY', name: { fi: 'Derby' } },
        { code: 'VET', name: { fi: 'Veteraanit' } },
      ],
    }

    it('offers own classes to an unofficial trial only', () => {
      renderComponent({ event: unofficial, open: true, selectedEventType: harjoitus })
      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeInTheDocument()
    })

    // The Kennel Club's types come from its own list, which can be ahead of the ones the code knows.
    it('offers no own classes to a type only the type table knows as official', () => {
      renderComponent({
        event: unofficial,
        eventTypeClasses: EVENT_TYPE_CLASSES,
        open: true,
        selectedEventType: { ...harjoitus, official: true },
      })
      expect(officialClasses()).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'event.ownClasses.add' })).not.toBeInTheDocument()
    })

    it('offers no own classes to an official trial', () => {
      renderComponent({ event: { ...unofficial, eventType: 'NOME-B' }, open: true })
      expect(screen.queryByRole('button', { name: 'event.ownClasses.add' })).not.toBeInTheDocument()
    })

    // A one-day trial has only the one day to run the class on, so the class gets it at once.
    it('adds an own class with its code in capitals on the day of a one-day trial, and leaves the official class days', async () => {
      const { changed, user } = renderEditing(unofficial)

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
      await user.type(codeField(), 'derby')
      await user.type(screen.getAllByRole('textbox', { name: 'event.ownClasses.name language' })[0], 'Derby')

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({
          classes: [{ class: 'DERBY', date: newEventStartDate }],
          ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
        })
      )
    })

    // The day comes with the code, and there is no field to choose it in.
    it('asks for no day of a class without a code on a one-day trial', async () => {
      const { user } = renderEditing(unofficial)

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))

      expect(screen.getByText('event.ownClasses.errors.badCode')).toBeInTheDocument()
      expect(screen.queryByText('event.ownClasses.errors.noClassDay')).not.toBeInTheDocument()
    })

    it('leaves the day of a class on a longer trial to be chosen, and says so', async () => {
      const { changed, user } = renderEditing({ ...unofficial, endDate: addDays(newEventStartDate, 1) })

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
      await user.type(codeField(), 'DERBY')

      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ classes: [] }))
      expect(screen.getByText('event.ownClasses.errors.noClassDay')).toBeInTheDocument()
    })

    // KOE-1768: an own class may be coded as an official one, and must not read as it.
    it('empties and disables the official classes while the trial has its own, and says why', async () => {
      const { user } = renderEditing({
        ...derby,
        classes: [{ class: 'ALO', date: newEventStartDate }],
        ownClasses: [{ code: 'ALO', name: { fi: 'Alo' } }],
      })

      expect(officialClasses()).toBeDisabled()
      expect(officialClasses().parentElement).not.toHaveTextContent('ALO')
      expect(officialClasses()).toHaveAccessibleDescription('event.ownClasses.replaceOfficial')

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.remove code' }))

      expect(officialClasses()).toBeEnabled()
      expect(officialClasses()).not.toHaveAccessibleDescription()
      await user.click(officialClasses())
      expect(screen.getByRole('option', { name: 'ALO' })).toBeInTheDocument()
    })

    it('lets own classes an official trial was left with be removed', async () => {
      const { changed, user } = renderEditing({ ...derby, eventType: 'NOWT' })

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.remove code' }))

      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ classes: [], ownClasses: null }))
      expect(officialClasses()).toBeEnabled()
    })

    // KOE-1766: a secretary who adds no own classes has no explanation of them to read.
    it('explains own classes only once there is one', async () => {
      const { user } = renderEditing({ ...unofficial, classes: [] })

      expect(screen.queryByText('event.ownClasses.info')).not.toBeInTheDocument()
      expect(screen.queryByText('event.ownClasses.removesOfficial')).not.toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))

      expect(screen.getByText('event.ownClasses.info')).toBeInTheDocument()
    })

    it('tells that adding one removes the official classes chosen', async () => {
      const { changed, user } = renderEditing(unofficial)
      expect(screen.getByText('event.ownClasses.removesOfficial')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))

      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ classes: [] }))
      expect(screen.queryByText('event.ownClasses.removesOfficial')).not.toBeInTheDocument()
    })

    it('runs an own class of a one-day trial following NOWT the whole day, as the official ones', async () => {
      const { changed, user } = renderEditing({ ...unofficial, officialFormat: 'NOWT' })

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
      await user.type(codeField(), 'YKS')

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({ classes: [{ class: 'YKS', date: newEventStartDate, groups: ['kp'] }] })
      )
    })

    it('keeps a half-typed class and its days while the section is folded', async () => {
      const { user } = renderEditing(twoDays)
      await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
      await user.type(codeField(2), 'DERB')
      await user.click(daysField(2))
      await user.click(screen.getAllByRole('option')[1])

      const field = codeField(2)
      await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
      await waitFor(() => expect(field).not.toBeVisible())
      await user.click(screen.getByRole('button', { name: 'event.classesSectionTitle' }))
      await waitFor(() => expect(field).toBeVisible())

      expect(codeField(2)).toHaveValue('DERB')
      expect(daysField(2).parentElement).toHaveTextContent('dateFormat.wdshort date')
    })

    describe('the days of a longer trial', () => {
      it('are chosen on the row, every other class day staying as it is', async () => {
        const { changed, user } = renderEditing(twoDays)

        await user.click(daysField())
        await user.click(screen.getAllByRole('option')[1])
        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({ classes: [...twoDays.classes, { class: 'DERBY', date: secondDay }] })
        )

        await user.click(daysField())
        await user.click(screen.getAllByRole('option')[0])
        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({ classes: [twoDays.classes[1], { class: 'DERBY', date: secondDay }] })
        )
      })

      it('cannot be chosen before the class has a code', async () => {
        const { user } = renderEditing(twoDays)

        await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
        expect(daysField(2)).toBeDisabled()
        expect(screen.getByText('event.ownClasses.errors.noClassDay')).toBeInTheDocument()

        await user.type(codeField(2), 'YKS')
        expect(daysField(2)).toBeEnabled()
      })

      it('are not asked for on a trial of one day', () => {
        renderEditing(derby)
        expect(screen.queryByRole('combobox', { name: 'event.ownClasses.days' })).not.toBeInTheDocument()
      })

      it('are told under the own classes when one has no class (KOE-1756)', () => {
        renderEditing({ ...twoDays, classes: [twoDays.classes[0]], ownClasses: derby.ownClasses })
        expect(screen.getByText('event.classDaysMissing count, list')).toBeInTheDocument()
      })
    })

    it('moves the class days with a changed code', async () => {
      const { changed, user } = renderEditing(derby)

      await user.type(codeField(), '2')

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({
          classes: [{ class: 'DERBY2', date: newEventStartDate }],
          ownClasses: [{ code: 'DERBY2', name: { fi: 'Derby' } }],
        })
      )
    })

    it('removes an own class with its days', async () => {
      const { changed, user } = renderEditing(derby)

      await user.click(screen.getByRole('button', { name: 'event.ownClasses.remove code' }))

      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ classes: [], ownClasses: null }))
    })

    it("keeps the classes in the secretary's order", async () => {
      const { changed, user } = renderEditing({
        ...derby,
        ownClasses: [...(derby.ownClasses ?? []), { code: 'VET', name: { fi: 'Veteraanit' } }],
      })

      await user.click(screen.getAllByRole('button', { name: 'event.ownClasses.moveUp code' })[1])

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({
          ownClasses: [
            { code: 'VET', name: { fi: 'Veteraanit' } },
            { code: 'DERBY', name: { fi: 'Derby' } },
          ],
        })
      )
    })

    it('says on the row why the save would refuse the class', () => {
      renderComponent({
        event: { ...derby, classes: [], ownClasses: [{ code: 'NOWT', name: { fi: '' } }] },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByText('event.ownClasses.errors.typeName')).toBeInTheDocument()
      expect(screen.getByText('event.ownClasses.errors.unnamed')).toBeInTheDocument()
      expect(screen.getByText('event.ownClasses.errors.noClassDay')).toBeInTheDocument()
    })

    // While a code is typed two rows can share it; the days of a code another row holds are its own,
    // so they are never moved or removed with the row being edited.
    describe('two rows sharing a code', () => {
      const judged = { class: 'OPEN', date: newEventStartDate, judge: { id: 1, name: 'Tuomari' }, places: 10 }
      const open: PartialEvent = {
        ...unofficial,
        classes: [judged],
        ownClasses: [{ code: 'OPEN', name: { fi: 'Avoin' } }],
      }

      it("types a second row's code through the first row's without touching the first row's day", async () => {
        const { changed, user } = renderEditing(open)

        await user.click(screen.getByRole('button', { name: 'event.ownClasses.add' }))
        await user.type(codeField(1), 'open2')

        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({ classes: [judged, { class: 'OPEN2', date: newEventStartDate }] })
        )
      })

      it("edits a code into another row's and back, every day staying with its row", async () => {
        const longer: PartialEvent = {
          ...open,
          classes: [judged, { class: 'OPENB', date: addDays(newEventStartDate, 1) }],
          endDate: addDays(newEventStartDate, 1),
          ownClasses: [...(open.ownClasses ?? []), { code: 'OPENB', name: { fi: 'Avoin B' } }],
        }
        const { changed, user } = renderEditing(longer)

        await user.type(codeField(1), '{Backspace}b')

        expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ classes: longer.classes }))
      })

      // A row's days are its own: removing it takes them, even while another row shows its code.
      it('removes a row with its own days while another row shows its code', async () => {
        const longer: PartialEvent = {
          ...open,
          classes: [{ ...judged, class: 'OPE' }],
          endDate: addDays(newEventStartDate, 1),
          ownClasses: [
            { code: 'OPE', name: { fi: 'Avoin' } },
            { code: 'OPEN', name: {} },
          ],
        }
        const { changed, user } = renderEditing(longer)

        await user.type(codeField(1), '{Backspace}')
        await user.click(screen.getAllByRole('button', { name: 'event.ownClasses.remove code' })[0])

        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({ classes: [], ownClasses: [{ code: 'OPE', name: {} }] })
        )
      })

      it('keeps each row with its own days when two rows trade codes', async () => {
        const longer: PartialEvent = {
          ...open,
          classes: [
            { class: 'AA', date: newEventStartDate },
            { class: 'BB', date: addDays(newEventStartDate, 1) },
          ],
          endDate: addDays(newEventStartDate, 1),
          ownClasses: [
            { code: 'AA', name: { fi: 'A' } },
            { code: 'BB', name: { fi: 'B' } },
          ],
        }
        const { changed, user } = renderEditing(longer)

        // Each code replaced at once, as a paste does: the rows trade codes, each with its days.
        fireEvent.change(codeField(0), { target: { value: 'BB' } })
        fireEvent.change(codeField(1), { target: { value: 'AA' } })
        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({
            classes: [
              { class: 'BB', date: newEventStartDate },
              { class: 'AA', date: addDays(newEventStartDate, 1) },
            ],
          })
        )

        await user.type(codeField(0), 'X')
        await user.type(codeField(1), 'Y')
        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({
            classes: [
              { class: 'BBX', date: newEventStartDate },
              { class: 'AAY', date: addDays(newEventStartDate, 1) },
            ],
          })
        )
      })

      it('removes a row whose code another row has without its days', async () => {
        const { changed, user } = renderEditing({
          ...open,
          ownClasses: [...(open.ownClasses ?? []), { code: 'OPEN', name: {} }],
        })

        await user.click(screen.getAllByRole('button', { name: 'event.ownClasses.remove code' })[1])

        expect(changed).toHaveBeenLastCalledWith(
          expect.objectContaining({ classes: [judged], ownClasses: [{ code: 'OPEN', name: { fi: 'Avoin' } }] })
        )
      })
    })

    // The edit page knows the classes of the registrations it reads, cancelled ones too, which the
    // class days' counts leave out.
    it('adds no own classes while a cancelled entry holds an official class', () => {
      renderComponent({
        enteredClasses: ['ALO'],
        event: unofficial,
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeDisabled()
    })

    it('keeps the code of an own class a cancelled entry holds', () => {
      renderComponent({ enteredClasses: ['DERBY'], event: derby, open: true, selectedEventType: harjoitus })

      expect(codeField()).toBeDisabled()
      expect(screen.getByRole('button', { name: 'event.ownClasses.remove code' })).toBeDisabled()
    })

    it('drops the days of a code cleared on a longer trial', async () => {
      const { changed, user } = renderEditing({
        ...derby,
        classes: [
          { class: 'DERBY', date: newEventStartDate },
          { class: 'DERBY', date: addDays(newEventStartDate, 1) },
        ],
        endDate: addDays(newEventStartDate, 1),
      })

      await user.clear(codeField())

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({ classes: [], ownClasses: [{ code: '', name: { fi: 'Derby' } }] })
      )
    })

    it('names a class day of no class in the list', () => {
      renderComponent({
        event: { ...derby, classes: [...derby.classes, { class: 'VET', date: newEventStartDate }] },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByText('event.ownClasses.errors.notOwnClass: VET')).toBeInTheDocument()
    })

    it('removes a class day of no class in the list, and no other', async () => {
      const { changed, user } = renderEditing({
        ...derby,
        classes: [...derby.classes, { class: 'VET', date: newEventStartDate }],
      })

      await user.click(screen.getAllByRole('button', { name: 'event.ownClasses.remove code' })[1])

      expect(changed).toHaveBeenLastCalledWith(
        expect.objectContaining({ classes: derby.classes, ownClasses: derby.ownClasses })
      )
    })

    // A class entries were made in is wrong twice, as a day and as the entries' class: one button is enough.
    it('keeps the days of a class not in the list that a cancelled entry holds', () => {
      renderComponent({
        enteredClasses: ['VET'],
        event: { ...derby, classes: [...derby.classes, { class: 'VET', date: newEventStartDate }] },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByText('event.ownClasses.errors.registered: VET')).toBeInTheDocument()
      const [derbyRemove, ...vetRemoves] = screen.getAllByRole('button', { name: 'event.ownClasses.remove code' })
      expect(derbyRemove).toBeEnabled()
      expect(vetRemoves).toHaveLength(1)
      expect(vetRemoves[0]).toBeDisabled()
    })

    it('changes nothing on a form that cannot be edited', () => {
      renderComponent({
        disabled: true,
        event: {
          ...twoDays,
          classes: twoDays.classes.slice(0, 1).concat({ class: 'OLD', date: secondDay }),
          ownClasses: derby.ownClasses,
        },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(daysField()).toBeDisabled()
      const removes = screen.getAllByRole('button', { name: 'event.ownClasses.remove code' })
      expect(removes).toHaveLength(2)
      for (const remove of removes) expect(remove).toBeDisabled()
      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeDisabled()
    })

    it('does not tell what adding one would do on a form that cannot be edited', () => {
      renderComponent({ disabled: true, event: unofficial, open: true, selectedEventType: harjoitus })

      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeDisabled()
      expect(screen.queryByText('event.ownClasses.removesOfficial')).not.toBeInTheDocument()
    })

    it('adds no own classes while the trial has entries its class days do not show', () => {
      renderComponent({
        event: { ...unofficial, classes: [], entries: 2 },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeDisabled()
    })

    // The save reads the registrations; the form knows the entries by the class days' counts.
    it('adds no own classes while the official classes have entries, and says why', () => {
      renderComponent({
        event: { ...unofficial, classes: [{ class: 'ALO', date: newEventStartDate, entries: 2 }] },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(screen.getByRole('button', { name: 'event.ownClasses.add' })).toBeDisabled()
      expect(screen.getByText('event.ownClasses.entered')).toBeInTheDocument()
    })

    it('keeps the code of a class with entries', () => {
      renderComponent({
        event: { ...derby, classes: [{ class: 'DERBY', date: newEventStartDate, entries: 3 }], entries: 3 },
        open: true,
        selectedEventType: harjoitus,
      })

      expect(codeField()).toBeDisabled()
      expect(screen.getByRole('button', { name: 'event.ownClasses.remove code' })).toBeDisabled()
    })
  })

  it('offers a Mock trial no ALO', async () => {
    const { user } = renderComponent({
      event: { ...unofficial, classes: [], eventType: 'NOWT', mockTrial: true },
      eventTypeClasses: EVENT_TYPE_CLASSES,
      open: true,
    })

    await user.click(screen.getByRole('combobox', { name: 'event.classes' }))

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['AVO', 'VOI'])
  })

  describe('a day of the trial without a class (KOE-1756)', () => {
    const twoDays: PartialEvent = {
      classes: [{ class: 'VOI', date: '2027-07-03' }],
      endDate: '2027-07-04',
      eventType: 'NOME-B',
      judges: [],
      startDate: '2027-07-03',
    }
    const classes = () => screen.getByRole('combobox', { name: 'event.classes' })

    it('is named under the classes, since no one can enter for it', () => {
      renderComponent({ event: twoDays, eventTypeClasses: EVENT_TYPE_CLASSES, open: true })

      expect(classes()).toHaveAccessibleDescription('event.classDaysMissing count, list')
    })

    it('is not mentioned when every day has a class', () => {
      const event = { ...twoDays, classes: [...twoDays.classes, { class: 'VOI', date: twoDays.endDate }] }
      renderComponent({ event, eventTypeClasses: EVENT_TYPE_CLASSES, open: true })

      expect(screen.queryByText(/event\.classDaysMissing/)).not.toBeInTheDocument()
    })
  })
})
