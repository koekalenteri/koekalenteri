import type { ComponentProps } from 'react'
import { ThemeProvider } from '@mui/material/styles'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import i18next from 'i18next'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { EVENT_TYPE_CLASSES } from '@/lib/event'
import { idTokenAtom } from '@/pages/state'
import { TestProvider } from '@/test-utils/AtomProvider'
import { describeInLanguage } from '@/test-utils/language'
import ClassesSection from './ClassesSection'
import { requiredFields, validateEventField } from './validation'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children, width = 1000 }: { readonly children: React.ReactNode; readonly width?: number }) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: width < 600 ? 0 : 16, width }}>
    <ThemeProvider theme={theme}>
      <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
        {children}
      </LocalizationProvider>
    </ThemeProvider>
  </div>
)

// KOE-1742: a published unofficial trial following NOWT without classes is told why it needs them and how
// to give them, under the classes, with the own classes right below.
describe('the classes a followed format requires (KOE-1742)', () => {
  const event = {
    classes: [],
    description: '',
    endDate: '2026-06-01' as const,
    eventType: 'EPÄVIRALLINEN',
    id: 'test',
    judges: [],
    name: 'Harjoitus-WT',
    officialFormat: 'NOWT' as const,
    startDate: '2026-06-01' as const,
    state: 'confirmed' as const,
  }
  const selectedEventType = {
    active: true,
    description: { en: 'Unofficial', fi: 'Epävirallinen', sv: 'Inofficiell' },
    eventType: 'EPÄVIRALLINEN',
    official: false,
  }
  // The form's own validation, translated as EventForm translates it.
  const renderRequired = () => {
    const fields = requiredFields(event)
    const error = validateEventField(event, 'classes', !!fields.required.classes)
    if (!error) throw new Error('a published trial following NOWT without classes should not validate')
    return render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame>
          <ClassesSection
            errorStates={{ classes: true }}
            event={event}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            fields={fields}
            helperTexts={{ classes: i18next.t(`validation.event.${error.key}`, error.opts) }}
            open
            selectedEventType={selectedEventType}
          />
        </Frame>
      </TestProvider>
    )
  }

  it('names the format and what to do', async () => {
    const screen = await renderRequired()

    await expect
      .element(
        screen.getByText(
          'Luokat vaaditaan, koska koe noudattelee NOWT-koetta. Valitse luokat tai lisää kokeelle omia luokkia.'
        )
      )
      .toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-classes-followed')
  })

  describeInLanguage('en', () => {
    it('names the format and what to do', async () => {
      const screen = await renderRequired()

      await expect
        .element(
          screen.getByText(
            "Classes are required because the trial follows NOWT. Choose the classes or add classes of the trial's own."
          )
        )
        .toBeVisible()
      await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-classes-followed-en')
    })
  })
})

