import type { PublicDogEvent } from '../../types'
import { ThemeProvider } from '@mui/material/styles'
import { render } from 'vitest-browser-react'
import { emptyEvent } from '../../__mockData__/emptyEvent'
import theme from '../../assets/Theme'
import { sanitizeDogEvent } from '../../lib/event'
import { TestProvider } from '../../test-utils/AtomProvider'
import { languageAtom } from '../state'
import { openedEventAtom } from '../state/user/atoms'
import RegistrationEventInfo from './RegistrationEventInfo'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div data-testid="visual-root" style={{ background: '#fff', padding: 16, width: 1000 }}>
    <ThemeProvider theme={theme}>{children}</ThemeProvider>
  </div>
)

const event: PublicDogEvent = {
  ...sanitizeDogEvent(emptyEvent),
  classes: [{ class: 'AVO', date: '2026-06-06', places: 12 }],
  endDate: '2026-06-06',
  entryEndDate: '2026-05-17',
  entryStartDate: '2026-04-25',
  eventType: 'NOME-B',
  location: 'Hollola',
  places: 12,
  retrieveType: 'dummies',
  startDate: '2026-06-06',
}

it('tells the registrant whether the B-trial is run with game or dummies (KOE-439)', async () => {
  const screen = await render(
    <TestProvider
      initializeState={({ set }) => {
        set(languageAtom, 'fi')
        set(openedEventAtom(event.id), true)
      }}
    >
      <Frame>
        <RegistrationEventInfo event={event} eventClass="AVO" />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Noudot')).toBeVisible()
  await expect.element(screen.getByText('dameilla')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('registration-event-info-retrieve-type')
})

it('tells the registrant whether a training is held with game or dummies (KOE-1505)', async () => {
  const screen = await render(
    <TestProvider
      initializeState={({ set }) => {
        set(languageAtom, 'fi')
        set(openedEventAtom(event.id), true)
      }}
    >
      <Frame>
        <RegistrationEventInfo event={{ ...event, classes: [], eventType: 'Koulutus', retrieveType: 'game' }} />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Noudot')).toBeVisible()
  await expect.element(screen.getByText('riistoilla')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('registration-event-info-retrieve-type-training')
})

it('tells the registrant who the entry is restricted to (KOE-524)', async () => {
  const screen = await render(
    <TestProvider
      initializeState={({ set }) => {
        set(languageAtom, 'fi')
        set(openedEventAtom(event.id), true)
      }}
    >
      <Frame>
        <RegistrationEventInfo event={{ ...event, restrictions: ['member', '312'] }} eventClass="AVO" />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Rajoitukset')).toBeVisible()
  await expect.element(screen.getByText('novascotiannoutaja')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('registration-event-info-restrictions')
})

it('shows the official and secretary contact details', async () => {
  const screen = await render(
    <TestProvider
      initializeState={({ set }) => {
        set(languageAtom, 'fi')
        set(openedEventAtom(event.id), true)
      }}
    >
      <Frame>
        <RegistrationEventInfo
          event={{
            ...event,
            contactInfo: {
              official: { email: 'official@example.com', name: 'Teemu Toimitsija', phone: '040-official' },
              secretary: { email: 'secretary@example.com', name: 'Siiri Sihteeri', phone: '040-secretary' },
            },
          }}
          eventClass="AVO"
        />
      </Frame>
    </TestProvider>
  )

  await expect.element(screen.getByText('Vastaava koetoimitsija')).toBeVisible()
  await expect.element(screen.getByText('Teemu Toimitsija, 040-official, official@example.com')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('registration-event-info-contacts')
})
