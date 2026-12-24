import type { PublicDogEvent } from '@/types'
import { ThemeProvider } from '@mui/material/styles'
import { render } from 'vitest-browser-react'
import { emptyEvent } from '@/__mockData__/emptyEvent'
import theme from '@/assets/Theme'
import { sanitizeDogEvent } from '@/lib/event'
import { TestProvider } from '@/test-utils/AtomProvider'
import { freezeClockAt } from '@/test-utils/freezeClock'
import { describeInLanguage } from '@/test-utils/language'
import { languageAtom } from '../../state'
import { EventInfo } from './EventInfo'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width: 1200 }}>
    <ThemeProvider theme={theme}>{children}</ThemeProvider>
  </div>
)

// Entry closed well before the capture, so neither the countdown nor the entry status depends on the clock.
const event: PublicDogEvent = {
  ...sanitizeDogEvent(emptyEvent),
  classes: [
    { class: 'ALO', date: '2026-06-06', places: 12 },
    { class: 'AVO', date: '2026-06-06', places: 12 },
  ],
  endDate: '2026-06-06',
  entryEndDate: '2026-05-17',
  entryStartDate: '2026-04-25',
  eventType: 'NOME-B',
  location: 'Hollola',
  places: 24,
  retrieveType: 'game',
  startDate: '2026-06-06',
}

it('tells whether a B-trial is run with game or dummies (KOE-439)', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
      <Frame>
        <EventInfo event={event} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Noudot')).toBeVisible()
  await expect.element(screen.getByText('riistoilla')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-retrieve-type')
})

it('tells whether a training is held with game or dummies (KOE-1505)', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
      <Frame>
        <EventInfo event={{ ...event, classes: [], eventType: 'Koulutus', retrieveType: 'dummies' }} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Noudot')).toBeVisible()
  await expect.element(screen.getByText('dameilla')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-retrieve-type-training')
})

it('says nothing of game or dummies when the training does not (KOE-1505)', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
      <Frame>
        <EventInfo event={{ ...event, classes: [], eventType: 'Koulutus', retrieveType: undefined }} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Ilmoittautumisaika')).toBeVisible()
  await expect.element(screen.getByText('Noudot')).not.toBeInTheDocument()
})

// A championship shows its ranking period from the first day it counts: an entry closing on 17.5.2026
// counts NOWT results from 18.5.2025, the day after the same day a year back (KOE-1558).
describe('the ranking period of a championship', () => {
  freezeClockAt('2026-06-20')

  it('shows the first and the last day the period counts', async () => {
    const screen = await render(
      <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
        <Frame>
          <EventInfo event={{ ...event, eventType: 'NOWT SM', retrieveType: undefined }} />
        </Frame>
      </TestProvider>
    )

    await expect.element(screen.getByText('Karsinta-aika')).toBeVisible()
    await expect.element(screen.getByText(/^18\.5\.2025/)).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-ranking-period')
  })
})

it('shows the entry restrictions beside the priorities (KOE-524)', async () => {
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
      <Frame>
        <EventInfo event={{ ...event, restrictions: ['member', '111', '122'] }} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Rajoitukset')).toBeVisible()
  await expect.element(screen.getByText('labradorinnoutaja')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-restrictions')
})

// The secretary picked VOI before ALO, and a trial of two days keeps them day first: the card still
// reads ALO, AVO, VOI, for the classes and the judge's alike (KOE-1596).
it('lists the classes as ALO, AVO, VOI whatever order they were picked in (KOE-1596)', async () => {
  const judge = { id: 1, name: 'Tuomari Toinen' }
  const screen = await render(
    <TestProvider initializeState={({ set }) => set(languageAtom, 'fi')}>
      <Frame>
        <EventInfo
          event={{
            ...event,
            classes: [
              { class: 'VOI', date: '2026-06-06', judge, places: 10 },
              { class: 'ALO', date: '2026-06-07', judge, places: 12 },
              { class: 'AVO', date: '2026-06-07', places: 8 },
            ],
            endDate: '2026-06-07',
            eventType: 'NOWT',
            judges: [judge],
            places: 30,
            retrieveType: undefined,
          }}
        />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Tuomari Toinen (ALO, VOI)')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-class-order')
})

// KOE-674: the calendar names an unofficial trial's own classes by their names, beside the judges too.
const ownClassEvent: PublicDogEvent = {
  ...event,
  classes: [
    { class: 'VET10', date: '2026-06-06', judge: { id: 1, name: 'Tuomari Yksi' }, places: 12 },
    { class: 'DERBY', date: '2026-06-06', judge: { id: 1, name: 'Tuomari Yksi' }, places: 12 },
  ],
  eventType: 'WT-harjoitus',
  judges: [{ id: 1, name: 'Tuomari Yksi' }],
  ownClasses: [
    { code: 'VET10', name: { en: 'Veterans', fi: 'Veteraanit' } },
    { code: 'DERBY', name: { en: 'Derby class', fi: 'Derby-luokka' } },
  ],
  retrieveType: undefined,
}

const renderOwnClasses = (language: 'fi' | 'en') =>
  render(
    <TestProvider initializeState={({ set }) => set(languageAtom, language)}>
      <Frame>
        <EventInfo event={ownClassEvent} />
      </Frame>
    </TestProvider>
  )

it('names the own classes by their names', async () => {
  const screen = await renderOwnClasses('fi')

  await expect.element(screen.getByText('Veteraanit', { exact: true })).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-own-classes')
})

describeInLanguage('en', () => {
  it('names the own classes by their names', async () => {
    const screen = await renderOwnClasses('en')

    await expect.element(screen.getByText('Veterans', { exact: true })).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('event-info-own-classes-en')
  })
})
