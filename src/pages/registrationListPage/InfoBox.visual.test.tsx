import { ThemeProvider } from '@mui/material/styles'
import { MemoryRouter } from 'react-router'
import { render } from 'vitest-browser-react'
import { eventWithStaticDates } from '../../__mockData__/events'
import { paymentPictureWith, withPaymentPicture } from '../../__mockData__/paymentPicture'
import { registrationWithStaticDates } from '../../__mockData__/registrations'
import theme from '../../assets/Theme'
import { describeInLanguage } from '../../test-utils/language'
import { InfoBox } from './InfoBox'

/** Wrapper the screenshot is taken of: a fixed width and an opaque background keep captures stable. */
const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div data-testid="visual-root" style={{ background: '#fff', width: 480 }}>
    <ThemeProvider theme={theme}>
      <MemoryRouter>{children}</MemoryRouter>
    </ThemeProvider>
  </div>
)

const noop = () => {}

// Paid 123 at the member price and found not to be a member: the place costs 130 now, and the
// status line names the 7 still missing instead of reading as paid (KOE-722).
const partMissingEvent = { ...eventWithStaticDates, cost: 130, costMember: 123, paymentTime: 'registration' as const }

const renderPartMissing = () =>
  render(
    <Frame>
      <InfoBox
        event={partMissingEvent}
        registration={withPaymentPicture(partMissingEvent, registrationWithStaticDates)}
        onConfirm={noop}
      />
    </Frame>
  )

it('names the part of the fee still missing', async () => {
  const screen = await renderPartMissing()

  await expect.element(screen.getByText('Maksusta puuttuu 7,00 €')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('info-box-part-missing')
})

// A reserve that did not get a place and had its fee back: it owes nothing, and the line says the
// fee went back rather than that it was paid (KOE-1526).
it('says the fee was refunded to a reserve', async () => {
  const screen = await render(
    <Frame>
      <InfoBox
        event={{ ...eventWithStaticDates, paymentTime: 'registration' }}
        registration={{
          ...registrationWithStaticDates,
          payment: paymentPictureWith({ refundedAmount: 123, standing: false, status: 'refunded' }),
          refundAmount: 123,
          refundHandlingCost: 0,
        }}
        onConfirm={noop}
      />
    </Frame>
  )

  await expect.element(screen.getByText('Koemaksu on palautettu')).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot('info-box-refunded')
})

// KOE-1791: the button and the status line follow the place the dog has now, not the message once sent.
it.each([
  ['offers confirming a place', true, 'Koepaikkasi odottaa vahvistustasi', 'info-box-place-offered'],
  [
    'offers nothing once the dog is back in the reserve',
    false,
    'Ilmoittautuminen vastaanotettu',
    'info-box-place-lost',
  ],
])('%s', async (_name, hasPlace, status, shot) => {
  const screen = await render(
    <Frame>
      <InfoBox
        canConfirm={hasPlace}
        event={eventWithStaticDates}
        registration={{
          ...registrationWithStaticDates,
          hasPlace,
          messagesSent: { picked: true },
          payment: paymentPictureWith(),
        }}
        onConfirm={noop}
      />
    </Frame>
  )

  await expect.element(screen.getByText(status)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Vahvista koepaikka' }).elements()).toHaveLength(hasPlace ? 1 : 0)
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot(shot)
})

// The guide's English page shows the box in English (KOE-1437).
describeInLanguage('en', () => {
  it('names the part of the fee still missing', async () => {
    const screen = await renderPartMissing()

    await expect.element(screen.getByText(/of the fee is still missing/)).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('info-box-part-missing-en')
  })
})
