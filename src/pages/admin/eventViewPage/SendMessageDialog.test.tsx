import type { ReactNode } from 'react'
import type { EmailTemplate, Registration } from '@/types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { screen, within } from '@testing-library/react'
import { ConfirmProvider } from 'material-ui-confirm'
import { Suspense } from 'react'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithStaticDates, eventWithStaticDatesAndClass } from '@/__mockData__/events'
import {
  registrationWithStaticDates,
  registrationWithStaticDatesAndClass,
  registrationWithStaticDatesCancelled,
} from '@/__mockData__/registrations'
import theme from '@/assets/Theme'
import { locales } from '@/i18n'
import { flushPromises, renderSuspended, TEST_ID_TOKEN } from '@/test-utils/utils'
import AppSnackbarProvider from '../../components/AppSnackbarProvider'
import { idTokenAtom } from '../../state'
import { adminEmailTemplatesAtom, adminEventsAtom } from '../state'
import SendMessageDialog from './SendMessageDialog'

vi.mock('@/api/email')
vi.mock('@/api/event')
vi.mock('@/api/registration')

const registrationTemplate: EmailTemplate = {
  createdAt: new Date('2023-01-01T00:00:00.000Z'),
  createdBy: 'test',
  en: '',
  fi: '',
  id: 'registration',
  modifiedAt: new Date('2023-01-01T00:00:00.000Z'),
  modifiedBy: 'test',
  ses: {
    en: {
      HtmlPart: '<h1>{{reg.dog.name}}</h1>',
      SubjectPart: 'Registration {{reg.eventType}}',
      TemplateName: 'registration-en',
      TextPart: '',
    },
    fi: {
      HtmlPart: '<h1>{{reg.dog.name}}</h1>',
      SubjectPart: 'Ilmoittautuminen {{reg.eventType}}',
      TemplateName: 'registration-fi',
      TextPart: '',
    },
  },
}

const invitationTemplate: EmailTemplate = {
  ...registrationTemplate,
  id: 'invitation',
}

const createWrapper =
  ({ emailTemplates = [] }: { readonly emailTemplates?: EmailTemplate[] } = {}) =>
  ({ children }: { readonly children: ReactNode }) => (
    <ThemeProvider theme={theme}>
      <Provider
        initializeState={({ set }) => {
          set(adminEmailTemplatesAtom, emailTemplates)
          // The token first: the seeded list stands for the one fetched with it (KOE-1500)
          set(idTokenAtom, TEST_ID_TOKEN)
          set(adminEventsAtom, [eventWithStaticDates])
        }}
      >
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <AppSnackbarProvider>
            <ConfirmProvider>
              <Suspense fallback={<>loading...</>}>{children}</Suspense>
            </ConfirmProvider>
          </AppSnackbarProvider>
        </LocalizationProvider>
      </Provider>
    </ThemeProvider>
  )

/** The previewed email: jsdom does not load `srcdoc`, so the document is parsed from the attribute. */
const previewFrame = () => screen.getByTitle<HTMLIFrameElement>('eventManagement.sendMessageDialog.preview')
const previewBody = () =>
  within(new DOMParser().parseFromString(previewFrame().getAttribute('srcdoc') ?? '', 'text/html').body)
const hrefOf = (link: string) => previewBody().getByText(link).getAttribute('href')

