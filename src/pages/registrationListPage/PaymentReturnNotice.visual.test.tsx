import type { PaymentReturn } from './paymentReturn'
import CssBaseline from '@mui/material/CssBaseline'
import { ThemeProvider } from '@mui/material/styles'
import { MemoryRouter } from 'react-router'
import { render } from 'vitest-browser-react'
import theme from '../../assets/Theme'
// The back link's look is a global class, not a theme override.
import '../../index.css'
import { describeInLanguage } from '../../test-utils/language'
import { PaymentReturnNotice } from './PaymentReturnNotice'

const renderNotice = (paymentReturn: PaymentReturn) =>
  render(
    <div data-testid="visual-root" style={{ background: '#fff', width: 600 }}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <MemoryRouter>
          <PaymentReturnNotice paymentReturn={paymentReturn} />
        </MemoryRouter>
      </ThemeProvider>
    </div>
  )

it.each([
  ['failed', 'Tämä maksu ei onnistunut.'],
  ['pending', 'Maksupalvelu ilmoitti, että maksun käsittely on kesken.'],
  ['refused', 'Maksua ei voitu vahvistaa.'],
  ['verifying', 'Maksupalvelu ilmoitti maksun onnistuneen.'],
] as const)('says what a %s payment came to and where the entry opens from', async (paymentReturn, text) => {
  const screen = await renderNotice(paymentReturn)

  await expect.element(screen.getByText(text)).toBeVisible()
  await expect(screen.getByTestId('visual-root')).toMatchScreenshot(`payment-return-${paymentReturn}`)
})

describeInLanguage('en', () => {
  it('says it in English', async () => {
    const screen = await renderNotice('failed')

    await expect.element(screen.getByText('This payment did not go through.')).toBeVisible()
    await expect(screen.getByTestId('visual-root')).toMatchScreenshot('payment-return-failed-en')
  })
})