// KOE-674: an unofficial trial's own classes, in the secretary's order, each with its days.
// The second class has no Finnish name or day yet, so its row says what the save would refuse.
describe("an unofficial trial's own classes (KOE-674)", () => {
  const event = {
    classes: [
      { class: 'YKS', date: '2026-06-01' as const },
      { class: 'YKS', date: '2026-06-02' as const },
    ],
    description: '',
    endDate: '2026-06-02' as const,
    eventType: 'Hankinome',
    id: 'test',
    judges: [],
    name: 'Hankinome',
    ownClasses: [
      { code: 'YKS', name: { en: 'Individual', fi: 'Yksilö' } },
      { code: 'VET', name: { en: 'Veterans' } },
    ],
    startDate: '2026-06-01' as const,
  }
  const selectedEventType = {
    active: true,
    description: { en: 'Hankinome', fi: 'Hankinome', sv: 'Hankinome' },
    eventType: 'Hankinome',
    official: false,
  }
  const renderOwnClasses = () =>
    render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame>
          <ClassesSection
            event={event}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            open
            selectedEventType={selectedEventType}
          />
        </Frame>
      </TestProvider>
    )

  it('lists them with what to correct', async () => {
    const screen = await renderOwnClasses()

    await expect.element(screen.getByText('Valitse luokalle päivä.')).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-own-classes')
  })

  // KOE-1768: an own class coded ALO is not the official ALO, which cannot be chosen beside it. A trial of
  // one day gives the class its day, so none is asked for.
  it('keeps an own ALO apart from the official classes', async () => {
    const screen = await render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame>
          <ClassesSection
            event={{
              ...event,
              classes: [{ class: 'ALO', date: '2026-06-01' as const }],
              endDate: '2026-06-01' as const,
              ownClasses: [{ code: 'ALO', name: { fi: 'Alo' } }],
            }}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            open
            selectedEventType={selectedEventType}
          />
        </Frame>
      </TestProvider>
    )

    await expect.element(screen.getByRole('combobox', { name: 'Luokat' })).toBeDisabled()
    await expect
      .element(screen.getByText('Kokeella on omia luokkia, joten virallisia luokkia ei voi valita.'))
      .toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-own-alo')
  })

  it('tells that adding one removes the official classes chosen', async () => {
    const screen = await render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame>
          <ClassesSection
            event={{
              ...event,
              classes: [
                { class: 'ALO', date: '2026-06-01' as const },
                { class: 'AVO', date: '2026-06-02' as const },
              ],
              ownClasses: undefined,
            }}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            open
            selectedEventType={selectedEventType}
          />
        </Frame>
      </TestProvider>
    )

    await expect.element(screen.getByText('Oman luokan lisääminen poistaa valitut viralliset luokat.')).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-official')
  })

  // Entries hold the official classes: the first own class would take them away, so none is offered.
  const renderEntered = () =>
    render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame>
          <ClassesSection
            event={{
              ...event,
              classes: [{ class: 'ALO' as const, date: '2026-06-01' as const, entries: 3 }],
              ownClasses: undefined,
            }}
            eventTypeClasses={EVENT_TYPE_CLASSES}
            open
            selectedEventType={selectedEventType}
          />
        </Frame>
      </TestProvider>
    )

  it('offers none while the official classes have entries', async () => {
    const screen = await renderEntered()

    await expect.element(screen.getByRole('button', { name: 'Lisää oma luokka' })).toBeDisabled()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-own-classes-entered')
  })

  describeInLanguage('en', () => {
    it('offers none while the official classes have entries', async () => {
      const screen = await renderEntered()

      await expect.element(screen.getByRole('button', { name: 'Add an own class' })).toBeDisabled()
      await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-own-classes-entered-en')
    })

    it('lists them with what to correct', async () => {
      const screen = await renderOwnClasses()

      await expect.element(screen.getByText('Choose a day for the class.')).toBeVisible()
      await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-own-classes-en')
    })
  })
})

it('names the day of a longer trial that has no class (KOE-1756)', async () => {
  const event = {
    classes: [{ class: 'VOI' as const, date: '2027-07-03' as const }],
    description: '',
    endDate: '2027-07-04' as const,
    eventType: 'NOME-B',
    id: 'test',
    judges: [],
    name: 'Kesäkoe',
    startDate: '2027-07-03' as const,
  }

  const screen = await render(
    <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
      <Frame>
        <ClassesSection event={event} eventTypeClasses={EVENT_TYPE_CLASSES} open />
      </Frame>
    </TestProvider>
  )

  await expect
    .element(screen.getByText('Päivälle su 4.7. ei ole valittu luokkaa, joten sille ei voi ilmoittautua.'))
    .toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('classes-section-classless-day')
})

// KOE-1788: the groups and the places follow the classes, on a desktop and on a phone's width.
describe.each([
  { height: 1000, name: 'desktop', width: 1032 },
  { height: 1000, name: 'phone', width: 390 },
])('the groups and the places on a $name (KOE-1788)', ({ height, name, width }) => {
  const renderSection = async (event: ComponentProps<typeof ClassesSection>['event']) => {
    await page.viewport(width, height)
    return render(
      <TestProvider initializeState={({ set }) => set(idTokenAtom, 'id-token')}>
        <Frame width={width < 600 ? width : undefined}>
          <ClassesSection event={event} eventTypeClasses={EVENT_TYPE_CLASSES} open />
        </Frame>
      </TestProvider>
    )
  }
  const days = { endDate: '2027-07-04' as const, startDate: '2027-07-03' as const }

  it('come after the classes', async () => {
    const screen = await renderSection({
      ...days,
      classes: [
        { class: 'ALO', date: days.startDate, places: 12 },
        { class: 'AVO', date: days.startDate, places: 10 },
        { class: 'VOI', date: days.endDate, places: 8 },
      ],
      eventType: 'NOME-B',
      places: 30,
    })

    await expect.element(screen.getByText('Luokat ja koepaikat')).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot(`classes-section-groups-places-${name}`)
  })

  it('are all there is of a trial without classes', async () => {
    const screen = await renderSection({
      ...days,
      classes: [],
      eventType: 'NOU',
      places: 30,
      placesPerDay: { [days.endDate]: 14, [days.startDate]: 16 },
    })

    await expect.element(screen.getByText('Koepaikat', { exact: true })).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot(`classes-section-classless-${name}`)
  })
})