describe('SendMessageDialog', () => {
  let consoleError: import('vitest').MockInstance<typeof console.error>

  beforeAll(() => vi.useFakeTimers())
  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
    vi.runOnlyPendingTimers()
  })
  afterAll(() => vi.useRealTimers())

  it('renders hidden when open is false', async () => {
    await renderSuspended(<SendMessageDialog registrations={[]} open={false} event={eventWithStaticDates} />, {
      wrapper: createWrapper(),
    })
    await flushPromises()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renders with minimal parameters', async () => {
    await renderSuspended(<SendMessageDialog registrations={[]} open={true} event={eventWithStaticDates} />, {
      wrapper: createWrapper(),
    })
    await flushPromises()
    expect(screen.getByText('eventManagement.sendMessageDialog.recipients count')).toBeInTheDocument()
  })

  it('renders with all parameters', async () => {
    const registrations: Registration[] = [registrationWithStaticDates, registrationWithStaticDatesCancelled]

    await renderSuspended(
      <SendMessageDialog
        registrations={registrations}
        open={true}
        event={eventWithStaticDates}
        templateId="registration"
      />,
      { wrapper: createWrapper() }
    )
    await flushPromises()
    expect(screen.getByText('eventManagement.sendMessageDialog.recipients count')).toBeInTheDocument()
  })

  it('shows the recipient class explicitly', async () => {
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDatesAndClass]}
        open={true}
        event={eventWithStaticDatesAndClass}
      />,
      { wrapper: createWrapper() }
    )
    await flushPromises()

    expect(screen.getByText('eventManagement.sendMessageDialog.classes classes, count')).toBeInTheDocument()
  })

  it('renders a selected template preview when templates are loaded', async () => {
    const { baseElement } = await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDates]}
        open={true}
        event={eventWithStaticDates}
        templateId="registration"
      />,
      { wrapper: createWrapper({ emailTemplates: [registrationTemplate] }) }
    )
    await flushPromises()

    expect(screen.getByRole('button', { name: 'send' })).toBeEnabled()
    expect(baseElement).toHaveTextContent(/eventManagement\.sendMessageDialog\.subject:\s*Ilmoittautuminen NOU/)
    expect(previewBody().getByText('Dog Name 10').tagName).toBe('H1')
  })

  it('renders the preview in a frame that runs no scripts and opens its links in a new tab (KOE-1628)', async () => {
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDates]}
        open={true}
        event={eventWithStaticDates}
        templateId="registration"
      />,
      { wrapper: createWrapper({ emailTemplates: [registrationTemplate] }) }
    )
    await flushPromises()

    expect(
      previewFrame()
        .getAttribute('sandbox')
        ?.split(' ')
        .sort((a, b) => a.localeCompare(b))
    ).toEqual(['allow-popups', 'allow-popups-to-escape-sandbox', 'allow-same-origin'])
    expect(previewFrame().getAttribute('srcdoc')).toContain('<base target="_blank">')
    expect(previewFrame().getAttribute('srcdoc')).toContain('<html lang="fi">')
    expect(screen.queryByRole('heading', { name: registrationWithStaticDates.dog.name })).not.toBeInTheDocument()
  })

  it("marks the preview's links to the registrant's pages as opened from the admin side (KOE-1512)", async () => {
    const links = {
      HtmlPart:
        '<a href="{{link}}">open</a> <a href="{{link}}/cancel">cancel</a> <a href="{{paymentLink}}">pay</a> <a href="{{invitationLink}}">invitation</a>',
      SubjectPart: 'Ilmoittautuminen',
      TemplateName: 'registration',
      TextPart: '',
    }
    const linkTemplate: EmailTemplate = { ...registrationTemplate, ses: { en: links, fi: links } }
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDates]}
        open={true}
        event={eventWithStaticDates}
        templateId="registration"
      />,
      { wrapper: createWrapper({ emailTemplates: [linkTemplate] }) }
    )
    await flushPromises()

    // Following one keeps the secretary's language; the same links in the sent email stay unmarked.
    const registrationPath = `/${registrationWithStaticDates.eventId}/${registrationWithStaticDates.id}`
    expect(hrefOf('open')).toBe(`/r${registrationPath}?from=admin`)
    expect(hrefOf('cancel')).toBe(`/r${registrationPath}/cancel?from=admin`)
    expect(hrefOf('pay')).toBe(`/p${registrationPath}?from=admin`)
    expect(hrefOf('invitation')).toBe(`/r${registrationPath}/invitation?from=admin`)
  })

  it('shows the event invitation attachment when sending invitations', async () => {
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDates]}
        open={true}
        event={{ ...eventWithStaticDates, invitationAttachment: 'common-attachment' }}
        templateId="invitation"
      />,
      { wrapper: createWrapper({ emailTemplates: [invitationTemplate] }) }
    )
    await flushPromises()

    expect(screen.getByRole('heading', { name: 'eventManagement.sendMessageDialog.attachment' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'koekutsu-20210210-NOU.pdf' })).toHaveAttribute(
      'href',
      expect.stringContaining('/file/common-attachment/koekutsu-20210210-NOU.pdf')
    )
  })

  it('shows the class-specific invitation attachment instead of the common attachment', async () => {
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDatesAndClass]}
        open={true}
        event={{
          ...eventWithStaticDatesAndClass,
          invitationAttachment: 'common-attachment',
          invitationAttachments: { ALO: 'alo-attachment' },
        }}
        templateId="invitation"
      />,
      { wrapper: createWrapper({ emailTemplates: [invitationTemplate] }) }
    )
    await flushPromises()

    expect(screen.getByRole('link', { name: 'koekutsu-20210210-NOME-B-ALO.pdf' })).toHaveAttribute(
      'href',
      expect.stringContaining('/file/alo-attachment/koekutsu-20210210-NOME-B-ALO.pdf')
    )
  })

  it('shows when an invitation has no attachment', async () => {
    await renderSuspended(
      <SendMessageDialog
        registrations={[registrationWithStaticDates]}
        open={true}
        event={eventWithStaticDates}
        templateId="invitation"
      />,
      { wrapper: createWrapper({ emailTemplates: [invitationTemplate] }) }
    )
    await flushPromises()

    expect(screen.getByText('eventManagement.sendMessageDialog.noAttachment')).toBeInTheDocument()
  })
})
